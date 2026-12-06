// Code generé par ia, controlé OK Bechir Abidi


// Validation pipeline: downloads (cached, conditional), static and real-time checks, resumable results.
import path from 'node:path';
import { promises as fs, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { validateGtfs } from './gtfs-validate.mjs';
import { validateRealtime } from './rt-validate.mjs';
import { readJSON, writeJSON, sha1, limiter, log, todayKey } from './util.mjs';

async function fileHash(file) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
}

// Downloads a GTFS archive into the cache, reusing a recent copy or revalidating it with ETag / Last-Modified.
export async function cachedDownload(client, url, cacheDir, { maxAgeHours = 20, maxBytes, force = false } = {}) {
    const base = path.join(cacheDir, 'gtfs', sha1(url));
    const file = base + '.zip';
    const metaFile = base + '.json';
    const meta = await readJSON(metaFile, null);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const exists = await fs.stat(file).then(() => true, () => false);
    if (!force && meta && exists && Date.now() - Date.parse(meta.fetchedAt) < maxAgeHours * 3600000) return { file, meta, cached: true };
    const response = await client.download(url, file, { maxBytes, etag: exists ? meta?.etag : null, lastModified: exists ? meta?.lastModified : null });
    let next;
    if (response.notModified && meta) next = { ...meta, fetchedAt: new Date().toISOString(), notModified: true };
    else next = {
        url, finalUrl: response.url, etag: response.headers.etag || null, lastModified: response.headers['last-modified'] || null,
        size: response.size, sha256: await fileHash(file), fetchedAt: new Date().toISOString(), contentType: response.headers['content-type'] || null
    };
    await writeJSON(metaFile, next);
    return { file, meta: next, cached: false };
}

function resultFile(cacheDir, key) { return path.join(cacheDir, 'results', sha1(key) + '.json'); }
export const readResult = (cacheDir, key) => readJSON(resultFile(cacheDir, key), null);

// A failure is "temporary" until it has lasted for several runs over several days.
function history(previous, failed, now) {
    if (!failed) return { consecutiveFailures: 0, failingSince: null, lastSuccess: now };
    return {
        consecutiveFailures: (previous?.history?.consecutiveFailures || 0) + 1,
        failingSince: previous?.history?.failingSince || now,
        lastSuccess: previous?.history?.lastSuccess || null
    };
}

export async function validateCandidates(candidates, { client, cacheDir, concurrency = 6, maxGtfsMb = 150, resume = true,
    onlyFailed = false, maxAgeHours = 20, now = new Date(), onProgress } = {}) {
    const run = limiter(concurrency);
    const nowIso = now.toISOString();
    // A real-time body is fetched once per run and per URL, then matched against each candidate's own static data.
    const bodies = new Map();
    const rtClient = {
        buffer(url, options) {
            if (!bodies.has(url)) {
                const promise = client.buffer(url, options);
                bodies.set(url, promise);
                setTimeout(() => bodies.delete(url), 120000).unref();
            }
            return bodies.get(url);
        }
    };
    let done = 0;
    const results = await Promise.all(candidates.map(candidate => run(async () => {
        const previous = await readResult(cacheDir, candidate.key);
        const fresh = previous && Date.now() - Date.parse(previous.validatedAt) < maxAgeHours * 3600000;
        const failed = previous && previous.outcome !== 'checked';
        if (previous && ((resume && fresh && !onlyFailed) || (onlyFailed && !failed))) {
            onProgress?.(++done, candidates.length, candidate, previous, true);
            return previous;
        }
        const today = todayKey(now, candidate.timezone || 'Europe/Paris');
        const result = { key: candidate.key, validatedAt: nowIso, today };
        try {
            if (candidate.authRequired) {
                result.outcome = 'auth-required';
            } else if (!candidate.gtfs?.url) {
                result.outcome = 'no-url';
            } else {
                const download = await cachedDownload(client, candidate.gtfs.url, cacheDir, { maxAgeHours, maxBytes: maxGtfsMb * 1048576 });
                result.download = download.meta;
                const check = await validateGtfs(download.file, { today, country: candidate.country });
                result.gtfs = check;
                result.realtime = [];
                for (const feed of candidate.realtime || []) {
                    if (feed.authRequired) { result.realtime.push({ url: feed.url, resourceId: feed.resourceId, status: 'auth', declared: feed.declared }); continue; }
                    if (!feed.url) { result.realtime.push({ resourceId: feed.resourceId, status: 'no-url', declared: feed.declared }); continue; }
                    const rt = await validateRealtime(rtClient, feed.url, { sets: check.sets, now: Date.now() / 1000 });
                    result.realtime.push({ ...rt, resourceId: feed.resourceId, declared: feed.declared, title: feed.title });
                }
                result.outcome = 'checked';
            }
        } catch (error) {
            result.outcome = error.code === 'auth' ? 'auth-required' : error.code === 'too-large' ? 'too-large' : 'download-failed';
            result.error = error.message;
            result.httpStatus = error.status || null;
        }
        // The id sets of a large feed weigh hundreds of MB: release them before the result is kept.
        if (result.gtfs) delete result.gtfs.sets;
        result.history = history(previous, result.outcome !== 'checked', nowIso);
        await writeJSON(resultFile(cacheDir, candidate.key), result);
        onProgress?.(++done, candidates.length, candidate, result, false);
        return result;
    }).catch(error => {
        log('Échec inattendu', candidate.key, error.stack || error.message);
        return { key: candidate.key, outcome: 'crashed', error: error.message, validatedAt: nowIso };
    })));
    return results;
}
