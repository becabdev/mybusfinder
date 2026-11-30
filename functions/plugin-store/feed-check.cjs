'use strict';

const { Resolver } = require('node:dns/promises');
const { request } = require('node:https');
const { BlockList, isIP } = require('node:net');
const { Worker } = require('node:worker_threads');
const { join } = require('node:path');
const { appPath, reject } = require('./model.cjs');

const { ZIP_LIMIT } = require(join(appPath, 'network-plugin-gtfs.js'));
class UnsafeSource extends Error {}
const v4 = new BlockList();
for (const [address, bits] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
    ['203.0.113.0', 24], ['224.0.0.0', 3]
]) v4.addSubnet(address, bits, 'ipv4');

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const v6 = new BlockList();
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
    v6.addSubnet(address, bits, 'ipv6');
}

function isPublicIP(address) {
    const family = isIP(address);
    if (family === 4) return !v4.check(address, 'ipv4');
    if (family === 6) return globalV6.check(address, 'ipv6') && !v6.check(address, 'ipv6');
    return false;
}

async function resolvePublic(hostname, resolver = new Resolver({ timeout: 2500, tries: 1 })) {
    const answers = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]);
    const addresses = answers.flatMap(result => result.status === 'fulfilled' ? result.value : []);
    if (!addresses.length) throw new UnsafeSource('Domaine public introuvable.');
    if (addresses.some(address => !isPublicIP(address))) throw new UnsafeSource('Adresse réseau interdite.');
    return addresses[0];
}

async function fetchFeed(url, { signal, origin, maxBytes, timeout }) {
    const parsed = new URL(url);
    if (parsed.origin === origin) throw new UnsafeSource('Le flux doit être hébergé par le fournisseur de données.');
    const address = await resolvePublic(parsed.hostname);
    signal.throwIfAborted();
    return new Promise((resolve, rejectRequest) => {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
        const call = request(parsed, {
            method: 'GET', agent: false, signal: deadline, family: isIP(address),
            servername: parsed.hostname, autoSelectFamily: false,
            lookup: (_name, _options, callback) => callback(null, address, isIP(address)),
            headers: { Origin: origin, 'Accept-Encoding': 'identity', 'User-Agent': 'MyBusFinder-Store' }
        }, response => {
            const cors = response.headers['access-control-allow-origin'];
            if (response.statusCode >= 300 && response.statusCode < 400) {
                response.destroy();
                rejectRequest(new UnsafeSource('Les redirections de flux sont interdites.'));
                return;
            }
            if (response.statusCode === 200 && cors !== '*' && cors !== origin) {
                response.destroy();
                rejectRequest(new UnsafeSource('Le fournisseur doit autoriser My Bus Finder avec CORS.'));
                return;
            }
            if (response.statusCode !== 200 || Number(response.headers['content-length']) > maxBytes ||
                ![undefined, 'identity'].includes(response.headers['content-encoding'])) {
                response.destroy();
                rejectRequest(new Error('Source indisponible, redirection, taille ou CORS incompatibles.'));
                return;
            }
            const chunks = [];
            let size = 0;
            response.on('error', rejectRequest);
            response.on('data', chunk => {
                size += chunk.length;
                if (size > maxBytes) {
                    rejectRequest(new Error('Source trop volumineuse.'));
                    response.destroy();
                    return;
                }
                chunks.push(chunk);
            });
            response.on('end', () => resolve(Buffer.concat(chunks, size)));
        });
        call.on('error', rejectRequest);
        call.end();
    });
}

function parse(kind, bytes, plugin, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, rejectParse) => {
        const array = Uint8Array.from(bytes);
        const worker = new Worker(join(__dirname, 'feed-worker.cjs'), {
            workerData: { kind, bytes: array, plugin }, transferList: [array.buffer],
            resourceLimits: { maxOldGenerationSizeMb: 340, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 }
        });
        const timer = setTimeout(() => finish(new Error('Temps de traitement GTFS dépassé.')), 12000);
        const abort = () => finish(new Error('Vérification GTFS interrompue.'));
        function finish(error, result) {
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            void worker.terminate();
            if (error) rejectParse(error);
            else resolve(result);
        }
        signal.addEventListener('abort', abort, { once: true });
        worker.once('error', () => finish(new Error('Le traitement du flux a échoué.')));
        worker.once('exit', code => finish(new Error('Vérification du flux interrompue (' + code + ').')));
        worker.once('message', ({ error, result }) => finish(error ? new Error(error) : null, result));
    });
}

function verifyLogo(bytes) {
    if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
        !bytes.readUInt32BE(16) || bytes.readUInt32BE(16) > 512 ||
        !bytes.readUInt32BE(20) || bytes.readUInt32BE(20) > 512) throw new Error('Logo PNG de 512 × 512 pixels maximum attendu.');
}

async function verifyFeeds(plugin, origin, signal = AbortSignal.timeout(49000)) {
    const download = (url, maxBytes, timeout) => fetchFeed(url, { signal, origin, maxBytes, timeout });
    let zip;
    try {
        zip = await download(plugin.feeds.gtfs.url, ZIP_LIMIT, 12000);
    } catch (error) {
        reject('GTFS statique non vérifié. ' + (error instanceof UnsafeSource ? error.message :
            'Vérifiez le ZIP, son accès public direct et les en-têtes CORS.'), 'source', 422);
    }
    let warnings;
    try { warnings = await parse('gtfs', zip, plugin, signal); }
    catch (error) { reject('GTFS statique non vérifié. ' + error.message, 'source', 422); }
    zip = null;
    const checked = new Map();
    let realtimeVerified = false;
    for (const [kind, feed] of Object.entries(plugin.feeds.gtfsRealtime)) {
        if (!checked.has(feed.url)) {
            const result = await download(feed.url, 2 * 1024 * 1024, 4000)
                .then(bytes => parse('realtime', bytes, null, signal))
                .catch(error => {
                    if (error instanceof UnsafeSource) reject('Flux ' + kind + ' · ' + error.message, 'source', 422);
                    return null;
                });
            checked.set(feed.url, result);
        }
        const types = checked.get(feed.url);
        if (!types) warnings.push(kind + ' · flux indisponible ou GTFS-RT incompatible lors de la publication.');
        else if (types.length && !(feed.entities || [kind]).some(type => types.includes(type))) {
            reject('Flux ' + kind + ' · types d’entité GTFS-RT inattendus.', 'source', 422);
        } else realtimeVerified = true;
    }
    let logo = null;
    if (plugin.network.logo) {
        try {
            logo = await download(plugin.network.logo, 256 * 1024, 5000);
            verifyLogo(logo);
        } catch { reject('Logo inaccessible ou incompatible. Utilisez un PNG public, jusqu’à 256 Kio et 512 × 512 pixels.', 'logo', 422); }
    }
    return { warnings, logo, realtimeVerified };
}

module.exports = { verifyFeeds, verifyLogo, isPublicIP, resolvePublic };
