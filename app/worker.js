importScripts('transit.js');

self.onmessage = ({ data }) => {
    try {
        self.postMessage({ feed: Transit.normalizeFeed(data) });
    } catch (error) {
        self.postMessage({ error: error.message });
    }
};
