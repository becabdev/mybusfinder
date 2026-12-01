(function (scope) {
    'use strict';

    const NetworkPlugins = scope.NetworkPlugins || require('./network-plugins.js');
    const NetworkPacks = scope.NetworkPacks || (typeof require === 'function' ? require('./network-packs.js') : null);
    const { MAX_PLUGINS, validate, toV1, runtimeId, customId } = NetworkPlugins;
    const PREFS = ['favoriteLines', 'favoriteSchedules', 'favoriteStops', 'mapPosition'];
    const MAX_FAVORITES = 100;
    const MAX_PREF = 24000;
    const MAX_DOCUMENT = 1000000;
    const SLOT = /^(?:[0-9]|1[0-9])$/;
    const PACK_SLOT = /^[0-9]$/;
    const INSTANCE = /^[0-9a-f-]{36}$/;
    const conflict = () => new Error('Ce réseau a changé sur un autre appareil. Rouvrez-le avant de réessayer.');
    const missing = () => new Error('Ce réseau personnalisé est indisponible sur ce compte.');
    const packMissing = () => new Error('Ce pack est indisponible sur ce compte.');
    // Network identifiers contain dots, which Firestore reads as field separators in update paths. Identifiers
    // never contain "_", so the substitution is reversible.
    const fieldKey = id => id.replace(/\./g, '_');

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

    function decode(slot, data) {
        if (!SLOT.test(slot) || !data || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
            typeof data.enabled !== 'boolean' || typeof data.instance !== 'string' || !INSTANCE.test(data.instance)) throw new Error('Enregistrement réseau invalide');
        // Version 1 manifests are migrated in memory; the stored document is left untouched.
        const plugin = validate(data.manifest);
        return { slot, plugin, enabled: data.enabled, instance: data.instance, revision: data.revision, preferences: preferencesOf(data.preferences),
            updatedAt: data.updatedAt?.toMillis?.() ?? null };
    }

    function decodePack(slot, data) {
        if (!PACK_SLOT.test(slot) || !data || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
            typeof data.instance !== 'string' || !INSTANCE.test(data.instance) || typeof data.payload !== 'string' ||
            data.payload.length > MAX_DOCUMENT || !data.enabled || typeof data.enabled !== 'object') throw new Error('Enregistrement de pack invalide');
        let payload;
        try { payload = JSON.parse(data.payload); } catch { throw new Error('Pack illisible'); }
        const bundle = NetworkPacks.validateBundle(payload);
        if (data.packId !== bundle.manifest.id) throw new Error('Identifiant de pack incohérent');
        const networks = NetworkPacks.bundleNetworks(bundle);
        const records = new Map();
        const pack = { slot, id: bundle.manifest.id, official: false, manifest: bundle.manifest, documents: bundle.documents, networks, records,
            instance: data.instance, revision: data.revision, updatedAt: data.updatedAt?.toMillis?.() ?? null,
            enabled: {}, preferences: {} };
        for (const network of networks) {
            const key = fieldKey(network.id);
            const enabled = typeof data.enabled[key] === 'boolean' ? data.enabled[key] : true;
            const preferences = preferencesOf(data.preferences?.[key]);
            pack.enabled[key] = enabled;
            pack.preferences[key] = preferences;
            records.set(network.id, { plugin: network, enabled, preferences, instance: data.instance + '/' + network.id, revision: data.revision, pack });
        }
        return pack;
    }

    function create(onChange) {
        let uid, db, timestamp, reference, packReference, unsubscribe, unsubscribePacks, finishSnapshotWait, ready = Promise.resolve();
        let state = { status: 'guest', entries: [], problems: [], packs: [], packProblems: [], packStatus: 'guest' };
        const pending = new Map();
        const decodedPacks = new Map();

        function publish(next) {
            const previous = state;
            state = next;
            onChange(state, previous);
        }

        function connect(userId, database, serverTimestamp) {
            if (userId === uid && database === db && state.status !== 'error') return;
            unsubscribe?.();
            unsubscribePacks?.();
            unsubscribe = unsubscribePacks = null;
            finishSnapshotWait?.();
            pending.clear();
            decodedPacks.clear();
            uid = userId;
            reference = packReference = null;
            db = database;
            timestamp = serverTimestamp;
            if (!uid || !db) {
                ready = Promise.resolve();
                publish({ status: 'guest', entries: [], problems: [], packs: [], packProblems: [], packStatus: 'guest' });
                return;
            }
            const account = db.collection('mbfPluginAccounts').doc(uid);
            const collection = account.collection('networks');
            const packs = account.collection('packs');
            reference = collection;
            packReference = packs;
            publish({ status: 'loading', entries: [], problems: [], packs: [], packProblems: [], packStatus: 'loading' });
            ready = new Promise(resolve => {
                const timer = setTimeout(() => {
                    if (reference === collection && state.status === 'loading') publish({ ...state, status: 'offline' });
                    finish();
                }, 3500);
                const finish = () => {
                    clearTimeout(timer);
                    if (finishSnapshotWait === finish) finishSnapshotWait = null;
                    resolve();
                };
                finishSnapshotWait = finish;
                unsubscribe = collection.limit(MAX_PLUGINS).onSnapshot({ includeMetadataChanges: true }, snapshot => {
                    if (reference !== collection || uid !== userId || snapshot.metadata.hasPendingWrites) return;
                    if (snapshot.metadata.fromCache && state.status === 'loading' && snapshot.empty) return;
                    const entries = [], problems = [], ids = new Set();
                    for (const doc of snapshot.docs) {
                        try {
                            const record = decode(doc.id, doc.data());
                            if (ids.has(record.plugin.id)) throw new Error('Identifiant en double');
                            ids.add(record.plugin.id);
                            entries.push(record);
                        } catch (error) {
                            problems.push({ slot: doc.id, message: error.message });
                        }
                    }
                    publish({ ...state, status: snapshot.metadata.fromCache ? 'offline' : 'synced', entries, problems });
                    finish();
                }, error => {
                    if (reference === collection && uid === userId) {
                        publish({ ...state, status: 'error', error: error.code === 'permission-denied'
                            ? 'Les règles BecabConnect n’autorisent pas encore les réseaux personnalisés.' : 'Synchronisation BecabConnect indisponible.' });
                    }
                    finish();
                });
            });
            // Packs have their own listener: an account without the pack rules keeps its individual networks.
            unsubscribePacks = packs.limit(NetworkPacks.MAX_PACKS).onSnapshot({ includeMetadataChanges: true }, snapshot => {
                if (packReference !== packs || uid !== userId || snapshot.metadata.hasPendingWrites) return;
                if (snapshot.metadata.fromCache && state.packStatus === 'loading' && snapshot.empty) return;
                const result = [], problems = [], ids = new Set(), seen = new Set();
                for (const doc of snapshot.docs) {
                    const data = doc.data();
                    const cacheKey = doc.id + '|' + data?.instance + '|' + data?.revision + '|' + JSON.stringify([data?.enabled, data?.preferences]);
                    seen.add(cacheKey);
                    try {
                        let pack = decodedPacks.get(cacheKey);
                        if (!pack) {
                            pack = decodePack(doc.id, data);
                            decodedPacks.set(cacheKey, pack);
                        }
                        if (ids.has(pack.id)) throw new Error('Pack en double');
                        ids.add(pack.id);
                        result.push(pack);
                    } catch (error) {
                        problems.push({ slot: doc.id, message: error.message });
                    }
                }
                for (const key of decodedPacks.keys()) if (!seen.has(key)) decodedPacks.delete(key);
                result.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, 'fr'));
                publish({ ...state, packs: result, packProblems: problems, packStatus: snapshot.metadata.fromCache ? 'offline' : 'synced', packError: null });
            }, error => {
                if (packReference !== packs || uid !== userId) return;
                publish({ ...state, packStatus: 'error', packError: error.code === 'permission-denied'
                    ? 'Les règles BecabConnect n’autorisent pas encore les packs communautaires.' : 'Synchronisation des packs indisponible.' });
            });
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

        function account() {
            if (!uid || !reference) throw new Error('Connectez-vous à BecabConnect pour installer ou modifier un réseau.');
            if (state.status === 'error') throw new Error(state.error);
            if (state.status === 'loading' || state.status === 'offline') throw new Error('La connexion à BecabConnect est nécessaire pour cette modification.');
            return { uid, reference, packReference, db };
        }

        function packAccount() {
            const context = account();
            if (state.packStatus === 'error') throw new Error(state.packError);
            if (state.packStatus !== 'synced') throw new Error('La connexion à BecabConnect est nécessaire pour cette modification.');
            return context;
        }

        function checked(snapshot, base) {
            if (!snapshot.exists) throw conflict();
            const current = decode(snapshot.id, snapshot.data());
            if (current.instance !== base.instance || current.plugin.id !== base.plugin.id ||
                current.revision !== base.revision) throw conflict();
            return current;
        }

        function checkedPack(snapshot, base, sameRevision = true) {
            if (!snapshot.exists) throw packMissing();
            const data = snapshot.data();
            if (data.instance !== base.instance || data.packId !== base.id || (sameRevision && data.revision !== base.revision)) throw conflict();
            return data;
        }

        async function install(plugin, base = null) {
            const manifest = validate(plugin);
            // Stored in the version 1 layout read by every version of the application.
            const stored = toV1(manifest);
            const context = account();
            if (base && manifest.id !== base.plugin.id) throw new Error('L’identifiant d’un réseau installé est fixe.');
            if (state.packs.some(pack => pack.records.has(manifest.id))) throw new Error('Ce réseau est déjà fourni par un pack installé.');
            const makeInstance = crypto.randomUUID();
            await context.db.runTransaction(async transaction => {
                if (uid !== context.uid) throw missing();
                if (base) {
                    const ref = context.reference.doc(base.slot);
                    const current = checked(await transaction.get(ref), base);
                    if (uid !== context.uid) throw missing();
                    transaction.update(ref, { manifest: stored, revision: current.revision + 1, updatedAt: timestamp() });
                    return;
                }
                const refs = Array.from({ length: MAX_PLUGINS }, (_, index) => context.reference.doc(String(index)));
                // Read every slot before writing, so simultaneous installs cannot create a duplicate.
                const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
                if (uid !== context.uid) throw missing();
                if (snapshots.some(doc => doc.exists && doc.data().manifest?.id === manifest.id)) throw conflict();
                const index = snapshots.findIndex(doc => !doc.exists);
                if (index < 0) throw new Error('Le compte a atteint la limite de ' + MAX_PLUGINS + ' réseaux.');
                transaction.set(refs[index], { manifest: stored, enabled: true, instance: makeInstance, revision: 1,
                    updatedAt: timestamp(), preferences: {} });
            });
        }

        async function change(base, enabled, remove = false) {
            if (base.pack) return remove ? removePack(base.pack) : setPackNetworks(base.pack, [base.plugin.id], enabled);
            const context = account();
            const ref = context.reference.doc(base.slot);
            await context.db.runTransaction(async transaction => {
                const current = checked(await transaction.get(ref), base);
                if (uid !== context.uid) throw missing();
                if (remove) transaction.delete(ref);
                else transaction.update(ref, { enabled, revision: current.revision + 1, updatedAt: timestamp() });
            });
        }

        async function removeInvalid(slot) {
            if (!SLOT.test(slot)) throw missing();
            const context = account();
            const ref = context.reference.doc(slot);
            await context.db.runTransaction(async transaction => {
                const snapshot = await transaction.get(ref);
                if (!snapshot.exists || uid !== context.uid) throw missing();
                const data = snapshot.data();
                const alreadyKnown = state.problems.some(problem => problem.slot === slot);
                if (!alreadyKnown) throw conflict();
                let current;
                try { current = decode(slot, data); } catch { /* An unreadable slot is removable. */ }
                if (current && !state.entries.some(record => record.slot !== slot && record.plugin.id === current.plugin.id)) {
                    throw conflict();
                }
                transaction.delete(ref);
            });
        }

        function packDocumentSize(value) {
            return new TextEncoder().encode(JSON.stringify(value)).length;
        }

        // Installs a pack, or updates the installed pack with the same identifier. The update keeps the activation
        // state and the preferences of the networks that remain, and a network the user had disabled stays disabled.
        async function installPack(candidate, base = null) {
            const bundle = NetworkPacks.validateBundle(candidate);
            const context = packAccount();
            if (base && base.id !== bundle.manifest.id) throw new Error('L’identifiant d’un pack installé est fixe.');
            const networks = NetworkPacks.bundleNetworks(bundle);
            const individual = new Set(state.entries.map(record => record.plugin.id));
            const taken = networks.filter(network => individual.has(network.id) ||
                state.packs.some(pack => pack.id !== bundle.manifest.id && pack.records.has(network.id)));
            if (taken.length) throw new Error('Identifiants déjà utilisés : ' + taken.map(network => network.id).join(', '));
            const payload = JSON.stringify(bundle);
            await context.db.runTransaction(async transaction => {
                if (uid !== context.uid) throw packMissing();
                if (base) {
                    const ref = context.packReference.doc(base.slot);
                    const current = checkedPack(await transaction.get(ref), base, false);
                    const previousEnabled = current.enabled || {};
                    const anyEnabled = Object.values(previousEnabled).some(value => value === true) || !Object.keys(previousEnabled).length;
                    const enabled = {}, preferences = {};
                    for (const network of networks) {
                        const key = fieldKey(network.id);
                        enabled[key] = typeof previousEnabled[key] === 'boolean' ? previousEnabled[key] : anyEnabled;
                        if (current.preferences?.[key]) preferences[key] = current.preferences[key];
                    }
                    const next = { packId: bundle.manifest.id, version: bundle.manifest.version, payload, enabled, preferences,
                        instance: current.instance, revision: current.revision + 1 };
                    if (packDocumentSize(next) > MAX_DOCUMENT) throw new Error('Pack et préférences trop volumineux pour le compte.');
                    transaction.update(ref, { ...next, updatedAt: timestamp() });
                    return;
                }
                const refs = Array.from({ length: NetworkPacks.MAX_PACKS }, (_, index) => context.packReference.doc(String(index)));
                const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
                if (uid !== context.uid) throw packMissing();
                if (snapshots.some(doc => doc.exists && doc.data().packId === bundle.manifest.id)) throw conflict();
                const index = snapshots.findIndex(doc => !doc.exists);
                if (index < 0) throw new Error('Le compte a atteint la limite de ' + NetworkPacks.MAX_PACKS + ' packs.');
                const next = { packId: bundle.manifest.id, version: bundle.manifest.version, payload,
                    enabled: Object.fromEntries(networks.map(network => [fieldKey(network.id), true])), preferences: {},
                    instance: crypto.randomUUID(), revision: 1 };
                if (packDocumentSize(next) > MAX_DOCUMENT) throw new Error('Pack trop volumineux pour le compte.');
                transaction.set(refs[index], { ...next, updatedAt: timestamp() });
            });
        }

        async function setPackNetworks(base, ids, value) {
            const context = packAccount();
            const ref = context.packReference.doc(base.slot);
            await context.db.runTransaction(async transaction => {
                // Activation is an idempotent assignment: concurrent changes of other networks are not conflicts.
                const current = checkedPack(await transaction.get(ref), base, false);
                if (uid !== context.uid) throw packMissing();
                const update = { revision: current.revision + 1, updatedAt: timestamp() };
                for (const id of ids) {
                    if (!base.records.has(id)) throw packMissing();
                    update['enabled.' + fieldKey(id)] = value;
                }
                transaction.update(ref, update);
            });
        }

        async function removePack(base) {
            const context = packAccount();
            const ref = context.packReference.doc(base.slot);
            await context.db.runTransaction(async transaction => {
                checkedPack(await transaction.get(ref), base, false);
                if (uid !== context.uid) throw packMissing();
                transaction.delete(ref);
            });
        }

        async function removeInvalidPack(slot) {
            if (!PACK_SLOT.test(slot)) throw packMissing();
            const context = packAccount();
            const ref = context.packReference.doc(slot);
            await context.db.runTransaction(async transaction => {
                const snapshot = await transaction.get(ref);
                if (!snapshot.exists || uid !== context.uid) throw packMissing();
                if (!state.packProblems.some(problem => problem.slot === slot)) throw conflict();
                let current;
                try { current = decodePack(slot, snapshot.data()); } catch { /* An unreadable slot is removable. */ }
                if (current) throw conflict();
                transaction.delete(ref);
            });
        }

        function preference(id, key) {
            return pending.get(id)?.get(key)?.value ?? find(id)?.preferences[key] ?? null;
        }

        async function savePreference(id, key, value) {
            const context = account();
            const record = find(id);
            if (!record?.enabled) throw missing();
            if (record.pack) packAccount();
            value = safePreference(key, value);
            let settings = pending.get(id);
            if (!settings) pending.set(id, settings = new Map());
            const previous = settings.get(key);
            if (value === (previous?.value ?? record.preferences[key])) return;
            const operation = { value };
            settings.set(key, operation);
            const ref = record.pack ? context.packReference.doc(record.pack.slot) : context.reference.doc(record.slot);
            const field = record.pack ? 'preferences.' + fieldKey(record.plugin.id) + '.' + key : 'preferences.' + key;
            operation.promise = (async () => {
                const expected = previous ? await previous.promise : record.preferences[key];
                await context.db.runTransaction(async transaction => {
                    const snapshot = await transaction.get(ref);
                    let stored;
                    if (record.pack) {
                        const data = checkedPack(snapshot, record.pack, false);
                        const networkKey = fieldKey(record.plugin.id);
                        if (uid !== context.uid || data.enabled?.[networkKey] === false) throw missing();
                        stored = data.preferences?.[networkKey]?.[key];
                    } else {
                        const current = checked(snapshot, record);
                        if (uid !== context.uid || !current.enabled) throw missing();
                        stored = current.preferences[key];
                    }
                    if (stored !== expected && stored !== value) throw conflict();
                    transaction.update(ref, { [field]: value });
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

        return { connect, find, install, change, removeInvalid, installPack, setPackNetworks, removePack, removeInvalidPack,
            preference, savePreference, get ready() { return ready; }, get state() { return state; }, get uid() { return uid; } };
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

    const api = { create, decode, decodePack, safePreference, host, embeddedSource, fieldKey };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else scope.PluginAccounts = api;
})(globalThis);
