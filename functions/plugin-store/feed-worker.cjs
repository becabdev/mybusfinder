'use strict';

const { join } = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const { appPath } = require('./model.cjs');

async function run() {
    const { kind, bytes, plugin } = workerData;
    if (kind === 'gtfs') {
        const GTFS = require(join(appPath, 'network-plugin-gtfs.js'));
        const Transit = require(join(appPath, 'transit.js'));
        const { summary } = await GTFS.build(bytes, plugin, Transit);
        return summary.warnings;
    }
    // A worker keeps parser CPU and memory separate from catalogue requests.
    const type = require('protobufjs').loadSync(join(appPath, 'gtfs-realtime.proto'))
        .lookupType('transit_realtime.FeedMessage');
    const message = type.decode(bytes);
    if (!message.header?.gtfsRealtimeVersion || message.header.incrementality === 1 ||
        message.entity.length > 12000 || message.entity.some(entity => entity.tripUpdate?.stopTimeUpdate?.length > 1000)) {
        throw new Error('Flux GTFS-RT incompatible.');
    }
    const types = new Set();
    for (const entity of message.entity) {
        if (entity.vehicle) types.add('vehiclePositions');
        if (entity.tripUpdate) types.add('tripUpdates');
        if (entity.alert) types.add('serviceAlerts');
    }
    return [...types];
}

run().then(result => parentPort.postMessage({ result }), error => parentPort.postMessage({ error: error.message }));
