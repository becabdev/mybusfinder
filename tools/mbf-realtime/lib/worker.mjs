// Worker thread: owns a subset of the networks; for each one, keeps the GTFS model in memory and, at the network's
// own refresh interval, reads the TripUpdates feed, estimates the positions and writes {outDir}/{id}.pb atomically.
// A network whose trip updates cannot be read writes nothing: its file ages and the proxy stops serving it after
// 120 s (no stale position is presented as current).
import { parentPort, workerData } from 'node:worker_threads';
import path from 'node:path';
import { createClient } from '../../mbf-catalog/lib/http.mjs';
import { cachedDownload } from '../../mbf-catalog/lib/validate.mjs';
import { decodeFeed, encodeVehiclePositions } from '../../mbf-catalog/lib/gtfsrt.mjs';
import { atomicWrite, sleep } from '../../mbf-catalog/lib/util.mjs';
import { buildModel } from './model.mjs';
import { estimateVehicles, localDate, shiftDate } from './estimator.mjs';

const { outDir, cacheDir, gtfsMaxAgeHours = 12, maxGtfsMb = 150, maxStopTimes } = workerData;
const client = createClient({ concurrency: 4, perHost: 2, hostDelay: 200, timeout: 15000, totalTimeout: 60000, retries: 1 });
const networks = new Map();
let stopping = false;

function report(id, values) { parentPort.postMessage({ type: 'status', id, ...values }); }

async function ensureModel(state) {
    const fresh = state.model && Date.now() - state.modelAt < gtfsMaxAgeHours * 3600000;
    if (fresh) return state.model;
    const download = await cachedDownload(client, state.network.gtfsUrl, cacheDir, { maxAgeHours: gtfsMaxAgeHours, maxBytes: maxGtfsMb * 1048576 });
    // Rebuilt at each refresh, even for an unchanged archive: the model only holds the service dates around today.
    const today = localDate(Date.now(), state.network.timezone);
    state.model = null; // Released before the new one is built: one model per network in memory.
    state.model = await buildModel(download.file, { maxStopTimes, dates: [-1, 0, 1, 2].map(days => shiftDate(today, days)) });
    state.sha256 = download.meta.sha256;
    state.modelAt = Date.now();
    return state.model;
}

async function runOnce(state) {
    const { network } = state;
    const started = Date.now();
    try {
        const model = await ensureModel(state);
        const response = await client.buffer(network.tripUpdatesUrl, { maxBytes: 16 * 1048576, timeout: 12000, totalTimeout: 20000,
            headers: { Accept: 'application/x-protobuf, application/octet-stream;q=0.9, */*;q=0.1' } });
        const feed = decodeFeed(response.body);
        const now = Date.now();
        const { vehicles, stats } = estimateVehicles(model, feed, { now, timeZone: network.timezone, prefix: network.tripIdPrefix || '' });
        await atomicWrite(path.join(outDir, network.id + '.pb'), encodeVehiclePositions({ timestamp: Math.floor(now / 1000), vehicles }));
        state.failures = 0;
        report(network.id, { ok: true, vehicles: vehicles.length, stats, ms: Date.now() - started });
    } catch (error) {
        state.failures = (state.failures || 0) + 1;
        report(network.id, { ok: false, error: error.message, failures: state.failures });
    }
}

async function loop() {
    while (!stopping) {
        const now = Date.now();
        let next = null;
        for (const state of networks.values()) {
            if (state.due <= now) { next = state; break; }
        }
        if (!next) { await sleep(Math.max(100, Math.min(1000, Math.min(...[...networks.values()].map(state => state.due), now + 1000) - now))); continue; }
        await runOnce(next);
        // Failing networks back off (up to 5 minutes) so a broken producer is not hammered.
        const backoff = next.failures ? Math.min(300, next.network.interval * 2 ** Math.min(next.failures, 5)) : next.network.interval;
        next.due = Date.now() + backoff * 1000;
    }
    parentPort.postMessage({ type: 'stopped' });
}

parentPort.on('message', message => {
    if (message.type === 'assign') {
        const wanted = new Map(message.networks.map(network => [network.id, network]));
        for (const id of networks.keys()) if (!wanted.has(id)) networks.delete(id);
        for (const [id, network] of wanted) {
            const state = networks.get(id);
            if (!state) networks.set(id, { network, due: Date.now() + Math.random() * network.interval * 1000, model: null, failures: 0 });
            else {
                if (state.network.gtfsUrl !== network.gtfsUrl) { state.model = null; state.sha256 = null; }
                state.network = network;
            }
        }
    } else if (message.type === 'stop') stopping = true;
});

void loop();
