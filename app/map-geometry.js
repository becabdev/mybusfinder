// code généré par ia, controle OK (07/12/2026)

(function (scope) {
    'use strict';

    // Compact route geometry for the map: packed coordinates, per-zoom simplification and shared storage.
    // Coordinates stay in GeoJSON order (longitude, latitude) inside Float64Array pairs.
    const TILE_DEGREES = 360 / 256;
    const MAX_CACHED_LEVELS = 3;
    const PIXEL_TOLERANCE = 0.45;

    function pack(coordinates) {
        if (coordinates instanceof Float64Array) return coordinates;
        if (!Array.isArray(coordinates) || !coordinates.length) return null;
        const points = new Float64Array(coordinates.length * 2);
        for (let i = 0; i < coordinates.length; i++) {
            const point = coordinates[i];
            if (!point || point.length < 2) return null;
            const lon = point[0], lat = point[1];
            if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat) ||
                Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
            points[2 * i] = lon;
            points[2 * i + 1] = lat;
        }
        return points;
    }

    function bounds(points, into = [Infinity, Infinity, -Infinity, -Infinity]) {
        for (let i = 0; i < points.length; i += 2) {
            const lon = points[i], lat = points[i + 1];
            if (lon < into[0]) into[0] = lon;
            if (lat < into[1]) into[1] = lat;
            if (lon > into[2]) into[2] = lon;
            if (lat > into[3]) into[3] = lat;
        }
        return into;
    }

    // Longitude degrees covered by one CSS pixel at the given zoom (Web Mercator, 256 px tiles).
    function degreesPerPixel(zoom) {
        return TILE_DEGREES / Math.pow(2, zoom);
    }

    function squareDistanceToSegment(points, i, a, b, scale) {
        let x = points[a], y = points[a + 1] * scale;
        let dx = points[b] - x, dy = points[b + 1] * scale - y;
        const px = points[i], py = points[i + 1] * scale;
        if (dx !== 0 || dy !== 0) {
            const t = ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy);
            if (t > 1) {
                x = points[b];
                y = points[b + 1] * scale;
            } else if (t > 0) {
                x += dx * t;
                y += dy * t;
            }
        }
        dx = px - x;
        dy = py - y;
        return dx * dx + dy * dy;
    }

    // Douglas-Peucker on packed coordinates. Returns the kept point indexes (pair indexes) in order.
    function simplifyIndexes(points, toleranceDegrees) {
        const count = points.length / 2;
        if (count <= 2 || !(toleranceDegrees > 0)) {
            const all = new Uint32Array(count);
            for (let i = 0; i < count; i++) all[i] = i;
            return all;
        }
        const midLatitude = (points[1] + points[points.length - 1]) / 2;
        // Mercator stretches latitude by 1 / cos(lat); flatten the test space so the tolerance is screen-uniform.
        const scale = 1 / Math.max(0.05, Math.cos(midLatitude * Math.PI / 180));
        const squareTolerance = toleranceDegrees * toleranceDegrees;
        const keep = new Uint8Array(count);
        keep[0] = keep[count - 1] = 1;
        const stack = [0, count - 1];
        while (stack.length) {
            const last = stack.pop(), first = stack.pop();
            let maxDistance = squareTolerance, index = -1;
            for (let i = first + 1; i < last; i++) {
                const distance = squareDistanceToSegment(points, 2 * i, 2 * first, 2 * last, scale);
                if (distance > maxDistance) {
                    maxDistance = distance;
                    index = i;
                }
            }
            if (index !== -1) {
                keep[index] = 1;
                if (index - first > 1) stack.push(first, index);
                if (last - index > 1) stack.push(index, last);
            }
        }
        let kept = 0;
        for (let i = 0; i < count; i++) kept += keep[i];
        const result = new Uint32Array(kept);
        for (let i = 0, j = 0; i < count; i++) if (keep[i]) result[j++] = i;
        return result;
    }

    // Level of detail: integer zoom buckets, tolerance below half a pixel at the top of the bucket.
    function levelFor(zoom) {
        return Math.max(0, Math.min(22, Math.floor(zoom)));
    }

    function toleranceFor(level) {
        return degreesPerPixel(level + 1) * PIXEL_TOLERANCE;
    }

    function createLine(points) {
        return { points, levels: new Map(), pointCount: points.length / 2, bounds: bounds(points) };
    }

    // Returns the packed coordinates to draw at the given zoom, cached per level with a small bound.
    function pointsAt(line, zoom) {
        const level = levelFor(zoom);
        if (level >= 18) return line.points;
        let cached = line.levels.get(level);
        if (cached) {
            line.levels.delete(level);
            line.levels.set(level, cached);
            return cached;
        }
        const indexes = simplifyIndexes(line.points, toleranceFor(level));
        if (indexes.length === line.pointCount) cached = line.points;
        else {
            cached = new Float64Array(indexes.length * 2);
            for (let i = 0; i < indexes.length; i++) {
                cached[2 * i] = line.points[2 * indexes[i]];
                cached[2 * i + 1] = line.points[2 * indexes[i] + 1];
            }
        }
        if (line.levels.size >= MAX_CACHED_LEVELS) line.levels.delete(line.levels.keys().next().value);
        line.levels.set(level, cached);
        return cached;
    }

    // Shares identical coordinate arrays between features (GTFS shapes are often duplicated between routes).
    function createPool() {
        const byKey = new Map();
        let shared = 0, points = 0;
        return {
            intern(packed) {
                const n = packed.length;
                const key = n + ':' + packed[0] + ':' + packed[1] + ':' + packed[n - 2] + ':' + packed[n - 1] + ':' + packed[n >> 1 & ~1];
                const bucket = byKey.get(key);
                if (bucket) {
                    for (const candidate of bucket) {
                        let same = true;
                        for (let i = 0; i < n; i++) if (candidate.points[i] !== packed[i]) { same = false; break; }
                        if (same) {
                            shared++;
                            return candidate;
                        }
                    }
                } else byKey.set(key, []);
                const line = createLine(packed);
                byKey.get(key).push(line);
                points += n / 2;
                return line;
            },
            get stats() { return { lines: [...byKey.values()].reduce((sum, list) => sum + list.length, 0), shared, points }; }
        };
    }

    // GeoJSON FeatureCollection -> compact route features. Invalid or empty lines are skipped.
    function packFeatures(data) {
        const features = [];
        for (const feature of data?.features || []) {
            const type = feature?.geometry?.type;
            const routeId = feature?.properties?.route_id;
            if (routeId == null || (type !== 'LineString' && type !== 'MultiLineString') || !Array.isArray(feature.geometry.coordinates)) continue;
            const multi = type === 'MultiLineString';
            const parts = [];
            for (const coordinates of multi ? feature.geometry.coordinates : [feature.geometry.coordinates]) {
                const packed = pack(coordinates);
                if (packed && packed.length >= 4) parts.push(packed);
            }
            if (!parts.length) continue;
            const routeType = feature.properties.route_type;
            features.push({ routeId: String(routeId), routeType: routeType == null ? null : String(routeType), multi, parts });
        }
        return features;
    }

    const MapGeometry = { pack, packFeatures, bounds, degreesPerPixel, simplifyIndexes, levelFor, toleranceFor, createLine, pointsAt,
        createPool, PIXEL_TOLERANCE, MAX_CACHED_LEVELS };
    if (typeof module !== 'undefined' && module.exports) module.exports = MapGeometry;
    else scope.MapGeometry = MapGeometry;
})(globalThis);
