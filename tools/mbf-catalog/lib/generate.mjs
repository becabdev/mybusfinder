// Code generé par ia, controlé OK Bechir Abidi

// Generation of the networks discovered in the open data catalogues, as plugins of the same kind as the base pack
// (app/networks/), so the application and the server handle them exactly like the historical networks:
//   {id}/network.mbf            MBF 2 network document (feed URLs without credentials)
//   {id}/proxy-cors/proxy_*.php the base pack's feed stubs (upstream URL read from ../network.mbf by mbf-feed.php)
//   packs/{pack}.mbf            geographic pack manifests (country, French region), at most 64 networks each
//   packs/index.json            list of these packs (name, country, extent, networks), read by the application
//   tools/mbf-catalog/config/ids.json  stable identifiers (source key → network id)
// Idempotent: unchanged networks keep their file and version; manual overrides (config/overrides.json and
// `catalog.preserve` paths of an existing document) are always reapplied; a network that fails temporarily keeps
// its previous document.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { readJSON, writeJSON, atomicWrite, slugify, sha1, round, log, nameKey } from './util.mjs';
import { classify, level } from './classify.mjs';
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

// ------------------------------------------------------------------ Public feed URLs
// A network document is public: a URL carrying credentials (?apikey=…, ?key=…) is never written into it, and the
// tool does not keep any credential aside either (nothing to deploy separately). transport.data.gouv.fr publishes
// a stable URL for every resource (www.data.gouv.fr/…/datasets/r/{id}, proxy.transport.data.gouv.fr/…) that
// redirects to the producer, credentials included: that keyless URL is published instead. Without one, the feed
// is not integrated (« authentification nécessaire »).
const SECRET_PARAM = /^(api[_-]?key|apikey|key|token|access[_-]?token|auth[_-]?token|secret|client[_-]?secret|password|subscription[_-]?key)$/i;
export function hasCredentials(url) {
    try { return [...new URL(url).searchParams.keys()].some(name => SECRET_PARAM.test(name)); } catch { return true; }
}
export function publicFeedUrl(url, stableUrl) {
    if (url && !hasCredentials(url)) return httpsUrl(url);
    const fallback = httpsUrl(stableUrl);
    return fallback && !hasCredentials(fallback) ? fallback : null;
}

// ------------------------------------------------------------------ Names
// Catalogue names are often an operator (« Keolis », « TRANSDEV VAR », « keolis_littoral ») or a generic regional
// brand shared by one dataset per department. The commercial name is taken from the dataset title then
// (« Réseau urbain Ametis » → « Ametis »), and names shared by several networks get a qualifier.
const OPERATOR_NAME = /^(?:keolis|transdev|ratp ?dev|car ?postal|transports? urbains?)\b|_|^belgian mobility company$/i;
function titleName(title) {
    const text = clip(title, 100);
    const match = /^r[ée]seau (?:urbain|interurbain|de transport)(?: et scolaire)?\s*[-–:]?\s+(.+)$/i.exec(text);
    return match ? match[1] : text || null;
}
export function displayName(candidate) {
    let name = clip(candidate.name || candidate.title, 100);
    if (candidate.source === 'mdb') {
        // Mobility Database titles read « Operator (ACRONYM) – Provider »: the operator is the network.
        const [operator, provider] = String(candidate.title || '').split(/\s+[–-]\s+/);
        if (provider && nameKey(provider) === nameKey(name) && operator) {
            const acronym = /\(([^()]{2,20})\)\s*$/.exec(operator)?.[1];
            name = clip(acronym || operator, 100);
        }
        return name;
    }
    const fromTitle = candidate.title ? titleName(candidate.title) : null;
    // « GTFS modifié », « GTFS CAPSO »: the name of a file, not of a network.
    if (fromTitle && (OPERATOR_NAME.test(name) || /^gtfs\b/i.test(name))) return fromTitle;
    // « MOUVENBUS 2 »: a numbered variant of the commercial name given by the title.
    if (fromTitle && /^(.+?)\s+\d$/.test(name) && compact(name.replace(/\s+\d$/, '')) === compact(fromTitle)) return fromTitle;
    return name;
}
const KINDS = [[/scolaire/i, 'scolaire'], [/\bTAD\b|à la demande/i, 'à la demande'], [/interurbain/i, 'interurbain'], [/urbain/i, 'urbain']];
const kindOf = candidate => KINDS.find(([pattern]) => pattern.test(candidate.title || '') || pattern.test(candidate.gtfs?.title || ''))?.[1] || null;
const compact = value => nameKey(value).replace(/ /g, '');
// Gives every network of a country a distinct name, in this order: kind of service (urbain, scolaire, à la
// demande), commercial name from the dataset title, area or department, first operator. Returns Map(item → name).
// `reserved`: names of the base pack ({ name, country }), kept as they are; a generated namesake is qualified.
export function distinctNames(items, fixed = {}, reserved = []) {
    const names = new Map(items.map(item => [item, fixed[item.entry.key] || displayName(item.entry.candidate)]));
    const groups = new Map();
    const taken = new Set(reserved.map(item => item.country + ':' + compact(item.name)));
    for (const item of items) {
        const key = item.place.country + ':' + compact(names.get(item));
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }
    const distinct = values => values.every(Boolean) && new Set(values.map(compact)).size === values.length;
    for (const [key, group] of groups) {
        if (group.length < 2 && !taken.has(key)) continue;
        const kinds = group.map(item => kindOf(item.entry.candidate));
        if (group.length > 1 && distinct(kinds)) {
            group.forEach((item, i) => { if (kinds[i] !== 'urbain') names.set(item, names.get(item) + ' (' + kinds[i] + ')'); });
            continue;
        }
        const titles = group.map(item => item.entry.candidate.title ? titleName(item.entry.candidate.title) : null);
        // Titles that only name a department (« Gironde (33) ») are not network names.
        if (group.length > 1 && distinct(titles) && !titles.some(title => /\(\d{2}[AB]?\)$/.test(title))) { group.forEach((item, i) => names.set(item, titles[i])); continue; }
        // A local network is told apart by its area (« CC Terres Touloises »), a regional brand by department.
        const areas = group.map(item => item.place.area && !item.place.area.includes(',') && item.place.area.length <= 60 ? item.place.area : null);
        const departments = group.map(item => item.place.subdivision);
        const towns = group.map(item => item.place.city);
        const places = [group.length <= 3 ? areas : departments, group.length <= 3 ? towns : departments, departments, towns, areas].find(distinct);
        if (places) { group.forEach((item, i) => names.set(item, names.get(item) + ' · ' + places[i])); continue; }
        const operators = group.map(item => item.entry.result.gtfs.agencies?.[0]?.name);
        if (distinct(operators)) group.forEach((item, i) => names.set(item, names.get(item) + ' · ' + clip(operators[i], 40)));
    }
    return names;
}

// A dataset that publishes its regular GTFS and a GTFS-Flex description of its on-demand zones (« TAD zonal »)
// is one network: the Flex resource is not integrated on its own.
export function isFlexResource(candidate) {
    return /gtfs[-_ ]?flex|[-_.]flex(?:[-_.]|$)|tad zonal/i.test([candidate.gtfs?.title, candidate.gtfs?.url].join(' '));
}

// ------------------------------------------------------------------ Plugin files
// The generated networks are plugins of the base pack's kind: app/networks/{id}/network.mbf and the same feed
// stubs (proxy-cors/proxy_*.php), which read the upstream URL from ../network.mbf through mbf-feed.php.
const STUBS = {
    gtfs: ['proxy_gtfs.php', "$url = (require dirname(__DIR__, 2) . '/mbf-feed.php')(dirname(__DIR__), 'gtfs');\n$networkProxyDir = __DIR__;\nrequire dirname(__DIR__, 2) . '/gtfs-proxy.php';\n"],
    vehiclePositions: ['proxy_vehpos.php', "$url = (require dirname(__DIR__, 2) . '/mbf-feed.php')(dirname(__DIR__), 'vehiclePositions');\nrequire dirname(__DIR__, 2) . '/gtfs-realtime-proxy.php';\n"],
    tripUpdates: ['proxy_tripupdate.php', "$url = (require dirname(__DIR__, 2) . '/mbf-feed.php')(dirname(__DIR__), 'tripUpdates');\nrequire dirname(__DIR__, 2) . '/gtfs-realtime-proxy.php';\n"],
    serviceAlerts: ['proxy_servicealerts.php', "$url = (require dirname(__DIR__, 2) . '/mbf-feed.php')(dirname(__DIR__), 'serviceAlerts');\nrequire dirname(__DIR__, 2) . '/gtfs-realtime-proxy.php';\n"],
    geojson: ['proxy_geojson.php', "$url = (require dirname(__DIR__, 2) . '/mbf-feed.php')(dirname(__DIR__), 'geojson');\nrequire dirname(__DIR__, 2) . '/geojson-proxy.php';\n"]
};
const STUB_FILES = new Set(Object.values(STUBS).map(([name]) => name));
const stubText = body => "<?php\n// Generated by tools/mbf-catalog. Upstream URL read from ../network.mbf; see ../../mbf-feed.php.\n" + body;
export function pluginFiles(document) {
    const realtime = document.feeds.gtfsRealtime || {};
    const types = new Set(['gtfs']);
    if (document.feeds.geojson?.url) types.add('geojson');
    for (const type of ['vehiclePositions', 'tripUpdates', 'serviceAlerts']) {
        if (realtime[type]?.url || realtime.combined?.entities?.includes(type)) types.add(type);
    }
    const files = new Map([['network.mbf', JSON.stringify(document, null, 2) + '\n']]);
    for (const type of types) files.set('proxy-cors/' + STUBS[type][0], stubText(STUBS[type][1]));
    return files;
}
const GENERATED_BY = 'My Bus Finder (catalogue automatique)';

function networkDocument(entry, id, name, place, today) {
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
            name: clip(name, 100),
            description: clip(candidate.title && nameKey(candidate.title) !== nameKey(name) ? candidate.title : '', 600) || undefined,
            author: GENERATED_BY,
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
            capabilities: { level: entry.level, vehicleLocation: chosen.vehiclePositions ? 'gps' : 'none',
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
        if (!byUrl.has(feed.publicUrl)) byUrl.set(feed.publicUrl, []);
        byUrl.get(feed.publicUrl).push(type);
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

// Resolves the published URLs of an integrated entry; false when its GTFS has no URL without credentials.
function resolveUrls(entry) {
    const { candidate, result } = entry;
    entry.gtfsUrl = publicFeedUrl(candidate.gtfs.url || result.download?.finalUrl, candidate.gtfs.stableUrl);
    if (!entry.gtfsUrl) return false;
    for (const [type, feed] of Object.entries(entry.chosen || {})) {
        const listed = (candidate.realtime || []).find(item => item.url === feed.url);
        feed.publicUrl = publicFeedUrl(feed.url, listed?.stableUrl);
        if (!feed.publicUrl) {
            entry.rtIssues = [...(entry.rtIssues || []), type + ' : authentification nécessaire (aucune URL publique sans clé)'];
            delete entry.chosen[type];
        }
    }
    entry.level = level(entry.chosen || {});
    return true;
}

export async function buildCatalog(config, { write = !config.dryRun } = {}) {
    const discovered = await readJSON(path.join(config.cacheDir, 'candidates.json'), null);
    if (!discovered) throw new Error('Lancez d’abord « discover » puis « validate »');
    const networksDir = path.join(config.appDir, 'networks');
    const packsDir = path.join(networksDir, 'packs');
    const overrides = await readJSON(path.join(config.configDir, 'overrides.json'), {});
    const results = new Map();
    for (const candidate of [...discovered.existing, ...discovered.candidates]) {
        const result = await readResult(config.cacheDir, candidate.key);
        if (result) results.set(candidate.key, result);
    }
    // Manual exclusions are applied here too, so a change takes effect without a new discovery.
    const exclusions = await readJSON(path.join(config.configDir, 'exclusions.json'), { keys: {}, urls: {} });
    for (const candidate of discovered.candidates) {
        const reason = exclusions.keys?.[candidate.key] || exclusions.urls?.[candidate.gtfs?.url];
        if (reason) candidate.excluded = reason;
    }
    const entries = classify({ candidates: discovered.candidates, existing: discovered.existing, results });
    // The Mobility Database mirrors some transport.data.gouv.fr resources (mdb:tdg-{resource}), often with a wrong
    // country: the transport.data.gouv.fr dataset is the reference and decides for both.
    for (const entry of entries) {
        const mirrored = /^mdb:tdg-(\d+)$/.exec(entry.key)?.[1];
        const original = mirrored && entries.find(item => item.candidate.source === 'tdg' && String(item.candidate.gtfs?.tdgId) === mirrored);
        if (original && entry.decision === 'integrate') {
            entry.decision = 'duplicate';
            entry.duplicateOf = original.key;
            entry.reasons.push('copie Mobility Database de ' + original.key + ' (décision de la source : ' + original.decision + ')');
        }
    }
    const today = new Date().toISOString().slice(0, 10);

    // Region of the French networks (geo.api.gouv.fr), subdivision of the others (catalogue metadata).
    const french = entries.filter(entry => entry.decision === 'integrate' && entry.candidate.country === 'FR');
    const geoClient = createClient({ concurrency: 4 });
    const lookup = await frenchRegions(french.map(entry => entry.result.gtfs.center), { client: geoClient, cacheDir: config.cacheDir });
    // Stops at sea (ferries) or on a border: the region of the covered area declared in the catalogue.
    const areaRegion = await regionsFromAreas(french.filter(entry => !lookup(entry.result.gtfs.center)?.region).map(entry => entry.candidate.areaCodes?.[0]).filter(Boolean),
        { client: geoClient, cacheDir: config.cacheDir });

    // Identifiers of the base pack are reserved; the generator never writes into their directories.
    const basePack = await readJSON(path.join(networksDir, 'pack.mbf'), { networks: [] });
    const reserved = new Set((basePack.networks || []).map(file => file.split('/')[0]));
    const idsFile = path.join(config.configDir, 'ids.json');
    const ids = (await readJSON(idsFile, { ids: {} })).ids;
    const previousIndex = await readJSON(path.join(packsDir, 'index.json'), { packs: [] });
    const previousIds = new Set(previousIndex.packs.flatMap(pack => pack.networks || []));

    const networks = [];
    for (const entry of entries) {
        if (entry.decision !== 'integrate') continue;
        if (!resolveUrls(entry)) { entry.decision = 'auth-required'; entry.reasons.push('GTFS sans URL publique sans clé'); continue; }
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
        networks.push({ entry, place });
    }
    for (const item of networks) {
        const { entry } = item;
        if (isFlexResource(entry.candidate) && networks.some(other => other !== item && other.entry.candidate.datasetId === entry.candidate.datasetId &&
            other.entry.candidate.source === entry.candidate.source && !isFlexResource(other.entry.candidate))) {
            entry.decision = 'duplicate';
            entry.reasons.push('description GTFS-Flex (TAD zonal) d’un réseau intégré par son GTFS principal');
        }
    }
    networks.splice(0, networks.length, ...networks.filter(item => item.entry.decision === 'integrate'));
    // Names fixed by hand (config/overrides.json, « names »: source key → name) before identifiers are derived.
    const baseNames = [];
    for (const file of basePack.networks || []) {
        const document = await readJSON(path.join(networksDir, file), null);
        if (document?.metadata?.name) baseNames.push({ name: document.metadata.name, country: document.network?.country || 'FR' });
    }
    const names = distinctNames(networks, overrides.names || {}, baseNames);
    const used = new Set([...reserved, ...Object.entries(ids).filter(([key]) => networks.some(item => item.entry.key === key)).map(([, id]) => id)]);
    for (const item of networks) {
        const { entry, place } = item;
        item.name = names.get(item);
        let id = ids[entry.key];
        if (!id || reserved.has(id)) {
            const base = (place.country.toLowerCase() + '-' + (slugify(item.name, 56) || sha1(entry.key).slice(0, 8))).replace(/-+$/, '');
            id = base;
            for (let n = 2; used.has(id); n++) id = base.slice(0, 58) + '-' + n;
            ids[entry.key] = id;
            used.add(id);
        }
        entry.id = id;
    }

    // Previously published networks that only fail temporarily keep their last document.
    const kept = [];
    const integratedIds = new Set(networks.map(item => item.entry.id));
    const previousPack = new Map(previousIndex.packs.flatMap(pack => (pack.networks || []).map(id => [id, pack])));
    for (const id of previousIds) {
        if (integratedIds.has(id) || reserved.has(id)) continue;
        const key = Object.keys(ids).find(item => ids[item] === id);
        const entry = entries.find(item => item.key === key);
        const document = await readJSON(path.join(networksDir, id, 'network.mbf'), null);
        if (!document || document.metadata?.author !== GENERATED_BY) continue;
        // Published again under another identifier (renamed): not a temporary failure.
        if (networks.some(item => item.entry.gtfsUrl === document.feeds?.gtfs?.url)) continue;
        const recent = Date.now() - Date.parse(document.catalog?.validatedAt || 0) < 7 * 86400000;
        const temporary = !entry || ['temporarily-unavailable', 'pending'].includes(entry.decision) || (entry.decision === 'invalid' && recent);
        if (temporary && !['duplicate', 'excluded', 'license', 'aggregate', 'auth-required'].includes(entry?.decision) && !hasCredentials(document.feeds?.gtfs?.url)) {
            kept.push({ document, pack: previousPack.get(id), reason: entry ? entry.reasons.join(' ; ') : 'source absente de cette découverte' });
            if (entry) entry.decision = 'kept', entry.id = id;
        }
    }

    // Packs: French regions, other countries (split by subdivision above 64 networks).
    const packOf = ({ place }) => {
        if (place.french) {
            const region = place.region || 'Autres territoires';
            return { id: 'mybusfinder.fr.' + slugify(region, 24), name: 'France · ' + region, country: 'FR', region };
        }
        return { id: 'mybusfinder.' + place.country.toLowerCase(), name: COUNTRY_NAMES[place.country] || place.country, country: place.country, region: null };
    };
    const packs = new Map();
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
    const documents = new Map();
    for (const { entry, place, name } of networks) {
        let document = networkDocument(entry, entry.id, name, place, today);
        const previous = await readJSON(path.join(networksDir, entry.id, 'network.mbf'), null);
        for (const dotted of previous?.catalog?.preserve || []) {
            if (typeof dotted === 'string' && /^[a-zA-Z.]+$/.test(dotted)) setPath(document, dotted, getPath(previous, dotted));
        }
        if (previous?.catalog?.preserve) document.catalog.preserve = previous.catalog.preserve;
        if (overrides[entry.id] && entry.id !== 'names') { deepMerge(document, overrides[entry.id]); overridesApplied.push(entry.id); }
        if (hasCredentials(document.feeds.gtfs.url) || Object.values(document.feeds.gtfsRealtime).some(feed => hasCredentials(feed.url))) {
            throw new Error(entry.id + ' : URL avec identifiants après surcharge');
        }
        if (previous) {
            const strip = doc => ({ ...doc, version: null, catalog: { ...doc.catalog, validatedAt: null } });
            document.version = same(strip(previous), strip(document)) ? previous.version : bumpPatch(previous.version);
            if (document.version === previous.version) document.catalog.validatedAt = previous.catalog?.validatedAt || today;
        }
        documents.set(entry.id, { document, entry, place });
    }
    for (const { document, pack } of kept) documents.set(document.id, { document, kept: true, pack });

    // Pack manifests (sorted for stable diffs) and the list of packs read by the application.
    const packList = [...packs.values()].sort((a, b) => (a.country === 'FR' ? 0 : 1) - (b.country === 'FR' ? 0 : 1) || a.name.localeCompare(b.name, 'fr'));
    for (const { document, pack } of kept) {
        if (!pack) continue;
        if (!packs.has(pack.id)) { packs.set(pack.id, { ...pack, members: [] }); packList.push(packs.get(pack.id)); }
        packs.get(pack.id).keptIds = [...(packs.get(pack.id).keptIds || []), document.id];
    }
    const index = { formatVersion: 1, generated: today, packs: [] };
    const manifests = new Map();
    for (const pack of packList) {
        const members = [...pack.members.map(item => item.entry.id), ...(pack.keptIds || [])].sort();
        if (!members.length) continue;
        const boxes = members.map(id => documents.get(id).document.network.coverage[0]);
        index.packs.push({ id: pack.id, name: pack.name, country: pack.country, region: pack.region || undefined,
            box: [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])), Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))].map(value => round(value, 3)),
            networks: members });
        manifests.set(pack.id, {
            formatVersion: 2, type: 'pack', id: pack.id, name: clip(pack.name, 100), version: '1.0.0',
            description: clip('Réseaux ' + (pack.region ? 'de la région ' + pack.region : 'du pays ' + (COUNTRY_NAMES[pack.country] || pack.country)) + ' découverts et validés automatiquement (données ouvertes).', 600),
            author: GENERATED_BY,
            networks: members.map(id => id + '/network.mbf'),
            compatibility: { minimumPluginFormatVersion: 2, minimumAppVersion: '20261201.1' }
        });
    }

    const summary = { generated: today, integrated: networks.length, kept: kept.length, packs: index.packs.length, overridesApplied,
        authRequired: entries.filter(entry => entry.decision === 'auth-required').length };
    if (write) {
        // Removes the generated files of networks that left the catalogue. Only files the generator writes are
        // removed (a server-side cache directory, if any, is left alone), and never in a base pack directory.
        const keep = new Set(documents.keys());
        for (const id of previousIds) {
            if (keep.has(id) || reserved.has(id) || !/^[a-z]{2}-[a-z0-9-]+$/.test(id)) continue;
            const dir = path.join(networksDir, id);
            const document = await readJSON(path.join(dir, 'network.mbf'), null);
            if (document && document.metadata?.author !== GENERATED_BY) continue;
            await fs.rm(path.join(dir, 'network.mbf'), { force: true });
            for (const name of await fs.readdir(path.join(dir, 'proxy-cors')).catch(() => [])) {
                if (STUB_FILES.has(name)) await fs.rm(path.join(dir, 'proxy-cors', name));
            }
            await fs.rmdir(path.join(dir, 'proxy-cors')).catch(() => {});
            await fs.rmdir(dir).catch(() => {});
        }
        for (const { document, kept: isKept } of documents.values()) {
            if (isKept || reserved.has(document.id)) continue;
            const dir = path.join(networksDir, document.id);
            const files = pluginFiles(document);
            await fs.mkdir(path.join(dir, 'proxy-cors'), { recursive: true });
            for (const [name, text] of files) {
                const file = path.join(dir, name);
                if ((await fs.readFile(file, 'utf8').catch(() => null)) !== text) await atomicWrite(file, text);
            }
            // A feed that disappeared loses its stub.
            for (const name of await fs.readdir(path.join(dir, 'proxy-cors'))) {
                if (STUB_FILES.has(name) && !files.has('proxy-cors/' + name)) await fs.rm(path.join(dir, 'proxy-cors', name));
            }
        }
        await fs.mkdir(packsDir, { recursive: true });
        for (const name of await fs.readdir(packsDir)) {
            if (name.endsWith('.mbf') && !manifests.has(name.slice(0, -4))) await fs.rm(path.join(packsDir, name));
        }
        for (const [id, manifest] of manifests) {
            const file = path.join(packsDir, id + '.mbf');
            const previous = await readJSON(file, null);
            if (previous && !same({ ...previous, version: null }, { ...manifest, version: null })) manifest.version = bumpPatch(previous.version);
            else if (previous) manifest.version = previous.version;
            const text = JSON.stringify(manifest, null, 2) + '\n';
            if ((await fs.readFile(file, 'utf8').catch(() => null)) !== text) await atomicWrite(file, text);
        }
        const indexText = JSON.stringify(index) + '\n';
        const indexFile = path.join(packsDir, 'index.json');
        const previousText = await fs.readFile(indexFile, 'utf8').catch(() => null);
        // The generation date alone does not rewrite the file.
        if (!previousText || JSON.stringify({ ...JSON.parse(previousText), generated: null }) !== JSON.stringify({ ...index, generated: null })) await atomicWrite(indexFile, indexText);
        await writeJSON(idsFile, { note: 'Identifiants stables générés par tools/mbf-catalog (clé de la source → identifiant) : ne pas modifier à la main.',
            ids: Object.fromEntries(Object.entries(ids).sort()) });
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
