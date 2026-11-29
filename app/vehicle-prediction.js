(function (scope) {
    'use strict';

    const METRES_PER_DEGREE = Math.PI * 6371008.8 / 180;
    const CELL = 150;
    const MATCH_RADIUS = 65;
    const MAX_SPEED = 45;
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const longitudeDelta = (lon, origin) => (lon - origin + 540) % 360 - 180;
    const angleError = (a, b) => Math.abs((a - b + 540) % 360 - 180);
    const number = value => value == null || value === '' ? NaN : Number(value);

    function distance(a, b) {
        const scale = Math.cos((a.latitude + b.latitude) * Math.PI / 360);
        return METRES_PER_DEGREE * Math.hypot(a.latitude - b.latitude, longitudeDelta(a.longitude, b.longitude) * scale);
    }

    function buildShape(rows) {
        if (!Array.isArray(rows) || rows.length < 2 || rows.length > 20000 || !rows.every(Array.isArray)) return null;
        const [lat0, lon0] = rows[0];
        const lonScale = METRES_PER_DEGREE * Math.max(0.001, Math.cos(lat0 * Math.PI / 180));
        const grid = new Map();
        const longSegments = [];
        const points = [];
        const segments = [];
        let length = 0;
        for (const [latitude, longitude, rawDistance] of rows) {
            if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
            const next = { x: longitudeDelta(longitude, lon0) * lonScale, y: (latitude - lat0) * METRES_PER_DEGREE,
                latitude, longitude, units: number(rawDistance), progress: length };
            const prior = points[points.length - 1];
            if (prior) {
                const dx = next.x - prior.x, dy = next.y - prior.y;
                const span = Math.hypot(dx, dy);
                if (span < 0.05) continue;
                const index = segments.length;
                segments.push({ origin: prior, dx, dy, span, bearing: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360 });
                length += span;
                next.progress = length;
                const left = Math.floor(Math.min(prior.x, next.x) / CELL), right = Math.floor(Math.max(prior.x, next.x) / CELL);
                const bottom = Math.floor(Math.min(prior.y, next.y) / CELL), top = Math.floor(Math.max(prior.y, next.y) / CELL);
                if ((right - left + 1) * (top - bottom + 1) > 64) longSegments.push(index);
                else {
                    for (let x = left; x <= right; x++) {
                        for (let y = bottom; y <= top; y++) {
                            const key = x + ',' + y;
                            if (!grid.has(key)) grid.set(key, []);
                            grid.get(key).push(index);
                        }
                    }
                }
            }
            points.push(next);
        }
        if (!segments.length) return null;
        const unitsValid = points.every((point, i) => point.units >= 0 && Number.isFinite(point.units) && (!i || point.units > points[i - 1].units));
        return { lat0, lon0, lonScale, points, segments, grid, longSegments, length, unitsValid };
    }

    function lowerBound(items, value, field) {
        let lo = 0, hi = items.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (items[mid][field] < value) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    function pointAt(shape, progress) {
        const { points } = shape;
        const s = clamp(progress, 0, shape.length);
        const index = clamp(lowerBound(points, s, 'progress'), 1, points.length - 1);
        const a = points[index - 1], b = points[index];
        const t = (s - a.progress) / (b.progress - a.progress);
        return { latitude: a.latitude + (b.latitude - a.latitude) * t,
            longitude: longitudeDelta(a.longitude + longitudeDelta(b.longitude, a.longitude) * t, 0) };
    }

    function candidates(shape, point, radius) {
        const x = longitudeDelta(point.longitude, shape.lon0) * shape.lonScale;
        const y = (point.latitude - shape.lat0) * METRES_PER_DEGREE;
        const ids = new Set(shape.longSegments);
        for (let col = Math.floor((x - radius) / CELL); col <= Math.floor((x + radius) / CELL); col++) {
            for (let row = Math.floor((y - radius) / CELL); row <= Math.floor((y + radius) / CELL); row++) {
                const indexes = shape.grid.get(col + ',' + row);
                if (indexes) for (const index of indexes) ids.add(index);
            }
        }
        const result = [];
        for (const index of ids) {
            const { origin, dx, dy, span, bearing } = shape.segments[index];
            const rx = x - origin.x, ry = y - origin.y;
            const t = clamp((rx * dx + ry * dy) / (span * span), 0, 1);
            const residual = Math.hypot(rx - dx * t, ry - dy * t);
            if (residual <= radius) result.push({ progress: origin.progress + t * span, residual, bearing });
        }
        return result;
    }

    function unambiguous(ranked, minGap) {
        const best = ranked[0];
        if (!best) return null;
        const alternative = ranked.find(item => Math.abs(item.progress - best.progress) > 75);
        return alternative && alternative.score - best.score < minGap ? null : best;
    }

    function locateStops(shape, rawStops, stops) {
        const locations = new Map();
        const sequencesByStopId = new Map();
        const { points } = shape;
        let floor = -Infinity;
        let terminalSequence;
        rawStops.forEach((stop, i) => {
            const sequence = Number(stop.stop_sequence);
            sequencesByStopId.set(stop.stop_id, sequencesByStopId.has(stop.stop_id) ? null : sequence);
            if (String(stop.drop_off_type) !== '1') terminalSequence = sequence;
            if (!Object.hasOwn(stops, stop.stop_id)) return;
            const coordinates = stops[stop.stop_id];
            const point = { latitude: number(coordinates.lat), longitude: number(coordinates.lon) };
            if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) return;
            const units = number(stop.shape_dist_traveled);
            let progress;
            if (shape.unitsValid && units >= points[0].units && units <= points[points.length - 1].units) {
                const j = Math.max(1, lowerBound(points, units, 'units'));
                const a = points[j - 1], b = points[j];
                const projected = a.progress + (b.progress - a.progress) * (units - a.units) / (b.units - a.units);
                if (projected >= floor && distance(pointAt(shape, projected), point) <= MATCH_RADIUS) progress = projected;
            }
            if (progress === undefined) {
                const endpoint = i === 0 ? 0 : i === rawStops.length - 1 ? shape.length : null;
                const options = candidates(shape, point, MATCH_RADIUS).filter(option => option.progress >= floor - 5);
                for (const option of options) {
                    option.score = option.residual;
                    if (endpoint !== null) option.score += Math.min(30, Math.abs(endpoint - option.progress) * 0.06);
                }
                options.sort((a, b) => a.score - b.score);
                progress = unambiguous(options, 10)?.progress;
            }
            if (progress === undefined) return;
            floor = Math.max(floor, progress);
            locations.set(sequence, { stopId: stop.stop_id, progress: floor });
        });
        return { locations, sequencesByStopId, terminal: locations.get(terminalSequence)?.progress ?? shape.length };
    }

    function stopSequence(vehicle, route) {
        const sequence = number(vehicle.currentStopSequence);
        if (Number.isSafeInteger(sequence) && sequence >= 0) return sequence;
        return route?.sequencesByStopId.get(vehicle.stopId) ?? null;
    }

    function matchPosition(shape, route, sample, prior, priorMatch, speed) {
        const dt = prior ? sample.time - prior.time : 0;
        const continuity = priorMatch && dt >= 1 && dt <= 90 ? priorMatch.progress : null;
        const { sequence, status, bearing } = sample;
        const stop = route?.locations.get(sequence);
        let previousStop;
        if (stop) {
            for (const [id, location] of route.locations) {
                if (id >= sequence) break;
                previousStop = location;
            }
        }
        const ranked = candidates(shape, sample, MATCH_RADIUS);
        const useBearing = bearing !== null && (sample.reportedSpeed >= 1.5 || (continuity !== null && distance(sample, prior) > 12));
        for (const option of ranked) {
            let score = option.residual;
            if (continuity !== null) {
                const delta = option.progress - continuity;
                const projected = Math.max(0, speed || 0) * dt;
                score += Math.min(65, Math.abs(delta - projected) * 0.08);
                score += clamp((-delta - 15) * 0.6, 0, 85) + clamp((delta - MAX_SPEED * dt - 25) * 0.6, 0, 120);
            }
            if (useBearing) {
                score += angleError(bearing, option.bearing) * 0.22;
            }
            if (stop) {
                const before = previousStop?.progress ?? 0;
                const past = option.progress - stop.progress;
                score += clamp((before - option.progress - 35) * 0.4, 0, 55);
                score += clamp((past - 25) * 0.55, 0, 65);
                if (status === 1 || status === 0) score += clamp((Math.abs(past) - 30) * 0.18, 0, 30);
            }
            option.score = score;
        }
        ranked.sort((a, b) => a.score - b.score);
        const match = unambiguous(ranked, 13);
        if (!match || match.residual > (priorMatch ? MATCH_RADIUS : 48)) return null;
        if (continuity === null && sample.reportedSpeed >= 2 && bearing !== null && angleError(bearing, match.bearing) > 105) return null;
        if (continuity !== null) {
            const delta = match.progress - continuity;
            if (delta < -Math.max(28, dt * 3) || delta > MAX_SPEED * dt + 35) return null;
        }
        return match;
    }

    function ema(prior, value, weight) {
        return prior === null ? value : prior + (value - prior) * weight;
    }

    function sampleOf(record, route, now) {
        const t = record.measuredAt;
        const receipt = record.receivedAt ?? now;
        const header = record.feedTimestamp;
        if (!Number.isFinite(t) || t > now || t > receipt || (header != null && t > header + 5)) return null;
        const vehicle = record.vehicle;
        const reportedSpeed = number(vehicle.position?.speed);
        const bearing = number(vehicle.position?.bearing);
        const status = { INCOMING_AT: 0, STOPPED_AT: 1, IN_TRANSIT_TO: 2 }[vehicle.currentStatus] ?? vehicle.currentStatus;
        return { latitude: record.latitude, longitude: record.longitude, time: t,
            reportedSpeed: reportedSpeed >= 0 && reportedSpeed <= MAX_SPEED ? reportedSpeed : null,
            bearing: bearing >= 0 && bearing < 360 ? bearing : null,
            status, sequence: stopSequence(vehicle, route) };
    }

    function movement(state, profile) {
        const { sample, match, prior, priorMatch } = state;
        const dt = prior ? sample.time - prior.time : 0;
        const displacement = match && priorMatch && dt >= 1 && dt <= 90 ? match.progress - priorMatch.progress : null;
        const measured = displacement !== null && (dt >= 2 || displacement >= 4) && displacement >= -12 && displacement <= MAX_SPEED * dt + 8
            ? clamp(displacement / dt, 0, MAX_SPEED) : null;
        const stationary = dt >= 2 && displacement !== null && Math.abs(displacement) <= Math.max(4, dt * 0.28) && distance(sample, prior) <= 8;
        let reported = sample.reportedSpeed;
        if (measured !== null && reported !== null) {
            const consistent = Math.abs(reported - measured) <= Math.max(3, measured * 0.45);
            profile.speedTrust = ema(profile.speedTrust, Number(consistent), 0.05);
            if (!consistent && (reported === 0 || stationary || Math.abs(reported - measured) > 9)) reported = null;
        }
        const smoothed = measured === null ? null : ema(state.observedSpeed, measured, 0.65);
        const weight = 0.25 + 0.45 * profile.speedTrust;
        const fused = reported === null ? smoothed : smoothed === null ? reported : weight * reported + (1 - weight) * smoothed;
        state.observedSpeed = smoothed;
        state.speed = stationary || sample.status === 1 ? 0 : fused ?? 0;
        state.speedEvidence = stationary ? 0.9 : measured !== null ? (reported === null ? 0.84 : 1) : reported !== null ? 0.76 : 0;
        if (sample.status === 1) state.speedEvidence = 1;
    }

    function nextConstraint(state, context, now) {
        const { match, sample } = state;
        const { route, stops = [], updateTimestamp } = context;
        const terminal = route?.terminal ?? context.shape.length;
        if (match.progress >= terminal - 2) return { limit: match.progress, arrival: null, weight: 0 };
        for (const stop of stops) {
            if (stop.pickup === false && stop.dropoff === false) continue;
            const location = route?.locations.get(Number(stop.sequence));
            if (!location || location.stopId !== stop.stopId) {
                if (sample.sequence != null && Number(stop.sequence) === sample.sequence) {
                    return { limit: match.progress, arrival: null, weight: 0 };
                }
                continue;
            }
            if (location.progress < match.progress - 4) continue;
            if (sample.sequence != null && Number(stop.sequence) < sample.sequence && match.progress >= location.progress - 30) continue;
            const arrival = stop.arrivalTime ?? stop.departureTime;
            const realtime = stop.realtime && Number.isFinite(updateTimestamp) && updateTimestamp <= now && updateTimestamp >= now - 60;
            const weight = stop.realtime ? (realtime ? 0.26 : 0) : 0.12;
            return { limit: Math.min(terminal, Math.max(match.progress, location.progress)), arrival, weight };
        }
        return { limit: terminal, arrival: null, weight: 0 };
    }

    function estimate(state, now) {
        const { record, sample, match, context } = state;
        const raw = { latitude: record.latitude, longitude: record.longitude };
        if (state.blocked || !sample || !match || !context.shape || state.speedEvidence === 0 || now < sample.time) {
            return { ...raw, mode: 'gps', confidence: 0, measuredAt: record.measuredAt, speed: 0, displacement: 0 };
        }
        const age = now - sample.time;
        const { quality, horizon } = state;
        const confidence = clamp(quality * (1 - 0.75 * age / (horizon + 12)), 0, 1);
        if (quality < 0.43 || age < 1 || state.speed < 0.65) {
            return { ...raw, mode: 'gps', confidence, measuredAt: sample.time, speed: 0, displacement: 0 };
        }
        const limit = state.constraint.limit;
        const remaining = Math.max(0, limit - match.progress);
        let speed = state.speed;
        const timeToStop = state.constraint.arrival - sample.time;
        if (state.constraint.weight && timeToStop >= 6 && timeToStop <= 300) {
            const etaSpeed = remaining / timeToStop;
            if (etaSpeed >= speed * 0.45 && etaSpeed <= speed * 1.75) {
                speed += state.constraint.weight * (etaSpeed - speed);
            }
        }
        const time = Math.min(age, horizon);
        const fullSpeedTime = horizon * 0.65;
        const fadeTime = Math.max(0, time - fullSpeedTime);
        const fadeLength = horizon - fullSpeedTime;
        const travel = speed * (time - fadeTime ** 2 / (2 * fadeLength));
        const braking = Math.min(remaining, clamp(speed ** 2 / 2.6, 7, 85));
        const approach = remaining - braking;
        const fraction = braking ? clamp((travel - approach) / (2 * braking), 0, 1) : 1;
        const displacement = travel <= approach ? travel : approach + braking * (2 * fraction - fraction ** 2);
        if (displacement < 1) return { ...raw, mode: 'gps', confidence, measuredAt: sample.time, speed: 0, displacement: 0 };
        const progress = match.progress + displacement;
        return { ...pointAt(context.shape, progress), shape: context.shape, progress, displacement, confidence,
            speed: speed * (1 - fadeTime / fadeLength) * (1 - fraction), measuredAt: sample.time,
            mode: age >= horizon ? 'limited' : remaining - displacement < 2 ? 'stop' : 'estimated' };
    }

    function createEngine() {
        const states = new Map();
        const profile = { cadence: null, jitter: null, latency: null, speedTrust: 0.65, error: null };
        function update(id, context, now) {
            let state = states.get(id);
            const { record, instance, shape, route } = context;
            if (!state || state.record.identity !== record.identity || state.instance !== instance) {
                state = { instance, record, context, sample: null, prior: null, match: null, priorMatch: null, observedSpeed: null,
                    speed: 0, speedEvidence: 0, error: null, errorMean: null, result: null };
                states.set(id, state);
            }
            const geometryChanged = shape !== state.context.shape || route !== state.context.route;
            const sample = sampleOf(record, route, now);
            const fresh = sample && (!state.sample || sample.time > state.sample.time);
            if (fresh) {
                state.error = null;
                const previous = state.sample;
                if (previous && sample.time - previous.time <= 90) {
                    const interval = sample.time - previous.time;
                    if (interval >= 2) {
                        profile.jitter = ema(profile.jitter, Math.abs(interval - (profile.cadence ?? interval)), 0.06);
                        profile.cadence = ema(profile.cadence, interval, 0.06);
                    }
                    const predicted = estimate(state, sample.time);
                    if (!geometryChanged && predicted.mode !== 'gps') {
                        state.error = distance(predicted, sample);
                        state.errorMean = ema(state.errorMean, Math.min(200, state.error), 0.22);
                        profile.error = ema(profile.error, Math.min(200, state.error), 0.04);
                    }
                    state.prior = previous;
                    state.priorMatch = state.match;
                } else {
                    state.prior = state.priorMatch = state.observedSpeed = null;
                }
                state.sample = sample;
                profile.latency = ema(profile.latency, clamp((record.receivedAt ?? now) - sample.time, 0, 90), 0.035);
            }
            if (geometryChanged && state.sample) {
                state.sample.sequence = stopSequence(record.vehicle, route);
                state.priorMatch = shape && state.prior ? matchPosition(shape, route, state.prior, null, null, 0) : null;
                state.observedSpeed = null;
            }
            state.blocked = !sample || (!fresh && !!state.sample && (record.latitude !== state.sample.latitude || record.longitude !== state.sample.longitude));
            state.record = record;
            state.context = context;
            if ((fresh || geometryChanged) && state.sample) {
                state.match = shape ? matchPosition(shape, route, state.sample, state.prior, state.priorMatch, state.speed) : null;
                movement(state, profile);
                if (state.match) {
                    const networkError = profile.error ?? 0;
                    const expectedError = 0.6 * networkError + 0.4 * (state.errorMean ?? networkError);
                    state.quality = (1 - state.match.residual / 155) * state.speedEvidence * clamp(1 - expectedError / 270, 0.55, 1);
                    const regularity = clamp(1 - (profile.jitter ?? 0) / 110, 0.7, 1);
                    state.horizon = clamp(((profile.cadence ?? 19) * 1.45 + (profile.latency ?? 0) * 0.4) * regularity * state.quality, 9, 55);
                }
            }
            if (state.match && shape) state.constraint = nextConstraint(state, context, now);
            return state;
        }
        function at(id, now) {
            const state = states.get(id);
            if (!state) return null;
            state.result = estimate(state, now);
            return state.result;
        }
        return { update, at, get: id => states.get(id), remove: id => states.delete(id), profile };
    }

    const VehiclePrediction = { createEngine, buildShape, locateStops, pointAt, distance };
    if (typeof module !== 'undefined' && module.exports) module.exports = VehiclePrediction;
    else scope.VehiclePrediction = VehiclePrediction;
})(globalThis);
