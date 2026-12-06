// Code generé par ia, controlé OK Bechir Abidi


// Outgoing HTTP of the catalogue tool.
//
// - Only public HTTPS (HTTP only when explicitly allowed), no credentials in URLs, no unusual ports.
// - DNS answers are checked and the connection is pinned to the checked address (the `lookup` hook runs for the
//   socket actually opened), so DNS rebinding cannot reach a private or local address.
// - Redirects are followed manually (at most 5) and every hop is validated again.
// - Bounded response size, connect/idle/total timeouts, retries with exponential backoff and jitter (429, 5xx,
//   network errors), Retry-After honoured within limits.
// - Global and per-host concurrency limits plus a minimum delay between requests to the same host.
// - Conditional requests (ETag / Last-Modified) for cached downloads.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
import { createWriteStream, promises as fs } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { sleep, limiter } from './util.mjs';

export class HttpError extends Error {
    constructor(message, { status = 0, code = 'http', url = '', retryable = false } = {}) {
        super(message);
        Object.assign(this, { status, code, url, retryable });
    }
}

const USER_AGENT = 'MyBusFinder-catalog/1.0 (+https://mybusfinder.fr; open data validation)';

// IPv4/IPv6 ranges that must never be reached from a URL found in a catalogue.
export function isPublicAddress(address) {
    const family = net.isIP(address);
    if (family === 4) {
        const [a, b, c] = address.split('.').map(Number);
        if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
        if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
        if (a === 169 && b === 254) return false;
        if (a === 172 && b >= 16 && b <= 31) return false;
        if (a === 192 && b === 168) return false;
        if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
        if (a === 198 && (b === 18 || b === 19)) return false;
        if (a === 198 && b === 51 && c === 100) return false;
        if (a === 203 && b === 0 && c === 113) return false;
        return true;
    }
    if (family === 6) {
        const value = address.toLowerCase();
        if (value === '::' || value === '::1') return false;
        const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
        if (mapped) return isPublicAddress(mapped[1]);
        if (/^(fc|fd)/.test(value) || /^fe[89ab]/.test(value) || /^ff/.test(value) || value.startsWith('2001:db8') ||
            value.startsWith('64:ff9b') || value.startsWith('100::')) return false;
        return true;
    }
    return false;
}

export function checkUrl(value, { allowHttp = false } = {}) {
    let url;
    try { url = new URL(value); } catch { throw new HttpError('URL invalide', { code: 'url', url: value }); }
    if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
        throw new HttpError('Protocole refusé (' + url.protocol + ')', { code: 'url', url: value });
    }
    if (url.username || url.password) throw new HttpError('Identifiants dans l’URL refusés', { code: 'url', url: value });
    if (url.port && !['443', '80', '8443', '8080'].includes(url.port)) throw new HttpError('Port inhabituel refusé', { code: 'url', url: value });
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) ? !isPublicAddress(host) : !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host) ||
        /\.(?:localhost|local|localdomain|internal|lan|home|corp|arpa|test|invalid|onion)$/i.test(host)) {
        throw new HttpError('Hôte non public refusé', { code: 'ssrf', url: value });
    }
    return url;
}

function safeLookup(hostname, options, callback) {
    dns.lookup(hostname, { ...options, all: true, verbatim: true }, (error, addresses) => {
        if (error) return callback(error);
        const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options.family || 4 }];
        const allowed = list.filter(item => isPublicAddress(item.address));
        if (!allowed.length || allowed.length !== list.length) {
            return callback(Object.assign(new Error('Adresse privée ou réservée refusée pour ' + hostname), { code: 'ESSRF' }));
        }
        if (options.all) return callback(null, allowed);
        callback(null, allowed[0].address, allowed[0].family);
    });
}

const agents = {
    https: new https.Agent({ keepAlive: true, maxSockets: 32, lookup: safeLookup }),
    http: new http.Agent({ keepAlive: true, maxSockets: 32, lookup: safeLookup })
};

class Limit extends Transform {
    constructor(max) { super(); this.max = max; this.size = 0; }
    _transform(chunk, encoding, callback) {
        this.size += chunk.length;
        if (this.size > this.max) return callback(new HttpError('Réponse trop volumineuse (> ' + Math.round(this.max / 1048576) + ' Mio)', { code: 'too-large' }));
        callback(null, chunk);
    }
}

function once(url, { method = 'GET', headers = {}, timeout, totalTimeout }) {
    return new Promise((resolve, reject) => {
        const module = url.protocol === 'https:' ? https : http;
        const request = module.request(url, {
            method, agent: url.protocol === 'https:' ? agents.https : agents.http,
            headers: { 'User-Agent': USER_AGENT, 'Accept-Encoding': 'gzip, deflate, br', ...headers },
            timeout
        }, response => resolve({ response, request }));
        const timer = setTimeout(() => request.destroy(new HttpError('Délai total dépassé', { code: 'timeout', retryable: true })), totalTimeout);
        request.on('close', () => clearTimeout(timer));
        request.on('timeout', () => request.destroy(new HttpError('Délai de réponse dépassé', { code: 'timeout', retryable: true })));
        request.on('error', error => {
            clearTimeout(timer);
            if (error instanceof HttpError) return reject(error);
            const code = error.code === 'ESSRF' ? 'ssrf' : error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN' ? 'dns' : 'network';
            reject(new HttpError(error.message, { code, retryable: code !== 'ssrf' && error.code !== 'ENOTFOUND' }));
        });
        request.end();
    });
}

function decoder(response) {
    switch ((response.headers['content-encoding'] || '').toLowerCase()) {
        case 'gzip': case 'x-gzip': return zlib.createGunzip();
        case 'deflate': return zlib.createInflate();
        case 'br': return zlib.createBrotliDecompress();
        default: return null;
    }
}

export function createClient({ concurrency = 8, perHost = 2, hostDelay = 250, timeout = 20000, totalTimeout = 180000,
    retries = 3, allowHttp = false } = {}) {
    const global = limiter(concurrency);
    const hosts = new Map();
    const stats = { requests: 0, retries: 0, failures: 0, bytes: 0, notModified: 0 };

    function hostSlot(host) {
        if (!hosts.has(host)) hosts.set(host, { run: limiter(perHost), last: 0 });
        return hosts.get(host);
    }

    // One attempt chain (redirects included) to the final response.
    async function open(input, options) {
        let url = checkUrl(input, { allowHttp });
        for (let hop = 0; hop <= 5; hop++) {
            const slot = hostSlot(url.hostname);
            const wait = slot.last + hostDelay - Date.now();
            if (wait > 0) await sleep(wait);
            slot.last = Date.now();
            stats.requests++;
            const { response } = await once(url, { ...options, timeout: options.timeout ?? timeout, totalTimeout: options.totalTimeout ?? totalTimeout });
            if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
                response.resume();
                let next;
                try { next = new URL(response.headers.location, url); } catch { throw new HttpError('Redirection invalide', { code: 'redirect', url: url.href }); }
                url = checkUrl(next.href, { allowHttp });
                continue;
            }
            return { response, url };
        }
        throw new HttpError('Trop de redirections', { code: 'redirect', url: input });
    }

    async function attempt(input, options, consume) {
        let lastError;
        for (let attemptNo = 0; attemptNo <= retries; attemptNo++) {
            if (attemptNo) {
                stats.retries++;
                const base = Math.min(30000, 1000 * 2 ** (attemptNo - 1));
                await sleep(lastError?.retryAfter ?? base + Math.random() * base * 0.3);
            }
            try {
                const host = new URL(input).hostname;
                // The host slot is taken first: requests queued for one busy host never hold global slots.
                return await hostSlot(host).run(() => global(async () => {
                    const { response, url } = await open(input, options);
                    const status = response.statusCode;
                    if (status === 304) {
                        response.resume();
                        stats.notModified++;
                        return { status, url: url.href, headers: response.headers, notModified: true };
                    }
                    if (status < 200 || status >= 300) {
                        response.resume();
                        const retryable = status === 429 || status >= 500;
                        const error = new HttpError('HTTP ' + status, { status, code: status === 401 || status === 403 ? 'auth' : 'http', url: url.href, retryable });
                        const after = Number(response.headers['retry-after']);
                        if (Number.isFinite(after) && after > 0) error.retryAfter = Math.min(60, after) * 1000;
                        throw error;
                    }
                    return { status, url: url.href, headers: response.headers, ...(await consume(response)) };
                }));
            } catch (error) {
                lastError = error instanceof HttpError ? error : new HttpError(error.message, { code: 'network', retryable: true });
                if (!lastError.url) lastError.url = input;
                if (!lastError.retryable) break;
            }
        }
        stats.failures++;
        throw lastError;
    }

    // Small bodies (GTFS-RT, JSON): buffered in memory, bounded.
    function buffer(url, { maxBytes = 16 * 1048576, headers = {}, ...options } = {}) {
        return attempt(url, { headers, ...options }, async response => {
            const chunks = [];
            const limit = new Limit(maxBytes);
            const decode = decoder(response);
            const sink = new Transform({ transform(chunk, encoding, callback) { chunks.push(chunk); callback(); } });
            await pipeline(...[response, decode, limit, sink].filter(Boolean));
            const body = Buffer.concat(chunks);
            stats.bytes += body.length;
            return { body };
        });
    }

    // Large bodies (GTFS archives): streamed to a file, bounded, with conditional request support.
    function download(url, file, { maxBytes = 200 * 1048576, etag, lastModified, headers = {}, ...options } = {}) {
        const conditional = { ...headers };
        if (etag) conditional['If-None-Match'] = etag;
        if (lastModified) conditional['If-Modified-Since'] = lastModified;
        return attempt(url, { headers: conditional, ...options }, async response => {
            const declared = Number(response.headers['content-length']);
            if (!decoder(response) && Number.isFinite(declared) && declared > maxBytes) {
                response.resume();
                throw new HttpError('Archive trop volumineuse (' + Math.round(declared / 1048576) + ' Mio)', { code: 'too-large' });
            }
            const temporary = file + '.part';
            const limit = new Limit(maxBytes);
            try {
                await pipeline(...[response, decoder(response), limit, createWriteStream(temporary)].filter(Boolean));
                await fs.rename(temporary, file);
            } catch (error) {
                await fs.rm(temporary, { force: true });
                throw error;
            }
            stats.bytes += limit.size;
            return { size: limit.size };
        });
    }

    return { buffer, download, stats, json: async (url, options) => JSON.parse((await buffer(url, options)).body.toString('utf8')) };
}
