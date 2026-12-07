// Code generé par ia, controlé OK Bechir Abidi

// Static GTFS validation: structure, identifiers, references, calendars, coordinates, time zone, territory.
// Streams every table (stop_times included) so very large feeds stay within a bounded memory.
import { openZip } from './zip.mjs';
import { rows } from './csv.mjs';
import { isTimeZone, round } from './util.mjs';
import { inTerritory, FRANCE_OVERSEAS, COUNTRY_BOXES } from './countries.mjs';

const REQUIRED = ['agency.txt', 'stops.txt', 'routes.txt', 'trips.txt', 'stop_times.txt'];
const TIME = /^(\d{1,3}):([0-5]\d):([0-5]\d)$/;
const DATE = /^(\d{4})(\d{2})(\d{2})$/;

export function modeOf(type) {
    const t = Number(type);
    if (!Number.isInteger(t)) return null;
    if (t === 0 || (t >= 900 && t < 1000)) return 'tram';
    if (t === 1 || t === 12 || (t >= 400 && t < 500)) return 'metro';
    if (t === 2 || (t >= 100 && t < 200)) return 'rail';
    if (t === 3 || (t >= 700 && t < 800)) return 'bus';
    if (t >= 200 && t < 300) return 'coach';
    if (t === 4 || t === 1000 || t === 1200) return 'ferry';
    if (t === 11 || t === 800) return 'trolleybus';
    if (t === 5 || t === 6 || t === 7 || t === 1300 || t === 1400) return 'cable';
    if (t === 715 || t === 1500 || t === 1501) return 'demand';
    return 'other';
}

function validRouteType(t) {
    const n = Number(t);
    return Number.isInteger(n) && ((n >= 0 && n <= 7) || n === 11 || n === 12 || (n >= 100 && n <= 1799));
}

function parseDate(value) {
    const match = DATE.exec(value || '');
    if (!match) return null;
    const date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
    return date.getUTCMonth() === +match[2] - 1 ? value : null;
}
function addDays(key, days) {
    const date = new Date(Date.UTC(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8) + days));
    return date.toISOString().slice(0, 10).replace(/-/g, '');
}
function weekday(key) { return new Date(Date.UTC(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8))).getUTCDay(); }

async function* table(zip, name, encoding) {
    if (!zip.has(name)) return;
    const stream = await zip.stream(name);
    let header = null;
    for await (const row of rows(stream, { encoding })) {
        if (!header) { header = row.map(value => value.trim()); yield { header }; continue; }
        yield { row };
    }
}

// Reads a table into column-indexed rows; `columns` are the header names wanted.
async function each(zip, name, columns, callback, encoding) {
    let index = null;
    let count = 0;
    for await (const item of table(zip, name, encoding)) {
        if (item.header) {
            index = columns.map(column => item.header.indexOf(column));
            continue;
        }
        count++;
        callback(index.map(i => (i < 0 ? '' : (item.row[i] ?? '').trim())), item.row, index);
    }
    return { count, present: !!index, missing: index ? columns.filter((_, i) => index[i] < 0) : columns };
}

// 32-bit hashes of stop positions rounded to ~100 m, used to detect feeds that describe the same stops.
function positionHash(lat, lon) {
    const text = Math.round(lat * 1000) + ':' + Math.round(lon * 1000);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return hash >>> 0;
}

// 32-bit hashes of line names (short name, else long name), case, accents, punctuation and a « Ligne » prefix
// ignored: two feeds sharing their stops but not their lines (urban and school networks of one territory) are two
// networks, not two copies of one.
export function routeNameHash(short, long) {
    const text = String(short || long || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/^(?:ligne|line|linie|linea|lijn)\b\s*/, '').replace(/[^a-z0-9]+/g, '');
    if (!text) return null;
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return hash >>> 0;
}

function quantile(sorted, q) { return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]; }

export async function validateGtfs(file, { today, country = null, encoding = 'utf-8', keepSets = true } = {}) {
    const errors = [], warnings = [];
    const result = { errors, warnings, stats: {}, agencies: [], modes: {}, routeTypes: {} };
    let zip;
    try {
        zip = await openZip(file);
    } catch (error) {
        errors.push('Archive : ' + error.message);
        return finish(result, today);
    }
    try {
        const names = zip.names();
        result.files = names.filter(name => !name.includes('/')).sort();
        result.archive = { size: zip.size, uncompressed: zip.totalUncompressed };
        const nested = names.filter(name => name.endsWith('/stops.txt'));
        for (const name of REQUIRED) if (!zip.has(name)) errors.push(name + ' manquant' + (nested.length ? ' (fichiers dans un sous-dossier)' : ''));
        if (!zip.has('calendar.txt') && !zip.has('calendar_dates.txt')) errors.push('calendar.txt et calendar_dates.txt absents');
        if (errors.length) return finish(result, today);

        // agency.txt
        const zones = new Set();
        await each(zip, 'agency.txt', ['agency_id', 'agency_name', 'agency_url', 'agency_timezone', 'agency_lang'], ([id, name, url, timezone, lang]) => {
            result.agencies.push({ id, name, url, timezone, lang });
            if (timezone) zones.add(timezone);
        }, encoding);
        if (!result.agencies.length) errors.push('agency.txt vide');
        const zoneList = [...zones];
        if (!zoneList.length) errors.push('agency_timezone absent');
        else if (!zoneList.every(isTimeZone)) errors.push('Fuseau horaire IANA invalide : ' + zoneList.filter(zone => !isTimeZone(zone)).join(', '));
        else if (zoneList.length > 1) errors.push('agency_timezone différents selon les agences (' + zoneList.join(', ') + ')');
        result.timezone = zoneList[0] || null;
        result.language = result.agencies.find(agency => agency.lang)?.lang?.toLowerCase() || null;
        const agencyIds = new Set(result.agencies.map(agency => agency.id));

        // feed_info.txt (optional)
        if (zip.has('feed_info.txt')) {
            await each(zip, 'feed_info.txt', ['feed_publisher_name', 'feed_publisher_url', 'feed_lang', 'feed_start_date', 'feed_end_date', 'feed_version'],
                ([publisher, url, lang, start, end, version]) => { result.feedInfo ||= { publisher, url, lang, start, end, version }; }, encoding);
        }

        // stops.txt
        const stops = new Set();
        const lats = [], lons = [];
        const hashes = new Set();
        let badCoordinates = 0, duplicateStops = 0, replacement = 0;
        const stopsRead = await each(zip, 'stops.txt', ['stop_id', 'stop_lat', 'stop_lon', 'location_type', 'stop_name', 'parent_station'], ([id, lat, lon, type, name]) => {
            if (!id) return;
            if (stops.has(id)) duplicateStops++;
            stops.add(id);
            if (name.includes('�')) replacement++;
            const kind = type === '' ? 0 : Number(type);
            if (kind >= 3) return;
            const y = Number(lat), x = Number(lon);
            if (lat === '' || lon === '' || !Number.isFinite(y) || !Number.isFinite(x) || Math.abs(y) > 90 || Math.abs(x) > 180 || (y === 0 && x === 0)) {
                badCoordinates++;
                return;
            }
            if (kind === 0) {
                lats.push(y); lons.push(x);
                hashes.add(positionHash(y, x));
            }
        }, encoding);
        result.stats.stops = stops.size;
        if (!stops.size) errors.push('Aucun arrêt');
        if (duplicateStops) errors.push(duplicateStops + ' stop_id en double');
        if (badCoordinates) (badCoordinates > stops.size * 0.05 ? errors : warnings).push(badCoordinates + ' arrêts sans coordonnées valides');
        if (replacement) warnings.push('Encodage suspect (caractères non UTF-8 dans ' + replacement + ' noms d’arrêts)');
        if (stopsRead.missing.includes('stop_lat')) errors.push('stops.txt sans stop_lat/stop_lon');

        if (!lats.length && stops.size) errors.push('Aucun point d’arrêt (location_type 0) localisé');
        if (lats.length) {
            const sortedLat = Float64Array.from(lats).sort(), sortedLon = Float64Array.from(lons).sort();
            const trim = lats.length > 200 ? 0.005 : 0;
            const box = [quantile(sortedLat, trim), quantile(sortedLon, trim), quantile(sortedLat, 1 - trim), quantile(sortedLon, 1 - trim)];
            result.bbox = box.map(value => round(value, 4));
            result.fullBbox = [sortedLat[0], sortedLon[0], sortedLat.at(-1), sortedLon.at(-1)].map(value => round(value, 4));
            result.center = [round(quantile(sortedLat, 0.5), 5), round(quantile(sortedLon, 0.5), 5)];
            const outliers = lats.filter((lat, i) => lat < box[0] - 0.5 || lat > box[2] + 0.5 || lons[i] < box[1] - 0.5 || lons[i] > box[3] + 0.5).length;
            if (outliers) warnings.push(outliers + ' arrêts très éloignés du reste du réseau');
            const spanKm = Math.max((box[2] - box[0]) * 111, (box[3] - box[1]) * 111 * Math.cos(result.center[0] * Math.PI / 180));
            result.spanKm = Math.round(spanKm);
            if (country && (COUNTRY_BOXES[country] || country === 'FR')) {
                if (!inTerritory(result.center, country)) errors.push('Arrêts hors du territoire annoncé (' + country + ')');
                result.territory = country === 'FR' ? (FRANCE_OVERSEAS.find(code => COUNTRY_BOXES[code].some(([s, w, n, e]) =>
                    result.center[0] >= s && result.center[0] <= n && result.center[1] >= w && result.center[1] <= e)) || 'FR') : country;
            }
            // A bounded sample keeps the fingerprint small for national feeds.
            // Sampling by hash value (power-of-two modulus) keeps fingerprints of different sizes comparable: both
            // sides are reduced to the larger modulus before comparison (see overlap() in classify.mjs).
            let step = 1;
            while (hashes.size / step > 4000) step *= 2;
            result.stopFingerprint = [...hashes].filter(hash => hash % step === 0).sort((a, b) => a - b);
            result.fingerprintStep = step;
            result.fingerprintSampling = 'modulo';
        }

        // routes.txt
        const routes = new Set();
        const colors = new Map();
        let badTypes = 0, unknownAgency = 0;
        const agencyRoutes = new Map();
        const lineHashes = new Set();
        await each(zip, 'routes.txt', ['route_id', 'route_type', 'agency_id', 'route_color', 'route_short_name', 'route_long_name'], ([id, type, agency, color, short, long]) => {
            if (!id) return;
            routes.add(id);
            const line = routeNameHash(short, long);
            if (line !== null) lineHashes.add(line);
            if (!validRouteType(type)) badTypes++;
            else {
                result.routeTypes[type] = (result.routeTypes[type] || 0) + 1;
                const mode = modeOf(type);
                result.modes[mode] = (result.modes[mode] || 0) + 1;
            }
            if (agency && !agencyIds.has(agency)) unknownAgency++;
            if (!agency && agencyIds.size > 1) unknownAgency++;
            agencyRoutes.set(agency || '', (agencyRoutes.get(agency || '') || 0) + 1);
            if (/^[0-9a-f]{6}$/i.test(color)) colors.set(color.toUpperCase(), (colors.get(color.toUpperCase()) || 0) + 1);
            if (!short && !long) badTypes += 0;
        }, encoding);
        result.stats.routes = routes.size;
        result.stats.agenciesWithRoutes = [...agencyRoutes.keys()].length;
        if (!routes.size) errors.push('Aucune ligne');
        if (badTypes) (badTypes > routes.size * 0.05 ? errors : warnings).push(badTypes + ' route_type invalides');
        if (unknownAgency) warnings.push(unknownAgency + ' lignes rattachées à une agence inconnue');
        result.dominantColor = [...colors].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
        // Bounded like the stop fingerprint (same power-of-two sampling, see overlap() in classify.mjs).
        let lineStep = 1;
        while (lineHashes.size / lineStep > 2000) lineStep *= 2;
        result.routeFingerprint = [...lineHashes].filter(hash => hash % lineStep === 0).sort((a, b) => a - b);
        result.routeFingerprintStep = lineStep;

        // calendar.txt / calendar_dates.txt
        const services = new Map();
        let start = null, end = null, badDates = 0;
        const widen = (from, to) => {
            if (from && (!start || from < start)) start = from;
            if (to && (!end || to > end)) end = to;
        };
        await each(zip, 'calendar.txt', ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'],
            ([id, mo, tu, we, th, fr, sa, su, from, to]) => {
                const a = parseDate(from), b = parseDate(to);
                if (!id || !a || !b || a > b) { badDates++; return; }
                // Sunday first, as Date.getUTCDay().
                services.set(id, { days: [su, mo, tu, we, th, fr, sa].map(value => value === '1'), start: a, end: b, added: new Set(), removed: new Set() });
                widen(a, b);
            }, encoding);
        await each(zip, 'calendar_dates.txt', ['service_id', 'date', 'exception_type'], ([id, date, type]) => {
            const day = parseDate(date);
            if (!id || !day || !['1', '2'].includes(type)) { badDates++; return; }
            if (!services.has(id)) services.set(id, { days: [], start: null, end: null, added: new Set(), removed: new Set() });
            const service = services.get(id);
            (type === '1' ? service.added : service.removed).add(day);
            if (type === '1') widen(day, day);
        }, encoding);
        if (badDates) warnings.push(badDates + ' lignes de calendrier invalides');
        result.stats.services = services.size;
        result.dateRange = start ? { start, end } : null;
        if (!services.size) errors.push('Aucun calendrier de service');
        const runs = (service, day) => service.removed.has(day) ? false : service.added.has(day) ||
            (!!service.start && day >= service.start && day <= service.end && service.days[weekday(day)]);
        if (today) {
            const week = Array.from({ length: 7 }, (_, i) => addDays(today, i));
            result.activeDays = week.filter(day => [...services.values()].some(service => runs(service, day))).length;
            const activeServices = new Set([...services].filter(([, service]) => week.some(day => runs(service, day))).map(([id]) => id));
            result.activeServiceCount = activeServices.size;
        }

        // trips.txt
        const trips = new Set();
        const tripService = new Map();
        let tripRouteMissing = 0, tripServiceMissing = 0, duplicateTrips = 0, withShape = 0;
        const shapeIds = new Set();
        await each(zip, 'trips.txt', ['trip_id', 'route_id', 'service_id', 'shape_id'], ([id, route, service, shape]) => {
            if (!id) return;
            if (trips.has(id)) duplicateTrips++;
            trips.add(id);
            tripService.set(id, service);
            if (!routes.has(route)) tripRouteMissing++;
            if (!services.has(service)) tripServiceMissing++;
            if (shape) { withShape++; shapeIds.add(shape); }
        }, encoding);
        result.stats.trips = trips.size;
        if (!trips.size) errors.push('Aucune course');
        if (duplicateTrips) errors.push(duplicateTrips + ' trip_id en double');
        if (tripRouteMissing) (tripRouteMissing > trips.size * 0.01 ? errors : warnings).push(tripRouteMissing + ' courses vers une ligne inconnue');
        if (tripServiceMissing) (tripServiceMissing > trips.size * 0.05 ? errors : warnings).push(tripServiceMissing + ' courses vers un calendrier inconnu');

        // stop_times.txt (streamed)
        const tripsWithTimes = new Set();
        let unknownTrip = 0, unknownStop = 0, badTime = 0, maxHour = 0, stopTimes = 0;
        await each(zip, 'stop_times.txt', ['trip_id', 'stop_id', 'arrival_time', 'departure_time'], ([trip, stop, arrival, departure]) => {
            stopTimes++;
            if (!trips.has(trip)) unknownTrip++;
            else tripsWithTimes.add(trip);
            if (stop && !stops.has(stop)) unknownStop++;
            for (const value of [arrival, departure]) {
                if (!value) continue;
                const match = TIME.exec(value);
                if (!match) { badTime++; continue; }
                const hour = +match[1];
                if (hour > maxHour) maxHour = hour;
            }
        }, encoding);
        result.stats.stopTimes = stopTimes;
        result.stats.maxHour = maxHour;
        if (!stopTimes) errors.push('stop_times.txt vide');
        if (unknownTrip) (unknownTrip > stopTimes * 0.01 ? errors : warnings).push(unknownTrip + ' horaires vers une course inconnue');
        if (unknownStop) (unknownStop > stopTimes * 0.01 ? errors : warnings).push(unknownStop + ' horaires vers un arrêt inconnu');
        if (badTime) (badTime > stopTimes * 0.01 ? errors : warnings).push(badTime + ' heures mal formées');
        const tripsWithout = trips.size - tripsWithTimes.size;
        if (tripsWithout) (tripsWithout > trips.size * 0.1 ? errors : warnings).push(tripsWithout + ' courses sans horaires');
        if (maxHour > 48) warnings.push('Heures au-delà de 48:00:00 (' + maxHour + ' h)');

        // shapes.txt (presence and coverage only)
        result.hasShapes = zip.has('shapes.txt');
        result.stats.shapeCoverage = trips.size ? round(withShape / trips.size, 3) : 0;
        if (result.hasShapes && shapeIds.size) {
            const known = new Set();
            await each(zip, 'shapes.txt', ['shape_id'], ([id]) => { if (shapeIds.has(id)) known.add(id); }, encoding);
            const missing = shapeIds.size - known.size;
            if (missing) warnings.push(missing + ' tracés référencés absents de shapes.txt');
        } else if (!result.hasShapes) warnings.push('shapes.txt absent (tracés reconstruits à partir des arrêts)');
        result.hasFrequencies = zip.has('frequencies.txt');

        if (keepSets) Object.defineProperty(result, 'sets', { value: { trips, routes, stops, tripService }, enumerable: false, configurable: true });
        return finish(result, today);
    } catch (error) {
        errors.push('Lecture : ' + error.message);
        return finish(result, today);
    } finally {
        await zip?.close();
    }
}

function finish(result, today) {
    let status = result.errors.length ? 'invalid' : 'valid';
    if (status === 'valid' && today && result.dateRange) {
        if (result.dateRange.end < today) status = 'expired';
        else if (result.dateRange.start > addDays(today, 30)) status = 'future';
        else if (result.activeDays === 0) {
            result.warnings.push('Aucun service dans les 7 prochains jours');
            status = 'no-service';
        }
    }
    result.status = status;
    return result;
}
