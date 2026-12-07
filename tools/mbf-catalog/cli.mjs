#!/usr/bin/env node
// My Bus Finder catalogue tool: discovery, validation, generation of the MBF documents and packs, reports.
// Usage: node tools/mbf-catalog/cli.mjs <command> [options]   (see README.md in this directory)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promises as fs } from 'node:fs';
import { createClient } from './lib/http.mjs';
import { tdgCandidates, mdbCandidates, manualCandidates, parseCsv, SOURCES } from './lib/sources.mjs';
import { validateCandidates } from './lib/validate.mjs';
import { readJSON, writeJSON, log } from './lib/util.mjs';
import { existingCandidates } from './lib/existing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');

function parseArgs(argv) {
    const options = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (!arg.startsWith('--')) { options._.push(arg); continue; }
        const [name, inline] = arg.slice(2).split('=', 2);
        const value = inline ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
        options[name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    }
    return options;
}

const list = value => value === undefined || value === true ? null : String(value).split(',').map(item => item.trim()).filter(Boolean);

export function settings(options) {
    return {
        cacheDir: path.resolve(options.cache || path.join(here, '.cache')),
        configDir: path.resolve(options.config || path.join(here, 'config')),
        appDir: path.resolve(options.app || path.join(ROOT, 'app')),
        reportDir: path.resolve(options.reports || path.join(here, 'reports')),
        concurrency: Number(options.concurrency || 6),
        timeout: Number(options.timeout || 20) * 1000,
        retries: Number(options.retries ?? 3),
        maxGtfsMb: Number(options.maxGtfsMb || 150),
        maxAgeHours: Number(options.maxAge || 20),
        dryRun: !!options.dryRun,
        countries: list(options.country)?.map(code => code.toUpperCase()) || null,
        regions: list(options.region),
        modes: list(options.mode),
        realtime: options.realtime ? String(options.realtime) : null,
        feedTypes: list(options.feed),
        licenses: list(options.license),
        statuses: list(options.status),
        sources: list(options.source)?.filter(source => source !== 'existing') || ['tdg', 'mdb', 'manual'],
        // Validation filter by origin (tdg, mdb, manual = config/sources.json, existing = networks of the base pack);
        // none = everything.
        sourceFilter: list(options.source),
        limit: options.limit ? Number(options.limit) : null,
        onlyFailed: !!options.onlyFailed,
        resume: options.resume !== 'false' && !options.noResume,
        today: options.today || null
    };
}

async function discover(config, client) {
    const licenseOverrides = await readJSON(path.join(config.configDir, 'licenses.json'), {});
    const all = [], alternatives = [];
    const catalogs = {};
    if (config.sources.includes('tdg')) {
        log('Catalogue', SOURCES.tdg.name);
        const datasets = await client.json(SOURCES.tdg.api, { maxBytes: 64 * 1048576, timeout: 60000 });
        const { candidates, alternatives: other } = tdgCandidates(datasets, { licenseOverrides });
        all.push(...candidates);
        alternatives.push(...other);
        catalogs.tdg = { datasets: datasets.length, candidates: candidates.length, alternatives: other.length };
    }
    if (config.sources.includes('mdb')) {
        log('Catalogue', SOURCES.mdb.name);
        const text = (await client.buffer(SOURCES.mdb.api, { maxBytes: 64 * 1048576, timeout: 60000 })).body.toString('utf8');
        const rows = parseCsv(text);
        const candidates = mdbCandidates(rows, { licenseOverrides });
        all.push(...candidates);
        catalogs.mdb = { rows: rows.length, candidates: candidates.length };
    }
    if (config.sources.includes('manual')) {
        const candidates = manualCandidates(await readJSON(path.join(config.configDir, 'sources.json'), { datasets: [] }));
        all.push(...candidates);
        catalogs.manual = { candidates: candidates.length };
    }
    const existing = await existingCandidates(config.appDir);
    const exclusions = await readJSON(path.join(config.configDir, 'exclusions.json'), { keys: {}, urls: {} });
    for (const candidate of all) {
        const reason = exclusions.keys?.[candidate.key] || exclusions.urls?.[candidate.gtfs?.url];
        if (reason) candidate.excluded = reason;
    }
    const result = { discoveredAt: new Date().toISOString(), catalogs, candidates: all, alternatives, existing };
    await writeJSON(path.join(config.cacheDir, 'candidates.json'), result);
    log('Découverts :', all.length, 'jeux GTFS,', alternatives.length, 'sources sans GTFS,', existing.length, 'réseaux déjà intégrés');
    return result;
}

function filterCandidates(candidates, config) {
    let selected = candidates.filter(candidate => !candidate.excluded);
    if (config.sourceFilter) selected = selected.filter(candidate => config.sourceFilter.includes(candidate.source));
    if (config.countries) selected = selected.filter(candidate => config.countries.includes(candidate.country));
    if (config.regions) selected = selected.filter(candidate => config.regions.some(region =>
        [candidate.subdivision, candidate.area, candidate.region].some(value => value && value.toLowerCase().includes(region.toLowerCase()))));
    if (config.licenses) selected = selected.filter(candidate => config.licenses.includes(candidate.license?.id) || config.licenses.includes(candidate.license?.policy));
    if (config.realtime === 'yes') selected = selected.filter(candidate => candidate.realtime?.length);
    if (config.realtime === 'no') selected = selected.filter(candidate => !candidate.realtime?.length);
    if (config.feedTypes) selected = selected.filter(candidate => candidate.realtime?.some(feed => feed.declared?.some(type => config.feedTypes.includes(type))));
    if (config.limit) selected = selected.slice(0, config.limit);
    return selected;
}

async function validate(config, client) {
    let discovered = await readJSON(path.join(config.cacheDir, 'candidates.json'), null);
    if (!discovered) discovered = await discover(config, client);
    const selected = filterCandidates([...discovered.existing, ...discovered.candidates], config);
    log('Validation de', selected.length, 'jeux de données (concurrence', config.concurrency + ')');
    const started = Date.now();
    const results = await validateCandidates(selected, {
        client, cacheDir: config.cacheDir, concurrency: config.concurrency, maxGtfsMb: config.maxGtfsMb, resume: config.resume,
        onlyFailed: config.onlyFailed, maxAgeHours: config.maxAgeHours, now: config.today ? new Date(config.today) : new Date(),
        onProgress(done, total, candidate, result, skipped) {
            if (skipped && done % 50) return;
            const rt = (result.realtime || []).map(item => item.status).join(',');
            log(`[${done}/${total}]`, skipped ? '(cache)' : '', candidate.key, candidate.name, '→', result.outcome, result.gtfs?.status || result.error || '', rt);
        }
    });
    const summary = {};
    for (const result of results) summary[result.gtfs?.status || result.outcome] = (summary[result.gtfs?.status || result.outcome] || 0) + 1;
    log('Validation terminée en', Math.round((Date.now() - started) / 1000), 's', JSON.stringify(summary), JSON.stringify(client.stats));
    return results;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const command = options._[0] || 'help';
    const config = settings(options);
    await fs.mkdir(config.cacheDir, { recursive: true });
    const client = createClient({ concurrency: config.concurrency * 2, timeout: config.timeout, retries: config.retries });
    switch (command) {
        case 'discover': await discover(config, client); break;
        case 'validate': await validate(config, client); break;
        case 'generate': await (await import('./lib/generate.mjs')).generate(config); break;
        case 'report': await (await import('./lib/report.mjs')).report(config); break;
        case 'stats': await (await import('./lib/report.mjs')).stats(config); break;
        // Cheap check of the published networks (URLs, stubs, real-time feeds): reports/status.{json,md}.
        case 'verify': await (await import('./lib/verify.mjs')).verify(config, { only: list(options.network) }); break;
        case 'check': {
            // Periodic check: revalidate what is integrated (and what failed), regenerate, never drop a network on a
            // temporary failure (see classify.mjs).
            config.maxAgeHours = Number(options.maxAge || 6);
            await discover(config, client);
            await validate(config, client);
            await (await import('./lib/generate.mjs')).generate(config);
            await (await import('./lib/verify.mjs')).verify(config);
            await (await import('./lib/report.mjs')).report(config);
            break;
        }
        case 'run':
            await discover(config, client);
            await validate(config, client);
            await (await import('./lib/generate.mjs')).generate(config);
            await (await import('./lib/report.mjs')).report(config);
            break;
        default:
            console.log(`Commandes : discover | validate | generate | verify [--network id1,id2] | report | stats | check | run
Options : --country FR,CH  --region occitanie  --source tdg,mdb,manual  --license CC-BY-4.0|ok  --realtime yes|no
          --feed vehiclePositions  --status valid  --mode bus  --limit N  --concurrency 6  --timeout 20 (s)
          --retries 3  --max-gtfs-mb 150  --max-age 20 (h)  --only-failed  --no-resume  --dry-run
          --cache DIR  --config DIR  --app DIR`);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => { console.error(error.stack || error.message); process.exit(1); });
}
