// Frontend side of the generated networks (tools/mbf-catalog): every generated network is a network of the official
// pack « My Bus Finder Base » (pack.mbf), of the base pack's kind ({id}/network.mbf and the same proxy-cors stubs),
// loaded by the official loader; its entries go through the per-network proxy directory like the historical networks,
// and load tests of the map engine with 100, 500, 1 000 and 5 000 generated networks (only the networks on screen may
// load data).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const NetworkPlugins = require('../app/network-plugins.js');
globalThis.NetworkPlugins = NetworkPlugins;
const NetworkPacks = require('../app/network-packs.js');
const MultiNetwork = require('../app/multi-network.js');
const Transit = require('../app/transit.js');

const networksDir = path.join(__dirname, '..', 'app', 'networks');
const basePack = JSON.parse(fs.readFileSync(path.join(networksDir, 'pack.mbf'), 'utf8'));
const GENERATED_BY = 'My Bus Finder (catalogue automatique)';
const readDocument = file => JSON.parse(fs.readFileSync(path.join(networksDir, file), 'utf8'));
const generatedIds = basePack.networks.filter(file => readDocument(file).metadata?.author === GENERATED_BY).map(file => file.split('/')[0]);
const historicalIds = basePack.networks.map(file => file.split('/')[0]).filter(id => !generatedIds.includes(id));
const STUBS = { gtfs: 'proxy_gtfs.php', vehpos: 'proxy_vehpos.php', tripupdate: 'proxy_tripupdate.php', servicealerts: 'proxy_servicealerts.php' };

// Serves app/ for the loader, like the web server: pack.php returns the manifest and its documents.
function localFetch(log = []) {
    return async url => {
        url = String(url);
        log.push(url);
        const reply = text => new Response(text, { status: text === null ? 404 : 200 });
        if (url === 'networks/pack.php') {
            const pack = fs.readFileSync(path.join(networksDir, 'pack.mbf'), 'utf8');
            const documents = JSON.parse(pack).networks.map(item => JSON.stringify(item) + ':' + fs.readFileSync(path.join(networksDir, item), 'utf8'));
            return reply('{"pack":' + pack + ',"documents":{' + documents.join(',') + '}}');
        }
        const file = path.join(networksDir, url.replace(/^networks\//, ''));
        return reply(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
    };
}
const memoryStorage = () => { const map = new Map(); return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)) }; };

test('the official pack lists the historical networks first, then every generated network', () => {
    assert.ok(generatedIds.length > 64, 'the generated networks are in pack.mbf');
    assert.deepEqual(basePack.networks.slice(0, historicalIds.length).map(file => file.split('/')[0]), historicalIds, 'historical networks first');
    assert.deepEqual(generatedIds, [...generatedIds].sort(), 'generated networks sorted');
    assert.equal(new Set(basePack.networks).size, basePack.networks.length, 'unique paths');
    assert.doesNotThrow(() => NetworkPlugins.validatePack(basePack, { trusted: true }));
    assert.ok(fs.statSync(path.join(networksDir, 'pack.mbf')).size < NetworkPlugins.MAX_OFFICIAL_PACK_FILE);
    assert.equal(fs.existsSync(path.join(networksDir, 'packs')), false, 'no separate generated packs');
});

test('community packs keep their 64-network limit', () => {
    assert.throws(() => NetworkPlugins.validatePack({ ...basePack, id: 'community.test' }), /networks/);
    const small = { ...basePack, id: 'community.test', networks: basePack.networks.slice(0, 64), vehicleDefinitions: [] };
    assert.doesNotThrow(() => NetworkPlugins.validatePack(small));
});

test('generated networks are base-pack-style plugins: valid document, feed stubs, no credential', () => {
    for (const id of generatedIds) {
        const file = path.join(networksDir, id, 'network.mbf');
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        const document = NetworkPlugins.validateDocument(raw, { trusted: true }, 'network');
        assert.equal(document.id, id);
        assert.ok(fs.statSync(file).size < NetworkPlugins.MAX_FILE, id + ' under the document limit');
        assert.doesNotMatch(JSON.stringify(raw.feeds), /[?&](api[_-]?key|apikey|token|key|secret|password)=/i, id);
        // A stub for each published feed, and none for an absent one (no request to a feed that does not exist).
        const stubs = new Set(fs.readdirSync(path.join(networksDir, id, 'proxy-cors')));
        for (const [type, stub] of Object.entries(STUBS)) {
            const published = type === 'gtfs' || !!NetworkPlugins.feedFor(document, type);
            assert.equal(stubs.has(stub), published, id + ' ' + stub);
            if (published) assert.match(fs.readFileSync(path.join(networksDir, id, 'proxy-cors', stub), 'utf8'), /mbf-feed\.php/);
        }
    }
});

test('the official pack loads in one request and its generated networks become decorated official entries', async () => {
    const log = [];
    const { packs } = await NetworkPacks.loadOfficial({ storage: memoryStorage(), fetchImpl: localFetch(log) });
    assert.deepEqual(log, ['networks/pack.php']);
    assert.deepEqual(packs[0].problems, []);
    const entries = NetworkPacks.officialEntries(packs);
    assert.equal(entries.length, basePack.networks.length);
    const tbm = entries.find(entry => entry.id === 'fr-tbm-transports-bordeaux-metropole');
    assert.ok(tbm, 'TBM is published');
    assert.equal(tbm.pack.official, true);
    assert.equal(tbm.pack.name, 'My Bus Finder Base');
    assert.equal(tbm.catalog.location, 'gps');
    assert.ok(tbm.feeds.vehpos && tbm.feeds.tripupdate && tbm.feeds.servicealerts);
    const calibus = entries.find(entry => entry.id === 'fr-calibus');
    assert.equal(calibus.feeds.vehpos, null, 'timetables only: no real-time feed');
    assert.equal(calibus.hasPositions, false);
    assert.equal(calibus.catalog.level, 'D');
    for (const id of historicalIds) assert.equal(entries.find(entry => entry.id === id).catalog, undefined, id + ' keeps its historical behaviour');
});

test('the transport layer reaches a generated network through its own proxy directory, real time only when published', async () => {
    const requested = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async url => { requested.push(String(url)); return new Response('{}', { status: 503, headers: { 'Retry-After': '20' } }); };
    try {
        const { packs } = await NetworkPacks.loadOfficial({ storage: memoryStorage(), fetchImpl: localFetch() });
        const calibus = NetworkPacks.officialEntries(packs).find(entry => entry.id === 'fr-calibus');
        const source = Transit.createSource(calibus.id, null, calibus.feeds);
        const error = await source.core().then(() => null, error => error);
        assert.equal(error?.retryAfter, 20, 'the server delay reaches the scheduler');
        assert.equal(source.available('vehpos'), false);
        assert.equal(source.available('tripupdate'), false);
        source.dispose();
        assert.ok(requested.length && requested.every(url => url.startsWith('networks/fr-calibus/proxy-cors/proxy_gtfs.php?')), JSON.stringify(requested));
    } finally {
        globalThis.fetch = realFetch;
    }
});

function syntheticEntries(count) {
    // Networks spread over a 10 x 10 degree area (France-sized), as the real catalogue would be at scale.
    const side = Math.ceil(Math.sqrt(count));
    const networks = [];
    for (let i = 0; i < count; i++) {
        const lat = 42 + (Math.floor(i / side) / side) * 9, lon = -4 + ((i % side) / side) * 12;
        const realtime = i % 3 ? { vehiclePositions: { url: 'https://example.org/vp' + i, refreshInterval: 8 } } : {};
        networks.push({ formatVersion: 2, type: 'network', id: 'fr-load-' + i, version: '1.0.0', metadata: { name: 'Réseau ' + i },
            network: { city: 'Ville ' + i, region: 'Région ' + (i % 13), country: 'FR', timezone: 'Europe/Paris', defaultColor: '#336699',
                map: { latitude: +lat.toFixed(4), longitude: +lon.toFixed(4), zoom: 12 },
                coverage: [[+(lat - 0.05).toFixed(4), +(lon - 0.07).toFixed(4), +(lat + 0.05).toFixed(4), +(lon + 0.07).toFixed(4)]] },
            feeds: { gtfs: { url: 'https://example.org/gtfs' + i + '.zip' }, gtfsRealtime: realtime },
            catalog: { operators: ['Exploitant ' + (i % 50)], modes: ['bus'], capabilities: { level: i % 3 ? 'B' : 'D', vehicleLocation: i % 3 ? 'gps' : 'none' } } });
    }
    return networks;
}

for (const count of [100, 500, 1000, 5000]) {
    test(`load: ${count} generated networks`, async t => {
        const documents = syntheticEntries(count);
        global.gc?.();
        const heapBefore = process.memoryUsage().heapUsed;
        let started = performance.now();
        const networks = documents.map(document => ({ path: document.id + '/network.mbf',
            document: NetworkPlugins.validateDocument(document, { trusted: true }, 'network') }));
        const entries = NetworkPacks.officialEntries([{ id: 'mybusfinder.base', official: true, base: 'networks/', manifest: { name: 'Charge' }, networks }]);
        const parseMs = performance.now() - started;

        const created = [];
        const requests = [];
        const manager = MultiNetwork.create({
            storage: { getItem: () => null, setItem() {} }, onData() {}, onContext() {},
            transport: { ...Transit, createSource(id) {
                created.push(id);
                return { signal: new AbortController().signal, dispose() {}, available: type => type === 'vehpos', interval: () => 8000,
                    core() { requests.push([id, 'core']); return new Promise(() => {}); },
                    realtime() { requests.push([id, 'positions']); return new Promise(() => {}); },
                    preloadPositions() { requests.push([id, 'preload']); return new Promise(() => {}); } };
            } }
        });
        t.after(() => manager.dispose());
        started = performance.now();
        manager.register(entries);
        const registerMs = performance.now() - started;
        // A city-sized view in the middle of the area, then a pan: reconciling must not scale with the catalogue.
        const view = (lat, lng) => ({ lat, lng, zoom: 13, south: lat - 0.04, north: lat + 0.04, west: lng - 0.06, east: lng + 0.06 });
        started = performance.now();
        manager.setView(view(46.5, 2));
        for (let i = 1; i <= 20; i++) manager.setView(view(46.5 + i * 0.01, 2 + i * 0.01));
        const viewMs = (performance.now() - started) / 21;
        await new Promise(resolve => setImmediate(resolve));
        global.gc?.();
        const heapPerNetwork = (process.memoryUsage().heapUsed - heapBefore) / count;

        const live = [...manager.entries.values()].filter(entry => entry.live).length;
        assert.ok(live <= 12, 'live networks ' + live);
        assert.ok(new Set(created).size <= 12 + 8, 'sources created ' + new Set(created).size);
        assert.ok(requests.length <= 60, 'requests ' + requests.length);
        assert.ok(registerMs < count * 0.1 + 100, `register ${registerMs.toFixed(1)} ms`);
        assert.ok(viewMs < 25 + count * 0.01, `view ${viewMs.toFixed(2)} ms`);
        t.diagnostic(`${count} réseaux : validation + entrées ${parseMs.toFixed(1)} ms, enregistrement ${registerMs.toFixed(1)} ms, ` +
            `vue ${viewMs.toFixed(2)} ms, ${live} actifs, ${new Set(created).size} sources, ${requests.length} requêtes` +
            (global.gc ? `, ${(heapPerNetwork / 1024).toFixed(2)} Ko/réseau` : ''));
    });
}
