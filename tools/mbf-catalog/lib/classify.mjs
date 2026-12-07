// Code generé par ia, controlé OK Bechir Abidi

// Classification of validated sources: validation state, real-time capability level, static ↔ real-time
// association, aggregates and duplicates. Pure functions (tested in tests/catalog-tool.test.cjs).
import { USABLE } from './rt-validate.mjs';
import { integrable } from './licenses.mjs';
import { nameKey } from './util.mjs';

export const LEVELS = {
    A: 'Temps réel complet (positions, horaires, perturbations)',
    B: 'Positions GPS réelles',
    C: 'Horaires temps réel sans positions GPS',
    D: 'Horaires théoriques uniquement',
    E: 'Format alternatif uniquement (SIRI, NeTEx…)'
};

const DAY = 86400000;

// Validation state of a source (prompt §7): functional, temporarily unavailable, unverifiable, invalid, pending.
export function validationState(result, now = Date.now()) {
    if (!result) return { state: 'pending', reason: 'jamais vérifié' };
    switch (result.outcome) {
        case 'checked': break;
        case 'auth-required': return { state: 'unverifiable', reason: 'clé d’API ou authentification requise' };
        case 'too-large': return { state: 'unverifiable', reason: 'archive trop volumineuse pour le proxy (' + (result.error || '') + ')' };
        case 'no-url': return { state: 'unverifiable', reason: 'aucune URL de téléchargement directe' };
        default: {
            const since = Date.parse(result.history?.failingSince || result.validatedAt);
            const long = (result.history?.consecutiveFailures || 1) >= 3 && now - since > 7 * DAY;
            return { state: long ? 'invalid' : 'temporarily-unavailable', reason: result.error || result.outcome };
        }
    }
    switch (result.gtfs?.status) {
        case 'valid':
            if (!result.gtfs.center) return { state: 'invalid', reason: 'aucun point d’arrêt localisé' };
            return { state: 'functional', reason: null };
        case 'expired': return { state: 'invalid', reason: 'données expirées (fin ' + result.gtfs.dateRange?.end + ')' };
        case 'future': return { state: 'pending', reason: 'données valables à partir du ' + result.gtfs.dateRange?.start };
        case 'no-service': return { state: 'pending', reason: 'aucun service dans les 7 prochains jours' };
        default: return { state: 'invalid', reason: (result.gtfs?.errors || []).slice(0, 3).join(' ; ') || 'GTFS invalide' };
    }
}

const AGGREGATE_NAME = /agr[ée]g|consolid|\bnational|ensemble des r[ée]seaux|aggregat|nationwide|all operators|toute la france|multi-?r[ée]seaux/i;

// A feed made of many networks cannot be one My Bus Finder network without splitting (prompt §10).
export function aggregateReason(candidate, result) {
    const gtfs = result?.gtfs || {};
    // Mobility Database titles join the provider and the publishing authority: only the network name is meaningful.
    const names = candidate.source === 'mdb' ? [candidate.name] : [candidate.name, candidate.title, candidate.gtfs?.title];
    if (AGGREGATE_NAME.test(names.join(' '))) return 'nom de jeu agrégé';
    if ((candidate.areaTypes || []).includes('pays')) return 'couverture nationale';
    // The networks transport.data.gouv.fr lists are the agencies of the GTFS: when all its lines belong to one of them,
    // the others are operators of that one network (Envibus: four operators, every line under « ENVIBUS »).
    if ((candidate.gtfs?.networks || []).length >= 4 && gtfs.stats?.agenciesWithRoutes !== 1) return (candidate.gtfs.networks.length) + ' réseaux dans le même GTFS';
    if ((candidate.offers || []).length >= 4 && (candidate.siblings || 1) === 1) return candidate.offers.length + ' offres commerciales dans le même jeu';
    // A German Verkehrsverbund is one fare network run by many operators: its agency count alone does not make it an aggregate.
    const verbund = /verkehrsverbund|tarifverbund|\bverbund\b/i.test([candidate.name, candidate.title].join(' '));
    if ((gtfs.agencies || []).length >= 25 && !verbund) return gtfs.agencies.length + ' agences dans le même GTFS';
    if (gtfs.spanKm > 600 && (gtfs.agencies || []).length >= 8) return 'étendue nationale (' + gtfs.spanKm + ' km)';
    return null;
}

// Share of the smaller stop fingerprint found in the other one (both reduced to the larger sampling modulus).
export function overlap(a, b) {
    if (!a?.stopFingerprint?.length || !b?.stopFingerprint?.length) return 0;
    if (a.fingerprintSampling !== 'modulo' && a.fingerprintStep > 1) return 0;
    if (b.fingerprintSampling !== 'modulo' && b.fingerprintStep > 1) return 0;
    const step = Math.max(a.fingerprintStep || 1, b.fingerprintStep || 1);
    const left = a.stopFingerprint.filter(hash => hash % step === 0);
    const right = new Set(b.stopFingerprint.filter(hash => hash % step === 0));
    if (left.length < 5 || right.size < 5) return 0;
    let shared = 0;
    for (const hash of left) if (right.has(hash)) shared++;
    return shared / Math.min(left.length, right.size);
}

// Share of the smaller line-name fingerprint found in the other one; null when a side has none (results validated
// before it existed) or too few lines to tell.
export function lineOverlap(a, b) {
    if (!a?.routeFingerprint || !b?.routeFingerprint) return null;
    const step = Math.max(a.routeFingerprintStep || 1, b.routeFingerprintStep || 1);
    const left = a.routeFingerprint.filter(hash => hash % step === 0);
    const right = new Set(b.routeFingerprint.filter(hash => hash % step === 0));
    if (left.length < 3 || right.size < 3) return null;
    let shared = 0;
    for (const hash of left) if (right.has(hash)) shared++;
    return shared / Math.min(left.length, right.size);
}

const boxesTouch = (a, b) => a && b && a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

// Normalized URL keys: data.gouv.fr resource UUIDs and transport.data.gouv.fr resource ids identify a resource
// whatever the URL form used.
export function urlKeys(url) {
    if (!url) return [];
    const keys = new Set();
    try {
        const parsed = new URL(url);
        keys.add((parsed.hostname + parsed.pathname).toLowerCase().replace(/\/+$/, '') + parsed.search);
    } catch { keys.add(url); }
    const uuid = /\/datasets\/r\/([0-9a-f-]{36})/i.exec(url);
    if (uuid) keys.add('datagouv:' + uuid[1].toLowerCase());
    const tdg = /transport\.data\.gouv\.fr\/resources\/(\d+)/.exec(url);
    if (tdg) keys.add('tdg:' + tdg[1]);
    return [...keys];
}

// Real-time feeds usable by one candidate, decided from the checks (match ratios) and the declared types.
export function selectRealtime(candidate, result, siblingsResults = []) {
    const chosen = {};
    const issues = [];
    for (const check of result?.realtime || []) {
        if (!USABLE.has(check.status)) {
            issues.push({ url: check.url, status: check.status, error: check.error || null });
            continue;
        }
        const match = check.match || {};
        const score = match.trips ?? match.routes ?? match.stops ?? null;
        // Several static feeds in one dataset: the feed belongs to the one whose identifiers it matches best.
        if (siblingsResults.length) {
            const better = siblingsResults.some(other => (other.realtime || []).some(item => item.url === check.url && USABLE.has(item.status) &&
                ((item.match?.trips ?? item.match?.routes ?? -1) > (score ?? -1))));
            if (better) continue;
            if (check.entities === 0) { issues.push({ url: check.url, status: 'ambiguous', error: 'flux vide, rattachement impossible entre plusieurs GTFS' }); continue; }
        }
        if (score != null && score < 0.5 && check.entities > 0) { issues.push({ url: check.url, status: 'weak-match', error: 'identifiants peu cohérents (' + score + ')' }); continue; }
        let types = [];
        if (check.entities > 0) {
            if (check.kinds.vehicles && check.vehiclesWithPosition) types.push('vehiclePositions');
            if (check.kinds.tripUpdates) types.push('tripUpdates');
            if (check.kinds.alerts) types.push('serviceAlerts');
        } else types = [...new Set(check.declared || [])];
        if (!types.length) { issues.push({ url: check.url, status: 'unknown-type', error: 'type d’entités inconnu (flux vide, non déclaré)' }); continue; }
        const rank = { ok: 3, lagging: 2, empty: 1 }[check.status];
        for (const type of types) {
            const current = chosen[type];
            if (!current || rank > current.rank || (rank === current.rank && (score ?? 0) > (current.score ?? 0))) {
                chosen[type] = { url: check.url, rank, score, status: check.status, prefixes: check.prefixes || {}, check };
            }
        }
    }
    return { chosen, issues };
}

export function level(chosen) {
    const vp = !!chosen.vehiclePositions, tu = !!chosen.tripUpdates, sa = !!chosen.serviceAlerts;
    if (vp && tu && sa) return 'A';
    if (vp) return 'B';
    if (tu) return 'C';
    return 'D';
}

function preference(entry) {
    return (entry.source === 'existing' ? 1000 : 0) + (entry.source === 'tdg' ? 100 : 0) + ({ A: 40, B: 30, C: 20, D: 10 }[entry.level] || 0) +
        (entry.candidate.official ? 5 : 0) + (entry.result?.gtfs?.stats?.stops ? Math.min(4, Math.log10(entry.result.gtfs.stats.stops)) : 0);
}

export function classify({ candidates, existing = [], results, now = Date.now() }) {
    const byDataset = new Map();
    for (const candidate of candidates) {
        if (candidate.source !== 'tdg' || (candidate.siblings || 1) < 2) continue;
        if (!byDataset.has(candidate.datasetId)) byDataset.set(candidate.datasetId, []);
        byDataset.get(candidate.datasetId).push(candidate);
    }
    const entries = [];
    for (const candidate of [...existing, ...candidates]) {
        const result = results.get(candidate.key) || null;
        const validation = validationState(result, now);
        const siblings = (byDataset.get(candidate.datasetId) || []).filter(other => other.key !== candidate.key).map(other => results.get(other.key)).filter(Boolean);
        const { chosen, issues } = validation.state === 'functional' ? selectRealtime(candidate, result, siblings) : { chosen: {}, issues: [] };
        const entry = {
            key: candidate.key, source: candidate.source, candidate, result, validation, chosen, rtIssues: issues,
            level: validation.state === 'functional' ? level(chosen) : null, decision: null, reasons: []
        };
        if (candidate.source === 'existing') entry.decision = 'existing';
        else if (candidate.excluded) entry.decision = 'excluded', entry.reasons.push('exclusion manuelle : ' + candidate.excluded);
        else if (validation.state !== 'functional') entry.decision = validation.state, entry.reasons.push(validation.reason);
        else if (!integrable(candidate.license)) entry.decision = 'license', entry.reasons.push(candidate.license.name);
        else {
            const aggregate = aggregateReason(candidate, result);
            if (aggregate) entry.decision = 'aggregate', entry.reasons.push(aggregate);
            else entry.decision = 'integrate';
        }
        entries.push(entry);
    }

    // Duplicates: same resource, same file, same final URL, or the same stops.
    const index = new Map();
    const remember = (key, entry) => { if (!index.has(key)) index.set(key, []); index.get(key).push(entry); };
    for (const entry of entries) {
        if (!['integrate', 'existing'].includes(entry.decision)) continue;
        const download = entry.result?.download;
        for (const key of [...urlKeys(entry.candidate.gtfs?.url), ...urlKeys(download?.finalUrl)]) remember('url:' + key, entry);
        if (download?.sha256) remember('sha:' + download.sha256, entry);
        for (const feed of entry.candidate.realtime || []) {
            for (const key of urlKeys(feed.url)) remember('rt:' + key, entry);
            if (feed.tdgId) remember('rt:tdg:' + feed.tdgId, entry);
            if (feed.resourceId && /^[0-9a-f-]{36}$/.test(feed.resourceId)) remember('rt:datagouv:' + feed.resourceId, entry);
        }
        if (entry.candidate.gtfs?.tdgId) remember('url:tdg:' + entry.candidate.gtfs.tdgId, entry);
        if (/^[0-9a-f-]{36}$/.test(entry.candidate.gtfs?.resourceId || '')) remember('url:datagouv:' + entry.candidate.gtfs.resourceId, entry);
    }
    // Networks already shipped are matched by name and place too: their own validation may have failed (dead URL,
    // key needed) and left no stop fingerprint to compare.
    const tokens = value => new Set(nameKey(value).split(' ').filter(word => word.length > 2));
    const distanceKm = (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) * Math.cos(a[0] * Math.PI / 180)) * 111;
    const shipped = entries.filter(entry => entry.decision === 'existing' && entry.candidate.center);
    for (const entry of entries) {
        if (entry.decision !== 'integrate' || !entry.result?.gtfs?.center) continue;
        const words = tokens(entry.candidate.name + ' ' + (entry.candidate.offers || []).join(' '));
        for (const official of shipped) {
            const own = tokens(official.candidate.name);
            if (!own.size || ![...own].every(word => words.has(word))) continue;
            if (distanceKm(entry.result.gtfs.center, official.candidate.center) > 40) continue;
            entry.decision = 'duplicate';
            entry.duplicateOf = official.candidate.id;
            entry.reasons.push('doublon du réseau déjà intégré « ' + official.candidate.name + ' » (nom et territoire)');
            break;
        }
    }
    const duplicateOf = new Map();
    const mark = (loser, winner, why) => {
        if (loser === winner || duplicateOf.has(loser) || loser.decision === 'existing') return;
        duplicateOf.set(loser, winner);
        loser.decision = 'duplicate';
        loser.duplicateOf = winner.candidate.source === 'existing' ? winner.candidate.id : winner.key;
        loser.reasons.push('doublon de ' + (winner.candidate.name || winner.key) + ' (' + why + ')');
    };
    for (const [key, group] of index) {
        if (group.length < 2 || (key.startsWith('rt:') && !group.some(entry => entry.decision === 'existing'))) continue;
        const sorted = [...new Set(group)].sort((a, b) => preference(b) - preference(a));
        for (const loser of sorted.slice(1)) mark(loser, sorted[0], key.startsWith('sha:') ? 'fichier identique' : key.startsWith('rt:') ? 'même flux temps réel' : 'même URL');
    }
    const live = entries.filter(entry => ['integrate', 'existing'].includes(entry.decision) && entry.result?.gtfs);
    for (let i = 0; i < live.length; i++) {
        for (let j = i + 1; j < live.length; j++) {
            const a = live[i], b = live[j];
            if (a.decision === 'duplicate' || b.decision === 'duplicate') continue;
            if (!boxesTouch(a.result.gtfs.bbox, b.result.gtfs.bbox)) continue;
            // Stations shared by a train and a coach network do not make them the same network.
            const dominant = gtfs => Object.entries(gtfs.modes || {}).sort((x, y) => y[1] - x[1])[0]?.[0];
            const modesA = new Set(Object.keys(a.result.gtfs.modes || {})), modesB = Object.keys(b.result.gtfs.modes || {});
            if (dominant(a.result.gtfs) !== dominant(b.result.gtfs) && !modesB.some(mode => modesA.has(mode) && mode === dominant(b.result.gtfs))) continue;
            const shared = overlap(a.result.gtfs, b.result.gtfs);
            if (shared < 0.8) continue;
            const sizeA = a.result.gtfs.stats.stops, sizeB = b.result.gtfs.stats.stops;
            const sameName = nameKey(a.candidate.name) && nameKey(a.candidate.name) === nameKey(b.candidate.name);
            if (shared >= 0.9 && Math.max(sizeA, sizeB) <= Math.min(sizeA, sizeB) * 1.6 || sameName) {
                const [winner, loser] = preference(a) >= preference(b) ? [a, b] : [b, a];
                mark(loser, winner, Math.round(shared * 100) + ' % d’arrêts communs');
            } else {
                // One network included in a larger one: keep the larger only when it offers at least the same
                // real-time capability, so the same vehicles are never displayed twice.
                const [small, large] = sizeA <= sizeB ? [a, b] : [b, a];
                // Its stops served by other lines (Sillages: urban lines A to G inside the school network's 1S to 33S):
                // another network of the same territory. Not applied to the same network published twice above, whose
                // line names may follow two conventions (Vitré: « 3510 » and « 10 »).
                const lines = lineOverlap(a.result.gtfs, b.result.gtfs);
                if (lines !== null && lines < 0.5) large.overlaps = [...(large.overlaps || []), small.decision === 'existing' ? small.candidate.id : small.key];
                else if ((large.level || 'D') <= (small.level || 'D') || small.decision === 'existing') {
                    if (small.decision !== 'existing') mark(small, large, 'inclus à ' + Math.round(shared * 100) + ' %');
                    else large.overlaps = [...(large.overlaps || []), small.candidate.id];
                } else large.overlaps = [...(large.overlaps || []), small.key];
            }
        }
    }
    return entries;
}
