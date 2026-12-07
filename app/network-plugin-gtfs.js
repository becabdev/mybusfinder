// code généré par ia, controle OK (07/12/2026)

(function (scope) {
    'use strict';

    const MB = 1024 * 1024;
    const ZIP_LIMIT = 32 * MB;
    const ENTRY_LIMIT = 40 * MB;
    const EXPANDED_LIMIT = 64 * MB;
    const TABLES = ['agency', 'routes', 'stops', 'trips', 'calendar', 'calendar_dates', 'stop_times', 'frequencies', 'shapes'];
    const REQUIRED = ['agency', 'routes', 'stops', 'trips', 'stop_times'];
    const dictionary = () => Object.create(null);
    const { safeId, cleanText } = typeof module !== 'undefined' && module.exports
        ? require('./network-plugins.js') : scope.NetworkPlugins;
    const color = value => /^[0-9a-f]{6}$/i.test(value || '') ? value : '';
    const coordinate = (value, max) => value !== '' && value != null && Number.isFinite(+value) && Math.abs(+value) <= max;
    const index = value => /^\d{1,9}$/.test(value || '');
    const date = value => {
        if (!/^\d{8}$/.test(value || '')) return false;
        const iso = value.slice(0, 4) + '-' + value.slice(4, 6) + '-' + value.slice(6);
        const time = Date.parse(iso);
        return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === iso;
    };
    const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'];
    const frequencyFields = ['start_time', 'end_time', 'headway_secs', 'exact_times'];
    function fields(row, keys) {
        const result = {};
        for (const key of keys) result[key] = row[key] ?? '';
        return result;
    }

    function corrupt() { throw new Error('Archive ZIP GTFS invalide ou non prise en charge'); }

    function* zipDirectory(bytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const u16 = offset => view.getUint16(offset, true);
        const u32 = offset => view.getUint32(offset, true);
        let end = bytes.length - 22;
        while (end >= Math.max(0, bytes.length - 65557)) {
            if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
            end--;
        }
        if (end < Math.max(0, bytes.length - 65557) || u16(end + 4) || u16(end + 6)) corrupt();
        const count = u16(end + 10);
        const directory = u32(end + 16);
        if (!count || count > 256 || count !== u16(end + 8) || directory + u32(end + 12) !== end) corrupt();
        let offset = directory;
        let expanded = 0;
        const filenames = new Set();
        const decoder = new TextDecoder();
        for (let i = 0; i < count; i++) {
            if (offset + 46 > end || u32(offset) !== 0x02014b50 || u16(offset + 34)) corrupt();
            const flags = u16(offset + 8), method = u16(offset + 10), crc = u32(offset + 16);
            const compressed = u32(offset + 20), size = u32(offset + 24), length = u16(offset + 28);
            const local = u32(offset + 42), filename = bytes.subarray(offset + 46, offset + 46 + length);
            offset += 46 + length + u16(offset + 30) + u16(offset + 32);
            if (offset > end) corrupt();
            const name = decoder.decode(filename);
            const match = /^((?:[^/\\]+\/)*)([a-z_]+)\.txt$/.exec(name);
            if (!match || !TABLES.includes(match[2]) || name.startsWith('__MACOSX/')) continue;
            if (name.split('/').some(part => !part || part === '..' || part === '.') || filenames.has(name)) corrupt();
            filenames.add(name);
            expanded += size;
            if (size > ENTRY_LIMIT || expanded > EXPANDED_LIMIT || (flags & 65) || ![0, 8].includes(method)) corrupt();
            if (local + 30 > directory || u32(local) !== 0x04034b50 || u16(local + 8) !== method ||
                u16(local + 6) !== flags || u16(local + 26) !== length) corrupt();
            const start = local + 30 + length + u16(local + 28);
            if (start + compressed > directory || !filename.every((value, j) => value === bytes[local + 30 + j])) corrupt();
            yield { folder: match[1], name: match[2], size, crc, method, data: bytes.subarray(start, start + compressed) };
        }
        if (offset !== end) corrupt();
    }

    const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
        for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
        return i;
    });

    const chunkSize = 65536;
    function* slices(bytes) {
        for (let position = 0; position < bytes.length; position += chunkSize) {
            yield bytes.subarray(position, position + chunkSize);
        }
    }

    async function* inflated(bytes) {
        let inflate;
        try { inflate = new DecompressionStream('deflate-raw'); }
        catch { throw new Error('Ce navigateur ne prend pas en charge la décompression ZIP GTFS'); }
        const iterator = slices(bytes);
        const stream = new ReadableStream({
            pull(controller) {
                const { value, done } = iterator.next();
                if (done) controller.close();
                else controller.enqueue(value);
            }
        });
        const reader = stream.pipeThrough(inflate).getReader();
        let finished = false;
        try {
            while (!finished) {
                const { value, done } = await reader.read();
                finished = done;
                if (!done) yield value;
            }
        } finally {
            if (!finished) void reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }

    function* csvRows(text, parser, final) {
        let { row, field, quoted, closed, header, count } = parser;
        let i = 0;
        for (; i < text.length - 1 || (final && i <= text.length); i++) {
            const ch = text[i];
            if (quoted) {
                if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
                else if (ch === '"') { quoted = false; closed = true; }
                else if (ch === undefined) throw new Error(parser.name + '.txt - champ entre guillemets incomplet');
                else field += ch;
            } else if (ch === ',' || ch === '\n' || ch === '\r' || ch === undefined) {
                row.push(field);
                field = '';
                closed = false;
                if (row.length > 128) throw new Error(parser.name + '.txt - trop de colonnes');
                if (ch === ',') continue;
                if (ch === '\r' && text[i + 1] === '\n') i++;
                if (row.some(Boolean)) {
                    if (!header) {
                        header = row.map(value => value.trim());
                        if (new Set(header).size !== header.length || parser.required.some(key => !header.includes(key))) {
                            throw new Error(parser.name + '.txt - colonnes obligatoires manquantes ou répétées');
                        }
                    } else {
                        if (++count > 450000 || row.length !== header.length) throw new Error(parser.name + '.txt - taille ou ligne CSV invalide');
                        const result = dictionary();
                        for (let j = 0; j < header.length; j++) result[header[j]] = row[j];
                        yield result;
                    }
                }
                row = [];
            } else if (ch === '"' && !field && !closed) quoted = true;
            else if (closed || ch === '"') throw new Error(parser.name + '.txt - syntaxe CSV invalide');
            else field += ch;
            if (field.length > 8192) throw new Error(parser.name + '.txt - champ CSV trop volumineux');
        }
        if (final && !header) throw new Error(parser.name + '.txt est vide');
        Object.assign(parser, { row, field, quoted, closed, header, count, pending: text.slice(i) });
    }

    const parserFor = (required, name) => ({ required, name, row: [], field: '', quoted: false, closed: false, count: 0, pending: '' });
    function* csv(text, required, name) {
        yield* csvRows(text, parserFor(required, name), true);
    }

    async function readTable(entry, decoder, required, collect) {
        const parser = parserFor(required, entry.name);
        let size = 0, crc = 0xffffffff;
        const chunks = entry.method === 8 ? inflated(entry.data) : slices(entry.data);
        for await (const bytes of chunks) {
            size += bytes.length;
            if (size > entry.size) throw new Error('Limite de taille dépassée');
            for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
            for (const row of csvRows(parser.pending + decoder.decode(bytes, { stream: true }), parser, false)) collect(row);
        }
        if (size !== entry.size || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) corrupt();
        for (const row of csvRows(parser.pending + decoder.decode(), parser, true)) collect(row);
    }

    async function build(bytes, plugin, deps) {
        const folders = new Map();
        for (const entry of zipDirectory(bytes)) {
            if (!folders.has(entry.folder)) folders.set(entry.folder, new Map());
            folders.get(entry.folder).set(entry.name, entry);
        }
        const matching = [...folders.values()].filter(tables => REQUIRED.every(name => tables.has(name)));
        if (matching.length !== 1) throw new Error('GTFS - un seul dossier contenant agency, routes, stops, trips et stop_times est attendu');
        const files = matching[0];
        if (!files.has('calendar') && !files.has('calendar_dates')) throw new Error('GTFS - calendar.txt ou calendar_dates.txt est requis');
        const decoder = new TextDecoder(plugin.feeds.gtfs.encoding, { fatal: true });
        async function rows(name, columns, collect) {
            if (!files.has(name)) return;
            await readTable(files.get(name), decoder, columns.split(' '), collect);
        }

        const routes = dictionary(), stops = dictionary(), calendar = dictionary(), calendarDates = dictionary();
        const journeys = new Map(), byRoute = new Map(), byStop = new Map(), shapes = new Map();
        const agencies = [], routeTypes = new Set(), colors = new Set(), zones = new Set();
        const bounds = [Infinity, Infinity, -Infinity, -Infinity];
        const warnings = [];
        let skipped = 0;
        let firstDate, lastDate, maxStopTime = 0, maxFrequencyTime = 0, frequencyDepartures = 0;
        function period(start, end = start) {
            if (!firstDate || start < firstDate) firstDate = start;
            if (!lastDate || end > lastDate) lastDate = end;
        }
        function add(index, key, value) {
            if (!index.has(key)) index.set(key, new Set());
            index.get(key).add(value);
        }
        await rows('agency', 'agency_name agency_url agency_timezone', row => {
            if (agencies.length >= 200) throw new Error('GTFS - trop d’agences');
            let zone = row.agency_timezone;
            try { zone = new Intl.DateTimeFormat('fr', { timeZone: zone }).resolvedOptions().timeZone; }
            catch { zone = ''; }
            if (zone) zones.add(zone);
            agencies.push({ name: cleanText(row.agency_name), url: cleanText(row.agency_url), timezone: zone });
        });
        const timezone = plugin.network.timezone || (zones.size === 1 ? [...zones][0] : null);
        if (!agencies.length || !timezone) throw new Error('GTFS - renseignez un fuseau horaire unique pour le réseau');
        if (zones.size !== 1 || agencies.some(agency => !agency.timezone)) warnings.push('Les agences ne déclarent pas toutes le même fuseau horaire valide.');
        await rows('routes', 'route_id route_type', row => {
            const id = safeId(row.route_id);
            if (!id || routes[id]) { skipped++; return; }
            const rawColor = color(row.route_color);
            if (rawColor && colors.size < 80) colors.add('#' + rawColor);
            const settings = plugin.network;
            const prefer = plugin.options.preferGtfsColors !== false;
            const routeType = index(row.route_type) ? row.route_type : '';
            if (routeType && routeTypes.size < 80) routeTypes.add(routeType);
            routes[id] = { s: cleanText(row.route_short_name), l: cleanText(row.route_long_name),
                c: (prefer && rawColor) || (settings.routeColor || settings.defaultColor).slice(1),
                t: (prefer && color(row.route_text_color)) || settings.defaultTextColor.slice(1), type: routeType };
        });
        let coordinateCount = 0;
        await rows('stops', 'stop_id', row => {
            const id = safeId(row.stop_id);
            if (!id || stops[id]) { skipped++; return; }
            const located = coordinate(row.stop_lat, 90) && coordinate(row.stop_lon, 180);
            if (located) {
                const lat = +row.stop_lat, lon = +row.stop_lon;
                bounds[0] = Math.min(bounds[0], lat);
                bounds[1] = Math.min(bounds[1], lon);
                bounds[2] = Math.max(bounds[2], lat);
                bounds[3] = Math.max(bounds[3], lon);
                coordinateCount++;
            }
            stops[id] = { n: cleanText(row.stop_name), lat: located ? +row.stop_lat : '', lon: located ? +row.stop_lon : '',
                parent: safeId(row.parent_station), type: index(row.location_type) ? row.location_type : '', platform: cleanText(row.platform_code) };
        });
        await rows('trips', 'trip_id route_id service_id', row => {
            const id = safeId(row.trip_id);
            const service = safeId(row.service_id);
            if (!id || !service || !routes[row.route_id] || journeys.has(id) || journeys.size >= 100000) {
                if (journeys.size >= 100000) throw new Error('GTFS - plus de 100 000 courses');
                skipped++;
                return;
            }
            journeys.set(id, { trip: { trip_id: id, route_id: row.route_id, service_id: service,
                direction_id: /^[01]$/.test(row.direction_id) ? row.direction_id : '',
                trip_headsign: cleanText(row.trip_headsign), shape_id: safeId(row.shape_id) }, stops: [], frequencies: [] });
        });
        await rows('calendar', 'service_id monday tuesday wednesday thursday friday saturday sunday start_date end_date', row => {
            const id = safeId(row.service_id);
            if (!id || !date(row.start_date) || !date(row.end_date) || row.start_date > row.end_date) { skipped++; return; }
            calendar[id] = fields(row, weekdays);
            period(row.start_date, row.end_date);
        });
        await rows('calendar_dates', 'service_id date exception_type', row => {
            const id = safeId(row.service_id);
            if (!id || !date(row.date) || !/^[12]$/.test(row.exception_type)) { skipped++; return; }
            calendarDates[row.date] ??= { added: [], removed: [] };
            calendarDates[row.date][row.exception_type === '1' ? 'added' : 'removed'].push(id);
            if (row.exception_type === '1') period(row.date);
        });
        await rows('stop_times', 'trip_id stop_id stop_sequence arrival_time departure_time', row => {
            const journey = journeys.get(row.trip_id);
            if (!journey || !stops[row.stop_id] || !index(row.stop_sequence)) { skipped++; return; }
            const arrival = deps.timeSeconds(row.arrival_time), departure = deps.timeSeconds(row.departure_time);
            if ((row.arrival_time && arrival === null) || (row.departure_time && departure === null)) { skipped++; return; }
            maxStopTime = Math.max(maxStopTime, arrival ?? 0, departure ?? 0);
            journey.stops.push({
                stop_id: row.stop_id, arrival_time: row.arrival_time, departure_time: row.departure_time,
                pickup_type: row.pickup_type ?? '', drop_off_type: row.drop_off_type ?? '', shape_dist_traveled: row.shape_dist_traveled ?? '',
                stop_sequence: +row.stop_sequence, stop_headsign: cleanText(row.stop_headsign)
            });
        });
        await rows('frequencies', 'trip_id start_time end_time headway_secs', row => {
            const journey = journeys.get(row.trip_id);
            const start = deps.timeSeconds(row.start_time), end = deps.timeSeconds(row.end_time);
            if (!journey || start === null || end === null || end <= start || !index(row.headway_secs) || +row.headway_secs < 1) { skipped++; return; }
            frequencyDepartures += Math.ceil((end - start) / +row.headway_secs);
            if (journey.frequencies.length >= 96 || frequencyDepartures > 200000) {
                throw new Error('GTFS - trop de départs générés par les fréquences');
            }
            maxFrequencyTime = Math.max(maxFrequencyTime, end);
            journey.frequencies.push(fields(row, frequencyFields));
        });
        await rows('shapes', 'shape_id shape_pt_lat shape_pt_lon shape_pt_sequence', row => {
            const id = safeId(row.shape_id);
            if (!id || !coordinate(row.shape_pt_lat, 90) || !coordinate(row.shape_pt_lon, 180) || !index(row.shape_pt_sequence)) { skipped++; return; }
            if (!shapes.has(id)) shapes.set(id, []);
            shapes.get(id).push([+row.shape_pt_lat, +row.shape_pt_lon, coordinate(row.shape_dist_traveled, Infinity) ? +row.shape_dist_traveled : null, +row.shape_pt_sequence]);
        });
        for (const [id, points] of shapes) {
            if (points.length < 2 || points.length > 12000) { shapes.delete(id); skipped++; continue; }
            points.sort((a, b) => a[3] - b[3]);
            for (const point of points) point.pop();
        }
        for (const [id, journey] of journeys) {
            if (!journey.stops.length) { journeys.delete(id); skipped++; continue; }
            journey.stops.sort((a, b) => a.stop_sequence - b.stop_sequence);
            add(byRoute, journey.trip.route_id, id);
            for (const stop of journey.stops) add(byStop, stop.stop_id, id);
        }
        if (!journeys.size || !firstDate) throw new Error('GTFS - aucune course et période de service exploitables');
        if (!coordinateCount) warnings.push('Aucun arrêt géolocalisé.');
        if (skipped) warnings.push(skipped + ' enregistrement(s) incomplet(s), dupliqué(s) ou non exploitable(s) ignoré(s).');
        if (lastDate < deps.dateKey(Date.now() / 1000, timezone)) warnings.push('La période de service GTFS est terminée.');
        const center = coordinateCount ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] : null;
        const core = { routes, stops, timezone, calendar, calendarDates,
            serviceDaysBack: Math.ceil((maxStopTime + maxFrequencyTime) / 86400) + 1 };
        return { core, journeys, byRoute, byStop, shapes, summary: {
            lines: Object.keys(routes).length, stops: Object.keys(stops).length, trips: journeys.size, agencies,
            timezones: [...zones], bounds: center ? bounds : null, center, firstDate, lastDate, shapes: shapes.size,
            colors: [...colors], routeTypes: [...routeTypes], warnings
        } };
    }

    function select(data, action, input = {}) {
        if (action === 'core') return data.core;
        if (action === 'summary') return data.summary;
        if (action === 'match') {
            return Object.fromEntries(['trip', 'route', 'stop'].map(type => [type, input[type].filter(id =>
                type === 'trip' ? data.journeys.has(id) : Object.hasOwn(type === 'route' ? data.core.routes : data.core.stops, id)).length]));
        }
        if (action === 'stop_times_by_trips') return Object.fromEntries(input.ids.filter(id => data.journeys.has(id)).map(id => [id, data.journeys.get(id)]));
        if (action === 'prediction_shapes') return Object.fromEntries(input.ids.filter(id => data.shapes.has(id)).map(id => [id, data.shapes.get(id)]));
        if (action === 'geometry') {
            const features = [], seen = new Set();
            let points = 0;
            for (const { trip } of data.journeys.values()) {
                const key = JSON.stringify([trip.route_id, trip.shape_id]);
                const shape = data.shapes.get(trip.shape_id);
                if (!shape || seen.has(key)) continue;
                if (features.length >= 1500 || points + shape.length > 100000) break;
                seen.add(key);
                points += shape.length;
                features.push({ type: 'Feature', properties: { route_id: trip.route_id, route_type: data.core.routes[trip.route_id].type },
                    geometry: { type: 'LineString', coordinates: shape.map(([lat, lon]) => [lon, lat]) } });
            }
            return { type: 'FeatureCollection', features };
        }
        function collect(output, id) {
            const journey = data.journeys.get(id);
            const key = journey.trip.route_id;
            output[key] ??= { trips: [], stopTimes: dictionary(), frequencies: dictionary() };
            const route = output[key];
            route.trips.push(journey.trip);
            route.stopTimes[id] = journey.stops;
            if (journey.frequencies.length) route.frequencies[id] = journey.frequencies;
        }
        if (action === 'route') {
            const result = dictionary();
            for (const id of data.byRoute.get(input.route) || []) collect(result, id);
            return result[input.route] || { trips: [], stopTimes: {}, frequencies: {} };
        }
        if (action === 'stop_journeys') {
            const result = dictionary(), ids = new Set(), services = new Set(input.services);
            for (const stop of input.stops) {
                for (const id of data.byStop.get(stop) || []) {
                    if (services.has(data.journeys.get(id).trip.service_id)) ids.add(id);
                }
            }
            for (const id of input.trips) if (data.journeys.has(id)) ids.add(id);
            for (const id of ids) {
                if (input.route && data.journeys.get(id).trip.route_id !== input.route) continue;
                collect(result, id);
            }
            return result;
        }
        throw new Error('Action GTFS inconnue');
    }

    const api = { ZIP_LIMIT, build, select, csv, safeId, cleanText };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else scope.PluginGTFS = api;
})(globalThis);
