// code généré par ia, controle OK (07/12/2026)

(function (scope) {
    'use strict';

    const { FEEDS, feedFor, publicFetch, safeId, cleanText } = NetworkPlugins;
    const kinds = { vehpos: 'vehicle', tripupdate: 'tripUpdate', servicealerts: 'alert' };
    const scriptURL = scope.document?.currentScript?.src;
    const workerURL = 'network-plugin-worker.js' + (scriptURL ? new URL(scriptURL).search : '');

    function toPluginId(value, prefix) {
        if (!value) return '';
        return safeId(prefix && value.startsWith(prefix) ? value.slice(prefix.length) : value);
    }

    function normalizeMessage(message, options) {
        if (message.header.incrementality === 1 || message.header.incrementality === 'DIFFERENTIAL') {
            throw new Error('Les instantanés GTFS-RT différentiels ne sont pas pris en charge');
        }
        if (message.entity.length > 12000) throw new Error('Flux GTFS-RT - trop d’entités');
        const trim = (value, name, prefix) => {
            if (value?.[name] != null) value[name] = toPluginId(value[name], prefix);
        };
        const trip = value => {
            trim(value, 'tripId', options.tripIdPrefix);
            trim(value, 'routeId', options.routeIdPrefix);
        };
        for (const entity of message.entity) {
            entity.id = safeId(entity.id);
            for (const value of [entity.vehicle, entity.tripUpdate]) {
                if (!value) continue;
                trip(value.trip);
                trip(value.tripProperties);
                trim(value.vehicle, 'id', options.vehicleIdPrefix);
                if (value.vehicle) value.vehicle.label = cleanText(value.vehicle.label);
                trim(value, 'stopId', options.stopIdPrefix);
                if (value.stopTimeUpdate?.length > 1000) throw new Error('GTFS-RT - trop d’arrêts pour une course');
                for (const stop of value.stopTimeUpdate || []) {
                    trim(stop, 'stopId', options.stopIdPrefix);
                    trim(stop.stopTimeProperties, 'assignedStopId', options.stopIdPrefix);
                }
            }
            for (const target of entity.alert?.informedEntity || []) {
                trim(target, 'routeId', options.routeIdPrefix);
                trim(target, 'stopId', options.stopIdPrefix);
                trip(target.trip);
            }
        }
        return message;
    }

    function create(plugin, signal) {
        let worker;
        let next = 0;
        const operations = new Map();
        const live = new Map();

        function close(error) {
            worker?.terminate();
            worker = null;
            for (const op of operations.values()) {
                op.finish(error);
            }
            operations.clear();
        }
        const abortError = () => new DOMException('Réseau fermé', 'AbortError');
        signal.addEventListener('abort', () => { close(abortError()); live.clear(); }, { once: true });

        function query(action, input = {}, requestSignal) {
            if (signal.aborted || requestSignal?.aborted) return Promise.reject(abortError());
            if (!worker) {
                worker = new Worker(workerURL);
                worker.onmessage = ({ data: event }) => {
                    const op = operations.get(event.id);
                    if (!op) return;
                    op.finish(event.error ? new Error(event.error) : null, event.result);
                };
                worker.onerror = () => close(new Error('Le traitement GTFS a été interrompu'));
                worker.postMessage({ id: 0, action: 'configure', input: plugin });
            }
            return new Promise((resolve, reject) => {
                const id = ++next;
                const timer = setTimeout(() => close(new Error('Le traitement du GTFS a dépassé le délai autorisé')), 50000);
                const abort = () => finish(abortError());
                const finish = (error, result) => {
                    if (!operations.delete(id)) return;
                    clearTimeout(timer);
                    requestSignal?.removeEventListener('abort', abort);
                    if (error) reject(error);
                    else resolve(result);
                };
                operations.set(id, { finish });
                requestSignal?.addEventListener('abort', abort, { once: true });
                try { worker.postMessage({ id, action, input }); }
                catch (error) { finish(error); }
            });
        }

        function download(feed, reuse = true) {
            if (signal.aborted) return Promise.reject(abortError());
            const old = live.get(feed.url);
            if (old && (old.pending || (reuse && Date.now() - old.at < 15000))) return old.promise;
            const entry = { pending: true, at: Date.now() };
            entry.promise = publicFetch(feed.url, { signal, limit: 2 * 1024 * 1024, timeout: 10000, withTiming: true })
                .then(async ({ bytes, status, headers, receivedAt, requestDuration }) => ({
                    status, message: normalizeMessage(await Transit.decode(bytes), plugin.options), entities: new Map(),
                    timing: Transit.responseTiming(headers, requestDuration, receivedAt)
                })).catch(error => {
                    if (live.get(feed.url) === entry) live.delete(feed.url);
                    throw error;
                }).finally(() => { entry.pending = false; });
            live.set(feed.url, entry);
            return entry.promise;
        }

        async function snapshot(type) {
            const feed = feedFor(plugin, type);
            if (!feed) throw new Error('Aucun flux ' + FEEDS[type] + ' configuré');
            const { message, timing, entities } = await download(feed);
            if (!entities.has(type)) {
                const entity = message.entity.filter(item => item[kinds[type]] || item.isDeleted);
                if (!feed.entities && message.entity.length && !entity.length) throw new Error('Type d’entité GTFS-RT inattendu');
                entities.set(type, { message: { header: message.header, entity }, timing });
            }
            return entities.get(type);
        }

        async function realtime(type, withTiming) {
            const value = await snapshot(type);
            return withTiming ? value : value.message;
        }

        async function tripUpdates() {
            const value = await snapshot('tripupdate');
            return value.normalized ??= Transit.normalizeFeed(value.message);
        }

        async function diagnose() {
            const warnings = [], realtime = [];
            let staticFeed, staticError;
            try {
                ({ data: staticFeed } = await query('summary'));
                warnings.push(...staticFeed.warnings);
            } catch (error) {
                if (signal.aborted) throw error;
                staticError = 'GTFS statique - ' + error.message;
            }
            for (const [name, feed] of Object.entries(plugin.feeds.gtfsRealtime)) {
                if (!feed.enabled) continue;
                try {
                    const { message, status } = await download(feed, false);
                    const counts = Object.fromEntries(Object.entries(FEEDS).map(([type, key]) => [key, 0]));
                    const identifiers = { trip: new Set(), route: new Set(), stop: new Set() };
                    const add = (kind, id) => { if (id && identifiers[kind].size < 2000) identifiers[kind].add(id); };
                    const snapshotTime = Transit.timestamp(message.header.timestamp);
                    let latest = snapshotTime;
                    for (const item of message.entity) {
                        for (const [type, key] of Object.entries(FEEDS)) if (item[kinds[type]]) counts[key]++;
                        for (const data of [item.vehicle, item.tripUpdate]) {
                            if (!data) continue;
                            const time = Transit.timestamp(data.timestamp);
                            if (snapshotTime == null && time != null && (latest == null || time > latest)) latest = time;
                            add('trip', data.trip?.tripId);
                            add('route', data.trip?.routeId);
                            add('stop', data.stopId);
                            for (const visit of data.stopTimeUpdate || []) {
                                add('stop', visit.stopId);
                                add('stop', visit.stopTimeProperties?.assignedStopId);
                            }
                        }
                        for (const target of item.alert?.informedEntity || []) {
                            add('trip', target.trip?.tripId);
                            add('route', target.routeId || target.trip?.routeId);
                            add('stop', target.stopId);
                        }
                    }
                    const ids = Object.fromEntries(Object.entries(identifiers).map(([key, value]) => [key, [...value]]));
                    const matches = staticFeed ? (await query('match', ids)).data : null;
                    const expected = feed.entities || [name];
                    const ageLimit = expected.every(key => key === 'serviceAlerts') ? 600 : Transit.REALTIME_MAX_AGE;
                    const fresh = Transit.isFresh(latest, Date.now() / 1000, ageLimit);
                    if (feed.refreshInterval > ageLimit) warnings.push(name + ' - actualisation plus lente que le délai de fraîcheur.');
                    const unexpected = message.entity.length && !expected.some(key => counts[key]);
                    if (!fresh) warnings.push(name + ' - horodatage absent ou données anciennes.');
                    if (unexpected) warnings.push(name + ' - aucune entité du type attendu.');
                    for (const [kind, values] of Object.entries(ids)) {
                        if (matches && values.length && matches[kind] / values.length < 0.5) {
                            warnings.push(name + ' - peu d’identifiants ' + { trip: 'de course', route: 'de ligne', stop: 'd’arrêt' }[kind] + ' concordent avec le GTFS statique.');
                        }
                    }
                    realtime.push({ name, status, counts, timestamp: latest, fresh, matches, sizes: Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, v.length])), unexpected });
                } catch (error) {
                    if (signal.aborted) throw error;
                    warnings.push(name + ' - ' + error.message);
                    realtime.push({ name, error: error.message });
                }
            }
            return { staticFeed, realtime, warnings, error: staticError };
        }
        return { query, realtime, tripUpdates, diagnose };
    }

    async function logo(url, signal) {
        const { bytes } = await publicFetch(url, { signal, limit: 256 * 1024, timeout: 8000, cache: 'default' });
        const header = bytes.subarray(0, 8);
        if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => header[i] === b)) {
            throw new Error('Logo - image PNG attendue');
        }
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const width = view.getUint32(16), height = view.getUint32(20);
        if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 ||
            !width || !height || width > 512 || height > 512) throw new Error('Logo - dimensions maximales de 512 × 512 pixels');
        const blob = new Blob([bytes], { type: 'image/png' });
        const bitmap = await createImageBitmap(blob, { resizeWidth: 80, resizeHeight: 80, resizeQuality: 'medium' });
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 80;
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        bitmap.close();
        return canvas.toDataURL('image/png');
    }

    scope.PluginTransit = { create, logo, normalizeMessage };
})(globalThis);
