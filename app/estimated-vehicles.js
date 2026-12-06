(function (scope) {
    'use strict';

    // Vehicles of the networks that publish no vehicle positions, placed from their timetable: each running trip
    // (transit.js, source.activeTrips) is put between the two stops it is travelling between at this moment, along
    // the GTFS shape when it is known (VehiclePrediction.locateStops), on a straight line otherwise. When the network
    // publishes TripUpdates, only the trips they report are shown (a cancelled one never), with their delays.
    // The result has the form of transit.js acceptVehiclePositions, every record marked `estimated`.
    const LEAD = 60;
    const TAIL = 30;
    const METRES_PER_DEGREE = Math.PI * 6371008.8 / 180;
    const ignored = new Set(['CANCELED', 'DELETED', 'REPLACEMENT']);

    function updatesByTrip(updates) {
        const byTrip = new Map();
        for (const update of updates || []) {
            if (!update?.tripId) continue;
            if (!byTrip.has(update.tripId)) byTrip.set(update.tripId, []);
            byTrip.get(update.tripId).push(update);
        }
        return byTrip;
    }

    function matchUpdate(byTrip, trip) {
        const list = byTrip.get(trip.tripId);
        return list?.find(update => (!update.startDate || update.startDate === trip.startDate) &&
            (update.startTime == null || update.startTime === trip.startSeconds)) || null;
    }

    // Absolute arrival and departure of every stop, with the delays of the trip update: an observed stop gives its
    // own times, the following stops keep its delay (GTFS-RT propagation) until the next observation.
    function timesFor(trip, update) {
        const { stops } = trip.template;
        const observed = new Map();
        for (const stop of update?.stops || []) {
            if (stop.sequence != null) observed.set('#' + stop.sequence, stop);
            else if (stop.stopId) observed.set(stop.stopId, stop);
        }
        let delay = update?.delay ?? null;
        let previous = -Infinity;
        return stops.map(stop => {
            let arrival = trip.base + stop.arrival, departure = trip.base + stop.departure;
            const seen = update && (observed.get('#' + stop.sequence) || observed.get(stop.stopId));
            const skipped = seen?.relationship === 'SKIPPED';
            if (seen?.relationship === 'NO_DATA') delay = null;
            else if (seen && !skipped) {
                const a = seen.arrival, d = seen.departure;
                const arrivalDelay = a?.time != null ? a.time - arrival : a?.delay ?? (d?.time != null ? d.time - departure : d?.delay ?? null);
                const departureDelay = d?.time != null ? d.time - departure : d?.delay ?? arrivalDelay;
                if (arrivalDelay != null) arrival += arrivalDelay;
                if (departureDelay != null) {
                    departure += departureDelay;
                    delay = departureDelay;
                }
            } else if (delay != null) {
                arrival += delay;
                departure += delay;
            }
            arrival = Math.max(arrival, previous);
            departure = skipped ? arrival : Math.max(departure, arrival);
            previous = departure;
            return [arrival, departure];
        });
    }

    // Where the trip is at `now`: at a stop (`from === to`) or between two stops (`fraction` of the way).
    function locate(times, now) {
        const last = times.length - 1;
        if (now < times[0][1] - LEAD || now > times[last][0] + TAIL) return null;
        for (let i = 0; i < last; i++) {
            if (now < times[i][1]) return { from: i, to: i, fraction: 0 };
            const arrival = times[i + 1][0];
            if (now < arrival) return { from: i, to: i + 1, fraction: (now - times[i][1]) / Math.max(1, arrival - times[i][1]) };
        }
        return { from: last, to: last, fraction: 0 };
    }

    function coordinates(core, stopId) {
        const stop = core.stops?.[stopId];
        const latitude = Number(stop?.lat), longitude = Number(stop?.lon);
        return stop && stop.lat !== '' && stop.lon !== '' && Number.isFinite(latitude) && Number.isFinite(longitude) &&
            Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
    }

    const located = new WeakMap();
    // Progress of every stop of a trip along a shape (metres), null for a stop the shape does not pass.
    function stopProgress(geometry, core, template, shape) {
        let byShape = located.get(template);
        if (!byShape) located.set(template, byShape = new WeakMap());
        if (!byShape.has(shape)) {
            const route = geometry.locateStops(shape, template.raw, core.stops);
            byShape.set(shape, template.stops.map(stop => route.locations.get(stop.sequence)?.progress ?? null));
        }
        return byShape.get(shape);
    }

    function place(trip, where, { core, shapeFor, geometry }) {
        const { stops } = trip.template;
        const shape = geometry && trip.shapeId != null ? shapeFor?.(trip.shapeId) : null;
        if (shape) {
            const progress = stopProgress(geometry, core, trip.template, shape);
            const a = progress[where.from], b = progress[where.to];
            if (a != null && b != null && b >= a) {
                const along = a + (b - a) * where.fraction;
                const point = geometry.pointAt(shape, along);
                return { ...point, bearing: where.from === where.to ? null : geometry.bearingAt(shape, along) };
            }
        }
        const a = coordinates(core, stops[where.from].stopId), b = coordinates(core, stops[where.to].stopId);
        if (!a || !b) return null;
        const latitude = a.latitude + (b.latitude - a.latitude) * where.fraction;
        const longitude = a.longitude + (b.longitude - a.longitude) * where.fraction;
        const dx = (b.longitude - a.longitude) * Math.cos(latitude * Math.PI / 180) * METRES_PER_DEGREE;
        const dy = (b.latitude - a.latitude) * METRES_PER_DEGREE;
        return { latitude, longitude, bearing: where.from === where.to || Math.hypot(dx, dy) < 1 ? null : (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360 };
    }

    // schedule: source.activeTrips(); updates: the fresh trip updates (Transit.liveUpdates) or null; requireUpdates:
    // the network publishes TripUpdates, so a trip they do not report is not on the road.
    function positions(schedule, { core, updates = null, requireUpdates = false, now = Date.now() / 1000, shapeFor = null,
        geometry = scope.VehiclePrediction } = {}) {
        const vehicles = new Map();
        if (!schedule || !core) return { order: now, vehicles, estimated: true };
        const byTrip = updatesByTrip(updates);
        for (const trip of schedule.trips) {
            const update = matchUpdate(byTrip, trip);
            if (update ? ignored.has(update.relationship) : requireUpdates) continue;
            const times = timesFor(trip, update);
            const where = locate(times, now);
            if (!where) continue;
            const point = place(trip, where, { core, shapeFor, geometry });
            if (!point) continue;
            const next = trip.template.stops[where.to];
            const key = JSON.stringify([trip.tripId, trip.startDate, trip.startSeconds]);
            vehicles.set('estimated:' + key, {
                identity: '["estimated",' + key + ']',
                vehicle: {
                    trip: { tripId: trip.tripId, routeId: trip.routeId, directionId: trip.directionId ?? undefined,
                        startDate: trip.startDate, startTime: trip.startTime },
                    // Only a vehicle the producer named in its trip update; none is made up.
                    vehicle: update?.vehicleId || update?.vehicleLabel ? { id: update.vehicleId || undefined, label: update.vehicleLabel || undefined } : undefined,
                    position: { latitude: point.latitude, longitude: point.longitude, bearing: point.bearing ?? undefined },
                    currentStopSequence: next.sequence, stopId: next.stopId, currentStatus: where.from === where.to ? 1 : 2, timestamp: now
                },
                latitude: point.latitude, longitude: point.longitude, timestamp: now, measuredAt: now, feedTimestamp: now, receivedAt: now,
                estimated: true, delayed: !!update
            });
        }
        return { order: now, vehicles, estimated: true };
    }

    const EstimatedVehicles = { positions, timesFor, locate };
    if (typeof module !== 'undefined' && module.exports) module.exports = EstimatedVehicles;
    else scope.EstimatedVehicles = EstimatedVehicles;
})(globalThis);
