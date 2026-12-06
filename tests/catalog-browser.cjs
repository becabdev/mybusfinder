// Run with MBF_BROWSER=/path/to/chromium node tests/catalog-browser.cjs.
// Serves the working tree (PHP endpoints answer 404: no data is needed; the packs are then read document by
// document) and checks, in a real browser, that the generated networks of the official pack join the map without
// loading any network data, that a generated network can be the start network, and that the network settings stay
// small with many networks.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const buildVersion = /'([^']+)'/.exec(fs.readFileSync(path.join(root, 'build.js'), 'utf8'))[1];
const basePack = JSON.parse(fs.readFileSync(path.join(root, 'app/networks/pack.mbf'), 'utf8'));
const document = id => JSON.parse(fs.readFileSync(path.join(root, 'app/networks', id, 'network.mbf'), 'utf8'));
const generated = basePack.networks.map(file => file.split('/')[0]).map(id => [id, document(id)]).filter(([, doc]) => doc.catalog).map(([id, doc]) =>
    ({ i: id, n: doc.metadata.name, k: doc.network.country, ct: doc.network.city, o: (doc.catalog.operators || []).join(', '),
        lv: doc.catalog.capabilities.level, g: doc.catalog.capabilities.vehicleLocation }));
const index = { networks: generated };
const media = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json',
    '.mbf': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wav': 'audio/wav' };
const requests = [];

const server = createServer((req, res) => {
    req.resume();
    const url = new URL(req.url, 'http://127.0.0.1');
    const file = url.pathname === '/app/' ? '/app/index.html' : url.pathname;
    requests.push(url.pathname + url.search);
    const reply = (status, data, type) => {
        res.writeHead(status, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-store' });
        res.end(data);
    };
    if (file.endsWith('.php')) return reply(404, Buffer.from('{}'), 'application/json');
    const target = path.join(root, path.normalize(file));
    if (!target.startsWith(root)) return reply(403, Buffer.alloc(0), 'text/plain');
    fs.readFile(target, (error, data) => error ? reply(404, Buffer.from('{}'), 'application/json')
        : reply(200, data, media[path.extname(file)] || 'application/octet-stream'));
});

async function run() {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mbf-catalog-'));
    const browser = spawn(process.env.MBF_BROWSER || 'chromium', [
        '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
        '--disable-background-networking', '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const pending = new Map();
    const exceptions = [];
    let seq = 0, incoming = '';
    browser.stdio[4].on('data', chunk => {
        incoming += chunk;
        let delimiter;
        while ((delimiter = incoming.indexOf('\0')) >= 0) {
            const message = JSON.parse(incoming.slice(0, delimiter));
            incoming = incoming.slice(delimiter + 1);
            const operation = pending.get(message.id);
            if (operation) {
                pending.delete(message.id);
                if (message.error) operation.reject(new Error(message.error.message)); else operation.resolve(message.result);
            }
            if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails);
        }
    });
    const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
        if (browser.exitCode !== null) return reject(new Error('Chromium exited'));
        pending.set(++seq, { resolve, reject });
        browser.stdio[3].write(JSON.stringify({ id: seq, method, params, sessionId }) + '\0');
    });
    try {
        const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
        const send = (method, params) => call(method, params, sessionId);
        await send('Page.enable');
        await send('Runtime.enable');
        await send('Network.setBlockedURLs', { urls: ['https://*'] });
        await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await send('Page.addScriptToEvaluateOnNewDocument', { source: `
            localStorage.setItem('termsconds' + ${JSON.stringify(buildVersion)}, 'true');
            localStorage.setItem('premiereUtilisation', 'true');
            localStorage.setItem('isStandardView', 'true');
            localStorage.setItem('preferredLanguage', 'fr');
        ` });
        const evaluate = async expression => {
            const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
            return result.value;
        };
        const expect = async condition => {
            for (let i = 0; i < 200; i++) {
                if (await evaluate('Boolean(' + condition + ')').catch(() => false)) return;
                await pause(75);
            }
            throw new Error('Timeout: ' + condition + '\n' + JSON.stringify(exceptions, null, 1));
        };

        // A catalogue network named in the address is kept as the start network.
        const start = index.networks.find(row => row.k === 'FR' && row.lv === 'D');
        const other = index.networks.find(row => row.k !== 'FR');
        await send('Page.navigate', { url: origin + '/app/?network=' + start.i });
        await expect(`networkManager?.entries?.get(${JSON.stringify(start.i)})`);
        assert.equal(await evaluate('window.ACTIVE_NETWORK'), start.i, 'catalogue start network kept');
        const registered = await evaluate('[...networkManager.entries.values()].filter(entry => entry.catalog).length');
        assert.ok(registered >= index.networks.length - 20, 'catalogue registered: ' + registered);
        // Only the networks on screen (at most the live budget, 12) and the nearest preload candidates (8) ask for data.
        await pause(1500);
        const ids = new Set(index.networks.map(row => row.i));
        const proxied = new Set(requests.map(item => /^\/app\/networks\/([a-z0-9-]+)\/proxy-cors\//.exec(item)?.[1]).filter(id => ids.has(id)));
        assert.ok(proxied.size <= 12 + 8, 'catalogue networks requested: ' + [...proxied].join(', '));

        // Network settings: the official pack (with the generated networks) is folded and creates no row; the search is capped.
        await evaluate('openNetworkSwitcher()');
        await expect(`document.querySelector('#network-switcher-overlay .network-pack[data-pack]')`);
        const folded = await evaluate(`({
            titles: [...document.querySelectorAll('#network-switcher-overlay h3')].map(node => node.textContent),
            rows: document.querySelectorAll('#network-switcher-overlay .network-setting-row').length
        })`);
        assert.ok(folded.titles.includes('Packs officiels') && !folded.titles.some(title => title.startsWith('Catalogue')), JSON.stringify(folded.titles));
        assert.ok(folded.rows < 60, 'rows before any search: ' + folded.rows);

        const search = async value => evaluate(`(() => {
            const input = document.querySelector('#network-switcher-overlay input[type=search]');
            input.value = ${JSON.stringify(value)};
            input.dispatchEvent(new Event('input'));
            const visible = [...document.querySelectorAll('#network-switcher-overlay .network-setting-row')].filter(row => row.offsetParent);
            return { visible: visible.length, names: visible.slice(0, 5).map(row => row.querySelector('strong').textContent),
                badges: visible.flatMap(row => [...row.querySelectorAll('[data-capability]')].map(badge => badge.dataset.capability)),
                more: !document.querySelectorAll('#network-switcher-overlay .network-settings-empty')[1].hidden };
        })()`);
        const broad = await search('a');
        assert.ok(broad.visible <= 60 + 40 && broad.more, 'broad search capped: ' + JSON.stringify(broad));
        const byTown = await search(start.ct || start.n);
        assert.ok(byTown.names.includes(start.n), 'search by town: ' + JSON.stringify(byTown));
        assert.ok(byTown.badges.includes('static'), 'timetable-only badge');
        if (start.o) assert.ok((await search(start.o.split(',')[0])).visible > 0, 'search by operator');
        const realtime = index.networks.find(row => row.g === 'gps');
        assert.ok((await search(realtime.n)).badges.includes('gps'), 'GPS badge');
        if (process.env.MBF_SCREENSHOT) {
            // Optional visual check: MBF_SCREENSHOT=/path/prefix writes the folded catalogue and a search.
            for (const [suffix, value] of [['-search.png', 'nan'], ['-folded.png', '']]) {
                await search(value);
                await pause(400);
                const { data } = await send('Page.captureScreenshot', { format: 'png' });
                fs.writeFileSync(process.env.MBF_SCREENSHOT + suffix, Buffer.from(data, 'base64'));
            }
        }

        // Choosing a network records it among the recent ones.
        await evaluate(`selectNetwork(${JSON.stringify(other.i)})`);
        await expect(`!document.getElementById('network-switcher-overlay')?.open`);
        await expect(`new URL(location.href).searchParams.get('network') === ${JSON.stringify(other.i)}`);
        await pause(400);
        await evaluate('openNetworkSwitcher()');
        await expect(`document.querySelector('#network-switcher-overlay h3')`);
        const recent = await evaluate(`(() => {
            const title = [...document.querySelectorAll('#network-switcher-overlay h3')].find(node => node.textContent === 'Récents');
            return title ? [...title.parentElement.querySelectorAll('strong')].map(node => node.textContent) : null;
        })()`);
        assert.ok(recent?.includes(other.n), 'recent networks: ' + JSON.stringify(recent));
        assert.deepEqual(exceptions.map(item => item.exception?.description || item.text), [], 'no uncaught exception');
        console.log('catalog-browser: ok', { registered, proxied: proxied.size, folded: folded.rows, broad: broad.visible });
    } finally {
        browser.kill();
        server.close();
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
