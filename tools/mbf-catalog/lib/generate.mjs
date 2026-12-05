// Code generé par ia, controlé OK Bechir Abidi

// Generation of the catalogue shipped with the application (app/networks/catalog/):
//   networks/{id}.mbf      one MBF 2 network document per network (read by catalog/proxy.php)
//   packs/{pack}.mbf       geographic packs (country, French region), at most 64 networks each
//   index.json             compact list loaded by the application (no feed URL, a few hundred bytes per network)
//   server.php             network → GTFS cache key, for coverage.php
//   sources.json           stable identifiers (source key → network id), so ids never change between runs
// Idempotent: unchanged networks keep their file and version; manual overrides (config/overrides.json and
// `catalog.preserve` paths of an existing document) are always reapplied; a network that fails temporarily keeps
// its previous document.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { readJSON, writeJSON, atomicWrite, slugify, sha1, round, log } from './util.mjs';
import { classify } from './classify.mjs';
import { readResult } from './validate.mjs';
import { frenchRegions, regionsFromAreas } from './geo.mjs';
import { createClient } from './http.mjs';
import { COUNTRY_NAMES } from './countries.mjs';
import { SOURCES } from './sources.mjs';

const MAX_PACK = 64;
const TERRITORY_NAMES = { GP: 'Guadeloupe', MQ: 'Martinique', GF: 'Guyane', RE: 'La Réunion', YT: 'Mayotte', PM: 'Saint-Pierre-et-Miquelon',
    NC: 'Nouvelle-Calédonie', PF: 'Polynésie française', BL: 'Saint-Barthélemy', MF: 'Saint-Martin', WF: 'Wallis-et-Futuna' };
const REFRESH = { vehiclePositions: 8, tripUpdates: 15, serviceAlerts: 60 };

function luminance(hex) {
    const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function zoomFor(box) {
    const span = Math.max(box[2] - box[0], (box[3] - box[1]) * Math.cos((box[0] + box[2]) / 2 * Math.PI / 180), 0.01);
    return Math.max(8, Math.min(14, Math.floor(Math.log2(360 / span)) + 1));
}

const clip = (value, max) => {
    const text = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim();
    return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
};
const httpsUrl = value => {
    try {
        const url = new URL(String(value || '').trim());
        // Same rules as the application's validator (network-plugins.js): public HTTPS host name, no port,
        // credentials or fragment.
        return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.port && url.href.length <= 400 &&
            /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname) && !/[\\\s#]/.test(url.href) ? url.href : null;
    } catch { return null; }
};

function deepMerge(target, source) {
    for (const [key, value] of Object.entries(source || {})) {
        if (value && typeof value === 'object' && !Array.isArray(value) && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) deepMerge(target[key], value);
        else if (value === null) delete target[key];
        else target[key] = value;
    }
    return target;
}
const getPath = (object, dotted) => dotted.split('.').reduce((value, key) => value?.[key], object);
function setPath(object, dotted, value) {
    const keys = dotted.split('.');
    let cursor = object;
    for (const key of keys.slice(0, -1)) cursor = cursor[key] ||= {};
    if (value === undefined) delete cursor[keys.at(-1)]; else cursor[keys.at(-1)] = value;
}

function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
    return value;
}
const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

function bumpPatch(version) {
    const [major, minor, patch] = String(version || '1.0.0').split('.').map(Number);
    return [major, minor, (patch || 0) + 1].join('.');
}

function attribution(candidate, license) {
    const producer = candidate.publisher || candidate.owners?.[0] || null;
    const via = SOURCES[candidate.source]?.name;
    // Wording imposed by the licence (config/licenses.json), e.g. « Powered by MITRAMS ».
    if (license.credit) return clip([license.credit, producer && 'Données : ' + producer, via && 'via ' + via, license.name].filter(Boolean).join(' · '), 300);
    return clip(['Données' + (producer ? ' : ' + producer : ''), via && 'via ' + via, license.name].filter(Boolean).join(' · '), 300);
}

// Credentials found in a producer URL (?apikey=…, ?key=…) never go into a public document: the URL is published
// without them and they are written to catalog/secrets.php (server side, executed by PHP, never served as text), from
// which the proxy appends them like ../mbf-secrets.php does for the base pack.
const SECRET_PARAM = /^(api[_-]?key|apikey|key|token|access[_-]?token|auth[_-]?token|secret|client[_-]?secret|password|subscription[_-]?key)$/i;
// Same encoding as PHP http_build_query (RFC 1738), so that the URL rebuilt by the proxy is known here.
const phpEncode = value => encodeURIComponent(value).replace(/[!'()*~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, '+');
export function splitSecrets(url) {
    let parsed;
    try { parsed = new URL(url); } catch { return { url, secret: null, upstream: url }; }
    const secret = {};
    for (const [name, value] of [...parsed.searchParams]) if (SECRET_PARAM.test(name)) secret[name] = value;
    if (!Object.keys(secret).length) return { url, secret: null, upstream: url };
    for (const name of Object.keys(secret)) parsed.searchParams.delete(name);
    const publicUrl = parsed.toString();
    const query = Object.entries(secret).map(([name, value]) => phpEncode(name) + '=' + phpEncode(value)).join('&');
    return { url: publicUrl, secret, upstream: publicUrl + (publicUrl.includes('?') ? '&' : '?') + query };
}
function extractSecrets(document) {
    const secrets = {};
    const gtfs = splitSecrets(document.feeds.gtfs.url);
    document.feeds.gtfs.url = gtfs.url;
    if (gtfs.secret) secrets.gtfs = gtfs.secret;
    for (const [type, feed] of Object.entries(document.feeds.gtfsRealtime || {})) {
        if (!feed?.url) continue;
        const split = splitSecrets(feed.url);
        feed.url = split.url;
        if (split.secret) secrets[type] = split.secret;
    }
    return { secrets: Object.keys(secrets).length ? secrets : null, gtfsUpstream: gtfs.upstream };
}

// Estimated positions (tools/mbf-realtime) for level C networks, enabled in config/estimated.json once the converter
// runs on the server: { "enabled": true, "networks": "level-c" } or a list of identifiers.
function estimationEnabled(estimated, entry, id) {
    if (!estimated?.enabled || entry.level !== 'C') return false;
    return estimated.networks === 'level-c' || (Array.isArray(estimated.networks) && estimated.networks.includes(id));
}

function networkDocument(entry, id, place, today, estimated = null) {
    const { candidate, result, chosen } = entry;
    const gtfs = result.gtfs;
    const license = candidate.license;
    const box = gtfs.bbox;
    const color = gtfs.dominantColor && luminance(gtfs.dominantColor) < 0.6 && luminance(gtfs.dominantColor) > 0.02 ? '#' + gtfs.dominantColor : '#2563EB';
    const operators = [...new Set(gtfs.agencies.map(agency => clip(agency.name, 100)).filter(Boolean))];
    const modes = Object.entries(gtfs.modes || {}).sort((a, b) => b[1] - a[1]).map(([mode]) => mode).filter(Boolean);
    const website = httpsUrl(gtfs.agencies.find(agency => httpsUrl(agency.url))?.url);
    const document = {
        formatVersion: 2, type: 'network', id, version: '1.0.0',
        metadata: {
            name: clip(candidate.name || candidate.title, 100),
            description: clip(candidate.title && candidate.title !== candidate.name ? candidate.title : '', 600) || undefined,
            author: 'My Bus Finder (catalogue automatique)',
            license: clip(license.id || license.name, 80),
            attribution: attribution(candidate, license),
            website: website || undefined,
            dataLicense: httpsUrl(license.url) || undefined
        },
        network: {
            city: clip(place.city, 100) || undefined,
            area: clip(place.area, 100) || undefined,
            region: clip(place.region, 100) || undefined,
            country: place.country,
            timezone: gtfs.timezone,
            language: /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(gtfs.language || '') ? gtfs.language.toLowerCase() : undefined,
            defaultColor: color,
            map: { latitude: round(gtfs.center[0], 5), longitude: round(gtfs.center[1], 5), zoom: zoomFor(box) },
            coverage: [box]
        },
        feeds: { gtfs: { url: entry.gtfsUrl }, gtfsRealtime: {} },
        options: {},
        catalog: {
            operators: operators.slice(0, 8),
            modes,
            capabilities: { level: entry.level, vehicleLocation: chosen.vehiclePositions ? 'gps' : estimationEnabled(estimated, entry, id) ? 'estimated' : 'none',
                tripUpdates: !!chosen.tripUpdates, serviceAlerts: !!chosen.serviceAlerts },
            source: { name: SOURCES[candidate.source]?.name || candidate.source, url: httpsUrl(candidate.pageUrl) || undefined, id: String(candidate.datasetId) },
            license: { id: license.id, url: httpsUrl(license.url) || undefined, policy: license.policy, obligations: license.obligations || undefined },
            validatedAt: today,
            validation: {
                static: 'functional', staticEnd: gtfs.dateRange?.end || undefined,
                realtime: Object.fromEntries(Object.entries(chosen).map(([type, feed]) => [type, feed.status]))
            }
        }
    };
    // One URL carrying several entity types becomes a combined feed.
    const byUrl = new Map();
    for (const [type, feed] of Object.entries(chosen)) {
        if (!byUrl.has(feed.url)) byUrl.set(feed.url, []);
        byUrl.get(feed.url).push(type);
    }
    for (const [url, types] of byUrl) {
        if (types.length > 1 && !document.feeds.gtfsRealtime.combined) {
            document.feeds.gtfsRealtime.combined = { url, refreshInterval: Math.min(...types.map(type => REFRESH[type])),
                entities: ['vehiclePositions', 'tripUpdates', 'serviceAlerts'].filter(type => types.includes(type)) };
        } else for (const type of types) document.feeds.gtfsRealtime[type] = { url, refreshInterval: REFRESH[type] };
    }
    const prefixes = {};
    for (const feed of Object.values(chosen)) for (const [kind, prefix] of Object.entries(feed.prefixes || {})) prefixes[kind] ||= prefix;
    if (prefixes.trip) document.options.tripIdPrefix = prefixes.trip;
    if (prefixes.route) document.options.routeIdPrefix = prefixes.route;
    if (prefixes.stop) document.options.stopIdPrefix = prefixes.stop;
    if (!gtfs.hasShapes) document.options.routeShapes = false;
    return JSON.parse(JSON.stringify(document));
}

function chooseGtfsUrl(candidate, result) {
    // The URL listed by the catalogue (producer URL when known); a mirror is never preferred to a producer URL.
    return httpsUrl(candidate.gtfs.url) || httpsUrl(result.download?.finalUrl);
}

export async function buildCatalog(config, { write = !config.dryRun } = {}) {
    const discovered = await readJSON(path.join(config.cacheDir, 'candidates.json'), null);
    if (!discovered) throw new Error('Lancez d’abord « discover » puis « validate »');
    const catalogDir = path.join(config.appDir, 'networks', 'catalog');
    const overrides = await readJSON(path.join(config.configDir, 'overrides.json'), {});
    const estimated = await readJSON(path.join(config.configDir, 'estimated.json'), null);
    const results = new Map();
    for (const candidate of [...discovered.existing, ...discovered.candidates]) {
        const result = await readResult(config.cacheDir, candidate.key);
        if (result) results.set(candidate.key, result);
    }
    const entries = classify({ candidates: discovered.candidates, existing: discovered.existing, results });
    const today = new Date().toISOString().slice(0, 10);

    // Region of the French networks (geo.api.gouv.fr), subdivision of the others (catalogue metadata).
    const french = entries.filter(entry => entry.decision === 'integrate' && entry.candidate.country === 'FR');
    const geoClient = createClient({ concurrency: 4 });
    const lookup = await frenchRegions(french.map(entry => entry.result.gtfs.center), { client: geoClient, cacheDir: config.cacheDir });
    // Stops at sea (ferries) or on a border: the region of the covered area declared in the catalogue.
    const areaRegion = await regionsFromAreas(french.filter(entry => !lookup(entry.result.gtfs.center)?.region).map(entry => entry.candidate.areaCodes?.[0]).filter(Boolean),
        { client: geoClient, cacheDir: config.cacheDir });

    const sources = await readJSON(path.join(catalogDir, 'sources.json'), { ids: {} });
    const officialIds = new Set(discovered.existing.map(item => item.id));
    const usedIds = new Set([...officialIds, ...Object.values(sources.ids)]);
    const previousIndex = await readJSON(path.join(catalogDir, 'index.json'), { networks: [] });
    const previousIds = new Set(previousIndex.networks.map(row => row.i));

    const networks = [];
    for (const entry of entries) {
        if (entry.decision !== 'integrate') continue;
        const { candidate, result } = entry;
        const center = result.gtfs.center;
        let place;
        if (candidate.country === 'FR') {
            const geo = lookup(center);
            const territory = result.gtfs.territory || 'FR';
            // Overseas regions (GP, MQ, GF, RE, YT) are part of France; overseas collectivities keep their own ISO
            // code. All of them are listed in the French packs.
            place = { country: ['FR', 'GP', 'MQ', 'GF', 'RE', 'YT'].includes(territory) ? 'FR' : territory,
                region: geo?.region || areaRegion(candidate.areaCodes?.[0]) || TERRITORY_NAMES[territory] || null, subdivision: geo?.department || null,
                city: geo?.commune || null, area: candidate.area || null, french: true };
        } else {
            place = { country: candidate.country, region: candidate.subdivision || null, subdivision: candidate.subdivision || null, city: candidate.area || null, area: null };
        }
        let id = sources.ids[candidate.key];
        if (!id) {
            const base = (place.country.toLowerCase() + '-' + (slugify(candidate.name, 48) || slugify(candidate.publisher, 48) || sha1(candidate.key).slice(0, 8))).replace(/-+$/, '');
            id = base;
            for (let n = 2; usedIds.has(id); n++) id = base.slice(0, 60) + '-' + n;
            sources.ids[candidate.key] = id;
            usedIds.add(id);
        }
        entry.id = id;
        entry.gtfsUrl = chooseGtfsUrl(candidate, result);
        if (!entry.gtfsUrl) { entry.decision = 'unverifiable'; entry.reasons.push('URL GTFS non HTTPS'); continue; }
        networks.push({ entry, place });
    }

    // Previously integrated networks that only fail temporarily keep their last document (prompt §18).
    const kept = [];
    const integratedIds = new Set(networks.map(item => item.entry.id));
    for (const row of previousIndex.networks) {
        if (integratedIds.has(row.i)) continue;
        const entry = entries.find(item => sources.ids[item.key] === row.i);
        const document = await readJSON(path.join(catalogDir, 'networks', row.i + '.mbf'), null);
        if (!document) continue;
        const recent = Date.now() - Date.parse(document.catalog?.validatedAt || 0) < 7 * 86400000;
        const temporary = !entry || ['temporarily-unavailable', 'pending'].includes(entry.decision) || (entry.decision === 'invalid' && recent);
        if (temporary && !['duplicate', 'excluded', 'license', 'aggregate'].includes(entry?.decision)) {
            kept.push({ document, row, reason: entry ? entry.reasons.join(' ; ') : 'source absente de cette découverte' });
            if (entry) entry.decision = 'kept', entry.id = row.i;
        }
    }

    // Packs: French regions, other countries (split by subdivision above 64 networks).
    const packOf = ({ entry, place }) => {
        if (place.french) {
            const region = place.region || 'Autres territoires';
            return { id: 'mybusfinder.fr.' + slugify(region, 24), name: 'France · ' + region, country: 'FR', region };
        }
        return { id: 'mybusfinder.' + place.country.toLowerCase(), name: COUNTRY_NAMES[place.country] || place.country, country: place.country, region: null, entry };
    };
    const packs = new Map();
    const documents = new Map();
    for (const item of networks) {
        const pack = packOf(item);
        if (!packs.has(pack.id)) packs.set(pack.id, { ...pack, members: [] });
        packs.get(pack.id).members.push(item);
    }
    for (const [packId, pack] of [...packs]) {
        if (pack.members.length <= MAX_PACK) continue;
        packs.delete(packId);
        const groups = new Map();
        for (const item of pack.members) {
            const sub = item.place.subdivision || 'Autres';
            if (!groups.has(sub)) groups.set(sub, []);
            groups.get(sub).push(item);
        }
        // Small subdivisions are merged so the selector keeps a manageable number of packs.
        let bucket = null, part = 1;
        for (const [sub, members] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
            if (members.length >= 12 || !bucket || bucket.members.length + members.length > MAX_PACK) {
                bucket = { id: packId + '.' + (members.length >= 12 ? slugify(sub, 24) || 'part-' + part++ : 'part-' + part++),
                    name: pack.name + ' · ' + (members.length >= 12 ? sub : pack.country === 'FR' ? 'autres départements' : 'autres régions'),
                    country: pack.country, region: pack.region || (members.length >= 12 ? sub : null), members: [] };
                while (packs.has(bucket.id)) bucket.id += '-' + part++;
                packs.set(bucket.id, bucket);
            }
            for (const member of members.slice(0, MAX_PACK - bucket.members.length)) bucket.members.push(member);
        }
    }

    const overridesApplied = [];
    const previousSecrets = await readJSON(path.join(config.cacheDir, 'catalog-secrets.json'), {});
    const secrets = {};
    const upstreamGtfs = new Map();
    for (const { entry, place } of networks) {
        let document = networkDocument(entry, entry.id, place, today, estimated);
        const file = path.join(catalogDir, 'networks', entry.id + '.mbf');
        const previous = await readJSON(file, null);
        for (const dotted of previous?.catalog?.preserve || []) {
            if (typeof dotted === 'string' && /^[a-zA-Z.]+$/.test(dotted)) setPath(document, dotted, getPath(previous, dotted));
        }
        if (previous?.catalog?.preserve) document.catalog.preserve = previous.catalog.preserve;
        if (overrides[entry.id]) { deepMerge(document, overrides[entry.id]); overridesApplied.push(entry.id); }
        const { secrets: documentSecrets, gtfsUpstream } = extractSecrets(document);
        if (documentSecrets) secrets[entry.id] = documentSecrets;
        upstreamGtfs.set(entry.id, gtfsUpstream);
        if (previous) {
            const strip = doc => ({ ...doc, version: null, catalog: { ...doc.catalog, validatedAt: null } });
            document.version = same(strip(previous), strip(document)) ? previous.version : bumpPatch(previous.version);
        }
        documents.set(entry.id, { document, entry, place, file });
    }
    for (const { document, row } of kept) {
        documents.set(document.id, { document, kept: true, row });
        if (previousSecrets[document.id]) secrets[document.id] = previousSecrets[document.id];
        upstreamGtfs.set(document.id, previousSecrets[document.id]?.gtfs ? splitSecrets(document.feeds.gtfs.url + (document.feeds.gtfs.url.includes('?') ? '&' : '?') +
            Object.entries(previousSecrets[document.id].gtfs).map(([name, value]) => phpEncode(name) + '=' + phpEncode(value)).join('&')).upstream : document.feeds.gtfs.url);
    }

    // Pack manifests and the compact index (rows sorted by pack then name for stable diffs).
    const packList = [...packs.values()].sort((a, b) => (a.country === 'FR' ? 0 : 1) - (b.country === 'FR' ? 0 : 1) || a.name.localeCompare(b.name, 'fr'));
    const keptByPack = new Map();
    for (const { row } of kept) {
        const pack = previousIndex.packs?.[row.p];
        if (!pack) continue;
        if (!packs.has(pack.id)) { packs.set(pack.id, { ...pack, members: [] }); packList.push(packs.get(pack.id)); }
        if (!keptByPack.has(pack.id)) keptByPack.set(pack.id, []);
        keptByPack.get(pack.id).push(row.i);
    }
    const index = { formatVersion: 1, generated: today, packs: [], networks: [] };
    const manifests = new Map();
    for (const pack of packList) {
        const ids = [...pack.members.map(item => item.entry.id), ...(keptByPack.get(pack.id) || [])].sort();
        if (!ids.length) continue;
        const position = index.packs.length;
        index.packs.push({ id: pack.id, name: pack.name, country: pack.country, region: pack.region || undefined });
        manifests.set(pack.id, {
            formatVersion: 2, type: 'pack', id: pack.id, name: clip(pack.name, 100), version: '1.0.0',
            description: clip('Réseaux ' + (pack.region ? 'de la région ' + pack.region : 'du pays ' + (COUNTRY_NAMES[pack.country] || pack.country)) + ' découverts et validés automatiquement (données ouvertes).', 600),
            author: 'My Bus Finder (catalogue automatique)',
            networks: ids.map(id => 'networks/' + id + '.mbf'),
            compatibility: { minimumPluginFormatVersion: 2, minimumAppVersion: '20261201.1' }
        });
        for (const id of ids) {
            const item = documents.get(id);
            const doc = item.document;
            if (item.kept) { index.networks.push({ ...item.row, p: position }); continue; }
            const rt = doc.feeds.gtfsRealtime;
            const url = type => rt[type]?.url || (rt.combined?.entities?.includes(type) ? rt.combined.url : null);
            // Estimated positions are served by the catalogue proxy from the converter's output (no upstream URL).
            const estimatedPositions = doc.catalog.capabilities.vehicleLocation === 'estimated';
            const flags = (url('vehiclePositions') || estimatedPositions ? 'v' : '') + (url('tripUpdates') ? 't' : '') + (url('serviceAlerts') ? 'a' : '') +
                (url('vehiclePositions') && url('vehiclePositions') === url('tripUpdates') ? 'x' : '');
            // A covered area made of a list of communes is too long for a list row: the main town names the place then.
            const area = doc.network.area && !/,.*,/.test(doc.network.area) ? doc.network.area : null;
            const town = doc.network.city || doc.network.area?.split(',')[0].trim() || undefined;
            index.networks.push({
                i: id, n: doc.metadata.name, p: position, c: area || town,
                ct: area && town && town !== area ? town : undefined, r: doc.network.region || undefined,
                a: doc.metadata.attribution || undefined,
                k: doc.network.country, o: doc.catalog.operators.slice(0, 3).join(', ') || undefined,
                l: [doc.network.map.latitude, doc.network.map.longitude, doc.network.map.zoom], b: doc.network.coverage[0],
                t: doc.network.timezone, m: doc.catalog.modes.slice(0, 4), f: flags || undefined,
                g: doc.catalog.capabilities.vehicleLocation === 'gps' ? 'gps' : doc.catalog.capabilities.vehicleLocation === 'estimated' ? 'est' : undefined,
                lv: doc.catalog.capabilities.level, col: doc.network.defaultColor,
                ri: [rt.vehiclePositions?.refreshInterval || rt.combined?.refreshInterval, rt.tripUpdates?.refreshInterval || rt.combined?.refreshInterval,
                    rt.serviceAlerts?.refreshInterval].some(Boolean) ? [rt.vehiclePositions?.refreshInterval || rt.combined?.refreshInterval || (estimatedPositions ? REFRESH.tripUpdates : 0),
                        rt.tripUpdates?.refreshInterval || rt.combined?.refreshInterval || 0, rt.serviceAlerts?.refreshInterval || 0] : undefined
            });
        }
    }
    const indexText = JSON.stringify(index);
    const server = '<?php\n// Generated by tools/mbf-catalog (do not edit): catalogue network => GTFS cache key (sha1 of the upstream URL).\nreturn [\'gtfs\' => [\n' +
        [...documents.values()].map(({ document }) => `    '${document.id}' => '${sha1(upstreamGtfs.get(document.id) || document.feeds.gtfs.url)}',`).sort().join('\n') + '\n]];\n';
    // JSON in a nowdoc: no PHP interpretation of the values; the file only returns the array when included.
    const secretsPhp = '<?php\n// Generated by tools/mbf-catalog (do not edit, do not commit): credentials found in producer URLs, appended by proxy.php.\n' +
        "if (!defined('MBF_CATALOG_PROXY')) { http_response_code(404); exit; }\nreturn json_decode(<<<'JSON'\n" + JSON.stringify(secrets) + '\nJSON, true);\n';

    const summary = { generated: today, integrated: networks.length, kept: kept.length, packs: index.packs.length, overridesApplied,
        indexBytes: Buffer.byteLength(indexText) };
    if (write) {
        // Remove the documents of networks that left the catalogue (definitive failures, duplicates found later…).
        const keep = new Set(documents.keys());
        await fs.mkdir(path.join(catalogDir, 'networks'), { recursive: true });
        await fs.mkdir(path.join(catalogDir, 'packs'), { recursive: true });
        for (const name of await fs.readdir(path.join(catalogDir, 'networks'))) {
            if (name.endsWith('.mbf') && !keep.has(name.slice(0, -4))) await fs.rm(path.join(catalogDir, 'networks', name));
        }
        for (const name of await fs.readdir(path.join(catalogDir, 'packs'))) {
            if (name.endsWith('.mbf') && !manifests.has(name.slice(0, -4))) await fs.rm(path.join(catalogDir, 'packs', name));
        }
        for (const { document, file, kept: isKept } of documents.values()) {
            if (isKept) continue;
            const text = JSON.stringify(document, null, 2) + '\n';
            const current = await fs.readFile(file, 'utf8').catch(() => null);
            if (current !== text) await atomicWrite(file, text);
        }
        for (const [id, manifest] of manifests) {
            const file = path.join(catalogDir, 'packs', id + '.mbf');
            const previous = await readJSON(file, null);
            if (previous && !same({ ...previous, version: null }, { ...manifest, version: null })) manifest.version = bumpPatch(previous.version);
            else if (previous) manifest.version = previous.version;
            const text = JSON.stringify(manifest, null, 2) + '\n';
            if ((await fs.readFile(file, 'utf8').catch(() => null)) !== text) await atomicWrite(file, text);
        }
        await atomicWrite(path.join(catalogDir, 'index.json'), indexText);
        await atomicWrite(path.join(catalogDir, 'server.php'), server);
        await atomicWrite(path.join(catalogDir, 'secrets.php'), secretsPhp);
        await fs.chmod(path.join(catalogDir, 'secrets.php'), 0o640);
        await writeJSON(path.join(config.cacheDir, 'catalog-secrets.json'), secrets);
        await writeJSON(path.join(catalogDir, 'sources.json'), { note: 'Identifiants stables générés par tools/mbf-catalog : ne pas modifier à la main.', ids: Object.fromEntries(Object.entries(sources.ids).sort()) });
    }
    const added = [...documents.keys()].filter(id => !previousIds.has(id));
    const removed = [...previousIds].filter(id => !documents.has(id));
    return { entries, documents, index, summary: { ...summary, added: added.length, removed: removed.length, removedIds: removed } };
}

export async function generate(config) {
    const { entries, summary } = await buildCatalog(config);
    const decisions = {};
    for (const entry of entries) decisions[entry.decision] = (decisions[entry.decision] || 0) + 1;
    await writeJSON(path.join(config.cacheDir, 'classification.json'), {
        generated: new Date().toISOString(), summary, decisions,
        entries: entries.map(entry => ({
            key: entry.key, id: entry.id || (entry.source === 'existing' ? entry.candidate.id : null), source: entry.source, name: entry.candidate.name,
            country: entry.candidate.country, decision: entry.decision, reasons: entry.reasons, level: entry.level, validation: entry.validation,
            duplicateOf: entry.duplicateOf || null, overlaps: entry.overlaps || null, license: entry.candidate.license,
            gtfs: entry.result?.gtfs ? { status: entry.result.gtfs.status, errors: entry.result.gtfs.errors, warnings: entry.result.gtfs.warnings.slice(0, 5),
                stats: entry.result.gtfs.stats, dateRange: entry.result.gtfs.dateRange, timezone: entry.result.gtfs.timezone, modes: entry.result.gtfs.modes,
                agencies: entry.result.gtfs.agencies.length, spanKm: entry.result.gtfs.spanKm } : null,
            realtime: (entry.result?.realtime || []).map(check => ({ url: check.url, status: check.status, kinds: check.kinds, age: check.age, match: check.match,
                declared: check.declared, error: check.error })),
            chosen: Object.fromEntries(Object.entries(entry.chosen || {}).map(([type, feed]) => [type, feed.status])),
            rtIssues: entry.rtIssues, alternatives: (entry.candidate.alternatives || []).map(item => item.format), outcome: entry.result?.outcome || null,
            authRequired: !!entry.candidate.authRequired || entry.result?.outcome === 'auth-required' || (entry.result?.realtime || []).some(check => check.status === 'auth'),
            validatedAt: entry.result?.validatedAt || null, pageUrl: entry.candidate.pageUrl || null
        })),
        alternatives: (await readJSON(path.join(config.cacheDir, 'candidates.json'))).alternatives
    });
    log(config.dryRun ? '[dry-run]' : '', 'Catalogue :', JSON.stringify(summary), JSON.stringify(decisions));
    return summary;
}
