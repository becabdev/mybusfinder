importScripts('transit.js');

self.onmessage = async ({ data: { id, payload, binary } }) => {
    try {
        if (binary && !self.protobuf) importScripts('../src/defer/protobuf.js');
        const message = binary ? await Transit.decode(payload) : payload;
        self.postMessage({ id, feed: Transit.normalizeFeed(message) });
    } catch (error) {
        self.postMessage({ id, error: error.message });
    }
};
