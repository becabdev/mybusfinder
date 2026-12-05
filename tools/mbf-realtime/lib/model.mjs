// Compact in-memory model of a GTFS archive for position estimation: calendars, trips, stop times (typed arrays per
// trip, sorted by stop_sequence), stop coordinates and shapes with cumulative distances.
import { openZip } from '../../mbf-catalog/lib/zip.mjs';
import { rows } from '../../mbf-catalog/lib/csv.mjs';

export class ModelError extends Error {}

const R = 6371008.8;
const RAD = Math.PI / 180;
export function distance(lat1, lon1, lat2, lon2) {
    const x = (lon2 - lon1) * RAD * Math.cos((lat1 + lat2) / 2 * RAD);
    const y = (lat2 - lat1) * RAD;
    return Math.sqrt(x * x + y * y) * R;
}

// "25:10:00" -> 90600; GTFS times may exceed 24:00:00 for trips after midnight.
export function parseTime(value) {
    const match = /^\s*(\d{1,3}):([0-5]\d):([0-5]\d)\s*$/.exec(value || '');
    return match ? +match[1] * 3600 + +match[2] * 60 + +match[3] : null;
}

// Strings read from the CSV are slices of large decoded chunks: an identifier kept in the model would keep its whole
// chunk alive. Kept values are copied into standalone strings, and repeated ones (services, routes, shapes) shared.
const own = value => value === '' ? '' : Buffer.from(value, 'utf8').toString('utf8');
function interner() {
    const values = new Map();
    return value => {
        let shared = values.get(value);
        if (shared === undefined) values.set(shared = own(value), shared);
        return shared;
    };
}

async function each(zip, name, columns, callback) {
    if (!zip.has(name)) return false;
    let index = null;
    for await (const row of rows(await zip.stream(name))) {
        if (!index) { const header = row.map(value => value.trim().replace(/^﻿/, '')); index = columns.map(column => header.indexOf(column)); continue; }
        callback(index.map(i => (i < 0 ? '' : (row[i] ?? '').trim())));
    }
    return true;
}

// Same rule as estimator.serviceActive, on a service record.
export function runs(service, key) {
    if (service.exceptions.has(key)) return service.exceptions.get(key);
    if (!service.days || key < service.start || key > service.end) return false;
    return service.days[new Date(Date.UTC(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8))).getUTCDay()];
}

// A trip refers to its rows in the packed columns; the typed views are only created for the trips actually estimated.
class Trip {
    constructor(id, route, service, shape, direction) {
        Object.assign(this, { id, route, service, shape, direction, offset: 0, length: undefined, columns: null, view: null });
    }
    get times() {
        if (!this.view) {
            const { offset, length, columns } = this;
            this.view = Object.fromEntries(Object.entries(columns).map(([key, column]) => [key, column.subarray(offset, offset + length)]));
        }
        return this.view;
    }
}

// `dates`: service dates (YYYYMMDD) the model must answer for, e.g. yesterday to the day after tomorrow. Calendar
// exceptions outside them, and the trips of services that run on none of them, are not loaded (the worker rebuilds the
// model every few hours). Without `dates`, the whole archive is loaded.
export async function buildModel(file, { maxStopTimes = 6_000_000, dates = null } = {}) {
    const wantedDates = dates ? new Set(dates) : null;
    const zip = await openZip(file, { maxEntrySize: 2 * 1024 ** 3, maxTotalSize: 4 * 1024 ** 3 });
    try {
        const shared = interner();
        const services = new Map();
        await each(zip, 'calendar.txt', ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'],
            ([id, ...rest]) => {
                // Days indexed like Date#getUTCDay (0 = Sunday).
                const days = [rest[6], rest[0], rest[1], rest[2], rest[3], rest[4], rest[5]].map(value => value === '1');
                services.set(shared(id), { days, start: own(rest[7]), end: own(rest[8]), exceptions: new Map() });
            });
        await each(zip, 'calendar_dates.txt', ['service_id', 'date', 'exception_type'], ([id, date, type]) => {
            if (wantedDates && !wantedDates.has(date)) return;
            if (!services.has(id)) services.set(shared(id), { days: null, start: null, end: null, exceptions: new Map() });
            services.get(id).exceptions.set(own(date), type === '1');
        });

        const routes = new Map();
        await each(zip, 'routes.txt', ['route_id', 'route_type'], ([id, type]) => routes.set(shared(id), Number(type) || 3));

        const active = wantedDates ? new Set([...services.keys()].filter(id => dates.some(key => runs(services.get(id), key)))) : null;
        const trips = new Map();
        const usedShapes = new Set();
        await each(zip, 'trips.txt', ['trip_id', 'route_id', 'service_id', 'shape_id', 'direction_id'], ([id, route, service, shape, direction]) => {
            if (active && !active.has(service)) return;
            if (shape) usedShapes.add(shape);
            const tripId = own(id);
            trips.set(tripId, new Trip(tripId, shared(route), shared(service), shape ? shared(shape) : null, direction === '1' ? 1 : direction === '0' ? 0 : null));
        });

        const stopIndex = new Map();
        const stopIds = [];
        const coordinates = [];
        await each(zip, 'stops.txt', ['stop_id', 'stop_lat', 'stop_lon'], ([id, lat, lon]) => {
            const y = Number(lat), x = Number(lon);
            if (!Number.isFinite(y) || !Number.isFinite(x) || Math.abs(y) > 90 || Math.abs(x) > 180 || (y === 0 && x === 0)) return;
            const stopId = own(id);
            stopIndex.set(stopId, stopIds.length);
            stopIds.push(stopId);
            coordinates.push(y, x);
        });
        const stops = { ids: stopIds, index: stopIndex, coordinates: Float64Array.from(coordinates) };

        // Stop times are read into growable typed columns (a few bytes per row whatever the feed size), then sorted by
        // trip and stop_sequence; each trip keeps an offset and a length into the packed columns.
        let capacity = 1 << 16, count = 0;
        let cTrip = new Uint32Array(capacity), cSeq = new Uint32Array(capacity), cArr = new Int32Array(capacity),
            cDep = new Int32Array(capacity), cStop = new Uint32Array(capacity), cDist = new Float32Array(capacity);
        const grow = () => {
            capacity *= 2;
            const extend = (old, Type) => { const next = new Type(capacity); next.set(old); return next; };
            cTrip = extend(cTrip, Uint32Array); cSeq = extend(cSeq, Uint32Array); cArr = extend(cArr, Int32Array);
            cDep = extend(cDep, Int32Array); cStop = extend(cStop, Uint32Array); cDist = extend(cDist, Float32Array);
        };
        const tripList = [...trips.values()];
        const tripNumber = new Map(tripList.map((trip, i) => [trip.id, i]));
        await each(zip, 'stop_times.txt', ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence', 'shape_dist_traveled'],
            ([trip, arrival, departure, stop, sequence, dist]) => {
                const number = tripNumber.get(trip);
                const stopNumber = stopIndex.get(stop);
                if (number === undefined || stopNumber === undefined) return;
                if (count >= maxStopTimes) throw new ModelError('stop_times.txt dépasse ' + maxStopTimes + ' lignes');
                if (count === capacity) grow();
                cTrip[count] = number;
                cSeq[count] = Number(sequence) || 0;
                cArr[count] = parseTime(arrival) ?? -1;
                cDep[count] = parseTime(departure) ?? -1;
                cStop[count] = stopNumber;
                cDist[count] = dist === '' ? NaN : Number(dist);
                count++;
            });
        const order = new Uint32Array(count);
        for (let i = 0; i < count; i++) order[i] = i;
        order.sort((a, b) => cTrip[a] - cTrip[b] || cSeq[a] - cSeq[b]);
        const columns = { arrival: new Int32Array(count), departure: new Int32Array(count), sequence: new Uint32Array(count),
            stop: new Uint32Array(count), dist: new Float32Array(count) };
        let write = 0;
        for (let start = 0; start < count;) {
            const number = cTrip[order[start]];
            let end = start;
            while (end < count && cTrip[order[end]] === number) end++;
            // Missing times (non-timepoints) are interpolated between the known ones, by position in the trip.
            const length = end - start;
            const known = new Int32Array(length);
            for (let i = 0; i < length; i++) { const row = order[start + i]; known[i] = cArr[row] >= 0 ? cArr[row] : cDep[row]; }
            for (let i = 0; i < length; i++) {
                if (known[i] >= 0) continue;
                let a = i - 1; while (a >= 0 && known[a] < 0) a--;
                let b = i + 1; while (b < length && known[b] < 0) b++;
                if (a >= 0 && b < length) known[i] = Math.round(known[a] + (known[b] - known[a]) * (i - a) / (b - a));
            }
            const offset = write;
            for (let i = 0; i < length; i++) {
                if (known[i] < 0) continue;
                const row = order[start + i];
                columns.arrival[write] = cArr[row] >= 0 ? cArr[row] : known[i];
                columns.departure[write] = cDep[row] >= 0 ? cDep[row] : columns.arrival[write];
                columns.sequence[write] = cSeq[row];
                columns.stop[write] = cStop[row];
                columns.dist[write] = cDist[row];
                write++;
            }
            if (write - offset >= 2) Object.assign(tripList[number], { offset, length: write - offset, columns });
            else write = offset;
            start = end;
        }
        cTrip = cSeq = cArr = cDep = cStop = cDist = null;
        for (const [id, trip] of trips) if (trip.length === undefined) trips.delete(id);

        const shapePoints = new Map();
        await each(zip, 'shapes.txt', ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence', 'shape_dist_traveled'], ([id, lat, lon, sequence, dist]) => {
            if (!usedShapes.has(id)) return;
            const y = Number(lat), x = Number(lon);
            if (!Number.isFinite(y) || !Number.isFinite(x)) return;
            let list = shapePoints.get(id);
            if (!list) shapePoints.set(shared(id), list = []);
            list.push([Number(sequence) || 0, y, x, dist === '' ? NaN : Number(dist)]);
        });
        const shapes = new Map();
        for (const [id, list] of shapePoints) {
            if (list.length < 2) continue;
            list.sort((a, b) => a[0] - b[0]);
            const n = list.length;
            const points = new Float64Array(n * 2), along = new Float64Array(n), declared = new Float64Array(n);
            for (let i = 0; i < n; i++) {
                points[2 * i] = list[i][1];
                points[2 * i + 1] = list[i][2];
                along[i] = i ? along[i - 1] + distance(list[i - 1][1], list[i - 1][2], list[i][1], list[i][2]) : 0;
                declared[i] = list[i][3];
            }
            shapes.set(id, { points, along, declared });
        }
        return { services, routes, trips, stops, shapes, projections: new Map(), stopTimes: count };
    } finally {
        await zip.close();
    }
}
