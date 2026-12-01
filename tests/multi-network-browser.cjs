// Run with MBF_BROWSER=/path/to/chromium node tests/multi-network-browser.cjs.
// Uses local, colliding GTFS fixtures and Chromium's debugging pipe.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const protobuf = require('../src/defer/protobuf.js');
const MultiNetwork = require('../app/multi-network.js');

const root = path.resolve(__dirname, '..');
const buildVersion = /'([^']+)'/.exec(fs.readFileSync(path.join(root, 'build.js'), 'utf8'))[1];
const baseline = process.env.MBF_BASELINE_ROOT;
const type = protobuf.parse(fs.readFileSync(path.join(root, 'app/gtfs-realtime.proto'), 'utf8')).root.lookupType('transit_realtime.FeedMessage');
const fixtureRows = [
    ['palmbus', 'Palm Bus', [43.550, 7.020], '0074A9'],
    ['lignesdazur', 'Lignes d’Azur', [43.556, 7.034], 'BA532D'],
    ['reseaumistral', 'Réseau Mistral', [43.125, 5.93], '427349']
];
const fleetSize = 80;
const media = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css',
    '.json': 'application/json', '.png': 'image/png', '.wav': 'audio/wav' };
const replies = new Map();
const requestLog = [];
let configuration;
let failNice = false;
let palmbusStopSnapshot;

function scheduleTime(epoch) {
    return new Date(epoch * 1000).toISOString().slice(11, 19);
}

function loadFixture() {
    const epoch = Math.floor(Date.now() / 1000);
    const serviceDate = new Date(epoch * 1000).toISOString().slice(0, 10).replaceAll('-', '');
    const networks = [];
    for (const [id, name, [lat, lon], color] of fixtureRows) {
        const routes = { R: { s: '12', l: name + ' Ligne principale', c: color, t: 'FF0000' } };
        const stops = {
            A: { n: name + ' Alpha', lat, lon },
            B: { n: name + ' Beta', lat, lon: lon + 0.012 },
            C: { n: name + ' Terminus', lat, lon: lon + 0.022 }
        };
        for (let i = 0; i < 1500; i++) {
            stops['P' + i] = { n: name + ' Point ' + i, lat: lat + (i % 30) / 1700, lon: lon + (i % 47) / 1800 };
        }
        const core = { timezone: 'UTC', routes, stops, calendar: {}, calendarDates: { [serviceDate]: { added: ['S'] } } };
        const coordinates = [[lat, lon], [lat, lon + 0.012], [lat, lon + 0.022]];
        const visits = coordinates.map((_, index) => ({
            stop_id: ['A', 'B', 'C'][index], stop_sequence: index + 1, departure_time: scheduleTime(epoch + 120 + index * 210)
        }));
        const trips = Array.from({ length: fleetSize }, (_, i) => ({
            trip_id: 'T' + i, route_id: 'R', service_id: 'S', direction_id: '0', trip_headsign: name + ' Terminus', shape_id: 'S'
        }));
        const base = '/app/networks/' + id;
        const batch = Object.fromEntries(trips.map(trip => [trip.trip_id, { trip, stops: visits, frequencies: [] }]));
        const route = { trips, stopTimes: Object.fromEntries(trips.map(trip => [trip.trip_id, visits])), frequencies: {} };
        for (const [operation, value] of Object.entries({
            core, route, stop_times_by_trips: batch, stop_journeys: { R: route }, prediction_shapes: { S: coordinates }
        })) {
            replies.set(base + '/proxy-cors/proxy_gtfs.php?action=' + operation, () => [200, value, 'application/json', 'fixture']);
        }
        replies.set(base + '/proxy-cors/proxy_geojson.php', () => [200, { type: 'FeatureCollection', features: [{
            type: 'Feature', properties: { route_id: 'R' },
            geometry: { type: 'LineString', coordinates: coordinates.map(([y, x]) => [x, y]) }
        }] }]);
        replies.set(base + '/setvar/vehicules/index.php', () => [200, []]);
        replies.set(base + '/proxy-cors/track_vehicule.php', () => [200, {}]);
        const feeds = {};
        for (const kind of ['vehpos', 'tripupdate', 'servicealerts']) {
            feeds[kind] = 'https://example.org/' + id + '/' + kind;
            replies.set(base + '/proxy-cors/proxy_' + kind + '.php', () => {
                if (failNice && id === 'lignesdazur' && kind === 'vehpos') return [503, {}];
                const atStop = id === 'palmbus' && kind === 'vehpos' && palmbusStopSnapshot;
                const now = atStop || Math.floor(Date.now() / 1000);
                const entities = trips.map((trip, index) => {
                    const descriptor = { tripId: trip.trip_id, routeId: 'R', startDate: serviceDate, directionId: 0 };
                    return kind === 'vehpos' ? { id: 'E' + index, vehicle: {
                        trip: descriptor, vehicle: { id: 'V' + index, label: 'Bus ' + index }, timestamp: now - 2,
                        ...(atStop && index === 0 ? { currentStatus: 1, currentStopSequence: 2, stopId: 'B', occupancyStatus: 5 } : {}),
                        position: { latitude: lat + index / 100000, longitude: lon + ((now - epoch) * 8 + index) / 100000,
                            speed: atStop && index === 0 ? 0 : 8, bearing: 90 }
                    } } : { id: 'E' + index, tripUpdate: {
                        trip: descriptor, timestamp: now,
                        stopTimeUpdate: [{ stopId: 'B', stopSequence: 2, departure: { time: epoch + 400, delay: 60 } }]
                    } };
                });
                const entity = kind === 'servicealerts' ? [{ id: 'E0', alert: {
                    informedEntity: [{ routeId: 'R' }], headerText: { translation: [{ text: 'Alerte ' + name, language: 'fr' }] }
                } }] : entities;
                const timestamp = id === 'reseaumistral' && kind !== 'servicealerts' ? now - 120 : now;
                const message = type.fromObject({ header: { gtfsRealtimeVersion: '2.0', timestamp }, entity });
                return [200, Buffer.from(type.encode(message).finish()), 'application/x-protobuf'];
            });
        }
        networks.push({ id, name, region: name, settings: { networkname: id, theme: { maincolor: '#' + color },
            map: { defaultzoom: '[' + lat + ', ' + lon + '], 14' }, proxy: feeds } });
        // MBF format 2: the same fixture as a network document of the official pack.
        replies.set(base + '/network.mbf', () => [200, { formatVersion: 2, type: 'network', id, version: '1.0.0',
            metadata: { name }, network: { code: id, area: name, defaultColor: '#' + color, timezone: 'Europe/Paris',
                map: { latitude: lat, longitude: lon, zoom: 14 } },
            feeds: { gtfs: { url: 'https://example.org/' + id + '/gtfs.zip' }, gtfsRealtime: {
                vehiclePositions: { url: feeds.vehpos, refreshInterval: 4 }, tripUpdates: { url: feeds.tripupdate, refreshInterval: 4 },
                serviceAlerts: { url: feeds.servicealerts, refreshInterval: 60 } } } }]);
    }
    configuration = { default: 'palmbus', groups: [{ label: 'Réseaux de test', networks }] };
    // Former catalogue, still served for runs against a baseline tree (MBF_BASELINE_ROOT).
    replies.set('/app/networks-index.json', () => [200, configuration]);
    const pack = { formatVersion: 2, type: 'pack', id: 'mybusfinder.base', name: 'Réseaux de test',
        version: '1.0.0', networks: fixtureRows.map(([id]) => id + '/network.mbf') };
    replies.set('/app/networks/pack.mbf', () => [200, pack]);
    // Single-request bundle served by networks/pack.php in production.
    replies.set('/app/networks/pack.php', () => [200, { pack, documents: Object.fromEntries(pack.networks.map(item =>
        [item, replies.get('/app/networks/' + item)()[1]])) }]);
    replies.set('/app/networks/coverage.php', () => [200, {}]);
}
loadFixture();

const accountFixture = `
(() => {
    const user = { uid: 'account-fixture', displayName: 'Compte de test', email: 'fixture@example.org' };
    const listeners = new Set();
    const snapshots = settings => ({ exists: true, data: () => ({ settings }) });
    window.accountWrites = [];
    window.applyAccountSettings = settings => listeners.forEach(listener => listener(snapshots(settings)));
    const firestore = () => ({
        collection(name) {
            const empty = { metadata: { fromCache: false, hasPendingWrites: false }, docs: [], docChanges: () => [] };
            const emptyCollection = { where: () => emptyCollection, limit: () => emptyCollection, onSnapshot(...args) {
                const listener = typeof args[0] === 'function' ? args[0] : args[1];
                queueMicrotask(() => listener(empty));
                return () => {};
            } };
            if (name !== 'users') return { ...emptyCollection, doc: () => ({ collection: () => emptyCollection }) };
            return { doc: () => ({
                get: () => new URLSearchParams(location.search).has('slow-settings')
                    ? new Promise(() => {}) : Promise.resolve(snapshots({})),
                onSnapshot(listener) { listeners.add(listener); return () => listeners.delete(listener); },
                set: async data => accountWrites.push(data),
                update: async () => {}
            }) };
        }
    });
    firestore.Timestamp = { now: () => ({ toMillis: () => Date.now() }) };
    firestore.FieldValue = { serverTimestamp: Date.now };
    window.firebase = { apps: [], initializeApp() { this.apps.push({}); }, firestore,
        auth: () => ({ currentUser: user, onAuthStateChanged(listener) { queueMicrotask(() => listener(user)); return () => {}; } })
    };
})();
`;
replies.set('/fake-firebase/firebase-app-compat.js', () => [200, Buffer.from(accountFixture), 'application/javascript']);
for (const part of ['auth', 'firestore']) {
    replies.set('/fake-firebase/firebase-' + part + '-compat.js', () => [200, Buffer.alloc(0), 'application/javascript']);
}

const server = createServer((req, res) => {
    req.resume();
    const url = new URL(req.url, 'http://127.0.0.1');
    const useBaseline = url.pathname.startsWith('/baseline/');
    const pathname = useBaseline ? url.pathname.slice('/baseline'.length) : url.pathname;
    const file = pathname === '/app/' ? '/app/index.html' : pathname;
    const operation = pathname + (url.searchParams.has('action') ? '?action=' + url.searchParams.get('action') : '');
    const hit = replies.get(operation);
    const respond = ([status, value, contentType = 'application/json', revision]) => {
        const data = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
        requestLog.push({ pathname, operation, size: data.length });
        res.writeHead(status, { 'Content-Type': contentType, 'Content-Length': data.length, 'Cache-Control': 'no-store',
            ...(revision ? { 'X-GTFS-Revision': revision } : {}) });
        res.end(data);
    };
    if (hit) {
        if (pathname.includes('lignesdazur') && operation.endsWith('=core')) {
            setTimeout(() => { if (!res.destroyed) respond(hit()); }, 450);
        } else respond(hit());
        return;
    }
    if (pathname.endsWith('defaultzoom.txt')) {
        return respond([200, Buffer.from('[43.55, 7.02], 14'), 'text/plain']);
    }
    if (!useBaseline && pathname === '/app/network-plugin-source.js' && !url.searchParams.has('v')) {
        return respond([200, Buffer.from('const { safeId, cleanText } = PluginGTFS;'), 'application/javascript']);
    }
    const original = useBaseline && baseline && path.join(baseline, file);
    const target = original && fs.existsSync(original) ? original : path.join(root, file);
    fs.readFile(target, (error, data) => {
        if (error) return respond([404, {}]);
        if (file === '/app/index.html' && url.searchParams.has('account-fixture')) {
            data = Buffer.from(data.toString().replace('https://www.gstatic.com/firebasejs/10.13.0/', '/fake-firebase/'));
        }
        respond([200, data, media[path.extname(file)] || 'application/octet-stream']);
    });
});

async function run() {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mbf-multinetwork-'));
    const browser = spawn(process.env.MBF_BROWSER || 'chromium', [
        '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
        '--disable-background-networking', '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const pending = new Map();
    const errors = new Map();
    let seq = 0, incoming = '';
    browser.once('error', error => { for (const op of pending.values()) op.reject(error); });
    browser.stdio[4].on('data', chunk => {
        incoming += chunk;
        let delimiter;
        while ((delimiter = incoming.indexOf('\0')) >= 0) {
            const message = JSON.parse(incoming.slice(0, delimiter));
            incoming = incoming.slice(delimiter + 1);
            const operation = pending.get(message.id);
            if (operation) {
                pending.delete(message.id);
                if (message.error) operation.reject(new Error(message.error.message));
                else operation.resolve(message.result);
            }
            if (message.method === 'Runtime.exceptionThrown') errors.get(message.sessionId)?.push(message.params.exceptionDetails);
        }
    });
    function call(method, params = {}, sessionId) {
        return new Promise((resolve, reject) => {
            if (browser.exitCode !== null) return reject(new Error('Chromium exited'));
            pending.set(++seq, { resolve, reject });
            browser.stdio[3].write(JSON.stringify({ id: seq, method, params, sessionId }) + '\0');
        });
    }
    async function tab(prefix, mobile, extraQuery = '') {
        const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
        const send = (method, params) => call(method, params, sessionId);
        const exceptions = [];
        errors.set(sessionId, exceptions);
        await send('Page.enable');
        await send('Runtime.enable');
        await send('Network.enable');
        await send('Performance.enable');
        await send('Network.setBlockedURLs', { urls: ['https://*'] });
        if (mobile) {
            await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
            await send('Emulation.setCPUThrottlingRate', { rate: 4 });
        }
        await send('Page.addScriptToEvaluateOnNewDocument', { source: `
            const params = new URLSearchParams(location.search);
            localStorage.setItem('termsconds' + ${JSON.stringify(buildVersion)}, 'true');
            localStorage.setItem('premiereUtilisation', 'true');
            localStorage.setItem('isStandardView', 'true');
            localStorage.setItem('preferredLanguage', 'fr');
            if (params.has('no-basemap-tiles')) {
                localStorage.setItem('mapPosition_palmbus', JSON.stringify({ center: [43.55, 7.02], zoom: 2 }));
            }
            if (params.has('startup-error')) {
                window.addEventListener('mbf-map-ready', () => {
                    window.setupVehicleControls = () => { throw new Error('Simulated startup failure'); };
                }, { once: true });
            }
            if (params.has('slow-settings')) localStorage.removeItem('improvedVehiclePositions');
            else localStorage.setItem('improvedVehiclePositions', 'true');
            window.longTasks = [];
            new PerformanceObserver(list => longTasks.push(...list.getEntries().map(entry => entry.duration)))
                .observe({ type: 'longtask', buffered: true });
        ` });
        await send('Page.navigate', { url: origin + prefix + '/app/?network=palmbus' + extraQuery });
        const evaluate = async expression => {
            const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
            return result.value;
        };
        async function expect(condition) {
            for (let i = 0; i < 180; i++) {
                if (await evaluate('Boolean(' + condition + ')').catch(() => false)) return;
                await pause(70);
            }
            throw new Error(condition + '\n' + JSON.stringify(exceptions));
        }
        return { send, evaluate, expect, exceptions, close: () => call('Target.closeTarget', { targetId }) };
    }
    async function checkBottomSheetScroll(tab) {
        const { evaluate, expect } = tab;
        await evaluate(`(() => {
            BottomSheet.collapse();
            const fill = document.getElementById('bs-drag-fill');
            const hint = document.getElementById('bs-drag-fill-hint');
            const sheet = document.getElementById('bottom-sheet');
            const isContinuous = () => {
                const sheetBottom = sheet.getBoundingClientRect().bottom;
                const fillTop = fill.getBoundingClientRect().top;
                return fillTop <= sheetBottom && sheetBottom - fillTop <= 2;
            };
            const sheetRect = sheet.getBoundingClientRect();
            const navigationRect = document.getElementById('bs-navigation').getBoundingClientRect();
            if (getComputedStyle(fill).visibility !== 'hidden' ||
                getComputedStyle(hint).visibility !== 'hidden' ||
                fill.getBoundingClientRect().height <= 0 ||
                hint.textContent.trim() !== t('bottomMenuSwipeHint') || !isContinuous() ||
                sheetRect.bottom - navigationRect.bottom < 0 ||
                sheetRect.bottom - navigationRect.bottom > 20 ||
                Math.abs(innerHeight - sheetRect.bottom - parseFloat(getComputedStyle(sheet).bottom)) > 1) {
                throw new Error('The bottom-menu continuation must be hidden until an upward swipe starts');
            }
            const startY = sheetRect.bottom - 12;
            const pointer = (type, y) => new PointerEvent(type, {
                bubbles: true, pointerId: 42, pointerType: 'touch',
                clientX: innerWidth / 2, clientY: y
            });
            sheet.dispatchEvent(pointer('pointerdown', startY));
            window.dispatchEvent(pointer('pointermove', startY - 12));
        })()`);
        await expect(`(() => {
            const fill = document.getElementById('bs-drag-fill');
            const hint = document.getElementById('bs-drag-fill-hint');
            const navigation = document.getElementById('bs-navigation');
            const sheet = document.getElementById('bottom-sheet');
            const hintRect = hint.getBoundingClientRect();
            const navigationRect = navigation.getBoundingClientRect();
            return fill.classList.contains('bs-show-hint') &&
                getComputedStyle(fill).visibility === 'visible' &&
                getComputedStyle(hint).visibility === 'visible' &&
                sheet.classList.contains('bs-hint-active') &&
                navigationRect.bottom < hintRect.top &&
                sheet.getBoundingClientRect().bottom - navigationRect.bottom > 30;
        })()`);
        await evaluate(`(() => {
            const sheet = document.getElementById('bottom-sheet');
            const navigation = document.getElementById('bs-navigation');
            const y = (navigation.getBoundingClientRect().bottom + sheet.getBoundingClientRect().bottom) / 2;
            window.dispatchEvent(new PointerEvent('pointerup', {
                bubbles: true, pointerId: 42, pointerType: 'touch',
                clientX: innerWidth / 2, clientY: y - 12
            }));
        })()`);
        await expect(`(() => {
            const fill = document.getElementById('bs-drag-fill');
            const sheet = document.getElementById('bottom-sheet');
            const navigation = document.getElementById('bs-navigation');
            return getComputedStyle(fill).visibility === 'hidden' &&
                !sheet.classList.contains('bs-hint-active') &&
                sheet.getBoundingClientRect().bottom - navigation.getBoundingClientRect().bottom <= 20;
        })()`);
        await evaluate(`(() => {
            const sheet = document.getElementById('bottom-sheet');
            sheet.style.transition = 'none';
            sheet.style.transform = 'translate(-50%, -100px)';
            void sheet.offsetHeight;
            sheet.style.transition = 'transform 0.8s linear';
            BottomSheet.expand();
        })()`);
        await expect(`(() => {
            const sheet = document.getElementById('bottom-sheet');
            const fill = document.getElementById('bs-drag-fill');
            const hint = document.getElementById('bs-drag-fill-hint');
            return !sheet.classList.contains('bs-collapsed') &&
                getComputedStyle(fill).display === 'none' &&
                getComputedStyle(hint).visibility === 'hidden' &&
                Math.abs(innerHeight - sheet.getBoundingClientRect().bottom -
                    parseFloat(getComputedStyle(sheet).bottom)) <= 1;
        })()`);
        await evaluate(`(() => {
            const sheet = document.getElementById('bottom-sheet');
            sheet.style.transition = '';
            BottomSheet.collapse();
        })()`);
        await expect("!document.getElementById('bottom-sheet').getAnimations().some(animation => animation.playState === 'running')");
        await evaluate(`(() => {
            const tile = document.querySelector('#bs-navigation .bs-tile');
            const rect = tile.getBoundingClientRect();
            const startY = rect.top + rect.height / 2;
            window.bottomMenuDragStartY = startY;
            const pointer = (type, y) => new PointerEvent(type, {
                bubbles: true, pointerId: 41, pointerType: 'touch',
                clientX: rect.left + rect.width / 2, clientY: y
            });
            tile.dispatchEvent(pointer('pointerdown', startY));
            window.dispatchEvent(pointer('pointermove', startY - 20));
            window.dispatchEvent(pointer('pointermove', startY - 380));
        })()`);
        assert(await evaluate(`(() => {
            const sheet = document.getElementById('bottom-sheet');
            const fill = document.getElementById('bs-drag-fill');
            const sheetRect = sheet.getBoundingClientRect();
            const fillRect = fill.getBoundingClientRect();
            return sheet.classList.contains('bs-dragging') &&
                fillRect.top <= sheetRect.bottom &&
                sheetRect.bottom - fillRect.top <= 2 &&
                Math.abs(fillRect.bottom - innerHeight) <= 1 &&
                getComputedStyle(fill).pointerEvents === 'none' &&
                getComputedStyle(fill).visibility === 'visible' &&
                fill.classList.contains('bs-show-hint') &&
                getComputedStyle(document.getElementById('bs-drag-fill-hint')).visibility === 'visible';
        })()`), 'The dragged bottom menu must have a continuous backdrop below it');
        await evaluate(`window.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, pointerId: 41, pointerType: 'touch',
            clientY: window.bottomMenuDragStartY - 380
        })); delete window.bottomMenuDragStartY`);
        await expect("!document.getElementById('bottom-sheet').getAnimations().some(animation => animation.playState === 'running')");
        assert(await evaluate(`getComputedStyle(document.getElementById('bs-drag-fill')).visibility === 'hidden'`),
            'The bottom-menu continuation must hide when the gesture ends');
        assert(await evaluate(`(() => {
            const sheet = document.getElementById('bottom-sheet');
            const styles = getComputedStyle(sheet);
            const blur = Number(styles.backdropFilter.match(/blur\\(([\\d.]+)px\\)/)?.[1]);
            const alpha = Number(styles.backgroundColor.match(/,\\s*([\\d.]+)\\)$/)?.[1]);
            return blur >= 11 && blur < 13 && alpha > 0.45 && alpha < 0.5;
        })()`), 'The expanded sheet must use a translucent, blurred backdrop');
        await evaluate(`(() => {
            localStorage.setItem('favoriteSchedules_palmbus', JSON.stringify(Array.from({ length: 6 }, (_, i) => ({
                routeId: 'R', stopId: 'B', destinationId: i === 0 ? 'C' : '',
                destinationName: 'Terminus', directionId: '0', stopName: 'Favori ' + (i + 1)
            }))));
            BottomSheet.enterFullscreen();
        })()`);
        await expect("document.querySelectorAll('#bs-favorites-list .bs-departure-toggle:not([hidden])').length === 6");
        await expect("!document.getElementById('bottom-sheet').getAnimations().some(animation => animation.playState === 'running')");
        assert(await evaluate(`(() => {
            const styles = getComputedStyle(document.getElementById('bottom-sheet'));
            const blur = Number(styles.backdropFilter.match(/blur\\(([\\d.]+)px\\)/)?.[1]);
            const alpha = Number(styles.backgroundColor.match(/,\\s*([\\d.]+)\\)$/)?.[1]);
            return blur >= 17 && blur < 19 && alpha > 0.7 && alpha < 0.75;
        })()`), 'Fullscreen sheet blur must increase while remaining translucent');
        const before = await evaluate(`(() => {
            const content = document.getElementById('bs-content');
            const first = document.querySelector('#bs-favorites-list > :first-child');
            const toggle = first.querySelector('.bs-departure-toggle');
            toggle.click();
            toggle.focus({ preventScroll: true });
            content.scrollTop = 160;

            const source = networkManager.entries.get('palmbus').source;
            const original = source.forStops;
            const state = window.sheetScrollTest = { first, toggle, original, source, pending: 0 };
            const hold = new Promise(resolve => { state.resume = resolve; });
            source.forStops = (...args) => {
                state.pending++;
                return hold.then(() => original(...args));
            };
            refreshVisiblePassages();
            return content.scrollTop;
        })()`);
        assert(before >= 80, 'The fixture must allow meaningful scrolling');
        await expect('sheetScrollTest.pending >= 2');
        assert.equal(await evaluate('sheetScrollTest.pending'), 2, 'Identical favorite lookups share an in-flight computation');
        assert.equal(await evaluate("document.getElementById('bs-content').scrollTop"), before);
        assert(await evaluate('sheetScrollTest.toggle.isConnected && document.activeElement === sheetScrollTest.toggle'));

        const later = await evaluate(`(() => {
            const content = document.getElementById('bs-content');
            content.scrollTop += 50;
            const state = sheetScrollTest;
            state.source.forStops = state.original;
            state.resume();
            return content.scrollTop;
        })()`);
        assert(later > before);
        await expect('!sheetScrollTest.toggle.isConnected');
        assert.equal(await evaluate("document.getElementById('bs-content').scrollTop"), later);
        assert(await evaluate(`(() => {
            const first = document.querySelector('#bs-favorites-list > :first-child');
            const toggle = first.querySelector('.bs-departure-toggle');
            return first === sheetScrollTest.first && document.activeElement === toggle &&
                toggle.getAttribute('aria-expanded') === 'true';
        })()`));
        await evaluate(`(() => {
            localStorage.removeItem('favoriteSchedules_palmbus');
            expandedDepartureGroups.clear();
            delete window.sheetScrollTest;
            _refreshBottomSheetFavorites();
            BottomSheet.collapse();
        })()`);
    }
    async function metrics(browserTab, offset) {
        const { metrics: data } = await browserTab.send('Performance.getMetrics');
        const values = Object.fromEntries(data.map(item => [item.name, item.value]));
        const transport = requestLog.slice(offset).filter(item =>
            item.pathname.startsWith('/app/networks/') && item.pathname.endsWith('.php'));
        return {
            readyMs: Math.round(await browserTab.evaluate('performance.now()')),
            jsHeapMB: Number((values.JSHeapUsedSize / 1048576).toFixed(2)),
            taskMs: Math.round(values.TaskDuration * 1000),
            transportRequests: transport.length,
            transportBytes: transport.reduce((total, item) => total + item.size, 0),
            longTasks: await browserTab.evaluate('longTasks.length')
        };
    }
    const deadline = setTimeout(() => browser.kill('SIGKILL'), 55000);
    try {
        if (baseline) {
            const offset = requestLog.length;
            const old = await tab('/baseline', false);
            await old.expect(`markerPool.active.size >= ${fleetSize} && gtfsInitialized &&
                markerPool.get('V0')?._journeyStops.length > 1 && geoJsonLines.length`);
            console.log('baseline, one network', await metrics(old, offset));
            await old.close();
        }
        const offset = requestLog.length;
        const app = await tab('', false);
        const { evaluate, expect } = app;
        await expect("typeof window.PluginTransit?.create === 'function' && typeof window.PluginGTFS === 'undefined'");
        await expect(`networkManager &&
            document.getElementById('loading-screen').style.display === 'none'`);
        const key = (id, raw) => JSON.stringify(MultiNetwork.key(id, raw));
        await expect('markerPool.active.size === ' + fleetSize * 2);
        await expect("performance.getEntriesByType('resource').some(entry => entry.name.includes('/reseaumistral/proxy-cors/proxy_vehpos.php'))");
        assert.deepEqual(requestLog.slice(offset).filter(req => req.pathname.includes('reseaumistral') && req.pathname.includes('/proxy_'))
            .map(req => path.basename(req.pathname)), ['proxy_vehpos.php']);
        await evaluate('window.initialMap = map; void 0');
        await expect(`markerPool.get(${key('palmbus', 'V0')})._journeyStops.length > 1 &&
            markerPool.get(${key('lignesdazur', 'V0')})._journeyStops.length > 1`);
        await expect('geoJsonLines.length === 2 && geoJsonLines.every(layer => map.hasLayer(layer))');
        await evaluate(`(() => {
            const entry = networkManager.entries.get('palmbus');
            const activeLines = entry.activeLineIds;
            entry.activeLineIds = new Set([...activeLines, ${key('palmbus', 'NO-SHAPE')}]);
            map.setZoom(10);
            updateLinesDisplay();
            entry.activeLineIds = activeLines;
            updateLinesDisplay();
        })()`);
        await expect('geoJsonLines.length === 2 && geoJsonLines.every(layer => map.hasLayer(layer))');
        console.log('current, two networks', await metrics(app, offset));
        assert(await evaluate(`lineColors[${key('palmbus', 'R')}] !== lineColors[${key('lignesdazur', 'R')}]`));
        assert(await evaluate(`stopNameMap[${key('palmbus', 'B')}] !== stopNameMap[${key('lignesdazur', 'B')}]`));
        await expect(`vehiclePrediction.engine.get(${key('palmbus', 'V0')}) &&
            vehiclePrediction.engine.get(${key('lignesdazur', 'V0')}) &&
            networkManager.entries.get('palmbus').predictionGeometry.shapes.get('S')?.shape &&
            networkManager.entries.get('lignesdazur').predictionGeometry.shapes.get('S')?.shape`);
        await evaluate(`(() => {
            const search = document.getElementById('bs-search-input');
            search.value = 'Bus 0';
            search.dispatchEvent(new Event('input'));
        })()`);
        assert(await evaluate("document.getElementById('bs-search-results').textContent.includes('Bus 0')"));
        await evaluate("document.getElementById('bs-search-clear').click()");

        assert(await evaluate(`(() => {
            const first = markerPool.get(${key('palmbus', 'V0')});
            const second = markerPool.get(${key('palmbus', 'V1')});
            const icon = marker => marker.getElement().querySelector('linearGradient').id;
            return !first.getPopup() && !second.getPopup() && first.options.icon === second.options.icon &&
                icon(first) !== icon(second) &&
                first.getElement().querySelector('.marker-arrow-path').getAttribute('stroke') === 'url(#' + icon(first) + ')';
        })()`));
        await evaluate(`void markerPool.get(${key('palmbus', 'V0')}).fire('click', { originalEvent: {} })`);
        await expect(`markerPool.get(${key('palmbus', 'V0')}).isPopupOpen()`);
        await evaluate(`void markerPool.get(${key('palmbus', 'V0')}).fire('click', { originalEvent: {} })`);
        await expect(`!markerPool.get(${key('palmbus', 'V0')}).getPopup()`);
        await evaluate(`void markerPool.get(${key('palmbus', 'V0')}).fire('keypress', { originalEvent: { keyCode: 13 } })`);
        await expect(`markerPool.get(${key('palmbus', 'V0')}).isPopupOpen()`);
        await evaluate(`void markerPool.get(${key('palmbus', 'V0')}).closePopup()`);

        const popupColors = await evaluate(`(() => {
            const entry = networkManager.entries.get('palmbus');
            const marker = markerPool.get(${key('palmbus', 'V0')});
            marker.openPopup();
            const popup = marker.getPopup().getElement();
            const probe = document.createElement('span');
            probe.style.color = TextColorUtils.getOptimal(lineColors[marker.line]);
            const automatic = probe.style.color;
            const areas = ['.vehicle-network-name', '.line-title', '.vehicle-direction', '.stops-section'];
            const featured = areas.map(selector => getComputedStyle(popup.querySelector(selector)).color);
            let custom;
            entry.plugin = { options: {} };
            try {
                renderVehiclePopup(marker, Date.now() / 1000);
                custom = getComputedStyle(popup.querySelector('.line-title')).color;
            } finally {
                delete entry.plugin;
                marker.closePopup();
            }
            return { automatic, featured, custom };
        })()`);
        assert.deepEqual(popupColors.featured, Array(4).fill(popupColors.automatic));
        assert.equal(popupColors.custom, 'rgb(255, 0, 0)');

        palmbusStopSnapshot = await evaluate(`(() => {
            const marker = markerPool.get(${key('palmbus', 'V0')});
            marker.openPopup();
            window.liveVehiclePopup = marker.getPopup();
            return networkManager.entries.get('palmbus').positions.order;
        })()`);
        try {
            await evaluate('networkManager.refresh()');
            await expect(`(() => {
                const marker = markerPool.get(${key('palmbus', 'V0')});
                const popup = marker.getPopup();
                return popup === liveVehiclePopup && popup.getElement().querySelector('.stops-header').textContent.includes(t('dooropen')) &&
                    !popup.getElement().querySelector('.stops-section').textContent.includes('Palm Bus Alpha');
            })()`);
        } finally {
            palmbusStopSnapshot = null;
            await evaluate(`markerPool.get(${key('palmbus', 'V0')}).closePopup(); delete window.liveVehiclePopup`);
        }

        await checkBottomSheetScroll(app);
        await evaluate(`(() => {
            const now = Date.now() / 1000;
            for (let i = 0; i < 1200; i++) {
                const id = 'history-' + String(i).padStart(4, '0');
                window.vehicleServiceEnd[networkKey('palmbus', id)] = now;
            }
            document.getElementById('bs-network-lines').click();
        })()`);
        await expect("document.querySelectorAll('.menu-network-heading').length === 2");
        await expect("document.querySelector('#menu .bus-item[data-bus-id]')");
        assert(await evaluate("document.querySelectorAll('#menu .bus-item').length < 100"));
        assert(await evaluate("document.querySelectorAll('#menu .out-of-service-section .bus-item').length === 0"));
        await evaluate("document.getElementById('menu').scrollTop = 1000000");
        await expect("[...document.querySelectorAll('#menu .out-of-service-section .bus-id')].some(row => row.textContent === 'history-1199')");
        assert(await evaluate("document.querySelectorAll('#menu .bus-item').length < 100"));
        await evaluate('closeMenu()');
        await expect("document.getElementById('menu').style.display === 'none' && !document.querySelector('#menu .bus-item')");
        await evaluate(`(() => {
            for (let i = 0; i < 1200; i++) {
                const id = 'history-' + String(i).padStart(4, '0');
                delete window.vehicleServiceEnd[networkKey('palmbus', id)];
            }
            updateMenu();
            document.getElementById('bs-network-lines').click();
        })()`);
        await expect("document.querySelector('#menu .bus-item[data-bus-id]') && !document.querySelector('#menu .out-of-service-section')");
        await evaluate("closeMenu(); document.getElementById('bs-service-alerts').click()");
        await expect("document.getElementById('webview-frame').contentDocument?.querySelector('#alerts-container .alert-card')?.textContent.includes('Alerte Palm Bus')");
        await evaluate("closeUpdatePopup(); showUpdatePopup('schedule.html')");
        await expect("document.getElementById('webview-frame').contentDocument?.querySelector('#lines-view.active #lines-list .bus-item')?.textContent.includes('Palm Bus')");
        await evaluate("document.getElementById('webview-frame').contentDocument.querySelector('#lines-list .bus-item').click()");
        await expect("document.getElementById('webview-frame').contentDocument?.querySelector('#destinations-view.active, #stops-view.active')");
        await evaluate("map.setView([43.125, 5.93], 14, { animate: false }); void 0");
        await expect("visibleNetworkIds.size === 1 && visibleNetworkIds.has('reseaumistral')");
        assert(await evaluate("map === initialMap && document.getElementById('webview-frame').hasAttribute('src')"));
        await expect(`map.hasLayer(markerPool.get(${key('reseaumistral', 'V0')}))`);
        await evaluate("closeUpdatePopup(); showUpdatePopup('schedule.html')");
        await expect("document.getElementById('webview-frame').contentDocument?.querySelector('#lines-view.active #lines-list .bus-item')?.textContent.includes('Réseau Mistral')");
        await evaluate("closeUpdatePopup(); showUpdatePopup('alerts.html')");
        await expect("document.getElementById('webview-frame').contentDocument?.querySelector('#alerts-container .alert-card')?.textContent.includes('Alerte Réseau Mistral')");
        await evaluate(`closeUpdatePopup(); openFavoriteSchedule({ network: 'palmbus', routeId: ${key('palmbus', 'R')},
            stopId: ${key('palmbus', 'B')}, destinationId: 'C', directionId: '0' })`);
        await expect("new URL(document.getElementById('webview-frame').src).searchParams.get('network') === 'palmbus'");
        await evaluate("closeUpdatePopup(); map.setView([43.55, 7.02], 14); document.getElementById('bs-network-settings').click()");
        assert.equal(await evaluate("document.getElementById('bs-network-settings').textContent.trim()"), 'Réseaux');
        await expect("document.querySelector('dialog.network-settings.is-visible')?.open");
        await evaluate(`(() => {
            const search = document.querySelector('.network-settings input[type="search"]');
            search.value = 'Lignes';
            search.dispatchEvent(new Event('input'));
            window.testNetworkToggle = document.querySelector('[data-network=lignesdazur][role=switch]');
        })()`);
        assert(await evaluate("document.querySelectorAll('.network-setting-row:not([hidden])').length === 1"));
        await evaluate("testNetworkToggle.focus(); testNetworkToggle.click()");
        await expect(`!visibleNetworkIds.has('lignesdazur') && !markerPool.has(${key('lignesdazur', 'V0')})`);
        assert(await evaluate('document.activeElement === testNetworkToggle && !testNetworkToggle.checked'));
        failNice = true;
        await evaluate("document.querySelector('[data-network=lignesdazur][role=switch]').click(); closeNetworkSwitcher()");
        await expect(`networkManager.entries.get('lignesdazur').errors.has('positions') &&
            markerPool.has(${key('palmbus', 'V0')})`);
        assert(await evaluate('map === initialMap'));
        await expect("networkManager.entries.get('lignesdazur').core && document.getElementById('map-network-status').hidden");
        await evaluate("document.getElementById('bs-network-lines').click()");
        await expect("document.querySelector('.menu-network-status')?.textContent.includes(networkText('networkUnavailable'))");
        await evaluate('closeMenu()');
        failNice = false;
        await evaluate('networkManager.refresh()');
        await expect(`markerPool.has(${key('lignesdazur', 'V0')})`);
        await evaluate(`(() => {
            let hidden = true;
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
            document.dispatchEvent(new Event('visibilitychange'));
            if (transportClock != null || vehiclePrediction.frame != null) throw new Error('Transport still rendering when hidden');
            hidden = false;
            document.dispatchEvent(new Event('visibilitychange'));
            const resumed = transportClock;
            document.dispatchEvent(new Event('visibilitychange'));
            delete document.hidden;
            if (resumed == null || transportClock !== resumed) throw new Error('Duplicate or missing transport clock');
        })()`);
        await evaluate("map.setView([20, 0], 4); void 0");
        await expect('networkManager.context.wide && markerPool.active.size === 0 && geoJsonLines.length === 0');
        await app.send('HeapProfiler.collectGarbage');
        const unloaded = await metrics(app, offset);
        for (let i = 0; i < 6; i++) {
            await evaluate("map.setView([43.125, 5.93], 13); map.setView([43.55, 7.02], 14); void 0");
            await expect('markerPool.active.size === ' + fleetSize * 2);
            await evaluate("map.setView([20, 0], 4); void 0");
            await expect('networkManager.context.wide && !markerPool.active.size && !vehiclePrediction.engine.get(networkKey("palmbus","V0"))');
        }
        await app.send('HeapProfiler.collectGarbage');
        const cycled = await metrics(app, offset);
        console.log('unloaded JS heap before and after six cycles', unloaded.jsHeapMB, cycled.jsHeapMB, 'MB');
        await evaluate("map.setView([20, 0], 15); void 0");
        await expect("!networkManager.context.wide && !networkManager.context.area.length");
        await evaluate("networkManager.setOfficial([...networkManager.entries.keys()], false)");
        await expect('!networkManager.context.enabled');
        await app.send('Page.reload');
        await expect("networkManager?.context.enabled === 0 && map");
        await evaluate("localStorage.removeItem(MultiNetwork.preferencesKey); networkManager.updatePreferences()");
        assert.equal(app.exceptions.length, 0, JSON.stringify(app.exceptions));
        await app.close();

        const mobile = await tab('', true);
        await mobile.expect('markerPool.active.size === ' + fleetSize * 2);
        // Warm start (official packs from the local copy): the whole start-up must run, bottom sheet included.
        assert(await mobile.evaluate(`!document.querySelector('.fluent-popup-content')?.textContent.includes('INIT_LOGIC_ERROR') &&
            !!document.getElementById('bs-report-section') && !!localStorage.getItem('mbfOfficialPacksV2')`));
        await mobile.evaluate("changeColorBkg('barbie')");
        await mobile.evaluate('openNetworkSwitcher()');
        await mobile.expect("document.querySelector('.network-settings.is-visible')?.getBoundingClientRect().width < 390");
        assert(await mobile.evaluate(`(() => {
            const dialog = document.querySelector('.network-settings');
            return getComputedStyle(dialog).getPropertyValue('--ns-accent').trim() === '#860b4f' &&
                getComputedStyle(dialog).backdropFilter.includes('blur') &&
                getComputedStyle(dialog, '::backdrop').backdropFilter.includes('blur');
        })()`));
        console.log('mobile layout', await mobile.evaluate(`({ width: innerWidth, dialogWidth: Math.round(document.querySelector('.network-settings').getBoundingClientRect().width) })`));
        await mobile.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await mobile.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await mobile.expect("!document.querySelector('.network-settings')");
        await checkBottomSheetScroll(mobile);
        await mobile.evaluate("document.getElementById('bs-service-alerts').click()");
        await mobile.expect("document.getElementById('webview-frame').contentDocument?.querySelector('#alerts-container .alert-card')");
        await mobile.evaluate("closeUpdatePopup(); showUpdatePopup('schedule.html')");
        await mobile.expect("document.getElementById('webview-frame').contentDocument?.querySelector('#lines-view.active #lines-list .bus-item')");
        assert.equal(mobile.exceptions.length, 0, JSON.stringify(mobile.exceptions));
        await mobile.close();

        const account = await tab('', false, '&account-fixture');
        await account.expect("MBF_Auth.isLoggedIn && PluginAccount.state.status === 'ready' && networkManager");
        await account.evaluate("networkManager.setOfficial(['palmbus'], false)");
        await account.expect("accountWrites.some(write => JSON.parse(write.settings.officialNetworkActivation || '{}').palmbus === false)");
        await account.evaluate("applyAccountSettings({officialNetworkActivation: JSON.stringify({ lignesdazur: false })})");
        await account.expect("networkManager.enabled(networkManager.entries.get('palmbus')) && !networkManager.enabled(networkManager.entries.get('lignesdazur'))");
        assert.equal(account.exceptions.length, 0, JSON.stringify(account.exceptions));
        await account.close();

        const slowAccount = await tab('', false, '&account-fixture&slow-settings');
        await slowAccount.expect(`MBF_Auth.initialSettingsPending &&
            markerPool.get(${key('palmbus', 'V0')})?.getElement() &&
            vehiclePrediction.engine.get(${key('palmbus', 'V0')})`);
        assert.equal(slowAccount.exceptions.length, 0, JSON.stringify(slowAccount.exceptions));
        await slowAccount.close();

        const noBasemapTiles = await tab('', false, '&no-basemap-tiles');
        await noBasemapTiles.expect('networkManager && map.getZoom() < map._basemap.options.minZoom');
        await noBasemapTiles.expect("getComputedStyle(document.getElementById('loading-screen')).display === 'none'");
        assert.equal(noBasemapTiles.exceptions.length, 0, JSON.stringify(noBasemapTiles.exceptions));
        await noBasemapTiles.close();

        const startupError = await tab('', false, '&startup-error');
        await startupError.expect(`document.querySelector('.fluent-popup-content')?.textContent.includes('INIT_LOGIC_ERROR') &&
            getComputedStyle(document.getElementById('loading-screen')).display === 'none'`);
        assert.equal(startupError.exceptions.length, 0, JSON.stringify(startupError.exceptions));
        await startupError.close();
        console.log('Browser scenarios passed on desktop, mobile Chromium emulation and a mocked account.');
    } finally {
        clearTimeout(deadline);
        browser.kill();
        await pause(200);
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
