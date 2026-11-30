'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const appPath = existsSync(join(__dirname, 'shared', 'network-plugins.js'))
    ? join(__dirname, 'shared') : join(__dirname, '..', '..', 'app');
const MBF = require(join(appPath, 'network-plugins.js'));

const MODES = ['bus', 'tram', 'metro', 'train', 'ferry', 'cable', 'other'];
const REASONS = ['broken', 'incorrect', 'inappropriate', 'impersonation', 'license', 'malicious', 'spam', 'other'];
const SORTS = { recent: 'publishedAt', updated: 'updatedAt', popular: 'installs', rated: 'rating', name: 'nameKey' };
const LIMITS = {
    name: 100, networkName: 100, creator: 60, shortDescription: 240, description: 4000,
    city: 100, region: 100, license: 80, sources: 500, attribution: 300, notes: 2000, comment: 1000
};
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const LIMIT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const PRIVATE = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}|(?:api.?key|access.?token|password|secret|authorization)\s*[:=]\s*\S|\bbearer\s+[\w.-]{8,}|\b(?:AIza[\w-]{25,}|gh[pousr]_[\w]{15,}|sk-[\w-]{16,}|eyJ[\w-]{10,}\.eyJ[\w-]{10,}|AKIA[A-Z0-9]{16})\b|-----BEGIN [\w ]*PRIVATE KEY-----/iu;

class StoreError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

const reject = (message, code = 'invalid', status = 400) => { throw new StoreError(status, code, message); };
const hash = value => createHash('sha256').update(value).digest('hex');
const own = (value, key) => Object.hasOwn(value, key);
const key = (prefix, ...values) => hash(JSON.stringify([prefix, ...values]));
const id = value => {
    if (typeof value !== 'string' || !UUID.test(value)) reject('Identifiant Store invalide.');
    return value;
};
const version = value => {
    if (typeof value !== 'string' || value.length > 24 || !VERSION.test(value)) reject('Version attendue au format X.Y.Z.');
    return value;
};

function shape(value, keys) {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).some(key => !keys.includes(key))) reject('Paramètres inconnus ou invalides.');
    return value;
}

function text(value, max, label, { required = false, multiline = false, privacy = true } = {}) {
    if (value == null && !required) return '';
    if (typeof value !== 'string' || value.length > max || LIMIT_CONTROL.test(value) ||
        (!multiline && /[\r\n\t]/.test(value)) || (required && !value.trim())) {
        reject(label + ' doit contenir jusqu’à ' + max + ' caractères.');
    }
    if (privacy && PRIVATE.test(value)) reject(label + ' contient des coordonnées privées ou un secret apparent.', 'private-data');
    if (privacy) {
        for (const match of value.matchAll(/https?:\/\/[^\s<>"']+/gi)) noPrivateURL(match[0].replace(/[,.);]+$/, ''));
    }
    return value.trim();
}

function noPrivateURL(value) {
    if (!value) return '';
    let url;
    try { url = MBF.publicURL(value, 'Adresse'); }
    catch (error) { reject(error.message); }
    const parsed = new URL(url);
    let path;
    try {
        path = decodeURIComponent(parsed.pathname);
        if (/%[a-f0-9]{2}|[?#\\]|\s/u.test(path)) throw new Error();
    } catch { reject('Utilisez une URL publique directe sans paramètres ni identifiants.'); }

    if (/(^|[.])mybusfinder[.]fr$/.test(parsed.hostname) ||
        PRIVATE.test(path) ||
        /\/(?:auth|keys?|tokens?|credentials?|private|secret|passwords?|api.?keys?)(?:\/|\.|$)/i.test(path) ||
        path.split('/').some(segment => /^(?=[\w-]{30,}$)(?=.*\d)(?=.*[a-z])(?=.*[A-Z])[\w-]+$/.test(segment))) {
        reject('Cette URL ressemble à une ressource privée ou contient un jeton.', 'private-data');
    }
    return url;
}

function manifest(raw) {
    try {
        if (typeof raw !== 'object' || raw === null || Buffer.byteLength(JSON.stringify(raw)) > MBF.MAX_FILE) {
            reject('La configuration MBF dépasse 16 Kio.');
        }
        return MBF.validate(raw);
    } catch (error) {
        reject(error.message, 'manifest');
    }
}

function publication(raw, requireFields) {
    shape(raw, ['name', 'networkName', 'creator', 'shortDescription', 'description', 'city', 'region',
        'country', 'modes', 'keywords', 'license', 'sources', 'attribution', 'dataLicense', 'notes', 'logo', 'version']);
    const required = ['name', 'networkName', 'creator', 'shortDescription', 'description', 'country', 'license', 'sources'];
    const data = {};
    for (const [field, max] of Object.entries(LIMITS)) {
        if (field === 'comment') continue;
        data[field] = text(raw[field], max, field, {
            required: requireFields && required.includes(field),
            multiline: ['description', 'notes', 'sources'].includes(field)
        });
    }
    data.country = text(raw.country, 2, 'Pays', { required: requireFields }).toUpperCase();
    if (data.country && !/^[A-Z]{2}$/.test(data.country)) reject('Indiquez le pays avec un code ISO à deux lettres.');
    data.modes = uniqueList(raw.modes, MODES.length, value => MODES.includes(value), 'Modes de transport');
    if (requireFields && !data.modes.length) reject('Sélectionnez un type de transport.');
    data.keywords = uniqueList(raw.keywords, 10, value => typeof value === 'string', 'Mots-clés')
        .map(value => text(value, 30, 'Mot-clé', { required: true }));
    data.version = requireFields || raw.version ? version(raw.version) : '';
    data.logo = raw.logo ? noPrivateURL(raw.logo) : '';
    data.dataLicense = raw.dataLicense ? noPrivateURL(raw.dataLicense) : '';
    return data;
}

function uniqueList(value, max, check, label) {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > max || value.some(entry => !check(entry))) reject(label + ' invalides.');
    return [...new Set(value)];
}

function publicManifest(raw, data) {
    const original = manifest(raw);
    const copy = {
        ...original, pluginVersion: data.version,
        metadata: { name: data.name, description: data.shortDescription, author: data.creator, license: data.license },
        network: { ...original.network }
    };
    for (const [field, value] of Object.entries({ city: data.city, region: data.region, country: data.country, logo: data.logo })) {
        if (value) copy.network[field] = value;
        else delete copy.network[field];
    }
    if (data.attribution) copy.metadata.attribution = data.attribution;
    if (data.dataLicense) copy.metadata.dataLicense = data.dataLicense;
    copy.feeds.gtfs.url = noPrivateURL(copy.feeds.gtfs.url);
    for (const [field, feed] of Object.entries(copy.feeds.gtfsRealtime)) {
        if (feed.enabled) feed.url = noPrivateURL(feed.url);
        else delete copy.feeds.gtfsRealtime[field];
    }
    for (const value of [...Object.values(copy.options), copy.network.shortName ?? '']) {
        if (typeof value === 'string') text(value, 100, 'Préfixe ou nom de réseau');
    }
    text(copy.id, 80, 'Identifiant MBF');
    return manifest(copy);
}

function canonical(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(canonical);
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

function sameConfiguration(a, b) {
    try {
        const configuration = raw => {
            const value = manifest(raw);
            const { map, defaultColor, defaultTextColor, routeColor, timezone, language } = value.network;
            const rt = Object.fromEntries(Object.entries(value.feeds.gtfsRealtime).filter(([, feed]) => feed.enabled));
            return JSON.stringify(canonical({
                network: { map, defaultColor, defaultTextColor, routeColor, timezone, language },
                feeds: { ...value.feeds, gtfsRealtime: rt }, options: value.options
            }));
        };
        return configuration(a) === configuration(b);
    } catch { return false; }
}

const installationId = storeId => 'store.' + id(storeId).replace(/-/g, '.');
function installedDocument(snapshot, plugin, provenance) {
    const current = snapshot.exists ? snapshot.data() : null;
    return {
        manifest: { ...plugin, id: current?.manifest.id || installationId(provenance.id) },
        instance: current?.instance || randomUUID(), revision: (current?.revision || 0) + 1,
        enabled: current?.enabled ?? false, preferences: current?.preferences || {},
        store: provenance
    };
}

function compareVersions(a, b) {
    const left = a.split('.').map(Number), right = b.split('.').map(Number);
    return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

const normalize = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const words = value => normalize(value).match(/[\p{L}\p{N}]+/gu) || [];

const countryNames = ['fr', 'en', 'it', 'ar'].map(locale => new Intl.DisplayNames(locale, { type: 'region' }));
function searchKeys(data) {
    const countries = data.country ? countryNames.map(names => names.of(data.country)) : [];
    const fields = [data.name, data.networkName, data.city, data.region, data.country, data.creator, ...countries, ...data.keywords];
    const tokens = [...new Set(fields.flatMap(words))].slice(0, 100);
    return [...new Set(tokens.flatMap(token => {
        const letters = Array.from(token).slice(0, 28);
        return letters.map((_, index) => letters.slice(0, index + 1).join(''));
    }))];
}

const regionKey = value => words(value).join(' ');
const facet = (country, region, mode, live) => [country, region, mode, live].join('|');
function facets(data, realtime) {
    const keys = [];
    for (const country of ['', data.country]) {
        for (const region of new Set(['', regionKey(data.region)])) {
            for (const mode of ['', ...data.modes]) {
                for (const live of ['', realtime ? 'yes' : 'no']) keys.push(facet(country, region, mode, live));
            }
        }
    }
    return keys;
}

function sortKey(name) {
    return words(name).join(' ').slice(0, 120);
}

const rankedRating = (sum, count) => count ? Math.round(sum * 1000 / count) / 1000 : 0;
const publicState = data => data?.state === 'published';
const readable = data => data && (data.state === 'published' || data.state === 'unlisted');
const blocked = data => data && (data.state === 'suspended' || data.securityHold === true);

module.exports = {
    appPath, MBF, MODES, REASONS, SORTS, LIMITS, StoreError, reject, hash, key, id, version, shape, text,
    manifest, publication, publicManifest, sameConfiguration, installationId, installedDocument, canonical,
    compareVersions, words, searchKeys, regionKey, facet, facets, sortKey, rankedRating, publicState, readable, blocked
};
