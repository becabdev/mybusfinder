// Code generé par ia, controlé OK Bechir Abidi

// Reports built from the last classification (.cache/classification.json) and the generated catalogue.
// report(): per-country table (discovered, validated, integrated, GPS, real-time timetables, timetables only,
// rejected with reasons) as Markdown and JSON. stats(): operational diagnostics printed to the console.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { readJSON, writeJSON, atomicWrite, log } from './util.mjs';
import { COUNTRY_NAMES } from './countries.mjs';

const REJECTIONS = {
    excluded: 'exclusion manuelle', invalid: 'GTFS invalide', expired: 'GTFS expiré', 'no-service': 'aucun service à venir',
    'temporarily-unavailable': 'temporairement indisponible', unverifiable: 'invérifiable (clé d’API, archive trop volumineuse…)',
    license: 'licence inconnue ou incompatible', aggregate: 'agrégat (doublonne des réseaux locaux)', duplicate: 'doublon',
    pending: 'en attente de validation', 'auth-required': 'authentification nécessaire (aucune URL publique sans clé)'
};

const countryName = code => COUNTRY_NAMES[code] || code;

async function load(config) {
    const classification = await readJSON(path.join(config.cacheDir, 'classification.json'), null);
    if (!classification) throw new Error('Aucune classification : lancer « generate » d’abord');
    const list = await readJSON(path.join(config.appDir, 'networks', 'packs', 'index.json'), { packs: [] });
    const index = { packs: list.packs, networks: list.packs.flatMap(pack => pack.networks.map(id => ({ i: id, p: pack.id }))) };
    return { classification, index };
}

export function summarize(entries, alternatives = []) {
    const countries = new Map();
    const row = code => {
        if (!countries.has(code)) countries.set(code, { country: code, name: countryName(code), discovered: 0, validated: 0, integrated: 0,
            gps: 0, realtimeTimetables: 0, staticOnly: 0, alerts: 0, existing: 0, levels: { A: 0, B: 0, C: 0, D: 0, E: 0 }, rejected: {}, rejectedTotal: 0 });
        return countries.get(code);
    };
    for (const entry of entries) {
        const item = row(entry.country || '??');
        item.discovered++;
        if (entry.validation?.state === 'functional') item.validated++;
        if (entry.decision === 'existing') { item.existing++; continue; }
        if (entry.decision === 'integrate') {
            item.integrated++;
            if (entry.level) item.levels[entry.level]++;
            if (entry.chosen?.vehiclePositions) item.gps++;
            if (entry.chosen?.tripUpdates) item.realtimeTimetables++;
            if (entry.chosen?.serviceAlerts) item.alerts++;
            if (entry.level === 'D') item.staticOnly++;
            continue;
        }
        const reason = entry.decision;
        item.rejected[reason] = (item.rejected[reason] || 0) + 1;
        item.rejectedTotal++;
    }
    // Level E: SIRI / NeTEx only (no GTFS), reported but not integrated.
    for (const alternative of alternatives) row(alternative.country || 'FR').levels.E++;
    return [...countries.values()].sort((a, b) => (a.country !== 'FR') - (b.country !== 'FR') || b.discovered - a.discovered);
}

function markdown({ generated, rows, entries, index }) {
    const total = rows.reduce((sum, item) => {
        for (const key of ['discovered', 'validated', 'integrated', 'gps', 'realtimeTimetables', 'staticOnly', 'rejectedTotal', 'existing']) sum[key] = (sum[key] || 0) + item[key];
        return sum;
    }, {});
    const lines = [
        '# Catalogue My Bus Finder : rapport de couverture', '',
        `Généré le ${generated}. ${index.networks.length} réseaux dans le catalogue, ${index.packs.length} packs.`, '',
        'Validé : GTFS téléchargé et fonctionnel (structure, calendrier actif, arrêts localisés). Intégré : validé, licence connue et compatible, ni agrégat ni doublon.',
        'GPS : positions de véhicules vérifiées et associées au GTFS. Temps réel : TripUpdates vérifiés. Horaires seuls : niveau D.', '',
        '| Pays | Découverts | Validés | Intégrés | GPS | Horaires temps réel | Horaires seuls | Déjà livrés | Rejetés |',
        '|---|---:|---:|---:|---:|---:|---:|---:|---:|'
    ];
    for (const item of rows) {
        lines.push(`| ${item.name} (${item.country}) | ${item.discovered} | ${item.validated} | ${item.integrated} | ${item.gps} | ${item.realtimeTimetables} | ${item.staticOnly} | ${item.existing} | ${item.rejectedTotal} |`);
    }
    lines.push(`| **Total** | ${total.discovered} | ${total.validated} | ${total.integrated} | ${total.gps} | ${total.realtimeTimetables} | ${total.staticOnly} | ${total.existing} | ${total.rejectedTotal} |`, '');
    lines.push('## Niveaux des réseaux intégrés', '', '| Pays | A (positions + TU + alertes) | B (GPS) | C (TU seuls) | D (horaires) | E (SIRI/NeTEx seuls, non intégrés) |', '|---|---:|---:|---:|---:|---:|');
    for (const item of rows) lines.push(`| ${item.name} | ${item.levels.A} | ${item.levels.B} | ${item.levels.C} | ${item.levels.D} | ${item.levels.E} |`);
    lines.push('', '## Motifs de rejet par pays', '');
    for (const item of rows) {
        if (!item.rejectedTotal) continue;
        lines.push(`- **${item.name}** : ` + Object.entries(item.rejected).sort((a, b) => b[1] - a[1]).map(([key, count]) => `${REJECTIONS[key] || key} ${count}`).join(' ; '));
    }
    lines.push('', '## Réseaux déjà livrés (contrôle de non-régression)', '', '| Réseau | État | Détail |', '|---|---|---|');
    for (const entry of entries.filter(item => item.decision === 'existing')) {
        const realtime = (entry.realtime || []).map(feed => feed.status).join(', ') || '—';
        lines.push(`| ${entry.name} (${entry.id}) | ${entry.validation?.state || entry.outcome} | GTFS ${entry.outcome === 'checked' ? 'lu' : entry.outcome}${entry.validation?.reason ? ' (' + entry.validation.reason + ')' : ''} ; temps réel : ${realtime} |`);
    }
    lines.push('', '## Détail des rejets', '', '| Pays | Source | Nom | Décision | Motifs |', '|---|---|---|---|---|');
    for (const entry of entries.filter(item => !['integrate', 'existing'].includes(item.decision))) {
        const reasons = (entry.reasons || []).join(' ; ').replace(/\|/g, '/').slice(0, 220);
        lines.push(`| ${entry.country} | [${entry.source}](${entry.pageUrl || ''}) | ${String(entry.name || '').replace(/\|/g, '/')} | ${REJECTIONS[entry.decision] || entry.decision} | ${reasons} |`);
    }
    return lines.join('\n') + '\n';
}

export async function report(config) {
    const { classification, index } = await load(config);
    const rows = summarize(classification.entries, classification.alternatives || []);
    const generated = classification.generated || new Date().toISOString().slice(0, 10);
    const dir = config.reportDir;
    await fs.mkdir(dir, { recursive: true });
    await writeJSON(path.join(dir, 'report.json'), { generated, countries: rows });
    await atomicWrite(path.join(dir, 'report.md'), markdown({ generated, rows, entries: classification.entries, index }));
    const total = rows.reduce((sum, item) => sum + item.integrated, 0);
    log('Rapport écrit dans', dir, '-', rows.length, 'pays,', total, 'réseaux intégrés');
    return rows;
}

export async function stats(config) {
    const { classification, index } = await load(config);
    const entries = classification.entries;
    const count = (items, key) => items.reduce((out, item) => { const value = key(item); if (value != null) out[value] = (out[value] || 0) + 1; return out; }, {});
    const integrated = entries.filter(entry => entry.decision === 'integrate');
    const realtime = entries.flatMap(entry => entry.realtime || []);
    const hosts = {};
    for (const entry of integrated) {
        for (const feed of entry.realtime || []) {
            try { const host = new URL(feed.url).host; hosts[host] = (hosts[host] || 0) + 1; } catch { /* No URL. */ }
        }
    }
    const sizes = await Promise.all(index.networks.map(async row => [row.i, (await fs.stat(path.join(config.appDir, 'networks', row.i, 'network.mbf'))).size]));
    sizes.sort((a, b) => b[1] - a[1]);
    const failing = entries.filter(entry => ['temporarily-unavailable', 'unverifiable'].includes(entry.validation?.state))
        .map(entry => `${entry.key} ${entry.name} : ${entry.validation.reason || entry.outcome}`);
    const out = {
        generated: classification.generated,
        decisions: count(entries, entry => entry.decision),
        states: count(entries, entry => entry.validation?.state),
        levels: count(integrated, entry => entry.level),
        sources: count(integrated, entry => entry.source),
        licenses: count(integrated, entry => entry.license?.id || entry.license?.name),
        realtimeStatus: count(realtime, feed => feed.status),
        realtimeHosts: Object.entries(hosts).sort((a, b) => b[1] - a[1]).slice(0, 15),
        catalogue: { networks: index.networks.length, packs: index.packs.length,
            largestPack: Math.max(0, ...Object.values(count(index.networks, row => row.p))),
            indexBytes: (await fs.stat(path.join(config.appDir, 'networks', 'packs', 'index.json')).catch(() => ({ size: 0 }))).size,
            largestDocuments: sizes.slice(0, 5) },
        failing: failing.slice(0, 40), failingTotal: failing.length
    };
    console.log(JSON.stringify(out, null, 2));
    return out;
}
