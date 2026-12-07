<?php
// $gtfsLibrary: included for its functions only (vehicle-trip-matcher.php reads the cache built here), no request.
if (empty($gtfsLibrary) && !isset($networkProxyDir, $url)) { http_response_code(404); exit; }
require_once __DIR__ . '/mbf-http.php';
require_once __DIR__ . '/mbf-runtime.php';
if (!defined('MBF_GTFS_MAX_ARCHIVE')) define('MBF_GTFS_MAX_ARCHIVE', 300 * 1024 * 1024);
if (!defined('MBF_GTFS_MAX_EXPANDED')) define('MBF_GTFS_MAX_EXPANDED', 4 * 1024 * 1024 * 1024);
@ini_set('memory_limit', '1024M');
set_time_limit(180);

if (empty($gtfsLibrary)) {
    header('Access-Control-Allow-Origin: *');
    header('Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, X-Content-Only-Header');
    if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') exit;
}

function gtfsRows($path) {
    if (!is_file($path)) return;
    $file = fopen($path, 'r');
    if (!$file) throw new RuntimeException('Fichier GTFS illisible');
    try {
        $headers = fgetcsv($file, 0, ',', '"', '');
        if (!$headers) return;
        $headers[0] = preg_replace('/^\xEF\xBB\xBF/', '', $headers[0]);
        $headers = array_map('trim', $headers);
        while (($row = fgetcsv($file, 0, ',', '"', '')) !== false) {
            $item = [];
            foreach ($headers as $index => $header) $item[$header] = trim($row[$index] ?? '');
            yield $item;
        }
    } finally {
        fclose($file);
    }
}

function gtfsJson($data) {
    return json_encode($data, JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE);
}

function gtfsRead($path) {
    return json_decode(file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
}

function gtfsWrite($path, $data) {
    $temporary = tempnam(dirname($path), 'gtfs-');
    if ($temporary === false) throw new RuntimeException('Fichier temporaire GTFS indisponible');
    try {
        if (file_put_contents($temporary, $data) !== strlen($data) || !rename($temporary, $path)) {
            throw new RuntimeException('Écriture du cache GTFS impossible');
        }
    } finally {
        if (is_file($temporary)) unlink($temporary);
    }
}

function gtfsAcceptsGzip() {
    $accept = $_SERVER['HTTP_ACCEPT_ENCODING'] ?? '';
    return preg_match('/(?:^|,)\s*gzip\s*(?:;\s*q=(?:1(?:\.0*)?|0\.\d*[1-9]\d*))?\s*(?:,|$)/i', $accept);
}

function gtfsCompressFile($path, $destination) {
    $temporary = tempnam(dirname($path), 'gtfs-');
    if ($temporary === false) throw new RuntimeException('Fichier temporaire GTFS indisponible');
    $input = $output = false;
    try {
        $input = fopen($path, 'rb');
        $output = gzopen($temporary, 'wb5');
        if (!$input || !$output) throw new RuntimeException('Compression du cache GTFS impossible');
        while (!feof($input)) {
            $chunk = fread($input, 65536);
            if ($chunk === false || ($chunk === '' && !feof($input)) ||
                ($chunk !== '' && gzwrite($output, $chunk) !== strlen($chunk))) {
                throw new RuntimeException('Compression du cache GTFS incomplète');
            }
        }
        $complete = gzclose($output);
        $output = false;
        if (!$complete || !rename($temporary, $destination)) {
            throw new RuntimeException('Publication du cache GTFS compressé impossible');
        }
    } finally {
        if ($input) fclose($input);
        if ($output) gzclose($output);
        if (is_file($temporary)) unlink($temporary);
    }
}

function gtfsSendFile($path) {
    $stat = stat($path);
    $tag = '"' . $stat['ino'] . '-' . $stat['mtime'] . '-' . $stat['size'] . '"';
    header('Vary: Accept-Encoding');
    header('Cache-Control: public, no-cache');
    header('ETag: W/' . $tag);
    if (in_array($_SERVER['REQUEST_METHOD'], ['GET', 'HEAD'], true)) {
        $validators = array_map('trim', explode(',', $_SERVER['HTTP_IF_NONE_MATCH'] ?? ''));
        if (in_array('W/' . $tag, $validators, true) || in_array($tag, $validators, true) || in_array('*', $validators, true)) {
            http_response_code(304);
            return;
        }
    }
    if (gtfsAcceptsGzip()) {
        $compressed = $path . '.gz';
        if (!is_file($compressed)) gtfsCompressFile($path, $compressed);
        header('Content-Encoding: gzip');
        $path = $compressed;
    }
    readfile($path);
}

function gtfsBucket($routeId) {
    return substr(hash('sha256', $routeId), 0, 1);
}

function gtfsRemoveGeneration($path) {
    if (!is_dir($path)) return;
    foreach (glob($path . '/*') as $file) unlink($file);
    rmdir($path);
}

function gtfsIndexShapes($path) {
    $buckets = [];
    try {
        foreach (gtfsRows($path . '/shapes.txt') as $row) {
            $id = $row['shape_id'] ?? '';
            $sequence = $row['shape_pt_sequence'] ?? '';
            $lat = $row['shape_pt_lat'] ?? '';
            $lon = $row['shape_pt_lon'] ?? '';
            if ($id === '' || !preg_match('/^[0-9]+$/D', $sequence) || !is_numeric($lat) || !is_numeric($lon) ||
                abs((float)$lat) > 90 || abs((float)$lon) > 180) continue;
            $bucket = gtfsBucket($id);
            if (!isset($buckets[$bucket])) {
                $buckets[$bucket] = fopen($path . '/shape-bucket-' . $bucket, 'w');
                if (!$buckets[$bucket]) throw new RuntimeException('Index des tracés indisponible');
            }
            $distance = $row['shape_dist_traveled'] ?? '';
            $record = gtfsJson([$id, (int)$sequence, (float)$lat, (float)$lon,
                is_numeric($distance) && is_finite((float)$distance) ? (float)$distance : null]) . "\n";
            if (fwrite($buckets[$bucket], $record) !== strlen($record)) {
                throw new RuntimeException('Écriture des tracés impossible');
            }
        }
    } finally {
        foreach ($buckets as $bucket) if (is_resource($bucket)) fclose($bucket);
    }
    foreach (array_keys($buckets) as $bucket) {
        $file = $path . '/shape-bucket-' . $bucket;
        $rows = fopen($file, 'r');
        if (!$rows) throw new RuntimeException('Index des tracés illisible');
        $shapes = [];
        try {
            while (($line = fgets($rows)) !== false) {
                [$id, $sequence, $lat, $lon, $distance] = json_decode($line, true, 512, JSON_THROW_ON_ERROR);
                $shapes[$id][$sequence] = [$lat, $lon, $distance];
            }
        } finally {
            fclose($rows);
        }
        foreach ($shapes as $id => $points) {
            if (count($points) < 2 || count($points) > 20000) continue;
            ksort($points, SORT_NUMERIC);
            gtfsWrite($path . '/shape-' . hash('sha256', (string)$id) . '.json', gtfsJson(array_values($points)));
        }
        unset($shapes);
        unlink($file);
    }
    if (is_file($path . '/shapes.txt')) unlink($path . '/shapes.txt');
}

function gtfsBuild($zipPath, $path) {
    if (!mkdir($path)) throw new RuntimeException('Création du cache GTFS impossible');
    $zip = new ZipArchive();
    $opened = $zip->open($zipPath, ZipArchive::CHECKCONS);
    // Some producers' ZIP writers leave local headers slightly different from the central directory (ER_INCONS)
    // while the content is intact: such an archive is read normally; libzip still checks the CRC and size of every
    // entry on extraction, and the guards below do not depend on this check.
    if ($opened === ZipArchive::ER_INCONS) $opened = $zip->open($zipPath);
    if ($opened !== true) throw new RuntimeException('Archive GTFS invalide');
    try {
        // Only these fixed root names are ever extracted (no path from the archive is used: no Zip Slip), and their
        // declared expanded size is bounded before extraction (zip bombs).
        $expanded = 0;
        foreach (['agency', 'routes', 'stops', 'trips', 'calendar', 'calendar_dates', 'stop_times', 'frequencies', 'shapes'] as $name) {
            $stat = $zip->statName($name . '.txt');
            if ($stat !== false) $expanded += (int)$stat['size'];
        }
        if ($expanded > MBF_GTFS_MAX_EXPANDED) throw new RuntimeException('GTFS décompressé trop volumineux');
        foreach (['agency', 'routes', 'stops', 'trips', 'calendar', 'calendar_dates', 'stop_times', 'frequencies'] as $name) {
            $file = $name . '.txt';
            if ($zip->locateName($file) === false) {
                if (in_array($name, ['routes', 'stops', 'trips', 'stop_times'], true)) {
                    throw new RuntimeException('Fichier manquant dans le GTFS');
                }
                continue;
            }
            if (!$zip->extractTo($path, $file)) throw new RuntimeException('Extraction GTFS impossible');
        }
        if ($zip->locateName('shapes.txt') !== false && !$zip->extractTo($path, 'shapes.txt')) {
            if (is_file($path . '/shapes.txt')) unlink($path . '/shapes.txt');
            error_log('Extraction des tracés GTFS impossible');
        }
    } finally {
        $zip->close();
    }

    $routes = $stops = $trips = $calendar = $exceptions = $stopRoutes = $frequencies = [];
    $timezone = null;
    foreach (gtfsRows($path . '/agency.txt') as $row) {
        if (!empty($row['agency_timezone'])) {
            $timezone = $row['agency_timezone'];
            break;
        }
    }
    foreach (gtfsRows($path . '/routes.txt') as $row) {
        $id = $row['route_id'] ?? '';
        if ($id === '') continue;
        $routes[$id] = [
            's' => $row['route_short_name'] ?? '', 'l' => $row['route_long_name'] ?? '',
            'c' => $row['route_color'] ?? '', 't' => $row['route_text_color'] ?? ''
        ];
    }
    foreach (gtfsRows($path . '/stops.txt') as $row) {
        $id = $row['stop_id'] ?? '';
        if ($id === '') continue;
        $stops[$id] = [
            'n' => $row['stop_name'] ?? '', 'lat' => $row['stop_lat'] ?? '', 'lon' => $row['stop_lon'] ?? '',
            'parent' => $row['parent_station'] ?? '', 'type' => $row['location_type'] ?? '',
            'platform' => $row['platform_code'] ?? ''
        ];
    }
    foreach (gtfsRows($path . '/trips.txt') as $row) {
        $id = $row['trip_id'] ?? '';
        $route = $row['route_id'] ?? '';
        if ($id === '' || !isset($routes[$route])) continue;
        $trips[$id] = $route;
    }
    foreach (gtfsRows($path . '/calendar.txt') as $row) {
        $id = $row['service_id'] ?? '';
        if ($id !== '') $calendar[$id] = $row;
    }
    foreach (gtfsRows($path . '/calendar_dates.txt') as $row) {
        $id = $row['service_id'] ?? '';
        $date = $row['date'] ?? '';
        $type = $row['exception_type'] ?? '';
        if ($id === '' || !preg_match('/^\d{8}$/D', $date)) continue;
        if ($type === '1') $exceptions[$date]['added'][] = $id;
        if ($type === '2') $exceptions[$date]['removed'][] = $id;
    }
    foreach (gtfsRows($path . '/frequencies.txt') as $row) {
        $id = $row['trip_id'] ?? '';
        if (isset($trips[$id])) $frequencies[$id][] = $row;
    }

    $buckets = [];
    $maxStopHour = 0;
    try {
        foreach (gtfsRows($path . '/stop_times.txt') as $row) {
            $trip = $row['trip_id'] ?? '';
            $stop = $row['stop_id'] ?? '';
            $sequence = $row['stop_sequence'] ?? '';
            if (!isset($trips[$trip], $stops[$stop]) || !preg_match('/^[0-9]+$/D', $sequence)) continue;
            $route = $trips[$trip];
            foreach (['arrival_time', 'departure_time'] as $field) {
                $hour = strstr($row[$field] ?? '', ':', true);
                if ($hour !== false && strlen($hour) <= 3) $maxStopHour = max($maxStopHour, (int)$hour);
            }
            $stopRoutes[$stop][$route] = true;
            $bucket = gtfsBucket($route);
            if (!isset($buckets[$bucket])) {
                $buckets[$bucket] = fopen($path . '/stops-' . $bucket . '.ndjson', 'w');
                if (!$buckets[$bucket]) throw new RuntimeException('Index des horaires indisponible');
            }
            $record = gtfsJson([
                $route, $trip, $stop, (int)$sequence, $row['arrival_time'] ?? '',
                $row['departure_time'] ?? '', $row['pickup_type'] ?? '', $row['drop_off_type'] ?? '',
                $row['stop_headsign'] ?? '', $row['shape_dist_traveled'] ?? ''
            ]) . "\n";
            if (fwrite($buckets[$bucket], $record) !== strlen($record)) {
                throw new RuntimeException('Écriture des horaires impossible');
            }
        }
    } finally {
        foreach ($buckets as $bucket) {
            if (is_resource($bucket)) fclose($bucket);
        }
    }
    if (!$routes || !$stops || !$stopRoutes) throw new RuntimeException('Données GTFS incomplètes');
    $maxFrequencyHour = 0;
    foreach ($frequencies as $slots) {
        foreach ($slots as $slot) {
            $hour = strstr($slot['end_time'] ?? '', ':', true);
            if ($hour !== false && strlen($hour) <= 3) $maxFrequencyHour = max($maxFrequencyHour, (int)$hour);
        }
    }

    $coverage = [];
    foreach (array_keys($stopRoutes) as $id) {
        $stop = $stops[$id];
        if (($stop['type'] !== '' && $stop['type'] !== '0') ||
            !is_numeric($stop['lat']) || !is_numeric($stop['lon'])) continue;
        $lat = (float)$stop['lat'];
        $lon = (float)$stop['lon'];
        if (abs($lat) > 90 || abs($lon) > 180) continue;
        if ($lon === 180.0) $lon = -180.0;
        $coverage[(int)floor($lat / 0.05) * 10000 + (int)floor($lon / 0.05)] = true;
    }
    gtfsWrite($path . '/coverage.json', gtfsJson(array_keys($coverage)));
    gtfsWrite($path . '/routes.json', gtfsJson((object)$routes));
    gtfsWrite($path . '/stops.json', gtfsJson((object)$stops));
    gtfsWrite($path . '/core.json', gtfsJson([
        'routes' => (object)$routes, 'stops' => (object)$stops, 'timezone' => $timezone,
        'serviceDaysBack' => intdiv($maxStopHour + $maxFrequencyHour, 24) + 1,
        'calendar' => (object)$calendar, 'calendarDates' => (object)$exceptions, 'generated' => time()
    ]));
    gtfsWrite($path . '/trip_routes.json', gtfsJson((object)$trips));
    gtfsWrite($path . '/stop_routes.json', gtfsJson((object)$stopRoutes));
    gtfsWrite($path . '/frequencies.json', gtfsJson((object)$frequencies));
    try {
        gtfsIndexShapes($path);
    } catch (Throwable $error) {
        foreach (glob($path . '/shape-*') as $file) unlink($file);
        if (is_file($path . '/shapes.txt')) unlink($path . '/shapes.txt');
        error_log('Tracés GTFS indisponibles : ' . $error->getMessage());
    }
    gtfsWrite($path . '/shape-index-ready', '1');
}

function gtfsRoute($path, $routeId) {
    $file = $path . '/route-' . hash('sha256', $routeId) . '.json';
    if (is_file($file)) return $file;

    $lock = fopen($path . '/route-' . gtfsBucket($routeId) . '.lock', 'c');
    if (!$lock) throw new RuntimeException('Verrou des horaires indisponible');
    try {
        if (!flock($lock, LOCK_EX)) throw new RuntimeException('Verrou des horaires indisponible');
        clearstatcache(true, $file);
        if (!is_file($file)) gtfsBuildRoute($path, $routeId, $file);
    } finally {
        fclose($lock);
    }
    return $file;
}

function gtfsBuildRoute($path, $routeId, $file) {
    $trips = $stopTimes = $frequencies = [];
    $fields = array_fill_keys(['trip_id', 'route_id', 'service_id', 'direction_id', 'trip_headsign', 'shape_id'], true);
    foreach (gtfsRows($path . '/trips.txt') as $row) {
        $id = $row['trip_id'] ?? '';
        if ($id !== '' && ($row['route_id'] ?? '') === $routeId) {
            $trips[$id] = array_intersect_key($row, $fields);
        }
    }
    $bucket = $path . '/stops-' . gtfsBucket($routeId) . '.ndjson';
    if ($trips && is_file($bucket)) {
        $rows = fopen($bucket, 'r');
        if (!$rows) throw new RuntimeException('Index des horaires illisible');
        try {
            while (($line = fgets($rows)) !== false) {
                $record = json_decode($line, true, 512, JSON_THROW_ON_ERROR);
                [$route, $trip, $stop, $sequence, $arrival, $departure, $pickup, $dropoff, $headsign] = $record;
                if ($route !== $routeId || !isset($trips[$trip])) continue;
                $stopTimes[$trip][$sequence] = [
                    'stop_id' => $stop, 'stop_sequence' => $sequence,
                    'arrival_time' => $arrival, 'departure_time' => $departure,
                    'pickup_type' => $pickup, 'drop_off_type' => $dropoff, 'stop_headsign' => $headsign,
                    'shape_dist_traveled' => $record[9] ?? ''
                ];
            }
        } finally {
            fclose($rows);
        }
        foreach ($stopTimes as &$times) {
            ksort($times, SORT_NUMERIC);
            $times = array_values($times);
        }
        unset($times);
        $frequencies = array_intersect_key(gtfsRead($path . '/frequencies.json'), $trips);
    }
    gtfsWriteRoute($file, $trips, $stopTimes, $frequencies);
}

function gtfsWriteRoute($path, $trips, $stopTimes, $frequencies) {
    $temporary = tempnam(dirname($path), 'gtfs-');
    if ($temporary === false) throw new RuntimeException('Fichier temporaire GTFS indisponible');
    $file = false;
    try {
        $file = fopen($temporary, 'wb');
        if (!$file) throw new RuntimeException('Horaires de ligne non inscriptibles');
        $offset = 0;
        $write = function ($text) use ($file, &$offset) {
            $length = strlen($text);
            if (fwrite($file, $text) !== $length) throw new RuntimeException('Écriture des horaires impossible');
            $offset += $length;
        };
        // Store byte ranges in the published JSON instead of duplicating the stop times.
        $index = [];
        foreach ([
            'trips' => $trips, 'stopTimes' => $stopTimes, 'frequencies' => $frequencies
        ] as $section => $rows) {
            $list = $section === 'trips';
            $write(($list ? '{' : ',') . gtfsJson($section) . ':' . ($list ? '[' : '{'));
            $first = true;
            foreach ($rows as $id => $data) {
                if (!$first) $write(',');
                $first = false;
                if (!$list) $write(gtfsJson((string)$id) . ':');
                $text = gtfsJson($data);
                $index[$id][$section] = [$offset, strlen($text)];
                $write($text);
            }
            $write($list ? ']' : '}');
        }
        $write('}');
        $complete = fclose($file);
        $file = false;
        if (!$complete) throw new RuntimeException('Écriture des horaires incomplète');
        gtfsWrite($path . '.index', gtfsJson((object)$index));
        if (!rename($temporary, $path)) throw new RuntimeException('Publication des horaires impossible');
    } finally {
        if ($file) fclose($file);
        if (is_file($temporary)) unlink($temporary);
    }
}

function gtfsReadJourneys($path, $ids) {
    $sidecar = $path . '.index';
    if (!is_file($sidecar)) {
        // Earlier cache generations can continue to serve their existing route files.
        $data = gtfsRead($path);
        $trips = array_column($data['trips'], null, 'trip_id');
        foreach ($ids as $id) {
            if (!isset($data['stopTimes'][$id])) continue;
            yield $id => ['trip' => $trips[$id], 'stops' => $data['stopTimes'][$id], 'frequencies' => $data['frequencies'][$id] ?? []];
        }
        return;
    }
    $index = gtfsRead($sidecar);
    $file = fopen($path, 'rb');
    if (!$file) throw new RuntimeException('Horaires de ligne illisibles');
    try {
        foreach ($ids as $id) {
            if (!isset($index[$id]['stopTimes'])) continue;
            $journey = [];
            foreach (['trips' => 'trip', 'stopTimes' => 'stops', 'frequencies' => 'frequencies'] as $section => $key) {
                $range = $index[$id][$section] ?? null;
                $journey[$key] = $range ? json_decode(stream_get_contents($file, $range[1], $range[0]), true, 512, JSON_THROW_ON_ERROR) : [];
            }
            yield $id => $journey;
        }
    } finally {
        fclose($file);
    }
}

function gtfsStopJourneys($feed, $stops, $services, $extraTrips, $routeFilter) {
    $stopRoutes = gtfsRead($feed . '/stop_routes.json');
    $wantedStops = array_fill_keys($stops, true);
    $wantedServices = array_fill_keys($services, true);
    $wantedTrips = array_fill_keys($extraTrips, true);
    $routes = [];
    foreach ($stops as $id) {
        foreach ($stopRoutes[$id] ?? [] as $route => $_) $routes[$route] = true;
    }
    if ($wantedTrips) {
        $tripRoutes = gtfsRead($feed . '/trip_routes.json');
        foreach ($wantedTrips as $id => $_) {
            if (isset($tripRoutes[$id])) $routes[$tripRoutes[$id]] = true;
        }
    }
    if ($routeFilter !== '') $routes = array_intersect_key($routes, [$routeFilter => true]);

    $result = [];
    foreach ($routes as $route => $_) {
        $data = gtfsRead(gtfsRoute($feed, (string)$route));
        $trips = $times = [];
        foreach ($data['trips'] as $trip) {
            $id = $trip['trip_id'];
            $visits = $data['stopTimes'][$id] ?? [];
            if (!$visits) continue;
            if (!isset($wantedTrips[$id])) {
                if (!isset($wantedServices[$trip['service_id'] ?? ''])) continue;
                $servesStop = false;
                foreach ($visits as $visit) {
                    if (!isset($wantedStops[$visit['stop_id']])) continue;
                    $servesStop = true;
                    break;
                }
                if (!$servesStop) continue;
            }
            $trips[] = $trip;
            $times[$id] = $visits;
        }
        if ($trips) $result[$route] = [
            'trips' => $trips, 'stopTimes' => (object)$times,
            'frequencies' => (object)array_intersect_key($data['frequencies'], $times)
        ];
    }
    return (object)$result;
}

// Seconds since the start of the service day ("25:10:00" → 90600), null when absent or invalid.
function gtfsSeconds($time) {
    if (!is_string($time) || !preg_match('/^(\d{1,3}):([0-5]\d):([0-5]\d)$/D', trim($time), $match)) return null;
    return (int)$match[1] * 3600 + (int)$match[2] * 60 + (int)$match[3];
}

// Timeline of every trip, for the networks that publish no vehicle positions (the application estimates them from
// the timetable): timeline.ndjson holds one line per trip (route, direction, headsign, shape, stop times in seconds,
// frequencies), timeline.idx one line per trip "service \t first second \t last second \t offset \t length", read as
// a stream so that a large network is never decoded as a whole. Built once per cache generation, on first use.
function gtfsTimeline($path) {
    $index = $path . '/timeline.idx';
    if (is_file($index)) return $index;
    $lock = fopen($path . '/timeline.lock', 'c');
    if (!$lock) throw new RuntimeException('Verrou des horaires indisponible');
    try {
        if (!flock($lock, LOCK_EX)) throw new RuntimeException('Verrou des horaires indisponible');
        clearstatcache(true, $index);
        if (!is_file($index)) gtfsBuildTimeline($path);
    } finally {
        fclose($lock);
    }
    return $index;
}

function gtfsBuildTimeline($path) {
    $meta = [];
    foreach (gtfsRows($path . '/trips.txt') as $row) {
        $id = $row['trip_id'] ?? '';
        if ($id === '' || ($row['route_id'] ?? '') === '') continue;
        // One compact string per trip: a large network keeps hundreds of thousands of them during the build.
        $meta[$id] = gtfsJson([$row['route_id'], $row['service_id'] ?? '', $row['direction_id'] ?? '', $row['trip_headsign'] ?? '', $row['shape_id'] ?? '']);
    }
    $frequencies = is_file($path . '/frequencies.json') ? gtfsRead($path . '/frequencies.json') : [];
    $lines = tempnam($path, 'timeline-');
    $indexes = tempnam($path, 'timeline-');
    if ($lines === false || $indexes === false) throw new RuntimeException('Fichier temporaire GTFS indisponible');
    $out = $idx = null;
    try {
        $out = fopen($lines, 'wb');
        $idx = fopen($indexes, 'wb');
        if (!$out || !$idx) throw new RuntimeException('Index horaire non inscriptible');
        $offset = 0;
        // The stop times are already split by route (stops-{bucket}.ndjson): one bucket in memory at a time.
        foreach (glob($path . '/stops-*.ndjson') as $bucket) {
            $trips = [];
            $rows = fopen($bucket, 'r');
            if (!$rows) throw new RuntimeException('Index des horaires illisible');
            try {
                while (($line = fgets($rows)) !== false) {
                    $record = json_decode($line, true, 512, JSON_THROW_ON_ERROR);
                    if (!isset($meta[$record[1]])) continue;
                    $trips[$record[1]] = ($trips[$record[1]] ?? '') . $line;
                }
            } finally {
                fclose($rows);
            }
            foreach ($trips as $trip => $text) {
                $stops = [];
                foreach (explode("\n", rtrim($text, "\n")) as $line) {
                    $record = json_decode($line, true, 512, JSON_THROW_ON_ERROR);
                    $distance = $record[9] ?? '';
                    $stops[(int)$record[3]] = [(string)$record[2], (int)$record[3], gtfsSeconds($record[4]), gtfsSeconds($record[5]),
                        is_numeric($distance) && is_finite((float)$distance) ? (float)$distance : null, (string)$record[6], (string)$record[7]];
                }
                ksort($stops, SORT_NUMERIC);
                $stops = array_values($stops);
                $first = $last = null;
                foreach ($stops as $stop) {
                    foreach ([$stop[2], $stop[3]] as $time) {
                        if ($time === null) continue;
                        $first = $first === null ? $time : min($first, $time);
                        $last = $last === null ? $time : max($last, $time);
                    }
                }
                if ($first === null || count($stops) < 2) continue;
                $slots = [];
                foreach ($frequencies[$trip] ?? [] as $slot) {
                    $start = gtfsSeconds($slot['start_time'] ?? '');
                    $end = gtfsSeconds($slot['end_time'] ?? '');
                    $headway = (int)($slot['headway_secs'] ?? 0);
                    if ($start !== null && $end !== null && $end > $start && $headway > 0) $slots[] = [$start, $end, $headway];
                }
                [$route, $service, $direction, $headsign, $shape] = json_decode($meta[$trip], true);
                $span = [$first, $last];
                if ($slots) {
                    // Frequency-based trip: its stop times are a template, run from each slot start to its end.
                    $span = [min(array_column($slots, 0)), max(array_column($slots, 1)) + $last - $first];
                }
                $text = gtfsJson([(string)$trip, $route, $direction, $headsign, $shape, $stops, $slots ?: null]) . "\n";
                if (fwrite($out, $text) !== strlen($text)) throw new RuntimeException('Écriture de l’index horaire impossible');
                $row = rawurlencode((string)$service) . "\t" . $span[0] . "\t" . $span[1] . "\t" . $offset . "\t" . (strlen($text) - 1) . "\n";
                if (fwrite($idx, $row) !== strlen($row)) throw new RuntimeException('Écriture de l’index horaire impossible');
                $offset += strlen($text);
            }
            unset($trips);
        }
        $closed = [fclose($out), fclose($idx)];
        $out = $idx = null;
        if (in_array(false, $closed, true)) throw new RuntimeException('Écriture de l’index horaire incomplète');
        // The index is published last: its presence means the timeline is complete.
        if (!rename($lines, $path . '/timeline.ndjson') || !rename($indexes, $path . '/timeline.idx')) {
            throw new RuntimeException('Publication de l’index horaire impossible');
        }
    } finally {
        if (is_resource($out)) fclose($out);
        if (is_resource($idx)) fclose($idx);
        if (is_file($lines)) unlink($lines);
        if (is_file($indexes)) unlink($indexes);
    }
}

// Trips running on the given service days around the given moment. $days: [['seconds' => seconds since the start of
// that service day, 'services' => active service ids], ...]; a trip is returned when its span meets
// [seconds - $before, seconds + $after]. Each result carries the index of its day ("d") and its timeline line ("t").
function gtfsActiveTrips($feed, $days, $before, $after, $limit) {
    $wanted = [];
    foreach ($days as $position => $day) {
        foreach ($day['services'] as $service) $wanted[rawurlencode($service)][] = $position;
    }
    $rows = fopen(gtfsTimeline($feed), 'r');
    if (!$rows) throw new RuntimeException('Index horaire illisible');
    $selected = [];
    $truncated = false;
    try {
        while (($line = fgets($rows)) !== false) {
            $tab = strpos($line, "\t");
            $service = substr($line, 0, $tab);
            if (!isset($wanted[$service])) continue;
            [, $first, $last, $offset, $length] = explode("\t", rtrim($line, "\n"));
            foreach ($wanted[$service] as $position) {
                $seconds = $days[$position]['seconds'];
                if ((int)$first > $seconds + $after || (int)$last < $seconds - $before) continue;
                if (count($selected) >= $limit) {
                    $truncated = true;
                    break 2;
                }
                $selected[] = [$position, (int)$offset, (int)$length];
            }
        }
    } finally {
        fclose($rows);
    }
    $file = fopen($feed . '/timeline.ndjson', 'rb');
    if (!$file) throw new RuntimeException('Index horaire illisible');
    $items = [];
    try {
        foreach ($selected as [$position, $offset, $length]) {
            if (fseek($file, $offset) !== 0) throw new RuntimeException('Index horaire illisible');
            $items[] = '{"d":' . $position . ',"t":' . fread($file, $length) . '}';
        }
    } finally {
        fclose($file);
    }
    return '{"truncated":' . ($truncated ? 'true' : 'false') . ',"trips":[' . implode(',', $items) . ']}';
}

// Lines drawn from shapes.txt, for a network that publishes no GeoJSON map: a FeatureCollection of the shapes its
// trips follow (route_id, route_type), built once per GTFS generation like the timeline.
const MBF_GEOMETRY_MAX_FEATURES = 1500;
const MBF_GEOMETRY_MAX_POINTS = 100000;

function gtfsGeometry($path) {
    $file = $path . '/geometry.json';
    if (is_file($file)) return $file;
    $lock = fopen($path . '/geometry.lock', 'c');
    if (!$lock) throw new RuntimeException('Verrou des tracés indisponible');
    try {
        if (!flock($lock, LOCK_EX)) throw new RuntimeException('Verrou des tracés indisponible');
        clearstatcache(true, $file);
        if (!is_file($file)) gtfsWrite($file, gtfsBuildGeometry($path));
    } finally {
        fclose($lock);
    }
    return $file;
}

function gtfsBuildGeometry($path) {
    $types = [];
    foreach (gtfsRows($path . '/routes.txt') as $row) {
        $id = $row['route_id'] ?? '';
        if ($id !== '') $types[$id] = $row['route_type'] ?? '';
    }
    // Trips per (line, shape): the most used shape of every line comes first, so that every line is drawn before the
    // variants when a large network reaches the limits.
    $pairs = [];
    foreach (gtfsRows($path . '/trips.txt') as $row) {
        $route = $row['route_id'] ?? '';
        $shape = $row['shape_id'] ?? '';
        if ($route === '' || $shape === '' || !isset($types[$route])) continue;
        $key = gtfsJson([$route, $shape]);
        $pairs[$key] = ($pairs[$key] ?? 0) + 1;
    }
    $byRoute = [];
    foreach ($pairs as $key => $count) {
        [$route, $shape] = json_decode($key, true);
        $byRoute[$route][] = [$shape, $count];
    }
    $ranked = [];
    foreach ($byRoute as $route => $shapes) {
        usort($shapes, fn($a, $b) => $b[1] <=> $a[1]);
        foreach ($shapes as $rank => [$shape, $count]) $ranked[] = [$rank, -$count, (string)$route, (string)$shape];
    }
    sort($ranked);
    $features = [];
    $points = 0;
    foreach ($ranked as [, , $route, $shape]) {
        if (count($features) >= MBF_GEOMETRY_MAX_FEATURES) break;
        $file = $path . '/shape-' . hash('sha256', $shape) . '.json';
        if (!is_file($file)) continue;
        $line = [];
        foreach (gtfsRead($file) as $point) $line[] = [round($point[1], 5), round($point[0], 5)];
        if ($points + count($line) > MBF_GEOMETRY_MAX_POINTS) continue;
        $points += count($line);
        $type = $types[$route];
        $features[] = '{"type":"Feature","properties":' . gtfsJson(['route_id' => $route, 'route_type' => $type === '' ? null : $type]) .
            ',"geometry":{"type":"LineString","coordinates":' . gtfsJson($line) . '}}';
    }
    return '{"type":"FeatureCollection","features":[' . implode(',', $features) . ']}';
}

function gtfsCacheNeedsRefresh($cache, $feed) {
    if (!is_file($feed . '/core.json')) return true;
    if (time() - filemtime($feed . '/core.json') < 4 * 86400 && is_file($feed . '/shape-index-ready')) return false;
    $attempt = $cache . '/refresh-attempt';
    return !is_file($attempt) || time() - filemtime($attempt) >= 300;
}

function gtfsRefresh($cache, $feed, $url) {
    $attempt = $cache . '/refresh-attempt';
    $legacyZip = $cache . '/gtfs.zip';
    $temporary = $cache . '/incoming.zip';
    $next = $cache . '/feed-next';
    $previous = $cache . '/feed-previous';
    if (!is_dir($feed) && is_dir($previous)) rename($previous, $feed);
    if (is_file($feed . '/core.json') && time() - filemtime($feed . '/core.json') < 4 * 86400) {
        if (is_file($feed . '/shape-index-ready')) return;
        if (glob($feed . '/shape-*.json')) {
            gtfsWrite($feed . '/shape-index-ready', '1');
            return;
        }
    }
    if (is_file($attempt) && time() - filemtime($attempt) < 300) {
        if (is_file($feed . '/core.json')) return;
        throw new RuntimeException('Actualisation GTFS momentanément indisponible');
    }
    touch($attempt);
    try {
        if (!is_dir($feed) && is_file($legacyZip) && time() - filemtime($legacyZip) < 4 * 86400) {
            $archive = $legacyZip;
        } else {
            // Hardened download (public HTTPS only, checked redirects, bounded size); see mbf-http.php.
            try {
                $response = mbf_http_fetch($url, ['file' => $temporary, 'timeout' => 150, 'maxBytes' => MBF_GTFS_MAX_ARCHIVE]);
            } catch (Throwable $error) {
                throw new RuntimeException('Téléchargement GTFS impossible (' . $error->getMessage() . ')', 0, $error);
            }
            $GLOBALS['mbfGtfsDownload'] = ['upstream' => $response['status'], 'bytes' => $response['size'] ?? null];
            if ($response['status'] < 200 || $response['status'] >= 300) throw new RuntimeException('Téléchargement GTFS impossible (HTTP ' . $response['status'] . ')');
            if (!$response['size']) throw new RuntimeException('Archive GTFS vide');
            $archive = $temporary;
        }
        gtfsRemoveGeneration($next);
        gtfsBuild($archive, $next);
        gtfsRemoveGeneration($previous);
        if (is_dir($feed) && !rename($feed, $previous)) throw new RuntimeException('Rotation du cache GTFS impossible');
        if (!rename($next, $feed)) {
            if (is_dir($previous)) rename($previous, $feed);
            throw new RuntimeException('Publication du cache GTFS impossible');
        }
        gtfsRemoveGeneration($previous);
    } catch (Throwable $error) {
        if (!is_file($feed . '/core.json')) throw $error;
        // The last valid cache stays in service.
        mbf_log('gtfs-refresh-failed', $GLOBALS['mbfNetwork'] ?? 'unknown', ['kept' => true, 'cause' => $error->getMessage()] + ($GLOBALS['mbfGtfsDownload'] ?? []));
    } finally {
        gtfsRemoveGeneration($next);
        if (is_file($temporary)) unlink($temporary);
    }
}

if (!empty($gtfsLibrary)) return;

if (!isset($_GET['action'])) {
    // Raw archive pass-through (historical clients). Disabled for the catalogue networks, whose archives are only
    // served through the indexed actions below.
    if (!empty($gtfsNoPassthrough)) {
        http_response_code(400);
        exit;
    }
    $partial = isset($_SERVER['HTTP_X_CONTENT_ONLY_HEADER']);
    $sent = false;
    try {
        $response = mbf_http_fetch($url, [
            'timeout' => 60, 'maxBytes' => $partial ? 51201 : MBF_GTFS_MAX_ARCHIVE, 'headers' => $partial ? ['Range: bytes=0-51200'] : [],
            'write' => function ($chunk) use (&$sent) {
                if (!$sent) { header('Content-Type: application/zip'); $sent = true; }
                echo $chunk;
            }
        ]);
        if (!$sent && ($response['status'] < 200 || $response['status'] >= 300)) http_response_code(502);
    } catch (Throwable $error) {
        if (!$sent) http_response_code(502);
    }
    exit;
}

header('Content-Type: application/json');
$lock = null;
$buildSlot = null;
$mbfNetwork = mbf_network_id($networkProxyDir);
// Answer of a request that cannot be served now: the client retries after the given delay (multi-network.js).
function gtfsUnavailable(string $reason, int $retryAfter): void
{
    http_response_code(503);
    header('Retry-After: ' . $retryAfter);
    header('Cache-Control: no-store');
    echo gtfsJson(['error' => 'Données GTFS indisponibles', 'reason' => $reason]);
}
try {
    if (!is_string($url) || $url === '') throw new RuntimeException('feed-not-configured');
    $cache = mbf_cache_dir($networkProxyDir, 'gtfs');
    $lock = fopen($cache . '/gtfs.lock', 'c');
    $feed = $cache . '/feed';
    if (!$lock || !flock($lock, LOCK_SH)) throw new RuntimeException('Verrou GTFS indisponible');
    if (gtfsCacheNeedsRefresh($cache, $feed)) {
        $cold = !is_file($feed . '/core.json');
        // Downloads and indexations are bounded for the whole server. A cold network waits for a slot (the client
        // retries); a network with a valid cache keeps serving it and refreshes later.
        $buildSlot = mbf_build_slot();
        if (!$buildSlot && $cold) {
            mbf_log('gtfs-busy', $mbfNetwork, ['action' => $_GET['action'] ?? '']);
            gtfsUnavailable('busy', 20);
            exit;
        }
        if ($buildSlot) {
            if (!flock($lock, LOCK_EX)) throw new RuntimeException('Verrou GTFS indisponible');
            clearstatcache();
            // A build outlives a client that gives up (proxy timeout): the next request finds the result.
            ignore_user_abort(true);
            $started = microtime(true);
            $hadCache = is_file($feed . '/core.json');
            gtfsRefresh($cache, $feed, $url);
            clearstatcache();
            if (!$hadCache || filemtime($feed . '/core.json') >= (int)$started) {
                mbf_log('gtfs-built', $mbfNetwork, ['cold' => !$hadCache, 'host' => mbf_host($url), 'ms' => (int)round((microtime(true) - $started) * 1000),
                    'core_bytes' => @filesize($feed . '/core.json')] + ($GLOBALS['mbfGtfsDownload'] ?? []));
            }
            flock($buildSlot, LOCK_UN);
            fclose($buildSlot);
            $buildSlot = null;
            if (!flock($lock, LOCK_SH)) throw new RuntimeException('Verrou GTFS indisponible');
            clearstatcache();
        }
    }
    $revision = (string)filemtime($feed . '/core.json');
    header('X-GTFS-Revision: ' . $revision);
    $action = $_GET['action'];
    switch ($action) {
        case 'core':
        case 'routes':
        case 'stops':
            gtfsSendFile($feed . '/' . $action . '.json');
            break;
        case 'trip_index':
            gtfsSendFile($feed . '/trip_routes.json');
            break;
        case 'geometry':
            gtfsSendFile(gtfsGeometry($feed));
            break;
        case 'info':
            $sizes = [];
            foreach (['core', 'routes', 'stops'] as $kind) $sizes[$kind . '_size'] = filesize($feed . '/' . $kind . '.json');
            echo gtfsJson($sizes + [
                'core_exists' => true, 'routes_exists' => true, 'stops_exists' => true,
                'total_size' => array_sum($sizes),
                'cache_age_hours' => round((time() - (int)$revision) / 3600, 1)
            ]);
            break;
        case 'route':
            $route = $_GET['route_id'] ?? '';
            if (!is_string($route) || $route === '' || !array_key_exists($route, gtfsRead($feed . '/routes.json'))) {
                http_response_code(404);
                echo gtfsJson(['error' => 'Ligne inconnue']);
                break;
            }
            gtfsSendFile(gtfsRoute($feed, $route));
            break;
        case 'stop_routes':
            $stopIds = $_GET['stop_id'] ?? [];
            if (!is_array($stopIds) || !$stopIds || count($stopIds) > 100) {
                http_response_code(400);
                echo gtfsJson(['error' => 'Arrêts invalides']);
                break;
            }
            $index = gtfsRead($feed . '/stop_routes.json');
            $result = [];
            foreach ($stopIds as $stop) {
                if (is_string($stop)) $result[$stop] = array_map('strval', array_keys($index[$stop] ?? []));
            }
            echo gtfsJson((object)$result);
            break;
        case 'stop_journeys':
            $query = $_POST;
            if (strpos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') === 0) {
                $query = json_decode(file_get_contents('php://input', false, null, 0, 1024 * 1024), true);
            }
            $stops = $query['stop_id'] ?? [];
            $services = $query['service_id'] ?? [];
            $trips = $query['trip_id'] ?? [];
            $route = $query['route_id'] ?? '';
            if (!is_array($query) || !is_array($stops) || !is_array($services) || !is_array($trips) || !is_string($route) ||
                count($stops) > 100 || count($services) > 20000 || count($trips) > 5000 ||
                count(array_filter(array_merge($stops, $services, $trips), 'is_string')) !== count($stops) + count($services) + count($trips)) {
                http_response_code(400);
                echo gtfsJson(['error' => 'Recherche d’horaires invalide']);
                break;
            }
            $data = gtfsJson(gtfsStopJourneys($feed, $stops, $services, $trips, $route));
            header('Vary: Accept-Encoding');
            if (gtfsAcceptsGzip()) {
                header('Content-Encoding: gzip');
                $data = gzencode($data, 5);
            }
            echo $data;
            break;
        case 'prediction_shapes':
            $ids = $_POST['shape_id'] ?? null;
            if (!is_array($ids) || count($ids) > 12) {
                http_response_code(400);
                echo gtfsJson(['error' => 'Tracés invalides']);
                break;
            }
            $shapes = [];
            foreach ($ids as $id) {
                if (!is_string($id) || $id === '') continue;
                $file = $feed . '/shape-' . hash('sha256', $id) . '.json';
                if (is_file($file) && ($shape = file_get_contents($file)) !== false) $shapes[$id] = $shape;
            }
            $items = [];
            foreach ($shapes as $id => $shape) $items[] = gtfsJson((string)$id) . ':' . $shape;
            $data = '{' . implode(',', $items) . '}';
            header('Vary: Accept-Encoding');
            if (gtfsAcceptsGzip()) {
                header('Content-Encoding: gzip');
                $data = gzencode($data, 5);
            }
            echo $data;
            break;
        case 'active_trips':
            // Positions estimated from the timetable (networks without vehicle positions).
            $query = json_decode(file_get_contents('php://input', false, null, 0, 1024 * 1024), true);
            $days = $query['days'] ?? null;
            $before = $query['before'] ?? null;
            $after = $query['after'] ?? null;
            $valid = is_array($days) && count($days) >= 1 && count($days) <= 8 && is_int($before) && is_int($after) &&
                $before >= 0 && $before <= 7200 && $after >= 0 && $after <= 7200;
            $services = 0;
            foreach ($valid ? $days : [] as $day) {
                $valid = $valid && is_array($day) && is_int($day['seconds'] ?? null) && $day['seconds'] >= 0 && $day['seconds'] <= 8 * 86400 &&
                    is_array($day['services'] ?? null) && count(array_filter($day['services'], 'is_string')) === count($day['services']);
                $services += $valid ? count($day['services']) : 0;
            }
            if (!$valid || $services > 20000) {
                http_response_code(400);
                echo gtfsJson(['error' => 'Recherche de courses invalide']);
                break;
            }
            $days = array_values(array_map(fn($day) => ['seconds' => $day['seconds'], 'services' => array_values($day['services'])], $days));
            // Users of a network ask for the same minute: one answer per request for a minute, shared on disk.
            $key = $feed . '/active-' . sha1(gtfsJson([$days, $before, $after])) . '.json';
            $data = is_file($key) && time() - filemtime($key) < 60 ? file_get_contents($key) : false;
            if ($data === false) {
                $data = gtfsActiveTrips($feed, $days, $before, $after, 6000);
                foreach (glob($feed . '/active-*.json') ?: [] as $old) {
                    if (time() - @filemtime($old) > 120) @unlink($old);
                }
                try { gtfsWrite($key, $data); } catch (Throwable $error) { /* Served without the shared copy. */ }
            }
            header('Vary: Accept-Encoding');
            if (gtfsAcceptsGzip()) {
                header('Content-Encoding: gzip');
                $data = gzencode($data, 5);
            }
            echo $data;
            break;
        case 'stop_times_by_trips':
            $ids = $_POST['trip_id'] ?? ($_POST['trip_ids'] ?? $_GET['trip_ids'] ?? '');
            if (is_string($ids)) $ids = explode(',', $ids);
            if (!is_array($ids)) {
                http_response_code(400);
                echo gtfsJson(['error' => 'Courses invalides']);
                break;
            }
            $index = gtfsRead($feed . '/trip_routes.json');
            $byRoute = [];
            foreach ($ids as $id) {
                if (is_string($id) && isset($index[$id])) $byRoute[$index[$id]][] = $id;
            }
            $result = [];
            foreach ($byRoute as $route => $tripIds) {
                foreach (gtfsReadJourneys(gtfsRoute($feed, (string)$route), $tripIds) as $id => $journey) {
                    if (isset($_POST['trip_id'])) {
                        $result[$id] = $journey;
                    } else {
                        foreach ($journey['stops'] as $stop) {
                            $result[$id][$stop['stop_id']] = ['a' => $stop['arrival_time'], 'd' => $stop['departure_time']];
                        }
                    }
                }
            }
            echo gtfsJson((object)$result);
            break;
        case 'stop_times':
            // Compatibilité avec les clients qui demandent l'ancien index par course.
            echo '{';
            $first = true;
            foreach (gtfsRows($feed . '/trips.txt') as $trip) {
                if (!isset($trip['route_id'], $trip['trip_id'])) continue;
                $routesSeen[$trip['route_id']] = true;
            }
            foreach (array_keys($routesSeen ?? []) as $route) {
                $data = gtfsRead(gtfsRoute($feed, (string)$route));
                foreach ($data['stopTimes'] as $trip => $times) {
                    $stops = [];
                    foreach ($times as $stop) {
                        $stops[$stop['stop_id']] = ['a' => $stop['arrival_time'], 'd' => $stop['departure_time']];
                    }
                    echo ($first ? '' : ',') . gtfsJson((string)$trip) . ':' . gtfsJson((object)$stops);
                    $first = false;
                }
            }
            echo '}';
            break;
        default:
            http_response_code(400);
            echo gtfsJson(['error' => 'Action invalide']);
    }
} catch (Throwable $error) {
    $message = $error->getMessage();
    // Cause given to the client as a short code (no URL, path or credential); the details go to the server log.
    $reason = $message === 'cache-unwritable' || strpos($message, 'Verrou') === 0 ? 'server-cache'
        : ($message === 'feed-not-configured' ? 'not-configured'
        : (strpos($message, 'momentanément') !== false ? 'retry-later'
        : (strpos($message, 'Téléchargement') === 0 || strpos($message, 'HTTP') !== false ? 'upstream' : 'invalid-gtfs')));
    mbf_log('gtfs-error', $mbfNetwork ?? 'unknown', ['reason' => $reason, 'host' => mbf_host($url ?? null), 'cause' => $message] + ($GLOBALS['mbfGtfsDownload'] ?? []));
    if (!headers_sent()) gtfsUnavailable($reason, $reason === 'retry-later' || $reason === 'upstream' ? 300 : 60);
} finally {
    if (is_resource($buildSlot)) { flock($buildSlot, LOCK_UN); fclose($buildSlot); }
    if (is_resource($lock)) fclose($lock);
}
