// Code generé par ia, controlé OK Bechir Abidi


// Catalogue connectors. They only read the official catalogue APIs / exports (no HTML scraping) and return
// normalized candidates; nothing here decides whether a feed works (see validate.mjs).
import { normalizeLicense } from './licenses.mjs';
import { EUROPE } from './countries.mjs';

export const SOURCES = {
    tdg: { name: 'transport.data.gouv.fr', api: 'https://transport.data.gouv.fr/api/datasets', page: 'https://transport.data.gouv.fr/' },
    mdb: { name: 'Mobility Database', api: 'https://files.mobilitydatabase.org/feeds_v2.csv', page: 'https://mobilitydatabase.org/' }
};

const RT_FEATURES = { vehicle_positions: 'vehiclePositions', trip_updates: 'tripUpdates', service_alerts: 'serviceAlerts' };

// Stable data.gouv.fr resource URL, unless the producer hosts the file itself (then the producer's URL is used).
function preferredUrl(resource) {
    const original = resource.original_url || '';
    const stable = resource.url || '';
    if (/^https:\/\/proxy\.transport\.data\.gouv\.fr\//.test(stable)) return stable;
    // A producer URL carrying credentials (?apikey=…) is never published: the stable URL redirects to it.
    const credentials = /[?&](?:api[_-]?key|apikey|key|token|access[_-]?token|auth[_-]?token|secret|client[_-]?secret|password|subscription[_-]?key)=/i.test(original);
    if (/^https:\/\//.test(original) && !credentials && !/^https:\/\/static\.data\.gouv\.fr\//.test(original) && !/transport\.data\.gouv\.fr\/resources\/\d+\/download/.test(original)) return original;
    return /^https:\/\//.test(stable) ? stable : original;
}

export function tdgCandidates(datasets, { licenseOverrides } = {}) {
    const candidates = [];
    const alternatives = [];
    for (const dataset of datasets) {
        if (dataset.type !== 'public-transit') continue;
        const resources = dataset.resources || [];
        const gtfs = resources.filter(resource => resource.format === 'GTFS');
        const realtime = resources.filter(resource => resource.format === 'gtfs-rt').map(resource => ({
            resourceId: resource.datagouv_id || String(resource.id), tdgId: resource.id, url: preferredUrl(resource), stableUrl: resource.url,
            originalUrl: resource.original_url, title: resource.title,
            declared: (resource.features || []).map(feature => RT_FEATURES[feature]).filter(Boolean), available: resource.is_available !== false
        }));
        const other = resources.filter(resource => ['SIRI', 'SIRI Lite', 'NeTEx'].includes(resource.format))
            .map(resource => ({ format: resource.format, url: resource.url, title: resource.title, available: resource.is_available !== false }));
        const offers = dataset.offers || [];
        const area = (dataset.covered_area || []).map(item => item.nom).filter(Boolean).join(', ');
        const common = {
            source: 'tdg', country: 'FR', datasetId: dataset.id, slug: dataset.slug, pageUrl: dataset.page_url, title: dataset.title,
            publisher: dataset.publisher?.name || null, owners: (dataset.legal_owners || []).map(owner => owner.name),
            area, areaTypes: (dataset.covered_area || []).map(item => item.type),
            areaCodes: (dataset.covered_area || []).filter(item => item.insee && item.type !== 'pays').map(item => ({ type: item.type, code: String(item.insee) })), offers: offers.map(offer => offer.nom_commercial).filter(Boolean),
            subTypes: dataset.sub_types || [], license: normalizeLicense(dataset.licence, licenseOverrides), updated: dataset.updated,
            alternatives: other
        };
        if (!gtfs.length) {
            if (realtime.length || other.length) alternatives.push({ ...common, key: 'tdg:' + dataset.id, realtime });
            continue;
        }
        const current = gtfs.filter(resource => resource.type !== 'documentation');
        for (const resource of current) {
            const metadata = resource.metadata || {};
            const networks = metadata.networks || [];
            let name;
            if (current.length === 1 && offers.length === 1) name = offers[0].nom_commercial;
            else if (networks.length === 1) name = networks[0];
            else if (current.length === 1 && offers.length > 1 && networks.length === 0) name = dataset.title;
            else name = current.length > 1 ? resource.title : dataset.title;
            candidates.push({
                ...common, key: 'tdg:' + (resource.datagouv_id || resource.id), name,
                gtfs: {
                    resourceId: resource.datagouv_id || String(resource.id), tdgId: resource.id, url: preferredUrl(resource), stableUrl: resource.url,
                    originalUrl: resource.original_url, title: resource.title, available: resource.is_available !== false, size: resource.filesize || null,
                    start: metadata.start_date || null, end: metadata.end_date || null, modes: resource.modes || metadata.modes || [], networks,
                    hasShapes: metadata.has_shapes ?? null
                },
                siblings: current.length,
                realtime
            });
        }
    }
    return { candidates, alternatives };
}

// Minimal CSV parsing of the Mobility Database export (small file, fully in memory).
export function parseCsv(text) {
    const out = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
            else field += c;
        } else if (c === '"' && !field) quoted = true;
        else if (c === ',') { row.push(field); field = ''; }
        else if (c === '\n' || c === '\r') {
            if (c === '\r' && text[i + 1] === '\n') i++;
            row.push(field); field = '';
            if (row.length > 1 || row[0]) out.push(row);
            row = [];
        } else field += c;
    }
    if (field || row.length) { row.push(field); out.push(row); }
    const [header, ...body] = out;
    return body.map(values => Object.fromEntries(header.map((name, i) => [name, values[i] ?? ''])));
}

const MDB_KINDS = { vp: 'vehiclePositions', tu: 'tripUpdates', sa: 'serviceAlerts' };

export function mdbCandidates(rows, { countries = EUROPE.filter(code => code !== 'FR'), licenseOverrides } = {}) {
    const realtimeByStatic = new Map();
    for (const row of rows) {
        if (row.data_type !== 'gtfs_rt' || ['deprecated', 'inactive'].includes(row.status)) continue;
        for (const reference of (row.static_reference || '').split('|').filter(Boolean)) {
            if (!realtimeByStatic.has(reference)) realtimeByStatic.set(reference, []);
            realtimeByStatic.get(reference).push({
                resourceId: row.id, url: row['urls.direct_download'], title: row.name || row.provider,
                declared: (row.entity_type || '').split('|').map(kind => MDB_KINDS[kind]).filter(Boolean),
                authRequired: row['urls.authentication_type'] !== '0' && row['urls.authentication_type'] !== '',
                authInfo: row['urls.authentication_info'] || null, license: row['urls.license'] || null
            });
        }
    }
    // A feed name shared by several providers names the publishing authority (« Transport for Ireland ... »), not the
    // network: the provider then names the network.
    const providersByName = new Map();
    for (const row of rows) {
        if (row.data_type !== 'gtfs' || !row.name) continue;
        if (!providersByName.has(row.name)) providersByName.set(row.name, new Set());
        providersByName.get(row.name).add(row.provider);
    }
    const candidates = [];
    for (const row of rows) {
        if (row.data_type !== 'gtfs' || !countries.includes(row['location.country_code'])) continue;
        if (['deprecated', 'inactive'].includes(row.status) || row['redirect.id']) continue;
        const box = ['minimum_latitude', 'minimum_longitude', 'maximum_latitude', 'maximum_longitude'].map(key => Number(row['location.bounding_box.' + key]));
        const direct = row['urls.direct_download'];
        candidates.push({
            source: 'mdb', key: 'mdb:' + row.id, datasetId: row.id, country: row['location.country_code'],
            pageUrl: 'https://mobilitydatabase.org/feeds/gtfs/' + row.id, title: [row.provider, row.name].filter(Boolean).join(' – '),
            name: row.name && row.name.length < 60 && !/gtfs|feed|https?:|powered by/i.test(row.name) && (providersByName.get(row.name)?.size || 0) < 3
                ? row.name : row.provider.split(',')[0].trim(),
            publisher: row.provider, owners: [], area: row['location.municipality'] || '', subdivision: row['location.subdivision_name'] || '',
            offers: [], subTypes: [], official: row.is_official === 'True' || row.is_official === 'true',
            license: normalizeLicense(row['urls.license'], licenseOverrides), status: row.status || null, features: row.features || '',
            bbox: box.every(Number.isFinite) ? box : null,
            authRequired: row['urls.authentication_type'] !== '0' && row['urls.authentication_type'] !== '',
            authInfo: row['urls.authentication_info'] || null,
            gtfs: { resourceId: row.id, url: direct || row['urls.latest'], originalUrl: direct || null, mirror: !direct, available: true },
            realtime: realtimeByStatic.get(row.id) || [], alternatives: []
        });
    }
    return candidates;
}

// Datasets declared by hand (config/sources.json): feeds that no open data catalogue lists, published or authorised
// by their producer. They go through the same validation, classification and generation as the catalogue
// candidates. Their licence (or the producer's authorisation) is read and dated by hand in that file: without a
// policy, a declaration stays « unknown » and is never integrated.
export function manualCandidates(declared) {
    const RT_TYPES = ['vehiclePositions', 'tripUpdates', 'serviceAlerts'];
    return (declared?.datasets || []).map(item => {
        const where = 'config/sources.json « ' + (item?.id || '?') + ' »';
        if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(item?.id || '')) throw new Error(where + ' : id invalide (minuscules, chiffres, tirets)');
        if (!item.name) throw new Error(where + ' : nom manquant');
        if (!/^https:\/\//.test(item.gtfs || '')) throw new Error(where + ' : URL GTFS HTTPS manquante');
        for (const feed of item.realtime || []) {
            if (!/^https:\/\//.test(feed?.url || '') || !(feed.declared || []).every(type => RT_TYPES.includes(type))) throw new Error(where + ' : flux temps réel invalide');
        }
        const license = item.license || {};
        return {
            source: 'manual', key: 'manual:' + item.id, datasetId: item.id, country: item.country || 'FR', pageUrl: item.pageUrl || null,
            title: item.name, name: item.name, sourceName: item.sourceName || null, publisher: item.publisher || null, owners: [],
            area: item.area || '', areaCodes: [], offers: [], subTypes: [],
            license: { id: license.id ?? null, raw: 'config/sources.json', name: license.name || 'Licence non précisée', url: license.url || undefined,
                policy: ['ok', 'conditional'].includes(license.policy) ? license.policy : 'unknown', obligations: license.obligations || undefined },
            gtfs: { resourceId: item.id, url: item.gtfs, available: true },
            realtime: (item.realtime || []).map((feed, index) => ({ resourceId: item.id + ':rt' + index, url: feed.url, title: feed.title || null,
                declared: feed.declared || [], available: true })),
            alternatives: []
        };
    });
}
