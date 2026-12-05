// Code generé par ia, controlé OK Bechir Abidi

// GTFS-Realtime validation: HTTP, protobuf decoding, entity types, freshness and identifiers matched against the
// associated static GTFS. An empty feed is not invalid: outside service hours many producers publish no entity.
import { decodeFeed, entityKinds } from './gtfsrt.mjs';

const FRESH_SECONDS = 15 * 60;
const STALE_SECONDS = 3 * 3600;

// Literal prefix that the producer adds to static identifiers (MBF options.*IdPrefix strips it).
export function detectPrefix(ids, known) {
    if (!known || !ids.length) return null;
    const counts = new Map();
    for (const id of ids) {
        if (known.has(id)) continue;
        for (let i = 1; i < Math.min(id.length, 33); i++) {
            if (!':_-.'.includes(id[i - 1])) continue;
            if (known.has(id.slice(i))) counts.set(id.slice(0, i), (counts.get(id.slice(0, i)) || 0) + 1);
        }
    }
    const best = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (!best || !/^[A-Za-z0-9:._-]{1,32}$/.test(best[0])) return null;
    return best[1] >= ids.length * 0.5 ? best[0] : null;
}

function ratio(ids, known, prefix) {
    if (!known || !ids.length) return null;
    const strip = id => prefix && id.startsWith(prefix) ? id.slice(prefix.length) : id;
    return Math.round(ids.filter(id => known.has(strip(id))).length / ids.length * 1000) / 1000;
}

export async function validateRealtime(client, url, { sets = null, now = Date.now() / 1000, maxBytes = 16 * 1048576 } = {}) {
    const result = { url, checkedAt: new Date(now * 1000).toISOString() };
    let response;
    try {
        response = await client.buffer(url, { maxBytes, headers: { Accept: 'application/x-protobuf, application/octet-stream;q=0.9, */*;q=0.1' }, timeout: 15000, totalTimeout: 45000 });
    } catch (error) {
        result.httpStatus = error.status || null;
        result.status = error.code === 'auth' ? 'auth' : error.code === 'ssrf' || error.code === 'url' ? 'blocked'
            : error.code === 'too-large' ? 'too-large' : error.status ? 'http-error' : 'unreachable';
        result.error = error.message;
        return result;
    }
    result.httpStatus = response.status;
    result.finalUrl = response.url;
    result.bytes = response.body.length;
    result.contentType = response.headers['content-type'] || null;
    let feed;
    try {
        feed = decodeFeed(response.body);
    } catch (error) {
        const text = response.body.subarray(0, 200).toString('utf8');
        result.status = /<(html|!doctype)|^\s*[{[]/i.test(text) ? 'not-protobuf' : 'decode-error';
        result.error = error.message;
        return result;
    }
    result.version = feed.header.version;
    result.incrementality = feed.header.incrementality || 0;
    result.timestamp = feed.header.timestamp || null;
    result.age = result.timestamp ? Math.round(now - result.timestamp) : null;
    result.kinds = entityKinds(feed);
    result.entities = feed.entities.length;

    const tripIds = [], routeIds = [], stopIds = [], vehicleIds = new Set();
    let vehiclesWithPosition = 0, latest = 0;
    for (const entity of feed.entities) {
        const tu = entity.tripUpdate, vp = entity.vehicle;
        for (const trip of [tu?.trip, vp?.trip]) {
            if (trip?.tripId) tripIds.push(trip.tripId);
            if (trip?.routeId) routeIds.push(trip.routeId);
        }
        for (const update of tu?.stopTimeUpdates || []) if (update.stopId) stopIds.push(update.stopId);
        if (vp?.stopId) stopIds.push(vp.stopId);
        if (vp) {
            const position = vp.position;
            if (position && Number.isFinite(position.latitude) && Number.isFinite(position.longitude) &&
                Math.abs(position.latitude) <= 90 && Math.abs(position.longitude) <= 180 && (position.latitude || position.longitude)) vehiclesWithPosition++;
            const id = vp.vehicle?.id || vp.vehicle?.label;
            if (id) vehicleIds.add(id);
            if (vp.timestamp > latest) latest = vp.timestamp;
        }
        if (tu?.timestamp > latest) latest = tu.timestamp;
        for (const selector of entity.alert?.informedEntities || []) {
            if (selector.routeId) routeIds.push(selector.routeId);
            if (selector.stopId) stopIds.push(selector.stopId);
            if (selector.trip?.tripId) tripIds.push(selector.trip.tripId);
        }
    }
    result.vehiclesWithPosition = vehiclesWithPosition;
    result.vehicleIds = vehicleIds.size;
    result.duplicateVehicles = result.kinds.vehicles > 0 && vehicleIds.size > 0 && vehicleIds.size < vehiclesWithPosition * 0.9;
    if (sets) {
        const prefixes = {
            trip: detectPrefix(tripIds.slice(0, 2000), sets.trips), route: detectPrefix(routeIds.slice(0, 2000), sets.routes),
            stop: detectPrefix(stopIds.slice(0, 4000), sets.stops)
        };
        result.prefixes = Object.fromEntries(Object.entries(prefixes).filter(([, value]) => value));
        result.match = { trips: ratio(tripIds, sets.trips, prefixes.trip), routes: ratio(routeIds, sets.routes, prefixes.route), stops: ratio(stopIds, sets.stops, prefixes.stop) };
    }

    const kinds = result.kinds;
    const data = kinds.tripUpdates + kinds.vehicles + kinds.alerts;
    if (!data) {
        result.status = 'empty';
        return result;
    }
    const age = result.age ?? (latest ? Math.round(now - latest) : null);
    if (kinds.vehicles + kinds.tripUpdates > 0 && age != null && age > STALE_SECONDS) {
        result.status = 'stale';
        return result;
    }
    if (kinds.vehicles && !vehiclesWithPosition && !kinds.tripUpdates) {
        result.status = 'no-position';
        return result;
    }
    const match = result.match;
    // Trips first (trip updates and vehicles), then routes for the feeds that only carry route identifiers.
    const decisive = match ? (match.trips ?? match.routes ?? match.stops) : null;
    if (decisive != null && decisive < 0.2 && !(kinds.alerts && !kinds.tripUpdates && !kinds.vehicles)) {
        result.status = 'unmatched';
        return result;
    }
    // Alerts may legitimately stay unchanged for hours; positions and trip updates should not.
    result.status = age != null && age > FRESH_SECONDS && kinds.alerts !== data ? 'lagging' : 'ok';
    return result;
}

// Entity types a validated feed provides (used to classify combined feeds).
export function providedTypes(check) {
    if (!check?.kinds) return [];
    const types = [];
    if (check.kinds.vehicles) types.push('vehiclePositions');
    if (check.kinds.tripUpdates) types.push('tripUpdates');
    if (check.kinds.alerts) types.push('serviceAlerts');
    return types;
}

export const USABLE = new Set(['ok', 'lagging', 'empty']);
