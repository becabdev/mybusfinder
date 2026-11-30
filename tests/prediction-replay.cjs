const { readFileSync } = require('node:fs');
const { performance } = require('node:perf_hooks');
const Prediction = require('../app/vehicle-prediction.js');

const latencies = [5, 15, 30, 60, 90];
const radius = 6371008.8;
const radians = Math.PI / 180;

// A file contains { vehicles: [{ id, instance, shape, rawStops, stopCoordinates, stops, samples }] }.
// Shape rows are [latitude, longitude, optional distance]; samples are accepted position records
// with a measuredAt in Unix seconds, optional receivedAt, tags, and ground-truth routeProgress in metres.
function project(origin, metres, bearing) {
    const angular = metres / radius;
    const lat = origin.latitude * radians;
    const lon = origin.longitude * radians;
    const azimuth = bearing * radians;
    const latitude = Math.asin(Math.sin(lat) * Math.cos(angular) + Math.cos(lat) * Math.sin(angular) * Math.cos(azimuth));
    const longitude = lon + Math.atan2(Math.sin(azimuth) * Math.sin(angular) * Math.cos(lat), Math.cos(angular) - Math.sin(lat) * Math.sin(latitude));
    return { latitude: latitude / radians, longitude: longitude / radians };
}

function plainExtrapolation(observation, previous, now) {
    let speed = observation.vehicle?.position?.speed;
    let bearing = observation.vehicle?.position?.bearing;
    if (previous) {
        const a = previous.latitude * radians, b = observation.latitude * radians;
        const lon = (observation.longitude - previous.longitude) * radians;
        if (speed == null) speed = Prediction.distance(observation, previous) / (observation.measuredAt - previous.measuredAt);
        if (bearing == null) bearing = (Math.atan2(Math.sin(lon) * Math.cos(b),
            Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(lon)) / radians + 360) % 360;
    }
    if (!(speed >= 0 && speed <= 45) || !(bearing >= 0 && bearing < 360)) return observation;
    return project(observation, speed * (now - observation.measuredAt), bearing);
}

function stats(values, decimals = 2) {
    if (!values.length) return null;
    values.sort((a, b) => a - b);
    const rounded = value => Number(value.toFixed(decimals));
    const percentile = p => values[Math.ceil(values.length * p) - 1];
    const middle = (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2;
    return { count: values.length, mean: rounded(values.reduce((a, b) => a + b, 0) / values.length),
        median: rounded(middle), p95: rounded(percentile(0.95)), max: rounded(values[values.length - 1]) };
}

function prepare(vehicle) {
    const shape = Prediction.buildShape(vehicle.shape);
    const rawStops = vehicle.rawStops || [];
    const route = shape && rawStops.length ? Prediction.locateStops(shape, rawStops, vehicle.stopCoordinates) : null;
    return { ...vehicle, shape, route, stops: vehicle.stops || [] };
}

// Only observations available at the evaluation timestamp are passed to either model.
// Additional network or producer lag in a recorded episode is preserved by receivedAt.
function replay(vehicles, latency) {
    const engine = Prediction.createEngine();
    const refs = vehicles.flatMap(vehicle => vehicle.samples.map(sample => ({ vehicle, sample, time: sample.measuredAt })));
    refs.sort((a, b) => a.time - b.time);
    const delivered = refs.map(ref => ({ ...ref, available: Math.max(ref.time + latency, ref.sample.receivedAt ?? ref.time) }))
        .sort((a, b) => a.available - b.available);
    const last = new Map();
    const models = ['gps', 'constantSpeed', 'engine', 'displayed'];
    const errorSeries = () => models.map(() => []);
    const errors = { all: errorSeries(), visible: errorSeries() };
    const displayedById = new Map();
    const displayedSteps = [], backwardSteps = [], alongErrors = [], apparentDelay = [];
    let index = 0, corrections = 0, compared = 0, reliable = 0, terminalOverruns = 0;
    let nextSecond = Math.ceil(delivered[0]?.available ?? Infinity);
    let reliableSeconds = 0, eligibleVehicleSeconds = 0;
    const isReliable = position => (position.mode === 'estimated' || position.mode === 'stop') && position.confidence >= 0.45;
    function acceptThrough(time) {
        while (index < delivered.length && delivered[index].available <= time) {
            const { vehicle: v, sample: incoming, available } = delivered[index++];
            const previous = last.get(v.id)?.record;
            if (previous && previous.measuredAt >= incoming.measuredAt) continue;
            const record = { ...incoming, identity: v.id, receivedAt: available };
            last.set(v.id, { record, previous });
            const state = engine.update(v.id, { record, shape: v.shape, route: v.route,
                instance: v.instance, stops: incoming.stops || v.stops, updateTimestamp: incoming.updateTimestamp }, available);
            if (!previous) engine.initialPosition(v.id, available);
            if (state.error !== null) {
                compared++;
                if (state.error > 65) corrections++;
            }
        }
    }
    for (const { vehicle, sample, time } of refs) {
        while (nextSecond <= time) {
            acceptThrough(nextSecond);
            for (const [id, { record }] of last) {
                if (nextSecond - record.measuredAt > 90) continue;
                eligibleVehicleSeconds++;
                const pose = engine.at(id, nextSecond);
                if (isReliable(pose)) reliableSeconds++;
                const previous = displayedById.get(id);
                if (previous?.time === nextSecond - 1) {
                    displayedSteps.push(Prediction.distance(previous.pose, pose));
                    const step = pose.progress - previous.pose.progress;
                    if (step < -0.5) backwardSteps.push(-step);
                }
                displayedById.set(id, { time: nextSecond, pose });
            }
            nextSecond++;
        }
        acceptThrough(time);
        const prior = last.get(vehicle.id);
        if (!prior) continue;
        const estimate = engine.referenceAt(vehicle.id, time);
        const displayed = engine.at(vehicle.id, time);
        const linear = plainExtrapolation(prior.record, prior.previous, time);
        const distances = [prior.record, linear, estimate, displayed].map(position => Prediction.distance(position, sample));
        distances.forEach((error, i) => errors.all[i].push(error));
        if (time - prior.record.measuredAt <= 90) distances.forEach((error, i) => errors.visible[i].push(error));
        for (const tag of sample.tags || []) {
            errors[tag] ||= errorSeries();
            distances.forEach((error, i) => errors[tag][i].push(error));
        }
        if (isReliable(estimate)) reliable++;
        if (vehicle.route && displayed.progress > vehicle.route.terminal + 1) terminalOverruns++;
        if (Number.isFinite(sample.routeProgress) && Number.isFinite(displayed.progress)) {
            const delta = displayed.progress - sample.routeProgress;
            alongErrors.push(delta);
            const speed = sample.vehicle?.position?.speed;
            if (speed >= 2) apparentDelay.push(-delta / speed);
        }
    }
    return { latency, reliability: reliable / (errors.all[0].length || 1), corrections, compared, terminalOverruns,
        displayedStepsMetres: stats(displayedSteps), backwardStepsMetres: stats(backwardSteps),
        alongErrorMetres: stats(alongErrors), apparentDelaySeconds: stats(apparentDelay),
        coverage: { reliableSeconds, eligibleVehicleSeconds, rate: reliableSeconds / (eligibleVehicleSeconds || 1) },
        errors: Object.fromEntries(Object.keys(errors).map(tag => [tag, Object.fromEntries(
            models.map((model, i) => [model, stats(errors[tag][i])]))])) };
}

function synthetic() {
    const xy = (x, y) => [y / radius / radians, x / radius / radians];
    const shape = [[0, 0], [460, 0], [460, 480], [900, 480], [1000, 480]].map(([x, y]) => xy(x, y));
    const geometry = Prediction.buildShape(shape);
    const rawStops = [420, 900, 1360].map((s, i) => ({ stop_id: String(i), stop_sequence: i + 1, s }));
    const stopCoordinates = Object.fromEntries(rawStops.map(({ stop_id, s }) => {
        const coordinates = Prediction.pointAt(geometry, s);
        return [stop_id, { lat: coordinates.latitude, lon: coordinates.longitude }];
    }));
    return Array.from({ length: 6 }, (_, k) => {
        const nominalSpeed = 6 + k;
        const clock = 1700000000 + 2 * k;
        const stops = rawStops.map(({ stop_id, stop_sequence, s }) => ({ stopId: stop_id, sequence: stop_sequence,
            arrivalTime: clock + Math.round(s / nominalSpeed) + (stop_sequence - 1) * 25 }));
        const samples = [];
        let s = 40, idleUntil = 0, next = 0;
        for (let elapsed = 0; elapsed <= 320; elapsed++) {
            const distanceToStop = (rawStops[next]?.s ?? 1360) - s;
            let speed = elapsed < idleUntil || next === rawStops.length ? 0 : Math.min(nominalSpeed * (1 + 0.32 * Math.sin(elapsed / 17)), Math.sqrt(2 * 1.35 * distanceToStop));
            if (k % 2 === 1 && elapsed >= 88 && elapsed < 118) speed = 0;
            if (elapsed % 10 === 0) {
                const measuredAt = clock + elapsed;
                const point = Prediction.pointAt(geometry, s);
                const tags = [];
                if (speed === 0) tags.push('stopped');
                if (Math.min(Math.abs(s - 460), Math.abs(s - 940)) < 85) tags.push('turn');
                if (rawStops.some(stop => Math.abs(stop.s - s) < 40)) tags.push('nearStop');
                const atStop = s === rawStops[next - 1]?.s && speed === 0;
                samples.push({ ...point, measuredAt, tags, routeProgress: s, feedTimestamp: measuredAt + 2,
                    vehicle: { currentStatus: atStop ? 1 : 2,
                        currentStopSequence: Math.min(atStop ? next : next + 1, 3), position: { speed, bearing: s < 460 || s >= 940 ? 90 : 0 } } });
            }
            s += speed;
            if (speed && s >= rawStops[next].s - 1) {
                s = rawStops[next++].s;
                idleUntil = elapsed + 25 + k;
            }
        }
        return { id: 'synthetic-' + k, instance: 'run', shape, rawStops, stopCoordinates, stops, samples };
    });
}

function benchmark(count = 500) {
    const rows = Array.from({ length: 2001 }, (_, i) => [Math.sin(i / 35) / 20000, i / 200000]);
    const construction = performance.now();
    const shape = Prediction.buildShape(rows);
    const shapeMs = performance.now() - construction;
    const engine = Prediction.createEngine();
    const base = 1700000000;
    const records = Array.from({ length: count }, (_, i) => ({ ...Prediction.pointAt(shape, 20 + i), measuredAt: base,
        receivedAt: base + 8, identity: i, vehicle: { position: { speed: 8, bearing: 90 } } }));
    const ingestion = performance.now();
    for (const record of records) engine.update(record.identity, { record, instance: 'run', shape }, base + 8);
    const ingestionMs = performance.now() - ingestion;
    let checksum = 0;
    const rawTimes = [], modelTimes = [];
    for (let i = 0; i < 1150; i++) {
        const t = performance.now();
        for (const record of records) checksum += record.longitude;
        const raw = performance.now();
        for (const record of records) checksum += engine.at(record.identity, base + 8 + i % 40).longitude;
        if (i >= 150) {
            rawTimes.push(raw - t);
            modelTimes.push(performance.now() - raw);
        }
    }
    return { count, shapeMs, ingestionMs, rawTickMs: stats(rawTimes, 4), modelTickMs: stats(modelTimes, 4), checksum };
}

if (require.main === module) {
    const file = process.argv[2];
    if (file === '--benchmark') console.log(JSON.stringify(benchmark(Number(process.argv[3]) || 500), null, 2));
    else {
        const data = file ? JSON.parse(readFileSync(file, 'utf8')).vehicles : synthetic();
        const vehicles = data.map(prepare);
        console.log(JSON.stringify(latencies.map(latency => replay(vehicles, latency)), null, 2));
    }
}
