(function (scope) {
    'use strict';

    // Central manager of the MBF packs. The official pack and the community packs go through the same loader and
    // the same validators; only the trusted registry below decides whether a pack is official, never a property
    // written in a document.
    const P = scope.NetworkPlugins || require('./network-plugins.js');
    const OFFICIAL = Object.freeze([Object.freeze({
        id: 'mybusfinder.base', base: 'networks/', manifest: 'pack.mbf', bundle: 'pack.php', icon: '../src/logo.png',
        defaultNetwork: P.DEFAULT_NETWORK
    })]);
    const SNAPSHOT_KEY = 'mbfOfficialPacksV2';
    const MAX_ARCHIVE = 2 * 1024 * 1024;
    const MAX_ARCHIVE_ENTRIES = 160;
    const MAX_EXPANDED = 6 * 1024 * 1024;
    const MAX_BUNDLE = 900 * 1024;
    const MAX_PACKS = 10;
    const MAX_CACHED_VEHICLE_FILES = 8;
    const REQUEST_TIMEOUT = 8000;
    // A first start waits for the single-request bundle; past this delay the documents are also requested one by one
    // and the first complete answer wins (the server can occasionally stall for several seconds).
    const BUNDLE_HEDGE = 1500;
    const FEATURE_PARAMS = { electric: 'isElectric', hybrid: 'isHybrid', naturalGas: 'isGnv', usbChargers: 'isUsbPlugs',
        airConditioning: 'isAirConditioned', heating: 'isHeatingUnit' };
    // The local copy of the official pack is used for the critical path only by the version that wrote it.
    const SCRIPT_VERSION = (() => {
        try { return new URL(scope.document.currentScript.src).search; } catch { return ''; }
    })();
    const snapshotVersion = () => (scope.BUILD_VERSION || '') + SCRIPT_VERSION;

    const official = id => OFFICIAL.find(pack => pack.id === id) || null;
    const isOfficialPack = id => !!official(id);

    // Short stable fingerprint (FNV-1a) used to detect a changed document.
    function fingerprint(value) {
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        let hash = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
        return (hash >>> 0).toString(36) + text.length.toString(36);
    }

    // ---------------------------------------------------------------- Official packs (served with the app)

    async function readText(url, { signal, cache = 'default', limit, fetchImpl = scope.fetch, timeout = REQUEST_TIMEOUT, priority = 'auto' }) {
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(abort, timeout);
        try {
            const response = await fetchImpl(url, { cache, signal: controller.signal, credentials: 'same-origin', priority });
            if (!response.ok) throw new Error('HTTP ' + response.status);
            if (Number(response.headers?.get?.('content-length')) > limit) throw new Error('Fichier trop volumineux');
            if (!response.body) {
                const text = await response.text();
                if (text.length > limit) throw new Error('Fichier trop volumineux');
                return text;
            }
            return new TextDecoder('utf-8', { fatal: true }).decode(await P.readBytes(response.body, limit));
        } catch (error) {
            if (controller.signal.aborted && !signal?.aborted) throw new Error('Délai de réponse dépassé');
            throw error;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
    }

    async function pool(items, limit, worker) {
        const results = new Array(items.length);
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
            while (next < items.length) {
                const index = next++;
                results[index] = await worker(items[index], index);
            }
        }));
        return results;
    }

    // The bundle (`pack.php`) returns the manifest and the network documents in one response; null when it is not
    // available (static hosting, error), the documents are then read one by one.
    async function readOfficialBundle(registry, options) {
        if (!registry.bundle) return null;
        try {
            const value = JSON.parse(await readText(registry.base + registry.bundle, { ...options, limit: 512 * 1024 }));
            return value && typeof value.pack === 'object' && value.documents && typeof value.documents === 'object' ? value : null;
        } catch (error) {
            if (options.signal?.aborted) throw error;
            return null;
        }
    }

    async function readSeparately(registry, options) {
        const manifest = P.parseDocument(await readText(registry.base + registry.manifest, { ...options, limit: P.MAX_PACK_FILE }), { trusted: true }, 'pack');
        const documents = {};
        // HTTP/2 multiplexes these small requests on one connection: no artificial batching.
        await pool(manifest.networks, 24, async path => {
            try { documents[path] = JSON.parse(await readText(registry.base + path, { ...options, limit: P.MAX_FILE })); }
            catch (error) {
                if (options.signal?.aborted) throw error;
                documents[path] = error;
            }
        });
        return { pack: manifest, documents };
    }

    function fetchOfficial(registry, options) {
        let separate;
        const separately = () => (separate ||= readSeparately(registry, options));
        return new Promise((resolve, reject) => {
            let done = false;
            const finish = (settle, value) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                settle(value);
            };
            // The bundle normally answers first; a stalled bundle never delays the start by more than the hedge. A
            // background revalidation has no hurry and never multiplies its requests.
            const timer = options.background ? null : setTimeout(() => separately().then(value => finish(resolve, value), error => finish(reject, error)), BUNDLE_HEDGE);
            readOfficialBundle(registry, options).then(value => value || separately())
                .then(value => finish(resolve, value), error => finish(reject, error));
        });
    }

    async function loadOfficialPack(registry, options) {
        const { pack, documents } = await fetchOfficial(registry, options);
        const manifest = P.validatePack(pack, { trusted: true });
        if (manifest.id !== registry.id) throw new Error('Identifiant du pack officiel inattendu');
        const problems = [];
        const ids = new Set();
        const networks = await Promise.all(manifest.networks.map(async path => {
            try {
                let raw = Object.hasOwn(documents, path) ? documents[path] : undefined;
                // A document missing from the bundle is requested on its own (and its error reported).
                if (raw === undefined) raw = JSON.parse(await readText(registry.base + path, { ...options, limit: P.MAX_FILE }));
                if (raw instanceof Error) throw raw;
                const document = P.validateDocument(raw, { trusted: true }, 'network');
                // Official networks are served by their own server-side proxy directory, named after the network.
                if (path !== document.id + '/network.mbf') throw new Error('le fichier doit se trouver dans ' + document.id + '/network.mbf');
                if (ids.has(document.id)) throw new Error('identifiant « ' + document.id + ' » en double');
                ids.add(document.id);
                return { path, document };
            } catch (error) {
                if (options.signal?.aborted) throw error;
                problems.push({ path, message: error instanceof SyntaxError ? 'JSON illisible' : error.message });
                return null;
            }
        }));
        return { id: manifest.id, official: true, base: registry.base, icon: registry.icon, defaultNetwork: registry.defaultNetwork,
            manifest, networks: networks.filter(Boolean), problems };
    }

    async function fetchPacks(storage, options) {
        const packs = [], failures = [];
        for (const registry of OFFICIAL) {
            try { packs.push(await loadOfficialPack(registry, options)); }
            catch (error) {
                if (options.signal?.aborted) throw error;
                failures.push({ registry, error });
            }
        }
        if (!failures.length) writeSnapshot(storage, packs);
        return { packs, failures };
    }

    function order(packs) {
        return packs.sort((a, b) => OFFICIAL.findIndex(item => item.id === a.id) - OFFICIAL.findIndex(item => item.id === b.id));
    }

    // Loads the packs shipped with the application. A pack (or a single network) that cannot be read never prevents
    // the other ones from loading; the last valid copy serves a start without connection.
    // With `preferSnapshot`, the last valid copy is used at once (no request on the start path) and `refresh()`
    // revalidates it in the background, at low priority: it resolves with the fresh packs and whether they differ
    // from the copy (the caller then replaces the changed networks).
    async function loadOfficial({ storage = scope.localStorage, signal, fetchImpl, preferSnapshot = false } = {}) {
        const options = { signal, fetchImpl };
        const snapshot = readSnapshot(storage);
        if (preferSnapshot && snapshot && OFFICIAL.every(registry => snapshot.packs.some(pack => pack.id === registry.id))) {
            try {
                const packs = order(OFFICIAL.map(registry => revive(snapshot.packs.find(pack => pack.id === registry.id), registry, false)));
                const before = fingerprint(snapshot.packs);
                const refresh = async () => {
                    const { packs: fresh, failures } = await fetchPacks(storage, { ...options, background: true, priority: 'low' });
                    if (failures.length) return { packs, changed: false };
                    return { packs: order(fresh), changed: fingerprint(readSnapshot(storage)?.packs || []) !== before };
                };
                return { packs, fromSnapshot: true, refresh };
            } catch { /* An unreadable copy is ignored: the packs are requested below. */ }
        }
        const { packs, failures } = await fetchPacks(storage, options);
        let fromSnapshot = false;
        for (const { registry, error } of failures) {
            const saved = snapshot?.packs.find(pack => pack.id === registry.id);
            let revived = null;
            try { revived = saved && revive(saved, registry, true); } catch { /* Unreadable copy. */ }
            if (!revived) {
                packs.push({ id: registry.id, official: true, base: registry.base, icon: registry.icon, defaultNetwork: registry.defaultNetwork,
                    manifest: null, networks: [], problems: [{ path: registry.manifest, message: error.message }] });
                continue;
            }
            fromSnapshot = true;
            packs.push(revived);
        }
        return { packs: order(packs), fromSnapshot };
    }

    function readSnapshot(storage) {
        try {
            const value = JSON.parse(storage?.getItem(SNAPSHOT_KEY) || 'null');
            return Array.isArray(value?.packs) ? value : null;
        } catch { return null; }
    }

    function writeSnapshot(storage, packs) {
        try {
            const value = JSON.stringify({ version: snapshotVersion(), packs: packs.map(pack => ({ id: pack.id, manifest: pack.manifest,
                networks: pack.networks.map(({ path, document }) => ({ path, document })) })) });
            if (storage?.getItem(SNAPSHOT_KEY) !== value) storage?.setItem(SNAPSHOT_KEY, value);
        } catch { /* Storage quota: the snapshot is only a fallback. */ }
    }

    // A snapshot is revalidated like any other data before use.
    function revive(saved, registry, stale) {
        const manifest = P.validatePack(saved.manifest, { trusted: true });
        const networks = [], problems = [];
        for (const item of saved.networks) {
            try { networks.push({ path: item.path, document: P.validate(item.document, { trusted: true }) }); }
            catch (error) { problems.push({ path: item.path, message: error.message }); }
        }
        return { id: registry.id, official: true, base: registry.base, icon: registry.icon, defaultNetwork: registry.defaultNetwork,
            manifest, networks, problems, stale };
    }

    // ---------------------------------------------------------------- Community bundles

    function sizeOf(value) { return new TextEncoder().encode(JSON.stringify(value)).length; }

    // Validates a complete community pack: the manifest and every referenced document. Nothing is kept when one
    // part is invalid, so an installation never contains half a pack.
    function validateBundle({ manifest, documents }) {
        const pack = P.validatePack(manifest);
        if (isOfficialPack(pack.id)) throw new Error('id - ce pack est réservé à My Bus Finder');
        const source = documents instanceof Map ? Object.fromEntries(documents) : documents || {};
        const result = Object.create(null);
        const ids = new Set();
        for (const path of pack.networks) {
            if (!Object.hasOwn(source, path)) throw new Error(path + ' - fichier manquant dans le pack');
            let document;
            try { document = P.validateDocument(source[path], {}, 'network'); }
            catch (error) { throw new Error(path + ' - ' + error.message); }
            if (ids.has(document.id)) throw new Error(path + ' - réseau « ' + document.id + ' » en double dans le pack');
            ids.add(document.id);
            result[path] = document;
        }
        const vehiclePaths = new Set(pack.vehicleDefinitions.map(entry => entry.path || entry));
        for (const document of Object.values(result)) {
            for (const path of document.vehicleDefinitions || []) {
                if (!vehiclePaths.has(path)) throw new Error(path + ' - fichier de véhicules non déclaré dans le manifeste du pack');
            }
        }
        for (const entry of pack.vehicleDefinitions) {
            const path = entry.path || entry;
            if (!Object.hasOwn(source, path)) throw new Error(path + ' - fichier manquant dans le pack');
            let document;
            try { document = P.validateDocument(source[path], {}, 'vehicles'); }
            catch (error) { throw new Error(path + ' - ' + error.message); }
            const unknown = document.networks.filter(id => !ids.has(id));
            if (unknown.length) throw new Error(path + ' - réseau inconnu dans ce pack : ' + unknown.join(', '));
            for (const id of entry.networks || []) {
                if (!document.networks.includes(id)) throw new Error(path + ' - ne décrit pas le réseau « ' + id + ' »');
            }
            result[path] = document;
        }
        const bundle = { manifest: pack, documents: result };
        if (sizeOf(bundle) > MAX_BUNDLE) throw new Error('Pack trop volumineux (' + Math.round(MAX_BUNDLE / 1024) + ' Kio au maximum)');
        return bundle;
    }

    function bundleNetworks(bundle) {
        return bundle.manifest.networks.map(path => bundle.documents[path]);
    }

    // Detects what an installation or an update would change before anything is written.
    function analyze(candidate, { packs = [], individual = [], officialIds = [] } = {}) {
        const bundle = validateBundle(candidate);
        const manifest = bundle.manifest;
        const networks = bundleNetworks(bundle);
        const previous = packs.find(pack => pack.manifest.id === manifest.id) || null;
        const conflicts = [];
        for (const network of networks) {
            const runtime = P.runtimeId(network.id);
            const record = individual.find(item => P.runtimeId(item.plugin.id) === runtime);
            if (record) conflicts.push({ id: network.id, name: network.metadata.name, with: 'Réseau individuel « ' + record.plugin.metadata.name + ' »' });
            for (const pack of packs) {
                if (pack === previous) continue;
                const other = pack.networks.find(item => item.id === network.id);
                if (other) conflicts.push({ id: network.id, name: network.metadata.name, with: 'Pack « ' + pack.manifest.name + ' »' });
            }
            if (officialIds.includes(network.id)) {
                // The namespaces differ ("mbf:" prefix) so nothing collides, but users are told about look-alikes.
                conflicts.push({ id: network.id, name: network.metadata.name, with: 'Réseau officiel du même identifiant', harmless: true });
            }
        }
        const installedIds = new Set(packs.map(pack => pack.manifest.id));
        const versions = new Map([...packs.map(pack => [pack.manifest.id, pack.manifest.version]),
            ...OFFICIAL.map(pack => [pack.id, null])]);
        const missing = (manifest.dependencies || []).filter(dependency => !versions.has(dependency.id) ||
            (dependency.minimumVersion && versions.get(dependency.id) && P.compareVersions(versions.get(dependency.id), dependency.minimumVersion) < 0));
        const graph = new Map(packs.filter(pack => pack !== previous).map(pack => [pack.manifest.id, (pack.manifest.dependencies || []).map(item => item.id)]));
        graph.set(manifest.id, (manifest.dependencies || []).map(item => item.id));
        const cycle = findCycle(graph);
        const before = new Set(previous ? previous.networks.map(network => network.id) : []);
        const after = new Set(networks.map(network => network.id));
        return {
            bundle, manifest, networks, previous, conflicts,
            blocking: conflicts.filter(conflict => !conflict.harmless),
            missingDependencies: missing, cycle,
            update: previous ? { from: previous.manifest.version, to: manifest.version,
                newer: P.compareVersions(manifest.version, previous.manifest.version) > 0,
                added: [...after].filter(id => !before.has(id)), removed: [...before].filter(id => !after.has(id)) } : null,
            installedPacks: installedIds.size
        };
    }

    function findCycle(graph) {
        const state = new Map();
        const path = [];
        function visit(node) {
            if (state.get(node) === 1) return path.slice(path.indexOf(node)).concat(node);
            if (state.get(node) === 2 || !graph.has(node)) return null;
            state.set(node, 1);
            path.push(node);
            for (const next of graph.get(node)) {
                const found = visit(next);
                if (found) return found;
            }
            path.pop();
            state.set(node, 2);
            return null;
        }
        for (const node of graph.keys()) {
            const found = visit(node);
            if (found) return found;
        }
        return null;
    }

    // ---------------------------------------------------------------- Archives (.mbfpack)

    const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
        for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
        return i;
    });
    function crc32(bytes) {
        let crc = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
        return (crc ^ 0xffffffff) >>> 0;
    }

    function archiveError() { return new Error('Archive .mbfpack invalide ou non prise en charge'); }

    async function inflate(data, size) {
        if (typeof DecompressionStream !== 'function') throw new Error('Ce navigateur ne sait pas lire les archives compressées');
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        const bytes = await P.readBytes(stream, size);
        if (bytes.length !== size) throw archiveError();
        return bytes;
    }

    // Reads a ZIP archive defensively: bounded size and entry count, declared and actual sizes, CRC, no encryption,
    // no traversal (paths are checked against the document path grammar), no duplicate names.
    async function readArchive(input) {
        const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
        if (bytes.length > MAX_ARCHIVE) throw new Error('Archive de plus de ' + MAX_ARCHIVE / 1024 / 1024 + ' Mio');
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const u16 = offset => view.getUint16(offset, true);
        const u32 = offset => view.getUint32(offset, true);
        let end = bytes.length - 22;
        while (end >= Math.max(0, bytes.length - 65557)) {
            if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
            end--;
        }
        if (end < Math.max(0, bytes.length - 65557) || u16(end + 4) || u16(end + 6)) throw archiveError();
        const count = u16(end + 10);
        const directory = u32(end + 16);
        if (!count || count > MAX_ARCHIVE_ENTRIES || count !== u16(end + 8) || directory + u32(end + 12) !== end) throw archiveError();
        const files = new Map();
        const ignored = [];
        let offset = directory, expanded = 0;
        const decoder = new TextDecoder('utf-8', { fatal: true });
        for (let i = 0; i < count; i++) {
            if (offset + 46 > end || u32(offset) !== 0x02014b50 || u16(offset + 34)) throw archiveError();
            const flags = u16(offset + 8), method = u16(offset + 10), crc = u32(offset + 16);
            const compressed = u32(offset + 20), size = u32(offset + 24), length = u16(offset + 28);
            const local = u32(offset + 42);
            let name;
            try { name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + length)); } catch { throw archiveError(); }
            offset += 46 + length + u16(offset + 30) + u16(offset + 32);
            if (offset > end) throw archiveError();
            if (name.endsWith('/') || name.startsWith('__MACOSX/') || /(^|\/)\.[^/]*$/.test(name)) continue;
            if (!/\.mbf$/i.test(name)) { ignored.push(name); continue; }
            if (name.split('/').some(part => !part || part === '..' || part === '.') || name.includes('\\') || files.has(name)) throw archiveError();
            expanded += size;
            if (size > P.MAX_VEHICLES_FILE || expanded > MAX_EXPANDED || (flags & 0x41) || ![0, 8].includes(method)) throw archiveError();
            if (local + 30 > directory || u32(local) !== 0x04034b50 || u16(local + 8) !== method || u16(local + 26) !== length) throw archiveError();
            const start = local + 30 + length + u16(local + 28);
            if (start + compressed > directory) throw archiveError();
            const data = bytes.subarray(start, start + compressed);
            const content = method === 0 ? (compressed === size ? data : null) : await inflate(data, size);
            if (!content || crc32(content) !== crc) throw archiveError();
            try { files.set(name, decoder.decode(content)); } catch { throw new Error(name + ' - encodage UTF-8 attendu'); }
        }
        if (offset !== end) throw archiveError();
        return { files, ignored };
    }

    function writeArchive(entries) {
        const encoder = new TextEncoder();
        const locals = [], centrals = [];
        let offset = 0;
        for (const [name, text] of entries) {
            const path = encoder.encode(name);
            const data = encoder.encode(text);
            const crc = crc32(data);
            const header = new DataView(new ArrayBuffer(30));
            // Stored entries (method 0), UTF-8 names (flag 0x0800), fixed DOS date 1980-01-01 for reproducible files.
            header.setUint32(0, 0x04034b50, true);
            header.setUint16(4, 20, true);
            header.setUint16(6, 0x0800, true);
            header.setUint16(12, 0x21, true);
            header.setUint32(14, crc, true);
            header.setUint32(18, data.length, true);
            header.setUint32(22, data.length, true);
            header.setUint16(26, path.length, true);
            locals.push(new Uint8Array(header.buffer), path, data);
            const central = new DataView(new ArrayBuffer(46));
            central.setUint32(0, 0x02014b50, true);
            central.setUint16(4, 20, true);
            central.setUint16(6, 20, true);
            central.setUint16(8, 0x0800, true);
            central.setUint16(14, 0x21, true);
            central.setUint32(16, crc, true);
            central.setUint32(20, data.length, true);
            central.setUint32(24, data.length, true);
            central.setUint16(28, path.length, true);
            central.setUint32(42, offset, true);
            centrals.push(new Uint8Array(central.buffer), path);
            offset += 30 + path.length + data.length;
        }
        const size = centrals.reduce((total, part) => total + part.length, 0);
        const tail = new DataView(new ArrayBuffer(22));
        tail.setUint32(0, 0x06054b50, true);
        tail.setUint16(8, entries.length, true);
        tail.setUint16(10, entries.length, true);
        tail.setUint32(12, size, true);
        tail.setUint32(16, offset, true);
        return new Blob([...locals, ...centrals, new Uint8Array(tail.buffer)], { type: P.PACK_MIME });
    }

    function serialize(document) { return JSON.stringify(document, null, 2) + '\n'; }

    function exportArchive(bundle) {
        const valid = validateBundle(bundle);
        const entries = [['pack.mbf', serialize(valid.manifest)]];
        for (const path of [...valid.manifest.networks, ...valid.manifest.vehicleDefinitions.map(entry => entry.path || entry)]) {
            entries.push([path, serialize(valid.documents[path])]);
        }
        return writeArchive(entries);
    }

    function parseJSON(name, text) {
        if (text.length > P.MAX_VEHICLES_FILE) throw new Error(name + ' - fichier trop volumineux');
        try { return JSON.parse(text.replace(/^﻿/, '')); } catch { throw new Error(name + ' - JSON illisible'); }
    }

    // Builds a bundle from the files of a pack: an archive, or the pack.mbf file selected together with the files
    // it references (a folder or several files). Paths are matched exactly, then by unique file name.
    function bundleFromTexts(texts) {
        const parsed = [...texts].map(([name, text]) => [name, parseJSON(name, text)]);
        const packs = parsed.filter(([, value]) => P.documentType(value) === 'pack');
        if (packs.length !== 1) throw new Error(packs.length ? 'Sélectionnez un seul pack à la fois' : 'Aucun fichier pack.mbf trouvé');
        const [packName, manifest] = packs[0];
        const prefix = packName.includes('/') ? packName.slice(0, packName.lastIndexOf('/') + 1) : '';
        const byPath = new Map(), byName = new Map();
        for (const [name, value] of parsed) {
            if (name === packName) continue;
            byPath.set(name.startsWith(prefix) ? name.slice(prefix.length) : name, value);
            const base = name.slice(name.lastIndexOf('/') + 1);
            byName.set(base, byName.has(base) ? null : value);
        }
        const documents = {};
        const references = [...(Array.isArray(manifest.networks) ? manifest.networks : []),
            ...(Array.isArray(manifest.vehicleDefinitions) ? manifest.vehicleDefinitions.map(entry => entry?.path ?? entry) : [])];
        for (const path of references) {
            if (typeof path !== 'string') continue;
            const value = byPath.get(path) ?? byName.get(path.slice(path.lastIndexOf('/') + 1));
            if (value) documents[path] = value;
        }
        return validateBundle({ manifest, documents });
    }

    async function readBundle(files) {
        const list = [...files];
        if (list.length === 1 && /\.(?:mbfpack|zip)$/i.test(list[0].name)) {
            if (list[0].size > MAX_ARCHIVE) throw new Error('Archive de plus de ' + MAX_ARCHIVE / 1024 / 1024 + ' Mio');
            const { files: texts, ignored } = await readArchive(new Uint8Array(await list[0].arrayBuffer()));
            return { ...bundleFromTexts(texts), ignored };
        }
        if (list.length > MAX_ARCHIVE_ENTRIES) throw new Error('Trop de fichiers sélectionnés');
        const texts = new Map();
        let total = 0;
        for (const file of list) {
            if (!/\.mbf$/i.test(file.name)) throw new Error(file.name + ' - fichier .mbf attendu');
            total += file.size;
            if (file.size > P.MAX_VEHICLES_FILE || total > MAX_EXPANDED) throw new Error(file.name + ' - fichier trop volumineux');
            const name = file.webkitRelativePath || file.name;
            if (texts.has(name)) throw new Error(name + ' - fichier en double');
            texts.set(name, new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
        }
        return { ...bundleFromTexts(texts), ignored: [] };
    }

    // ---------------------------------------------------------------- Vehicles

    // Index of the vehicles of one network. Lookups are O(1) on the identifiers sent by the GTFS-RT feeds (label,
    // then vehicle id, then declared aliases). Several files may describe the same network: the first file listed
    // provides a value, later files only fill unknown properties (enrichment without overwriting).
    function createVehicleIndex(documents, networkId, resolveAsset) {
        const vehicles = new Map();
        const aliases = new Map();
        const types = Object.fromEntries(['elec', 'hybrid', 'gnv', 'usb', 'clim'].map(type => [type, new Set()]));
        const merge = (target, source) => {
            for (const [key, value] of Object.entries(source)) {
                if (value && typeof value === 'object' && !Array.isArray(value)) target[key] = merge({ ...(target[key] || {}) }, value);
                else if (!(key in target)) target[key] = value;
            }
            return target;
        };
        for (const document of documents) {
            if (!document.networks.includes(networkId)) continue;
            for (const [key, vehicle] of Object.entries(document.vehicles)) {
                const { profile, aliases: names = [], ...own } = vehicle;
                const resolved = merge(own, profile ? { profileKey: profile, ...document.profiles[profile] } : {});
                const previous = vehicles.get(key);
                vehicles.set(key, previous ? merge(previous, resolved) : resolved);
                for (const alias of names) if (!aliases.has(alias) && !vehicles.has(alias)) aliases.set(alias, key);
            }
        }
        const views = new Map();
        for (const [key, record] of vehicles) {
            const features = record.features || {};
            for (const [type, flags] of [['elec', ['electric']], ['hybrid', ['hybrid']], ['gnv', ['naturalGas']], ['usb', ['usbChargers']],
                ['clim', ['airConditioning', 'heating']]]) {
                if (flags.some(flag => features[flag] === true)) types[type].add(key);
            }
        }
        // The view used by the vehicle popups (same shape as the former text models).
        function view(key) {
            if (views.has(key)) return views.get(key);
            const record = vehicles.get(key);
            let result = null;
            if (record) {
                const name = record.name || [record.manufacturer, record.model].filter(Boolean).join(' ');
                const params = {};
                for (const [feature, param] of Object.entries(FEATURE_PARAMS)) params[param] = record.features?.[feature] === true;
                const thumbnail = record.thumbnail || record.photo?.url;
                result = name || thumbnail ? { name, thumbnail: thumbnail ? resolveAsset(thumbnail) : null, params, record } : null;
            }
            views.set(key, result);
            return result;
        }
        function find(...keys) {
            for (const key of keys) {
                if (key == null || key === '') continue;
                const id = String(key);
                if (vehicles.has(id)) return id;
                if (aliases.has(id)) return aliases.get(id);
            }
            return null;
        }
        return {
            size: vehicles.size, types,
            model: (...keys) => { const key = find(...keys); return key ? view(key) : null; },
            properties: (...keys) => { const key = find(...keys); return key ? vehicles.get(key) : null; },
            // Real-time values always win when present and valid; static values only fill what the feed omits.
            resolve(descriptor = {}) {
                const key = find(descriptor.label, descriptor.id);
                const record = key ? vehicles.get(key) : null;
                const wheelchair = descriptor.wheelchairAccessible;
                return {
                    fleetNumber: descriptor.label || record?.fleetNumber || (key && key !== descriptor.id ? key : null) || descriptor.id || null,
                    registration: descriptor.licensePlate || record?.registration || null,
                    wheelchairAccessible: wheelchair === 1 || wheelchair === 'WHEELCHAIR_ACCESSIBLE' ? true
                        : wheelchair === 2 || wheelchair === 'WHEELCHAIR_INACCESSIBLE' ? false : record?.accessibility?.wheelchair ?? null,
                    static: record
                };
            }
        };
    }

    // Shared cache of parsed vehicles files: concurrent requests are deduplicated and the least recently used files
    // are released.
    const vehicleFiles = new Map();
    function cachedVehicles(key, load) {
        let entry = vehicleFiles.get(key);
        if (entry) {
            vehicleFiles.delete(key);
            vehicleFiles.set(key, entry);
            return entry.promise;
        }
        entry = { promise: load().catch(error => {
            if (vehicleFiles.get(key) === entry) vehicleFiles.delete(key);
            throw error;
        }) };
        vehicleFiles.set(key, entry);
        while (vehicleFiles.size > MAX_CACHED_VEHICLE_FILES) vehicleFiles.delete(vehicleFiles.keys().next().value);
        return entry.promise;
    }

    function vehiclePathsFor(pack, document) {
        const paths = new Set(document.vehicleDefinitions || []);
        for (const entry of pack.manifest?.vehicleDefinitions || []) {
            if (entry.networks?.includes(document.id)) paths.add(entry.path);
        }
        return [...paths];
    }

    // Loads (on demand) the vehicles of one network. Returns null when the network has no vehicles file.
    async function loadVehicleIndex(pack, document, { signal, fetchImpl } = {}) {
        const paths = vehiclePathsFor(pack, document);
        if (!paths.length) return null;
        const documents = await Promise.all(paths.map(async path => {
            try {
                if (pack.documents) return pack.documents[path];
                // A request no longer useful is cancelled by the caller; the shared download continues only for the
                // other requesters, which is why the cache does not receive the caller's signal.
                const promise = cachedVehicles(pack.id + '|' + pack.manifest.version + '|' + path, async () =>
                    P.parseDocument(await readText(pack.base + path, { limit: P.MAX_VEHICLES_FILE, fetchImpl }), { trusted: pack.official }, 'vehicles'));
                return await abortable(promise, signal);
            } catch (error) {
                if (signal?.aborted) throw error;
                console.warn('Fichier de véhicules indisponible', path, error);
                return null;
            }
        }));
        const resolveAsset = path => /^https:\/\//i.test(path) ? path : pack.base + path;
        return createVehicleIndex(documents.filter(Boolean), document.id, resolveAsset);
    }

    function abortable(promise, signal) {
        if (!signal) return promise;
        if (signal.aborted) return Promise.reject(new DOMException('Opération annulée', 'AbortError'));
        return new Promise((resolve, reject) => {
            const abort = () => reject(new DOMException('Opération annulée', 'AbortError'));
            signal.addEventListener('abort', abort, { once: true });
            promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
        });
    }

    // ---------------------------------------------------------------- Network entries

    function mapPosition(document) {
        const map = document.network.map;
        return map ? { latitude: map.latitude, longitude: map.longitude, zoom: map.zoom } : null;
    }

    function region(document) {
        const network = document.network;
        return network.area || [network.city, network.region, network.country].filter(Boolean).join(' · ');
    }

    // Descriptor of an official network for the transport layer: the application's proxy serves its feeds.
    function proxyFeeds(document) {
        const url = type => P.feedFor(document, type)?.url ?? null;
        const interval = type => {
            const value = P.feedFor(document, type)?.refreshInterval ?? null;
            // Alerts change slowly: even when they share a fast combined feed they are reprocessed once a minute.
            return value && type === 'servicealerts' ? Math.max(60, value) : value;
        };
        return {
            gtfs: document.feeds.gtfs.url, vehpos: url('vehpos'), tripupdate: url('tripupdate'), servicealerts: url('servicealerts'),
            geojson: document.feeds.geojson?.url ?? null, timezone: document.network.timezone || null,
            intervals: { vehpos: interval('vehpos'), tripupdate: interval('tripupdate'), servicealerts: interval('servicealerts') }
        };
    }

    function packInfo(pack) {
        const manifest = pack.manifest;
        return { id: pack.id, key: (pack.official ? 'official:' : 'community:') + pack.id, official: !!pack.official,
            name: manifest?.name || pack.id, description: manifest?.description || '', author: manifest?.author || '',
            version: manifest?.version || '', license: manifest?.license || '', homepage: manifest?.homepage || '',
            icon: pack.official ? pack.icon : manifest?.icon || null, slot: pack.slot ?? null };
    }

    function officialEntries(packs) {
        const entries = [];
        for (const pack of packs) {
            const info = packInfo(pack);
            for (const { document } of pack.networks) {
                entries.push({
                    id: document.id, signature: 'official:' + fingerprint(document),
                    name: document.metadata.name, region: region(document), location: mapPosition(document),
                    areas: document.network.coverage, alerts: !!P.feedFor(document, 'servicealerts'), feeds: proxyFeeds(document),
                    logo: document.network.logo ? pack.base + document.network.logo : null,
                    logoWhite: document.network.logoWhite ? pack.base + document.network.logoWhite : null, document, pack: info, packSource: pack
                });
            }
        }
        return entries;
    }

    function communityEntry(document, record, pack, info) {
        return {
            id: P.runtimeId(document.id), name: document.metadata.name, plugin: document, record, document,
            region: region(document), location: mapPosition(document), areas: document.network.coverage,
            alerts: !!P.feedFor(document, 'servicealerts'), hasPositions: !!P.feedFor(document, 'vehpos'),
            pack: info, packSource: pack
        };
    }

    function communityEntries(packs) {
        const entries = [];
        for (const pack of packs) {
            const info = packInfo(pack);
            for (const network of pack.networks) {
                const record = pack.records.get(network.id);
                entries.push(communityEntry(network, record, pack, info));
            }
        }
        return entries;
    }

    function individualEntries(records) {
        return records.map(record => communityEntry(record.plugin, record, null, null));
    }

    // ---------------------------------------------------------------- Generated packs (tools/mbf-catalog)

    // Networks discovered in the open data catalogues are plugins of the same kind as the base pack: one directory
    // per network ({id}/network.mbf and the same proxy-cors feed stubs), grouped in packs (packs/{pack}.mbf, one per
    // country or French region). They are read by the same loader and validators as the base pack and become the
    // same network entries; only two things differ: they load in the background after the base pack (the list,
    // packs/index.json, gives each pack's networks and extent), and the map engine preloads them only near the view
    // (entry.catalog, see multi-network.js). Their packs are official: they cannot be removed, each network can
    // still be disabled in « Mes réseaux ».
    const GENERATED = Object.freeze({ base: 'networks/', index: 'packs/index.json' });
    const MAX_GENERATED_INDEX = 512 * 1024;
    const GENERATED_PACK = /^mybusfinder(?:\.[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?){1,3}$/;
    const NETWORK_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
    const COUNTRY = /^[A-Z]{2}$/;
    const text = (value, max) => typeof value === 'string' && value.length <= max && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value)
        ? value.trim() : '';
    let countryNames;
    function countryName(code) {
        try { countryNames ||= new Intl.DisplayNames([scope.navigator?.language || 'fr', 'fr'], { type: 'region' }); return countryNames.of(code) || code; }
        catch { return code; }
    }

    // The list of generated packs; an invalid row is skipped, never the whole list.
    function parseGeneratedIndex(raw) {
        if (!raw || raw.formatVersion !== 1 || !Array.isArray(raw.packs)) throw new Error('Liste des packs générés invalide');
        const seen = new Set();
        const packs = [];
        for (const pack of raw.packs) {
            const id = typeof pack?.id === 'string' && GENERATED_PACK.test(pack.id) && pack.id !== OFFICIAL[0].id ? pack.id : null;
            const name = text(pack?.name, 100);
            const box = Array.isArray(pack?.box) && pack.box.length === 4 && pack.box.every(Number.isFinite) ? pack.box : null;
            const networks = Array.isArray(pack?.networks) ? pack.networks.filter(item => typeof item === 'string' && NETWORK_ID.test(item)).slice(0, P.MAX_PACK_NETWORKS) : [];
            if (!id || seen.has(id) || !name || !COUNTRY.test(pack?.country) || !networks.length) continue;
            seen.add(id);
            packs.push({ id, name, country: pack.country, region: text(pack.region, 100) || null, box, networks });
        }
        return { generated: text(raw.generated, 10), packs };
    }

    function generatedRegistry(item) {
        return { id: item.id, base: GENERATED.base, manifest: 'packs/' + item.id + '.mbf', bundle: 'pack.php?pack=' + encodeURIComponent(item.id),
            icon: OFFICIAL[0].icon, defaultNetwork: null, country: item.country, region: item.region, title: item.name };
    }

    // Loads the generated packs in the background, two at a time; `first` (a network id, e.g. the start network)
    // puts its pack first. `onPack` receives each pack as soon as it is ready, so the map does not wait for all
    // of them. A pack that cannot be read is reported and skipped.
    async function loadGenerated({ signal, fetchImpl, first = null, onPack = null } = {}) {
        const { generated, packs: list } = parseGeneratedIndex(JSON.parse(await readText(GENERATED.base + GENERATED.index,
            { signal, fetchImpl, limit: MAX_GENERATED_INDEX, timeout: 15000, priority: 'low' })));
        if (first) list.sort((a, b) => Number(b.networks.includes(first)) - Number(a.networks.includes(first)));
        const packs = [], failures = [];
        await pool(list, 2, async item => {
            const registry = generatedRegistry(item);
            try {
                const pack = await loadOfficialPack(registry, { signal, fetchImpl, background: true, priority: 'low' });
                Object.assign(pack, { generated: true, country: item.country, region: item.region, box: item.box });
                packs.push(pack);
                onPack?.(pack);
            } catch (error) {
                if (signal?.aborted) throw error;
                failures.push({ id: item.id, message: error.message });
            }
        });
        packs.sort((a, b) => list.findIndex(item => item.id === a.id) - list.findIndex(item => item.id === b.id));
        return { generated, packs, failures };
    }

    // Entries of a generated pack: the official entries, plus what the network settings show (country, region,
    // capabilities, operators) read from the document's optional `catalog` block.
    function generatedEntries(pack) {
        return officialEntries([pack]).map(entry => {
            const { document } = entry;
            const capabilities = document.catalog?.capabilities || {};
            const network = document.network;
            const area = network.area && !/,.*,/.test(network.area) ? network.area : '';
            entry.color = network.defaultColor || null;
            entry.hasPositions = !!P.feedFor(document, 'vehpos');
            entry.region = [area || network.city, network.region, network.country === 'FR' ? '' : countryName(network.country)].filter(Boolean).join(' · ');
            entry.pack = Object.freeze({ ...entry.pack, catalog: true, name: pack.manifest?.name || pack.id, country: pack.country, region: pack.region });
            entry.catalog = {
                level: capabilities.level || 'D', location: entry.hasPositions ? 'gps' : 'none', realtime: !!P.feedFor(document, 'tripupdate'),
                operator: (document.catalog?.operators || []).slice(0, 3).join(', '), modes: document.catalog?.modes || [], country: network.country,
                countryName: countryName(network.country), regionName: network.region || '', city: area || network.city || '',
                town: network.city && network.city !== area ? network.city : '', attribution: document.metadata.attribution || ''
            };
            return entry;
        });
    }

    const api = { OFFICIAL, GENERATED, SNAPSHOT_KEY, loadGenerated, parseGeneratedIndex, generatedEntries, MAX_ARCHIVE, MAX_BUNDLE, MAX_PACKS, isOfficialPack, loadOfficial, validateBundle, bundleNetworks,
        analyze, findCycle, readArchive, writeArchive, exportArchive, readBundle, bundleFromTexts, serialize, createVehicleIndex,
        loadVehicleIndex, vehiclePathsFor, officialEntries, fingerprint, communityEntries, individualEntries, proxyFeeds, packInfo, crc32 };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else scope.NetworkPacks = api;
})(globalThis);
