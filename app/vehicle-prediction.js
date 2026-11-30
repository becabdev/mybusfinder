(function (scope) {
    'use strict';

    const METRES_PER_DEGREE = Math.PI * 6371008.8 / 180;
    const CELL = 150;
    const MATCH_RADIUS = 65;
    const MAX_SPEED = 45;
    const MAX_CORRECTION_TIME = 30;
    const LEAD_CATCHUP_ACCELERATION = 4.8;
    const GPS_CORRECTION_RAMP = 0.2;
    const settings = Object.freeze({
        maxLeadSeconds: 3, startupLeadSeconds: 0.6, maxHorizonSeconds: 88,
        headerHorizonSeconds: 8, headingHorizonSeconds: 8, headingMaxMetres: 42
    });
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const longitudeDelta = (lon, origin) => ((lon - origin + 180) % 360 + 360) % 360 - 180;
    const angleError = (a, b) => Math.abs(longitudeDelta(a, b));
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

    function bearingAt(shape, progress) {
        const index = clamp(lowerBound(shape.points, progress, 'progress') - 1, 0, shape.segments.length - 1);
        const segment = shape.segments[index];
        if (progress >= segment.origin.progress + 7 && progress <= shape.points[index + 1].progress - 7) {
            return segment.bearing;
        }
        const a = pointAt(shape, progress - 7);
        const b = pointAt(shape, progress + 7);
        return (Math.atan2(longitudeDelta(b.longitude, a.longitude) * shape.lonScale,
            (b.latitude - a.latitude) * METRES_PER_DEGREE) * 180 / Math.PI + 360) % 360;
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
        const commercial = rawStops.filter(stop => String(stop.pickup_type) !== '1' || String(stop.drop_off_type) !== '1')
            .map(stop => ({ stopId: stop.stop_id, sequence: stop.stop_sequence }));
        return { locations, sequencesByStopId, commercial, terminal: locations.get(terminalSequence)?.progress ?? shape.length };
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

    function timingOf(record, now) {
        const receipt = record.receivedAt ?? now;
        const header = record.feedTimestamp;
        const measured = record.measuredAt;
        const gpsTime = Number.isFinite(measured) && measured <= receipt &&
            (!Number.isFinite(header) || measured <= header + 5) ? measured : null;
        const feedTime = Number.isFinite(header) && header <= receipt ? header : null;
        const time = gpsTime ?? (measured == null ? feedTime : null);
        const source = gpsTime !== null ? 'GPS' : time !== null ? 'flux' : null;
        const latency = time === null ? null : receipt - time;
        // These intervals are parts of the same age. Age and request duration can overlap them.
        const publication = latency === null || feedTime === null ? null : clamp(feedTime - time, 0, latency);
        const delivery = publication === null ? null : latency - publication;
        const proxy = record.proxyFetchedAt;
        const afterProxy = latency !== null && Number.isFinite(proxy) && proxy >= (feedTime ?? time) && proxy <= receipt ? receipt - proxy : null;
        const cacheAge = number(record.cacheAge);
        const cache = latency !== null && cacheAge >= 0 ? Math.min(afterProxy ?? delivery ?? latency, cacheAge) : null;
        return { time, source, latency, publication, delivery, afterProxy, cache, receipt,
            request: record.requestDuration ?? null };
    }

    function sameJourney(a, b) {
        if (!a?.tripId || a.tripId !== b?.tripId) return false;
        const agrees = (x, y) => x == null || x === '' || y == null || y === '' || String(x) === String(y);
        const clock = value => typeof value === 'string' ? value.replace(/^0+(?=\d+:)/, '') : value;
        return agrees(a.routeId, b.routeId) && agrees(a.directionId, b.directionId) &&
            agrees(a.startDate, b.startDate) && agrees(clock(a.startTime), clock(b.startTime));
    }

    function sampleOf(record, route, timing, now) {
        const { time, source } = timing;
        if (time === null || time > now + 0.05) return null;
        const vehicle = record.vehicle;
        const reportedSpeed = number(vehicle.position?.speed);
        const bearing = number(vehicle.position?.bearing);
        const status = { INCOMING_AT: 0, STOPPED_AT: 1, IN_TRANSIT_TO: 2 }[vehicle.currentStatus] ?? vehicle.currentStatus;
        return { latitude: record.latitude, longitude: record.longitude, time, source,
            reportedSpeed: reportedSpeed >= 0 && reportedSpeed <= MAX_SPEED ? reportedSpeed : null,
            bearing: bearing >= 0 && bearing < 360 ? bearing : null,
            status, sequence: stopSequence(vehicle, route) };
    }

    function physicallyReachable(from, to) {
        return distance(from, to) <= MAX_SPEED * (to.time - from.time) + MATCH_RADIUS;
    }

    function headingIsReliable(sample, prior) {
        if (sample.bearing === null || !(sample.reportedSpeed >= 1) || sample.status === 0 || sample.status === 1) return false;
        if (!prior) return true;
        const dt = sample.time - prior.time;
        const span = distance(sample, prior);
        if (dt < 2 || dt > 45 || span < 4) return false;
        const east = longitudeDelta(sample.longitude, prior.longitude) * Math.cos((sample.latitude + prior.latitude) * Math.PI / 360);
        const direction = Math.atan2(east, sample.latitude - prior.latitude) * 180 / Math.PI;
        return angleError(direction, sample.bearing) <= 35 &&
            Math.abs(sample.reportedSpeed - span / dt) <= Math.max(3, sample.reportedSpeed * 0.5);
    }

    function movement(state, profile) {
        const { sample, match, prior, priorMatch } = state;
        const dt = prior ? sample.time - prior.time : 0;
        const displacement = match && priorMatch && dt >= 1 && dt <= 90 ? match.progress - priorMatch.progress : null;
        const measured = displacement !== null && (dt >= 2 || displacement >= 4) && displacement >= -12 && displacement <= MAX_SPEED * dt + 8
            ? clamp(displacement / dt, 0, MAX_SPEED) : null;
        const stationary = dt >= 2 && dt <= 90 && Math.abs(displacement ?? 0) <= Math.max(4, dt * 0.28) &&
            distance(sample, prior) <= Math.min(8, Math.max(4, dt * 0.28));
        let reported = sample.reportedSpeed;
        let agreement = 1;
        if (measured !== null && reported !== null) {
            const difference = Math.abs(reported - measured);
            const tolerance = Math.max(3, measured * 0.45);
            const consistent = difference <= tolerance;
            profile.speedTrust = ema(profile.speedTrust, Number(consistent), 0.05);
            if (!consistent) {
                const age = (state.record.receivedAt ?? sample.time) - sample.time;
                if (reported === 0 || stationary) reported = null;
                else if (difference > 9) {
                    // Two consistent speed readings can still describe current motion after an irregular interval.
                    const stable = prior.reportedSpeed !== null && Math.abs(prior.reportedSpeed - reported) <= Math.max(2, reported * 0.2);
                    if (age > 8 || !stable) reported = null;
                    else agreement = 0.8;
                } else if (state.error <= 22 && state.error !== null && age >= 10) {
                    // A late instantaneous speed should not override a trajectory confirmed by its dated position.
                    agreement = (tolerance / difference) ** 2;
                }
            }
        }
        const smoothed = measured === null ? null : ema(state.observedSpeed, measured, 0.65);
        const weight = (0.25 + 0.4 * profile.speedTrust + (dt > 25 ? 0.14 : 0)) * agreement;
        const fused = reported === null ? smoothed : smoothed === null ? reported : weight * reported + (1 - weight) * smoothed;
        const brakingToZero = sample.reportedSpeed === 0 && prior?.reportedSpeed >= 1.5 && measured !== null &&
            (sample.status === 0 || (profile.speedTrust >= 0.6 && measured < state.speed * 0.65));
        const accelerating = dt >= 3 && dt <= 18 && measured !== null && state.speed > 0.65 && !stationary;
        state.trend = accelerating ? clamp((fused - state.speed) / dt, -0.28, 0.22) : 0;
        state.observedSpeed = smoothed;
        state.stationary = stationary || brakingToZero || sample.status === 1 || (sample.reportedSpeed === 0 && fused <= 0.65);
        state.speed = state.stationary ? 0 : fused ?? 0;
        state.method = measured === null ? 'GPS' : reported === null ? 'Δ GPS' : 'GPS + Δ GPS';
        state.speedEvidence = stationary ? 0.9 : measured !== null ? (reported === null ? 0.84 : 1)
            : reported !== null ? (sample.bearing !== null ? 0.82 : 0.70) : 0;
        if (state.stationary) state.speedEvidence = 1;
    }

    function nextConstraint(state, context) {
        const { match, sample } = state;
        const { route, updateTimestamp } = context;
        const stops = context.stops ?? route?.commercial ?? [];
        const terminal = route?.terminal ?? context.shape.length;
        if (match.progress >= terminal - 2) return { limit: match.progress, reason: 'terminus' };
        for (const stop of stops) {
            if (stop.pickup === false && stop.dropoff === false) continue;
            const location = route?.locations.get(Number(stop.sequence));
            if (!location || location.stopId !== stop.stopId) {
                if (sample.sequence != null && Number(stop.sequence) === sample.sequence) {
                    return { limit: match.progress, reason: 'arrêt non raccordé' };
                }
                continue;
            }
            if (location.progress < match.progress - 4) continue;
            if (sample.sequence != null && Number(stop.sequence) < sample.sequence && match.progress >= location.progress - 30) continue;
            const arrival = stop.arrivalTime ?? stop.departureTime;
            return { limit: Math.min(terminal, Math.max(match.progress, location.progress)), arrival,
                realtime: stop.realtime, updateTimestamp: stop.realtime ? updateTimestamp : undefined, reason: 'prochain arrêt' };
        }
        return { limit: terminal, reason: 'terminus' };
    }

    function gps(state, reason, confidence = 0) {
        const { record } = state;
        return { latitude: record.latitude, longitude: record.longitude, mode: 'gps', reason, confidence,
            measuredAt: state.sample?.time ?? record.measuredAt, speed: 0, displacement: 0, horizon: 0, lead: 0 };
    }

    function compileAdvice(begins, cruiseUntil, horizon) {
        const start = Math.max(0, begins);
        const end = Math.min(horizon, begins + 75);
        if (end <= start) return null;
        const factor = t => clamp((begins + 75 - t) / 15, 0, 1) *
            (1 - Math.max(0, t - cruiseUntil) / (horizon - cruiseUntil));
        let from = start, integral = 0;
        const pieces = [];
        // On each interval the two linear weights have a quadratic product.
        for (const to of [cruiseUntil, begins + 60, end].sort((a, b) => a - b)) {
            if (to <= from || to > end) continue;
            const length = to - from;
            const initial = factor(from), middle = factor((from + to) / 2), last = factor(to);
            const quadratic = 2 * (initial + last - 2 * middle) / length ** 2;
            const linear = (last - initial) / length - quadratic * length;
            pieces.push({ from, to, initial, linear, quadratic, integral });
            integral += length * (initial + length * (linear / 2 + length * quadratic / 3));
            from = to;
        }
        return { start, end, pieces, integral };
    }

    function headingStop(sample, record, context) {
        const { stopCoordinates, stops } = context;
        if (!sample || !stopCoordinates) return null;
        const stopId = record.vehicle.stopId || (sample.sequence != null && stops?.find(stop => Number(stop.sequence) === sample.sequence)?.stopId);
        return stopId && Object.hasOwn(stopCoordinates, stopId) ? stopCoordinates[stopId] : null;
    }

    function compileHeading(state, config) {
        const { sample, prior, speed } = state;
        if (!headingIsReliable(sample, prior)) return null;
        const azimuth = sample.bearing * Math.PI / 180;
        const north = Math.cos(azimuth);
        const east = Math.sin(azimuth);
        const latitudeScale = Math.max(0.001, Math.cos(sample.latitude * Math.PI / 180));
        const stop = state.headingStop;
        let limit = config.headingMaxMetres;
        let reason = state.context.shapeStatus ?? 'tracé indisponible';
        if (stop) {
            const x = longitudeDelta(number(stop.lon), sample.longitude) * latitudeScale * METRES_PER_DEGREE;
            const y = (number(stop.lat) - sample.latitude) * METRES_PER_DEGREE;
            const along = x * east + y * north;
            if (along >= -3 && along < limit && Math.abs(x * north - y * east) < 18) {
                limit = Math.max(0, along - 3);
                reason = 'arrêt proche sans tracé';
            }
        }
        const horizon = Math.min(config.maxHorizonSeconds, config.headingHorizonSeconds, 2 * limit / speed,
            sample.source === 'flux' ? config.headerHorizonSeconds : Infinity);
        return horizon > 0 ? { horizon, speed, bearing: sample.bearing, reason, north: north / METRES_PER_DEGREE,
            east: east / (METRES_PER_DEGREE * latitudeScale) } : null;
    }

    function compileLead(state, profile, config, curve) {
        if (state.sample.source !== 'GPS' || state.sample.status === 0 || !config.maxLeadSeconds) return null;
        const error = state.errorMean ?? profile.error ?? 0;
        const jitter = state.jitter ?? profile.jitter ?? 0;
        const latency = state.latency ?? 0;
        const stable = state.priorMatch && state.motionCount >= 2;
        const timing = clamp((latency - 3) / 9, 0, 1) * clamp(1 - (state.latencyJitter ?? 0) / 12, 0, 1);
        const motion = clamp(1 + Math.min(0, state.trend) / 0.22, 0, 1);
        const candidate = (stable ? config.maxLeadSeconds : Math.min(config.startupLeadSeconds, config.maxLeadSeconds)) *
            timing * motion * clamp((state.quality - 0.64) / 0.3, 0, 1) *
            clamp(1 - error / 45, 0, 1) * clamp(1 - jitter / 15, 0, 1);
        if (candidate < 0.01) return null;
        const end = Math.min(curve.cruiseUntil, curve.approach / (curve.speed * 1.2) - candidate);
        if (end <= 2) return null;
        // Keep prediction time increasing even when the lead fades quickly before a stop.
        const magnitude = Math.min(candidate, end / 2);
        return { magnitude, end, fadeLength: Math.min(end, Math.max(5, 2 * magnitude)) };
    }

    function compileTrajectory(state, profile, config) {
        const { match, sample, context, constraint, cruiseUntil, horizon, trend } = state;
        if (!sample || state.blocked || state.stationary || state.quality < 0.43 || state.speed < 0.65) return null;
        if (!context.shape) return compileHeading(state, config);
        if (!match || !constraint || horizon <= 0) return null;
        const { limit, arrival, realtime, updateTimestamp, reason } = constraint;
        const remaining = Math.max(0, limit - match.progress);
        if (remaining <= 0.25) return null;
        const braking = Math.min(remaining, clamp(state.speed ** 2 / 2.6, 7, 85));
        let speed = state.speed;
        let method = state.method;
        let advice = null, adjustment = 0;
        const timeToStop = arrival - sample.time;
        if (sample.source === 'GPS' && timeToStop >= 6 && timeToStop <= 300) {
            const etaSpeed = remaining / timeToStop;
            if (etaSpeed >= speed * 0.45 && etaSpeed <= speed * 1.75) {
                if (!realtime) {
                    speed += 0.12 * (etaSpeed - speed);
                    method += ' + GTFS';
                } else if (Number.isFinite(updateTimestamp)) {
                    advice = compileAdvice(updateTimestamp - sample.time, cruiseUntil, horizon);
                    adjustment = 0.26 * (etaSpeed - speed);
                }
            }
        }
        const curve = { shape: context.shape, origin: match.progress, braking, approach: remaining - braking,
            cruiseUntil, horizon, fadeLength: horizon - cruiseUntil, speed, trend, advice, adjustment, reason, method };
        curve.lead = compileLead(state, profile, config, curve);
        return curve;
    }

    function trajectoryAt(curve, age) {
        const time = clamp(age, 0, curve.horizon);
        const fadeTime = Math.max(0, time - curve.cruiseUntil);
        const fade = 1 - fadeTime / curve.fadeLength;
        const trendTime = Math.min(time, 6);
        const trendDistance = curve.trend * trendTime ** 2 * (0.5 - trendTime / 18);
        let travel = curve.speed * (time - fadeTime ** 2 / (2 * curve.fadeLength)) + trendDistance;
        let speed = curve.speed * fade + curve.trend * trendTime * (1 - trendTime / 6);
        let usingAdvice = false;
        const { advice } = curve;
        if (advice && time >= advice.start) {
            if (time < advice.end) {
                const piece = advice.pieces.find(piece => time <= piece.to);
                const dt = time - piece.from;
                travel += curve.adjustment * (piece.integral + dt * (piece.initial + dt * (piece.linear / 2 + dt * piece.quadratic / 3)));
                speed += curve.adjustment * (piece.initial + dt * (piece.linear + dt * piece.quadratic));
                usingAdvice = true;
            } else {
                travel += curve.adjustment * advice.integral;
            }
        }
        const fraction = clamp((travel - curve.approach) / (2 * curve.braking), 0, 1);
        const displacement = fraction ? curve.approach + curve.braking * (2 * fraction - fraction ** 2) : travel;
        return { progress: curve.origin + displacement, speed: age >= curve.horizon ? 0 : speed * (1 - fraction),
            stopped: fraction === 1, usingAdvice };
    }

    function estimate(state, now, withLead = true) {
        const { sample, match, context, trajectory } = state;
        if (state.blocked) return gps(state, state.blocked);
        if (!sample) return gps(state, 'heure GPS indisponible');
        if (state.stationary) return gps(state, 'immobilisation mesurée', state.quality);
        if (sample === state.startupFallback?.sample && context.shape === state.startupFallback.shape) {
            return gps(state, state.startupFallback.reason);
        }
        if (context.shape && !match) return gps(state, 'raccordement ambigu ou hors tracé');
        const age = Math.max(0, now - sample.time);
        const { quality, horizon, cruiseUntil } = state;
        if (!trajectory) return gps(state, !context.shape ? context.shapeStatus ?? 'cap ou tracé indisponible' :
            !state.speedEvidence ? 'vitesse inexploitable' : quality < 0.43 ? 'confiance insuffisante' :
                state.speed < 0.65 ? 'vitesse trop faible' : state.constraint.reason, quality);
        if (!trajectory.shape) {
            const time = Math.min(age, trajectory.horizon);
            const fade = 1 - time / trajectory.horizon;
            const displacement = trajectory.speed * time * (1 + fade) / 2;
            return { latitude: clamp(sample.latitude + trajectory.north * displacement, -90, 90),
                longitude: longitudeDelta(sample.longitude + trajectory.east * displacement, 0),
                speed: trajectory.speed * fade, bearing: trajectory.bearing, horizon: time, lead: 0,
                confidence: quality * fade, measuredAt: sample.time, displacement,
                mode: fade > 0 ? 'estimated' : 'limited', method: 'GPS + cap', reason: trajectory.reason };
        }
        const time = Math.min(age, horizon);
        const fade = 1 - Math.max(0, time - cruiseUntil) / (horizon - cruiseUntil);
        const confidence = age >= horizon ? 0 : quality * (1 - 0.24 * time / horizon) * fade;
        let lead = 0, rate = 1;
        const envelope = withLead && trajectory.lead;
        if (envelope && age < envelope.end) {
            const weight = Math.min(1, (envelope.end - age) / envelope.fadeLength);
            lead = envelope.magnitude * weight ** 2 * (3 - 2 * weight);
            rate -= envelope.magnitude * 6 * weight * (1 - weight) / envelope.fadeLength;
        }
        const { progress, speed, stopped, usingAdvice } = trajectoryAt(trajectory, time + lead);
        const limited = age >= horizon;
        return { ...pointAt(context.shape, progress), shape: context.shape, progress, displacement: progress - match.progress, confidence,
            speed: speed * rate, measuredAt: sample.time, horizon: time + lead, lead,
            mode: stopped ? 'stop' : limited ? 'limited' : 'estimated',
            reason: stopped ? trajectory.reason : limited ? 'horizon épuisé' : sample.source === 'flux' ? 'heure du flux seule' : '',
            method: trajectory.method + (usingAdvice ? ' + GTFS-RT' : '') };
    }

    function createEngine(options = {}) {
        const config = {};
        for (const [key, value] of Object.entries(settings)) {
            const maximum = key.endsWith('LeadSeconds') ? 5 : value;
            const minimum = key === 'maxHorizonSeconds' ? 8 : 0;
            config[key] = Number.isFinite(options[key]) ? clamp(options[key], minimum, maximum) : value;
        }
        const states = new Map();
        const profile = { cadence: null, jitter: null, latency: null, speedTrust: 0.65, error: null };
        function update(id, context, now) {
            let state = states.get(id);
            const { record: received, instance, shape, route } = context;
            let record = received;
            const sameVehicle = state && state.record.identity === record.identity;
            const changedJourney = sameVehicle && state.instance !== instance;
            if (changedJourney && state.sample?.source === 'GPS' && Number.isFinite(record.measuredAt) && record.measuredAt < state.sample.time) {
                state.lastReceived = record;
                state.observation = 'mesure hors ordre pour une autre course';
                return state;
            }
            const previousPosition = sameVehicle && state.published ? positionAt(state, now) : null;
            if (!sameVehicle || changedJourney) {
                state = { instance, record, context, sample: null, prior: null, match: null, priorMatch: null, observedSpeed: null,
                    speed: 0, speedEvidence: 0, cadence: null, latency: null, latencyJitter: null,
                    jitter: null, error: null, errorMean: null, motionCount: 0,
                    published: Boolean(previousPosition) };
                states.set(id, state);
            }
            const geometryChanged = shape !== state.context.shape || route !== state.context.route;
            const previousRecord = state.record;
            const previousBlock = state.blocked;
            const previousStatus = state.context.shapeStatus;
            const previousConstraint = state.constraint;
            let timing = record === state.record && state.timing ? state.timing : timingOf(record, now);
            let sample = sampleOf(record, route, timing, now);
            if (sample?.source === 'flux' && state.sample) {
                const datedPositionStillUsable = state.sample.source === 'GPS' && now - state.sample.time <= config.maxHorizonSeconds;
                const repeatedCoordinates = distance(sample, state.sample) < 2;
                if (datedPositionStillUsable || repeatedCoordinates) sample = null;
            }
            if (received !== state.lastReceived) {
                state.lastReceived = received;
                state.observation = !sample ? (received.measuredAt == null ? 'heure GPS manquante' : 'heure GPS incohérente')
                    : sample.source === 'flux' ? 'heure du flux seule'
                    : sample.time < state.sample?.time ? 'mesure hors ordre'
                    : sample.time === state.sample?.time ? (distance(sample, state.sample) > 3
                        ? 'coordonnées contradictoires au même timestamp' : 'mesure répétée') : 'nouvelle mesure';
            }
            const betterTimestamp = sample?.source === 'GPS' && state.sample?.source === 'flux' && sample.time === state.sample.time;
            if (state.sample && (sample ? sample.time <= state.sample.time && !betterTimestamp : now - state.sample.time <= 90)) {
                // A packet cannot replace an observed position or velocity without a newer valid GPS time.
                record = state.record;
                timing = state.timing;
                sample = state.sample;
            } else if (state.sample && !sample) {
                state.sample = state.prior = state.match = state.priorMatch = state.observedSpeed = null;
            }
            if (state.sample && sample?.time > state.sample.time) {
                // Keep an impossible GPS displacement out of the motion history until the next point supports it.
                const suspect = state.suspect;
                if (!physicallyReachable(state.sample, sample) &&
                    !(suspect && sample.time > suspect.time && physicallyReachable(suspect, sample))) {
                    if (!suspect || sample.time > suspect.time) state.suspect = sample;
                    state.observation = 'position GPS incohérente, confirmation attendue';
                    record = state.record;
                    timing = state.timing;
                    sample = state.sample;
                } else {
                    if (suspect && !physicallyReachable(state.sample, sample)) {
                        state.sample = state.prior = state.match = state.priorMatch = state.observedSpeed = null;
                        state.motionCount = 0;
                    }
                    state.suspect = null;
                }
            }
            const fresh = sample && (!state.sample || sample.time > state.sample.time || betterTimestamp);
            if (fresh) {
                state.error = null;
                state.reconciliation = null;
                const previous = state.sample;
                if (previous && sample.source === 'GPS' && previous.source === 'GPS' && sample.time - previous.time <= 90) {
                    const interval = sample.time - previous.time;
                    if (interval >= 1) {
                        state.motionCount++;
                        state.jitter = ema(state.jitter, Math.abs(interval - (state.cadence ?? interval)), 0.25);
                        state.cadence = ema(state.cadence, interval, 0.25);
                        profile.jitter = ema(profile.jitter, Math.abs(interval - (profile.cadence ?? interval)), 0.06);
                        profile.cadence = ema(profile.cadence, interval, 0.06);
                    }
                    const predicted = estimate(state, sample.time, false);
                    if (shape === state.context.shape && predicted.mode !== 'gps') {
                        state.error = distance(predicted, sample);
                        state.reconciliation = { measuredAt: sample.time, expected: predicted, error: state.error };
                        if (predicted.mode === 'estimated') {
                            state.errorMean = ema(state.errorMean, Math.min(180, state.error), 0.22);
                            profile.error = ema(profile.error, Math.min(180, state.error), 0.04);
                        }
                    }
                    state.prior = previous;
                    state.priorMatch = state.match;
                } else {
                    state.prior = previous?.source === 'flux' && sample.source === 'flux' && sample.time - previous.time <= 45 ? previous : null;
                    state.priorMatch = state.observedSpeed = null;
                    state.motionCount = 0;
                }
                state.sample = sample;
                if (sample.source === 'GPS') {
                    const latency = clamp(timing.latency, 0, 90);
                    state.latencyJitter = ema(state.latencyJitter, Math.abs(latency - (state.latency ?? latency)), 0.25);
                    state.latency = ema(state.latency, latency, 0.24);
                    profile.latency = ema(profile.latency, latency, 0.035);
                }
            }
            if (geometryChanged && state.sample) {
                state.sample.sequence = stopSequence(record.vehicle, route);
                state.priorMatch = shape && state.prior ? matchPosition(shape, route, state.prior, null, null, 0) : null;
                state.observedSpeed = null;
            }
            state.blocked = sample ? null : state.observation;
            state.record = record;
            state.timing = timing;
            state.context = context;
            if ((fresh || geometryChanged) && state.sample) {
                state.match = shape ? matchPosition(shape, route, state.sample, state.prior, state.priorMatch, state.speed) : null;
                movement(state, profile);
                state.quality = state.speedEvidence * (sample.source === 'flux' ? 0.66 : 1);
                if (state.match) {
                    const networkError = profile.error ?? 0;
                    const expectedError = 0.6 * networkError + 0.4 * (state.errorMean ?? networkError);
                    state.quality *= (1 - state.match.residual / 155) * clamp(1 - expectedError / 320, 0.55, 1);
                    const cadence = state.cadence ?? profile.cadence ?? 34;
                    const latency = state.latency ?? profile.latency ?? 0;
                    const regularity = clamp(1 - (state.jitter ?? profile.jitter ?? 0) / 120, 0.68, 1);
                    const trust = clamp((state.quality - 0.43) / 0.45, 0, 1);
                    // Only a matched history can establish that a late stream is regularly late.
                    const knownMotion = state.priorMatch && state.cadence && state.quality >= 0.63;
                    const expectedAge = clamp(cadence + Math.min(latency, knownMotion ? 45 : 22), 10, 78);
                    const distanceLimit = 1150 / Math.max(1, state.speed);
                    const maximum = sample.source === 'flux' ? Math.min(config.headerHorizonSeconds, config.maxHorizonSeconds) : config.maxHorizonSeconds;
                    state.cruiseUntil = Math.min(maximum * (sample.source === 'flux' ? 0.25 : 0.9),
                        clamp(expectedAge * regularity * (0.5 + 0.5 * trust), 5, Math.min(78, distanceLimit)));
                    state.horizon = Math.min(maximum, state.cruiseUntil + 9 + 11 * trust);
                }
            }
            if (state.match && shape) state.constraint = nextConstraint(state, context);
            else state.constraint = null;
            const stop = shape ? null : headingStop(sample, record, context);
            const stopChanged = state.headingStop !== stop;
            state.headingStop = stop;
            const next = state.constraint;
            const changed = fresh || geometryChanged || stopChanged || previousBlock !== state.blocked || previousStatus !== context.shapeStatus ||
                (!state.trajectory && (previousRecord.latitude !== record.latitude || previousRecord.longitude !== record.longitude)) ||
                next?.limit !== previousConstraint?.limit || next?.arrival !== previousConstraint?.arrival ||
                next?.updateTimestamp !== previousConstraint?.updateTimestamp || next?.realtime !== previousConstraint?.realtime ||
                next?.reason !== previousConstraint?.reason;
            if (changed) {
                state.trajectory = compileTrajectory(state, profile, config);
                reconcilePosition(state, previousPosition, now, changedJourney, geometryChanged && !fresh, config.startupLeadSeconds);
            }
            return state;
        }
        function at(id, now) {
            const state = states.get(id);
            return state ? positionAt(state, now) : null;
        }
        function initialPosition(id, now, displayed) {
            const state = states.get(id);
            if (!state) return null;
            state.published = true;
            state.correction = null;
            state.positionOrigin = 'position initiale';
            const current = estimate(state, now);
            const oldHeading = current.mode === 'limited' && !current.shape && now - state.sample.time > current.horizon + 3;
            if (oldHeading || (current.shape && current.confidence < 0.43)) {
                state.startupFallback = { sample: state.sample, shape: state.context.shape, reason: 'mesure trop ancienne au démarrage' };
            }
            if (displayed) {
                reconcilePosition(state, { ...displayed, speed: 0, mode: 'gps' }, now, false, false, config.startupLeadSeconds);
                return positionAt(state, now);
            }
            if (state.startupFallback?.sample === state.sample) return positionAt(state, now);
            return { ...current, active: current.speed > 0, origin: state.positionOrigin };
        }
        function referenceAt(id, now, withLead = true) {
            const state = states.get(id);
            return state ? estimate(state, now, withLead) : null;
        }
        return { update, at, initialPosition, referenceAt, config,
            get: id => states.get(id), remove: id => states.delete(id), profile };
    }

    function reconcilePosition(state, previous, now, changedJourney, geometryOnly, startupLeadSeconds) {
        state.correction = null;
        state.positionOrigin = 'nouveau modèle';
        if (!previous) return;
        const target = estimate(state, now);
        const gap = distance(previous, target);
        const shape = target.shape && target.shape === previous.shape ? target.shape : null;
        const limit = shape ? 65 : 40;
        if (geometryOnly && previous.mode === 'gps' && target.shape && gap > limit && target.confidence < 0.52) {
            state.startupFallback = { sample: state.sample, shape: target.shape, reason: 'confiance insuffisante après chargement du tracé' };
            state.positionOrigin = 'GPS conservé à l’arrivée du tracé';
            return;
        }
        const along = shape ? previous.progress - target.progress : 0;
        const speedChange = shape ? Math.abs(previous.speed - target.speed) : 0;
        if (gap <= 0.01 && Math.abs(along) <= 0.01 && speedChange <= 0.08) return;

        // Extend large corrections instead of replacing an existing pose at reception.
        const distanceToRecover = Math.max(gap, Math.abs(along));
        const speedBudget = clamp(MAX_SPEED - target.speed - 4, 8, 26);
        const correctionSpeed = clamp(Math.max(previous.speed, target.speed, distanceToRecover / 4), 5, speedBudget);
        const easingFactor = shape ? 1.5 : 1 / (1 - GPS_CORRECTION_RAMP);
        let duration = Math.min(MAX_CORRECTION_TIME, 0.55 + easingFactor * distanceToRecover / correctionSpeed);
        // Large confirmed relocations may take longer than ordinary tracking corrections.
        const minimumDuration = easingFactor * distanceToRecover / speedBudget;
        duration = Math.max(minimumDuration, duration);
        if (shape && along < 0 && target.lead > startupLeadSeconds) {
            duration = Math.max(duration, Math.sqrt(6 * distanceToRecover / LEAD_CATCHUP_ACCELERATION));
        }
        let path;
        let projection = target;
        if (shape) {
            if (along > 0 && target.speed > 1) {
                duration = Math.max(duration, Math.min(MAX_CORRECTION_TIME, 1.6 * along / target.speed));
            }
            let end = estimate(state, now + duration);
            if (along > 0 && end.progress < previous.progress && end.speed > 0 && duration < MAX_CORRECTION_TIME) {
                duration = MAX_CORRECTION_TIME;
                end = estimate(state, now + duration);
            }
            const span = end.progress - previous.progress;
            const rate = span / duration;
            // Limit Hermite tangents to keep the progress between both endpoints.
            // A vehicle with excess lead can slow down while its reference catches up.
            const tangentLimit = 3 * Math.max(0, rate);
            path = { shape, origin: previous.progress, span,
                fromSpeed: clamp(previous.speed, 0, tangentLimit), toSpeed: clamp(end.speed, 0, tangentLimit) };
            projection = pointAt(shape, previous.progress);
        }
        state.correction = { start: now, duration, path,
            lat: previous.latitude - projection.latitude, lon: longitudeDelta(previous.longitude, projection.longitude), gap };
        state.positionOrigin = changedJourney ? 'raccordement après changement de course'
            : gap > limit ? 'recalage progressif du modèle' : 'correction du modèle';
    }

    function positionAt(state, now) {
        const position = estimate(state, now);
        const correction = state.correction;
        const phase = correction ? clamp((now - correction.start) / correction.duration, 0, 1) : 1;
        position.active = position.speed > 0 || phase < 1;
        position.origin = state.positionOrigin;
        if (phase === 1) return position;
        if (position.mode === 'gps') position.mode = 'estimated';
        const remainder = 1 - phase;
        const { path, duration } = correction;
        let weight, point = position;
        if (path) {
            const blend = phase ** 2 * (1 + 2 * remainder);
            weight = remainder ** 2 * (1 + 2 * phase);
            const progress = path.origin + path.span * blend +
                duration * phase * remainder * (path.fromSpeed * remainder - path.toSpeed * phase);
            position.correction = progress - position.progress;
            position.progress = progress;
            position.speed = 6 * phase * remainder * path.span / duration +
                path.fromSpeed * remainder * (1 - 3 * phase) + path.toSpeed * phase * (3 * phase - 2);
            point = pointAt(path.shape, progress);
        } else {
            const ramp = GPS_CORRECTION_RAMP;
            const cruise = 1 - ramp;
            // Ease into and out of the displacement, with a constant speed in between.
            if (phase < ramp) weight = 1 - phase ** 2 / (2 * ramp * cruise);
            else if (remainder < ramp) weight = remainder ** 2 / (2 * ramp * cruise);
            else weight = (remainder - ramp / 2) / cruise;
            position.correction = correction.gap * weight;
            if (!position.shape && position.bearing == null) {
                position.speed = Math.min(1, phase / ramp, remainder / ramp) * correction.gap / (duration * cruise);
            }
        }
        position.latitude = point.latitude + correction.lat * weight;
        position.longitude = longitudeDelta(point.longitude + correction.lon * weight, 0);
        return position;
    }

    function turnTowards(previous, target, fraction = 1) {
        return Number.isFinite(previous) ? previous + longitudeDelta(target, previous) * fraction : target;
    }

    const VehiclePrediction = { createEngine, buildShape, locateStops, pointAt, bearingAt, distance, sameJourney, settings, timingOf, turnTowards };
    if (typeof module !== 'undefined' && module.exports) module.exports = VehiclePrediction;
    else scope.VehiclePrediction = VehiclePrediction;
})(globalThis);
