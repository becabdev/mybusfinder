<?php
// Links vehicles whose feed gives only their line (and possibly their direction) to the trips of the network's GTFS
// timetable: where each vehicle is along the shapes of its line's trips, compared with where each trip should be at
// the time of the observation. Used by the adapters of gtfs-realtime-proxy.php (sources that are not GTFS-RT).
//
// - Candidates: the trips of the vehicle's line running around that time on the active service days (timeline built
//   by gtfs-proxy.php). A trip's position is read on its shape (or on the line joining its stops without a shape).
// - Cost of a pairing, in seconds: the delay it implies (a vehicle running early is less likely than late), the
//   distance to the shape, the declared direction; a vehicle keeps its trip while its delay stays consistent.
// - Each trip goes to one vehicle at most and each vehicle to one trip, cheapest pairings first.
// The result is a delay measured at the vehicle's position: the following stops inherit it (GTFS-RT propagation).
// Nothing is invented: a vehicle that fits no trip stays without one.
// The bearing of a matched vehicle is the direction of its trip's shape at its position (towards the next stop
// along the line joining the stops without a shape): what GTFS-RT allows when the source gives no compass bearing.

require_once __DIR__ . '/mbf-runtime.php';

const MBF_MATCH_RADIUS = 150;       // m: farthest a vehicle can be from the shape of its trip
const MBF_MATCH_EARLY = 480;        // s: ahead of schedule at most
const MBF_MATCH_LATE = 2700;        // s: behind schedule at most
const MBF_MATCH_WAIT = 1500;        // s: longest wait at the first stop before the departure
const MBF_MATCH_ARRIVED = 900;      // s: how long a vehicle stays matched at the last stop after the scheduled arrival
const MBF_MATCH_TERMINAL = 50;      // m: around the first and last stops
const MBF_MATCH_MAX_COST = 1500;
const MBF_MATCH_MEMORY = 600;       // s: how long the previous pairing of a vehicle is remembered

// $vehicles: [['id', 'route', 'direction' (int|null), 'latitude', 'longitude', 'time'], ...]; $memory: the 'state'
// of the previous call. Returns ['matches' => [vehicle id => match], 'state' => …, 'routes' => known route ids or
// null while the network's GTFS is not ready]. A match: tripId, routeId, directionId, startDate, delay (s), phase
// (waiting, running, arrived), stopSequence, stopId, arrival and departure (POSIX s, predicted at that stop), bearing
// (degrees clockwise from north, or null).
function mbfMatchVehicles(string $proxyDir, array $vehicles, array $memory, int $now): array
{
    $gtfsLibrary = true;
    $networkProxyDir = $proxyDir;
    require_once __DIR__ . '/gtfs-proxy.php';
    $cache = mbf_cache_dir($proxyDir, 'gtfs');
    $feed = $cache . '/feed';
    $lock = @fopen($cache . '/gtfs.lock', 'c');
    if (!$lock || !flock($lock, LOCK_SH)) throw new RuntimeException('Verrou GTFS indisponible');
    try {
        if (!is_file($feed . '/core.json')) return ['matches' => [], 'state' => $memory, 'routes' => null];
        $core = gtfsRead($feed . '/core.json');
        $routes = array_map('strval', array_keys($core['routes'] ?? []));
        $known = array_fill_keys($routes, true);
        $wanted = [];
        foreach ($vehicles as $vehicle) if (isset($known[$vehicle['route']])) $wanted[$vehicle['route']] = true;
        if (!$wanted) return ['matches' => [], 'state' => mbfMatchForget($memory, $now), 'routes' => $routes];

        $days = mbfMatchServiceDays($core, $now);
        $active = json_decode(gtfsActiveTrips($feed, $days, MBF_MATCH_LATE + MBF_MATCH_ARRIVED, MBF_MATCH_WAIT, 50000), true, 512, JSON_THROW_ON_ERROR);
        $trips = [];
        foreach ($active['trips'] as $item) {
            [$tripId, $route, $direction, , $shape, $stops, $slots] = $item['t'] + [6 => null];
            // A frequency-based trip is a template without fixed times to compare a position with.
            if (!isset($wanted[(string)$route]) || $slots) continue;
            $times = mbfMatchTimes($stops);
            if (!$times) continue;
            $day = $days[$item['d']];
            $trips[] = ['id' => (string)$tripId, 'route' => (string)$route, 'direction' => $direction === '' || $direction === null ? null : (int)$direction,
                'shape' => (string)$shape, 'stops' => array_column($stops, 0), 'sequences' => array_column($stops, 1),
                'arrival' => $times[0], 'departure' => $times[1], 'date' => $day['date'], 'start' => $day['start']];
        }
        $byRoute = [];
        foreach ($trips as $index => $trip) $byRoute[$trip['route']][] = $index;

        $geometry = mbfMatchGeometry($feed, $core['stops'] ?? [], $vehicles);
        $pairs = [];
        foreach ($vehicles as $vehicleIndex => $vehicle) {
            $candidates = $byRoute[$vehicle['route']] ?? [];
            if (!$candidates) continue;
            $point = $geometry['xy']($vehicle['latitude'], $vehicle['longitude']);
            $previous = $memory[$vehicle['id']] ?? null;
            if ($previous && $vehicle['time'] - $previous['time'] > MBF_MATCH_MEMORY) $previous = null;
            $passes = [];
            $costs = [];
            foreach ($candidates as $tripIndex) {
                $trip = $trips[$tripIndex];
                $pattern = $geometry['pattern']($trip);
                if (!$pattern) continue;
                $passes[$pattern['line']] ??= mbfMatchProject($geometry['lines'][$pattern['line']], $point[0], $point[1]);
                $best = null;
                foreach ($passes[$pattern['line']] as [$along, $lateral]) {
                    $option = mbfMatchCost($trip, $pattern['distances'], $along, $lateral, $vehicle, $previous);
                    if ($option && (!$best || $option['cost'] < $best['cost'])) $best = $option + ['along' => $along];
                }
                if ($best) $costs[$tripIndex] = $best;
            }
            // A vehicle that can still follow its previous trip changes trips only for a clearly better one.
            $keeps = null;
            foreach ($costs as $tripIndex => $option) {
                if ($previous && $trips[$tripIndex]['id'] === $previous['trip'] && $trips[$tripIndex]['date'] === $previous['date'] &&
                    $option['phase'] !== 'arrived') $keeps = $tripIndex;
            }
            foreach ($costs as $tripIndex => $option) {
                $cost = $option['cost'] + ($keeps !== null && $tripIndex !== $keeps ? 300 : 0);
                if ($cost <= MBF_MATCH_MAX_COST) $pairs[] = [$cost, $vehicleIndex, $tripIndex, $option];
            }
        }
        usort($pairs, fn($a, $b) => $a[0] <=> $b[0]);
        $matches = $takenVehicles = $takenTrips = [];
        $state = mbfMatchForget($memory, $now);
        foreach ($pairs as [, $vehicleIndex, $tripIndex, $option]) {
            if (isset($takenVehicles[$vehicleIndex]) || isset($takenTrips[$tripIndex])) continue;
            $takenVehicles[$vehicleIndex] = $takenTrips[$tripIndex] = true;
            $vehicle = $vehicles[$vehicleIndex];
            $trip = $trips[$tripIndex];
            $pattern = $geometry['pattern']($trip);
            $matches[$vehicle['id']] = mbfMatchResult($trip, $pattern['distances'], $option, $vehicle['time']) +
                ['bearing' => mbfMatchBearing($geometry['lines'][$pattern['line']], $option['along'])];
            $state[$vehicle['id']] = ['trip' => $trip['id'], 'date' => $trip['date'], 'delay' => $option['delay'],
                'along' => round($option['along']), 'phase' => $option['phase'], 'time' => $vehicle['time']];
        }
        $geometry['save']();
        return ['matches' => $matches, 'state' => $state, 'routes' => $routes];
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function mbfMatchForget(array $memory, int $now): array
{
    return array_filter($memory, fn($entry) => is_array($entry) && $now - (int)($entry['time'] ?? 0) <= MBF_MATCH_MEMORY);
}

// Lines of the trips that can be matched now (same window as mbfMatchVehicles), with their directions: a source
// asked line by line is only asked for those. [route id => [direction id, or '' without one => true]]; null while
// the network's GTFS is not ready.
function mbfMatchRunningRoutes(string $proxyDir, int $now): ?array
{
    $gtfsLibrary = true;
    $networkProxyDir = $proxyDir;
    require_once __DIR__ . '/gtfs-proxy.php';
    $cache = mbf_cache_dir($proxyDir, 'gtfs');
    $feed = $cache . '/feed';
    $lock = @fopen($cache . '/gtfs.lock', 'c');
    if (!$lock || !flock($lock, LOCK_SH)) throw new RuntimeException('Verrou GTFS indisponible');
    try {
        if (!is_file($feed . '/core.json')) return null;
        $days = mbfMatchServiceDays(gtfsRead($feed . '/core.json'), $now);
        $active = json_decode(gtfsActiveTrips($feed, $days, MBF_MATCH_LATE + MBF_MATCH_ARRIVED, MBF_MATCH_WAIT, 50000), true, 512, JSON_THROW_ON_ERROR);
        $routes = [];
        foreach ($active['trips'] as $item) {
            [, $route, $direction] = $item['t'];
            $routes[(string)$route][$direction === null || $direction === '' ? '' : (string)(int)$direction] = true;
        }
        return $routes;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

// Service days that can still run trips now: today and the days before it (trips past midnight), each with its
// active services and the start of its service time (noon minus 12 h, as GTFS counts it, right on DST days).
function mbfMatchServiceDays(array $core, int $now): array
{
    $timezone = is_string($core['timezone'] ?? null) && $core['timezone'] !== '' ? $core['timezone'] : 'UTC';
    $zone = new DateTimeZone($timezone);
    $today = (new DateTimeImmutable('@' . $now))->setTimezone($zone);
    $names = [1 => 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
    $days = [];
    for ($back = 0; $back <= max(1, min(7, (int)($core['serviceDaysBack'] ?? 1))); $back++) {
        $day = $today->modify('-' . $back . ' day');
        $date = $day->format('Ymd');
        $services = [];
        foreach ($core['calendar'] ?? [] as $id => $row) {
            if (($row[$names[(int)$day->format('N')]] ?? '') === '1' && ($row['start_date'] ?? '') <= $date && $date <= ($row['end_date'] ?? '')) {
                $services[(string)$id] = true;
            }
        }
        foreach ($core['calendarDates'][$date]['added'] ?? [] as $id) $services[(string)$id] = true;
        foreach ($core['calendarDates'][$date]['removed'] ?? [] as $id) unset($services[(string)$id]);
        $start = (new DateTimeImmutable($day->format('Y-m-d') . ' 12:00:00', $zone))->getTimestamp() - 43200;
        $days[] = ['date' => $date, 'start' => $start, 'seconds' => $now - $start, 'services' => array_map('strval', array_keys($services))];
    }
    return $days;
}

// Arrival and departure seconds of every stop of a timeline trip. Stops without a time (not timepoints) get one in
// proportion of the distance, or of the stop count, between their timed neighbours, as the application does.
function mbfMatchTimes(array $stops): ?array
{
    $count = count($stops);
    if ($count < 2) return null;
    $arrival = $departure = [];
    $timed = [];
    foreach ($stops as $index => $stop) {
        $arrival[$index] = $stop[2] ?? $stop[3];
        $departure[$index] = $stop[3] ?? $stop[2];
        if ($arrival[$index] !== null) $timed[] = $index;
    }
    if (!$timed || $timed[0] !== 0 || end($timed) !== $count - 1) return null;
    for ($k = 1; $k < count($timed); $k++) {
        [$a, $b] = [$timed[$k - 1], $timed[$k]];
        $byDistance = $stops[$a][4] !== null && $stops[$b][4] !== null && $stops[$b][4] > $stops[$a][4];
        for ($i = $a + 1; $i < $b; $i++) $byDistance = $byDistance && $stops[$i][4] !== null;
        for ($i = $a + 1; $i < $b; $i++) {
            $share = $byDistance ? ($stops[$i][4] - $stops[$a][4]) / ($stops[$b][4] - $stops[$a][4]) : ($i - $a) / ($b - $a);
            $arrival[$i] = $departure[$i] = (int)round($departure[$a] + ($arrival[$b] - $departure[$a]) * $share);
        }
    }
    for ($i = 1; $i < $count; $i++) {
        $arrival[$i] = max($arrival[$i], $departure[$i - 1]);
        $departure[$i] = max($departure[$i], $arrival[$i]);
    }
    return [$arrival, $departure];
}

// Shapes in local metres and the distance of each stop along them, per stop pattern (shape + stops). The distances
// are kept in the GTFS generation directory (match-patterns.json), so they go away with it.
function mbfMatchGeometry(string $feed, array $stops, array $vehicles): array
{
    $origin = $vehicles ? [$vehicles[0]['latitude'], $vehicles[0]['longitude']] : [0.0, 0.0];
    $kx = 111320 * cos(deg2rad($origin[0]));
    $xy = static fn(float $lat, float $lon): array => [($lon - $origin[1]) * $kx, ($lat - $origin[0]) * 110574];
    $file = $feed . '/match-patterns.json';
    $known = is_file($file) ? (json_decode((string)file_get_contents($file), true) ?: []) : [];
    $added = false;
    $lines = [];
    $patterns = [];
    $line = static function (array $points) use ($xy): array {
        $x = $y = $cumulative = [];
        $total = 0.0;
        foreach ($points as $index => [$lat, $lon]) {
            [$px, $py] = $xy((float)$lat, (float)$lon);
            if ($index > 0) $total += hypot($px - end($x), $py - end($y));
            $x[] = $px;
            $y[] = $py;
            $cumulative[] = $total;
        }
        return ['x' => $x, 'y' => $y, 'd' => $cumulative];
    };
    $pattern = static function (array $trip) use (&$lines, &$patterns, &$known, &$added, $feed, $stops, $line, $xy): ?array {
        $key = sha1($trip['shape'] . "\x1f" . implode("\x1f", $trip['stops']));
        if (array_key_exists($key, $patterns)) return $patterns[$key];
        $points = [];
        foreach ($trip['stops'] as $id) {
            $stop = $stops[$id] ?? null;
            if (!$stop || !is_numeric($stop['lat'] ?? null) || !is_numeric($stop['lon'] ?? null)) return $patterns[$key] = null;
            $points[] = [(float)$stop['lat'], (float)$stop['lon']];
        }
        $shapeFile = $trip['shape'] !== '' ? $feed . '/shape-' . hash('sha256', $trip['shape']) . '.json' : null;
        $lineId = $shapeFile && is_file($shapeFile) ? 'shape:' . $trip['shape'] : 'stops:' . $key;
        if (!isset($lines[$lineId])) {
            $lines[$lineId] = $line(str_starts_with($lineId, 'shape:') ? gtfsRead($shapeFile) : $points);
            if (count($lines[$lineId]['x']) < 2 || end($lines[$lineId]['d']) <= 0) return $patterns[$key] = null;
        }
        if (!isset($known[$key])) {
            $known[$key] = mbfMatchStopDistances($lines[$lineId], array_map(fn($p) => $xy($p[0], $p[1]), $points));
            $added = true;
        }
        return $patterns[$key] = ['line' => $lineId, 'distances' => $known[$key]];
    };
    $save = static function () use (&$known, &$added, $file, $feed): void {
        if (!$added) return;
        $lock = @fopen($feed . '/match.lock', 'c');
        if (!$lock || !flock($lock, LOCK_EX)) return;
        try {
            // Another request may have added patterns meanwhile: both sets are kept.
            $current = is_file($file) ? (json_decode((string)file_get_contents($file), true) ?: []) : [];
            gtfsWrite($file, gtfsJson((object)($known + $current)));
        } catch (Throwable $error) {
            mbf_log('match-patterns-unsaved', 'unknown', ['cause' => $error->getMessage()]);
        } finally {
            fclose($lock);
        }
    };
    return ['xy' => $xy, 'pattern' => $pattern, 'lines' => &$lines, 'save' => $save];
}

// Projection of a point on segment $i of a line: [distance along the line, distance to it].
function mbfMatchOnSegment(array $line, int $i, float $x, float $y): array
{
    $x1 = $line['x'][$i];
    $y1 = $line['y'][$i];
    $dx = $line['x'][$i + 1] - $x1;
    $dy = $line['y'][$i + 1] - $y1;
    $length2 = $dx * $dx + $dy * $dy;
    $t = $length2 > 0 ? max(0.0, min(1.0, (($x - $x1) * $dx + ($y - $y1) * $dy) / $length2)) : 0.0;
    return [$line['d'][$i] + $t * sqrt($length2), hypot($x - $x1 - $t * $dx, $y - $y1 - $t * $dy)];
}

// Point of a line at a distance along it.
function mbfMatchPointAt(array $line, float $along): array
{
    [$low, $high] = [0, count($line['d']) - 1];
    while ($high - $low > 1) {
        $middle = intdiv($low + $high, 2);
        if ($line['d'][$middle] <= $along) $low = $middle;
        else $high = $middle;
    }
    $span = $line['d'][$high] - $line['d'][$low];
    $t = $span > 0 ? max(0.0, min(1.0, ($along - $line['d'][$low]) / $span)) : 0.0;
    return [$line['x'][$low] + $t * ($line['x'][$high] - $line['x'][$low]), $line['y'][$low] + $t * ($line['y'][$high] - $line['y'][$low])];
}

// Direction of travel at a distance along a line, in degrees clockwise from north: from the point 15 m before to the
// point 15 m after (less at the ends), so that the small zigzags of a drawn shape do not swing it. Where the line
// folds back within that span (a shape that runs out to a stop and back along itself), a wider one is tried, up to
// 100 m on each side, so that the direction is the road's; failing that, the 15 m one stays. Null when the line
// gives no direction there.
function mbfMatchBearing(array $line, float $along): ?float
{
    $total = end($line['d']);
    $along = max(0.0, min($along, $total));
    $direction = null;
    foreach ([15, 40, 100] as $half) {
        $from = max(0.0, $along - $half);
        $to = min($total, $along + $half);
        [$x1, $y1] = mbfMatchPointAt($line, $from);
        [$x2, $y2] = mbfMatchPointAt($line, $to);
        $chord = hypot($x2 - $x1, $y2 - $y1);
        $straight = $chord >= 1 && $chord >= ($to - $from) / 2;
        if ($chord >= 1 && ($direction === null || $straight)) $direction = [$x2 - $x1, $y2 - $y1];
        if ($straight) break;
    }
    if ($direction === null) return null;
    $bearing = round(fmod(rad2deg(atan2($direction[0], $direction[1])) + 360, 360), 1);
    return $bearing >= 360 ? 0.0 : $bearing;
}

// Stops along a line, in their order: each one after the previous, preferring the nearest passage and, among
// similar ones, the first (a line can pass a stop twice).
function mbfMatchStopDistances(array $line, array $points): array
{
    $segments = count($line['x']) - 1;
    $floor = 0.0;
    $from = 0;
    $distances = [];
    foreach ($points as [$x, $y]) {
        $best = null;
        for ($i = $from; $i < $segments; $i++) {
            if ($line['d'][$i + 1] < $floor) continue;
            [$along, $lateral] = mbfMatchOnSegment($line, $i, $x, $y);
            $along = max($along, $floor);
            $score = $lateral + 0.02 * ($along - $floor);
            if (!$best || $score < $best[0]) $best = [$score, $along, $i];
        }
        if ($best) {
            $floor = $best[1];
            $from = $best[2];
        }
        $distances[] = round($floor, 1);
    }
    return $distances;
}

// Where a vehicle can be on a line: one [distance along, distance to the line] per passage within the radius.
function mbfMatchProject(array $line, float $x, float $y): array
{
    $passes = [];
    $current = null;
    $segments = count($line['x']) - 1;
    for ($i = 0; $i < $segments; $i++) {
        // Cheap rejection of the segments far from the point.
        if (($line['x'][$i] - $x > MBF_MATCH_RADIUS && $line['x'][$i + 1] - $x > MBF_MATCH_RADIUS) ||
            ($x - $line['x'][$i] > MBF_MATCH_RADIUS && $x - $line['x'][$i + 1] > MBF_MATCH_RADIUS) ||
            ($line['y'][$i] - $y > MBF_MATCH_RADIUS && $line['y'][$i + 1] - $y > MBF_MATCH_RADIUS) ||
            ($y - $line['y'][$i] > MBF_MATCH_RADIUS && $y - $line['y'][$i + 1] > MBF_MATCH_RADIUS)) {
            $projection = null;
        } else {
            $projection = mbfMatchOnSegment($line, $i, $x, $y);
            if ($projection[1] > MBF_MATCH_RADIUS) $projection = null;
        }
        if ($projection) {
            if (!$current || $projection[1] < $current[1]) $current = $projection;
        } elseif ($current) {
            $passes[] = $current;
            $current = null;
        }
    }
    if ($current) $passes[] = $current;
    return $passes;
}

// Scheduled time (seconds of the service day) at a distance along the trip, between the stops around it.
function mbfMatchScheduled(array $trip, array $distances, float $along): float
{
    $last = count($distances) - 1;
    if ($along <= $distances[0]) return $trip['departure'][0];
    if ($along >= $distances[$last]) return $trip['arrival'][$last];
    [$low, $high] = [0, $last];
    while ($high - $low > 1) {
        $middle = intdiv($low + $high, 2);
        if ($distances[$middle] <= $along) $low = $middle;
        else $high = $middle;
    }
    $span = $distances[$high] - $distances[$low];
    if ($span <= 0) return $trip['departure'][$low];
    return $trip['departure'][$low] + ($along - $distances[$low]) / $span * ($trip['arrival'][$high] - $trip['departure'][$low]);
}

function mbfMatchCost(array $trip, array $distances, float $along, float $lateral, array $vehicle, ?array $previous): ?array
{
    $last = count($distances) - 1;
    $seconds = $vehicle['time'] - $trip['start'];
    if ($along <= $distances[0] + MBF_MATCH_TERMINAL && $seconds < $trip['departure'][0]) {
        // At the first stop before the departure: the vehicle waits for it (the nearest departure is the likeliest).
        $wait = $trip['departure'][0] - $seconds;
        if ($wait > MBF_MATCH_WAIT) return null;
        [$phase, $delay, $cost] = ['waiting', 0, $wait * 0.5];
    } elseif ($along >= $distances[$last] - MBF_MATCH_TERMINAL && $seconds > $trip['arrival'][$last]) {
        // At the last stop after the arrival: the trip is over; its next trip is preferred when there is one.
        $after = $seconds - $trip['arrival'][$last];
        if ($after > MBF_MATCH_ARRIVED) return null;
        [$phase, $delay, $cost] = ['arrived', (int)$after, 200 + $after];
    } else {
        $delay = (int)round($seconds - mbfMatchScheduled($trip, $distances, $along));
        if ($delay < -MBF_MATCH_EARLY || $delay > MBF_MATCH_LATE) return null;
        [$phase, $cost] = ['running', $delay >= 0 ? $delay : -$delay * 2.5];
    }
    if ($previous && $previous['trip'] === $trip['id'] && $previous['date'] === $trip['date']) {
        // The same trip as before: what matters is that the delay evolves little, not how large it is.
        $cost = min($cost, abs($delay - (int)$previous['delay']) + 60);
        if ($along < (float)$previous['along'] - 300) $cost += 600;
    }
    $cost += $lateral * 1.5;
    if ($vehicle['direction'] !== null && $trip['direction'] !== null && $vehicle['direction'] !== $trip['direction']) $cost += 900;
    return ['cost' => $cost, 'phase' => $phase, 'delay' => $delay];
}

function mbfMatchResult(array $trip, array $distances, array $option, int $time): array
{
    $last = count($distances) - 1;
    if ($option['phase'] === 'waiting') $index = 0;
    elseif ($option['phase'] === 'arrived') $index = $last;
    else {
        $index = $last;
        for ($i = 0; $i <= $last; $i++) {
            if ($distances[$i] > $option['along'] + 20) {
                $index = $i;
                break;
            }
        }
    }
    $delay = $option['phase'] === 'running' ? $option['delay'] : 0;
    $arrival = $trip['start'] + $trip['arrival'][$index] + $delay;
    $departure = $trip['start'] + $trip['departure'][$index] + $delay;
    if ($option['phase'] === 'waiting') $arrival = $departure = max($time, $departure);
    return ['tripId' => $trip['id'], 'routeId' => $trip['route'], 'directionId' => $trip['direction'], 'startDate' => $trip['date'],
        'phase' => $option['phase'], 'delay' => $delay, 'stopSequence' => (int)$trip['sequences'][$index],
        'stopId' => (string)$trip['stops'][$index], 'arrival' => (int)round($arrival), 'departure' => (int)round($departure)];
}
