const { test } = require('node:test');
const assert = require('node:assert/strict');
const MultiNetwork = require('../app/multi-network.js');
const Transit = require('../app/transit.js');

const now = 1796034600000;
const day = now / 1000;
const tick = () => new Promise(resolve => setImmediate(resolve));
const view = (lat, lng, zoom = 14, size = 0.03) => ({
    lat, lng, zoom, south: lat - size, north: lat + size, west: lng - size, east: lng + size
});
const descriptor = (id, latitude, longitude) => ({
    id, name: id, location: { latitude, longitude, zoom: 13 }
});
const core = (...coordinates) => ({
    revision: '1', routes: { R: { s: '12' } },
    stops: Object.fromEntries(coordinates.map(([lat, lon], index) => ['S' + index, { lat, lon }]))
});

function memoryStorage(values = new Map()) {
    return { getItem: name => values.get(name), setItem: (name, value) => values.set(name, value) };
}

function fixture(t, options = {}) {
    const requests = [];
    const events = [];
    const sources = [];
    const storage = options.storage || memoryStorage();
    let time = now;
    const manager = MultiNetwork.create({
        storage, now: () => time, onData: (type, entry) => events.push([type, entry.id]), onContext() {},
        transport: {
            ...Transit,
            createSource(id) {
                const controller = new AbortController();
                const snapshot = () => Promise.resolve({
                    message: {
                        header: { timestamp: time / 1000 }, entity: [{ id: 'same', vehicle: {
                            timestamp: time / 1000, vehicle: { id: 'same' }, trip: { tripId: 'T', routeId: 'R' },
                            position: { latitude: 43.55, longitude: 7.02 }
                        } }]
                    }
                });
                const source = {
                    signal: controller.signal, dispose: () => controller.abort(),
                    available: type => type === 'vehpos', interval: () => 4000,
                    core() {
                        requests.push([id, 'core']);
                        return Promise.resolve(options.loadCore?.(id) || options.cores?.[id] || core([43.55, 7.02]));
                    },
                    realtime() {
                        requests.push([id, 'positions']);
                        return options.positions ? options.positions(id, controller.signal) : snapshot();
                    },
                    preloadPositions() {
                        requests.push([id, 'preload']);
                        return options.preload ? options.preload(id, controller.signal, snapshot) : snapshot();
                    }
                };
                sources.push([id, source]);
                return source;
            }
        }
    });
    t.after(() => manager.dispose());
    return { manager, requests, events, sources, storage, advance(ms) { time += ms; } };
}

test('official defaults, overlap and identical feed identifiers', async t => {
    const { manager, requests } = fixture(t);
    manager.register([descriptor('city-a', 43.55, 7.02), descriptor('city-b', 43.55, 7.03), descriptor('remote', 49.4, 1.1)]);
    assert([...manager.entries.values()].every(manager.enabled));
    manager.setView(view(43.55, 7.02));
    await tick();
    assert.deepEqual(manager.context.networks.map(entry => entry.id), ['city-a', 'city-b']);
    assert.equal(manager.entries.get('city-a').positions.vehicles.size, 1);
    assert.equal(manager.entries.get('city-b').positions.vehicles.size, 1);
    assert.deepEqual(requests.filter(([id]) => id === 'remote'), [['remote', 'preload']]);
    assert.notEqual(MultiNetwork.key('city-a', 'same'), MultiNetwork.key('city-b', 'same'));
    assert.deepEqual(MultiNetwork.split(MultiNetwork.key('mbf:org.test', 'vehicle:1')), ['mbf:org.test', 'vehicle:1']);
});

test('disabling cancels in-flight requests and reactivating starts a fresh source', async t => {
    const completions = [];
    const { manager, requests, events, sources, storage } = fixture(t, {
        positions: () => new Promise(resolve => completions.push(resolve))
    });
    manager.register([descriptor('city', 43.55, 7.02)]);
    manager.setView(view(43.55, 7.02));
    manager.setOfficial(['city'], false);
    assert.equal(sources[0][1].signal.aborted, true);
    completions[0]({ message: { header: { timestamp: day }, entity: [] } });
    await tick();
    assert(!events.some(([type]) => type === 'positions'));
    assert.deepEqual(manager.context.networks, []);
    const restored = fixture(t, { storage }).manager;
    restored.register([descriptor('city', 43.55, 7.02)]);
    assert.equal(restored.enabled(restored.entries.get('city')), false);
    manager.setOfficial(['city'], true);
    await tick();
    assert.equal(requests.filter(([, kind]) => kind === 'positions').length, 2);
    assert.equal(sources[1][1].signal.aborted, false);
});

test('rapid moves unload old feeds, wide zoom does not poll, pinned details survive', async t => {
    const { manager, requests } = fixture(t, { cores: { east: core([48.8, 2.3]) } });
    manager.register([descriptor('south', 43.55, 7.02), descriptor('east', 48.8, 2.3)]);
    manager.setView(view(43.55, 7.02));
    await tick();
    const south = manager.entries.get('south');
    manager.pin('schedule', 'south');
    manager.setView(view(48.8, 2.3));
    assert.deepEqual(manager.context.networks.map(entry => entry.id), ['east']);
    assert(south.live);
    manager.setView(view(46, 4, 5, 6));
    assert(manager.context.wide);
    assert.deepEqual(manager.context.networks, []);
    const count = requests.length;
    manager.pin('schedule', null);
    manager.refresh();
    assert.equal(south.source, null);
    assert.equal(requests.length, count);
    manager.setView(view(50, -6));
    assert.deepEqual(manager.context.area, []);
});

test('footprints cover disconnected territories without filling their bounding rectangle', async t => {
    const { manager, requests } = fixture(t);
    manager.register([descriptor('islands', 10, 179.96)]);
    manager.applyCoverage({ islands: {
        cells: MultiNetwork.coverageFromStops(core([10, 179.96], [10, -179.96], [35, 0]).stops), generated: day
    } });
    manager.setView(view(20, 90));
    assert.equal(requests.length, 0);
    manager.setView(view(10, 180, 14, 0.08));
    assert.deepEqual(manager.context.networks.map(entry => entry.id), ['islands']);
});

test('a custom network with no map position is discovered via static GTFS', async t => {
    const { manager, requests } = fixture(t);
    const installed = { id: 'mbf:fixture', name: 'Fixture', plugin: { options: {} },
        record: { instance: 'one', enabled: true } };
    manager.register([installed]);
    manager.setView(view(43.55, 7.02));
    assert.deepEqual(requests, [['mbf:fixture', 'core']]);
    await tick();
    assert.deepEqual(manager.context.networks.map(entry => entry.id), ['mbf:fixture']);
    assert(requests.some(([id, type]) => id === 'mbf:fixture' && type === 'positions'));
    manager.setCustom('mbf:fixture', false);
    assert.equal(manager.entries.get('mbf:fixture').source, null);
    manager.setCustom('mbf:fixture', undefined);
    assert.equal(manager.enabled(manager.entries.get('mbf:fixture')), true);
});

test('realtime failure is isolated, backed off and recoverable', async t => {
    let shouldFail = true;
    const { manager, requests, advance } = fixture(t, {
        positions: id => id === 'broken' && shouldFail
            ? Promise.reject(new Error('HTTP 503'))
            : Promise.resolve({ message: { header: { timestamp: day }, entity: [] } })
    });
    manager.register([descriptor('healthy', 43.55, 7.02), descriptor('broken', 43.55, 7.02)]);
    manager.setView(view(43.55, 7.02));
    await tick();
    assert(manager.entries.get('broken').errors.has('positions'));
    assert(manager.entries.get('healthy').positions);
    advance(4000);
    manager.setView(view(43.55, 7.02));
    await tick();
    assert.equal(requests.filter(([id, kind]) => id === 'broken' && kind === 'positions').length, 1);
    shouldFail = false;
    advance(4000);
    manager.setView(view(43.55, 7.02));
    await tick();
    assert.equal(manager.entries.get('broken').errors.size, 0);
});

test('the queue reserves GPS slots in a dense viewport', async t => {
    const { manager, requests } = fixture(t, { positions: () => new Promise(() => {}) });
    manager.register(Array.from({ length: 30 }, (_, i) => descriptor('net-' + i, 43.55, 7.02)));
    manager.setView(view(43.55, 7.02));
    assert.equal(requests.length, 8);
    await tick();
    assert.equal(requests.filter(([, type]) => type === 'positions').length, 6);
});

test('slow static loads do not block the first positions at the map centre', async t => {
    const { manager, requests } = fixture(t, { loadCore: () => new Promise(() => {}) });
    const others = Array.from({ length: 8 }, (_, index) => descriptor('overlap-' + index, 43.60 + index * 0.01, 7.02));
    manager.register([...others, descriptor('centre', 43.55, 7.02)]);
    manager.setView(view(43.55, 7.02));
    assert.deepEqual(requests.filter(([, type]) => type === 'positions').map(([id]) => id),
        ['centre', 'overlap-0', 'overlap-1', 'overlap-2', 'overlap-3', 'overlap-4']);
    assert.deepEqual(requests.find(([, type]) => type === 'core'), ['centre', 'core']);
    await tick();
    assert.equal(manager.entries.get('centre').positions.vehicles.size, 1);
    assert.equal(manager.entries.get('centre').core, undefined);
});

test('remote GPS snapshots are fetched in parallel and reused on arrival without loading remote schedules', async t => {
    const pending = new Map();
    const { manager, requests, events } = fixture(t, {
        preload: (id, signal, snapshot) => new Promise(resolve => pending.set(id, { resolve, signal, snapshot }))
    });
    manager.register([descriptor('far', 49.4, 1.1), descriptor('centre', 43.55, 7.02),
        descriptor('nearer', 44.1, 7.04), descriptor('middle', 46, 7.02)]);
    manager.setView(view(43.55, 7.02));
    await tick();
    assert.deepEqual([...pending.keys()], ['nearer', 'middle']);
    assert.equal(manager.entries.get('middle').source, undefined);
    const { resolve, snapshot } = pending.get('nearer');
    resolve(await snapshot());
    await tick();
    assert(pending.has('far'));
    assert(!events.some(([kind, id]) => id === 'nearer' && kind === 'positions'));
    manager.setView(view(44.1, 7.04));
    assert.equal(manager.entries.get('nearer').positions.vehicles.size, 1);
    assert(events.some(([kind, id]) => id === 'nearer' && kind === 'positions'));
    manager.setOfficial(['middle'], false);
    assert(pending.get('middle').signal.aborted);
    assert(!requests.some(([id, kind]) => id === 'far' && kind !== 'preload'));
});

test('official positions and departures sharing one endpoint use one request', async t => {
    const fetchBefore = global.fetch;
    const urls = [];
    global.fetch = async url => {
        urls.push(url);
        return new Response(new Uint8Array([1, 2, 3]));
    };
    t.after(() => { global.fetch = fetchBefore; });
    const source = Transit.createSource('network', null, { vehpos: 'same-feed', tripupdate: 'same-feed' });
    t.after(source.dispose);
    const decode = buffer => new Uint8Array(buffer)[0];
    const [positions, trips] = await Promise.all([
        source.realtime('vehpos', true, decode), source.realtime('tripupdate', false, decode)
    ]);
    assert.equal(positions.message, 1);
    assert.equal(trips, 1);
    assert.equal(urls.length, 1);
});
