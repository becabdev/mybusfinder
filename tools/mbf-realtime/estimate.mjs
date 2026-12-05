#!/usr/bin/env node
// Centralised converter of estimated positions for catalogue networks that publish TripUpdates but no
// VehiclePositions. One process for the whole catalogue: a pool of worker threads, each owning a share of the
// networks and scheduling each network at its own interval. Output: app/networks/catalog/estimated/{id}.pb, served by
// networks/catalog/proxy.php with the header X-MBF-Position-Source: estimated.
//
// Usage: node tools/mbf-realtime/estimate.mjs [--workers 2] [--networks id1,id2] [--level-c] [--once] [--interval 15]
//   Networks: those whose catalogue document declares capabilities.vehicleLocation = "estimated"; --level-c adds every
//   level C network (for a trial run; their documents still say "none" until the generator enables estimation).
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { readJSON, log, sleep } from '../mbf-catalog/lib/util.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');

function parseArgs(argv) {
    const options = {};
    for (let i = 0; i < argv.length; i++) {
        const [name, inline] = argv[i].replace(/^--/, '').split('=', 2);
        options[name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = inline ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
    }
    return options;
}

// Credentials kept out of the public documents by the generator (tools/mbf-catalog/.cache/catalog-secrets.json).
function withSecret(url, secret) {
    if (!secret) return url;
    const parsed = new URL(url);
    for (const [name, value] of Object.entries(secret)) parsed.searchParams.set(name, value);
    return parsed.toString();
}

export async function selectNetworks({ appDir, ids = null, levelC = false, interval = 15, secretsFile = null }) {
    const dir = path.join(appDir, 'networks', 'catalog', 'networks');
    const secrets = secretsFile ? await readJSON(secretsFile, {}) : {};
    const out = [];
    for (const name of (await fs.readdir(dir).catch(() => [])).filter(file => file.endsWith('.mbf')).sort()) {
        const document = await readJSON(path.join(dir, name), null);
        const capabilities = document?.catalog?.capabilities;
        if (!document || !capabilities) continue;
        const wanted = ids ? ids.includes(document.id)
            : capabilities.vehicleLocation === 'estimated' || (levelC && capabilities.level === 'C');
        if (!wanted) continue;
        const realtime = document.feeds?.gtfsRealtime || {};
        const tripUpdatesType = realtime.tripUpdates?.url ? 'tripUpdates' : realtime.combined?.entities?.includes('tripUpdates') ? 'combined' : null;
        const tripUpdatesUrl = tripUpdatesType && withSecret(realtime[tripUpdatesType].url, secrets[document.id]?.[tripUpdatesType]);
        if (!tripUpdatesUrl || !document.feeds?.gtfs?.url || !document.network?.timezone) continue;
        out.push({ id: document.id, gtfsUrl: withSecret(document.feeds.gtfs.url, secrets[document.id]?.gtfs), tripUpdatesUrl, timezone: document.network.timezone,
            tripIdPrefix: document.options?.tripIdPrefix || '', interval: Math.max(10, Number(realtime.tripUpdates?.refreshInterval || interval)) });
    }
    return out;
}

// Stable assignment: a network stays on the same worker (its model stays in memory) while the list changes.
export function partition(networks, workers) {
    const shares = Array.from({ length: workers }, () => []);
    for (const network of networks) {
        let hash = 0;
        for (const char of network.id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
        shares[hash % workers].push(network);
    }
    return shares;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const appDir = path.resolve(options.app || path.join(ROOT, 'app'));
    const outDir = path.resolve(options.out || path.join(appDir, 'networks', 'catalog', 'estimated'));
    const cacheDir = path.resolve(options.cache || path.join(here, '.cache'));
    const workers = Math.max(1, Number(options.workers || Math.min(4, Math.max(1, os.availableParallelism() - 1))));
    const select = () => selectNetworks({ appDir, ids: typeof options.networks === 'string' ? options.networks.split(',') : null,
        levelC: !!options.levelC, interval: Number(options.interval || 15),
        secretsFile: path.resolve(options.secrets || path.join(ROOT, 'tools', 'mbf-catalog', '.cache', 'catalog-secrets.json')) });
    await fs.mkdir(outDir, { recursive: true });
    await fs.mkdir(path.join(cacheDir, 'gtfs'), { recursive: true });

    let networks = await select();
    log('Positions estimées :', networks.length, 'réseau(x),', workers, 'worker(s)');
    if (!networks.length && !options.once) log('Aucun réseau à estimer pour le moment ; la liste est relue toutes les 10 minutes.');
    const status = new Map();
    const pool = [];
    let stopping = false;

    const start = index => {
        const worker = new Worker(new URL('./lib/worker.mjs', import.meta.url), {
            workerData: { outDir, cacheDir, gtfsMaxAgeHours: Number(options.gtfsMaxAge || 12), maxGtfsMb: Number(options.maxGtfsMb || 150),
                maxStopTimes: Number(options.maxStopTimes || 6_000_000) },
            resourceLimits: { maxOldGenerationSizeMb: Number(options.workerMemory || 1536) }
        });
        worker.on('message', message => {
            if (message.type !== 'status') return;
            status.set(message.id, { ...message, at: Date.now() });
            if (!message.ok) log('[' + message.id + ']', 'échec', message.failures + 'x :', message.error);
            else if (options.verbose) log('[' + message.id + ']', message.vehicles, 'véhicule(s)', JSON.stringify(message.stats), message.ms + ' ms');
        });
        worker.on('error', error => log('Worker', index, 'erreur :', error.message));
        worker.on('exit', async code => {
            if (stopping) return;
            log('Worker', index, 'arrêté (code ' + code + '), redémarrage dans 5 s');
            await sleep(5000);
            if (stopping) return;
            pool[index] = start(index);
            pool[index].postMessage({ type: 'assign', networks: partition(networks, workers)[index] });
        });
        return worker;
    };
    for (let i = 0; i < workers; i++) pool.push(start(i));
    const assign = () => partition(networks, workers).forEach((share, i) => pool[i].postMessage({ type: 'assign', networks: share }));
    assign();

    const stop = async () => {
        stopping = true;
        for (const worker of pool) worker.postMessage({ type: 'stop' });
        await Promise.race([Promise.all(pool.map(worker => new Promise(resolve => worker.once('exit', resolve)))), sleep(20000)]);
        await Promise.all(pool.map(worker => worker.terminate()));
    };
    process.once('SIGTERM', () => void stop().then(() => process.exit(0)));
    process.once('SIGINT', () => void stop().then(() => process.exit(0)));

    if (options.once) {
        // One pass over every network (trial run, tests): wait until each has reported once.
        const deadline = Date.now() + Number(options.timeout || 600) * 1000;
        while (Date.now() < deadline && networks.some(network => !status.has(network.id))) await sleep(500);
        const results = networks.map(network => ({ id: network.id, ...status.get(network.id) }));
        for (const item of results) log(item.id, item.ok ? item.vehicles + ' véhicule(s) ' + JSON.stringify(item.stats) : 'échec : ' + (item.error || 'pas de réponse'));
        await stop();
        process.exit(results.every(item => item.ok) ? 0 : 2);
    }
    // The catalogue is regenerated by the daily check: re-read the list every 10 minutes.
    setInterval(async () => {
        const fresh = await select().catch(() => networks);
        if (JSON.stringify(fresh) !== JSON.stringify(networks)) {
            networks = fresh;
            log('Liste mise à jour :', networks.length, 'réseau(x)');
            assign();
        }
        const failing = [...status.values()].filter(item => !item.ok).length;
        log('État :', networks.length, 'réseau(x),', failing, 'en échec,', [...status.values()].reduce((sum, item) => sum + (item.vehicles || 0), 0), 'véhicule(s) estimés');
    }, 600000).unref?.();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => { console.error(error); process.exit(1); });
}
