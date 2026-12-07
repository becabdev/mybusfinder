// code généré par ia, controle OK (07/12/2026)


(function (scope) {
    'use strict';

    const cellSize = 0.05;
    const maxParallel = 8;
    const maxParallelPositions = 6;
    const maxParallelOther = 3;
    const maxParallelPreloads = 2;
    const maxPreloadedVehicles = 1200;
    const preloadLifetime = 30000;
    const maxWarmNetworks = 6;
    const maxWarmRecords = 60000;
    // Large catalogues: a catalogue network (entry.catalog) is only preloaded when it is near the view (about
    // 165 km, the `maxPreloadCandidates` nearest), and at most `maxLiveNetworks` visible networks poll their
    // feeds at once (the nearest to the centre of the map; a pinned network always counts). The networks of the
    // base pack keep their historical behaviour (preloaded wherever they are, nearest first).
    const maxPreloadDistance = 1.5;
    const maxPreloadCandidates = 8;
    const maxLiveNetworks = 12;
    // Zoomed out (wide view), no network shows its vehicles: each one is a sector of the map with its name and the
    // number of vehicles in service, counted for the `maxSummaryNetworks` nearest to the centre (a slow refresh, the
    // positions only); the count of another network is the last one known, while it is recent.
    const maxSummaryNetworks = 16;
    const summaryInterval = 60000;
    const scheduleInterval = 600000;
    const coverageLifetime = 30 * 86400000;
    const coverageKey = 'mbfCoverageV1';
    const preferencesKey = 'officialNetworkActivation';
    const intervals = { core: 300000, positions: 4000, trips: 4000, serviceAlerts: 60000 };
    const types = { positions: 'vehpos', trips: 'tripupdate', serviceAlerts: 'servicealerts' };

    // Network identifiers may themselves contain ":" (MBF plugins).
    const key = (network, id) => JSON.stringify([network, String(id)]);
    function split(value) {
        if (typeof value === 'string' && value[0] === '[') {
            try {
                const pair = JSON.parse(value);
                if (Array.isArray(pair) && pair.length === 2 && pair.every(part => typeof part === 'string')) return pair;
            } catch { /* A legacy link can contain an arbitrary raw identifier. */ }
        }
        return [null, value];
    }

    function read(storage, name) {
        try { return Object.assign(Object.create(null), JSON.parse(storage?.getItem(name) || '{}')); }
        catch { return Object.create(null); }
    }

    const wrap = longitude => ((longitude + 180) % 360 + 360) % 360 - 180;
    const cell = coordinate => Math.floor(coordinate / cellSize);
    const cellKey = (latitude, longitude) => latitude * 10000 + longitude;

    function coverageFromStops(stops) {
        const cells = new Set();
        for (const stop of Object.values(stops)) {
            if (stop.lat == null || stop.lon == null || stop.lat === '' || stop.lon === '') continue;
            if (stop.type && String(stop.type) !== '0') continue;
            const lat = Number(stop.lat), lon = Number(stop.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
            cells.add(cellKey(cell(lat), cell(lon === 180 ? -180 : lon)));
        }
        return [...cells];
    }

    function viewBounds(bounds, padding) {
        const width = bounds.east - bounds.west;
        const height = bounds.north - bounds.south;
        const west = wrap(bounds.west - padding * width);
        const east = west + width * (1 + 2 * padding);
        return {
            south: bounds.south - height * padding, north: bounds.north + height * padding,
            longitude: east - west >= 360 ? [[-180, 180]] : east > 180 ? [[west, 180], [-180, east - 360]] : [[west, east]]
        };
    }

    function overlaps(bounds, area) {
        const [south, west, north, east] = area;
        return bounds.south <= north && bounds.north >= south &&
            bounds.longitude.some(([left, right]) => left <= east && right >= west);
    }

    function intersects(bounds, entry) {
        if (!entry.cells?.length) return entry.areas.some(area => overlaps(bounds, area));
        const south = cell(bounds.south), north = cell(bounds.north);
        return bounds.longitude.some(([west, east]) => {
            const left = cell(west), right = cell(east);
            if ((north - south + 1) * (right - left + 1) > entry.cells.length) {
                return entry.cells.some(id => {
                    const lat = Math.round(id / 10000), lon = id - lat * 10000;
                    return lat >= south && lat <= north && lon >= left && lon <= right;
                });
            }
            for (let lat = south; lat <= north; lat++) {
                for (let lon = left; lon <= right; lon++) {
                    if (entry.index.has(cellKey(lat, lon))) return true;
                }
            }
            return false;
        });
    }

    function mapPosition(view) {
        const match = /^\[([^,]+),([^\]]+)\],\s*(\d+(?:\.\d+)?)$/.exec(view || '');
        if (!match) return null;
        const [lat, lon, zoom] = match.slice(1).map(Number);
        return [lat, lon, zoom].every(Number.isFinite) ? { latitude: lat, longitude: lon, zoom } : null;
    }

    function initialAreas(entry) {
        if (entry.areas?.length) return entry.areas;
        if (!entry.location) return [];
        const { latitude, longitude } = entry.location;
        // The published map position seeds discovery until stops provide the actual footprint.
        const radius = 0.18;
        const width = radius / Math.max(0.25, Math.cos(latitude * Math.PI / 180));
        return viewBounds({ south: latitude - radius, north: latitude + radius, west: longitude - width, east: longitude + width }, 0)
            .longitude.map(([west, east]) => [latitude - radius, west, latitude + radius, east]);
    }

    function create({ transport, storage, onData, onContext, now = Date.now, shapeLookup = null,
        persistPreferences = value => storage?.setItem(preferencesKey, value) }) {
        const entries = new Map();
        const pins = new Map();
        let alertsFor = new Set();
        const savedCoverage = read(storage, coverageKey);
        let official = read(storage, preferencesKey);
        let view;
        let timer;
        let runningPositions = 0;
        let runningOther = 0;
        const preloads = new Map();
        const preloaded = new Map();
        let preloadedVehicles = 0;
        let hidden = false;
        let stopped = false;
        let context = { networks: [], area: [], wide: false, enabled: 0 };

        function enabled(entry) {
            return entry.record ? (entry.override ?? entry.record.enabled) : official[entry.id] !== false;
        }

        // A network of the official packs without vehicle positions: its vehicles are placed from its timetable
        // (estimated-vehicles.js), with its TripUpdates when it publishes them.
        function estimates(entry) {
            return !entry.plugin && !!entry.feeds?.gtfs && entry.feeds.vehpos === null && typeof transport.estimatePositions === 'function';
        }

        function estimate(entry) {
            const time = now() / 1000;
            const requireUpdates = !!entry.source?.available('tripupdate');
            if (!entry.core || !entry.schedule || (requireUpdates && !entry.trips)) return null;
            return transport.estimatePositions(entry.schedule, {
                core: entry.core, now: time, requireUpdates,
                updates: entry.trips ? transport.liveUpdates(entry.trips, time) : null,
                shapeFor: shapeLookup ? id => shapeLookup(entry, id) : null
            });
        }

        function saveCoverage(entry, cells) {
            entry.cells = cells;
            entry.index = new Set(cells);
            if (!cells.length) return;
            const prior = savedCoverage[entry.id];
            if (prior?.signature === entry.signature && prior.until > now() + coverageLifetime / 2 &&
                prior.cells.length === cells.length && prior.cells.every((cell, index) => cells[index] === cell)) return;
            savedCoverage[entry.id] = { signature: entry.signature, cells, until: now() + coverageLifetime };
            for (const [id, item] of Object.entries(savedCoverage)) if (item.until < now()) delete savedCoverage[id];
            try { storage?.setItem(coverageKey, JSON.stringify(savedCoverage)); } catch { /* Storage quota. */ }
        }

        function register(descriptors) {
            const updated = new Set();
            for (const descriptor of descriptors) {
                updated.add(descriptor.id);
                const old = entries.get(descriptor.id);
                const signature = descriptor.record ? JSON.stringify([descriptor.record.instance, descriptor.plugin]) : descriptor.signature || 'official';
                if (old?.signature === signature) {
                    // Same network data: only the account record and the pack description can have changed.
                    Object.assign(old, { record: descriptor.record, pack: descriptor.pack, packSource: descriptor.packSource });
                    if (old.override === old.record?.enabled) delete old.override;
                    continue;
                }
                if (old) discard(old, true);
                const entry = { ...descriptor, signature, areas: initialAreas(descriptor), jobs: new Map(), errors: new Set() };
                const saved = savedCoverage[entry.id];
                if (saved?.signature === signature && saved.until > now() && Array.isArray(saved.cells)) {
                    entry.cells = saved.cells;
                    entry.index = new Set(entry.cells);
                }
                entries.set(entry.id, entry);
            }
            for (const [id, entry] of entries) {
                if (updated.has(id)) continue;
                discard(entry, true);
                entries.delete(id);
            }
            reconcile();
        }

        function discard(entry, dropCore) {
            const hadSource = !!entry.source;
            entry.source?.dispose();
            entry.source = null;
            entry.jobs.clear();
            entry.errors.clear();
            entry.positions = entry.trips = entry.serviceAlerts = null;
            if (dropCore) {
                entry.schedule = null;
                cancelPreload(entry);
                removePreloaded(entry);
                entry.core = null;
                entry.cachedAt = null;
                entry.coreRecords = 0;
                entry.discoveryAt = null;
            }
            if (hadSource || dropCore) onData('removed', entry);
        }

        function reconcile() {
            if (!view || stopped) return;
            const width = Math.min(360, view.east - view.west);
            const height = view.north - view.south;
            const wide = view.zoom < 8 || Math.max(height * 111, width * 111 * Math.cos(view.lat * Math.PI / 180)) > 240;
            const visible = viewBounds(view, 0.12);
            const retained = viewBounds(view, 0.30);
            const near = viewBounds(view, 0.50);
            const pinned = new Set(pins.values());
            const area = [], networks = [], warm = [], loadedPositions = [];
            let discovering = false;

            // Visible enabled networks beyond the live budget stay listed but do not poll until the map gets closer.
            let liveBudget = null;
            let summary = new Set();
            if (wide) {
                const candidates = [];
                for (const entry of entries.values()) {
                    if (!pinned.has(entry.id) && enabled(entry) && (entry.feeds?.vehpos || estimates(entry)) && intersects(visible, entry)) candidates.push(entry);
                }
                candidates.sort((a, b) => distanceFromView(a) - distanceFromView(b));
                summary = new Set(candidates.slice(0, maxSummaryNetworks));
            }
            if (!wide) {
                const candidates = [];
                for (const entry of entries.values()) {
                    if (!pinned.has(entry.id) && enabled(entry) && intersects(entry.live ? retained : visible, entry)) candidates.push(entry);
                }
                if (candidates.length > maxLiveNetworks) {
                    candidates.sort((a, b) => Number(!!b.live) - Number(!!a.live) || distanceFromView(a) - distanceFromView(b));
                    liveBudget = new Set(candidates.slice(0, maxLiveNetworks));
                }
            }
            for (const entry of entries.values()) {
                const wasLive = entry.live;
                const isEnabled = enabled(entry);
                const isVisible = intersects(wasLive ? retained : visible, entry);
                if (isVisible) area.push(entry);
                entry.live = isEnabled && (pinned.has(entry.id) || (!wide && isVisible && (!liveBudget || liveBudget.has(entry))));
                const wasSummary = entry.summary;
                entry.summary = summary.has(entry);
                // Leaving the detailed view: its vehicles go, the count starts from a slower source.
                if (wasLive && !entry.live && entry.summary) discard(entry, false);
                const discover = entry.plugin && !entry.cells?.length && !entry.core && now() >= (entry.discoveryAt || 0);
                entry.near = isEnabled && !wide && (discover ||
                    (!entry.core && !entry.cells?.length && intersects(near, entry)));
                if (entry.near && discover) discovering = true;
                if (isVisible && isEnabled && !wide) networks.push(entry);
                if (entry.live || entry.near || entry.summary) {
                    entry.source ||= transport.createSource(entry.id, entry.plugin, entry.feeds);
                    // Back to the detailed view: the positions counted meanwhile are shown at once.
                    if (entry.live && !wasLive && wasSummary && entry.positions) loadedPositions.push(entry);
                    if (entry.live) {
                        cancelPreload(entry);
                        const cached = preloaded.get(entry);
                        if (cached?.until > now() && !entry.positions) {
                            entry.positions = cached.snapshot;
                            loadedPositions.push(entry);
                        }
                        removePreloaded(entry);
                    }
                } else {
                    if (entry.source || (!isEnabled && (preloads.has(entry) || preloaded.has(entry)))) discard(entry, !isEnabled);
                    if (!isEnabled) entry.positionsRequested = false;
                    if (entry.core) warm.push(entry);
                }
            }
            warm.sort((a, b) => b.cachedAt - a.cachedAt);
            let retainedRecords = 0, retainedNetworks = 0;
            for (const entry of warm) {
                if (retainedNetworks >= maxWarmNetworks || retainedRecords + entry.coreRecords > maxWarmRecords) discard(entry, true);
                else {
                    retainedNetworks++;
                    retainedRecords += entry.coreRecords;
                }
            }
            context = { wide, area, networks, discovering, summary: [...summary], enabled: [...entries.values()].filter(enabled).length };
            onContext(context);
            for (const entry of loadedPositions) {
                if (entry.live && entry.positions) onData('positions', entry);
            }
            pump();
        }

        function removePreloaded(entry) {
            const cached = preloaded.get(entry);
            if (!cached) return;
            preloadedVehicles -= cached.snapshot.vehicles.size;
            preloaded.delete(entry);
        }

        function cancelPreload(entry) {
            const source = preloads.get(entry);
            if (!source) return;
            preloads.delete(entry);
            source.dispose();
        }

        function distanceFromView(entry) {
            const location = entry.location;
            return location ? Math.hypot(location.latitude - view.lat,
                wrap(location.longitude - view.lng) * Math.cos(view.lat * Math.PI / 180)) : Infinity;
        }

        function preload(entry) {
            entry.positionsRequested = true;
            const source = transport.createSource(entry.id, entry.plugin, entry.feeds);
            if (!source.available('vehpos')) {
                source.dispose();
                return;
            }
            preloads.set(entry, source);
            Promise.resolve().then(() => source.preloadPositions()).then(({ message, timing }) => {
                if (preloads.get(entry) !== source) return;
                const snapshot = transport.acceptVehiclePositions(null, message, now() / 1000, timing);
                const size = snapshot.vehicles.size;
                if (!size || size > maxPreloadedVehicles) return;
                while (preloadedVehicles + size > maxPreloadedVehicles) removePreloaded(preloaded.keys().next().value);
                preloaded.set(entry, { snapshot, until: now() + preloadLifetime });
                preloadedVehicles += size;
            }).catch(() => {
                // Opening the network still fetches live data and reports its own errors.
            }).finally(() => {
                if (preloads.get(entry) === source) cancelPreload(entry);
                pump();
            });
        }

        function task(entry, name, job) {
            const source = entry.source;
            const date = now() / 1000;
            if (name === 'positions') {
                entry.positionsRequested = true;
                runningPositions++;
            } else runningOther++;
            job.pending = true;
            let request;
            try {
                if (name === 'core') request = source.core();
                else if (name === 'schedule') request = source.activeTrips();
                else if (name === 'positions' && estimates(entry)) request = Promise.resolve(estimate(entry));
                else if (name === 'trips' && source.tripUpdates) request = source.tripUpdates();
                else request = source.realtime(types[name], name === 'positions');
            } catch (error) {
                request = Promise.reject(error);
            }
            Promise.resolve(request).then(data => {
                if (entry.source !== source) return;
                const time = now() / 1000;
                let value;
                switch (name) {
                    case 'core':
                        value = data.revision && data.revision === entry.core?.revision ? entry.core : data;
                        break;
                    case 'positions':
                        // An estimate waits for the timetable (and the trip updates); nothing changes meanwhile.
                        if (data === null) return;
                        value = data.estimated ? data : transport.acceptVehiclePositions(entry.positions, data.message, time, data.timing);
                        break;
                    case 'schedule':
                        value = data;
                        break;
                    case 'trips':
                        value = transport.acceptTripUpdates(entry.trips, source.tripUpdates ? data : transport.normalizeFeed(data), time);
                        break;
                    case 'serviceAlerts':
                        value = transport.acceptServiceAlerts(entry.serviceAlerts, data, time);
                        break;
                }
                if (name === 'positions' && !transport.isFresh(value?.order, time) &&
                    ![...(value?.vehicles.values() || [])].some(record => transport.isFresh(record.timestamp, time))) {
                    throw new Error('Positions trop anciennes');
                }
                if (name === 'trips' && !value) throw new Error('Horaires en temps réel trop anciens');
                if (name === 'serviceAlerts' && !transport.isFresh(value?.time, time, 600)) throw new Error('Alertes trop anciennes');
                const changed = entry[name] !== value;
                const recovered = entry.errors.delete(name);
                entry[name] = value;
                job.failures = 0;
                if (name === 'positions') {
                    entry.vehicleCount = value.vehicles.size;
                    entry.countedAt = now();
                }
                if (estimates(entry) && name !== 'positions') {
                    // A renewed timetable is read again; new inputs place the vehicles without waiting for the next tick.
                    if (name === 'core' && entry.schedule && entry.schedule.revision !== value.revision) {
                        entry.schedule = null;
                        const schedule = entry.jobs.get('schedule');
                        if (schedule && !schedule.pending) schedule.next = 0;
                    }
                    const positions = entry.jobs.get('positions');
                    if (positions && changed) {
                        if (positions.pending) positions.rerun = true;
                        else positions.next = 0;
                    }
                }
                if (name === 'core') {
                    entry.cachedAt = now();
                    if (changed) {
                        entry.coreRecords = Object.keys(value.stops).length + Object.keys(value.routes || {}).length +
                            Object.keys(value.calendar || {}).length + Object.keys(value.calendarDates || {}).length;
                        saveCoverage(entry, coverageFromStops(value.stops));
                    }
                }
                if (changed) onData(name, entry);
                else if (recovered) onData('recovered', entry);
            }).catch(error => {
                if (entry.source !== source || source.signal?.aborted) return;
                job.failures++;
                job.retryAfter = error?.retryAfter > 0 ? error.retryAfter * 1000 : 0;
                entry.errors.add(name);
                if (name === 'core' && entry.plugin && !entry.cells?.length) entry.discoveryAt = now() + 60000;
                onData('error', entry);
            }).finally(() => {
                if (name === 'positions') runningPositions--;
                else runningOther--;
                if (entry.source === source) {
                    job.pending = false;
                    let interval = name === 'core' ? intervals.core : name === 'schedule' ? scheduleInterval : source.interval(types[name], intervals[name]);
                    if (entry.summary && !entry.live) interval = Math.max(interval, summaryInterval);
                    const delay = job.failures ? Math.max(4000, job.retryAfter || 0, Math.min(60000, interval * Math.pow(2, job.failures))) : interval;
                    job.next = job.rerun ? now() : Math.max(now(), date * 1000) + delay;
                    job.rerun = false;
                    if (name === 'core') reconcile();
                    else pump();
                } else pump();
            });
        }

        function pump() {
            clearTimeout(timer);
            timer = null;
            if (hidden || stopped || !view) return;
            const time = now();
            let next = Infinity;
            for (const [entry, cached] of preloaded) {
                if (cached.until <= time) removePreloaded(entry);
                else next = Math.min(next, cached.until);
            }
            const queue = [];
            const pinned = new Set(pins.values());
            for (const entry of entries.values()) {
                if (!entry.source) {
                    if (enabled(entry) && !context.wide && entry.plugin && entry.discoveryAt > time) next = Math.min(next, entry.discoveryAt);
                    continue;
                }
                const estimated = estimates(entry);
                // Counting the vehicles of a GPS network needs its positions only.
                const names = entry.summary && !entry.live && !estimated ? [] : ['core'];
                if (entry.live || entry.summary) {
                    for (const [name, type] of Object.entries(types)) {
                        if (!entry.source.available(type)) continue;
                        if (name === 'serviceAlerts' && (!entry.live || !alertsFor.has(entry.id))) continue;
                        if (name === 'trips' && !entry.live && !estimated) continue;
                        names.push(name);
                    }
                    if (estimated) names.push('schedule', 'positions');
                }
                for (const name of names) {
                    if (!entry.jobs.has(name)) entry.jobs.set(name, { failures: 0, next: name === 'core' && entry.core ? entry.cachedAt + intervals.core : 0 });
                    const job = entry.jobs.get(name);
                    if (job.pending) continue;
                    if (job.next > time) next = Math.min(next, job.next);
                    else {
                        const starting = job.next === 0 && !entry[name];
                        const priority = entry.live ? (starting && name !== 'trips' ? 0 : 1) : 2;
                        const distance = pinned.has(entry.id) ? -1 : distanceFromView(entry);
                        queue.push({ entry, name, job, priority, distance });
                    }
                }
            }
            // Metadata and trip updates cannot fill the slots reserved for GPS positions.
            queue.sort((a, b) => Number(b.name === 'positions') - Number(a.name === 'positions') ||
                a.priority - b.priority || a.job.next - b.job.next || a.distance - b.distance);
            for (const { entry, name, job } of queue) {
                if (runningPositions + runningOther >= maxParallel) break;
                if (name === 'positions' ? runningPositions >= maxParallelPositions : runningOther >= maxParallelOther) continue;
                task(entry, name, job);
            }
            if (preloads.size < maxParallelPreloads) {
                const base = [], nearest = [];
                for (const entry of entries.values()) {
                    if (entry.live || entry.summary || entry.hasPositions === false || entry.feeds?.vehpos === null || !enabled(entry)) continue;
                    const distance = distanceFromView(entry);
                    if (!entry.catalog) { if (!entry.positionsRequested) base.push({ entry, distance }); }
                    else if (distance <= maxPreloadDistance) nearest.push({ entry, distance });
                }
                // Catalogue: only the nearest networks are candidates; a remote one is never preloaded.
                nearest.sort((a, b) => a.distance - b.distance);
                const remaining = [...base, ...nearest.slice(0, maxPreloadCandidates).filter(item => !item.entry.positionsRequested)]
                    .sort((a, b) => a.distance - b.distance).map(item => item.entry);
                for (const entry of remaining.slice(0, maxParallelPreloads - preloads.size)) preload(entry);
            }
            if (next < Infinity) {
                timer = setTimeout(() => {
                    if ([...entries.values()].some(entry => entry.discoveryAt && entry.discoveryAt <= now() &&
                        !entry.source && !entry.core && enabled(entry) && !context.wide)) reconcile();
                    else pump();
                }, Math.max(20, next - now()));
            }
        }

        return {
            register, entries, enabled, get context() { return context; },
            applyCoverage(indexes) {
                for (const [id, index] of Object.entries(indexes || {})) {
                    const entry = entries.get(id);
                    if (!entry || entry.plugin || entry.core || !Array.isArray(index.cells) ||
                        !index.cells.length || index.cells.length > 100000 || !index.cells.every(Number.isSafeInteger) ||
                        now() - index.generated * 1000 > coverageLifetime) continue;
                    saveCoverage(entry, index.cells);
                }
                reconcile();
            },
            setView(next) { view = next; reconcile(); },
            observeAlerts(ids) {
                const next = new Set(ids);
                if (alertsFor.size === next.size && ids.every(id => alertsFor.has(id))) return;
                alertsFor = next;
                pump();
            },
            pin(reason, id) {
                if ((pins.get(reason) || null) === (id || null)) return;
                if (id) pins.set(reason, id); else pins.delete(reason);
                reconcile();
            },
            setHidden(value) {
                hidden = value;
                if (hidden) {
                    for (const entry of preloads.keys()) {
                        entry.positionsRequested = false;
                        cancelPreload(entry);
                    }
                    for (const entry of preloaded.keys()) removePreloaded(entry);
                }
                pump();
            },
            updatePreferences() { official = read(storage, preferencesKey); reconcile(); },
            setOfficial(ids, value) {
                if (!ids.length) return;
                for (const id of ids) {
                    if (entries.get(id)?.record) continue;
                    if (value) delete official[id]; else official[id] = false;
                }
                persistPreferences(JSON.stringify(official));
                reconcile();
            },
            setCustom(id, value) {
                const entry = entries.get(id);
                if (entry?.record) entry.override = value;
                reconcile();
            },
            refresh() {
                for (const entry of entries.values()) for (const job of entry.jobs.values()) job.next = 0;
                reconcile();
            },
            dispose() {
                stopped = true;
                clearTimeout(timer);
                for (const entry of entries.values()) discard(entry, true);
                entries.clear();
                pins.clear();
                context = { networks: [], area: [], wide: false, enabled: 0 };
            }
        };
    }

    const api = { create, key, split, coverageFromStops, viewBounds, mapPosition, preferencesKey };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else scope.MultiNetwork = api;
})(globalThis);
