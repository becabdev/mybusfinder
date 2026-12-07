// code généré par ia, controle OK (07/12/2026)


(function (scope) {
    'use strict';

    const DAY = 86400;
    const REALTIME_MAX_AGE = 90;
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const formatters = new Map();
    const serviceStarts = new Map();
    const servicesByCore = new WeakMap();
    const liveByFeed = new WeakMap();
    const noUpdates = Object.freeze([]);

    function timeSeconds(value) {
        const match = /^(\d{1,3}):([0-5]\d):([0-5]\d)$/.exec(value || '');
        return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
    }

    function finiteNumber(value) {
        if (value == null || value === '' || typeof value === 'boolean') return null;
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function timestamp(value) {
        const number = finiteNumber(value);
        return Number.isSafeInteger(number) && number > 0 && number <= 8640000000000 ? number : null;
    }

    // The GTFS agency time zone wins; the network document's time zone (MBF `network.timezone`) is the fallback.
    function timezone(value, fallback) {
        for (const zone of [value, fallback]) {
            if (!zone) continue;
            try {
                new Intl.DateTimeFormat('en', { timeZone: zone });
                return zone;
            } catch (error) {
                console.warn('Fuseau GTFS invalide', zone, error);
            }
        }
        return 'Europe/Paris';
    }

    function formatter(zone, type) {
        const key = zone + ':' + type;
        if (!formatters.has(key)) {
            if (formatters.size >= 48) formatters.delete(formatters.keys().next().value);
            const date = { year: 'numeric', month: '2-digit', day: '2-digit' };
            const time = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
            const fields = type === 'date' ? date : type === 'time' ? time : { ...date, ...time };
            formatters.set(key, new Intl.DateTimeFormat('en-GB', { timeZone: zone, ...fields }));
        }
        return formatters.get(key);
    }

    function dateParts(time, zone, type) {
        return Object.fromEntries(formatter(zone, type).formatToParts(time * 1000).map(part => [part.type, part.value]));
    }

    function dateKey(time, zone) {
        const { year, month, day } = dateParts(time, zone, 'date');
        return year + month + day;
    }

    function utcDate(date) {
        if (!/^\d{8}$/.test(date || '')) return NaN;
        const time = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8));
        return new Date(time).toISOString().slice(0, 10).replace(/-/g, '') === date ? time : NaN;
    }

    function shiftDate(date, offset) {
        return new Date(utcDate(date) + offset * DAY * 1000).toISOString().slice(0, 10).replace(/-/g, '');
    }

    function serviceStart(date, zone) {
        const key = zone + ':' + date;
        if (serviceStarts.has(key)) return serviceStarts.get(key);
        const utcNoon = utcDate(date) / 1000 + DAY / 2;
        if (!Number.isFinite(utcNoon)) return NaN;
        let noon = utcNoon;
        for (let i = 0; i < 3; i++) {
            const { year, month, day, hour, minute, second } = dateParts(noon, zone, 'both');
            const local = Date.UTC(+year, +month - 1, +day, +hour % 24, +minute, +second) / 1000;
            if (local === utcNoon) break;
            noon += utcNoon - local;
        }
        const start = noon - DAY / 2;
        if (serviceStarts.size >= 128) serviceStarts.delete(serviceStarts.keys().next().value);
        serviceStarts.set(key, start);
        return start;
    }

    function formatTime(time, zone, separator = ':') {
        const { hour, minute } = dateParts(time, zone, 'time');
        return String(+hour % 24).padStart(2, '0') + separator + minute;
    }

    function activeServices(core, date) {
        const ids = new Set();
        const day = days[new Date(utcDate(date)).getUTCDay()];
        for (const [id, calendar] of Object.entries(core.calendar || {})) {
            if (calendar.start_date <= date && date <= calendar.end_date && String(calendar[day]) === '1') ids.add(id);
        }
        const exceptions = core.calendarDates?.[date];
        for (const id of exceptions?.added || []) ids.add(String(id));
        for (const id of exceptions?.removed || []) ids.delete(String(id));
        return ids;
    }

    function servicesOn(core, date) {
        let dates = servicesByCore.get(core);
        if (!dates) servicesByCore.set(core, dates = new Map());
        if (!dates.has(date)) {
            if (dates.size >= 96) dates.delete(dates.keys().next().value);
            dates.set(date, activeServices(core, date));
        }
        return dates.get(date);
    }

    const tripRelationships = {
        0: 'SCHEDULED', 1: 'ADDED', 2: 'UNSCHEDULED', 3: 'CANCELED',
        5: 'REPLACEMENT', 6: 'DUPLICATED', 7: 'DELETED', 8: 'NEW'
    };
    const stopRelationships = { 0: 'SCHEDULED', 1: 'SKIPPED', 2: 'NO_DATA', 3: 'UNSCHEDULED' };
    const relationship = (value, values) => value == null ? 'SCHEDULED' : values[value] || String(value).toUpperCase();
    const removed = update => ['CANCELED', 'DELETED', 'REPLACEMENT'].includes(update?.relationship);
    const extra = update => ['NEW', 'ADDED', 'REPLACEMENT', 'DUPLICATED', 'UNSCHEDULED'].includes(update.relationship);
    const event = value => ({ time: timestamp(value?.time), delay: finiteNumber(value?.delay),
        uncertainty: finiteNumber(value?.uncertainty) });

    function normalizeFeed(message) {
        if (!message?.header || !Array.isArray(message.entity)) throw new Error('Flux GTFS-RT invalide');
        if (message.header.incrementality === 1 || message.header.incrementality === 'DIFFERENTIAL') {
            throw new Error('Flux GTFS-RT différentiel indisponible');
        }
        if (message.entity.length && !message.entity.some(entity => entity?.tripUpdate || entity?.isDeleted)) {
            throw new Error('Le flux ne contient pas de mises à jour de courses');
        }
        const feedTimestamp = timestamp(message.header.timestamp);
        const updates = new Map();
        for (const entity of message.entity) {
            const update = entity?.tripUpdate;
            const trip = update?.trip;
            if (entity?.isDeleted || !trip) continue;
            const type = relationship(trip.scheduleRelationship, tripRelationships);
            const properties = update.tripProperties;
            const duplicate = type === 'DUPLICATED';
            const startDate = duplicate ? properties?.startDate : trip.startDate;
            const startTime = duplicate ? properties?.startTime : trip.startTime;
            if ((startDate && !Number.isFinite(utcDate(startDate))) || (startTime && timeSeconds(startTime) === null)) continue;
            const tripId = duplicate ? properties?.tripId : trip.tripId;
            if (!tripId && !(type === 'SCHEDULED' && trip.routeId && trip.directionId != null && startDate && startTime)) continue;
            if (duplicate && (!trip.tripId || !startDate || !startTime)) continue;
            const stops = [];
            for (const stop of update.stopTimeUpdate || []) {
                if (!stop) continue;
                const stopId = stop.stopId || '';
                const rawSequence = finiteNumber(stop.stopSequence);
                const sequence = Number.isSafeInteger(rawSequence) && rawSequence >= 0 ? rawSequence : null;
                if (!stopId && sequence === null) continue;
                stops.push({
                    stopId, sequence, assignedStopId: stop.stopTimeProperties?.assignedStopId || '',
                    relationship: relationship(stop.scheduleRelationship, stopRelationships),
                    arrival: event(stop.arrival), departure: event(stop.departure),
                    pickupType: stop.stopTimeProperties?.pickupType, dropOffType: stop.stopTimeProperties?.dropOffType
                });
            }
            const item = {
                tripId: tripId || '', templateId: trip.tripId || '', routeId: trip.routeId || '',
                directionId: trip.directionId ?? null, startDate: startDate || '', startTime: timeSeconds(startTime),
                relationship: type, delay: finiteNumber(update.delay), timestamp: timestamp(update.timestamp) ?? feedTimestamp,
                vehicleId: update.vehicle?.id || null, vehicleLabel: update.vehicle?.label || null, stops
            };
            const key = JSON.stringify([item.tripId, item.startDate, item.startTime, item.tripId ? '' : item.routeId,
                item.tripId ? null : item.directionId, item.vehicleId]);
            item.key = key;
            const old = updates.get(key);
            if (!old || item.timestamp > old.timestamp || (item.timestamp === old.timestamp && removed(item))) updates.set(key, item);
        }
        return { timestamp: feedTimestamp, updates: [...updates.values()] };
    }

    function isFresh(time, now, maxAge = REALTIME_MAX_AGE) {
        return time != null && time <= now + 30 && time >= now - maxAge;
    }

    function liveUpdates(feed, now) {
        if (!feed || (feed.order == null && feed.timestamp !== null && !isFresh(feed.timestamp, now))) return noUpdates;
        const old = liveByFeed.get(feed);
        if (old && old.now <= now && now < old.until) return old.updates;
        const updates = [];
        let until = Infinity;
        for (const update of feed.updates) {
            const time = update.timestamp;
            if (isFresh(time, now)) {
                updates.push(update);
                // An observation is still valid exactly at its expiry.
                until = Math.min(until, time + REALTIME_MAX_AGE);
            } else if (time != null && time > now + 30) {
                until = Math.min(until, time - 30);
            }
        }
        liveByFeed.set(feed, { now, until, updates });
        return updates;
    }

    function snapshotTimestamp(time, entities, now) {
        if (isFresh(time, now) || time > now + 30) return time;
        let latest = null;
        for (const entity of entities) {
            if (isFresh(entity.timestamp, now) && (latest === null || entity.timestamp > latest)) latest = entity.timestamp;
        }
        return latest;
    }

    function validateSnapshot(time, previous, now, maxAge) {
        if (!isFresh(time, now, maxAge)) throw new Error('Flux GTFS-RT sans horodatage exploitable ou obsolète');
        if (previous != null && time < previous) throw new Error('Instantané GTFS-RT plus ancien que le dernier reçu');
        return time !== previous;
    }

    function acceptTripUpdates(previous, feed, now) {
        const order = snapshotTimestamp(feed.timestamp, feed.updates, now);
        if (!validateSnapshot(order, previous?.order, now)) {
            const incoming = new Map(feed.updates.map(item => [item.key, item]));
            let changed = false;
            const updates = previous.updates.map(old => {
                const next = incoming.get(old.key);
                if (!(next?.timestamp > old.timestamp) || !isFresh(next.timestamp, now)) return old;
                changed = true;
                return next;
            });
            return changed ? { ...previous, updates } : previous;
        }
        const prior = new Map((previous?.updates || []).map(item => [item.key, item]));
        return {
            ...feed, order,
            updates: feed.updates.map(update => {
                const old = prior.get(update.key);
                return old && old.timestamp > update.timestamp && isFresh(old.timestamp, now) ? old : update;
            })
        };
    }

    function sameTripDescriptor(a, b) {
        return a === b || (a && b && a.tripId === b.tripId && a.routeId === b.routeId &&
            a.directionId === b.directionId && a.startDate === b.startDate && a.startTime === b.startTime &&
            a.scheduleRelationship === b.scheduleRelationship);
    }

    function repeatedVehiclePosition(old, next) {
        if (old.identity !== next.identity || old.timestamp !== next.timestamp || old.measuredAt !== next.measuredAt ||
            old.latitude !== next.latitude || old.longitude !== next.longitude) return;
        const a = old.vehicle, b = next.vehicle;
        if (!sameTripDescriptor(a.trip, b.trip)) return;
        const unchanged = a.currentStatus === b.currentStatus && a.currentStopSequence === b.currentStopSequence &&
            a.stopId === b.stopId && a.occupancyStatus === b.occupancyStatus && a.occupancyPercentage === b.occupancyPercentage &&
            a.congestionLevel === b.congestionLevel && a.vehicle?.label === b.vehicle?.label &&
            a.vehicle?.licensePlate === b.vehicle?.licensePlate && a.vehicle?.wheelchairAccessible === b.vehicle?.wheelchairAccessible &&
            a.position.speed === b.position.speed && a.position.bearing === b.position.bearing && a.position.odometer === b.position.odometer;
        return unchanged ? old : { ...old, vehicle: b };
    }

    function acceptVehiclePositions(previous, message, now, timing = null) {
        if (message.header.incrementality === 1 || message.header.incrementality === 'DIFFERENTIAL') {
            throw new Error('Flux de positions différentiel');
        }
        if (message.entity.length && !message.entity.some(entity => entity.vehicle || entity.isDeleted)) {
            throw new Error('Le flux ne contient pas de positions');
        }
        const time = timestamp(message.header.timestamp);
        const receivedAt = timing?.receivedAt ?? now;
        // A publisher can reuse an old header while the onboard GPS continues reporting.
        const useHeader = isFresh(time, now) || time > now + 30;
        let latest = useHeader ? time : null;
        const vehicles = new Map();
        const vehicleIds = new Set();
        for (const { vehicle } of message.entity) if (vehicle?.vehicle?.id) vehicleIds.add(vehicle.vehicle.id);
        for (const entity of message.entity) {
            const vehicle = entity.vehicle;
            const type = relationship(vehicle?.trip?.scheduleRelationship, tripRelationships);
            if (!vehicle || entity.isDeleted || type === 'CANCELED' || type === 'DELETED') continue;
            const vehicleId = vehicle.vehicle?.id;
            const fallback = entity.id ? 'feed-entity:' + entity.id : vehicle.vehicle?.label && 'feed-label:' + vehicle.vehicle.label;
            let id = vehicleId || fallback;
            if (!id) continue;
            if (!vehicleId) while (vehicleIds.has(id)) id = ':' + id;
            const identity = vehicleId ? JSON.stringify(['vehicle', vehicleId]) : fallback;
            const latitude = finiteNumber(vehicle.position?.latitude);
            const longitude = finiteNumber(vehicle.position?.longitude);
            const measured = timestamp(vehicle.timestamp);
            const positionTime = measured ?? time;
            if (latitude === null || longitude === null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 ||
                !isFresh(positionTime, now)) continue;
            if (!useHeader && (latest === null || latest < positionTime)) latest = positionTime;
            const old = vehicles.get(id);
            if (!old || old.timestamp <= positionTime) vehicles.set(id, {
                identity, vehicle, latitude, longitude, timestamp: positionTime, measuredAt: measured,
                feedTimestamp: time, receivedAt, proxyFetchedAt: timing?.proxyFetchedAt,
                cacheAge: timing?.cacheAge, requestDuration: timing?.requestDuration
            });
        }
        if (!validateSnapshot(latest, previous?.order, now)) {
            if (!previous) return previous;
            // Some publishers reuse the header timestamp while GPS or vehicle status advances.
            let advanced;
            for (const [id, position] of vehicles) {
                const old = previous.vehicles.get(id);
                if (!old || old.identity !== position.identity) continue;
                const next = position.measuredAt > old.timestamp ? position : repeatedVehiclePosition(old, position);
                if (!next || next === old) continue;
                advanced ??= new Map(previous.vehicles);
                advanced.set(id, next);
            }
            return advanced ? { order: latest, vehicles: advanced } : previous;
        }
        for (const [id, position] of vehicles) {
            const old = previous?.vehicles.get(id);
            if (old?.identity !== position.identity) continue;
            if (old.timestamp > position.timestamp && isFresh(old.timestamp, now)) vehicles.set(id, old);
            else {
                const repeated = repeatedVehiclePosition(old, position);
                if (repeated) vehicles.set(id, repeated);
            }
        }
        return { order: latest, vehicles };
    }

    function acceptServiceAlerts(previous, message, now) {
        const time = timestamp(message.header.timestamp);
        if (message.header.incrementality === 1) throw new Error('Flux d’alertes différentiel');
        if (!validateSnapshot(time, previous?.time, now, 600)) return previous;
        const entities = new Map();
        for (const entity of message.entity) {
            if (entity.alert && !entity.isDeleted) entities.set(entity.id, entity.alert);
        }
        return { time, entities };
    }

    function activeServiceAlerts(snapshot, now) {
        if (!snapshot || !isFresh(snapshot.time, now, 600)) return [];
        return [...snapshot.entities].filter(([, alert]) => !alert.activePeriod?.length ||
            alert.activePeriod.some(period => now >= (timestamp(period.start) ?? 0) && now < (timestamp(period.end) ?? Infinity)));
    }

    function localizedAlertText(translated, lang) {
        const entries = translated?.translation?.filter(item => item.text?.trim()) || [];
        return (entries.find(item => item.language?.split('-')[0] === lang) || entries[0])?.text.trim() || '';
    }

    function minutesUntil(time, now) {
        return time == null || time < now ? null : Math.ceil((time - now) / 60);
    }

    function observedStopSequence(stops, position) {
        if (position.currentStopSequence != null) return position.currentStopSequence;
        let match;
        for (const stop of stops) {
            if (stop.stopId !== position.stopId) continue;
            if (match) return null;
            match = stop;
        }
        return match?.sequence ?? null;
    }

    function scanVehicleUpcomingStops(stops, position, now, minimumSequence, observed, visit, stopIds) {
        const sequence = Math.max(observed ?? -Infinity, minimumSequence ?? -Infinity);
        for (const stop of stops) {
            if (stop.sequence != null && stop.sequence < sequence) continue;
            if (stopIds && !stopIds.has(stop.stopId)) continue;
            const atStop = position.currentStatus === 1 && observed != null && observed === sequence && stop.sequence === observed;
            const time = stop.arrivalTime ?? stop.departureTime;
            const remaining = minutesUntil(time, now);
            if (!atStop && remaining === null && (time !== null || !Number.isFinite(sequence))) continue;
            if (visit(stop, time, remaining, atStop)) return true;
        }
        return false;
    }

    function vehicleUpcomingStops(stops, position, now, minimumSequence, observed = observedStopSequence(stops, position)) {
        const upcoming = [];
        scanVehicleUpcomingStops(stops, position, now, minimumSequence, observed, (stop, time, remaining, atStop) => {
            upcoming.push({ ...stop, time, remaining, atStop, computedDelay: stop.delay });
        });
        return upcoming;
    }

    function vehicleServesUpcomingStop(stops, position, now, minimumSequence, observed, stopIds) {
        return scanVehicleUpcomingStops(stops, position, now, minimumSequence, observed, () => true, stopIds);
    }

    function createPoll(task, interval, maxInterval = interval) {
        let timer, running, stopped = false, paused = false, delay = interval;
        function schedule(ms) {
            if (stopped || paused) return;
            clearTimeout(timer);
            timer = setTimeout(run, ms);
        }
        function run() {
            if (stopped || paused || running) return running;
            clearTimeout(timer);
            running = Promise.resolve().then(() => stopped || paused ? undefined : task()).then(ok => {
                delay = ok === false ? Math.min(maxInterval, Math.ceil(delay * 1.5)) : interval;
            }).catch(error => {
                delay = Math.min(maxInterval, Math.ceil(delay * 1.5));
                console.warn('Actualisation des transports indisponible', error);
            }).finally(() => {
                running = null;
                schedule(typeof document !== 'undefined' && document.hidden ? Math.max(delay, 15000) : delay);
            });
            return running;
        }
        return {
            run,
            setPaused(value) {
                if (paused === value) return;
                paused = value;
                if (paused) clearTimeout(timer);
                else void run();
            },
            stop() { stopped = true; clearTimeout(timer); }
        };
    }

    function normalizeRoute(data) {
        if (!Array.isArray(data?.trips) || !data.stopTimes || typeof data.stopTimes !== 'object') {
            throw new Error('Horaires de ligne invalides');
        }
        const journeys = new Map();
        const tripsByStop = new Map();
        for (const trip of data.trips) {
            if (typeof trip?.trip_id !== 'string' || !trip.trip_id) continue;
            const rows = Object.hasOwn(data.stopTimes, trip.trip_id) ? data.stopTimes[trip.trip_id] : null;
            if (!Array.isArray(rows) || !rows.length) continue;
            const valid = row => typeof row?.stop_id === 'string' && row.stop_id && Number.isInteger(row.stop_sequence);
            let previousSequence = -Infinity;
            let ordered = true;
            for (const row of rows) {
                if (!valid(row) || row.stop_sequence < previousSequence) {
                    ordered = false;
                    break;
                }
                previousSequence = row.stop_sequence;
            }
            const stops = ordered ? rows : rows.filter(valid).sort((a, b) => a.stop_sequence - b.stop_sequence);
            if (!stops.length) continue;
            const tripId = String(trip.trip_id);
            const frequencies = Object.hasOwn(data.frequencies || {}, tripId) ? data.frequencies[tripId] : null;
            const slots = Array.isArray(frequencies) ? (frequencies.every(Boolean) ? frequencies : frequencies.filter(Boolean)) : [];
            journeys.set(tripId, { trip, stops, frequencies: slots });
            for (const stopId of new Set(stops.map(stop => stop.stop_id))) {
                if (!tripsByStop.has(stopId)) tripsByStop.set(stopId, []);
                tripsByStop.get(stopId).push(tripId);
            }
        }
        return { ...data, journeys, tripsByStop };
    }

    function matchUpdates(stops, updates) {
        if (!updates?.length) return new Map();
        const bySequence = new Map();
        const byId = new Map();
        for (const stop of stops) {
            bySequence.set(stop.stop_sequence, stop);
            byId.set(stop.stop_id, byId.has(stop.stop_id) ? null : stop);
        }
        const result = new Map();
        for (const update of updates) {
            const stop = update.sequence !== null ? bySequence.get(update.sequence) : byId.get(update.stopId);
            if (!stop || (update.stopId && update.stopId !== stop.stop_id && update.stopId !== update.assignedStopId)) continue;
            result.set(stop.stop_sequence, update);
        }
        return result;
    }

    function stopTimesAt(stop, base, shift) {
        const arrival = timeSeconds(stop.arrival_time);
        const departure = timeSeconds(stop.departure_time);
        return {
            arrival: arrival === null ? null : base + arrival + shift,
            departure: departure === null ? null : base + departure + shift
        };
    }

    function predict(event, planned, fallbackDelay) {
        if (event?.time != null) return event.time;
        if (planned === null) return null;
        return planned + (event?.delay ?? fallbackDelay ?? 0);
    }

    function measuredTime(event) {
        return event?.uncertainty === 0 ? event.time : null;
    }

    function lastPassengerStop(stops) {
        let index = stops.length - 1;
        while (index >= 0 && (stops[index].dropoff === false || String(stops[index].drop_off_type) === '1')) index--;
        return index;
    }

    function staticDepartureStops(stops, targeted) {
        let terminal = stops.length - 1;
        while (terminal >= 0 && String(stops[terminal].drop_off_type) === '1') terminal--;
        if (terminal < 0) return [];
        const result = [];
        for (let index = 0; index < terminal; index++) {
            const stop = stops[index];
            if (targeted.has(stop.stop_id) && String(stop.pickup_type) !== '1') result.push(stop);
        }
        if (result.length) result.push(stops[terminal]);
        return result;
    }

    function applyUpdate(journey, base, shift, update, core, stops = journey.stops) {
        const changes = matchUpdates(stops, update?.stops);
        let delay = update?.delay ?? null;
        const result = [];
        for (const stop of stops) {
            const change = changes.get(stop.stop_sequence);
            if (change?.relationship === 'SKIPPED') continue;
            if (change?.relationship === 'NO_DATA') delay = null;
            const arrival = change?.relationship === 'NO_DATA' ? null : change?.arrival;
            const departure = change?.relationship === 'NO_DATA' ? null : change?.departure;
            const planned = stopTimesAt(stop, base, shift);
            const arrivalDelay = arrival?.time != null && planned.arrival !== null
                ? arrival.time - planned.arrival : arrival?.delay;
            const departureDelay = departure?.time != null && planned.departure !== null
                ? departure.time - planned.departure : departure?.delay;
            const arrivalTime = predict(arrival, planned.arrival, departureDelay ?? delay);
            const departureTime = predict(departure, planned.departure, arrivalDelay ?? delay);
            const hasPrediction = arrival?.time != null || departure?.time != null ||
                (arrivalDelay ?? departureDelay ?? delay) != null;
            delay = departureDelay ?? arrivalDelay ?? delay;
            result.push({
                stopId: change?.assignedStopId && Object.hasOwn(core.stops || {}, change.assignedStopId)
                    ? change.assignedStopId : stop.stop_id,
                sequence: stop.stop_sequence, headsign: stop.stop_headsign,
                pickup: String(stop.pickup_type) !== '1', dropoff: String(stop.drop_off_type) !== '1',
                arrivalTime, departureTime, measuredArrival: measuredTime(arrival), measuredDeparture: measuredTime(departure),
                realtime: !!update && hasPrediction,
                delay: hasPrediction && planned.departure !== null && departureTime !== null ? departureTime - planned.departure
                    : hasPrediction && planned.arrival !== null && arrivalTime !== null ? arrivalTime - planned.arrival : null
            });
        }
        return result;
    }

    function frequencyStarts(frequencies, min = 0, max = Infinity) {
        const starts = new Set();
        for (const frequency of frequencies) {
            if (String(frequency.exact_times) !== '1') continue;
            const start = timeSeconds(frequency.start_time);
            const end = timeSeconds(frequency.end_time);
            const headway = Number(frequency.headway_secs);
            if (start === null || end === null || !Number.isInteger(headway) || headway < 1) continue;
            const begin = start + Math.max(0, Math.ceil((min - start) / headway)) * headway;
            for (let time = begin; time < end && time <= max; time += headway) starts.add(time);
        }
        return [...starts];
    }

    function firstTime(journey) {
        const stop = journey.stops[0];
        return timeSeconds(stop?.departure_time) ?? timeSeconds(stop?.arrival_time);
    }

    function lastTime(journey) {
        for (let index = journey.stops.length - 1; index >= 0; index--) {
            const stop = journey.stops[index];
            const time = timeSeconds(stop.departure_time) ?? timeSeconds(stop.arrival_time);
            if (time !== null) return time;
        }
        return null;
    }

    function direction(value) {
        return value === 0 || value === 1 || value === '0' || value === '1' ? String(value) : 'unknown';
    }

    function updateMatchesJourney(update, journey) {
        const trip = journey.trip;
        return (!update.routeId || update.routeId === trip.route_id)
            && (update.directionId == null || trip.direction_id === '' || trip.direction_id == null ||
                String(update.directionId) === String(trip.direction_id));
    }

    function instanceForUpdate(update, journey, instances) {
        const eligible = instances.filter(instance => (!update.startDate || update.startDate === instance.date)
            && (update.startTime === null || update.startTime === instance.start));
        if (!eligible.length || (journey.frequencies.length && update.startTime === null)) return null;
        if (update.startDate && eligible.length === 1) return eligible[0];
        const changes = matchUpdates(journey.stops, update.stops);
        const anchor = journey.stops.find(stop => {
            const change = changes.get(stop.stop_sequence);
            return change?.departure.time != null || change?.arrival.time != null;
        });
        const change = changes.get(anchor?.stop_sequence);
        const observed = change?.departure.time ?? change?.arrival.time ?? update.timestamp;
        if (observed === null) return null;
        const ranked = eligible.map(instance => {
            const planned = anchor && stopTimesAt(anchor, instance.base, instance.shift);
            const begin = planned ? (change.departure.time != null ? planned.departure : planned.arrival) : instance.base + instance.start;
            const end = planned ? begin : instance.base + instance.shift + (lastTime(journey) ?? instance.start);
            return { instance, distance: begin === null ? Infinity : Math.max(begin - observed, observed - end, 0) };
        }).sort((a, b) => a.distance - b.distance);
        return ranked[0].distance <= 6 * 3600 && ranked[0].distance !== ranked[1]?.distance ? ranked[0].instance : null;
    }

    function explicitStops(update, core) {
        return update.stops.filter(stop => stop.stopId && Object.hasOwn(core.stops || {}, stop.assignedStopId || stop.stopId)
            && stop.relationship !== 'SKIPPED' && stop.relationship !== 'NO_DATA')
            .map(stop => ({
                stopId: stop.assignedStopId || stop.stopId, sequence: stop.sequence,
                pickup: String(stop.pickupType) !== '1', dropoff: String(stop.dropOffType) !== '1',
                arrivalTime: stop.arrival.time, departureTime: stop.departure.time,
                measuredArrival: measuredTime(stop.arrival), measuredDeparture: measuredTime(stop.departure),
                realtime: true, delay: null
            })).sort((a, b) => (a.sequence ?? Infinity) - (b.sequence ?? Infinity));
    }

    function vehicleJourney(core, journey, descriptor, updates, now, { vehicleId, positionTime = now } = {}) {
        const tripId = descriptor?.tripId;
        if (!tripId) return { stops: [], destination: '' };
        const candidates = (updates.get(tripId) || []).filter(update => update.tripId === tripId &&
            (!descriptor.routeId || !update.routeId || update.routeId === descriptor.routeId) &&
            (descriptor.directionId == null || update.directionId == null || direction(descriptor.directionId) === direction(update.directionId)) &&
            (vehicleId === undefined || !update.vehicleId || vehicleId === update.vehicleId) &&
            (!descriptor.startDate || !update.startDate || descriptor.startDate === update.startDate) &&
            (!descriptor.startTime || update.startTime === null || timeSeconds(descriptor.startTime) === update.startTime));
        let update = candidates.length === 1 ? candidates[0] : null;
        const matchingStatic = journey && updateMatchesJourney(descriptor, journey);
        if (!matchingStatic) {
            if (update?.startDate && !descriptor.startDate && (!vehicleId || update.vehicleId !== vehicleId)) update = null;
            if (update && ['CANCELED', 'DELETED'].includes(update.relationship)) return { stops: [], destination: '', canceled: true };
            const stops = update ? explicitStops(update, core) : [];
            const last = update && ['NEW', 'REPLACEMENT'].includes(update.relationship) ? stops[stops.length - 1] : null;
            return { stops, date: update?.startDate, startTime: update?.startTime,
                routeId: update?.routeId, directionId: update?.directionId,
                destination: core.stops?.[last?.stopId]?.n || '' };
        }

        const { trip, stops, frequencies } = journey;
        const first = firstTime(journey);
        const routeId = trip.route_id;
        const directionId = trip.direction_id;
        const last = stops[stops.length - 1];
        const destination = trip.trip_headsign || core.stops?.[last.stop_id]?.n || '';
        const type = relationship(descriptor.scheduleRelationship, tripRelationships);
        const shapeId = ['SCHEDULED', 'DUPLICATED'].includes(type) ? trip.shape_id : null;
        const details = { routeId, directionId, destination };
        // The trip's geometry is independent of the scheduled instance and its absolute times.
        const unresolved = { ...details, stops: [], shapeId: candidates.some(candidate =>
            removed(candidate) || ['NEW', 'ADDED', 'REPLACEMENT'].includes(candidate.relationship)) ? null : shapeId };
        if (first === null) return unresolved;
        const start = timeSeconds(descriptor.startTime) ?? (frequencies?.length || update?.relationship === 'DUPLICATED'
            ? update?.startTime ?? null : first);
        if (start === null) return unresolved;
        const date = descriptor.startDate || (update?.relationship === 'DUPLICATED' ? update.startDate : '');
        const duration = Math.max(0, (lastTime(journey) ?? first) - first);
        const daysBack = Math.ceil((start + duration) / DAY);
        const today = date ? null : dateKey(positionTime, core.timezone);
        const dates = date ? [date] : Array.from({ length: daysBack + 2 }, (_, i) => shiftDate(today, i - daysBack));
        const instances = dates.filter(date => servicesOn(core, date).has(String(trip.service_id)) || update?.relationship === 'DUPLICATED')
            .map(date => ({ date, start, base: serviceStart(date, core.timezone), shift: start - first }));
        const instance = instanceForUpdate({ startDate: date, startTime: start, timestamp: positionTime }, journey, instances);
        if (!instance) return unresolved;
        update = candidates.filter(candidate => instanceForUpdate(candidate, journey, instances) === instance)
            .sort((a, b) => b.timestamp - a.timestamp || Number(removed(b)) - Number(removed(a)))[0];
        if (update && ['CANCELED', 'DELETED'].includes(update.relationship)) return { stops: [], destination: '', canceled: true };
        if (update && ['NEW', 'ADDED', 'REPLACEMENT'].includes(update.relationship)) {
            const stops = explicitStops(update, core);
            const last = update.relationship === 'ADDED' ? null : stops[stops.length - 1];
            return { ...details, date: instance.date, startTime: instance.start, stops, destination: core.stops?.[last?.stopId]?.n || '' };
        }
        let predicted = applyUpdate(journey, instance.base, instance.shift, update, core);
        if (frequencies?.length && !frequencyStarts(frequencies, start, start).length && update?.relationship !== 'DUPLICATED') {
            predicted = predicted.map(stop => stop.realtime ? stop : { ...stop, arrivalTime: null, departureTime: null });
        }
        const destinationStop = predicted[predicted.length - 1];
        return { ...details, date: instance.date, startTime: instance.start, stops: predicted,
            shapeId, updateTimestamp: update?.timestamp,
            destination: trip.trip_headsign || core.stops?.[destinationStop?.stopId]?.n || destination };
    }

    function collectDepartures(core, routes, stopIds, options = {}) {
        const { now = Date.now() / 1000, routeId, destinationId, directionId, serviceDate, feed, includeStops } = options;
        const zone = core.timezone;
        if (serviceDate && !Number.isFinite(utcDate(serviceDate))) return [];
        const today = dateKey(now, zone);
        const forward = dateKey(now + DAY, zone) > shiftDate(today, 1) ? 2 : 1;
        const targeted = new Set(stopIds);
        const routeEntries = [...routes];
        const dateRanges = new Map();
        const results = [];
        const updates = liveUpdates(feed, now);
        const byTrip = new Map();
        const reassigned = new Set();
        for (const update of updates) {
            if (!byTrip.has(update.templateId)) byTrip.set(update.templateId, []);
            byTrip.get(update.templateId).push(update);
            if (update.stops.some(stop => targeted.has(stop.assignedStopId))) reassigned.add(update.templateId);
        }
        function active(id, date) {
            return servicesOn(core, date).has(String(id));
        }

        function add(stops, journey, update, instance, route, complete = true) {
            const terminal = complete ? stops[stops.length - 1] : null;
            const finished = terminal?.measuredDeparture ?? terminal?.measuredArrival;
            if (!serviceDate && finished != null && finished < now) return;
            const lastDropoff = complete ? lastPassengerStop(stops) : Infinity;
            const last = stops[lastDropoff];
            const destination = last?.stopId || '';
            const travelDirection = direction(update?.directionId ?? journey?.trip.direction_id);
            if (directionId != null && travelDirection !== directionId) return;
            if (destinationId && destinationId !== destination) return;
            for (const [index, stop] of stops.entries()) {
                if (!targeted.has(stop.stopId) || !stop.pickup || index >= lastDropoff) continue;
                const time = stop.departureTime ?? stop.arrivalTime;
                if (time === null || (!serviceDate && (time < now || time > now + DAY))) continue;
                results.push({
                    time, routeId: route, tripId: update?.tripId || String(journey?.trip.trip_id),
                    stopId: stop.stopId, stopSequence: stop.sequence, destinationId: destination, directionId: travelDirection,
                    destination: stop.headsign || journey?.trip.trip_headsign || core.stops?.[destination]?.n || '',
                    realtime: stop.realtime, date: instance?.date || update?.startDate,
                    startTime: instance?.start ?? update?.startTime,
                    vehicleId: update?.vehicleId || null, vehicleLabel: update?.vehicleLabel || null,
                    journeyStops: includeStops ? stops : undefined
                });
            }
        }

        const extraUpdates = new Set(updates.filter(extra));
        for (const [route, data] of routeEntries) {
            if (routeId && routeId !== route) continue;
            const candidates = new Set(stopIds.flatMap(stop => data.tripsByStop.get(stop) || []));
            const unkeyed = (byTrip.get('') || []).filter(update => update.routeId === route &&
                [...data.journeys.values()].filter(journey => !journey.frequencies.length &&
                    firstTime(journey) === update.startTime && updateMatchesJourney(update, journey) &&
                    active(journey.trip.service_id, update.startDate)).length === 1);
            for (const id of reassigned) if (data.journeys.has(id)) candidates.add(id);
            for (const id of candidates) {
                const journey = data.journeys.get(id);
                if (!journey) continue;
                if (directionId != null && direction(journey.trip.direction_id) !== directionId &&
                    direction(journey.trip.direction_id) !== 'unknown') continue;
                const first = firstTime(journey);
                if (first === null) continue;
                const tripUpdates = [...(byTrip.get(id) || []), ...unkeyed.filter(update => update.startTime === first)]
                    .filter(update => updateMatchesJourney(update, journey));
                const duration = Math.max(0, (lastTime(journey) ?? first) - first);
                const latest = journey.frequencies.reduce((end, slot) => Math.max(end, timeSeconds(slot.end_time) ?? 0), first);
                const lookback = Math.ceil((duration + latest) / DAY);
                if (!dateRanges.has(lookback)) dateRanges.set(lookback, Array.from({ length: lookback + forward + 1 },
                    (_, index) => shiftDate(today, index - lookback)));
                const dates = serviceDate ? [serviceDate] : dateRanges.get(lookback);
                const instances = [];
                for (const date of dates) {
                    if (!active(journey.trip.service_id, date)) continue;
                    const base = serviceStart(date, zone);
                    const from = serviceDate ? 0 : now - base - duration;
                    const to = serviceDate ? Infinity : now + DAY - base;
                    const specified = tripUpdates.filter(update => update.startDate === date && update.startTime !== null)
                        .flatMap(update => frequencyStarts(journey.frequencies, update.startTime, update.startTime));
                    const starts = journey.frequencies.length
                        ? new Set([...frequencyStarts(journey.frequencies, from, to), ...specified]) : [first];
                    for (const start of starts) instances.push({ date, base, start, shift: start - first });
                }
                for (const update of tripUpdates) {
                    if (update.relationship === 'DUPLICATED' ||
                        (update.relationship === 'UNSCHEDULED' && update.startDate && update.startTime !== null &&
                            journey.frequencies.length && !frequencyStarts(journey.frequencies, update.startTime, update.startTime).length)) {
                        if (!serviceDate || serviceDate === update.startDate) {
                            const base = serviceStart(update.startDate, zone);
                            if (Number.isFinite(base)) {
                                const instance = { date: update.startDate, start: update.startTime };
                                const stops = applyUpdate(journey, base, update.startTime - first, update, core);
                                // Frequency-only times are estimates only where the producer supplied a prediction.
                                if (update.relationship === 'UNSCHEDULED') {
                                    for (const stop of stops) {
                                        if (!stop.realtime) stop.arrivalTime = stop.departureTime = null;
                                    }
                                }
                                add(stops, journey, update, instance, route);
                                extraUpdates.delete(update);
                            }
                        }
                        continue;
                    }
                    if (['NEW', 'ADDED', 'UNSCHEDULED'].includes(update.relationship)) continue;
                    const instance = instanceForUpdate(update, journey, instances);
                    if (instance && (!instance.update || update.timestamp > instance.update.timestamp ||
                        (update.timestamp === instance.update.timestamp && removed(update)))) instance.update = update;
                }
                let staticStops;
                for (const instance of instances) {
                    if (removed(instance.update)) continue;
                    if (!serviceDate && !instance.update &&
                        (instance.base + instance.start + duration < now || instance.base + instance.start > now + DAY)) continue;
                    const stops = includeStops || instance.update ? journey.stops :
                        (staticStops ??= staticDepartureStops(journey.stops, targeted));
                    if (!stops.length) continue;
                    add(applyUpdate(journey, instance.base, instance.shift, instance.update, core, stops),
                        journey, instance.update, instance, route);
                }
            }
        }

        for (const update of extraUpdates) {
            if (update.relationship === 'DUPLICATED' || (serviceDate && update.startDate !== serviceDate)) continue;
            const route = update.routeId || routeEntries.find(([, data]) => data.journeys.has(update.templateId))?.[0];
            if (!route || !Object.hasOwn(core.routes || {}, route) || (routeId && route !== routeId)) continue;
            const stops = explicitStops(update, core);
            const complete = ['NEW', 'REPLACEMENT'].includes(update.relationship)
                && stops.length > 1 && stops.every(stop => stop.sequence !== null);
            add(stops, null, update, null, route, complete);
        }
        const unique = new Map();
        for (const item of results) {
            const key = JSON.stringify([item.routeId, item.tripId, item.date, item.startTime, item.stopSequence ?? item.time, item.stopId]);
            if (!unique.has(key) || item.realtime) unique.set(key, item);
        }
        return [...unique.values()].sort((a, b) => a.time - b.time);
    }

    function responseTiming(headers, requestDuration, receivedAt = Date.now() / 1000) {
        const cacheAge = finiteNumber(headers?.get('Age'));
        return { receivedAt, requestDuration, cacheAge: cacheAge >= 0 ? cacheAge : null,
            proxyFetchedAt: timestamp(headers?.get('X-GTFS-Fetched-At')) };
    }

    async function request(url, options = {}, timeout = 15000) {
        const { signal, binary, text, withTiming, ...fetchOptions } = options;
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(() => controller.abort(), timeout);
        const start = withTiming ? performance.now() : null;
        try {
            const response = await fetch(url, { cache: 'no-store', ...fetchOptions, signal: controller.signal });
            if (!response.ok) {
                // The server's delay before a retry (a GTFS still being prepared, a busy server) paces the client.
                const error = new Error('HTTP ' + response.status);
                error.status = response.status;
                error.retryAfter = Math.min(3600, Number(response.headers?.get?.('retry-after')) || 0);
                throw error;
            }
            if (binary) {
                const buffer = await response.arrayBuffer();
                if (!withTiming) return buffer;
                return { buffer, timing: responseTiming(response.headers, (performance.now() - start) / 1000) };
            }
            return {
                data: text ? await response.text() : await response.json(), revision: response.headers.get('X-GTFS-Revision')
            };
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
    }

    const urgentQueue = [];
    const requestQueue = [];
    const backgroundQueue = [];
    const preloadQueue = [];
    let activeRequests = 0;
    let activeBackground = 0;
    let activePreloads = 0;

    function limitedRequest(url, { background = false, preload = false, ...options } = {}, timeout) {
        const signal = options.signal;
        if (signal?.aborted) return Promise.reject(new DOMException('Opération annulée', 'AbortError'));
        const queue = preload ? preloadQueue : background ? backgroundQueue :
            options.priority === 'high' ? urgentQueue : requestQueue;
        return new Promise((resolve, reject) => {
            const item = { url, options, timeout, resolve, reject, background, preload, cancel: () => {
                const index = queue.indexOf(item);
                if (index === -1) return;
                queue.splice(index, 1);
                reject(new DOMException('Opération annulée', 'AbortError'));
            } };
            signal?.addEventListener('abort', item.cancel, { once: true });
            queue.push(item);
            drainRequests();
        });
    }

    function drainRequests() {
        while (activeRequests < 8) {
            // Leave room for foreground requests when a preload or geometry download is slow.
            const item = urgentQueue.shift() ?? requestQueue.shift() ?? (activeRequests < 6
                ? (activeBackground < 2 ? backgroundQueue.shift() : undefined) ??
                  (activePreloads < 2 ? preloadQueue.shift() : undefined)
                : undefined);
            if (!item) return;
            const { url, options, timeout, resolve, reject, cancel, background, preload } = item;
            options.signal?.removeEventListener('abort', cancel);
            activeRequests++;
            if (background) activeBackground++;
            if (preload) activePreloads++;
            request(url, options, timeout).then(resolve, reject).finally(() => {
                activeRequests--;
                if (background) activeBackground--;
                if (preload) activePreloads--;
                drainRequests();
            });
        }
    }

    let feedMessage;
    function feedMessageType() {
        if (!feedMessage) {
            feedMessage = protobuf.load('gtfs-realtime.proto').then(root => root.lookupType('transit_realtime.FeedMessage'));
            feedMessage.catch(() => { feedMessage = null; });
        }
        return feedMessage;
    }

    async function decode(buffer) {
        const type = await feedMessageType();
        const message = type.decode(new Uint8Array(buffer));
        const data = type.toObject(message, { longs: String, arrays: true });
        if (!data.header?.gtfsRealtimeVersion) throw new Error('En-tête GTFS-RT manquant');
        return data;
    }

    function sameBytes(a, b) {
        if (a === b) return true;
        const isBuffer = value => Object.prototype.toString.call(value) === '[object ArrayBuffer]';
        if (!isBuffer(a) || !isBuffer(b) || a.byteLength !== b.byteLength) return false;
        const words = a.byteLength >> 2;
        const left = new Uint32Array(a, 0, words), right = new Uint32Array(b, 0, words);
        for (let i = 0; i < words; i++) if (left[i] !== right[i]) return false;
        const tailLeft = new Uint8Array(a), tailRight = new Uint8Array(b);
        for (let i = words << 2; i < a.byteLength; i++) if (tailLeft[i] !== tailRight[i]) return false;
        return true;
    }

    let tripWorker;
    let tripWorkerWarm = false;
    let nextTripJob = 0;
    const tripWorkerJobs = new Map();

    // Decodes a GTFS-RT buffer in the shared worker: raw message, or normalized trip updates.
    function normalizeBinaryTrips(buffer, signal, raw = false) {
        const local = () => raw ? decode(buffer) : decode(buffer).then(normalizeFeed);
        if (signal.aborted) return Promise.reject(new DOMException('Opération annulée', 'AbortError'));
        if (typeof Worker !== 'function') return local();
        if (!tripWorker) {
            try { tripWorker = new Worker('worker.js'); }
            catch { return local(); }
            tripWorker.onmessage = ({ data }) => {
                const job = tripWorkerJobs.get(data.id);
                if (!job) return;
                if (data.error) job.finish(null, new Error(data.error));
                else {
                    tripWorkerWarm = true;
                    job.finish(data.feed);
                }
            };
            tripWorker.onerror = () => {
                tripWorker?.terminate();
                tripWorker = null;
                for (const job of tripWorkerJobs.values()) job.fallback();
            };
        }
        return new Promise((resolve, reject) => {
            const id = ++nextTripJob;
            const finish = (feed, error) => {
                if (!tripWorkerJobs.delete(id)) return;
                signal.removeEventListener('abort', abort);
                clearTimeout(timeout);
                if (error) reject(error); else resolve(feed);
            };
            const abort = () => finish(null, new DOMException('Opération annulée', 'AbortError'));
            const fallback = () => local().then(feed => finish(feed), error => finish(null, error));
            const timeout = setTimeout(fallback, 8000);
            tripWorkerJobs.set(id, { finish, fallback });
            signal.addEventListener('abort', abort, { once: true });
            // Retain the original for retries and concurrent viewers of a shared feed.
            const payload = buffer.slice(0);
            try { tripWorker.postMessage({ id, payload, binary: true, raw }, [payload]); }
            catch { void fallback(); }
        });
    }

    // Small feeds decode faster in place than they take to hand over to the worker, and the very first positions
    // must not wait for a cold worker (scripts and schema still loading): they paint from the main thread.
    function decodeBinaryMessage(buffer, signal) {
        return buffer.byteLength < 24 * 1024 || !tripWorkerWarm ? decode(buffer) : normalizeBinaryTrips(buffer, signal, true);
    }

    const clock = seconds => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(value => String(value).padStart(2, '0')).join(':');

    // One trip of the server timeline: [trip, route, direction, headsign, shape, stops, frequency slots], each stop
    // [stop, sequence, arrival, departure, shape distance, pickup type, drop-off type] in seconds of its service day.
    // The stops without a time (not timepoints) get one in proportion of the distance (or of the stop count) between
    // their timed neighbours.
    function scheduleTemplate(line) {
        if (!Array.isArray(line) || line.length < 6 || typeof line[0] !== 'string' || !Array.isArray(line[5]) || line[5].length < 2) return null;
        const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
        const stops = [];
        for (const row of line[5]) {
            if (!Array.isArray(row) || typeof row[0] !== 'string') return null;
            const arrival = number(row[2]), departure = number(row[3]);
            stops.push({ stopId: row[0], sequence: Number(row[1]), arrival: arrival ?? departure, departure: departure ?? arrival,
                distance: number(row[4]), pickupType: String(row[5] ?? ''), dropOffType: String(row[6] ?? '') });
        }
        const timed = stops.map((stop, index) => stop.arrival === null ? -1 : index).filter(index => index >= 0);
        if (!timed.length || timed[0] !== 0 || timed[timed.length - 1] !== stops.length - 1) return null;
        for (let k = 1; k < timed.length; k++) {
            const a = timed[k - 1], b = timed[k];
            const span = stops[b].arrival - stops[a].departure;
            const byDistance = stops.slice(a, b + 1).every(stop => stop.distance !== null) && stops[b].distance > stops[a].distance;
            for (let i = a + 1; i < b; i++) {
                const share = byDistance ? (stops[i].distance - stops[a].distance) / (stops[b].distance - stops[a].distance) : (i - a) / (b - a);
                stops[i].arrival = stops[i].departure = Math.round(stops[a].departure + span * share);
            }
        }
        for (let i = 1; i < stops.length; i++) {
            stops[i].arrival = Math.max(stops[i].arrival, stops[i - 1].departure);
            stops[i].departure = Math.max(stops[i].departure, stops[i].arrival);
        }
        const slots = Array.isArray(line[6]) ? line[6].filter(slot => Array.isArray(slot) && slot.length >= 3 &&
            slot.every(Number.isFinite) && slot[1] > slot[0] && slot[2] >= 30) : null;
        return {
            tripId: line[0], routeId: String(line[1] ?? ''), directionId: line[2] === '' || line[2] == null ? null : Number(line[2]),
            headsign: String(line[3] ?? ''), shapeId: line[4] === '' || line[4] == null ? null : String(line[4]),
            stops, last: stops[stops.length - 1].arrival, slots: slots?.length ? slots : null,
            // The shape of what VehiclePrediction.locateStops reads.
            raw: stops.map(stop => ({ stop_id: stop.stopId, stop_sequence: stop.sequence, shape_dist_traveled: stop.distance ?? '',
                pickup_type: stop.pickupType, drop_off_type: stop.dropOffType }))
        };
    }

    function createSource(network, plugin, feeds) {
        const base = 'networks/' + encodeURIComponent(network) + '/proxy-cors/';
        const endpoint = (name, query) => base + 'proxy_' + name + '.php' + (query ? '?' + query : '');
        const cache = new Map();
        const realtimeCache = new Map();
        const controller = new AbortController();
        const adapter = plugin && scope.PluginTransit.create(plugin, controller.signal);
        const available = type => plugin ? !!scope.NetworkPlugins.feedFor(plugin, type) : feeds?.[type] !== null;
        const interval = (type, official) => plugin ? (scope.NetworkPlugins.feedFor(plugin, type)?.refreshInterval ?? 60) * 1000
            : feeds?.intervals?.[type] ? feeds.intervals[type] * 1000 : official;
        let revision = null;
        let generation = 0;
        const pending = [];
        let requests = 0;
        const abortError = () => new DOMException('Réseau fermé', 'AbortError');
        controller.signal.addEventListener('abort', () => {
            for (const { reject } of pending.splice(0)) reject(abortError());
            cache.clear();
            realtimeCache.clear();
        }, { once: true });

        function json(query, options, knownRevision) {
            if (controller.signal.aborted) return Promise.reject(abortError());
            if (adapter) {
                const params = new URLSearchParams(query);
                const input = options?.body ? JSON.parse(options.body) : {};
                return adapter.query(params.get('action'), {
                    route: params.get('route_id') || input.route_id, stops: input.stop_id,
                    services: input.service_id, trips: input.trip_id, revision: knownRevision
                });
            }
            return new Promise((resolve, reject) => {
                pending.push({ query, options, resolve, reject });
                drain();
            });
        }
        function drain() {
            while (requests < 3 && pending.length) {
                requests++;
                const { query, options, resolve, reject } = pending.shift();
                const cache = options?.method === 'POST' ? 'no-store' : 'no-cache';
                limitedRequest(endpoint('gtfs', query), { cache, ...options, signal: controller.signal }, 45000)
                    .then(resolve, reject).finally(() => { requests--; drain(); });
            }
        }
        function cached(key, query, transform, ttl, isCore = false, options) {
            const entry = cache.get(key);
            if (entry && entry.until > Date.now()) {
                cache.delete(key);
                cache.set(key, entry);
                return entry.promise;
            }
            const started = generation;
            const created = { until: Infinity };
            created.promise = json(query, options, isCore ? entry?.value?.revision : undefined).then(result => {
                if (isCore && result.revision !== revision) {
                    revision = result.revision;
                    generation++;
                    for (const key of cache.keys()) if (key !== 'core') cache.delete(key);
                } else if (result.revision && revision && result.revision !== revision) {
                    if (started === generation) {
                        cache.clear();
                        revision = null;
                        generation++;
                    }
                    throw new Error('Les horaires GTFS ont été renouvelés');
                }
                created.value = isCore && result.revision && entry?.value?.revision === result.revision
                    ? entry.value : transform(result.data, result.revision);
                created.fetched = Date.now();
                created.until = created.fetched + ttl;
                return created.value;
            }).catch(error => {
                if (!controller.signal.aborted && started === generation && entry?.value && Date.now() - entry.fetched < DAY * 1000) {
                    created.value = entry.value;
                    created.fetched = entry.fetched;
                    created.until = Date.now() + 30000;
                    return entry.value;
                }
                if (cache.get(key) === created) cache.delete(key);
                throw error;
            });
            cache.set(key, created);
            function trimCache() {
                for (const [prefix, limit] of [['route:', 4], ['stops:', 24]]) {
                    const entries = [...cache].filter(([name]) => name.startsWith(prefix));
                    const overflow = entries.length - limit;
                    if (overflow <= 0) continue;
                    for (const [name] of entries.filter(([, entry]) => entry.until !== Infinity).slice(0, overflow)) {
                        cache.delete(name);
                    }
                }
            }
            void created.promise.then(trimCache, trimCache);
            return created.promise;
        }

        const core = () => cached('core', 'action=core', (data, revision) => {
            if (!Object.keys(data?.routes || {}).length || !Object.keys(data?.stops || {}).length) {
                throw new Error('Réseau GTFS incomplet');
            }
            return { ...data, revision, timezone: timezone(data.timezone, feeds?.timezone) };
        }, 5 * 60000, true);
        const route = id => cached('route:' + id, 'action=route&route_id=' + encodeURIComponent(id), normalizeRoute, 5 * 60000);

        async function forStops(ids, routeId, feed) {
            const metadata = await core();
            const current = generation;
            const now = Date.now() / 1000;
            const today = dateKey(now, metadata.timezone);
            const forward = dateKey(now + DAY, metadata.timezone) > shiftDate(today, 1) ? 2 : 1;
            const daysBack = Math.max(0, Math.min(84, Math.floor(Number(metadata.serviceDaysBack)) || 2));
            const services = new Set();
            for (let offset = -daysBack; offset <= forward; offset++) {
                for (const service of servicesOn(metadata, shiftDate(today, offset))) services.add(service);
            }
            const sorted = [...new Set(ids)].sort();
            const target = new Set(sorted);
            const extraIds = [...new Set(liveUpdates(feed, now)
                .filter(update => update.relationship === 'DUPLICATED' ||
                    update.stops.some(stop => target.has(stop.assignedStopId)))
                .map(update => update.templateId).filter(Boolean))].sort();
            const serviceIds = [...services].sort();
            const routes = new Map();
            for (let i = 0; i < sorted.length; i += 100) {
                const slice = sorted.slice(i, i + 100);
                const key = 'stops:' + JSON.stringify([slice, routeId || '', extraIds, serviceIds]);
                const body = JSON.stringify({ stop_id: slice, route_id: routeId || '', service_id: serviceIds, trip_id: extraIds });
                const data = await cached(key, 'action=stop_journeys',
                    value => Object.entries(value).map(([id, route]) => [id, normalizeRoute(route)]),
                    5 * 60000, false, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
                if (generation !== current) throw new Error('Les horaires GTFS ont été renouvelés');
                if (sorted.length <= 100) return { core: metadata, routes: data };
                for (const [id, dataForRoute] of data) {
                    if (!routes.has(id)) routes.set(id, { trips: new Map(), stopTimes: Object.create(null), frequencies: Object.create(null) });
                    const compact = routes.get(id);
                    for (const trip of dataForRoute.trips) compact.trips.set(trip.trip_id, trip);
                    Object.assign(compact.stopTimes, dataForRoute.stopTimes);
                    Object.assign(compact.frequencies, dataForRoute.frequencies);
                }
            }
            return { core: metadata, routes: [...routes].map(([id, data]) =>
                [id, normalizeRoute({ ...data, trips: [...data.trips.values()] })]) };
        }
        // Trips running around now, read from the server's timeline: the networks that publish no vehicle positions
        // have their vehicles placed from the timetable (estimated-vehicles.js). `before` keeps the trips that should
        // have ended (a delay can still hold them on the road), `after` the next departures.
        async function activeTrips({ before = 1800, after = 1800 } = {}) {
            if (adapter) throw new Error('Courses en cours indisponibles pour ce réseau');
            const metadata = await core();
            const current = generation;
            const now = Date.now() / 1000;
            const zone = metadata.timezone;
            const today = dateKey(now, zone);
            const daysBack = Math.max(1, Math.min(7, Math.floor(Number(metadata.serviceDaysBack)) || 2));
            const days = [];
            for (let offset = -daysBack; offset <= 0; offset++) {
                const date = shiftDate(today, offset);
                const start = serviceStart(date, zone);
                const services = [...servicesOn(metadata, date)].sort();
                // Rounded to the minute: the users of a network share the server's answer.
                if (services.length && Number.isFinite(start)) days.push({ date, start, seconds: Math.floor((now - start) / 60) * 60, services });
            }
            const schedule = { from: now - before, until: now + after, trips: [], truncated: false, revision: metadata.revision };
            if (!days.length) return schedule;
            const body = JSON.stringify({ days: days.map(({ seconds, services }) => ({ seconds, services })), before, after: after + 60 });
            const result = await json('action=active_trips', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
            if (generation !== current || (result.revision && metadata.revision && result.revision !== metadata.revision)) {
                throw new Error('Les horaires GTFS ont été renouvelés');
            }
            schedule.truncated = result.data?.truncated === true;
            for (const item of Array.isArray(result.data?.trips) ? result.data.trips : []) {
                const day = days[item?.d];
                const template = day && scheduleTemplate(item.t);
                if (!template) continue;
                const origin = template.stops[0].departure;
                const starts = template.slots ? template.slots.flatMap(([start, end, headway]) => {
                    const list = [];
                    for (let time = start; time < end && list.length < 2000; time += headway) list.push(time);
                    return list;
                }) : [origin];
                for (const start of starts) {
                    const base = day.start + start - origin;
                    if (base + template.last < schedule.from || base + origin > schedule.until) continue;
                    schedule.trips.push({ tripId: template.tripId, routeId: template.routeId, directionId: template.directionId,
                        headsign: template.headsign, shapeId: template.shapeId, startDate: day.date, startSeconds: start,
                        startTime: clock(start), base, template });
                }
            }
            return schedule;
        }

        function realtime(type = 'tripupdate', withTiming = false, decoder = decode) {
            return loadRealtime(type, withTiming, decoder);
        }

        function preloadPositions() {
            return loadRealtime('vehpos', true, decode, false, true);
        }

        function loadRealtime(type, withTiming, decoder, normalized = false, preload = false) {
            if (controller.signal.aborted) return Promise.reject(abortError());
            if (type === 'vehpos' && decoder === decode && typeof protobuf !== 'undefined') feedMessageType();
            if (adapter) return adapter.realtime(type, withTiming);
            const feed = feeds?.[type] || type;
            const proxyName = feeds?.vehpos === feed ? 'vehpos' : type;
            let entry = realtimeCache.get(feed);
            if (!entry || (!entry.pending && Date.now() - entry.at >= 2000)) {
                let previous = entry?.buffer ? entry : null;
                const created = entry = { pending: true };
                created.promise = limitedRequest(endpoint(proxyName), {
                    binary: true, withTiming: true, signal: controller.signal, preload,
                    priority: preload ? 'low' : type === 'vehpos' ? 'high' : 'auto'
                }, 10000).then(result => {
                    created.at = Date.now();
                    created.buffer = result.buffer;
                    // Publishers regenerate their feeds every 15–30 s while they are polled every few seconds: identical
                    // bytes reuse the previous decoding instead of allocating the whole message again (several MB of
                    // objects on large networks). Only the promises are kept so entries never chain to each other.
                    if (previous && sameBytes(previous.buffer, result.buffer)) {
                        created.reused = { decoded: previous.decoded, trips: previous.trips };
                    }
                    previous = null;
                    return result;
                }).catch(error => {
                    previous = null;
                    if (realtimeCache.get(feed) === created) realtimeCache.delete(feed);
                    throw error;
                }).finally(() => { created.pending = false; });
                realtimeCache.set(feed, created);
            }
            const current = entry;
            const reuse = (name, fresh) => current.reused?.[name]?.catch(fresh) ?? fresh();
            if (normalized && (!feeds?.tripupdate || feeds.tripupdate !== feeds.vehpos)) {
                return current.trips ||= current.promise.then(({ buffer }) =>
                    reuse('trips', () => normalizeBinaryTrips(buffer, controller.signal)));
            }
            const message = decoder === decode
                ? (current.decoded ||= current.promise.then(({ buffer }) =>
                    reuse('decoded', () => decodeBinaryMessage(buffer, controller.signal))))
                : current.promise.then(({ buffer }) => decoder(buffer));
            if (normalized) return current.trips ||= message.then(value => reuse('trips', () => normalizeFeed(value)));
            return withTiming ? Promise.all([message, entry.promise]).then(([value, { timing }]) => ({ message: value, timing })) : message;
        }
        function tripUpdates() {
            return adapter ? adapter.tripUpdates() : loadRealtime('tripupdate', false, decode, true);
        }

        function batch(action, parameter, ids, signal) {
            if (adapter) {
                if (signal?.aborted) return Promise.reject(new DOMException('Opération annulée', 'AbortError'));
                return adapter.query(action, { ids }, signal);
            }
            const body = new URLSearchParams();
            for (const id of ids) body.append(parameter + '[]', id);
            const abort = new AbortController();
            const cancel = () => abort.abort();
            if (signal?.aborted || controller.signal.aborted) cancel();
            signal?.addEventListener('abort', cancel, { once: true });
            controller.signal.addEventListener('abort', cancel, { once: true });
            return limitedRequest(endpoint('gtfs', 'action=' + action), { method: 'POST', body, signal: abort.signal }, 8000)
                .finally(() => {
                    signal?.removeEventListener('abort', cancel);
                    controller.signal.removeEventListener('abort', cancel);
                });
        }
        function geometry() {
            // Not a background request: those only start below six active requests, which never happens while a few
            // visible networks poll their feeds, and the lines waited for seconds behind them. The low fetch priority
            // still lets the vehicle positions go first on the wire. A network without a GeoJSON map gets its lines from
            // the shapes of its GTFS (gtfs-proxy.php, action geometry).
            if (adapter) return adapter.query('geometry');
            return limitedRequest(feeds && feeds.geojson === null ? endpoint('gtfs', 'action=geometry') : endpoint('geojson'), {
                cache: 'default', signal: controller.signal, priority: 'low', text: true
            });
        }
        return { core, route, forStops, activeTrips, realtime, tripUpdates, preloadPositions, batch, geometry, available, interval,
            signal: controller.signal, dispose: () => controller.abort() };
    }

    const Transit = {
        REALTIME_MAX_AGE, timeSeconds, finiteNumber, timestamp, timezone, dateKey, shiftDate, serviceStart, formatTime, activeServices,
        isFresh, liveUpdates, normalizeFeed, normalizeRoute, collectDepartures, createSource, decode, responseTiming,
        vehicleJourney, vehicleUpcomingStops, vehicleServesUpcomingStop, observedStopSequence, sameTripDescriptor,
        request, limitedRequest, direction, minutesUntil, lastPassengerStop,
        acceptTripUpdates, acceptVehiclePositions, acceptServiceAlerts, scheduleTemplate,
        estimatePositions: (...args) => scope.EstimatedVehicles.positions(...args), activeServiceAlerts, localizedAlertText, validateSnapshot, createPoll
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = Transit;
    else scope.Transit = Transit;
})(globalThis);
