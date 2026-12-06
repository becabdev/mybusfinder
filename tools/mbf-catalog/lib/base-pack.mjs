// The official pack (app/networks/pack.mbf) lists the historical networks, maintained by hand, and the networks
// generated from the open data catalogues, recognised by their author. The generator rewrites only the latter.
import path from 'node:path';
import { readJSON } from './util.mjs';

export const GENERATED_BY = 'My Bus Finder (catalogue automatique)';

export async function readBasePack(appDir) {
    const file = path.join(appDir, 'networks', 'pack.mbf');
    const manifest = await readJSON(file, null);
    if (!manifest || !Array.isArray(manifest.networks)) throw new Error('Pack officiel illisible : ' + file);
    const historical = [], generated = [];
    for (const entry of manifest.networks) {
        const id = String(entry).split('/')[0];
        const document = await readJSON(path.join(appDir, 'networks', entry), null);
        if (document?.metadata?.author === GENERATED_BY) generated.push(id);
        else historical.push(entry);
    }
    return { file, manifest, historical, generated };
}
