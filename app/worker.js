importScripts('transit.js');

self.onmessage = async ({ data: { id, payload, binary, raw, geometry } }) => {
    try {
        if (geometry !== undefined) {
            // Route geometry: parse the GeoJSON text off the main thread and hand back packed coordinates.
            if (!self.MapGeometry) importScripts('map-geometry.js');
            const features = MapGeometry.packFeatures(typeof geometry === 'string' ? JSON.parse(geometry) : geometry);
            const buffers = [];
            for (const feature of features) for (const part of feature.parts) buffers.push(part.buffer);
            self.postMessage({ id, geometry: features }, buffers);
            return;
        }
        if (binary && !self.protobuf) importScripts('../src/defer/protobuf.js');
        const message = binary ? await Transit.decode(payload) : payload;
        self.postMessage({ id, feed: raw ? message : Transit.normalizeFeed(message) });
    } catch (error) {
        self.postMessage({ id, error: error.message });
    }
};
