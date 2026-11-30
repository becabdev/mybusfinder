(function (scope) {
    'use strict';

    const { MAX_PLUGINS, validate, runtimeId, customId } = scope.NetworkPlugins || require('./network-plugins.js');
    const PREFS = ['favoriteLines', 'favoriteSchedules', 'favoriteStops', 'mapPosition'];
    const MAX_FAVORITES = 100;
    const MAX_PREF = 24000;
    const SLOT = /^(?:[0-9]|1[0-9])$/;
    const INSTANCE = /^[0-9a-f-]{36}$/;
    const STORE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
    const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
    const conflict = () => new Error('Ce réseau a changé sur un autre appareil. Rouvrez-le avant de réessayer.');
    const missing = () => new Error('Ce réseau personnalisé est indisponible sur ce compte.');
    const usable = record => record?.enabled === true && (!record.store || record.storeStatus === 'available');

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

    function decode(slot, data) {
        if (!SLOT.test(slot) || !data || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
            typeof data.enabled !== 'boolean' || typeof data.instance !== 'string' || !INSTANCE.test(data.instance)) throw new Error('Enregistrement réseau invalide');
        const plugin = validate(data.manifest);
        const store = data.store;
        if (Object.hasOwn(data, 'store') && (!store || !STORE_ID.test(store.id) || store.version !== plugin.pluginVersion ||
            !customId(runtimeId(store.sourceId)) || (store.previous != null &&
                (!VERSION.test(store.previous) || store.previous.length > 24)))) throw new Error('Référence Store invalide');
        const preferences = {};
        for (const key of PREFS) {
            if (typeof data.preferences?.[key] !== 'string') continue;
            try { preferences[key] = safePreference(key, data.preferences[key]); } catch { /* Ignore an invalid individual preference. */ }
        }
        return { slot, plugin, enabled: data.enabled, instance: data.instance, revision: data.revision, preferences,
            ...(store ? { store: { id: store.id, version: store.version, sourceId: store.sourceId, previous: store.previous } } : {}),
            updatedAt: data.updatedAt?.toMillis?.() ?? null };
    }

    function create(onChange) {
        let uid, db, timestamp, reference, unsubscribe, finishSnapshotWait, ready = Promise.resolve();
        let stopSafety, safetyKey, safetyGeneration = 0;
        const safety = new Map();
        let state = { status: 'guest', entries: [], problems: [] };
        const pending = new Map();

        function publish(next) {
            const previous = state;
            state = next;
            onChange(state, previous);
        }

        function withSafety(entries) {
            return entries.map(record => {
                if (!record.store) return record;
                const storeStatus = safety.get(record.store.id) || 'checking';
                return record.storeStatus === storeStatus ? record : { ...record, storeStatus };
            });
        }

        function watchSafety(entries, documentId) {
            const ids = [...new Set(entries.flatMap(record => record.store ? [record.store.id] : []))].sort();
            const key = ids.join(',');
            if (safetyKey === key) return;
            safetyKey = key;
            const generation = ++safetyGeneration;
            stopSafety?.();
            stopSafety = null;
            for (const id of safety.keys()) if (!ids.includes(id)) safety.delete(id);
            if (!ids.length || !documentId) return;
            const notify = next => {
                if (generation !== safetyGeneration) return;
                for (const [id, status] of next) safety.set(id, status);
                const entries = withSafety(state.entries);
                if (entries.some((record, index) => record !== state.entries[index])) publish({ ...state, entries });
            };
            stopSafety = db.collection('mbfStoreAvailability').where(documentId(), 'in', ids).limit(MAX_PLUGINS)
                .onSnapshot({ includeMetadataChanges: true }, snapshot => {
                    if (snapshot.metadata.fromCache) return;
                    const next = new Map(ids.map(id => [id, 'unavailable']));
                    for (const doc of snapshot.docs) {
                        const blocked = doc.data().blocked;
                        if (typeof blocked === 'boolean') next.set(doc.id, blocked ? 'blocked' : 'available');
                    }
                    notify(next);
                }, () => notify(ids.map(id => [id, safety.get(id) === 'blocked' ? 'blocked' : 'unavailable'])));
        }

        function connect(userId, database, serverTimestamp, documentId) {
            if (userId === uid && database === db && state.status !== 'error') return;
            unsubscribe?.();
            unsubscribe = null;
            stopSafety?.();
            stopSafety = null;
            ++safetyGeneration;
            safetyKey = null;
            safety.clear();
            finishSnapshotWait?.();
            pending.clear();
            uid = userId;
            reference = null;
            db = database;
            timestamp = serverTimestamp;
            if (!uid || !db) {
                ready = Promise.resolve();
                publish({ status: 'guest', entries: [], problems: [] });
                return;
            }
            const collection = db.collection('mbfPluginAccounts').doc(uid).collection('networks');
            reference = collection;
            publish({ status: 'loading', entries: [], problems: [] });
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
                    watchSafety(entries, documentId);
                    publish({ status: snapshot.metadata.fromCache ? 'offline' : 'synced', entries: withSafety(entries), problems });
                    finish();
                }, error => {
                    if (reference === collection && uid === userId) {
                        publish({ ...state, status: 'error', error: error.code === 'permission-denied'
                            ? 'Les règles BecabConnect n’autorisent pas encore les réseaux personnalisés.' : 'Synchronisation BecabConnect indisponible.' });
                    }
                    finish();
                });
            });
        }

        function find(id) {
            return state.entries.find(record => runtimeId(record.plugin.id) === id);
        }

        function account() {
            if (!uid || !reference) throw new Error('Connectez-vous à BecabConnect pour installer ou modifier un réseau.');
            if (state.status === 'error') throw new Error(state.error);
            if (state.status === 'loading' || state.status === 'offline') throw new Error('La connexion à BecabConnect est nécessaire pour cette modification.');
            return { uid, reference, db };
        }

        function checked(snapshot, base) {
            if (!snapshot.exists) throw conflict();
            const current = decode(snapshot.id, snapshot.data());
            if (current.instance !== base.instance || current.plugin.id !== base.plugin.id ||
                current.revision !== base.revision) throw conflict();
            return current;
        }

        async function install(plugin, base = null) {
            const manifest = validate(plugin);
            const context = account();
            if (base && manifest.id !== base.plugin.id) throw new Error('L’identifiant d’un réseau installé est fixe.');
            if (base?.store) throw new Error('Ce réseau se met à jour depuis le Store.');
            const makeInstance = crypto.randomUUID();
            await context.db.runTransaction(async transaction => {
                if (uid !== context.uid) throw missing();
                if (base) {
                    const ref = context.reference.doc(base.slot);
                    const current = checked(await transaction.get(ref), base);
                    if (uid !== context.uid) throw missing();
                    transaction.update(ref, { manifest, revision: current.revision + 1, updatedAt: timestamp() });
                    return;
                }
                const refs = Array.from({ length: MAX_PLUGINS }, (_, index) => context.reference.doc(String(index)));
                // Read every slot before writing, so simultaneous installs cannot create a duplicate.
                const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
                if (uid !== context.uid) throw missing();
                if (snapshots.some(doc => doc.exists && doc.data().manifest?.id === manifest.id)) throw conflict();
                const index = snapshots.findIndex(doc => !doc.exists);
                if (index < 0) throw new Error('Le compte a atteint la limite de ' + MAX_PLUGINS + ' réseaux.');
                transaction.set(refs[index], { manifest, enabled: true, instance: makeInstance, revision: 1,
                    updatedAt: timestamp(), preferences: {} });
            });
        }

        async function change(base, enabled, remove = false) {
            const context = account();
            if (!remove && enabled && base.store && base.storeStatus !== 'available') {
                throw new Error('Ce réseau est suspendu ou sa vérification de sécurité est indisponible.');
            }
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

        function preference(id, key) {
            return pending.get(id)?.get(key)?.value ?? find(id)?.preferences[key] ?? null;
        }

        async function savePreference(id, key, value) {
            const context = account();
            const record = find(id);
            if (!usable(record)) throw missing();
            value = safePreference(key, value);
            let settings = pending.get(id);
            if (!settings) pending.set(id, settings = new Map());
            const previous = settings.get(key);
            if (value === (previous?.value ?? record.preferences[key])) return;
            const operation = { value };
            settings.set(key, operation);
            const ref = context.reference.doc(record.slot);
            operation.promise = (async () => {
                const expected = previous ? await previous.promise : record.preferences[key];
                await context.db.runTransaction(async transaction => {
                    const current = checked(await transaction.get(ref), record);
                    if (uid !== context.uid || !current.enabled) throw missing();
                    if (current.preferences[key] !== expected && current.preferences[key] !== value) throw conflict();
                    transaction.update(ref, { ['preferences.' + key]: value });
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

        return { connect, find, install, change, removeInvalid, preference, savePreference,
            get ready() { return ready; }, get state() { return state; }, get uid() { return uid; } };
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
        if (!shared) return customId(id) ? null : scope.Transit.createSource(id);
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

    const api = { create, decode, safePreference, usable, host, embeddedSource };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else scope.PluginAccounts = api;
})(globalThis);
