// Tests of the catalogue tool (tools/mbf-catalog) and of the estimated-position converter (tools/mbf-realtime):
// security of downloads and archives, CSV and GTFS validation, GTFS-RT codec, licences, classification, naming,
// time zones, calendars, trips after midnight and position estimation. No network access.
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

test('Mobility Database naming: authority names and "Powered by" credits are not network names', async () => {
    const { mdbCandidates } = await tool('mbf-catalog/lib/sources.mjs');
    const row = (id, provider, name) => ({ id, data_type: 'gtfs', status: 'active', provider, name, 'location.country_code': 'IE',
        'urls.direct_download': 'https://example.org/' + id + '.zip', 'urls.authentication_type': '0', 'urls.license': '' });
    const authority = 'Transport for Ireland (TFI) / National Transport Authority';
    const names = mdbCandidates([row('1', 'Dublin Bus', authority), row('2', 'Luas', authority), row('3', 'Irish Rail', authority),
        row('4', 'VBB', 'Powered by VBB: http://www.vbb.de/'), row('5', 'Metro', 'Metro Ligero Oeste')], { countries: ['IE'] }).map(item => item.name);
    assert.deepEqual(names, ['Dublin Bus', 'Luas', 'Irish Rail', 'VBB', 'Metro Ligero Oeste']);
});

test('Time zones: service day origin is noon minus 12 h, also on daylight saving days', async () => {
    const { serviceOrigin, localDate, shiftDate, zoneOffset } = await tool('mbf-realtime/lib/estimator.mjs');
    // 2026-03-29: Europe/Paris switches to summer time at 02:00; noon is 10:00 UTC, the origin 22:00 UTC the day before.
    assert.equal(serviceOrigin('20260329', 'Europe/Paris'), Date.UTC(2026, 2, 28, 22) / 1000);
    assert.equal(serviceOrigin('20261205', 'Europe/Paris'), Date.UTC(2026, 11, 4, 23) / 1000);
    assert.equal(serviceOrigin('20261205', 'Europe/London'), Date.UTC(2026, 11, 5, 0) / 1000);
    assert.equal(serviceOrigin('20261205', 'Indian/Reunion'), Date.UTC(2026, 11, 4, 20) / 1000);
    assert.equal(zoneOffset(Date.UTC(2026, 6, 1), 'Europe/Helsinki'), 3 * 3600);
    assert.equal(localDate(Date.UTC(2026, 11, 4, 23, 30), 'Europe/Paris'), '20261205');
    assert.equal(shiftDate('20260301', -1), '20260228');
});

test('Estimated positions: interpolation, delays, trips after midnight, cancellations and unknown trips', async () => {
    const { buildModel } = await tool('mbf-realtime/lib/model.mjs');
    const { estimateVehicles, serviceActive } = await tool('mbf-realtime/lib/estimator.mjs');
    const model = await buildModel(gtfs(), { dates: ['20261204', '20261205', '20261206', '20261225'] });
    assert.equal(serviceActive(model, 'WEEK', '20261205'), true);
    assert.equal(serviceActive(model, 'WEEK', '20261225'), false, 'calendar_dates removal');
    const origin = Date.UTC(2026, 11, 4, 23) / 1000; // 2026-12-05, Europe/Paris
    const feed = entities => ({ entities: entities.map((tripUpdate, i) => ({ id: String(i), tripUpdate })) });
    const at = (seconds, entities) => estimateVehicles(model, feed(entities), { now: (origin + seconds) * 1000, timeZone: 'Europe/Paris' });

    // 08:05: halfway between S1 (08:00) and S2 (08:10), on the shape.
    let { vehicles } = at(8 * 3600 + 300, [{ trip: { tripId: 'T1' }, stopTimeUpdates: [] }]);
    assert.equal(vehicles.length, 1);
    assert.ok(Math.abs(vehicles[0].longitude - 7.27) < 0.001, vehicles[0].longitude);
    assert.equal(vehicles[0].stopId, 'S2');
    assert.equal(vehicles[0].trip.startDate, '20261205');
    assert.equal(vehicles[0].bearing, 90);

    // A 5-minute delay at S1 propagates: at 08:05 the bus is still at the first stop's departure point.
    ({ vehicles } = at(8 * 3600 + 300, [{ trip: { tripId: 'T1' }, stopTimeUpdates: [{ stopSequence: 1, departure: { delay: 300 } }] }]));
    assert.ok(Math.abs(vehicles[0].longitude - 7.26) < 0.0005, vehicles[0].longitude);

    // Dwelling at S2 between 08:10 and 08:11.
    ({ vehicles } = at(8 * 3600 + 630, [{ trip: { tripId: 'T1' }, stopTimeUpdates: [] }]));
    assert.equal(vehicles[0].currentStatus, 1);

    // Not started, ended, cancelled, unknown: no vehicle.
    assert.equal(at(7 * 3600, [{ trip: { tripId: 'T1' }, stopTimeUpdates: [] }]).vehicles.length, 0);
    assert.equal(at(9 * 3600, [{ trip: { tripId: 'T1' }, stopTimeUpdates: [] }]).vehicles.length, 0);
    assert.equal(at(8 * 3600 + 300, [{ trip: { tripId: 'T1', scheduleRelationship: 3 }, stopTimeUpdates: [] }]).vehicles.length, 0);
    const unknown = at(8 * 3600 + 300, [{ trip: { tripId: 'NOPE' }, stopTimeUpdates: [] }]);
    assert.equal(unknown.vehicles.length, 0);
    assert.equal(unknown.stats.unknownTrip, 1);

    // 00:55 on 2026-12-06 belongs to the NIGHT trip of the 5th (24:50 -> 25:10), found without start_date.
    ({ vehicles } = at(24 * 3600 + 3300, [{ trip: { tripId: 'NIGHT' }, stopTimeUpdates: [] }]));
    assert.equal(vehicles.length, 1);
    assert.equal(vehicles[0].trip.startDate, '20261205');
    // Absolute arrival times from the producer win over the timetable.
    ({ vehicles } = at(8 * 3600 + 300, [{ trip: { tripId: 'T1' }, stopTimeUpdates: [{ stopSequence: 2, arrival: { time: origin + 8 * 3600 + 300 } }] }]));
    assert.equal(vehicles[0].stopId, 'S2');
    assert.equal(vehicles[0].currentStatus, 1);
});

test('Converter: stable partition of networks between workers', async () => {
    const { partition } = await tool('mbf-realtime/estimate.mjs');
    const networks = Array.from({ length: 50 }, (_, i) => ({ id: 'fr-net-' + i }));
    const first = partition(networks, 3).map(share => share.map(item => item.id));
    const again = partition([...networks].reverse(), 3).map(share => share.map(item => item.id).reverse());
    assert.deepEqual(again, first);
    assert.equal(first.flat().length, 50);
});
