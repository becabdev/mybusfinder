<?php
// Instant System (« CapAzur » portal of the Alpes-Maritimes networks): the vehicle positions shown on its line maps,
// for the networks whose authority agreed (Sillages: Communauté d'agglomération du Pays de Grasse, 2026-12-07;
// Instant System agreed to the analysis of its services). The portal gives, line by line and direction by direction,
// each vehicle's GPS position and heading, without its trip nor the time of the position: vehicle-trip-matcher.php
// links them to the trips of the network's GTFS and the result is published as GTFS-RT (VehiclePositions and
// TripUpdates in one feed). Called by gtfs-realtime-proxy.php for the URL of network.mbf, which is the vehicle
// service with the operator of the network's lines: https://{host}/fr/map/vehicle?operatorId=SILLAGES.
//
// Source format (observed 2026-12-07):
// - {origin}/fr/lines-and-poi/all-lines → [{id: "SILLAGES:A", operatorId: "SILLAGES", scheduleSearchModes: [...,
//   "LINE_VEHICLES_MAP"], …}]; line OPERATOR:x is route x of the GTFS.
// - {service}?lineId=SILLAGES:A&directionId=OUTWARD|RETURN → {line, direction, positions: [{id, realTimeStatus,
//   bear, speed (always 0), lat, lon}] or null}. OUTWARD is direction_id 0 of the GTFS, RETURN 1 (checked on the
//   matched trips; loop lines have one direction only, so both are asked).
// - The service publishes all its positions at once, with no time: a GPS fix of every vehicle every 1 to 4 minutes
//   (single-precision coordinates with a heading) and, in between, other positions (bearing 0, coordinates rounded
//   to 1e-5°, often on or near a stop, up to 2 km from the next fix) that do not look like GPS fixes. Those are not
//   published: each vehicle keeps its last GPS fix, with the time of that fix, and the application stops showing it
//   once it is too old, as for any position.
// - A batch is dated when it is seen to change: between the two requests around the change. Until a change has been
//   seen, the age of the positions is unknown and none is published: an old position is never presented as recent.
// Between batches, a single direction (the one with the most vehicles) is asked, to notice the next batch; the lines
// with trips around now (GTFS) are all asked when it changes.

require_once __DIR__ . '/mbf-http.php';
require_once __DIR__ . '/mbf-runtime.php';
require_once __DIR__ . '/gtfs-rt-writer.php';
require_once __DIR__ . '/vehicle-trip-matcher.php';

if (!defined('IS_DIRECTIONS')) define('IS_DIRECTIONS', ['OUTWARD' => 0, 'RETURN' => 1]);
if (!defined('IS_FULL_REFRESH')) define('IS_FULL_REFRESH', 300);   // s: every line asked at least this often
if (!defined('IS_DATING_GAP')) define('IS_DATING_GAP', 60);        // s: longest gap between two requests to date a batch
if (!defined('IS_MAX_AGE')) define('IS_MAX_AGE', 300);             // s: a GPS fix older than this is no longer published

// Returns the new feed, or null when the source has not changed since $previous was made.
return static function (string $url, string $proxyDir, ?string $previous): ?string {
    $network = mbf_network_id($proxyDir);
    $parts = parse_url($url);
    parse_str((string)($parts['query'] ?? ''), $query);
    $operator = $query['operatorId'] ?? null;
    if (!is_string($operator) || !preg_match('/^[A-Z0-9_-]{1,40}$/D', $operator)) throw new RuntimeException('operatorId absent de l’URL du réseau');
    $origin = 'https://' . $parts['host'];
    $service = $origin . ($parts['path'] ?? '');
    @set_time_limit(120);
    $stateFile = mbf_cache_dir($proxyDir, 'rt') . '/instant-system-state.json';
    $state = json_decode((string)@file_get_contents($stateFile), true);
    if (!is_array($state)) $state = [];
    $save = static function (array $state) use ($stateFile): void {
        $text = json_encode($state);
        $temporary = $stateFile . '.' . bin2hex(random_bytes(4)) . '.tmp';
        if ($text !== false && @file_put_contents($temporary, $text) === strlen($text)) @rename($temporary, $stateFile);
        @unlink($temporary);
    };
    $get = static function (string $target, int $maxBytes): array {
        $response = mbf_http_fetch($target, ['timeout' => 8, 'maxBytes' => $maxBytes,
            'headers' => ['Accept: application/json', 'X-Requested-With: XMLHttpRequest']]);
        if ($response['status'] !== 200) throw new RuntimeException('HTTP ' . $response['status']);
        $data = json_decode((string)$response['body'], true);
        if (!is_array($data)) throw new RuntimeException('Réponse JSON invalide');
        return $data;
    };
    $positionsOf = static function (string $line, string $direction) use ($get, $service, $operator): array {
        $data = $get($service . '?lineId=' . rawurlencode($operator . ':' . $line) . '&directionId=' . $direction, 1048576);
        $positions = $data['positions'] ?? null;
        if ($positions !== null && (!is_array($positions) || !array_is_list($positions))) throw new RuntimeException('Positions invalides');
        return $positions ?? [];
    };
    $signature = static fn(array $positions): string => sha1((string)json_encode(array_map(
        static fn($item) => is_array($item) ? [$item['id'] ?? null, $item['lat'] ?? null, $item['lon'] ?? null, $item['bear'] ?? null] : null, $positions)));

    // The lines of the operator shown with their vehicles, once an hour; the last good list meanwhile.
    if (empty($state['lines']) || time() - (int)($state['linesAt'] ?? 0) > 3600) {
        try {
            $lines = [];
            foreach ($get($origin . '/fr/lines-and-poi/all-lines', 8388608) as $line) {
                $id = is_array($line) ? ($line['id'] ?? null) : null;
                if (($line['operatorId'] ?? null) !== $operator || !is_string($id) || !str_starts_with($id, $operator . ':') ||
                    !in_array('LINE_VEHICLES_MAP', (array)($line['scheduleSearchModes'] ?? []), true)) continue;
                $route = substr($id, strlen($operator) + 1);
                if (preg_match('/^[A-Za-z0-9 _.-]{1,40}$/D', $route)) $lines[$route] = true;
            }
            if (!$lines) throw new RuntimeException('Aucune ligne avec véhicules pour ' . $operator);
            $state['lines'] = array_map('strval', array_keys($lines));
            $state['linesAt'] = time();
        } catch (Throwable $error) {
            if (empty($state['lines'])) throw $error;
            mbf_log('is-lines-kept', $network, ['cause' => $error->getMessage()]);
        }
    }

    $now = time();
    $running = mbfMatchRunningRoutes($proxyDir, $now);
    if ($running === null) {
        mbf_log('is-gtfs-not-ready', $network, []);
        return mbf_rt_feed($now, []);
    }
    // Both directions of every line of the portal with trips around now.
    $targets = [];
    foreach ($state['lines'] as $line) {
        if (!isset($running[$line])) continue;
        foreach (array_keys(IS_DIRECTIONS) as $direction) $targets[] = $line . '|' . $direction;
    }
    $lastRun = (int)($state['runAt'] ?? 0);

    // Between batches: the sentinel direction only. Unchanged, the feed already published still holds.
    $sentinel = $state['sentinel'] ?? null;
    if ($previous !== null && is_array($sentinel) && $now - (int)($state['fullAt'] ?? 0) < IS_FULL_REFRESH &&
        $targets === ($state['targets'] ?? null) && in_array($sentinel[0], $targets, true)) {
        [$line, $direction] = explode('|', $sentinel[0], 2);
        if ($signature($positionsOf($line, $direction)) === $sentinel[1]) {
            $state['runAt'] = $now;
            $save($state);
            return null;
        }
    }

    $raw = [];
    $sizes = [];
    foreach ($targets as $target) {
        [$line, $direction] = explode('|', $target, 2);
        $positions = $positionsOf($line, $direction);
        $raw[$target] = $positions;
        $sizes[$target] = count($positions);
    }
    // Every position seen (to notice the batches), and which of them are GPS fixes.
    $observed = $where = $gps = [];
    $counts = ['received' => 0, 'notRealtime' => 0, 'notGps' => 0, 'invalid' => 0];
    foreach ($raw as $target => $positions) {
        [$line, $direction] = explode('|', $target, 2);
        foreach ($positions as $item) {
            $counts['received']++;
            $id = is_array($item) ? ($item['id'] ?? null) : null;
            $lat = $item['lat'] ?? null;
            $lon = $item['lon'] ?? null;
            $bear = $item['bear'] ?? null;
            if (!is_string($id) || $id === '' || strlen($id) > 200 || !is_numeric($lat) || !is_numeric($lon) || !is_numeric($bear) ||
                abs((float)$lat) > 90 || abs((float)$lon) > 180 || ((float)$lat === 0.0 && (float)$lon === 0.0) || isset($observed[$id])) {
                $counts['invalid']++;
                continue;
            }
            if (($item['realTimeStatus'] ?? null) !== 'REALTIME') {
                $counts['notRealtime']++;
                continue;
            }
            $observed[$id] = [(float)$lat, (float)$lon, (float)$bear];
            $where[$id] = [$line, $direction];
            if ((float)$bear > 0 && (float)$bear < 360) $gps[$id] = true;
            else $counts['notGps']++;
        }
    }

    // A new batch: a position already seen has changed, or none of the previous ones is left.
    $known = is_array($state['observed'] ?? null) ? $state['observed'] : [];
    $common = array_intersect_key($observed, $known);
    $changed = $known && $observed && !$common;
    foreach ($common as $id => $position) if ($position !== $known[$id]) { $changed = true; break; }
    $batchAt = isset($state['batchAt']) ? (int)$state['batchAt'] : null;
    if ($changed || !$known) {
        // Seen between the previous request and this one; too far apart (or never asked before), it cannot be dated.
        $batchAt = $known && $lastRun > 0 && $now - $lastRun <= IS_DATING_GAP ? intdiv($lastRun + $now, 2) : null;
    }
    // Each vehicle's last GPS fix and its time: a new fix takes the time of its batch, a fix seen again keeps its own,
    // and a position that is not a fix leaves the last one as it was.
    $fixes = [];
    $previousFixes = is_array($state['fixes'] ?? null) ? $state['fixes'] : [];
    foreach ($observed as $id => $position) {
        $old = $previousFixes[$id] ?? null;
        if (isset($gps[$id])) {
            $time = is_array($old) && array_slice($old, 0, 3) === $position ? $old[3] : $batchAt;
            $fixes[$id] = [...$position, $time, ...$where[$id]];
        } elseif (is_array($old)) {
            $fixes[$id] = $old;
        }
    }

    $vehicles = [];
    foreach ($fixes as $id => [$lat, $lon, $bear, $time, $line, $direction]) {
        if ($time === null || $now - $time > IS_MAX_AGE) continue;
        $vehicles[$id] = ['id' => $id, 'route' => $line, 'direction' => IS_DIRECTIONS[$direction] ?? null, 'latitude' => $lat, 'longitude' => $lon,
            'bearing' => $bear, 'time' => (int)$time];
    }
    $entities = [];
    $stats = $counts + ['fixes' => count($fixes), 'published' => count($vehicles), 'matched' => 0, 'opposite' => 0, 'requests' => count($targets)];
    $latest = $vehicles ? max(array_column($vehicles, 'time')) : null;
    if ($vehicles) {
        $result = mbfMatchVehicles($proxyDir, array_values($vehicles), is_array($state['match'] ?? null) ? $state['match'] : [], $latest);
        $state['match'] = $result['state'];
        foreach ($vehicles as $id => $vehicle) {
            $match = $result['matches'][$id] ?? null;
            $trip = $match ? ['tripId' => $match['tripId'], 'routeId' => $match['routeId'], 'directionId' => $match['directionId'], 'startDate' => $match['startDate']]
                : ['routeId' => $vehicle['route'], 'directionId' => $vehicle['direction']];
            // The heading is the vehicle's own (GPS), not the shape's.
            $position = ['id' => $id, 'latitude' => $vehicle['latitude'], 'longitude' => $vehicle['longitude'], 'bearing' => $vehicle['bearing'],
                'timestamp' => $vehicle['time'], 'trip' => $trip];
            if ($match) {
                $stats['matched']++;
                if ($match['directionId'] !== null && $vehicle['direction'] !== $match['directionId']) $stats['opposite']++;
                $position += ['stopSequence' => $match['stopSequence'], 'stopId' => $match['stopId'], 'status' => $match['phase'] === 'running' ? 2 : 1];
            }
            $entities[] = mbf_rt_vehicle_entity('vehicle:' . $id, $position);
            // A trip that is over has nothing left to predict.
            if ($match && $match['phase'] !== 'arrived') {
                $delay = $match['phase'] === 'running' ? $match['delay'] : 0;
                $entities[] = mbf_rt_trip_update_entity('trip:' . $match['startDate'] . ':' . $match['tripId'], [
                    'trip' => $trip, 'vehicle' => ['id' => $id], 'timestamp' => $vehicle['time'],
                    'stops' => [[$match['stopSequence'], $match['stopId'], $match['arrival'], $delay, $match['departure'], $delay]]
                ]);
            }
        }
    }
    // The share of vehicles linked to a trip, the positions left out and the age of the batch.
    mbf_log('is-matched', $network, $stats + ['batchAge' => $batchAt === null ? null : $now - $batchAt, 'fixAge' => $latest === null ? null : $now - $latest]);

    arsort($sizes);
    $busiest = array_key_first(array_filter($sizes));
    $state['sentinel'] = $busiest === null ? null : [$busiest, $signature($raw[$busiest])];
    $state['targets'] = $targets;
    $state['observed'] = $observed;
    $state['fixes'] = $fixes;
    $state['batchAt'] = $batchAt;
    $state['runAt'] = $state['fullAt'] = $now;
    $save($state);
    return mbf_rt_feed($latest ?? $now, $entities);
};
