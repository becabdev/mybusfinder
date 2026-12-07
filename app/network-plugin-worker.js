'use strict';
// code généré par ia, controle OK (07/12/2026)

// Keep the worker and the page on the same revision of the GTFS runtime.
const version = self.location.search;
importScripts('network-plugins.js' + version, 'network-plugin-gtfs.js' + version, 'transit.js' + version);

let plugin;
let data;
let revision;
let refreshedAt = 0;
let request;

async function refresh() {
    const { bytes, status } = await NetworkPlugins.publicFetch(plugin.feeds.gtfs.url, {
        limit: PluginGTFS.ZIP_LIMIT, cache: 'no-cache', timeout: 40000, redirect: 'follow'
    });
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const next = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    if (next !== revision) data = await PluginGTFS.build(bytes, plugin, Transit);
    revision = next;
    refreshedAt = Date.now();
    data.summary.httpStatus = status;
}

async function query(action, input) {
    if (!data || (action === 'core' && Date.now() - refreshedAt >= plugin.feeds.gtfs.refreshInterval * 1000)) {
        request ??= refresh().finally(() => { request = null; });
        await request;
    }
    const unchanged = action === 'core' && input?.revision === revision;
    return { data: unchanged ? null : PluginGTFS.select(data, action, input), revision };
}

self.onmessage = async ({ data: message }) => {
    const { id, action, input } = message;
    try {
        if (action === 'configure') {
            plugin = NetworkPlugins.validate(input);
            return;
        }
        self.postMessage({ id, result: await query(action, input) });
    } catch (error) {
        self.postMessage({ id, error: error.message });
    }
};
