importScripts('transit.js');

self.onmessage = async ({ data: { payload, binary } }) => {
    try {
        if (binary && !self.protobuf) importScripts('../src/defer/protobuf.js');
        const message = binary ? await Transit.decode(payload) : payload;
        self.postMessage({ feed: Transit.normalizeFeed(message) });
    } catch (error) {
        self.postMessage({ error: error.message });
    }
};
