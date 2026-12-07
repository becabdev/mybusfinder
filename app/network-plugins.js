// code généré par ia, controle OK (07/12/2026)


(function (scope) {
    'use strict';

    // MBF documents. Version 1 only described a single private network ("plugin"); version 2 adds three document
    // types sharing the same envelope: `network`, `vehicles` and `pack`. Every document is untrusted data: it is
    // validated field by field, unknown fields are refused, and nothing in it is ever evaluated.
    const FORMAT = 'MyBusFinderNetworkPlugin';
    const FORMAT_VERSION = 2;
    const MIME = 'application/vnd.mybusfinder.network+json';
    const PACK_MIME = 'application/vnd.mybusfinder.pack+zip';
    const MAX_FILE = 16384;
    const MAX_VEHICLES_FILE = 512 * 1024;
    const MAX_PACK_FILE = 32768;
    const MAX_PLUGINS = 20;
    const MAX_PACK_NETWORKS = 64;
    // The official pack (app/networks/pack.mbf) also carries the networks generated from the open data catalogues
    // (tools/mbf-catalog): only a trusted pack may be this large.
    const MAX_OFFICIAL_PACK_NETWORKS = 1024;
    const MAX_OFFICIAL_PACK_FILE = 256 * 1024;
    const MAX_PACK_VEHICLE_FILES = 64;
    const MAX_PROFILES = 500;
    const MAX_VEHICLES = 5000;
    const DEFAULT_NETWORK = 'palmbus';
    const FEEDS = { vehpos: 'vehiclePositions', tripupdate: 'tripUpdates', servicealerts: 'serviceAlerts' };
    const ID = /^(?:[a-z][a-z0-9-]{0,22}[a-z0-9]|[a-z])(?:\.[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?)+$/;
    // Identifiers of the networks shipped with the application (historic catalogue identifiers).
    const OFFICIAL_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
    const RESERVED = /^(?:mybusfinder|fr\.mybusfinder|becab|fr\.becab)(?:\.|$)/;
    const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
    const APP_VERSION = /^\d{8}\.\d{1,4}$/;
    const COLOR = /^#[a-f0-9]{6}$/i;
    const COLOR_ALPHA = /^#[a-f0-9]{6}(?:[a-f0-9]{2})?$/i;
    const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
    const LOCAL = /\.(?:localhost|local|localdomain|lan|internal|home|corp|arpa|test|invalid|onion|example)$/;
    // Paths inside a pack: relative, every segment starts with a letter or digit, so "..", "." and absolute paths
    // cannot be expressed. At most four levels.
    const DOCUMENT_PATH = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*(?:\/[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*){0,3}\.mbf$/;
    const ASSET_PATH = /^[A-Za-z0-9][A-Za-z0-9_ -]*(?:\.[A-Za-z0-9_ -]+)*(?:\/[A-Za-z0-9][A-Za-z0-9_ -]*(?:\.[A-Za-z0-9_ -]+)*){0,5}\.(?:png|jpe?g|webp|gif|svg)$/i;
    const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
    const PROPULSION = ['diesel', 'electric', 'hybrid', 'cng', 'hydrogen', 'biofuel', 'trolley', 'other'];
    const VEHICLE_TYPES = ['bus', 'minibus', 'midibus', 'articulated-bus', 'double-decker', 'coach', 'tram', 'trolleybus', 'train', 'metro', 'ferry', 'other'];
    const FEATURES = ['electric', 'hybrid', 'naturalGas', 'usbChargers', 'airConditioning', 'heating'];
    const ACCESSIBILITY = ['wheelchair', 'ramp', 'lowFloor', 'audioAnnouncements', 'visualAnnouncements'];
    const has = (value, key) => Object.hasOwn(value, key);

    const safeId = value => typeof value === 'string' && /^[^\s<>"'&`\\]{1,160}$/u.test(value) &&
        !/[\u0000-\u001f\u007f-\u009f]/u.test(value) && !Object.hasOwn(Object.prototype, value) && value !== 'prototype' ? value : '';
    const cleanText = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').trim().slice(0, 500) : '';

    function fail(field, message) {
        throw new Error(field + ' - ' + message);
    }

    function object(value, keys, field) {
        if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
            Object.keys(value).some(key => !keys.includes(key))) fail(field, 'structure ou propriété inconnue');
        return value;
    }

    // A dictionary whose keys are data (vehicle numbers, profile keys…). The result never inherits from
    // Object.prototype, so a key such as "__proto__" or "constructor" can neither collide nor pollute.
    function dictionary(value, field, max) {
        if (!value || Object.getPrototypeOf(value) !== Object.prototype) fail(field, 'objet attendu');
        const keys = Object.keys(value);
        if (keys.length > max) fail(field, 'au plus ' + max + ' entrées');
        return keys;
    }

    function string(value, max, field, pattern) {
        if (typeof value !== 'string' || value.length > max || !value.trim() ||
            /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/u.test(value) ||
            (pattern && !pattern.test(value))) fail(field, 'texte invalide (maximum ' + max + ' caractères)');
        return value.trim();
    }

    function number(value, min, max, field, integer = false) {
        if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
            fail(field, 'valeur attendue entre ' + min + ' et ' + max);
        }
        return value;
    }

    function boolean(value, field) {
        if (typeof value !== 'boolean') fail(field, 'booléen attendu');
        return value;
    }

    function list(value, max, field) {
        if (!Array.isArray(value) || value.length > max) fail(field, 'liste de ' + max + ' éléments au plus attendue');
        return value;
    }

    function publicURL(value, field, { sameOrigin = false } = {}) {
        const source = string(value, 400, field);
        let url;
        try { url = new URL(source); } catch { fail(field, 'URL HTTPS absolue attendue'); }
        if (!/^https:\/\/[a-z0-9.-]+(?:[/?]|$)/i.test(source) || /[\\#\s]/u.test(source) ||
            url.protocol !== 'https:' || url.username || url.password || url.port ||
            !HOST.test(url.hostname) || LOCAL.test(url.hostname) ||
            /^(?:localhost|metadata|instance-data)(?:\.|$)/.test(url.hostname) ||
            (!sameOrigin && scope.location?.origin === url.origin && field !== 'metadata.website' && field !== 'metadata.dataLicense')) {
            fail(field, 'utilisez une URL HTTPS publique, sans port, identifiants ni fragment');
        }
        return url.href;
    }

    function documentPath(value, field) {
        return string(value, 160, field, DOCUMENT_PATH);
    }

    // Images: a public HTTPS URL, or for the packs shipped with the application a path inside the pack.
    function image(value, field, trusted) {
        if (trusted && typeof value === 'string' && !/^[a-z][a-z0-9+.-]*:/i.test(value)) return string(value, 160, field, ASSET_PATH);
        return publicURL(value, field);
    }

    function identifier(value, field, trusted) {
        const id = string(value, 80, field);
        if (ID.test(id) && (trusted || !RESERVED.test(id))) return id;
        if (trusted && OFFICIAL_ID.test(id)) return id;
        fail(field, RESERVED.test(id) ? 'cet espace de noms est réservé à My Bus Finder' : 'identifiant de type DNS inversé attendu, par exemple org.exemple.reseau');
    }

    function compareVersions(a, b) {
        const left = String(a).split('.').map(Number), right = String(b).split('.').map(Number);
        for (let i = 0; i < Math.max(left.length, right.length); i++) {
            const difference = (left[i] || 0) - (right[i] || 0);
            if (difference) return Math.sign(difference);
        }
        return 0;
    }

    function appVersion() { return scope.BUILD_VERSION || null; }

    function compatibility(raw, field, v2) {
        const value = object(raw ?? {}, ['minimumPluginFormatVersion', 'minimumAppVersion'], field);
        const result = { minimumPluginFormatVersion: v2 ? 2 : 1 };
        if (has(value, 'minimumPluginFormatVersion')) {
            const minimum = value.minimumPluginFormatVersion;
            if (!Number.isInteger(minimum) || minimum < 1 || minimum > FORMAT_VERSION || (!v2 && minimum !== 1)) {
                fail(field, 'cette version du format MBF est incompatible');
            }
            result.minimumPluginFormatVersion = minimum;
        }
        if (has(value, 'minimumAppVersion')) {
            if (!v2) fail(field, 'structure ou propriété inconnue');
            result.minimumAppVersion = string(value.minimumAppVersion, 16, field + '.minimumAppVersion', APP_VERSION);
            const current = appVersion();
            if (current && APP_VERSION.test(current) && compareVersions(current, result.minimumAppVersion) < 0) {
                fail(field, 'nécessite My Bus Finder ' + result.minimumAppVersion + ' ou ultérieur');
            }
        }
        return result;
    }

    function envelope(raw, type) {
        if (!raw || Object.getPrototypeOf(raw) !== Object.prototype) fail('MBF', 'document JSON attendu');
        if (raw.formatVersion === 1 && type === 'network') return 1;
        if (raw.formatVersion !== FORMAT_VERSION) {
            fail('formatVersion', Number.isInteger(raw.formatVersion) && raw.formatVersion > FORMAT_VERSION
                ? 'ce fichier nécessite une version plus récente de My Bus Finder' : 'cette version du format MBF est incompatible');
        }
        if (raw.type !== type) fail('type', 'document « ' + type + ' » attendu');
        return 2;
    }

    // Accepts a version 1 plugin manifest or a version 2 network document and returns the version 2 representation
    // used everywhere in the application. Validating an already validated document returns an identical document.
    function validate(raw, { trusted = false } = {}) {
        const v = envelope(raw, 'network');
        const v2 = v === 2;
        const rootKeys = v2
            ? ['format', 'formatVersion', 'type', 'id', 'version', 'metadata', 'network', 'feeds', 'options', 'links', 'integrations', 'vehicleDefinitions', 'compatibility', 'catalog']
            : ['format', 'formatVersion', 'pluginVersion', 'id', 'metadata', 'network', 'feeds', 'compatibility', 'options'];
        const root = object(raw, rootKeys, 'MBF');
        if (v2 ? has(root, 'format') && root.format !== FORMAT : root.format !== FORMAT) fail('format', 'signature MBF attendue');
        const id = v2 ? identifier(root.id, 'id', trusted) : string(root.id, 80, 'id', ID);
        const version = string(v2 ? root.version : root.pluginVersion, 24, v2 ? 'version' : 'pluginVersion', VERSION);
        const metadata = object(root.metadata, ['name', 'description', 'author', 'license', 'website', 'attribution', 'dataLicense'], 'metadata');
        const networkKeys = ['shortName', 'city', 'region', 'country', 'timezone', 'language', 'defaultColor', 'defaultTextColor', 'routeColor', 'logo', 'map'];
        if (v2) networkKeys.push('code', 'area', 'logoWhite', 'coverage', 'nightly');
        const network = object(root.network, networkKeys, 'network');
        const feeds = object(root.feeds, v2 ? ['gtfs', 'gtfsRealtime', 'geojson'] : ['gtfs', 'gtfsRealtime'], 'feeds');
        const gtfs = object(feeds.gtfs, ['url', 'refreshInterval', 'encoding'], 'feeds.gtfs');
        const realtime = object(has(feeds, 'gtfsRealtime') ? feeds.gtfsRealtime : {}, [...Object.values(FEEDS), 'combined'], 'feeds.gtfsRealtime');
        const options = object(has(root, 'options') ? root.options : {}, ['positionPrediction', 'routeShapes', 'preferGtfsColors', 'tripIdPrefix', 'routeIdPrefix', 'stopIdPrefix', 'vehicleIdPrefix'], 'options');
        const color = v2 ? COLOR_ALPHA : COLOR;
        const url = (value, field) => publicURL(value, field, { sameOrigin: trusted });
        const result = { formatVersion: FORMAT_VERSION, type: 'network', id, version,
            metadata: { name: string(metadata.name, 100, 'metadata.name') },
            network: { defaultColor: '#2563EB', defaultTextColor: '#FFFFFF' },
            feeds: { gtfs: { url: url(gtfs.url, 'feeds.gtfs.url'), refreshInterval: 3600, encoding: 'utf-8' }, gtfsRealtime: {} },
            options: {}, compatibility: compatibility(root.compatibility, 'compatibility', v2) };
        for (const [key, length] of Object.entries({ description: 600, author: 100, license: 80, attribution: 300 })) {
            if (has(metadata, key)) result.metadata[key] = string(metadata[key], length, 'metadata.' + key);
        }
        for (const key of ['website', 'dataLicense']) {
            if (has(metadata, key)) result.metadata[key] = publicURL(metadata[key], 'metadata.' + key);
        }
        for (const [key, length, pattern] of [['shortName', 20], ['code', 32, /^[A-Za-z0-9_-]+$/], ['city', 100], ['area', 100], ['region', 100],
            ['country', 2, /^[A-Z]{2}$/], ['language', 20, /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/]]) {
            if (has(network, key)) result.network[key] = string(network[key], length, 'network.' + key, pattern);
        }
        if (has(network, 'timezone')) {
            const zone = string(network.timezone, 64, 'network.timezone', /^[A-Za-z0-9_+/-]+$/);
            try { new Intl.DateTimeFormat('fr', { timeZone: zone }); } catch { fail('network.timezone', 'fuseau IANA inconnu'); }
            result.network.timezone = zone;
        }
        for (const key of ['defaultColor', 'defaultTextColor', 'routeColor']) {
            if (!has(network, key)) continue;
            const value = string(network[key], 9, 'network.' + key, color);
            // Version 1 normalised colours to upper case; version 2 keeps them as written.
            result.network[key] = v2 ? value : value.toUpperCase();
        }
        if (has(network, 'logo')) result.network.logo = v2 ? image(network.logo, 'network.logo', trusted) : publicURL(network.logo, 'network.logo');
        // Internal code (local database names) and loading-screen logo: only for the networks shipped with the app.
        for (const key of ['code', 'logoWhite']) if (has(network, key) && !trusted) fail('network.' + key, 'réservé aux réseaux officiels');
        if (has(network, 'logoWhite')) result.network.logoWhite = image(network.logoWhite, 'network.logoWhite', trusted);
        if (has(network, 'map')) {
            const map = object(network.map, ['latitude', 'longitude', 'zoom'], 'network.map');
            result.network.map = {
                latitude: number(map.latitude, -85, 85, 'network.map.latitude'),
                longitude: number(map.longitude, -180, 180, 'network.map.longitude'),
                zoom: has(map, 'zoom') ? number(map.zoom, 6, 19, 'network.map.zoom', true) : 12
            };
        }
        if (has(network, 'coverage')) {
            // Bounding boxes [south, west, north, east] used to find the networks of the visible area before their
            // stops are known.
            result.network.coverage = list(network.coverage, 16, 'network.coverage').map((box, index) => {
                const field = 'network.coverage.' + index;
                if (!Array.isArray(box) || box.length !== 4) fail(field, '[sud, ouest, nord, est] attendu');
                const [south, west, north, east] = box;
                number(south, -90, 90, field); number(north, -90, 90, field);
                number(west, -180, 180, field); number(east, -180, 180, field);
                if (south > north || west > east) fail(field, 'zone incohérente');
                return [south, west, north, east];
            });
        }
        if (has(network, 'nightly')) result.network.nightly = boolean(network.nightly, 'network.nightly');
        if (has(gtfs, 'refreshInterval')) result.feeds.gtfs.refreshInterval = number(gtfs.refreshInterval, 1800, 86400, 'feeds.gtfs.refreshInterval', true);
        if (has(gtfs, 'encoding')) result.feeds.gtfs.encoding = string(gtfs.encoding, 12, 'feeds.gtfs.encoding', /^(utf-8|windows-1252)$/);
        // Networks served through the application's own proxies are polled every few seconds; direct sources
        // keep a slower minimum to respect the publishers.
        const minimumInterval = trusted ? 4 : 15;
        for (const [key, value] of Object.entries(realtime)) {
            const path = 'feeds.gtfsRealtime.' + key;
            const feed = object(value, ['enabled', 'url', 'refreshInterval', 'entities'], path);
            if (has(feed, 'enabled') && typeof feed.enabled !== 'boolean') fail(path, 'enabled doit être un booléen');
            const enabled = feed.enabled !== false;
            const normalized = { enabled, refreshInterval: has(feed, 'refreshInterval')
                ? number(feed.refreshInterval, minimumInterval, 300, path + '.refreshInterval', true) : key === 'serviceAlerts' ? 60 : 30 };
            if (enabled || has(feed, 'url')) normalized.url = url(feed.url, path + '.url');
            if (key === 'combined') {
                if (!Array.isArray(feed.entities) || feed.entities.length < 1 || feed.entities.length > 3 ||
                    new Set(feed.entities).size !== feed.entities.length ||
                    !feed.entities.every(entity => Object.values(FEEDS).includes(entity))) fail(path, 'choisissez les types d’entités du flux combiné');
                normalized.entities = Object.values(FEEDS).filter(entity => feed.entities.includes(entity));
            } else if (has(feed, 'entities')) fail(path, 'entities est réservé au flux combiné');
            result.feeds.gtfsRealtime[key] = normalized;
        }
        if (has(feeds, 'geojson')) {
            // Line geometry prepared by the application's proxy: only meaningful for the official networks.
            if (!trusted) fail('feeds.geojson', 'réservé aux réseaux officiels (les tracés proviennent de shapes.txt)');
            result.feeds.geojson = { url: url(object(feeds.geojson, ['url'], 'feeds.geojson').url, 'feeds.geojson.url') };
        }
        for (const [key, value] of Object.entries(options)) {
            if (key.endsWith('Prefix')) result.options[key] = string(value, 32, 'options.' + key, /^[A-Za-z0-9:._-]+$/);
            else result.options[key] = boolean(value, 'options.' + key);
        }
        if (has(root, 'links')) {
            const links = object(root.links, ['ticketShop'], 'links');
            result.links = {};
            if (has(links, 'ticketShop')) result.links.ticketShop = publicURL(links.ticketShop, 'links.ticketShop');
        }
        if (has(root, 'integrations')) {
            if (!trusted) fail('integrations', 'réservé aux réseaux officiels');
            const integrations = object(root.integrations, ['busTracker', 'database'], 'integrations');
            result.integrations = {};
            if (has(integrations, 'busTracker')) result.integrations.busTracker = {
                networkId: string(object(integrations.busTracker, ['networkId'], 'integrations.busTracker').networkId, 12, 'integrations.busTracker.networkId', /^[1-9]\d*$/)
            };
            if (has(integrations, 'database')) result.integrations.database = {
                networkId: string(object(integrations.database, ['networkId'], 'integrations.database').networkId, 32, 'integrations.database.networkId', /^[A-Za-z0-9_-]+$/)
            };
        }
        if (has(root, 'vehicleDefinitions')) {
            const paths = list(root.vehicleDefinitions, 8, 'vehicleDefinitions').map((path, index) => documentPath(path, 'vehicleDefinitions.' + index));
            if (new Set(paths).size !== paths.length) fail('vehicleDefinitions', 'fichier en double');
            result.vehicleDefinitions = paths;
        }
        if (v2 && has(root, 'catalog')) result.catalog = catalogInfo(root.catalog);
        if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_FILE) fail('MBF', 'manifeste trop volumineux');
        return result;
    }

    // Optional descriptive block written by the catalogue tool (tools/mbf-catalog): operators, modes, real-time
    // capabilities, data source, licence and last validation. Informational only: it never changes which URL is
    // requested, and documents without it stay valid (backward compatible).
    const MODES = ['bus', 'coach', 'tram', 'metro', 'rail', 'ferry', 'trolleybus', 'cable', 'demand', 'other'];
    const DAY_KEY = /^\d{4}-?\d{2}-?\d{2}$/;
    function catalogInfo(raw) {
        const field = 'catalog';
        const value = object(raw, ['operators', 'modes', 'capabilities', 'source', 'license', 'validatedAt', 'validation', 'preserve'], field);
        const result = {};
        if (has(value, 'operators')) result.operators = list(value.operators, 8, field + '.operators').map((item, i) => string(item, 100, field + '.operators.' + i));
        if (has(value, 'modes')) result.modes = list(value.modes, MODES.length, field + '.modes').map((item, i) => string(item, 12, field + '.modes.' + i, new RegExp('^(?:' + MODES.join('|') + ')$')));
        if (has(value, 'capabilities')) {
            const capabilities = object(value.capabilities, ['level', 'vehicleLocation', 'tripUpdates', 'serviceAlerts'], field + '.capabilities');
            result.capabilities = {};
            if (has(capabilities, 'level')) result.capabilities.level = string(capabilities.level, 1, field + '.capabilities.level', /^[A-E]$/);
            if (has(capabilities, 'vehicleLocation')) result.capabilities.vehicleLocation = string(capabilities.vehicleLocation, 9, field + '.capabilities.vehicleLocation', /^(?:gps|estimated|none)$/);
            for (const key of ['tripUpdates', 'serviceAlerts']) if (has(capabilities, key)) result.capabilities[key] = boolean(capabilities[key], field + '.capabilities.' + key);
        }
        if (has(value, 'source')) {
            const source = object(value.source, ['name', 'url', 'id'], field + '.source');
            result.source = {};
            if (has(source, 'name')) result.source.name = string(source.name, 100, field + '.source.name');
            if (has(source, 'url')) result.source.url = publicURL(source.url, field + '.source.url', { sameOrigin: true });
            if (has(source, 'id')) result.source.id = string(source.id, 100, field + '.source.id');
        }
        if (has(value, 'license')) {
            const license = object(value.license, ['id', 'url', 'policy', 'obligations'], field + '.license');
            result.license = {};
            if (has(license, 'id') && license.id !== null) result.license.id = string(license.id, 40, field + '.license.id');
            if (has(license, 'url')) result.license.url = publicURL(license.url, field + '.license.url', { sameOrigin: true });
            if (has(license, 'policy')) result.license.policy = string(license.policy, 12, field + '.license.policy', /^(?:ok|conditional|unknown|restricted)$/);
            if (has(license, 'obligations')) result.license.obligations = string(license.obligations, 300, field + '.license.obligations');
        }
        if (has(value, 'validatedAt')) result.validatedAt = string(value.validatedAt, 10, field + '.validatedAt', DAY_KEY);
        if (has(value, 'validation')) {
            const validation = object(value.validation, ['static', 'staticEnd', 'realtime'], field + '.validation');
            result.validation = {};
            if (has(validation, 'static')) result.validation.static = string(validation.static, 24, field + '.validation.static', /^[a-z-]+$/);
            if (has(validation, 'staticEnd')) result.validation.staticEnd = string(validation.staticEnd, 10, field + '.validation.staticEnd', DAY_KEY);
            if (has(validation, 'realtime')) {
                const realtime = object(validation.realtime, Object.values(FEEDS), field + '.validation.realtime');
                result.validation.realtime = {};
                for (const [key, status] of Object.entries(realtime)) result.validation.realtime[key] = string(status, 24, field + '.validation.realtime.' + key, /^[a-z-]+$/);
            }
        }
        if (has(value, 'preserve')) result.preserve = list(value.preserve, 32, field + '.preserve').map((item, i) => string(item, 80, field + '.preserve.' + i, /^[A-Za-z.]+$/));
        return result;
    }

    function vehicleKey(value, field) {
        if (typeof value !== 'string' || !value || value.length > 64 || /[\u0000-\u001f\u007f-\u009f<>"'&`\\]/u.test(value) ||
            value !== value.trim()) fail(field, 'identifiant de véhicule invalide');
        return value;
    }

    // Properties shared by vehicle profiles and individual vehicles. Every property is optional: an absent
    // property is unknown and is never replaced by a guessed value.
    function vehicleProperties(raw, field, trusted, extra = []) {
        const keys = ['name', 'manufacturer', 'model', 'propulsion', 'vehicleType', 'commissioningYear', 'length', 'operator', 'depot',
            'registration', 'accessibility', 'features', 'livery', 'icon', 'thumbnail', 'photo', 'properties', ...extra];
        const value = object(raw, keys, field);
        const result = {};
        for (const [key, length] of [['name', 100], ['manufacturer', 80], ['model', 80], ['operator', 100], ['depot', 100], ['registration', 20]]) {
            if (has(value, key)) result[key] = string(value[key], length, field + '.' + key);
        }
        if (has(value, 'propulsion')) {
            if (!PROPULSION.includes(value.propulsion)) fail(field + '.propulsion', 'valeur parmi ' + PROPULSION.join(', '));
            result.propulsion = value.propulsion;
        }
        if (has(value, 'vehicleType')) {
            if (!VEHICLE_TYPES.includes(value.vehicleType)) fail(field + '.vehicleType', 'valeur parmi ' + VEHICLE_TYPES.join(', '));
            result.vehicleType = value.vehicleType;
        }
        if (has(value, 'commissioningYear')) result.commissioningYear = number(value.commissioningYear, 1900, 2100, field + '.commissioningYear', true);
        if (has(value, 'length')) result.length = number(value.length, 2, 40, field + '.length');
        for (const [key, names] of [['accessibility', ACCESSIBILITY], ['features', FEATURES]]) {
            if (!has(value, key)) continue;
            const flags = object(value[key], names, field + '.' + key);
            result[key] = {};
            for (const name of names) if (has(flags, name)) result[key][name] = boolean(flags[name], field + '.' + key + '.' + name);
        }
        if (has(value, 'livery')) {
            const livery = object(value.livery, ['name', 'primaryColor', 'secondaryColor'], field + '.livery');
            result.livery = {};
            if (has(livery, 'name')) result.livery.name = string(livery.name, 60, field + '.livery.name');
            for (const key of ['primaryColor', 'secondaryColor']) {
                if (has(livery, key)) result.livery[key] = string(livery[key], 7, field + '.livery.' + key, COLOR);
            }
        }
        for (const key of ['icon', 'thumbnail']) if (has(value, key)) result[key] = image(value[key], field + '.' + key, trusted);
        if (has(value, 'photo')) {
            const photo = object(value.photo, ['url', 'author', 'license'], field + '.photo');
            result.photo = { url: image(photo.url, field + '.photo.url', trusted) };
            if (has(photo, 'author')) result.photo.author = string(photo.author, 100, field + '.photo.author');
            if (has(photo, 'license')) result.photo.license = string(photo.license, 80, field + '.photo.license');
        }
        if (has(value, 'properties')) {
            const keys = dictionary(value.properties, field + '.properties', 32);
            result.properties = Object.create(null);
            for (const key of keys) {
                if (!/^[a-z][a-zA-Z0-9_-]{0,39}$/.test(key)) fail(field + '.properties', 'nom de propriété invalide');
                const item = value.properties[key];
                if (typeof item === 'string') result.properties[key] = string(item, 200, field + '.properties.' + key);
                else if (typeof item === 'number') result.properties[key] = number(item, -1e9, 1e9, field + '.properties.' + key);
                else result.properties[key] = boolean(item, field + '.properties.' + key);
            }
        }
        return result;
    }

    function plain(value) {
        // Dictionaries are built without prototype; JSON round trips keep the documents comparable and storable.
        return JSON.parse(JSON.stringify(value));
    }

    function validateVehicles(raw, { trusted = false } = {}) {
        envelope(raw, 'vehicles');
        const root = object(raw, ['formatVersion', 'type', 'id', 'version', 'name', 'description', 'author', 'license', 'attribution',
            'networks', 'networkId', 'profiles', 'vehicles', 'compatibility'], 'MBF');
        const result = { formatVersion: FORMAT_VERSION, type: 'vehicles', id: identifier(root.id, 'id', trusted),
            version: string(root.version, 24, 'version', VERSION) };
        for (const [key, length] of Object.entries({ name: 100, description: 600, author: 100, license: 80, attribution: 300 })) {
            if (has(root, key)) result[key] = string(root[key], length, key);
        }
        if (has(root, 'networks') === has(root, 'networkId')) fail('networks', 'indiquez les réseaux concernés (networks)');
        const networks = has(root, 'networkId') ? [root.networkId] : list(root.networks, MAX_PACK_NETWORKS, 'networks');
        if (!networks.length) fail('networks', 'au moins un réseau');
        result.networks = networks.map((id, index) => identifier(id, 'networks.' + index, trusted));
        if (new Set(result.networks).size !== result.networks.length) fail('networks', 'réseau en double');
        result.profiles = Object.create(null);
        if (has(root, 'profiles')) {
            for (const key of dictionary(root.profiles, 'profiles', MAX_PROFILES)) {
                string(key, 64, 'profiles', KEY);
                result.profiles[key] = vehicleProperties(root.profiles[key], 'profiles.' + key, trusted);
            }
        }
        result.vehicles = Object.create(null);
        const aliases = new Set();
        const keys = dictionary(root.vehicles, 'vehicles', MAX_VEHICLES);
        if (!keys.length) fail('vehicles', 'au moins un véhicule');
        for (const key of keys) {
            const field = 'vehicles.' + vehicleKey(key, 'vehicles');
            const item = root.vehicles[key];
            const vehicle = vehicleProperties(item, field, trusted, ['profile', 'fleetNumber', 'aliases']);
            if (has(item, 'profile')) {
                if (typeof item.profile !== 'string' || !Object.hasOwn(result.profiles, item.profile)) fail(field + '.profile', 'profil inconnu');
                vehicle.profile = item.profile;
            }
            if (has(item, 'fleetNumber')) vehicle.fleetNumber = vehicleKey(item.fleetNumber, field + '.fleetNumber');
            if (has(item, 'aliases')) {
                vehicle.aliases = list(item.aliases, 16, field + '.aliases').map((alias, index) => vehicleKey(alias, field + '.aliases.' + index));
                for (const alias of vehicle.aliases) {
                    // An alias identifies a single vehicle: it cannot also be another vehicle's own identifier.
                    if (aliases.has(alias) || (alias !== key && Object.hasOwn(root.vehicles, alias))) fail(field + '.aliases', 'identifiant « ' + alias + ' » déjà utilisé');
                    aliases.add(alias);
                }
            }
            result.vehicles[key] = vehicle;
        }
        result.compatibility = compatibility(root.compatibility, 'compatibility', true);
        const output = plain(result);
        if (new TextEncoder().encode(JSON.stringify(output)).length > MAX_VEHICLES_FILE) fail('MBF', 'fichier de véhicules trop volumineux');
        return output;
    }

    function validatePack(raw, { trusted = false } = {}) {
        envelope(raw, 'pack');
        const root = object(raw, ['formatVersion', 'type', 'id', 'name', 'description', 'author', 'version', 'license', 'icon', 'homepage',
            'networks', 'vehicleDefinitions', 'compatibility', 'dependencies'], 'MBF');
        const result = { formatVersion: FORMAT_VERSION, type: 'pack', id: identifier(root.id, 'id', trusted),
            name: string(root.name, 100, 'name'), version: string(root.version, 24, 'version', VERSION) };
        for (const [key, length] of Object.entries({ description: 600, author: 100, license: 80 })) {
            if (has(root, key)) result[key] = string(root[key], length, key);
        }
        if (has(root, 'icon')) result.icon = image(root.icon, 'icon', trusted);
        if (has(root, 'homepage')) result.homepage = publicURL(root.homepage, 'homepage');
        const networks = list(root.networks, trusted ? MAX_OFFICIAL_PACK_NETWORKS : MAX_PACK_NETWORKS, 'networks');
        if (!networks.length) fail('networks', 'un pack contient au moins un réseau');
        result.networks = networks.map((path, index) => documentPath(path, 'networks.' + index));
        const vehicles = list(has(root, 'vehicleDefinitions') ? root.vehicleDefinitions : [], MAX_PACK_VEHICLE_FILES, 'vehicleDefinitions');
        result.vehicleDefinitions = vehicles.map((entry, index) => {
            const field = 'vehicleDefinitions.' + index;
            if (typeof entry === 'string') return documentPath(entry, field);
            // The object form associates a vehicles file with networks without modifying the network documents.
            const value = object(entry, ['path', 'networks'], field);
            const ids = list(value.networks, MAX_PACK_NETWORKS, field + '.networks').map((id, position) => identifier(id, field + '.networks.' + position, trusted));
            if (!ids.length) fail(field + '.networks', 'au moins un réseau');
            return { path: documentPath(value.path, field + '.path'), networks: ids };
        });
        const paths = [...result.networks, ...result.vehicleDefinitions.map(entry => entry.path || entry)];
        if (new Set(paths).size !== paths.length) fail('networks', 'un fichier est référencé plusieurs fois');
        if (paths.some(path => path.toLowerCase() === 'pack.mbf')) fail('networks', 'un pack ne peut pas se référencer lui-même');
        result.compatibility = compatibility(root.compatibility, 'compatibility', true);
        if (has(root, 'dependencies')) {
            result.dependencies = list(root.dependencies, 8, 'dependencies').map((item, index) => {
                const field = 'dependencies.' + index;
                const value = object(item, ['id', 'minimumVersion'], field);
                const dependency = { id: identifier(value.id, field + '.id', true) };
                if (dependency.id === result.id) fail(field, 'un pack ne peut pas dépendre de lui-même');
                if (has(value, 'minimumVersion')) dependency.minimumVersion = string(value.minimumVersion, 24, field + '.minimumVersion', VERSION);
                return dependency;
            });
            if (new Set(result.dependencies.map(item => item.id)).size !== result.dependencies.length) fail('dependencies', 'dépendance en double');
        }
        if (new TextEncoder().encode(JSON.stringify(result)).length > (trusted ? MAX_OFFICIAL_PACK_FILE : MAX_PACK_FILE)) fail('MBF', 'manifeste de pack trop volumineux');
        return result;
    }

    const validators = { network: validate, vehicles: validateVehicles, pack: validatePack };
    const limits = { network: MAX_FILE, vehicles: MAX_VEHICLES_FILE, pack: MAX_PACK_FILE };

    // Detects the type of any MBF document (v1 plugin manifests are network documents).
    function documentType(raw) {
        if (raw?.formatVersion === 1) return 'network';
        return typeof raw?.type === 'string' && Object.hasOwn(validators, raw.type) ? raw.type : null;
    }

    function validateDocument(raw, options = {}, expected) {
        const type = documentType(raw);
        if (!type) fail('type', raw?.formatVersion > FORMAT_VERSION ? 'ce fichier nécessite une version plus récente de My Bus Finder' : 'type de document MBF inconnu');
        if (expected && type !== expected) fail('type', 'document « ' + expected + ' » attendu, « ' + type + ' » reçu');
        return validators[type](raw, options);
    }

    function decodeText(text, limit) {
        if (typeof text !== 'string' || text.length > limit || new TextEncoder().encode(text).length > limit) {
            fail('MBF', 'fichier de plus de ' + Math.round(limit / 1024) + ' Kio');
        }
        try { return JSON.parse(text.replace(/^﻿/, '')); } catch { fail('MBF', 'JSON illisible'); }
    }

    function parseDocument(text, options = {}, expected) {
        const value = decodeText(text, MAX_VEHICLES_FILE);
        const type = documentType(value) || expected;
        const limit = type === 'pack' && options.trusted ? MAX_OFFICIAL_PACK_FILE : limits[type];
        if (type && text.length > limit) fail('MBF', 'fichier de plus de ' + Math.round(limit / 1024) + ' Kio');
        return validateDocument(value, options, expected);
    }

    function parse(text, options) {
        return validate(decodeText(text, MAX_FILE), options);
    }

    function feedFor(plugin, key) {
        const name = FEEDS[key];
        const realtime = plugin.feeds.gtfsRealtime;
        if (realtime[name]?.enabled) return realtime[name];
        if (realtime.combined?.enabled && realtime.combined.entities.includes(name)) return realtime.combined;
        return null;
    }

    function runtimeId(id) { return 'mbf:' + id; }
    function customId(value) { return typeof value === 'string' && value.startsWith('mbf:') && value.length <= 84 && ID.test(value.slice(4)); }
    function networkId(value) { return customId(value) || (typeof value === 'string' && /^[a-z0-9-]{1,80}$/.test(value)); }

    async function readBytes(stream, limit) {
        if (!stream) throw new Error('Réponse vide');
        const reader = stream.getReader();
        const chunks = [];
        let size = 0;
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > limit) throw new Error('Limite de taille dépassée');
                chunks.push(value);
            }
        } catch (error) {
            void reader.cancel().catch(() => {});
            throw error;
        } finally {
            reader.releaseLock();
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return bytes;
    }

    async function publicFetch(url, { signal, limit, timeout = 20000, cache = 'no-store', withTiming = false, redirect = 'error' }) {
        if (!['error', 'follow'].includes(redirect)) fail('Source', 'politique de redirection invalide');
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(abort, timeout);
        const start = withTiming ? performance.now() : null;
        try {
            const response = await fetch(publicURL(url, 'Source'), {
                mode: 'cors', credentials: 'omit', redirect, referrerPolicy: 'no-referrer',
                cache, signal: controller.signal
            });
            if (!response.ok) throw new Error('HTTP ' + response.status);
            if (response.url) publicURL(response.url, 'Destination de la source');
            if (Number(response.headers.get('content-length')) > limit) {
                void response.body?.cancel().catch(() => {});
                throw new Error('Réponse trop volumineuse');
            }
            const bytes = await readBytes(response.body, limit);
            const result = { bytes, status: response.status, contentType: response.headers.get('content-type') || '' };
            if (withTiming) {
                result.headers = response.headers;
                result.receivedAt = Date.now() / 1000;
                result.requestDuration = (performance.now() - start) / 1000;
            }
            return result;
        } catch (error) {
            if (controller.signal.aborted && !signal?.aborted) throw new Error('Délai de réponse dépassé');
            if (error instanceof TypeError) throw new Error('Source inaccessible (CORS, redirection ou connexion)');
            throw error;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
    }

    const api = { FORMAT, FORMAT_VERSION, MIME, PACK_MIME, MAX_FILE, MAX_VEHICLES_FILE, MAX_PACK_FILE, MAX_OFFICIAL_PACK_FILE, MAX_PLUGINS, MAX_PACK_NETWORKS, MAX_OFFICIAL_PACK_NETWORKS,
        MAX_PACK_VEHICLE_FILES, MAX_PROFILES, MAX_VEHICLES, DEFAULT_NETWORK, FEEDS, FEATURES, PROPULSION, VEHICLE_TYPES, DOCUMENT_PATH,
        validate, parse, validateVehicles, validatePack, validateDocument, parseDocument, documentType, compareVersions,
        feedFor, runtimeId, customId, networkId, publicURL, publicFetch, readBytes, safeId, cleanText, identifier };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else scope.NetworkPlugins = api;
})(globalThis);
