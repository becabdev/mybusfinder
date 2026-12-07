<?php
// RTM (Marseille): vehicle positions from the web service of the RTM interactive map, used with the RTM's
// authorization (the SIRI feed of the Métropole refused its public key "open-data" when this was written). The
// service gives, every minute, each vehicle's line, direction and GPS position, without its trip:
// vehicle-trip-matcher.php links them to the trips of the RTM GTFS and the result is published as GTFS-RT
// (VehiclePositions and TripUpdates in one feed). Called by gtfs-realtime-proxy.php for the URL of network.mbf.
//
// Source format (observed): {url}/LastUpdate → time of the last positions in milliseconds, written as the local
// time of Marseille read as UTC; {url}?lines=RTM:LNE:1;… → [{Id: "RTM:VEH:05004019", Line: "RTM:LNE:14",
// Direction: "1"|"2", Latitude, Longitude, …}]; {origin}/content/Lines.json → {data: [{LineId, LineNumber, …}]}.
// Line RTM:LNE:n is route RTM-n of the GTFS; fleet number 4019 for vehicle RTM:VEH:05004019.

require_once __DIR__ . '/mbf-http.php';
require_once __DIR__ . '/mbf-runtime.php';
require_once __DIR__ . '/gtfs-rt-writer.php';
require_once __DIR__ . '/vehicle-trip-matcher.php';

// Direction of the service ("1", "2") → direction_id of the RTM GTFS, checked on the matched trips.
if (!defined('RTM_DIRECTIONS')) define('RTM_DIRECTIONS', ['1' => 0, '2' => 1]);

// POSIX time of the source's timestamp: Marseille's local time read as UTC, or a true UTC time if the service is
// corrected one day; whichever is closest to now without being in the future. Null when neither is plausible.
if (!function_exists('rtmRecordedAt')) {
    function rtmRecordedAt(int $milliseconds, int $now): ?int
    {
        $raw = intdiv($milliseconds, 1000);
        $local = (new DateTimeImmutable(gmdate('Y-m-d H:i:s', $raw), new DateTimeZone('Europe/Paris')))->getTimestamp();
        $best = null;
        foreach ([$raw, $local] as $candidate) {
            if ($candidate > $now + 120 || $now - $candidate > 3600) continue;
            if ($best === null || abs($now - $candidate) < abs($now - $best)) $best = $candidate;
        }
        return $best;
    }
}

// Returns the new feed, or null when the source has not changed since $previous was made.
return static function (string $url, string $proxyDir, ?string $previous): ?string {
    $network = mbf_network_id($proxyDir);
    $stateFile = mbf_cache_dir($proxyDir, 'rt') . '/rtm-state.json';
    $state = json_decode((string)@file_get_contents($stateFile), true);
    if (!is_array($state)) $state = [];
    $stamp = (string)(int)(microtime(true) * 1000);
    $get = static function (string $target, int $timeout, int $maxBytes) {
        $response = mbf_http_fetch($target, ['timeout' => $timeout, 'maxBytes' => $maxBytes]);
        if ($response['status'] !== 200) throw new RuntimeException('HTTP ' . $response['status']);
        $data = json_decode((string)$response['body'], true);
        // Asked for application/json, the service wraps its JSON in a JSON string: read either form.
        if (is_string($data)) $data = json_decode($data, true);
        if ($data === null) throw new RuntimeException('Réponse JSON invalide');
        return $data;
    };

    // The list of lines (the service answers for the lines asked), once an hour; the last good one meanwhile.
    if (empty($state['lines']) || time() - (int)($state['linesAt'] ?? 0) > 3600) {
        try {
            $lines = [];
            foreach ($get('https://' . parse_url($url, PHP_URL_HOST) . '/content/Lines.json?d=' . $stamp, 8, 1048576)['data'] ?? [] as $line) {
                if (is_string($line['LineId'] ?? null) && preg_match('/^RTM:LNE:\d{1,9}$/D', $line['LineId'])) $lines[$line['LineId']] = true;
            }
            if (!$lines) throw new RuntimeException('Liste de lignes vide');
            $state['lines'] = array_keys($lines);
            $state['linesAt'] = time();
        } catch (Throwable $error) {
            if (empty($state['lines'])) throw $error;
            mbf_log('rtm-lines-kept', $network, ['cause' => $error->getMessage()]);
        }
    }

    $last = $get($url . '/LastUpdate?d=' . $stamp, 5, 1024);
    if (!is_int($last) || $last <= 0) throw new RuntimeException('Horodatage de la source invalide');
    if ($previous !== null && $last === ($state['lastUpdate'] ?? null)) return null;
    $now = time();
    $recorded = rtmRecordedAt($last, $now);
    if ($recorded === null) throw new RuntimeException('Horodatage de la source incohérent');

    // The lines go in the query string: a few requests rather than one URL too long.
    $raw = [];
    foreach (array_chunk($state['lines'], 60) as $chunk) {
        $list = $get($url . '?lines=' . implode(';', $chunk) . '&d=' . $stamp, 8, 8388608);
        if (!is_array($list) || !array_is_list($list)) throw new RuntimeException('Liste de véhicules invalide');
        array_push($raw, ...$list);
    }
    $vehicles = [];
    foreach ($raw as $item) {
        $id = $item['Id'] ?? null;
        $line = $item['Line'] ?? null;
        $lat = $item['Latitude'] ?? null;
        $lon = $item['Longitude'] ?? null;
        if (!is_string($id) || !preg_match('/^RTM:VEH:(\d{1,12})$/D', $id, $number) || !is_string($line) ||
            !preg_match('/^RTM:LNE:(\d{1,9})$/D', $line, $route) || !is_numeric($lat) || !is_numeric($lon) ||
            abs((float)$lat) > 90 || abs((float)$lon) > 180 || ((float)$lat === 0.0 && (float)$lon === 0.0) || isset($vehicles[$id])) continue;
        $vehicles[$id] = ['id' => $id, 'label' => ltrim(substr($number[1], 3), '0') ?: $number[1], 'route' => 'RTM-' . $route[1],
            'direction' => RTM_DIRECTIONS[(string)($item['Direction'] ?? '')] ?? null,
            'latitude' => (float)$lat, 'longitude' => (float)$lon, 'time' => $recorded];
    }

    $result = mbfMatchVehicles($proxyDir, array_values($vehicles), is_array($state['match'] ?? null) ? $state['match'] : [], $recorded);
    $known = $result['routes'] === null ? null : array_fill_keys($result['routes'], true);
    $entities = [];
    $counts = ['vehicles' => 0, 'matched' => 0, 'outside' => 0, 'opposite' => 0];
    foreach ($vehicles as $id => $vehicle) {
        // Lines missing from the GTFS (no timetable to show them with) are left out.
        if ($known !== null && !isset($known[$vehicle['route']])) {
            $counts['outside']++;
            continue;
        }
        $counts['vehicles']++;
        $match = $result['matches'][$id] ?? null;
        $trip = $match ? ['tripId' => $match['tripId'], 'routeId' => $match['routeId'], 'directionId' => $match['directionId'], 'startDate' => $match['startDate']]
            : ['routeId' => $vehicle['route'], 'directionId' => $vehicle['direction']];
        $position = ['id' => $id, 'label' => $vehicle['label'], 'latitude' => $vehicle['latitude'], 'longitude' => $vehicle['longitude'],
            'timestamp' => $recorded, 'trip' => $trip];
        if ($match) {
            $counts['matched']++;
            if ($vehicle['direction'] !== null && $match['directionId'] !== null && $vehicle['direction'] !== $match['directionId']) $counts['opposite']++;
            // The service gives no heading: the direction of the matched trip's shape at the vehicle (matcher).
            $position += ['bearing' => $match['bearing'], 'stopSequence' => $match['stopSequence'], 'stopId' => $match['stopId'],
                'status' => $match['phase'] === 'running' ? 2 : 1];
        }
        $entities[] = mbf_rt_vehicle_entity('vehicle:' . $id, $position);
        // A trip that is over has nothing left to predict.
        if ($match && $match['phase'] !== 'arrived') {
            $delay = $match['phase'] === 'running' ? $match['delay'] : 0;
            $entities[] = mbf_rt_trip_update_entity('trip:' . $match['startDate'] . ':' . $match['tripId'], [
                'trip' => $trip, 'vehicle' => ['id' => $id, 'label' => $vehicle['label']], 'timestamp' => $recorded,
                'stops' => [[$match['stopSequence'], $match['stopId'], $match['arrival'], $delay, $match['departure'], $delay]]
            ]);
        }
    }
    if ($result['routes'] === null) mbf_log('rtm-gtfs-not-ready', $network, ['vehicles' => $counts['vehicles']]);
    // The share of vehicles linked to a trip, and the declared directions the matched trips contradict.
    mbf_log('rtm-matched', $network, $counts + ['age' => $now - $recorded]);

    $state['lastUpdate'] = $last;
    $state['match'] = $result['state'];
    $text = json_encode($state);
    $temporary = $stateFile . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if ($text !== false && @file_put_contents($temporary, $text) === strlen($text)) @rename($temporary, $stateFile);
    @unlink($temporary);
    return mbf_rt_feed($recorded, $entities);
};
