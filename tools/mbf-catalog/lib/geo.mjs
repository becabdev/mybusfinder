// Code generé par ia, controlé OK Bechir Abidi


// Administrative region of a French network from the official geographic API (geo.api.gouv.fr, Etalab),
// looked up once per position and cached locally.
import path from 'node:path';
import { readJSON, writeJSON, round } from './util.mjs';

export async function frenchRegions(points, { client, cacheDir }) {
    const file = path.join(cacheDir, 'geo-fr.json');
    const cache = await readJSON(file, {});
    let changed = false;
    await Promise.all(points.map(async ([lat, lon]) => {
        const key = round(lat, 3) + ',' + round(lon, 3);
        if (cache[key] !== undefined) return;
        try {
            const url = `https://geo.api.gouv.fr/communes?lat=${round(lat, 5)}&lon=${round(lon, 5)}&fields=nom,region,departement&format=json`;
            const [commune] = await client.json(url, { maxBytes: 65536, timeout: 10000 });
            cache[key] = commune ? { commune: commune.nom, region: commune.region?.nom || null, regionCode: commune.region?.code || null,
                department: commune.departement?.nom || null } : null;
            changed = true;
        } catch { /* Unknown for this run; retried next time. */ }
    }));
    if (changed) await writeJSON(file, cache);
    return ([lat, lon]) => cache[round(lat, 3) + ',' + round(lon, 3)] || null;
}

// Region of a covered area (commune, EPCI, department or region code from transport.data.gouv.fr).
export async function regionsFromAreas(areas, { client, cacheDir }) {
    const file = path.join(cacheDir, 'geo-fr-areas.json');
    const cache = await readJSON(file, {});
    let changed = false;
    const regionName = async code => {
        if (cache['region:' + code] !== undefined) return cache['region:' + code];
        const region = await client.json('https://geo.api.gouv.fr/regions/' + encodeURIComponent(code), { maxBytes: 65536 });
        cache['region:' + code] = region?.nom || null;
        changed = true;
        return cache['region:' + code];
    };
    for (const { type, code } of areas) {
        const key = type + ':' + code;
        if (cache[key] !== undefined || !/^[0-9AB]{2,9}$/.test(code)) continue;
        try {
            let regionCode = null;
            if (type === 'region') regionCode = code;
            else if (type === 'epci') regionCode = (await client.json('https://geo.api.gouv.fr/epcis/' + code + '?fields=codesRegions', { maxBytes: 65536 })).codesRegions?.[0];
            else if (type === 'departement') regionCode = (await client.json('https://geo.api.gouv.fr/departements/' + code + '?fields=codeRegion', { maxBytes: 65536 })).codeRegion;
            else if (type === 'commune') regionCode = (await client.json('https://geo.api.gouv.fr/communes/' + code + '?fields=codeRegion', { maxBytes: 65536 })).codeRegion;
            cache[key] = regionCode ? await regionName(regionCode) : null;
            changed = true;
        } catch { /* Retried next run. */ }
    }
    if (changed) await writeJSON(file, cache);
    return area => area ? cache[area.type + ':' + area.code] || null : null;
}
