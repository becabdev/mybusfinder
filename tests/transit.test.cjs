const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createContext, runInContext } = require('node:vm');
const Transit = require('../app/transit.js');

const zone = 'Europe/Paris';
const day = '20261129';
const base = Transit.serviceStart(day, zone);
const now = base + 20 * 3600;
const stops = Object.fromEntries(['A', '0:A', 'B', 'C', 'D'].map(id => [id, { n: id }]));

function core(added = ['daily'], removed = []) {
    return { timezone: zone, routes: { R: {}, Q: {} }, stops, calendar: {},
        calendarDates: { [day]: { added, removed } } };
}

function visit(id, sequence, departure, options = {}) {
    return { stop_id: id, stop_sequence: sequence, departure_time: departure,
        arrival_time: departure, pickup_type: '0', drop_off_type: '0', ...options };
}

function route(trips, frequencies = {}, routeId = 'R') {
    return [routeId, Transit.normalizeRoute({
        trips: trips.map(([id, service, , direction = '0']) => ({
            trip_id: id, route_id: routeId, service_id: service, direction_id: direction
        })),
        stopTimes: Object.fromEntries(trips.map(([id, , visits]) => [id, visits])),
        frequencies
    })];
}

function feed(updates, timestamp = now) {
    return Transit.normalizeFeed({
        header: { timestamp },
        entity: updates.map((tripUpdate, index) => ({ id: String(index), tripUpdate }))
    });
}

function descriptor(tripId, options = {}) {
    return { tripId, routeId: 'R', startDate: day, ...options };
}

const sameStopRoute = route([
    ['loop', 'daily', [
        visit('B', 4, '20:35:00'),
        visit('A', 1, '20:05:00', { arrival_time: '20:03:00' }),
        visit('C', 2, '20:10:00'),
        visit('A', 3, '20:20:00')
    ]],
    ['other-direction', 'daily', [visit('A', 1, '20:04:00'), visit('B', 2, '20:10:00')], '1'],
    ['other-platform', 'daily', [visit('0:A', 1, '20:01:00'), visit('B', 2, '20:10:00')]],
    ['no-boarding', 'daily', [visit('A', 1, '20:02:00', { pickup_type: '1' }), visit('B', 2, '20:10:00')]],
    ['no-service', 'ghost', [visit('A', 1, '20:02:00'), visit('B', 2, '20:10:00')]]
]);

test('un horaire invalide ne devient pas un départ', () => {
    for (const time of ['', '12:60:00', '12:01:60', '1x:15:00', '11:20', '0']) {
        assert.equal(Transit.timeSeconds(time), null);
    }
    assert.equal(Transit.timeSeconds('0:00:00'), 0);
    assert.equal(Transit.timeSeconds('49:02:03'), 176523);
    assert.deepEqual(Transit.collectDepartures(core(), [sameStopRoute], ['A'], { now, serviceDate: '20260230' }), []);
});

test('journée GTFS, passage de minuit, fuseau de l’agence et changements d’heure', () => {
    assert.equal(Transit.dateKey(Date.parse('2026-11-29T23:30:00Z') / 1000, zone), '20261130');
    assert.equal(Transit.dateKey(Date.parse('2026-11-29T23:30:00Z') / 1000, 'America/New_York'), '20261129');
    assert.equal(Transit.serviceStart('20260329', zone), Date.parse('2026-03-28T22:00:00Z') / 1000);
    assert.equal(Transit.serviceStart('20261025', zone), Date.parse('2026-10-24T23:00:00Z') / 1000);
    const late = route([
        ['after-midnight', 'daily', [visit('A', 1, '25:10:00'), visit('B', 2, '25:30:00')]],
        ['yesterday', 'daily', [visit('A', 1, '18:00:00'), visit('B', 2, '18:30:00')]]
    ]);
    const departures = Transit.collectDepartures(core(), [late], ['A'], { now: base + 25 * 3600 });
    assert.deepEqual(departures.map(item => item.tripId), ['after-midnight']);
    assert.equal(Transit.formatTime(departures[0].time, zone), '01:10');
    assert.equal(departures[0].date, day);
});

test('calendriers expirés, ajouts, suppressions et journée sans service', () => {
    const meta = core(['holiday', 'daily'], ['daily']);
    meta.calendar = { regular: { sunday: '1', start_date: '20260101', end_date: '20261231' },
        expired: { sunday: '1', start_date: '20260101', end_date: '20261128' } };
    assert.deepEqual([...Transit.activeServices(meta, day)], ['regular', 'holiday']);
    assert.deepEqual(Transit.collectDepartures(meta, [sameStopRoute], ['A'], { now }), []);
});

test('les prochaines 24 heures traversent deux dates civiles au changement d’heure de printemps', () => {
    const metadata = core([]);
    metadata.calendarDates['20260330'] = { added: ['daily'] };
    const overnight = route([['next-day', 'daily', [visit('A', 1, '00:15:00'), visit('B', 2, '00:25:00')]]]);
    const before = Date.parse('2026-03-28T22:30:00Z') / 1000;
    const [departure] = Transit.collectDepartures(metadata, [overnight], ['A'], { now: before });
    assert.equal(departure.date, '20260330');
    assert.equal(departure.time, Date.parse('2026-03-29T22:15:00Z') / 1000);
});

test('arrêt exact, départ au lieu de l’arrivée, boucle et sens au même terminus', () => {
    const all = Transit.collectDepartures(core(), [sameStopRoute], ['A'], { now });
    assert.deepEqual(all.map(item => item.tripId), ['other-direction', 'loop', 'loop']);
    const east = Transit.collectDepartures(core(), [sameStopRoute], ['A'], { now, destinationId: 'B', directionId: '0' });
    assert.deepEqual(east.map(item => [item.stopSequence, Transit.formatTime(item.time, zone)]),
        [[1, '20:05'], [3, '20:20']]);
    assert.deepEqual(Transit.collectDepartures(core(), [sameStopRoute], ['0:A'], { now }).map(item => item.tripId),
        ['other-platform']);
});

test('saut, annulation sans horaire et retard négatif sont conservés pendant la fusion', () => {
    const realtime = feed([
        { trip: descriptor('loop'), delay: 30, stopTimeUpdate: [
            { stopSequence: 1, scheduleRelationship: 'SKIPPED' },
            { stopSequence: 2, departure: { delay: -20 } },
            { stopSequence: 3, departure: { delay: 0 } }
        ] },
        { trip: descriptor('other-direction', { scheduleRelationship: 3 }) }
    ]);
    const list = Transit.collectDepartures(core(), [sameStopRoute], ['A', 'C'], { now, feed: realtime });
    assert.deepEqual(list.map(d => [d.stopSequence, d.time - base, d.realtime]), [[2, 72580, true], [3, 73200, true]]);
    const stale = Transit.collectDepartures(core(), [sameStopRoute], ['A'], { now: now + 91, feed: realtime });
    assert.deepEqual(stale.map(d => [d.tripId, d.realtime]), [
        ['other-direction', false], ['loop', false], ['loop', false]
    ]);
});

test('l’instant absolu et le quai assigné priment et NO_DATA bloque la propagation', () => {
    const realtime = feed([{ trip: descriptor('loop'), delay: 500, stopTimeUpdate: [
        { stopSequence: 1, stopId: '0:A', stopTimeProperties: { assignedStopId: '0:A' },
            departure: { time: base + 72600, delay: -90 } },
        { stopSequence: 2, scheduleRelationship: 2 }
    ] }]);
    const list = Transit.collectDepartures(core(), [sameStopRoute], ['A', '0:A'], { now, feed: realtime, directionId: '0' });
    assert.deepEqual(list.map(d => [d.tripId, d.stopId, d.time - base, d.realtime]), [
        ['other-platform', '0:A', 72060, false], ['loop', '0:A', 72600, true], ['loop', 'A', 73200, false]
    ]);
});

test('mise à jour ambiguë par stop_id et mise à jour de sens incompatible sont ignorées', () => {
    const realtime = feed([
        { trip: descriptor('loop'), stopTimeUpdate: [{ stopId: 'A', scheduleRelationship: 1 }] },
        { trip: descriptor('other-direction', { directionId: 0, scheduleRelationship: 3 }) }
    ]);
    const list = Transit.collectDepartures(core(), [sameStopRoute], ['A'], { now, feed: realtime });
    assert.deepEqual(list.map(d => d.tripId), ['other-direction', 'loop', 'loop']);
});

test('une course récurrente annulée ne supprime que la date explicitement ciblée', () => {
    const metadata = core();
    metadata.calendarDates['20261130'] = { added: ['daily'] };
    const nearby = route([['night', 'daily', [visit('A', 1, '01:00:00'), visit('B', 2, '01:30:00')]]]);
    const beforeMidnight = base + 23 * 3600;
    const rt = feed([{ trip: descriptor('night', { scheduleRelationship: 'DELETED' }) }], beforeMidnight);
    const list = Transit.collectDepartures(metadata, [nearby], ['A'], { now: beforeMidnight, feed: rt });
    assert.deepEqual(list.map(d => [d.tripId, d.date]), [['night', '20261130']]);
});

test('fréquences exactes, intervalle exclusif et suppression d’une seule instance', () => {
    const timed = route([['shuttle', 'daily', [visit('A', 1, '10:00:00'), visit('B', 2, '10:10:00')]]], {
        shuttle: [
            { start_time: '20:10:00', end_time: '20:30:00', headway_secs: '600', exact_times: '1' },
            { start_time: '20:30:00', end_time: '20:50:00', headway_secs: '600', exact_times: '0' }
        ]
    });
    const rt = feed([{ trip: descriptor('shuttle', { startTime: '20:10:00', scheduleRelationship: 'CANCELED' }) }]);
    const list = Transit.collectDepartures(core(), [timed], ['A'], { now, feed: rt });
    assert.deepEqual(list.map(d => Transit.formatTime(d.time, zone)), ['20:20']);
});

test('une course de remplacement utilise son nouveau terminus sans reproduire l’ancienne', () => {
    const rt = feed([{ trip: descriptor('loop', { scheduleRelationship: 'REPLACEMENT' }), stopTimeUpdate: [
        { stopId: 'A', stopSequence: 10, departure: { time: now + 120 } },
        { stopId: 'D', stopSequence: 20, arrival: { time: now + 600 } }
    ] }]);
    const chosen = Transit.collectDepartures(core(), [sameStopRoute], ['A'], { now, feed: rt, destinationId: 'D' });
    assert.deepEqual(chosen.map(d => [d.tripId, d.destinationId, d.time]), [['loop', 'D', now + 120]]);
    const original = Transit.collectDepartures(core(), [sameStopRoute], ['A'], { now, feed: rt, destinationId: 'B' });
    assert.deepEqual(original.map(d => d.tripId), ['other-direction']);
});

test('dédoublement et ajout, avec une route connue et un identifiant propre', () => {
    const rt = feed([
        { trip: descriptor('loop', { scheduleRelationship: 6 }), delay: 30,
            tripProperties: { tripId: 'copy', startDate: day, startTime: '20:06:00' } },
        { trip: descriptor('extra', { scheduleRelationship: 8, directionId: 1 }), stopTimeUpdate: [
            { stopId: 'A', stopSequence: 0, departure: { time: now + 120 } },
            { stopId: 'D', stopSequence: 1, arrival: { time: now + 600 } }
        ] },
        { trip: descriptor('foreign', { routeId: 'UNKNOWN', scheduleRelationship: 8 }), stopTimeUpdate: [
            { stopId: 'A', stopSequence: 0, departure: { time: now + 60 } }
        ] }
    ]);
    const list = Transit.collectDepartures(core(), [sameStopRoute], ['A'], { now, feed: rt });
    assert.equal(list.filter(d => d.tripId === 'copy').length, 2);
    assert.deepEqual(list.filter(d => d.tripId === 'extra').map(d => [d.destinationId, d.directionId]), [['D', '1']]);
    assert.ok(!list.some(d => d.tripId === 'foreign'));
});

test('flux différentiel ou sans horodatage exploitable', () => {
    assert.throws(() => Transit.normalizeFeed({ header: { incrementality: 1 }, entity: [] }), /différentiel/);
    assert.throws(() => Transit.normalizeFeed({ entity: [] }), /invalide/);
    assert.deepEqual(Transit.liveUpdates(feed([{ trip: descriptor('loop') }], undefined), now + 300), []);
    const message = Transit.normalizeFeed({ header: {}, entity: [{ tripUpdate: { trip: descriptor('loop') } }] });
    assert.deepEqual(Transit.liveUpdates(message, now), []);
});

test('détail véhicule de la bonne instance, avec terminus statique et avance mesurable', () => {
    const journey = sameStopRoute[1].journeys.get('loop');
    const current = feed([{ trip: descriptor('loop'), stopTimeUpdate: [
        { stopSequence: 1, departure: { time: base + 72240 } }
    ] }]);
    const updates = new Map([['loop', current.updates]]);
    const details = Transit.vehicleJourney(core(), journey, descriptor('loop'), updates, now);
    assert.equal(details.destination, 'B');
    assert.equal(details.stops[0].delay, -60);
    assert.equal(details.stops[2].departureTime, base + 73140);
    assert.deepEqual(Transit.vehicleJourney(core(), null, {}, updates, now), { stops: [], destination: '' });
});

test('une consultation d’arrêt charge seulement les services et les arrêts pertinents et partage la requête', async context => {
    context.mock.method(Date, 'now', () => (base + 25 * 3600) * 1000);
    const requests = [];
    context.mock.method(globalThis, 'fetch', async (url, options) => {
        requests.push([url, options.body]);
        const headers = { 'X-GTFS-Revision': '1' };
        if (url.endsWith('action=core')) return new Response(JSON.stringify(core()), { headers });
        const data = sameStopRoute[1];
        return new Response(JSON.stringify({ R: { trips: data.trips, stopTimes: data.stopTimes } }), { headers });
    });
    const source = Transit.createSource('palmbus');
    const [first, repeated] = await Promise.all([source.forStops(['A', '0:A', 'A']), source.forStops(['0:A', 'A'])]);
    assert.equal(first.routes, repeated.routes);
    assert.equal(requests.length, 2);
    assert.ok(requests[1][0].endsWith('action=stop_journeys'));
    assert.deepEqual(JSON.parse(requests[1][1]), {
        stop_id: ['0:A', 'A'], route_id: '', service_id: ['daily'], trip_id: []
    });
});

test('le décompte inclut zéro puis retire le passage, y compris dans une boucle', () => {
    const [first, second] = [now + 120, now + 300];
    assert.deepEqual([first - 61, first - 60, first - 1, first, first + 1]
        .map(time => Transit.minutesUntil(first, time)), [2, 1, 1, 0, null]);
    const journey = [
        { sequence: 1, stopId: 'A', arrivalTime: first },
        { sequence: 3, stopId: 'A', arrivalTime: second }
    ];
    const incoming = { currentStatus: 0, stopId: 'A', currentStopSequence: 1 };
    assert.deepEqual(Transit.vehicleUpcomingStops(journey, incoming, first + 1).map(stop => stop.sequence), [3]);
    const stopped = Transit.vehicleUpcomingStops(journey, { ...incoming, currentStatus: 1 }, first + 1);
    assert.deepEqual(stopped.map(stop => [stop.sequence, stop.atStop]), [[1, true], [3, false]]);
    assert.deepEqual(Transit.vehicleUpcomingStops(journey, incoming, now, 3).map(stop => stop.sequence), [3]);
    assert.ok(Transit.vehicleUpcomingStops(journey, { currentStatus: 1, stopId: 'A' }, now)
        .every(stop => !stop.atStop));
});

test('un instantané de courses non daté, ancien ou répété ne remplace pas le dernier', () => {
    const update = { trip: descriptor('loop'), delay: 40, timestamp: now };
    const current = Transit.acceptTripUpdates(null, feed([update]), now);
    assert.throws(() => Transit.acceptTripUpdates(current, feed([], null), now), /horodatage/);
    assert.throws(() => Transit.acceptTripUpdates(current, feed([], now - 1), now), /plus ancien/);
    assert.equal(Transit.acceptTripUpdates(current, feed([]), now), current);
    const next = Transit.acceptTripUpdates(current, feed([{ ...update, delay: 400, timestamp: now - 5 }], now + 1), now + 1);
    assert.equal(next.updates[0].delay, 40);
    assert.deepEqual(Transit.liveUpdates(next, now + 91), []);
    assert.deepEqual(Transit.acceptTripUpdates(next, feed([], now + 2), now + 2).updates, []);
    assert.throws(() => Transit.acceptTripUpdates(null, feed([], now + 31), now), /obsolète/);
});

test('les positions utilisent la mesure par véhicule et les omissions du flux complet', () => {
    const vehicle = (id, timestamp, latitude) => ({ id, vehicle: {
        timestamp, vehicle: { id }, position: { latitude, longitude: 2 }
    } });
    const snapshot = (timestamp, ...entity) => ({ header: { timestamp }, entity });
    const current = Transit.acceptVehiclePositions(null, snapshot(undefined,
        vehicle('v1', now, 43), vehicle('v1', now - 1, 45), vehicle('v2', now - 2, 47),
        vehicle('stale', now - 100, 49), vehicle('invalid', now, 99)), now);
    assert.deepEqual([...current.vehicles.keys()], ['v1', 'v2']);
    assert.equal(current.vehicles.get('v1').latitude, 43);
    assert.throws(() => Transit.acceptVehiclePositions(current, snapshot(undefined, vehicle('v1', now - 5, 45)), now), /plus ancien/);
    const next = Transit.acceptVehiclePositions(current, snapshot(now + 1, vehicle('v1', now - 5, 45)), now + 1);
    assert.equal(next.vehicles.get('v1').latitude, 43);
    assert.ok(!next.vehicles.has('v2'));
    assert.equal(Transit.acceptVehiclePositions(next, snapshot(now + 2), now + 2).vehicles.size, 0);
    assert.throws(() => Transit.acceptVehiclePositions(next, { header: { incrementality: 1 }, entity: [] }, now), /différentiel/);
});

test('un en-tête ancien ne masque pas les mesures GPS récentes du même flux', () => {
    const now = 1796034600;
    const snapshot = (...entity) => ({ header: { timestamp: now - 120 }, entity });
    const vehicle = (id, timestamp, latitude = 43.126) => ({ id, vehicle: {
        vehicle: { id }, timestamp, position: { latitude, longitude: 5.93 }
    } });
    const first = Transit.acceptVehiclePositions(null, snapshot(
        vehicle('fresh', now - 12), vehicle('stale', now - 91), vehicle('undated')
    ), now);
    assert.equal(first.order, now - 12);
    assert.deepEqual([...first.vehicles.keys()], ['fresh']);
    assert.equal(first.vehicles.get('fresh').feedTimestamp, now - 120);
    const moved = Transit.acceptVehiclePositions(first, snapshot(
        vehicle('fresh', now - 2, 43.128), vehicle('new', now - 3)
    ), now);
    assert.equal(moved.vehicles.get('fresh').latitude, 43.128);
    assert(moved.vehicles.has('new'));
    assert.throws(() => Transit.acceptVehiclePositions(moved, snapshot(vehicle('stale', now - 91)), now), /obsolète/);
});

test('les passages récents restent exploitables avec un en-tête ancien', () => {
    const now = 1796034600;
    const message = {
        header: { timestamp: now - 120 }, entity: [
            { tripUpdate: { timestamp: now - 5, trip: { tripId: 'live' } } },
            { tripUpdate: { timestamp: now - 100, trip: { tripId: 'stale' } } },
            { tripUpdate: { trip: { tripId: 'undated' } } }
        ]
    };
    const accepted = Transit.acceptTripUpdates(null, Transit.normalizeFeed(message), now);
    assert.equal(accepted.order, now - 5);
    assert.deepEqual(Transit.liveUpdates(accepted, now).map(update => update.tripId), ['live']);
    assert.deepEqual(Transit.liveUpdates(accepted, now + 86), []);
});

test('un en-tête répété laisse passer les nouvelles mesures GPS sans appliquer les omissions', () => {
    const vehicle = (id, timestamp) => ({ id, vehicle: { timestamp, position: { latitude: 43, longitude: 2 } } });
    const packet = (...entity) => ({ header: { timestamp: now }, entity });
    const first = Transit.acceptVehiclePositions(null, packet(vehicle('v1', now - 5), vehicle('v2', now)), now);
    const second = Transit.acceptVehiclePositions(first, packet(vehicle('v1', now - 1)), now + 2);
    assert.equal(second.vehicles.get('feed-entity:v1').measuredAt, now - 1);
    assert.equal(second.vehicles.get('feed-entity:v2'), first.vehicles.get('feed-entity:v2'));
    assert.equal(Transit.acceptVehiclePositions(second, packet(vehicle('v1', now - 2)), now + 3), second);
});

test('un GPS répété actualise l’état de la popup et garde la mesure originale', () => {
    const snapshot = (time, currentStatus, longitude = 2) => ({
        header: { timestamp: time },
        entity: [{ id: 'one', vehicle: {
            timestamp: now - 2, currentStatus, currentStopSequence: 2, stopId: 'B',
            trip: { tripId: 'run', routeId: 'R' }, position: { latitude: 43, longitude, speed: currentStatus === 1 ? 0 : 7 }
        } }]
    });
    const initial = Transit.acceptVehiclePositions(null, snapshot(now, 2), now);
    const stopped = Transit.acceptVehiclePositions(initial, snapshot(now, 1), now + 1);
    const original = initial.vehicles.get('feed-entity:one');
    const record = stopped.vehicles.get('feed-entity:one');
    assert.equal(record.vehicle.currentStatus, 1);
    assert.equal(record.receivedAt, original.receivedAt);
    assert.equal(record.measuredAt, original.measuredAt);
    assert.equal(Transit.acceptVehiclePositions(stopped, snapshot(now, 2, 4), now + 1), stopped);
    const nextHeader = Transit.acceptVehiclePositions(stopped, snapshot(now + 2, 1), now + 2);
    assert.equal(nextHeader.vehicles.get('feed-entity:one'), record);
});

test('un en-tête horaire répété conserve les autres courses et accepte un nouvel horaire daté', () => {
    const original = { key: 'A', timestamp: now - 5, stops: [{ departure: { time: now + 200 } }] };
    const other = { key: 'B', timestamp: now - 5, stops: [] };
    const next = { ...original, timestamp: now + 1, stops: [{ departure: { time: now + 300 } }] };
    const first = Transit.acceptTripUpdates(null, { timestamp: now, updates: [original, other] }, now);
    assert.deepEqual(Transit.acceptTripUpdates(first, { timestamp: now, updates: [next] }, now + 1).updates, [next, other]);
    assert.equal(Transit.acceptTripUpdates(first, { timestamp: now, updates: [original] }, now + 1), first);
});

test('les flux officiels et combinés conservent la réception et les en-têtes sans requête supplémentaire', async t => {
    const source = file => readFileSync(join(__dirname, '../app', file), 'utf8');
    const { parse } = require('../src/defer/protobuf.js');
    const root = parse(source('gtfs-realtime.proto')).root;
    const type = root.lookupType('transit_realtime.FeedMessage');
    const now = Math.floor(Date.now() / 1000);
    const bytes = type.encode(type.fromObject({ header: { gtfsRealtimeVersion: '2.0', timestamp: now - 5 }, entity: [
        { id: 'vehicle', vehicle: { timestamp: now - 8, position: { latitude: 43, longitude: 2, speed: 8, bearing: 90 } } },
        { id: 'trip', tripUpdate: { trip: { tripId: 'Operator:run' } } }
    ] })).finish();
    const requests = [];
    const fetcher = async url => {
        requests.push(url);
        return new Response(bytes, { headers: { Age: '3', 'X-GTFS-Fetched-At': String(now - 4) } });
    };
    t.mock.method(globalThis, 'fetch', fetcher);
    const runtime = createContext({ AbortController, DOMException, URLSearchParams, Uint8Array, performance, setTimeout, clearTimeout,
        fetch: fetcher, NetworkPlugins: require('../app/network-plugins.js'),
        protobuf: { load: async () => root } });
    runInContext(source('transit.js'), runtime);
    runInContext(source('network-plugin-source.js'), runtime);

    const official = runtime.Transit.createSource('tango');
    const plugin = runtime.Transit.createSource('custom', {
        feeds: { gtfsRealtime: { combined: { enabled: true, url: 'https://example.org/live.pb', refreshInterval: 30,
            entities: ['vehiclePositions', 'tripUpdates'] } } },
        options: { tripIdPrefix: 'Operator:' }
    });
    const [fromOfficial, fromPlugin, fromUpdate] = await Promise.all([
        official.realtime('vehpos', true), plugin.realtime('vehpos', true), plugin.realtime('tripupdate', true)
    ]);
    assert.equal(requests.length, 2);
    assert.equal(fromPlugin.message.entity.length, 1);
    assert.equal(fromUpdate.message.entity[0].tripUpdate.trip.tripId, 'run');
    assert.equal(fromPlugin.timing, fromUpdate.timing);
    for (const { message, timing } of [fromOfficial, fromPlugin]) {
        const snapshot = runtime.Transit.acceptVehiclePositions(null, message, timing.receivedAt, timing);
        const record = snapshot.vehicles.get('feed-entity:vehicle');
        assert.equal(record.measuredAt, now - 8);
        assert.equal(record.proxyFetchedAt, now - 4);
        assert.equal(record.cacheAge, 3);
        assert.ok(record.receivedAt >= now && record.requestDuration >= 0);
    }
});

test('un flux temps réel inchangé réutilise le décodage précédent', async t => {
    const { parse } = require('../src/defer/protobuf.js');
    const root = parse(readFileSync(join(__dirname, '../app/gtfs-realtime.proto'), 'utf8')).root;
    const type = root.lookupType('transit_realtime.FeedMessage');
    const stamp = Math.floor(Date.now() / 1000);
    const encode = latitude => type.encode(type.fromObject({ header: { gtfsRealtimeVersion: '2.0', timestamp: stamp }, entity: [
        { id: 'v', vehicle: { vehicle: { id: 'v' }, timestamp: stamp, position: { latitude, longitude: 2 } } },
        { id: 't', tripUpdate: { trip: { tripId: 'run' }, stopTimeUpdate: [{ stopId: 'A', arrival: { time: stamp + 60 } }] } }
    ] })).finish();
    let payload = encode(43);
    let clock = Date.now();
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(payload.slice()));
    t.mock.method(Date, 'now', () => clock);
    globalThis.protobuf = { load: async () => root };
    t.after(() => { delete globalThis.protobuf; });

    const source = Transit.createSource('tango');
    const positions = await source.realtime('vehpos');
    const trips = await source.tripUpdates();
    clock += 4000;
    assert.equal(await source.realtime('vehpos'), positions);
    assert.equal(await source.tripUpdates(), trips);
    assert.equal(fetch.mock.callCount(), 4);

    payload = encode(44);
    clock += 4000;
    const changed = await source.realtime('vehpos');
    assert.notEqual(changed, positions);
    assert.equal(changed.entity[0].vehicle.position.latitude, 44);
    assert.notEqual(await source.tripUpdates(), trips);
    source.dispose();
});

test('une mise à jour du mauvais véhicule ou du jour suivant ne touche pas la course affichée', () => {
    const journey = sameStopRoute[1].journeys.get('loop');
    const metadata = core();
    metadata.calendarDates['20261130'] = { added: ['daily'] };
    const updates = feed([
        { trip: descriptor('loop', { scheduleRelationship: 'CANCELED' }), vehicle: { id: 'another-bus' } },
        { trip: descriptor('loop', { startDate: '20261130', scheduleRelationship: 'CANCELED' }) }
    ]);
    const details = Transit.vehicleJourney(metadata, journey, { tripId: 'loop', routeId: 'R' },
        new Map([['loop', updates.updates]]), now, { vehicleId: 'current-bus' });
    assert.equal(details.date, day);
    assert.equal(details.stops.length, 4);
    assert.ok(!details.canceled);
});

test('le retard de départ décale l’arrivée et la fin de course mesurée retire les départs restants', () => {
    const journey = sameStopRoute[1].journeys.get('loop');
    const delayed = feed([{ trip: descriptor('loop'), stopTimeUpdate: [
        { stopSequence: 1, departure: { time: base + 20 * 3600 + 360 } }
    ] }]);
    const details = Transit.vehicleJourney(core(), journey, descriptor('loop'), new Map([['loop', delayed.updates]]), now);
    assert.equal(details.stops[0].departureTime - details.stops[0].arrivalTime, 120);
    assert.equal(details.stops[0].arrivalTime, now + 240);
    const finished = feed([{ trip: descriptor('loop'), stopTimeUpdate: [
        { stopSequence: 4, arrival: { time: now - 5, uncertainty: 0 } }
    ] }]);
    const options = { now, feed: finished, directionId: '0' };
    assert.deepEqual(Transit.collectDepartures(core(), [sameStopRoute], ['A'], options), []);
    assert.equal(Transit.collectDepartures(core(), [sameStopRoute], ['A'], { ...options, serviceDate: day }).length, 2);
});

test('le poll sérialise, temporise après erreur, reprend puis s’arrête', async context => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const drain = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    let fail, attempts = 0;
    const poll = Transit.createPoll(() => ++attempts === 1 ? new Promise(resolve => { fail = resolve; }) : true, 100, 300);
    const pending = poll.run();
    assert.equal(poll.run(), pending);
    await drain();
    context.mock.timers.tick(500);
    assert.equal(attempts, 1);
    fail(false);
    await pending;
    context.mock.timers.tick(149);
    await drain();
    assert.equal(attempts, 1);
    context.mock.timers.tick(1);
    await drain();
    assert.equal(attempts, 2);
    context.mock.timers.tick(100);
    await drain();
    assert.equal(attempts, 3);
    poll.stop();
    context.mock.timers.tick(500);
    await drain();
    assert.equal(attempts, 3);
});

test('la destruction d’un réseau annule ses requêtes, sans affecter le nouveau réseau', async context => {
    context.mock.method(globalThis, 'fetch', (url, { signal }) => {
        if (url.includes('tango')) return Promise.resolve(new Response(JSON.stringify(core())));
        return new Promise((resolve, reject) => {
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
    });
    const old = Transit.createSource('palmbus');
    const current = Transit.createSource('tango');
    const result = old.realtime('vehpos');
    old.dispose();
    await assert.rejects(result, { name: 'AbortError' });
    assert.equal((await current.core()).timezone, zone);
});

test('les requêtes statiques en attente sont abandonnées au changement de réseau', async context => {
    const fetch = context.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const source = Transit.createSource('palmbus');
    const requests = Array.from({ length: 8 }, (_, i) => source.route('R' + i));
    assert.equal(fetch.mock.callCount(), 3);
    source.dispose();
    for (const request of requests) await assert.rejects(request, { name: 'AbortError' });
    await assert.rejects(source.route('new'), { name: 'AbortError' });
    assert.equal(fetch.mock.callCount(), 3);
});

test('le terminus voyageurs précède le dernier arrêt technique sans dépose', () => {
    const partial = route([['partial', 'daily', [
        visit('A', 1, '20:05:00'), visit('B', 2, '20:10:00'), visit('D', 3, '20:15:00', { drop_off_type: '1' })
    ]]]);
    const journey = partial[1].journeys.get('partial');
    assert.equal(journey.stops[Transit.lastPassengerStop(journey.stops)].stop_id, 'B');
    const list = Transit.collectDepartures(core(), [partial], ['A', 'B'], { now, destinationId: 'B' });
    assert.deepEqual(list.map(item => [item.stopId, item.destinationId]), [['A', 'B']]);
});

test('les horaires statiques partiels donnent les mêmes départs que la course entière', () => {
    const looping = route([['frequency', 'daily', [
        visit('A', 1, '20:00:00', { pickup_type: '1' }), visit('B', 2, '20:03:00'),
        visit('A', 3, '20:06:00', { stop_headsign: 'Boucle' }), visit('C', 4, '20:10:00'),
        visit('A', 5, '20:15:00', { drop_off_type: '1' })
    ]]], { frequency: [{ exact_times: '1', start_time: '20:10:00', end_time: '20:30:00', headway_secs: '600' }] });
    const metadata = core();
    const full = Transit.collectDepartures(metadata, [looping], ['A', 'B', 'C'], { now, includeStops: true });
    const short = Transit.collectDepartures(metadata, [looping], ['A', 'B', 'C'], { now });
    assert.equal(full.length, 4);
    assert(full.every(item => item.journeyStops.length === 5 && item.destinationId === 'C'));
    assert.deepEqual(short, full.map(item => ({ ...item, journeyStops: undefined })));
});

test('les libellés répétés et les collisions entre types d’identifiants gardent des positions distinctes', () => {
    const entity = (id, vehicleId, latitude, stamp = now) => ({
        id, vehicle: { vehicle: { id: vehicleId, label: '42' }, position: { latitude, longitude: 2 }, timestamp: stamp }
    });
    const snapshot = (time, ...entity) => ({ header: { timestamp: time }, entity });
    const first = Transit.acceptVehiclePositions(null, snapshot(now,
        entity('raw', null, 43), entity('another', null, 44), entity('producer', 'feed-entity:raw', 45)), now);
    assert.deepEqual([...first.vehicles.keys()], [':feed-entity:raw', 'feed-entity:another', 'feed-entity:raw']);
    assert.equal(first.vehicles.get('feed-entity:raw').latitude, 45);
    const second = Transit.acceptVehiclePositions(first, snapshot(now + 1, entity('raw', null, 46, now - 1)), now + 1);
    assert.equal(second.vehicles.get('feed-entity:raw').latitude, 46);
    assert.notEqual(second.vehicles.get('feed-entity:raw').identity, first.vehicles.get('feed-entity:raw').identity);
});

test('les mises à jour de deux véhicules partageant une course restent distinctes', () => {
    const journey = sameStopRoute[1].journeys.get('loop');
    const message = feed([
        { trip: descriptor('loop'), vehicle: { id: 'one' }, delay: 15 },
        { trip: descriptor('loop'), vehicle: { id: 'two' }, delay: 43, timestamp: now + 1 }
    ]);
    const updates = new Map([['loop', message.updates]]);
    const lookup = vehicleId => Transit.vehicleJourney(core(), journey, descriptor('loop'), updates, now + 1, { vehicleId });
    assert.equal(lookup('one').stops[0].delay, 15);
    assert.equal(lookup('two').stops[0].delay, 43);
    assert.equal(lookup(null).stops[0].realtime, false);
});

test('le tracé de la course reste disponible si seul l’horaire absolu manque', () => {
    const original = sameStopRoute[1].journeys.get('loop');
    const journey = { ...original, trip: { ...original.trip, shape_id: 'geometry' }, frequencies: [{ start_time: '20:00:00' }] };
    const unknownStart = Transit.vehicleJourney(core(), journey, descriptor('loop'), new Map(), now);
    assert.equal(unknownStart.shapeId, 'geometry');
    assert.deepEqual(unknownStart.stops, []);
    const mismatched = Transit.vehicleJourney(core(), journey, descriptor('loop', { directionId: 1 }), new Map(), now);
    assert.equal(mismatched.shapeId, undefined);
    const changed = feed([{ trip: descriptor('loop', { scheduleRelationship: 'REPLACEMENT' }) }]);
    const replacement = Transit.vehicleJourney(core(), journey, descriptor('loop'), new Map([['loop', changed.updates]]), now);
    assert.equal(replacement.shapeId, null);
});

test('les horaires temps réel expirent sans garder un index périmé', () => {
    const feed = { timestamp: null, updates: [{ timestamp: 100 }, { timestamp: 220 }] };
    const early = Transit.liveUpdates(feed, 188);
    assert.deepEqual(early, [feed.updates[0]]);
    assert.equal(Transit.liveUpdates(feed, 189), early);
    assert.deepEqual(Transit.liveUpdates(feed, 190), feed.updates);
    assert.deepEqual(Transit.liveUpdates(feed, 190.1), [feed.updates[1]]);
    assert.deepEqual(Transit.liveUpdates(feed, 188), early);
});

test('la reprise du poll n’exécute qu’une actualisation', async t => {
    let calls = 0;
    let release;
    const poll = Transit.createPoll(() => {
        calls++;
        return new Promise(resolve => { release = resolve; });
    }, 60000);
    t.after(() => poll.stop());
    poll.setPaused(true);
    assert.equal(poll.run(), undefined);
    poll.setPaused(false);
    const running = poll.run();
    await Promise.resolve();
    poll.setPaused(true);
    poll.setPaused(false);
    assert.equal(poll.run(), running);
    assert.equal(calls, 1);
    release();
    await running;
});

test('les téléchargements de fiches laissent passer les requêtes des transports', async t => {
    const started = [];
    t.mock.method(globalThis, 'fetch', (url, { signal }) => {
        started.push(url);
        if (url === '/positions') return Promise.resolve(new Response('{}'));
        return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
    });
    const controller = new AbortController();
    t.after(() => controller.abort());
    const queued = Promise.allSettled(Array.from({ length: 12 }, (_, index) =>
        Transit.limitedRequest('/model-' + index, { signal: controller.signal, background: true })));
    await Transit.limitedRequest('/positions');
    assert.deepEqual(started, ['/model-0', '/model-1', '/positions']);
    controller.abort();
    assert((await queued).every(result => result.status === 'rejected' && result.reason.name === 'AbortError'));
});

test('les tracés : la carte GeoJSON du réseau, sinon les shapes de son GTFS', async t => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async url => {
        requests.push(url);
        return new Response('{"type":"FeatureCollection","features":[]}');
    });
    const feeds = geojson => ({ gtfs: 'https://example.org/gtfs.zip', vehpos: 'https://example.org/vp', tripupdate: null,
        servicealerts: null, geojson, timezone: 'Europe/Paris', intervals: {} });
    await Transit.createSource('withmap', null, feeds('https://example.org/lines.geojson')).geometry();
    await Transit.createSource('withoutmap', null, feeds(null)).geometry();
    assert.deepEqual(requests, ['networks/withmap/proxy-cors/proxy_geojson.php', 'networks/withoutmap/proxy-cors/proxy_gtfs.php?action=geometry']);
});
