// Estimated vehicle positions from GTFS-RT TripUpdates and the static timetable.
//
// Only trips present (and not cancelled) in the producer's TripUpdates feed are placed: a vehicle is never invented
// from the timetable alone. Times follow the GTFS rules: a service day starts at "noon minus 12 h" local time in the
// network's time zone (correct on DST days), stop times may exceed 24:00:00, a delay propagates to the following
// stops until another update. The position is interpolated between the previous and the next stop along the shape
// (or in a straight line without shape); a trip that has not started or has ended is not shown.
import { distance, runs } from './model.mjs';

const SKIPPED = 1, NO_DATA = 2;
const CANCELED = 3, DELETED = 5;
const STOPPED_AT = 1, IN_TRANSIT_TO = 2;

const offsets = new Map();
function zoneFormatter(timeZone) {
    let formatter = offsets.get(timeZone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit' });
        offsets.set(timeZone, formatter);
    }
    return formatter;
}
function localParts(epochMs, timeZone) {
    const parts = Object.fromEntries(zoneFormatter(timeZone).formatToParts(new Date(epochMs)).map(part => [part.type, part.value]));
    return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute, second: +parts.second };
}
// Offset (seconds) of the zone at an instant: local wall time minus UTC.
export function zoneOffset(epochMs, timeZone) {
    const p = localParts(epochMs, timeZone);
    return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(epochMs / 1000) * 1000) / 1000;
}
// Service date "YYYYMMDD" of the local calendar day containing the instant.
export function localDate(epochMs, timeZone) {
    const p = localParts(epochMs, timeZone);
    return String(p.year).padStart(4, '0') + String(p.month).padStart(2, '0') + String(p.day).padStart(2, '0');
}
export function shiftDate(key, days) {
    const date = new Date(Date.UTC(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8) + days));
    return date.toISOString().slice(0, 10).replace(/-/g, '');
}
// Epoch seconds of the GTFS time origin of a service date: local noon minus 12 hours.
export function serviceOrigin(key, timeZone) {
    const noon = Date.UTC(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8), 12);
    return noon / 1000 - zoneOffset(noon, timeZone) - 12 * 3600;
}

export function serviceActive(model, serviceId, key) {
    const service = model.services.get(serviceId);
    return !!service && runs(service, key);
}

// Distance along the shape of each stop of a trip (monotonic projection), cached per shape and stop pattern.
function projections(model, trip) {
    const shape = trip.shape && model.shapes.get(trip.shape);
    if (!shape) return null;
    const { stop, dist } = trip.times;
    const key = trip.shape + ':' + stop.join(',');
    let cached = model.projections.get(key);
    if (cached) return cached;
    const n = stop.length;
    const out = new Float64Array(n);
    const { points, along, declared } = shape;
    const useDeclared = dist.every(Number.isFinite) && declared.every(Number.isFinite) && declared[declared.length - 1] > 0;
    if (useDeclared) {
        // shape_dist_traveled on both files: same unit, converted to metres along the drawn shape.
        const total = declared[declared.length - 1];
        for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(1, dist[i] / total)) * along[along.length - 1];
    } else {
        let from = 0;
        const segments = along.length - 1;
        for (let i = 0; i < n; i++) {
            const lat = model.stops.coordinates[2 * stop[i]], lon = model.stops.coordinates[2 * stop[i] + 1];
            let best = Infinity, bestAlong = along[from];
            // Search forward from the previous stop (loops and returns stay ordered), within a bounded window.
            for (let s = from; s < Math.min(segments, from + 4000); s++) {
                const [d, t] = segmentDistance(lat, lon, points[2 * s], points[2 * s + 1], points[2 * s + 2], points[2 * s + 3]);
                if (d < best) { best = d; bestAlong = along[s] + t * (along[s + 1] - along[s]); from = s; }
                if (best < 5 && d > 2000) break;
            }
            out[i] = Math.max(i ? out[i - 1] : 0, bestAlong);
        }
    }
    if (model.projections.size > 20000) model.projections.clear();
    model.projections.set(key, out);
    return out;
}

function segmentDistance(lat, lon, lat1, lon1, lat2, lon2) {
    const k = Math.cos(lat * Math.PI / 180);
    const ax = (lon1 - lon) * k, ay = lat1 - lat, bx = (lon2 - lon) * k, by = lat2 - lat;
    const dx = bx - ax, dy = by - ay;
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
    const x = ax + t * dx, y = ay + t * dy;
    return [Math.sqrt(x * x + y * y) * 111195, t];
}

function bearing(lat1, lon1, lat2, lon2) {
    const y = Math.sin((lon2 - lon1) * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180);
    const x = Math.cos(lat1 * Math.PI / 180) * Math.sin(lat2 * Math.PI / 180) -
        Math.sin(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.cos((lon2 - lon1) * Math.PI / 180);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function pointAlong(shape, metres) {
    const { points, along } = shape;
    let lo = 0, hi = along.length - 1;
    if (metres <= 0) return [points[0], points[1], bearing(points[0], points[1], points[2], points[3])];
    if (metres >= along[hi]) return [points[2 * hi], points[2 * hi + 1], bearing(points[2 * hi - 2], points[2 * hi - 1], points[2 * hi], points[2 * hi + 1])];
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (along[mid] <= metres) lo = mid; else hi = mid; }
    const t = (metres - along[lo]) / ((along[hi] - along[lo]) || 1);
    const lat1 = points[2 * lo], lon1 = points[2 * lo + 1], lat2 = points[2 * hi], lon2 = points[2 * hi + 1];
    return [lat1 + (lat2 - lat1) * t, lon1 + (lon2 - lon1) * t, bearing(lat1, lon1, lat2, lon2)];
}

// Absolute (epoch seconds) arrival and departure at each stop, after the real-time updates.
export function realtimeTimes(trip, origin, update) {
    const { arrival, departure, sequence, stop } = trip.times;
    const n = arrival.length;
    const arr = new Float64Array(n), dep = new Float64Array(n), skipped = new Uint8Array(n);
    const bySequence = new Map(), byStop = new Map();
    for (const item of update?.stopTimeUpdates || []) {
        if (item.stopSequence != null) bySequence.set(item.stopSequence, item);
        else if (item.stopId) byStop.set(item.stopId, item);
    }
    let delay = 0;
    for (let i = 0; i < n; i++) {
        const item = bySequence.get(sequence[i]) || byStop.get(trip.stopIds?.[i]);
        let a = origin + arrival[i] + delay, d = origin + departure[i] + delay;
        if (item?.scheduleRelationship === SKIPPED) skipped[i] = 1;
        else if (item?.scheduleRelationship === NO_DATA) delay = 0, a = origin + arrival[i], d = origin + departure[i];
        else if (item) {
            if (item.arrival?.time) { a = item.arrival.time; delay = a - origin - arrival[i]; }
            else if (item.arrival?.delay != null) { delay = item.arrival.delay; a = origin + arrival[i] + delay; }
            if (item.departure?.time) { d = item.departure.time; delay = d - origin - departure[i]; }
            else if (item.departure?.delay != null) { delay = item.departure.delay; d = origin + departure[i] + delay; }
            else d = Math.max(d, a);
        }
        arr[i] = a;
        dep[i] = Math.max(d, a);
    }
    return { arr, dep, skipped, stop };
}

// Position of one trip at `now` (epoch seconds), or null when it is not running.
export function tripPosition(model, trip, origin, update, now) {
    trip.stopIds ||= Array.from(trip.times.stop, index => model.stops.ids[index]);
    const { arr, dep, skipped } = realtimeTimes(trip, origin, update);
    const index = [];
    for (let i = 0; i < arr.length; i++) if (!skipped[i]) index.push(i);
    if (index.length < 2) return null;
    const first = index[0], last = index[index.length - 1];
    if (now < dep[first] || now >= arr[last]) return null;
    const coordinates = model.stops.coordinates;
    const at = i => [coordinates[2 * trip.times.stop[i]], coordinates[2 * trip.times.stop[i] + 1]];
    let previous = first, next = first;
    for (let k = 0; k < index.length - 1; k++) {
        const i = index[k], j = index[k + 1];
        if (now < arr[i]) break;
        previous = i; next = j;
        if (now < dep[i]) { next = i; break; }
        if (now < arr[j]) break;
    }
    const shape = trip.shape && model.shapes.get(trip.shape);
    const projected = shape && projections(model, trip);
    if (next === previous) {
        // Dwelling at a stop.
        const [lat, lon] = at(previous);
        const following = index[index.indexOf(previous) + 1];
        const point = projected ? pointAlong(shape, projected[previous]) : [lat, lon, bearing(lat, lon, ...at(following))];
        return { latitude: point[0], longitude: point[1], bearing: point[2], stopIndex: previous, status: STOPPED_AT };
    }
    const span = arr[next] - dep[previous];
    const fraction = span > 0 ? Math.max(0, Math.min(1, (now - dep[previous]) / span)) : 1;
    if (projected && projected[next] > projected[previous]) {
        const [latitude, longitude, heading] = pointAlong(shape, projected[previous] + fraction * (projected[next] - projected[previous]));
        return { latitude, longitude, bearing: heading, stopIndex: next, status: IN_TRANSIT_TO };
    }
    const [lat1, lon1] = at(previous), [lat2, lon2] = at(next);
    return { latitude: lat1 + (lat2 - lat1) * fraction, longitude: lon1 + (lon2 - lon1) * fraction, bearing: bearing(lat1, lon1, lat2, lon2),
        stopIndex: next, status: IN_TRANSIT_TO };
}

// Service date of a trip update: its start_date, otherwise today or yesterday (trips after midnight) when the
// service runs that day and the trip is within its time window.
function serviceDate(model, trip, update, nowMs, timeZone) {
    const declared = update.trip?.startDate;
    if (/^\d{8}$/.test(declared || '')) return declared;
    const today = localDate(nowMs, timeZone);
    for (const key of [today, shiftDate(today, -1)]) {
        if (!serviceActive(model, trip.service, key)) continue;
        const origin = serviceOrigin(key, timeZone);
        const { arrival, departure } = trip.times;
        const now = nowMs / 1000;
        if (now >= origin + departure[0] - 1800 && now <= origin + arrival[arrival.length - 1] + 3600) return key;
    }
    return null;
}

export function estimateVehicles(model, feed, { now = Date.now(), timeZone, prefix = '' } = {}) {
    const vehicles = [];
    const seen = new Set();
    const nowSeconds = Math.floor(now / 1000);
    const stats = { updates: 0, unknownTrip: 0, cancelled: 0, notRunning: 0, placed: 0 };
    for (const entity of feed.entities || []) {
        const update = entity.tripUpdate;
        if (!update?.trip?.tripId) continue;
        stats.updates++;
        if (entity.isDeleted || [CANCELED, DELETED].includes(update.trip.scheduleRelationship)) { stats.cancelled++; continue; }
        const tripId = update.trip.tripId.startsWith(prefix) ? update.trip.tripId.slice(prefix.length) : update.trip.tripId;
        const trip = model.trips.get(tripId);
        if (!trip) { stats.unknownTrip++; continue; }
        const date = serviceDate(model, trip, update, now, timeZone);
        const key = tripId + ':' + date;
        if (!date || seen.has(key)) { stats.notRunning++; continue; }
        trip.stopIds ||= Array.from(trip.times.stop, index => model.stops.ids[index]);
        const position = tripPosition(model, trip, serviceOrigin(date, timeZone), update, nowSeconds);
        if (!position) { stats.notRunning++; continue; }
        seen.add(key);
        stats.placed++;
        vehicles.push({
            entityId: 'est-' + update.trip.tripId + '-' + date,
            trip: { tripId: update.trip.tripId, startDate: date, routeId: update.trip.routeId || trip.route,
                directionId: update.trip.directionId ?? trip.direction ?? undefined, startTime: update.trip.startTime },
            latitude: position.latitude, longitude: position.longitude, bearing: Math.round(position.bearing),
            currentStopSequence: trip.times.sequence[position.stopIndex], stopId: trip.stopIds[position.stopIndex],
            currentStatus: position.status, timestamp: nowSeconds,
            // The vehicle of the trip update when the producer names it; otherwise a label that says it is estimated.
            vehicle: { id: update.vehicle?.id || 'est-' + update.trip.tripId, label: update.vehicle?.label || undefined }
        });
    }
    return { vehicles, stats };
}

export { distance };
