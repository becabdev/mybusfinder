'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { createServer } = require('node:http');
const { createServer: createTLS } = require('node:https');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve, join, extname } = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { db, http, person, fixture, store, projectId, authOrigin, firestoreOrigin, installed } = require('./plugin-store-emulator.cjs');

const sdk = process.env.MBF_FIREBASE_SDK;
if (!sdk) throw new Error('MBF_FIREBASE_SDK doit pointer vers les trois scripts SDK Firebase compat.');
const root = resolve(__dirname, '..', 'app');
const MIME = { '.js': 'application/javascript', '.css': 'text/css', '.proto': 'text/plain' };
const HOST = 'feeds.mbf-fixtures.net';

function html() {
    return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="/app/style.css">
    <script src="/sdk/firebase-app-compat.js"></script><script src="/sdk/firebase-auth-compat.js"></script>
    <script src="/sdk/firebase-firestore-compat.js"></script>
    <script src="/app/network-plugins.js"></script><script src="/app/network-plugin-source.js"></script>
    <script src="/app/network-plugin-account.js"></script><script src="/app/network-studio.js" defer></script>
    <script>
      window.colorbkg = '#246a83';
      window._applyAccentToModal = () => {};
      window._hexToRgb = () => null;
      window.firebaseReady = Promise.resolve(true);
      firebase.initializeApp({ projectId: ${JSON.stringify(projectId)}, apiKey: 'demo-api-key' });
      firebase.auth().useEmulator(${JSON.stringify(authOrigin)}, { disableWarnings: true });
      firebase.firestore().useEmulator('127.0.0.1', 19015);
      window.PluginAccount = PluginAccounts.create((state, previous) => dispatchEvent(new CustomEvent('mbf-plugins-changed', {
         detail: { state, previous }
      })));
      firebase.auth().onAuthStateChanged(user => {
        PluginAccount.connect(user?.uid, user ? firebase.firestore() : null, () => firebase.firestore.FieldValue.serverTimestamp(),
          () => firebase.firestore.FieldPath.documentId());
        dispatchEvent(new CustomEvent('mbf-auth-state-changed', { detail: { user, uid: user?.uid } }));
      });
    </script></head><body><button id="manager" onclick="NetworkStudio.open()">Réseaux personnalisés</button></body></html>`;
}

function makeFeed(directory) {
    const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const files = {
        agency: 'agency_name,agency_url,agency_timezone\nÉtangs,https://example.net,UTC\n',
        routes: 'route_id,route_short_name,route_long_name,route_type\nr,10,Étangs,3\n',
        stops: 'stop_id,stop_name,stop_lat,stop_lon\nA,Alpha,43.4,3.8\nB,Bêta,43.4,3.9\n',
        trips: 'route_id,service_id,trip_id\nr,s,t\n',
        stop_times: 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt,08:00:00,08:00:00,A,1\nt,08:05:00,08:05:00,B,2\n',
        calendar_dates: 'service_id,date,exception_type\ns,' + day + ',1\n'
    };
    for (const [file, value] of Object.entries(files)) fs.writeFileSync(join(directory, file + '.txt'), value);
    return execFileSync('zip', ['-q', '-', ...Object.keys(files).map(name => name + '.txt')], { cwd: directory });
}

function listen(server) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
}

async function run() {
    const directory = fs.mkdtempSync(join(tmpdir(), 'mbf-store-browser-'));
    const bytes = makeFeed(directory);
    const [author, installer, moderator] = await Promise.all([person('b-auteur'), person('b-install'), person('b-admin', { admin: true })]);
    const input = fixture('Navigateur Étangs');
    let fixtureRequests = 0;
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', join(directory, 'key'),
        '-out', join(directory, 'cert'), '-days', '1', '-nodes', '-subj', '/CN=' + HOST], { stdio: 'ignore' });
    const tls = createTLS({ key: fs.readFileSync(join(directory, 'key')), cert: fs.readFileSync(join(directory, 'cert')) }, (req, res) => {
        const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true',
            'Content-Type': 'application/zip', 'Cache-Control': 'no-store' };
        if (req.method === 'OPTIONS') return res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET, OPTIONS' }).end();
        fixtureRequests++;
        res.writeHead(200, { ...headers, 'Content-Length': bytes.length }).end(bytes);
    });

    const publicFiles = ['style.css', 'network-plugins.js', 'network-studio.js', 'network-plugin-account.js',
        'network-plugin-source.js', 'plugin-store.js', 'plugin-store-creator.js', 'plugin-store.css',
        'network-plugin-worker.js', 'network-plugin-gtfs.js', 'transit.js'];
    const web = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        const match = /^\/(app|sdk)\/([^/]+)$/.exec(url.pathname);
        if (url.pathname === '/app/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html());
        if (!match) return res.writeHead(404).end();
        const [, folder, file] = match;
        const path = folder === 'app' && publicFiles.includes(file) ? join(root, file) :
            folder === 'sdk' && /^firebase-(app|auth|firestore)-compat\.js$/.test(file) ? join(sdk, file) : null;
        if (!path) return res.writeHead(404).end();
        res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
        fs.createReadStream(path).pipe(res);
    });

    const [port, tlsPort] = await Promise.all([listen(web), listen(tls)]);
    const origin = 'http://127.0.0.1:' + port;
    const browser = spawn(process.env.MBF_BROWSER || 'chromium', [
        '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
        '--remote-debugging-pipe', '--disable-background-networking', '--no-proxy-server', '--ignore-certificate-errors',
        '--host-resolver-rules=MAP ' + HOST + ' 127.0.0.1:' + tlsPort,
        '--disable-features=BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,LocalNetworkAccessChecks',
        '--user-data-dir=' + join(directory, 'profile'), 'about:blank'
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const pending = new Map(), exceptions = [], calls = [];
    let incoming = '', sequence = 0;
    browser.on('error', error => pending.forEach(op => op.reject(error)));
    browser.stdio[4].on('data', chunk => {
        incoming += chunk;
        let end;
        while ((end = incoming.indexOf('\0')) >= 0) {
            const message = JSON.parse(incoming.slice(0, end));
            incoming = incoming.slice(end + 1);
            const op = pending.get(message.id);
            if (op) {
                pending.delete(message.id);
                if (message.error) op.reject(new Error(message.error.message));
                else op.resolve(message.result);
            }
            if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails);
            if (message.method === 'Network.requestWillBeSent') calls.push(message.params.request.url);
        }
    });
    function send(method, params = {}, sessionId) {
        return new Promise((resolve, reject) => {
            if (browser.exitCode !== null) return reject(new Error('Le navigateur est fermé.'));
            pending.set(++sequence, { resolve, reject });
            browser.stdio[3].write(JSON.stringify({ id: sequence, method, params, sessionId }) + '\0');
        });
    }
    async function tab({ mobile = false, dark = false, link } = {}) {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const call = (method, params) => send(method, params, sessionId);
        await call('Page.enable');
        await call('Runtime.enable');
        await call('Network.enable');
        await call('Network.setBlockedURLs', { urls: ['https://*'], urlPatterns: [
            { urlPattern: 'https://' + HOST + '/*', block: false }, { urlPattern: 'https://*', block: true }
        ] });
        if (mobile) await call('Emulation.setDeviceMetricsOverride', {
            width: 390, height: 844, mobile: true, deviceScaleFactor: 2
        });
        if (dark) await call('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('theme', 'dark')" });
        await call('Page.navigate', { url: origin + '/app/' + (link ? '?store=' + link : '') });
        const evaluate = async expression => {
            const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
            return result.value;
        };
        async function expect(condition) {
            for (let i = 0; i < 180; i++) {
                if (await evaluate('Boolean(' + condition + ')').catch(() => false)) return;
                await pause(70);
            }
            const message = await evaluate("document.querySelector('dialog')?.innerText").catch(() => '');
            throw new Error(condition + '\n' + message + '\n' + JSON.stringify(exceptions));
        }
        const text = value => expect('document.querySelector("dialog")?.innerText.includes(' + JSON.stringify(value) + ')');
        const click = async label => {
            const selection = '[...document.querySelectorAll("dialog button")].find(el => !el.disabled && el.textContent === ' + JSON.stringify(label) + ')';
            await expect(selection);
            await evaluate(selection + '.click()');
        };
        async function login(person) {
            await evaluate('firebase.auth().setPersistence(firebase.auth.Auth.Persistence.NONE).then(() => firebase.auth().signInWithEmailAndPassword(' +
                JSON.stringify(person.email) + ',' + JSON.stringify(person.password) + ')).then(() => true)');
            await expect("PluginAccount.state.status === 'synced'");
        }
        await expect('window.NetworkStudio && window.PluginAccount');
        return { evaluate, expect, text, click, login, call };
    }

    try {
        const published = await store.publish({ ...input, confirm: true }, author);
        const desktop = await tab();
        await desktop.evaluate("document.getElementById('manager').click()");
        await desktop.text('Ouvrir le Store');
        assert.equal(calls.some(url => url.includes('/plugin-store.') || url.includes('mbfPluginStore')), false);
        await desktop.click('Ouvrir le Store');
        await desktop.text(input.fields.name);
        await desktop.click('Rechercher');
        await desktop.evaluate(`(() => { const search = document.querySelector('input[type=search]'); search.value = ${JSON.stringify(input.suffix)};
            search.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await desktop.text(input.fields.name);
        await desktop.click(input.fields.name);
        await desktop.text(input.fields.description);
        assert.equal(await desktop.evaluate("document.querySelector('.mbf-store-details img') === null"), true);
        assert.equal(fixtureRequests, 0);
        await desktop.login(installer);
        await desktop.click('Installer');
        await desktop.text('Plugin installé.');
        assert.equal(fixtureRequests, 1);
        const slot = await installed(installer.uid, published.id);
        assert.equal(slot.get('enabled'), false);
        await desktop.expect("PluginAccount.state.entries.some(e => e.storeStatus === 'available')");
        await desktop.click('Activer sur la carte');
        await desktop.expect("PluginAccounts.usable(PluginAccount.state.entries[0])");

        const mobile = await tab({ mobile: true, dark: true, link: published.id });
        await mobile.login(installer);
        await mobile.text('Installé');
        assert.ok(await mobile.evaluate("document.querySelector('dialog').getBoundingClientRect().width <= innerWidth"));
        assert.equal(await mobile.evaluate("document.querySelector('dialog').dataset.theme"), 'dark');
        await http('moderate', { id: published.id, action: 'suspend', note: 'Test navigateur' }, moderator.token);
        await desktop.expect("PluginAccount.state.entries[0]?.storeStatus === 'blocked'");
        await mobile.expect("PluginAccount.state.entries[0]?.storeStatus === 'blocked'");
        assert.equal(await desktop.evaluate('PluginAccounts.usable(PluginAccount.state.entries[0])'), false);
        await mobile.click('Mes plugins');
        await mobile.text('Suspendu pour des raisons de sécurité');
        await mobile.call('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
        await mobile.click('Rechercher');
        await mobile.text('Vous êtes hors ligne.');
        await mobile.click('Fermer');
        await mobile.expect("!document.querySelector('dialog')");

        const editor = await tab();
        await editor.login(author);
        await editor.evaluate("document.getElementById('manager').click()");
        const imported = fixture('Brouillon navigateur').manifest;
        await editor.evaluate(`(() => {
            const input = document.querySelector('input[type=file]');
            const transfer = new DataTransfer();
            transfer.items.add(new File([JSON.stringify(${JSON.stringify(imported)})], 'fixture.mbf', { type: 'application/json' }));
            input.files = transfer.files;
            input.dispatchEvent(new Event('change'));
        })()`);
        await editor.text('Fichier importé.');
        await editor.click('Publier sur le Store');
        await editor.text('Pseudonyme public');
        await editor.click('Enregistrer un brouillon');
        await editor.text('Brouillon synchronisé avec BecabConnect.');
        await editor.click('Retour à mes publications');
        await editor.text('Réseau privé');
        const admin = await tab();
        await admin.login(moderator);
        await admin.evaluate("document.getElementById('manager').click()");
        await admin.click('Ouvrir le Store');
        await admin.click('Modération');
        await admin.text('À traiter');

        await desktop.call('Page.bringToFront');
        await desktop.click('Fermer');
        await desktop.expect("!document.querySelector('dialog')");
        await desktop.call('HeapProfiler.collectGarbage');
        const before = (await desktop.call('Runtime.getHeapUsage')).usedSize;
        for (let cycle = 0; cycle < 5; cycle++) {
            await desktop.evaluate("document.getElementById('manager').click()");
            await desktop.click('Ouvrir le Store');
            await desktop.click('Rechercher');
            await desktop.click('Fermer');
            await desktop.expect("!document.querySelector('dialog')");
        }
        await desktop.call('HeapProfiler.collectGarbage');
        const after = (await desktop.call('Runtime.getHeapUsage')).usedSize;
        assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
        console.log('Store vérifié sur Brave en bureau et en fenêtre mobile sombre, avec deux sessions BecabConnect et un GTFS local.');
        console.log('Aucun script ou appel Store avant ouverture. Aucun GTFS avant installation. Suspension et hors ligne vérifiés.');
        console.log('Tas JavaScript après GC, avant et après cinq cycles : ' + [before, after]
            .map(bytes => (bytes / (1024 * 1024)).toFixed(2)).join(' → ') + ' Mio.');
    } finally {
        browser.kill('SIGTERM');
        web.close();
        tls.close();
        await db.terminate();
        await pause(300);
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
