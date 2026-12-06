// Code generé par ia, controlé OK Bechir Abidi


// Networks already shipped in the official pack (app/networks/{id}/network.mbf). They are validated like the
// catalogue candidates (regression check) and serve as references for duplicate detection; the tool never
// rewrites them.
import path from 'node:path';
import { readJSON } from './util.mjs';
import { readBasePack } from './base-pack.mjs';

export async function existingCandidates(appDir) {
    // The generated networks of the same pack are the catalogue's own output, not references.
    const { historical } = await readBasePack(appDir);
    const out = [];
    for (const file of historical) {
        const document = await readJSON(path.join(appDir, 'networks', file), null);
        if (!document) continue;
        const realtime = [];
        const feeds = document.feeds?.gtfsRealtime || {};
        for (const [type, feed] of Object.entries(feeds)) {
            if (!feed?.url || feed.enabled === false) continue;
            realtime.push({ resourceId: document.id + ':' + type, url: feed.url, declared: type === 'combined' ? feed.entities || [] : [type], title: type });
        }
        out.push({
            source: 'existing', key: 'existing:' + document.id, id: document.id, name: document.metadata?.name, country: document.network?.country || 'FR',
            region: document.network?.region || null, area: document.network?.area || '', publisher: null, owners: [], offers: [],
            license: { policy: 'existing' }, gtfs: { url: document.feeds?.gtfs?.url, available: true }, realtime, alternatives: [],
            timezone: document.network?.timezone || null,
            center: document.network?.map ? [document.network.map.latitude, document.network.map.longitude] : null
        });
    }
    return out;
}
