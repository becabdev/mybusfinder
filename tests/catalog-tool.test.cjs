// Tests of the catalogue tool (tools/mbf-catalog): security of downloads and archives, CSV and GTFS validation,
// GTFS-RT codec, licences, classification, naming, public URLs and generated plugin files. No network access.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const tool = name => import(path.join(__dirname, '..', 'tools', name));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mbf-catalog-test-'));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));

// Minimal ZIP writer (stored or deflated entries); `declared` overrides the uncompressed size written in the archive.
function zip(entries) {
    const locals = [], central = [];
    let offset = 0;
    for (const { name, data, deflate = true, declared, flags = 0 } of entries) {
        const raw = Buffer.from(data);
        const body = deflate ? zlib.deflateRawSync(raw) : raw;
        const fileName = Buffer.from(name);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(flags, 6);
        header.writeUInt16LE(deflate ? 8 : 0, 8); header.writeUInt32LE(zlib.crc32(raw), 14);
        header.writeUInt32LE(body.length, 18); header.writeUInt32LE(declared ?? raw.length, 22); header.writeUInt16LE(fileName.length, 26);
        const record = Buffer.alloc(46);
        record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(flags, 8);
        record.writeUInt16LE(deflate ? 8 : 0, 10); record.writeUInt32LE(zlib.crc32(raw), 16); record.writeUInt32LE(body.length, 20);
        record.writeUInt32LE(declared ?? raw.length, 24); record.writeUInt16LE(fileName.length, 28); record.writeUInt32LE(offset, 42);
        locals.push(header, fileName, body);
        central.push(record, fileName);
        offset += header.length + fileName.length + body.length;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}
let fileCount = 0;
function write(buffer) {
    const file = path.join(scratch, 'f' + (++fileCount) + '.zip');
    fs.writeFileSync(file, buffer);
    return file;
}

// A small network in Nice: two stops apart, one trip after midnight (25:00), one cancelled-able trip, a shape.
function gtfs({ start = '20260101', end = '20271231', extra = {} } = {}) {
    const files = {
        'agency.txt': 'agency_id,agency_name,agency_url,agency_timezone\nA,Test Bus,https://example.org,Europe/Paris\n',
        'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon\nS1,Gare,43.7000,7.2600\nS2,Port,43.7000,7.2800\nS3,Colline,43.7100,7.2900\n',
        'routes.txt': 'route_id,agency_id,route_short_name,route_long_name,route_type\nR1,A,1,Gare - Colline,3\n',
        'calendar.txt': `service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWEEK,1,1,1,1,1,1,1,${start},${end}\n`,
        'calendar_dates.txt': 'service_id,date,exception_type\nWEEK,20261225,2\n',
        'trips.txt': 'route_id,service_id,trip_id,direction_id,shape_id\nR1,WEEK,T1,0,SH1\nR1,WEEK,NIGHT,0,SH1\n',
        'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n' +
            'T1,08:00:00,08:00:00,S1,1\nT1,08:10:00,08:11:00,S2,2\nT1,08:20:00,08:20:00,S3,3\n' +
            'NIGHT,24:50:00,24:50:00,S1,1\nNIGHT,25:00:00,25:00:00,S2,2\nNIGHT,25:10:00,25:10:00,S3,3\n',
        'shapes.txt': 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH1,43.7000,7.2600,1\nSH1,43.7000,7.2800,2\nSH1,43.7100,7.2900,3\n',
        ...extra
    };
    return write(zip(Object.entries(files).filter(([, data]) => data != null).map(([name, data]) => ({ name, data }))));
}

test('SSRF: only public HTTPS hosts on standard ports, no credentials', async () => {
    const { checkUrl, isPublicAddress } = await tool('mbf-catalog/lib/http.mjs');
    for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
        assert.equal(isPublicAddress(address), false, address);
    }
    assert.equal(isPublicAddress('8.8.8.8'), true);
    assert.equal(isPublicAddress('2001:4860:4860::8888'), true);
    for (const url of ['http://example.org/a.zip', 'https://user:pw@example.org/a', 'https://example.org:22/a', 'ftp://example.org/a', 'https://127.0.0.1/a', 'https://localhost/a']) {
        assert.throws(() => checkUrl(url), undefined, url);
    }
    assert.equal(checkUrl('https://example.org/gtfs.zip').hostname, 'example.org');
});

test('ZIP: path traversal, encryption, unsupported methods and expansion beyond the declared size are refused', async () => {
    const { openZip } = await tool('mbf-catalog/lib/zip.mjs');
    for (const name of ['../evil.txt', '/etc/passwd', 'a/../../b.txt', 'C:\\x.txt']) {
        await assert.rejects(openZip(write(zip([{ name, data: 'x' }]))), undefined, name);
    }
    await assert.rejects(openZip(write(zip([{ name: 'stops.txt', data: 'x', flags: 1 }]))));
    // A bomb: 4 MB of zeros declared as 10 bytes; reading stops at the declared size.
    const bomb = await openZip(write(zip([{ name: 'stops.txt', data: Buffer.alloc(4 << 20), declared: 10 }])));
    await assert.rejects(async () => { for await (const chunk of await bomb.stream('stops.txt')) void chunk; });
    await bomb.close();
    // The total declared size is bounded too.
    await assert.rejects(openZip(write(zip([{ name: 'a.txt', data: 'x', declared: 2000 }])), { maxTotalSize: 1000 }));
});

test('CSV: BOM, CRLF, quoted separators, quotes and newlines', async () => {
    const { rows } = await tool('mbf-catalog/lib/csv.mjs');
    const { Readable } = require('node:stream');
    const text = '\ufeffid,name\r\n1,"Gare, ""Nord"""\r\n2,"deux\nlignes"\n3,\n';
    const out = [];
    for await (const row of rows(Readable.from([Buffer.from(text.slice(0, 9)), Buffer.from(text.slice(9))]))) out.push(row);
    assert.deepEqual(out, [['id', 'name'], ['1', 'Gare, "Nord"'], ['2', 'deux\nlignes'], ['3', '']]);
});

test('GTFS validation: valid feed, trips after midnight, expired and incomplete feeds', async () => {
    const { validateGtfs } = await tool('mbf-catalog/lib/gtfs-validate.mjs');
    const valid = await validateGtfs(gtfs(), { today: '20261205', country: 'FR' });
    assert.equal(valid.status, 'valid', JSON.stringify(valid.errors));
    assert.equal(valid.stats.maxHour, 25);
    assert.deepEqual(valid.timezone, 'Europe/Paris');
    assert.ok(Math.abs(valid.center[0] - 43.703) < 0.02 && Math.abs(valid.center[1] - 7.276) < 0.02);
    assert.ok(valid.sets.trips.has('NIGHT'));

    const expired = await validateGtfs(gtfs({ start: '20240101', end: '20241231' }), { today: '20261205', country: 'FR' });
    assert.equal(expired.status, 'expired');

    const missing = await validateGtfs(gtfs({ extra: { 'stop_times.txt': null } }), { today: '20261205' });
    assert.equal(missing.status, 'invalid');

    // Stops outside the declared country are reported (a French feed located in the Atlantic).
    const elsewhere = await validateGtfs(gtfs({ extra: { 'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon\nS1,A,10.0,-30.0\nS2,B,10.0,-30.1\nS3,C,10.1,-30.1\n' } }),
        { today: '20261205', country: 'FR' });
    assert.equal(elsewhere.status, 'invalid');
});

test('GTFS-RT: encoding round trip and identifier prefix detection', async () => {
    const { decodeFeed, encodeVehiclePositions, entityKinds } = await tool('mbf-catalog/lib/gtfsrt.mjs');
    const { detectPrefix } = await tool('mbf-catalog/lib/rt-validate.mjs');
    const buffer = encodeVehiclePositions({ timestamp: 1796000000, vehicles: [{ entityId: 'e1', trip: { tripId: 'T1', routeId: 'R1', startDate: '20261205' },
        latitude: 43.7, longitude: 7.27, bearing: 90, currentStopSequence: 2, currentStatus: 2, timestamp: 1796000000, stopId: 'S2', vehicle: { id: 'V1' } }] });
    const feed = decodeFeed(buffer);
    assert.equal(feed.header.timestamp, 1796000000);
    assert.equal(feed.entities[0].vehicle.trip.tripId, 'T1');
    assert.ok(Math.abs(feed.entities[0].vehicle.position.latitude - 43.7) < 1e-5);
    assert.deepEqual(entityKinds(feed), { tripUpdates: 0, vehicles: 1, alerts: 0 });
    assert.equal(detectPrefix(['NET:T1', 'NET:T2', 'NET:T3'], new Set(['T1', 'T2', 'T3'])), 'NET:');
    assert.equal(detectPrefix(['T1', 'T2'], new Set(['T1', 'T2'])), null);
    assert.throws(() => decodeFeed(Buffer.from('<html>not protobuf</html>')));
});

test('Licences: known licences, verified overrides, unknown terms never integrable', async () => {
    const { normalizeLicense, integrable } = await tool('mbf-catalog/lib/licenses.mjs');
    assert.equal(normalizeLicense('lov2').policy, 'ok');
    assert.equal(normalizeLicense('odc-odbl').policy, 'conditional');
    assert.equal(normalizeLicense('https://creativecommons.org/licenses/by/4.0/').id, 'CC-BY-4.0');
    assert.equal(integrable(normalizeLicense('')), false);
    assert.equal(integrable(normalizeLicense('https://example.org/our-terms')), false);
    const overrides = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tools/mbf-catalog/config/licenses.json'), 'utf8'));
    const nap = normalizeLicense('https://nap.transportes.gob.es/licencia-datos', overrides);
    assert.equal(nap.policy, 'conditional');
    assert.equal(nap.credit, 'Powered by MITRAMS');
    for (const [raw, value] of Object.entries(overrides)) {
        if (raw.startsWith('_')) continue;
        assert.ok(value.verified?.on && value.verified?.quote, 'verified override ' + raw);
    }
});

test('Classification: states, aggregates, levels and duplicate sources', async () => {
    const { validationState, aggregateReason, level, classify } = await tool('mbf-catalog/lib/classify.mjs');
    const now = Date.parse('2026-12-05T12:00:00Z');
    assert.equal(validationState({ outcome: 'download-failed', validatedAt: '2026-12-05T00:00:00Z', history: { consecutiveFailures: 1 } }, now).state, 'temporarily-unavailable');
    assert.equal(validationState({ outcome: 'download-failed', history: { consecutiveFailures: 4, failingSince: '2026-11-01T00:00:00Z' } }, now).state, 'invalid');
    assert.equal(validationState({ outcome: 'auth-required' }, now).state, 'unverifiable');
    assert.equal(validationState({ outcome: 'checked', gtfs: { status: 'valid', center: [43, 7] } }, now).state, 'functional');
    assert.equal(validationState({ outcome: 'checked', gtfs: { status: 'valid' } }, now).state, 'invalid');

    assert.match(aggregateReason({ name: 'Agrégat des réseaux de la région', source: 'tdg' }, {}), /agrégé/);
    assert.match(aggregateReason({ name: 'Réseau X', source: 'tdg' }, { gtfs: { agencies: Array(30).fill('a') } }), /30 agences/);
    // A German Verkehrsverbund is one network; the publishing authority of a Mobility Database title is not its name.
    assert.equal(aggregateReason({ name: 'naldo Verkehrsverbund', source: 'mdb' }, { gtfs: { agencies: Array(68).fill('a'), spanKm: 250 } }), null);
    assert.equal(aggregateReason({ name: 'Dublin Bus', title: 'Dublin Bus – National Transport Authority', source: 'mdb' }, { gtfs: { agencies: ['a'] } }), null);
    // Several agencies declared, one running every line: operators of one network, not an aggregate.
    const operators = { name: 'Envibus', source: 'tdg', gtfs: { networks: ['TUA TRANSDEV', 'ENVIBUS', 'KEOLIS SOPHIA ANTIPOLIS', 'STCAR'] } };
    assert.equal(aggregateReason(operators, { gtfs: { agencies: Array(4).fill('a'), stats: { agenciesWithRoutes: 1 } } }), null);
    assert.match(aggregateReason(operators, { gtfs: { agencies: Array(4).fill('a'), stats: { agenciesWithRoutes: 4 } } }), /4 réseaux/);

    assert.equal(level({ vehiclePositions: {}, tripUpdates: {}, serviceAlerts: {} }), 'A');
    assert.equal(level({ vehiclePositions: {} }), 'B');
    assert.equal(level({ tripUpdates: {} }), 'C');
    assert.equal(level({}), 'D');

    const result = { outcome: 'checked', gtfs: { status: 'valid', center: [43.7, 7.27], agencies: ['Test'], modes: ['bus'], stats: { stops: 3 },
        stopFingerprint: [1, 2, 3], fingerprintSampling: 'modulo', fingerprintStep: 1, spanKm: 3 }, realtime: [], download: { sha256: 'abc' } };
    const candidate = (key, url) => ({ key, source: 'tdg', country: 'FR', name: 'Test Bus', gtfs: { url }, realtime: [], license: { policy: 'ok' }, alternatives: [] });
    const entries = classify({
        candidates: [candidate('tdg:1', 'https://example.org/a.zip'), candidate('tdg:2', 'https://example.org/a.zip')],
        results: new Map([['tdg:1', result], ['tdg:2', result]]), now
    });
    assert.deepEqual(entries.map(entry => entry.decision).sort(), ['duplicate', 'integrate']);
});

test('Duplicates: a network whose stops lie inside a larger one but whose lines differ is another network', async () => {
    const { routeNameHash, validateGtfs } = await tool('mbf-catalog/lib/gtfs-validate.mjs');
    const { classify, lineOverlap } = await tool('mbf-catalog/lib/classify.mjs');
    assert.equal(routeNameHash('Ligne A', ''), routeNameHash('a', 'Gare - Port'));
    assert.equal(routeNameHash('', 'Ligne Él'), routeNameHash('EL', ''));
    assert.notEqual(routeNameHash('A', ''), routeNameHash('1S', ''));
    assert.equal(routeNameHash('', ' - '), null);
    const valid = await validateGtfs(gtfs(), { today: '20261205', country: 'FR' });
    assert.deepEqual(valid.routeFingerprint, [routeNameHash('1', '')]);
    assert.equal(valid.routeFingerprintStep, 1);

    const lines = names => ({ routeFingerprint: names.map(name => routeNameHash(name, '')).sort((x, y) => x - y), routeFingerprintStep: 1 });
    const urban = lines(['A', 'B', 'C', 'D', 'E', 'F', 'G']), school = lines(['1S', '2S', '3S', '4S', 'A', '33S']);
    assert.equal(lineOverlap(urban, school), 1 / 6);
    assert.equal(lineOverlap(urban, lines(['Ligne A', 'b', 'C'])), 1);
    assert.equal(lineOverlap(urban, lines(['A', 'B'])), null, 'too few lines to tell');
    assert.equal(lineOverlap(urban, {}), null, 'result validated before line fingerprints existed');

    // Urban network: 10 stops, all served by the school network's 30.
    const now = Date.parse('2026-12-05T12:00:00Z');
    const result = (stops, fingerprint) => ({ outcome: 'checked', realtime: [], download: { sha256: 'sha' + stops },
        gtfs: { status: 'valid', center: [43.66, 6.92], bbox: [43.6, 6.9, 43.7, 7.0], agencies: ['Sillages'], modes: { 3: 1 }, stats: { stops },
            stopFingerprint: Array.from({ length: stops }, (_, i) => i + 1), fingerprintSampling: 'modulo', fingerprintStep: 1, spanKm: 20, ...fingerprint } });
    const candidate = (key, name) => ({ key, source: 'tdg', country: 'FR', name, gtfs: { url: 'https://example.org/' + key.slice(4) + '.zip' },
        realtime: [], license: { policy: 'ok' }, alternatives: [] });
    const run = (small, large) => classify({ candidates: [candidate('tdg:u', 'Réseau urbain'), candidate('tdg:s', 'Réseau scolaire')],
        results: new Map([['tdg:u', small], ['tdg:s', large]]), now }).map(entry => entry.key + ' ' + entry.decision).sort();
    assert.deepEqual(run(result(10, urban), result(30, school)), ['tdg:s integrate', 'tdg:u integrate']);
    // Same lines: the smaller feed is a subset of the larger one, as before; and without line fingerprints, unchanged.
    assert.deepEqual(run(result(10, urban), result(30, lines(['A', 'B', 'C', 'D', 'E', 'F', 'G', '1S']))), ['tdg:s integrate', 'tdg:u duplicate']);
    assert.deepEqual(run(result(10), result(30)), ['tdg:s integrate', 'tdg:u duplicate']);
    // One network published twice under two line-naming conventions (Vitré: « 3510 » and « 10 ») stays a duplicate.
    assert.equal(run(result(28, urban), result(30, school)).filter(item => item.endsWith('duplicate')).length, 1);
});

test('Mobility Database naming: authority names and "Powered by" credits are not network names', async () => {
    const { mdbCandidates } = await tool('mbf-catalog/lib/sources.mjs');
    const row = (id, provider, name) => ({ id, data_type: 'gtfs', status: 'active', provider, name, 'location.country_code': 'IE',
        'urls.direct_download': 'https://example.org/' + id + '.zip', 'urls.authentication_type': '0', 'urls.license': '' });
    const authority = 'Transport for Ireland (TFI) / National Transport Authority';
    const names = mdbCandidates([row('1', 'Dublin Bus', authority), row('2', 'Luas', authority), row('3', 'Irish Rail', authority),
        row('4', 'VBB', 'Powered by VBB: http://www.vbb.de/'), row('5', 'Metro', 'Metro Ligero Oeste')], { countries: ['IE'] }).map(item => item.name);
    assert.deepEqual(names, ['Dublin Bus', 'Luas', 'Irish Rail', 'VBB', 'Metro Ligero Oeste']);
});

test('Hand-declared sources: same candidate shape, integrable only with a dated licence or authorisation', async () => {
    const { manualCandidates } = await tool('mbf-catalog/lib/sources.mjs');
    const { integrable } = await tool('mbf-catalog/lib/licenses.mjs');
    const declared = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tools/mbf-catalog/config/sources.json'), 'utf8'));
    for (const candidate of manualCandidates(declared)) {
        assert.match(candidate.key, /^manual:[a-z0-9-]+$/);
        assert.equal(candidate.source, 'manual');
        assert.ok(integrable(candidate.license), candidate.key + ' : licence ou autorisation renseignée');
        assert.ok(candidate.license.obligations, candidate.key + ' : conditions écrites');
        const item = declared.datasets.find(entry => 'manual:' + entry.id === candidate.key);
        assert.match(item.found?.on || '', /^\d{4}-\d{2}-\d{2}$/, candidate.key + ' : date de la vérification');
    }
    const base = { id: 'test', name: 'Test', gtfs: 'https://example.org/gtfs.zip' };
    const [unknown] = manualCandidates({ datasets: [base] });
    assert.equal(integrable(unknown.license), false, 'no policy: never integrated');
    assert.deepEqual(unknown.realtime, []);
    const [withFeed] = manualCandidates({ datasets: [{ ...base, realtime: [{ url: 'https://example.org/rt', declared: ['vehiclePositions'] }] }] });
    assert.deepEqual(withFeed.realtime.map(feed => [feed.url, feed.declared]), [['https://example.org/rt', ['vehiclePositions']]]);
    assert.throws(() => manualCandidates({ datasets: [{ ...base, gtfs: 'http://example.org/gtfs.zip' }] }), /HTTPS/);
    assert.throws(() => manualCandidates({ datasets: [{ ...base, id: 'Bad Id' }] }), /id invalide/);
    assert.throws(() => manualCandidates({ datasets: [{ ...base, realtime: [{ url: 'https://example.org/rt', declared: ['vehicles'] }] }] }), /temps réel/);
});

test('Public URLs: a URL with credentials is replaced by its keyless stable URL, never published', async () => {
    const { publicFeedUrl, hasCredentials } = await tool('mbf-catalog/lib/generate.mjs');
    const stable = 'https://www.data.gouv.fr/api/1/datasets/r/10b87ffe-e6bb-494d-93df-bb6019e223d9';
    assert.equal(publicFeedUrl('https://example.org/gtfs.zip', stable), 'https://example.org/gtfs.zip');
    assert.equal(publicFeedUrl('https://example.org/static?apiKey=SECRET', stable), stable);
    assert.equal(publicFeedUrl('https://example.org/static?Key=SECRET&OperatorCode=X', 'https://example.org/other?token=T'), null);
    assert.equal(publicFeedUrl('https://example.org/static?subscription-key=S', null), null);
    assert.equal(publicFeedUrl('http://example.org/gtfs.zip', null), null, 'HTTPS only');
    assert.ok(hasCredentials('https://example.org/?access_token=1'));
    assert.ok(!hasCredentials('https://example.org/?keyword=1&OperatorCode=2'));
});

test('Names: operators and numbered variants give way to the commercial name, shared names get a qualifier', async () => {
    const { displayName, distinctNames, isFlexResource } = await tool('mbf-catalog/lib/generate.mjs');
    assert.equal(displayName({ source: 'tdg', name: 'Keolis', title: 'Navette Aéroport de Bordeaux' }), 'Navette Aéroport de Bordeaux');
    assert.equal(displayName({ source: 'tdg', name: 'KEOLIS AMIENS', title: 'Réseau urbain Ametis' }), 'Ametis');
    assert.equal(displayName({ source: 'tdg', name: 'keolis_littoral', title: 'Réseau urbain - Navette Ariane' }), 'Navette Ariane');
    assert.equal(displayName({ source: 'tdg', name: 'MOUVENBUS 2', title: "Réseau urbain Mouv'enbus" }), "Mouv'enbus");
    assert.equal(displayName({ source: 'tdg', name: 'MOBIGO 21', title: 'Mobigo Côte-d’Or' }), 'MOBIGO 21');
    assert.equal(displayName({ source: 'mdb', name: 'Belgian Mobility Company', title: 'Société des Transports Intercommunaux de Bruxelles (STIB / MIVB) – Belgian Mobility Company' }), 'STIB / MIVB');
    const item = (key, name, title, place, agency = 'X') => ({ entry: { key, candidate: { source: 'tdg', name, title }, result: { gtfs: { agencies: [{ name: agency }] } } },
        place: { country: 'FR', ...place } });
    const regional = [item('a', 'Transports en Nouvelle-Aquitaine', 'Gironde (33)', { subdivision: 'Gironde' }),
        item('b', 'Transports en Nouvelle-Aquitaine', 'Landes (40)', { subdivision: 'Landes' }),
        item('c', 'Transports en Nouvelle-Aquitaine', 'Creuse (23)', { subdivision: 'Creuse' }),
        item('d', 'Transports en Nouvelle-Aquitaine', 'Corrèze (19)', { subdivision: 'Corrèze' })];
    assert.deepEqual([...distinctNames(regional).values()], ['Transports en Nouvelle-Aquitaine · Gironde', 'Transports en Nouvelle-Aquitaine · Landes',
        'Transports en Nouvelle-Aquitaine · Creuse', 'Transports en Nouvelle-Aquitaine · Corrèze']);
    const kinds = [item('e', 'CoqueliGO', 'Réseau scolaire CoqueliGO', {}), item('f', 'CoqueliGO', 'Réseau urbain CoqueliGO', {}), item('g', 'CoqueliGO', 'TAD réseau CoqueliGO', {})];
    assert.deepEqual([...distinctNames(kinds).values()], ['CoqueliGO (scolaire)', 'CoqueliGO', 'CoqueliGO (à la demande)']);
    const towns = [item('h', 'Colibri', 'Réseau urbain Colibri', { area: 'CC Terres Touloises' }), item('i', 'COLIBRI', 'Réseau urbain Colibri', { area: 'CC de Miribel et du Plateau' })];
    assert.deepEqual([...distinctNames(towns).values()], ['Colibri · CC Terres Touloises', 'COLIBRI · CC de Miribel et du Plateau']);
    assert.deepEqual([...distinctNames([towns[0]], { h: 'Colibri (Toul)' }).values()], ['Colibri (Toul)'], 'names fixed by hand');
    // A namesake of a base pack network (TAM in Montpellier) is qualified; names that are file names are replaced.
    assert.deepEqual([...distinctNames([item('j', 'TAM', 'Réseau urbain TAM', { area: 'CC de la Plaine de l’Ain' })], {}, [{ name: 'TAM', country: 'FR' }]).values()],
        ['TAM · CC de la Plaine de l’Ain']);
    assert.equal(displayName({ source: 'tdg', name: 'GTFS modifié', title: 'Réseau urbain TCL' }), 'TCL');
    assert.ok(isFlexResource({ gtfs: { title: 'Description du TAD zonal (GTFS-Flex) - réseau Corolis' } }));
    assert.ok(isFlexResource({ gtfs: { title: 'gtfs_setram_flex.zip' } }));
    assert.ok(!isFlexResource({ gtfs: { title: 'Arrêts, horaires et parcours théoriques (GTFS)', url: 'https://example.org/flexibus.zip' } }));
});

test('Plugin files: the base pack layout, one stub per published feed', async () => {
    const { pluginFiles } = await tool('mbf-catalog/lib/generate.mjs');
    const document = { formatVersion: 2, type: 'network', id: 'fr-test', feeds: { gtfs: { url: 'https://example.org/g.zip' },
        gtfsRealtime: { combined: { url: 'https://example.org/rt', entities: ['vehiclePositions', 'tripUpdates'] } } } };
    const files = pluginFiles(document);
    assert.deepEqual([...files.keys()].sort(), ['network.mbf', 'proxy-cors/proxy_gtfs.php', 'proxy-cors/proxy_tripupdate.php', 'proxy-cors/proxy_vehpos.php']);
    // The same stub as the base pack: the URL is read from ../network.mbf, never from the request.
    const base = fs.readFileSync(path.join(__dirname, '..', 'app/networks/palmbus/proxy-cors/proxy_gtfs.php'), 'utf8');
    const strip = text => text.replace(/^\/\/.*\n/gm, '');
    assert.equal(strip(files.get('proxy-cors/proxy_gtfs.php')), strip(base));
    assert.equal(JSON.parse(files.get('network.mbf')).id, 'fr-test');
});
