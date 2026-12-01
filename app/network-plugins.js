(function (scope) {
    'use strict';

    const FORMAT = 'MyBusFinderNetworkPlugin';
    const MIME = 'application/vnd.mybusfinder.network+json';
    const MAX_FILE = 16384;
    const MAX_PLUGINS = 20;
    const FEEDS = { vehpos: 'vehiclePositions', tripupdate: 'tripUpdates', servicealerts: 'serviceAlerts' };
    const ID = /^(?:[a-z][a-z0-9-]{0,22}[a-z0-9]|[a-z])(?:\.[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?)+$/;
    const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
    const COLOR = /^#[a-f0-9]{6}$/i;
    const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
    const LOCAL = /\.(?:localhost|local|localdomain|lan|internal|home|corp|arpa|test|invalid|onion|example)$/;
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

    function string(value, max, field, pattern) {
        if (typeof value !== 'string' || value.length > max || !value.trim() ||
            /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
            (pattern && !pattern.test(value))) fail(field, 'texte invalide (maximum ' + max + ' caractères)');
        return value.trim();
    }

    function number(value, min, max, field, integer = false) {
        if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
            fail(field, 'valeur attendue entre ' + min + ' et ' + max);
        }
        return value;
    }

    function publicURL(value, field) {
        const source = string(value, 400, field);
        let url;
        try { url = new URL(source); } catch { fail(field, 'URL HTTPS absolue attendue'); }
        if (!/^https:\/\/[a-z0-9.-]+(?:[/?]|$)/i.test(source) || /[\\#\s]/u.test(source) ||
            url.protocol !== 'https:' || url.username || url.password || url.port ||
            !HOST.test(url.hostname) || LOCAL.test(url.hostname) ||
            /^(?:localhost|metadata|instance-data)(?:\.|$)/.test(url.hostname) ||
            (scope.location?.origin === url.origin && field !== 'metadata.website' && field !== 'metadata.dataLicense')) {
            fail(field, 'utilisez une URL HTTPS publique, sans port, identifiants ni fragment');
        }
        return url.href;
    }

    function validate(raw) {
        const root = object(raw, ['format', 'formatVersion', 'pluginVersion', 'id', 'metadata', 'network', 'feeds', 'compatibility', 'options'], 'MBF');
        if (root.format !== FORMAT) fail('format', 'signature MBF attendue');
        if (root.formatVersion !== 1) fail('formatVersion', 'cette version du format MBF est incompatible');
        const id = string(root.id, 80, 'id', ID);
        const pluginVersion = string(root.pluginVersion, 24, 'pluginVersion', VERSION);
        const metadata = object(root.metadata, ['name', 'description', 'author', 'license', 'website', 'attribution', 'dataLicense'], 'metadata');
        const network = object(root.network, ['shortName', 'city', 'region', 'country', 'timezone', 'language', 'defaultColor', 'defaultTextColor', 'routeColor', 'logo', 'map'], 'network');
        const feeds = object(root.feeds, ['gtfs', 'gtfsRealtime'], 'feeds');
        const gtfs = object(feeds.gtfs, ['url', 'refreshInterval', 'encoding'], 'feeds.gtfs');
        const realtime = object(has(feeds, 'gtfsRealtime') ? feeds.gtfsRealtime : {}, [...Object.values(FEEDS), 'combined'], 'feeds.gtfsRealtime');
        const compatibility = object(has(root, 'compatibility') ? root.compatibility : {}, ['minimumPluginFormatVersion'], 'compatibility');
        const options = object(has(root, 'options') ? root.options : {}, ['positionPrediction', 'routeShapes', 'preferGtfsColors', 'tripIdPrefix', 'routeIdPrefix', 'stopIdPrefix', 'vehicleIdPrefix'], 'options');
        if (has(compatibility, 'minimumPluginFormatVersion') && compatibility.minimumPluginFormatVersion !== 1) fail('compatibility', 'version minimale incompatible');
        const result = { format: FORMAT, formatVersion: 1, pluginVersion, id,
            metadata: { name: string(metadata.name, 100, 'metadata.name') },
            network: { defaultColor: '#2563EB', defaultTextColor: '#FFFFFF' },
            feeds: { gtfs: { url: publicURL(gtfs.url, 'feeds.gtfs.url'), refreshInterval: 3600, encoding: 'utf-8' }, gtfsRealtime: {} },
            compatibility: { minimumPluginFormatVersion: 1 }, options: {} };
        for (const [key, length] of Object.entries({ description: 600, author: 100, license: 80, attribution: 300 })) {
            if (has(metadata, key)) result.metadata[key] = string(metadata[key], length, 'metadata.' + key);
        }
        for (const key of ['website', 'dataLicense']) {
            if (has(metadata, key)) result.metadata[key] = publicURL(metadata[key], 'metadata.' + key);
        }
        for (const [key, length, pattern] of [['shortName', 20], ['city', 100], ['region', 100], ['country', 2, /^[A-Z]{2}$/], ['language', 20, /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/]]) {
            if (has(network, key)) result.network[key] = string(network[key], length, 'network.' + key, pattern);
        }
        if (has(network, 'timezone')) {
            const zone = string(network.timezone, 64, 'network.timezone', /^[A-Za-z0-9_+/-]+$/);
            try { new Intl.DateTimeFormat('fr', { timeZone: zone }); } catch { fail('network.timezone', 'fuseau IANA inconnu'); }
            result.network.timezone = zone;
        }
        for (const key of ['defaultColor', 'defaultTextColor', 'routeColor']) {
            if (has(network, key)) result.network[key] = string(network[key], 7, 'network.' + key, COLOR).toUpperCase();
        }
        if (has(network, 'logo')) result.network.logo = publicURL(network.logo, 'network.logo');
        if (has(network, 'map')) {
            const map = object(network.map, ['latitude', 'longitude', 'zoom'], 'network.map');
            result.network.map = {
                latitude: number(map.latitude, -85, 85, 'network.map.latitude'),
                longitude: number(map.longitude, -180, 180, 'network.map.longitude'),
                zoom: has(map, 'zoom') ? number(map.zoom, 6, 19, 'network.map.zoom', true) : 12
            };
        }
        if (has(gtfs, 'refreshInterval')) result.feeds.gtfs.refreshInterval = number(gtfs.refreshInterval, 1800, 86400, 'feeds.gtfs.refreshInterval', true);
        if (has(gtfs, 'encoding')) result.feeds.gtfs.encoding = string(gtfs.encoding, 12, 'feeds.gtfs.encoding', /^(utf-8|windows-1252)$/);
        for (const [key, value] of Object.entries(realtime)) {
            const path = 'feeds.gtfsRealtime.' + key;
            const feed = object(value, ['enabled', 'url', 'refreshInterval', 'entities'], path);
            if (has(feed, 'enabled') && typeof feed.enabled !== 'boolean') fail(path, 'enabled doit être un booléen');
            const enabled = feed.enabled !== false;
            const normalized = { enabled, refreshInterval: has(feed, 'refreshInterval')
                ? number(feed.refreshInterval, 15, 300, path + '.refreshInterval', true) : key === 'serviceAlerts' ? 60 : 30 };
            if (enabled || has(feed, 'url')) normalized.url = publicURL(feed.url, path + '.url');
            if (key === 'combined') {
                if (!Array.isArray(feed.entities) || feed.entities.length < 1 || feed.entities.length > 3 ||
                    new Set(feed.entities).size !== feed.entities.length ||
                    !feed.entities.every(entity => Object.values(FEEDS).includes(entity))) fail(path, 'choisissez les types d’entités du flux combiné');
                normalized.entities = Object.values(FEEDS).filter(entity => feed.entities.includes(entity));
            } else if (has(feed, 'entities')) fail(path, 'entities est réservé au flux combiné');
            result.feeds.gtfsRealtime[key] = normalized;
        }
        for (const [key, value] of Object.entries(options)) {
            if (key.endsWith('Prefix')) result.options[key] = string(value, 32, 'options.' + key, /^[A-Za-z0-9:._-]+$/);
            else {
                if (typeof value !== 'boolean') fail('options.' + key, 'booléen attendu');
                result.options[key] = value;
            }
        }
        if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_FILE) fail('MBF', 'manifeste trop volumineux');
        return result;
    }

    function parse(text) {
        if (typeof text !== 'string' || text.length > MAX_FILE || new TextEncoder().encode(text).length > MAX_FILE) fail('MBF', 'fichier de plus de 16 Kio');
        let value;
        try { value = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { fail('MBF', 'JSON illisible'); }
        return validate(value);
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

    const api = { FORMAT, MIME, MAX_FILE, MAX_PLUGINS, FEEDS, validate, parse, feedFor, runtimeId, customId, networkId, publicURL, publicFetch, readBytes, safeId, cleanText };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else scope.NetworkPlugins = api;
})(globalThis);
