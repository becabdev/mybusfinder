// Frontend side of the catalogue: defensive parsing of app/networks/catalog/index.json, validity of every generated
// network document and pack, the catalogue proxy in the transport layer, and load tests of the map engine with
// 100, 500, 1 000 and 5 000 catalogue networks (only the networks on screen may load data; the cost of the catalogue
// must stay small and linear).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const NetworkPlugins = require('../app/network-plugins.js');
globalThis.NetworkPlugins = NetworkPlugins;
const NetworkPacks = require('../app/network-packs.js');
const MultiNetwork = require('../app/multi-network.js');
const Transit = require('../app/transit.js');

const catalogDir = path.join(__dirname, '..', 'app', 'networks', 'catalog');
const index = JSON.parse(fs.readFileSync(path.join(catalogDir, 'index.json'), 'utf8'));

test('the generated catalogue index parses without rejected rows', () => {
    const { packs, rows, skipped } = NetworkPacks.parseCatalog(index);
    assert.equal(skipped, 0);
    assert.equal(rows.length, index.networks.length);
    assert.equal(packs.length, index.packs.length);
    assert.equal(new Set(rows.map(row => row.id)).size, rows.length, 'unique identifiers');
    const official = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app/networks/pack.mbf'), 'utf8')).networks.map(file => file.split('/')[0]);
    assert.deepEqual(rows.filter(row => official.includes(row.id)), [], 'no identifier of the base pack');
    assert.ok(fs.statSync(path.join(catalogDir, 'index.json')).size < 512 * 1024, 'index stays small');
});

test('every generated network document and pack is valid for the application', () => {
    const documents = fs.readdirSync(path.join(catalogDir, 'networks'));
    assert.equal(documents.length, index.networks.length);
    for (const file of documents) {
        const raw = JSON.parse(fs.readFileSync(path.join(catalogDir, 'networks', file), 'utf8'));
        assert.doesNotThrow(() => NetworkPlugins.validate(raw, { trusted: true }), file);
        assert.equal(raw.id + '.mbf', file);
        assert.ok(Buffer.byteLength(JSON.stringify(raw)) < 16 * 1024, file + ' under 16 KB');
        // No secret and no credential in a public document.
        assert.doesNotMatch(JSON.stringify(raw.feeds), /[?&](api[_-]?key|apikey|token|key|secret)=/i, file);
    }
    for (const file of fs.readdirSync(path.join(catalogDir, 'packs'))) {
        const raw = JSON.parse(fs.readFileSync(path.join(catalogDir, 'packs', file), 'utf8'));
        assert.doesNotThrow(() => NetworkPlugins.validatePack(raw, { trusted: true }), file);
        assert.ok(raw.networks.length <= 64, file);
    }
});

test('invalid catalogue rows are skipped one by one, never the whole catalogue', () => {
    const good = { i: 'fr-test', n: 'Test', p: 0, k: 'FR', l: [43.7, 7.27, 12], b: [43.6, 7.2, 43.8, 7.3], t: 'Europe/Paris', f: 'vtax', g: 'gps', lv: 'A', col: '#112233', ri: [8, 15, 60] };
    const raw = { formatVersion: 1, generated: '2026-12-05', packs: [{ id: 'mybusfinder.fr.test', name: 'France · Test', country: 'FR' }], networks: [
        good,
        { ...good, i: 'Bad Id' }, { ...good, i: 'fr-a', l: [95, 7, 12] }, { ...good, i: 'fr-b', t: 'Mars/Olympus' }, { ...good, i: 'fr-c', f: 'vz' },
        { ...good, i: 'fr-d', p: 7 }, { ...good, i: 'fr-e', b: [44, 7, 43, 8] }, { ...good, i: 'fr-f', col: 'red' }, { ...good, i: 'fr-g', ri: [0, 1, 9999] },
        { ...good, i: 'fr-test' }
    ] };
    const { rows, skipped } = NetworkPacks.parseCatalog(raw);
    assert.equal(rows.length, 1);
    assert.equal(skipped, 9);
    assert.throws(() => NetworkPacks.parseCatalog({ formatVersion: 2, packs: [], networks: [] }));
    const entry = NetworkPacks.catalogEntry(rows[0]);
    assert.equal(entry.feeds.proxy, 'networks/catalog/proxy.php?n=fr-test&f=');
    assert.equal(entry.feeds.tripupdate, 'vehpos', 'one shared request for a combined feed');
    assert.equal(entry.catalog.location, 'gps');
    assert.equal(entry.feeds.timezone, 'Europe/Paris');
    assert.equal(entry.pack.catalog, true);
    const timetableOnly = NetworkPacks.catalogEntry(NetworkPacks.parseCatalog({ ...raw, networks: [{ ...good, f: undefined, g: undefined, lv: 'D' }] }).rows[0]);
    assert.equal(timetableOnly.feeds.vehpos, null);
    assert.equal(timetableOnly.hasPositions, false);
});

test('the transport layer reaches catalogue networks through the shared proxy only', async () => {
    const requested = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async url => { requested.push(String(url)); return new Response('{}', { status: 503 }); };
    try {
        const entry = NetworkPacks.catalogEntry(NetworkPacks.parseCatalog(index).rows[0]);
        const source = Transit.createSource(entry.id, null, entry.feeds);
        await source.core().catch(() => {});
        source.dispose();
        assert.ok(requested.length && requested.every(url => url.startsWith('networks/catalog/proxy.php?n=' + entry.id + '&f=gtfs')), JSON.stringify(requested));
        // A proxy value outside the catalogue pattern is ignored (per-network proxy directory).
        const other = Transit.createSource('palmbus', null, { ...entry.feeds, proxy: 'https://evil.example/?n=' });
        await other.core().catch(() => {});
        other.dispose();
        assert.ok(requested.at(-1).startsWith('networks/palmbus/proxy-cors/'), requested.at(-1));
    } finally {
        globalThis.fetch = realFetch;
    }
});

function syntheticCatalog(count) {
    // Networks spread over a 10 x 10 degree area (France-sized), as the real catalogue would be at scale.
    const side = Math.ceil(Math.sqrt(count));
    const networks = [];
    for (let i = 0; i < count; i++) {
        const lat = 42 + (Math.floor(i / side) / side) * 9, lon = -4 + ((i % side) / side) * 12;
        networks.push({ i: 'fr-load-' + i, n: 'Réseau ' + i, p: i % 30, c: 'Ville ' + i, r: 'Région ' + (i % 13), k: 'FR', o: 'Exploitant ' + (i % 50),
            l: [+lat.toFixed(4), +lon.toFixed(4), 12], b: [+(lat - 0.05).toFixed(4), +(lon - 0.07).toFixed(4), +(lat + 0.05).toFixed(4), +(lon + 0.07).toFixed(4)],
            t: 'Europe/Paris', m: ['bus'], f: i % 3 ? 'vt' : undefined, g: i % 3 ? 'gps' : undefined, lv: i % 3 ? 'B' : 'D', col: '#336699' });
    }
    const packs = Array.from({ length: 30 }, (_, i) => ({ id: 'mybusfinder.fr.load-' + i, name: 'France · Charge ' + i, country: 'FR', region: 'Région ' + i }));
    return { formatVersion: 1, generated: '2026-12-05', packs, networks };
}

for (const count of [100, 500, 1000, 5000]) {
    test(`load: ${count} catalogue networks`, async t => {
        const raw = syntheticCatalog(count);
        const text = JSON.stringify(raw);
        global.gc?.();
        const heapBefore = process.memoryUsage().heapUsed;
        let started = performance.now();
        const { rows } = NetworkPacks.parseCatalog(JSON.parse(text));
        const entries = rows.map(NetworkPacks.catalogEntry);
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
        assert.ok(parseMs < count * 0.05 + 50, `parse ${parseMs.toFixed(1)} ms`);
        assert.ok(registerMs < count * 0.1 + 100, `register ${registerMs.toFixed(1)} ms`);
        assert.ok(viewMs < 25 + count * 0.01, `view ${viewMs.toFixed(2)} ms`);
        if (global.gc) assert.ok(heapPerNetwork < 8192, `heap per network ${heapPerNetwork.toFixed(0)} B`);
        t.diagnostic(`${count} réseaux : index ${(text.length / 1024).toFixed(0)} Ko, lecture ${parseMs.toFixed(1)} ms, enregistrement ${registerMs.toFixed(1)} ms, ` +
            `vue ${viewMs.toFixed(2)} ms, ${live} actifs, ${new Set(created).size} sources, ${requests.length} requêtes` +
            (global.gc ? `, ${(heapPerNetwork / 1024).toFixed(2)} Ko/réseau` : ''));
    });
}
