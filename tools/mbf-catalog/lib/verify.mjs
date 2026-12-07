// Checks the generated networks as they are published (app/networks/{id}/), the way the server uses them:
// - the document passes the application's own validator and every published feed has its proxy stub;
// - the GTFS URL (the keyless public URL, redirects followed) answers with a ZIP archive (first bytes only);
// - each real-time feed answers with a decodable GTFS-RT message carrying data of the declared type.
// The full GTFS analysis is the `validate` step; this check is cheap and can run often. Polite to producers:
// few requests at once, a delay per host, a single retry.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { createClient } from './http.mjs';
import { validateRealtime, USABLE } from './rt-validate.mjs';
import { writeJSON, atomicWrite, limiter, log } from './util.mjs';
import { readBasePack } from './base-pack.mjs';

const require = createRequire(import.meta.url);
export const STATUSES = {
    ok: 'Fonctionnel',
    static: 'Fonctionnel avec horaires théoriques uniquement',
    partial: 'Partiellement fonctionnel',
    unavailable: 'Temporairement indisponible',
    invalid: 'Flux invalide',
    config: 'Configuration incomplète',
    auth: 'Authentification nécessaire',
    untested: 'Non testé'
};
const STUBS = { gtfs: 'proxy_gtfs.php', vehiclePositions: 'proxy_vehpos.php', tripUpdates: 'proxy_tripupdate.php', serviceAlerts: 'proxy_servicealerts.php' };

// Hosts whose source is converted to GTFS-RT by the server (gtfs-realtime-proxy.php, $adapters): their URL does not
// serve GTFS-RT itself, so it is not decoded here. Read from the proxy so the list stays in one place.
async function convertedHosts(appDir) {
    const text = await fs.readFile(path.join(appDir, 'networks', 'gtfs-realtime-proxy.php'), 'utf8').catch(() => '');
    const list = /\$adapters = \[([^\]]*)\]/.exec(text)?.[1] || '';
    return new Set([...list.matchAll(/'([a-z0-9.-]+)'\s*=>/g)].map(match => match[1]));
}
const KIND = { vehiclePositions: 'vehicles', tripUpdates: 'tripUpdates', serviceAlerts: 'alerts' };

async function checkGtfs(client, url) {
    try {
        const response = await client.buffer(url, { headers: { Range: 'bytes=0-3' }, maxBytes: 4 * 1048576, timeout: 20000, totalTimeout: 60000 });
        const zip = response.body.length >= 2 && response.body[0] === 0x50 && response.body[1] === 0x4b;
        return zip ? { state: 'ok', http: response.status, host: new URL(response.url).host } : { state: 'invalid', http: response.status, reason: 'pas une archive ZIP' };
    } catch (error) {
        // A server that ignores Range sends the whole archive: it answered, the archive exists.
        if (error.code === 'too-large') return { state: 'ok', reason: 'Range ignoré' };
        const status = error.status || null;
        if (error.code === 'auth' || status === 401 || status === 403) return { state: 'auth', http: status, reason: error.message };
        if (status === 404 || status === 410) return { state: 'invalid', http: status, reason: 'ressource introuvable' };
        return { state: 'unavailable', http: status, reason: error.message };
    }
}

export async function verify(config, { only = null } = {}) {
    const P = require(path.join(config.appDir, 'network-plugins.js'));
    let ids = (await readBasePack(config.appDir)).generated;
    if (only) ids = ids.filter(id => only.includes(id));
    const client = createClient({ concurrency: 6, perHost: 2, hostDelay: 500, retries: 1, timeout: 20000 });
    const converted = await convertedHosts(config.appDir);
    const run = limiter(6);
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    let done = 0;
    const results = await Promise.all(ids.map(id => run(async () => {
        const dir = path.join(config.appDir, 'networks', id);
        const result = { id, checkedAt: new Date().toISOString(), feeds: {} };
        let document;
        try {
            document = P.validateDocument(JSON.parse(await fs.readFile(path.join(dir, 'network.mbf'), 'utf8')), { trusted: true }, 'network');
        } catch (error) {
            return { ...result, status: 'config', reason: 'document : ' + error.message };
        }
        result.name = document.metadata.name;
        result.level = document.catalog?.capabilities?.level || null;
        const stubs = new Set(await fs.readdir(path.join(dir, 'proxy-cors')).catch(() => []));
        const realtime = ['vehiclePositions', 'tripUpdates', 'serviceAlerts'].filter(type => P.feedFor(document, { vehiclePositions: 'vehpos', tripUpdates: 'tripupdate', serviceAlerts: 'servicealerts' }[type]));
        const missing = ['gtfs', ...realtime].filter(type => !stubs.has(STUBS[type]));
        if (missing.length) return { ...result, status: 'config', reason: 'proxy manquant : ' + missing.join(', ') };
        const end = document.catalog?.validation?.staticEnd?.replace(/-/g, '');
        result.gtfs = await checkGtfs(client, document.feeds.gtfs.url);
        if (result.gtfs.state === 'ok' && end && end < today) result.gtfs = { state: 'invalid', reason: 'horaires expirés le ' + end };
        // Real-time feeds sharing one URL are fetched once.
        const byUrl = new Map();
        for (const type of realtime) {
            const url = document.feeds.gtfsRealtime[type]?.url || document.feeds.gtfsRealtime.combined.url;
            if (converted.has(new URL(url).hostname)) {
                result.feeds[type] = { status: 'converted', usable: true, data: null, entities: null, age: null, http: null };
                continue;
            }
            if (!byUrl.has(url)) byUrl.set(url, validateRealtime(client, url));
            const check = await byUrl.get(url);
            // A feed that answers correctly is usable even without data of this type right now (no vehicle at
            // night in a combined feed); `data` tells whether this type was present during the check.
            const usable = USABLE.has(check.status);
            result.feeds[type] = { status: check.status, usable, data: (check.kinds?.[KIND[type]] || 0) > 0, entities: check.entities ?? null,
                age: check.age ?? null, http: check.httpStatus ?? null };
        }
        const failing = realtime.filter(type => !result.feeds[type].usable);
        if (result.gtfs.state !== 'ok') result.status = result.gtfs.state;
        else if (!realtime.length) result.status = 'static';
        else result.status = failing.length ? 'partial' : 'ok';
        if (failing.length) result.reason = failing.map(type => type + ' : ' + result.feeds[type].status).join(' ; ');
        if (++done % 50 === 0) log('Vérification', done + '/' + ids.length);
        return result;
    })));
    const counts = {};
    for (const item of results) counts[item.status] = (counts[item.status] || 0) + 1;
    const summary = Object.fromEntries(Object.keys(STATUSES).map(key => [STATUSES[key], counts[key] || 0]));
    const realtimeOk = results.filter(item => Object.values(item.feeds).some(feed => feed.usable && feed.data)).length;
    await fs.mkdir(config.reportDir, { recursive: true });
    await writeJSON(path.join(config.reportDir, 'status.json'), { checkedAt: new Date().toISOString(), summary, realtimeWithData: realtimeOk, networks: results });
    const lines = ['# État des réseaux générés', '', 'Vérifié le ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC (`node tools/mbf-catalog/cli.mjs verify`).', '',
        '| État | Réseaux |', '|---|---:|', ...Object.entries(summary).map(([label, count]) => `| ${label} | ${count} |`), '',
        `Réseaux dont au moins un flux temps réel a répondu avec des données lors du passage : ${realtimeOk}.`, '',
        '## Réseaux non pleinement fonctionnels', '', '| Réseau | État | Motif |', '|---|---|---|',
        ...results.filter(item => !['ok', 'static'].includes(item.status)).sort((a, b) => a.status.localeCompare(b.status) || a.id.localeCompare(b.id))
            .map(item => `| ${item.name || item.id} (${item.id}) | ${STATUSES[item.status]} | ${String(item.reason || item.gtfs?.reason || '').replace(/\|/g, '/').slice(0, 160)} |`)];
    await atomicWrite(path.join(config.reportDir, 'status.md'), lines.join('\n') + '\n');
    log('Vérification terminée :', JSON.stringify(summary), 'requêtes', JSON.stringify(client.stats));
    return { summary, results };
}
