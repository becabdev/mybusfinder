// code généré par ia, controle OK (07/12/2026)

(function (scope) {
    'use strict';

    // Local library of the custom networks and community packs. Everything is stored on this device (IndexedDB):
    // nothing is hosted, no account is needed. The historical name of the module and of `window.PluginAccount` is
    // kept for the timetable and alerts pages that share it.
    const NetworkPlugins = scope.NetworkPlugins || require('./network-plugins.js');
    const NetworkPacks = scope.NetworkPacks || (typeof require === 'function' ? require('./network-packs.js') : null);
    const { MAX_PLUGINS, validate, runtimeId, customId } = NetworkPlugins;
    const PREFS = ['favoriteLines', 'favoriteSchedules', 'favoriteStops', 'mapPosition'];
    const MAX_FAVORITES = 100;
    const MAX_PREF = 24000;
    const INSTANCE = /^[0-9a-f-]{36}$/;
    const NETWORK_KEY = 'network:';
    const PACK_KEY = 'pack:';
    const CHANNEL = 'mbf-local-networks';
    const conflict = () => new Error('Ce réseau a changé dans un autre onglet. Rouvrez-le avant de réessayer.');
    const missing = () => new Error('Ce réseau personnalisé est indisponible sur cet appareil.');
    const packMissing = () => new Error('Ce pack est indisponible sur cet appareil.');
    const fieldKey = id => id.replace(/\./g, '_');
    const newInstance = () => scope.crypto?.randomUUID?.() ?? '00000000-0000-4000-8000-' + Date.now().toString(16).padStart(12, '0').slice(-12);

    function safePreference(key, value) {
        if (!PREFS.includes(key) || typeof value !== 'string' || value.length > MAX_PREF) throw new Error('Préférence réseau trop volumineuse ou inconnue.');
        const data = JSON.parse(value);
        const safeId = id => typeof id === 'string' && id.length <= 160 &&
            !/[<>"'&`\\\u0000-\u001f\u007f]/.test(id) && !Object.hasOwn(Object.prototype, id);
        if (key === 'mapPosition') {
            if (!Array.isArray(data?.center) || data.center.length !== 2 ||
                !data.center.every(Number.isFinite) || Math.abs(data.center[0]) > 90 || Math.abs(data.center[1]) > 180 ||
                !Number.isFinite(data.zoom) || data.zoom < 6 || data.zoom > 19) throw new Error('Position de carte invalide.');
            return JSON.stringify({ center: data.center, zoom: data.zoom });
        }
        if (!Array.isArray(data) || data.length > MAX_FAVORITES) throw new Error('Limite de 100 favoris par catégorie.');
        if (key === 'favoriteLines') {
            if (data.some(id => !id || !safeId(id))) throw new Error('Favori invalide.');
            return JSON.stringify(data);
        }
        const length = field => field.endsWith('Name') ? 500 : 160;
        const fields = key === 'favoriteStops' ? ['stopName'] : ['routeId', 'routeName', 'stopId', 'stopName', 'destinationId', 'destinationName'];
        return JSON.stringify(data.map(item => {
            const result = {};
            if (!item || typeof item !== 'object' || (key === 'favoriteSchedules' && (!item.routeId || !item.stopId)) ||
                (key === 'favoriteStops' && !item.stopIds?.length)) throw new Error('Favori invalide.');
            for (const field of fields) {
                const text = item[field];
                if (text == null) continue;
                if (typeof text !== 'string' || text.length > length(field) || (!field.endsWith('Name') && !safeId(text))) throw new Error('Nom ou identifiant de favori invalide.');
                result[field] = text;
            }
            if (item.stopIds != null) {
                if (!Array.isArray(item.stopIds) || item.stopIds.length > 100 ||
                    item.stopIds.some(id => !id || !safeId(id))) throw new Error('Arrêts favoris invalides.');
                result.stopIds = item.stopIds;
            }
            if (item.directionId != null && ['0', '1', 'unknown'].includes(String(item.directionId))) result.directionId = String(item.directionId);
            for (const color of ['routeColor', 'routeTextColor']) {
                if (key === 'favoriteSchedules' && typeof item[color] === 'string' && /^[0-9a-f]{6}$/i.test(item[color])) result[color] = item[color];
            }
            if (Number.isFinite(item.addedAt)) result.addedAt = item.addedAt;
            if (item.addedFromStop === true) result.addedFromStop = true;
            return result;
        }));
    }

    function preferencesOf(source) {
        const preferences = {};
        for (const key of PREFS) {
            if (typeof source?.[key] !== 'string') continue;
            try { preferences[key] = safePreference(key, source[key]); } catch { /* Ignore an invalid individual preference. */ }
        }
        return preferences;
    }

    function checkEnvelope(data, error) {
        if (!data || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
            typeof data.instance !== 'string' || !INSTANCE.test(data.instance)) throw new Error(error);
    }

    // The stored data is revalidated at every read: a damaged record is reported, never trusted.
    function decode(key, data) {
        checkEnvelope(data, 'Enregistrement réseau invalide');
        if (typeof data.enabled !== 'boolean') throw new Error('Enregistrement réseau invalide');
        // Version 1 manifests (files or older installations) are migrated in memory.
        const plugin = validate(data.manifest);
        if (key !== NETWORK_KEY + plugin.id) throw new Error('Identifiant de réseau incohérent');
        return { slot: key, plugin, enabled: data.enabled, instance: data.instance, revision: data.revision,
            preferences: preferencesOf(data.preferences), updatedAt: Number.isFinite(data.updatedAt) ? data.updatedAt : null };
    }

    function decodePack(key, data) {
        checkEnvelope(data, 'Enregistrement de pack invalide');
        if (typeof data.payload !== 'string' || !data.enabled || typeof data.enabled !== 'object') throw new Error('Enregistrement de pack invalide');
        let payload;
        try { payload = JSON.parse(data.payload); } catch { throw new Error('Pack illisible'); }
        const bundle = NetworkPacks.validateBundle(payload);
        if (key !== PACK_KEY + bundle.manifest.id) throw new Error('Identifiant de pack incohérent');
        const networks = NetworkPacks.bundleNetworks(bundle);
        const records = new Map();
        const pack = { slot: key, id: bundle.manifest.id, official: false, manifest: bundle.manifest, documents: bundle.documents, networks, records,
            instance: data.instance, revision: data.revision, updatedAt: Number.isFinite(data.updatedAt) ? data.updatedAt : null };
        for (const network of networks) {
            const field = fieldKey(network.id);
            const enabled = typeof data.enabled[field] === 'boolean' ? data.enabled[field] : true;
            records.set(network.id, { plugin: network, enabled, preferences: preferencesOf(data.preferences?.[field]),
                instance: data.instance + '/' + network.id, revision: data.revision, pack });
        }
        return pack;
    }

    // ---------------------------------------------------------------- Storage

    // IndexedDB keeps the packs (up to 900 Kio each) out of the synchronous localStorage. Each change is one
    // readwrite transaction: the checks and the write are atomic, also between tabs.
    function indexedStore(name = 'MyBusFinderLocalNetworks') {
        let connection;
        const open = () => connection ||= new Promise((resolve, reject) => {
            const request = scope.indexedDB.open(name, 1);
            request.onupgradeneeded = () => request.result.createObjectStore('records');
            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => { db.close(); connection = null; };
                resolve(db);
            };
            request.onerror = () => { connection = null; reject(request.error); };
        });
        return {
            async all() {
                const db = await open();
                return new Promise((resolve, reject) => {
                    const transaction = db.transaction('records');
                    const store = transaction.objectStore('records');
                    const keys = store.getAllKeys(), values = store.getAll();
                    transaction.oncomplete = () => resolve(keys.result.map((key, index) => [key, values.result[index]]));
                    transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('Lecture locale impossible'));
                });
            },
            // `change(current, keys)` receives the requested records and every key, and returns { put, remove }.
            async update(keys, change) {
                const db = await open();
                return new Promise((resolve, reject) => {
                    const transaction = db.transaction('records', 'readwrite');
                    const store = transaction.objectStore('records');
                    const all = store.getAllKeys();
                    const current = new Map();
                    let failure = null;
                    for (const key of keys) store.get(key).onsuccess = event => { current.set(key, event.target.result); };
                    // Requests complete in order: this one runs after the reads above.
                    store.count().onsuccess = () => {
                        try {
                            const { put = [], remove = [] } = change(current, all.result) || {};
                            for (const [key, value] of put) store.put(value, key);
                            for (const key of remove) store.delete(key);
                        } catch (error) {
                            failure = error;
                            transaction.abort();
                        }
                    };
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = transaction.onabort = event => {
                        event?.preventDefault?.();
                        reject(failure || transaction.error || new Error('Écriture locale impossible'));
                    };
                });
            }
        };
    }

    // Same contract kept in memory: used when IndexedDB is unavailable (the library then lasts for the session) and by
    // the tests.
    function memoryStore() {
        const records = new Map();
        const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
        return {
            records,
            async all() { return [...records].map(([key, value]) => [key, clone(value)]); },
            async update(keys, change) {
                const current = new Map(keys.map(key => [key, clone(records.get(key))]));
                const { put = [], remove = [] } = change(current, [...records.keys()]) || {};
                for (const [key, value] of put) records.set(key, clone(value));
                for (const key of remove) records.delete(key);
            }
        };
    }

    function create(onChange, { store: injected, channel: channelName = CHANNEL } = {}) {
        let store = injected || null;
        let state = { status: 'loading', entries: [], problems: [], packs: [], packProblems: [], volatile: false };
        const pending = new Map();
        const decodedPacks = new Map();
        let channel = null;
        let loading = null;
        let ready;

        function publish(next) {
            const previous = state;
            state = next;
            onChange(state, previous);
        }

        async function load() {
            const entries = [], problems = [], packs = [], packProblems = [], seen = new Set();
            for (const [key, data] of await store.all()) {
                if (key.startsWith(NETWORK_KEY)) {
                    try { entries.push(decode(key, data)); }
                    catch (error) { problems.push({ slot: key, message: error.message }); }
                } else if (key.startsWith(PACK_KEY)) {
                    const cacheKey = key + '|' + data?.instance + '|' + data?.revision + '|' + JSON.stringify([data?.enabled, data?.preferences]);
                    seen.add(cacheKey);
                    try {
                        let pack = decodedPacks.get(cacheKey);
                        if (!pack) decodedPacks.set(cacheKey, pack = decodePack(key, data));
                        packs.push(pack);
                    } catch (error) { packProblems.push({ slot: key, message: error.message }); }
                }
            }
            for (const key of decodedPacks.keys()) if (!seen.has(key)) decodedPacks.delete(key);
            entries.sort((a, b) => a.plugin.metadata.name.localeCompare(b.plugin.metadata.name, 'fr'));
            packs.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, 'fr'));
            publish({ ...state, status: 'ready', entries, problems, packs, packProblems });
        }

        function reload() {
            // Changes are applied in order: a reload requested during another one runs after it.
            loading = (loading || Promise.resolve()).then(load, load).catch(error => {
                publish({ ...state, status: 'error', error: 'Bibliothèque locale illisible : ' + error.message });
            });
            return loading;
        }

        function open() {
            if (ready) return ready;
            ready = (async () => {
                if (!store) {
                    try {
                        store = indexedStore();
                        await store.all();
                    } catch {
                        // Private browsing without IndexedDB: the library still works for this session.
                        store = memoryStore();
                        state = { ...state, volatile: true };
                    }
                }
                try {
                    channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(channelName) : null;
                    if (channel) {
                        channel.onmessage = () => { void reload(); };
                        // Node (tests) would otherwise stay alive while the channel is open.
                        channel.unref?.();
                    }
                } catch { channel = null; }
                await reload();
            })();
            return ready;
        }

        async function write(keys, change) {
            await open();
            if (state.status === 'error') throw new Error(state.error);
            await store.update(keys, change);
            channel?.postMessage('changed');
            await reload();
        }

        function packNetwork(id) {
            if (!customId(id)) return null;
            const networkId = id.slice(4);
            for (const pack of state.packs) {
                const record = pack.records.get(networkId);
                if (record) return record;
            }
            return null;
        }

        function find(id) {
            return state.entries.find(record => runtimeId(record.plugin.id) === id) || packNetwork(id);
        }

        function sameNetwork(data, base) {
            if (!data || data.instance !== base.instance || data.revision !== base.revision) throw conflict();
            return data;
        }

        function samePack(data, base) {
            if (!data || data.instance !== base.instance) throw packMissing();
            return data;
        }

        async function install(plugin, base = null) {
            const manifest = validate(plugin);
            if (base && manifest.id !== base.plugin.id) throw new Error('L’identifiant d’un réseau installé est fixe.');
            if (state.packs.some(pack => pack.records.has(manifest.id))) throw new Error('Ce réseau est déjà fourni par un pack installé.');
            const key = NETWORK_KEY + manifest.id;
            await write([key], (current, keys) => {
                const existing = current.get(key);
                if (base) {
                    sameNetwork(existing, base);
                    return { put: [[key, { ...existing, manifest, revision: existing.revision + 1, updatedAt: Date.now() }]] };
                }
                if (existing) throw conflict();
                if (keys.filter(item => item.startsWith(NETWORK_KEY)).length >= MAX_PLUGINS) {
                    throw new Error('La bibliothèque a atteint la limite de ' + MAX_PLUGINS + ' réseaux individuels.');
                }
                return { put: [[key, { manifest, enabled: true, instance: newInstance(), revision: 1, updatedAt: Date.now(), preferences: {} }]] };
            });
        }

        async function change(base, enabled, remove = false) {
            if (base.pack) return remove ? removePack(base.pack) : setPackNetworks(base.pack, [base.plugin.id], enabled);
            await write([base.slot], current => {
                const existing = sameNetwork(current.get(base.slot), base);
                if (remove) return { remove: [base.slot] };
                return { put: [[base.slot, { ...existing, enabled, revision: existing.revision + 1, updatedAt: Date.now() }]] };
            });
        }

        async function removeInvalid(slot) {
            if (!state.problems.some(problem => problem.slot === slot)) throw missing();
            await write([slot], current => {
                let readable = true;
                try { decode(slot, current.get(slot)); } catch { readable = false; }
                if (readable) throw conflict();
                return { remove: [slot] };
            });
        }

        // Installs a pack, or updates the installed pack with the same identifier. The update keeps the activation
        // state and the preferences of the networks that remain, and a network the user had disabled stays disabled.
        async function installPack(candidate, base = null) {
            const bundle = NetworkPacks.validateBundle(candidate);
            if (base && base.id !== bundle.manifest.id) throw new Error('L’identifiant d’un pack installé est fixe.');
            const networks = NetworkPacks.bundleNetworks(bundle);
            const individual = new Set(state.entries.map(record => record.plugin.id));
            const taken = networks.filter(network => individual.has(network.id) ||
                state.packs.some(pack => pack.id !== bundle.manifest.id && pack.records.has(network.id)));
            if (taken.length) throw new Error('Identifiants déjà utilisés : ' + taken.map(network => network.id).join(', '));
            const key = PACK_KEY + bundle.manifest.id;
            const payload = JSON.stringify(bundle);
            await write([key], (current, keys) => {
                const existing = current.get(key);
                if (base) {
                    const previous = samePack(existing, base);
                    const before = previous.enabled || {};
                    const anyEnabled = Object.values(before).some(value => value === true) || !Object.keys(before).length;
                    const enabled = {}, preferences = {};
                    for (const network of networks) {
                        const field = fieldKey(network.id);
                        enabled[field] = typeof before[field] === 'boolean' ? before[field] : anyEnabled;
                        if (previous.preferences?.[field]) preferences[field] = previous.preferences[field];
                    }
                    return { put: [[key, { packId: bundle.manifest.id, version: bundle.manifest.version, payload, enabled, preferences,
                        instance: previous.instance, revision: previous.revision + 1, updatedAt: Date.now() }]] };
                }
                if (existing) throw conflict();
                if (keys.filter(item => item.startsWith(PACK_KEY)).length >= NetworkPacks.MAX_PACKS) {
                    throw new Error('La bibliothèque a atteint la limite de ' + NetworkPacks.MAX_PACKS + ' packs.');
                }
                return { put: [[key, { packId: bundle.manifest.id, version: bundle.manifest.version, payload,
                    enabled: Object.fromEntries(networks.map(network => [fieldKey(network.id), true])), preferences: {},
                    instance: newInstance(), revision: 1, updatedAt: Date.now() }]] };
            });
        }

        async function setPackNetworks(base, ids, value) {
            await write([base.slot], current => {
                // Activation is an idempotent assignment: concurrent changes of other networks are not conflicts.
                const existing = samePack(current.get(base.slot), base);
                const enabled = { ...existing.enabled };
                for (const id of ids) {
                    if (!base.records.has(id)) throw packMissing();
                    enabled[fieldKey(id)] = value;
                }
                return { put: [[base.slot, { ...existing, enabled, revision: existing.revision + 1, updatedAt: Date.now() }]] };
            });
        }

        async function removePack(base) {
            await write([base.slot], current => {
                samePack(current.get(base.slot), base);
                return { remove: [base.slot] };
            });
        }

        async function removeInvalidPack(slot) {
            if (!state.packProblems.some(problem => problem.slot === slot)) throw packMissing();
            await write([slot], current => {
                let readable = true;
                try { decodePack(slot, current.get(slot)); } catch { readable = false; }
                if (readable) throw conflict();
                return { remove: [slot] };
            });
        }

        function preference(id, key) {
            return pending.get(id)?.get(key)?.value ?? find(id)?.preferences[key] ?? null;
        }

        async function savePreference(id, key, value) {
            const record = find(id);
            if (!record?.enabled) throw missing();
            value = safePreference(key, value);
            let settings = pending.get(id);
            if (!settings) pending.set(id, settings = new Map());
            const previous = settings.get(key);
            if (value === (previous?.value ?? record.preferences[key])) return;
            const operation = { value };
            settings.set(key, operation);
            const slot = record.pack ? record.pack.slot : record.slot;
            operation.promise = (async () => {
                if (previous) await previous.promise.catch(() => {});
                await write([slot], current => {
                    const existing = current.get(slot);
                    if (record.pack) {
                        samePack(existing, record.pack);
                        const field = fieldKey(record.plugin.id);
                        if (existing.enabled?.[field] === false) throw missing();
                        const preferences = { ...(existing.preferences || {}) };
                        preferences[field] = { ...(preferences[field] || {}), [key]: value };
                        return { put: [[slot, { ...existing, preferences }]] };
                    }
                    if (!existing || existing.instance !== record.instance || !existing.enabled) throw missing();
                    return { put: [[slot, { ...existing, preferences: { ...(existing.preferences || {}), [key]: value } }]] };
                });
                return value;
            })();
            try {
                await operation.promise;
            } finally {
                if (settings.get(key) === operation) {
                    settings.delete(key);
                    if (!settings.size && pending.get(id) === settings) pending.delete(id);
                }
            }
        }

        // One-time migration of the networks that earlier versions kept on BecabConnect: they are copied to this
        // device (read only, nothing is written or deleted on the account). Retried at the next sign-in on failure.
        async function importFromAccount(uid, db) {
            const marker = 'mbfLocalNetworksImported:' + uid;
            try { if (!uid || !db || scope.localStorage?.getItem(marker)) return 0; } catch { return 0; }
            const account = db.collection('mbfPluginAccounts').doc(uid);
            let networks, packs;
            try { networks = await account.collection('networks').get(); } catch { return 0; }
            // The pack collection only exists where its rules were deployed.
            try { packs = await account.collection('packs').get(); } catch { packs = null; }
            await open();
            let imported = 0;
            for (const doc of networks.docs) {
                try {
                    const data = doc.data();
                    const plugin = validate(data.manifest);
                    if (find(runtimeId(plugin.id))) continue;
                    const key = NETWORK_KEY + plugin.id;
                    await write([key], current => current.get(key) ? {} : { put: [[key, {
                        manifest: plugin, enabled: data.enabled !== false, instance: newInstance(), revision: 1,
                        updatedAt: Date.now(), preferences: preferencesOf(data.preferences) }]] });
                    imported++;
                } catch { /* An unreadable account record is left where it is. */ }
            }
            for (const doc of packs?.docs || []) {
                try {
                    const data = doc.data();
                    const bundle = NetworkPacks.validateBundle(JSON.parse(data.payload));
                    const key = PACK_KEY + bundle.manifest.id;
                    if (state.packs.some(pack => pack.id === bundle.manifest.id)) continue;
                    await write([key], current => current.get(key) ? {} : { put: [[key, {
                        packId: bundle.manifest.id, version: bundle.manifest.version, payload: JSON.stringify(bundle),
                        enabled: data.enabled && typeof data.enabled === 'object' ? data.enabled : {},
                        preferences: data.preferences && typeof data.preferences === 'object' ? data.preferences : {},
                        instance: newInstance(), revision: 1, updatedAt: Date.now() }]] });
                    imported++;
                } catch { /* Ignored. */ }
            }
            try { scope.localStorage?.setItem(marker, String(Date.now())); } catch { /* Retried later. */ }
            return imported;
        }

        return { open, find, install, change, removeInvalid, installPack, setPackNetworks, removePack, removeInvalidPack,
            preference, savePreference, importFromAccount, reload, close() { channel?.close(); channel = null; },
            get ready() { return open(); }, get state() { return state; } };
    }

    function host() {
        for (const window of [scope.parent, scope.opener]) {
            try { if (window && window !== scope && window.location.origin === scope.location.origin && window.PluginAccount) return window.PluginAccount; }
            catch { /* The caller may have a cross-origin opener. */ }
        }
        return null;
    }
    function embeddedSource(id) {
        const shared = host()?.activeSource?.(id);
        if (!shared) return customId(id) ? null : scope.Transit.createSource(id, null, host()?.officialFeeds?.(id) ?? undefined);
        // A timetable or alerts view can be closed independently of the shared network.
        const controller = new AbortController();
        const abort = () => {
            controller.abort();
            if (scope.parent === scope && !scope.closed) {
                scope.document.body.replaceChildren(scope.document.createTextNode('Réseau personnalisé fermé. Rouvrez les horaires depuis My Bus Finder.'));
            }
        };
        shared.signal.addEventListener('abort', abort, { once: true });
        return { ...shared, signal: controller.signal, dispose() {
            controller.abort();
            shared.signal.removeEventListener('abort', abort);
        } };
    }

    const api = { create, decode, decodePack, safePreference, host, embeddedSource, fieldKey, memoryStore, indexedStore };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else scope.PluginAccounts = api;
})(globalThis);
