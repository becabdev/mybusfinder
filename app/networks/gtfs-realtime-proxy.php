<?php
header('Access-Control-Allow-Origin: *');
header('Access-Control-Expose-Headers: Age, X-GTFS-Fetched-At, X-MBF-Error');
header('Cache-Control: no-store');
if (empty($url)) {
    http_response_code(404);
    exit;
}
require_once __DIR__ . '/mbf-http.php';
require_once __DIR__ . '/mbf-runtime.php';

// The network wrappers ({id}/proxy-cors/proxy_*.php) supply the upstream URL.
// Micro-cache per upstream URL: all the users of a network cause at most one upstream request per few seconds,
// with conditional requests (ETag / Last-Modified); when the producer fails, the last good copy is served for a
// short while (90 s), never longer. Without a writable cache, every request goes upstream as before.
$entryScript = (string)(get_included_files()[0] ?? '');
$network = mbf_network_id(dirname($entryScript));
$feedName = preg_replace('/^proxy_|\.php$/', '', basename($entryScript));
// Sources that publish vehicles in their own format are converted to GTFS-RT here, by an adapter chosen from the
// host of the URL in network.mbf (never from the request). Their positions change every minute or so: 10 s of cache.
$adapters = ['carte-interactive.rtm.fr' => 'rtm-vehicles.php', '47.prod-sim.instant-system.com' => 'instant-system-vehicles.php'];
$adapter = $adapters[mbf_host($url)] ?? null;
$ttl = $feedName === 'servicealerts' ? 30 : ($adapter ? 10 : 3);
$staleLimit = 90;

$fail = static function (string $reason, ?int $status = null) use ($network, $feedName, $url): void {
    mbf_log('rt-error', $network, ['feed' => $feedName, 'reason' => $reason, 'upstream' => $status, 'host' => mbf_host($url)]);
    http_response_code(502);
    header('X-MBF-Error: ' . $reason);
    exit;
};
$send = static function (string $data, int $fetchedAt, bool $stale = false): void {
    header('Content-Type: application/x-protobuf');
    header('X-GTFS-Fetched-At: ' . $fetchedAt);
    if ($stale) header('X-MBF-Error: stale');
    echo $data;
    exit;
};
$write = static function (string $path, string $data): bool {
    $temporary = $path . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($temporary, $data) !== strlen($data)) { @unlink($temporary); return false; }
    if (@rename($temporary, $path)) return true;
    @unlink($temporary);
    return false;
};

try {
    $directory = mbf_cache_dir(dirname($entryScript), 'rt');
} catch (Throwable $error) {
    $directory = null;
}
$body = $directory ? $directory . '/' . sha1($url) . '.pb' : null;
$metaFile = $body ? substr($body, 0, -3) . '.json' : null;
$readMeta = static function () use ($metaFile): array {
    $meta = $metaFile ? json_decode((string)@file_get_contents($metaFile), true) : null;
    return is_array($meta) ? $meta : [];
};
$cached = static function (array $meta) use ($body, $ttl): ?string {
    if (!$body || !isset($meta['checkedAt']) || time() - (int)$meta['checkedAt'] >= $ttl) return null;
    $data = @file_get_contents($body);
    return $data === false || $data === '' ? null : $data;
};

$meta = $readMeta();
if (($data = $cached($meta)) !== null) $send($data, (int)$meta['fetchedAt']);
// One upstream request at a time per URL; the others wait and read its result.
$lock = $body ? @fopen($body . '.lock', 'c') : null;
if ($lock && flock($lock, LOCK_EX)) {
    clearstatcache();
    $meta = $readMeta();
    if (($data = $cached($meta)) !== null) $send($data, (int)$meta['fetchedAt']);
}

// The generic fallback matters: some producers (VBB) answer 406 to a list without it.
$headers = ['Accept: application/x-protobuf, application/octet-stream;q=0.9, */*;q=0.1'];
$hasCopy = $body && is_file($body) && isset($meta['fetchedAt']);
if ($hasCopy && !empty($meta['etag'])) $headers[] = 'If-None-Match: ' . $meta['etag'];
if ($hasCopy && !empty($meta['lastModified'])) $headers[] = 'If-Modified-Since: ' . $meta['lastModified'];
// Hardened fetch (public HTTPS only, checked redirects, pinned DNS, 16 Mio and 8 s at most); see mbf-http.php.
$cause = null;
try {
    if ($adapter) {
        // The conversion finishes even if the client gives up: the next request finds its result.
        ignore_user_abort(true);
        $convert = require __DIR__ . '/' . $adapter;
        $data = $convert($url, dirname($entryScript), $hasCopy ? (string)@file_get_contents($body) : null);
        // null: the source has not changed, as a 304 would say.
        $response = $data === null ? ['status' => 304] : ['status' => 200, 'body' => $data, 'headers' => []];
    } else {
        $response = mbf_http_fetch($url, ['timeout' => 8, 'maxBytes' => 16 * 1024 * 1024, 'headers' => $headers]);
    }
} catch (Throwable $error) {
    $response = null;
    $cause = $error->getMessage();
}
if ($response && $response['status'] === 304 && $hasCopy) {
    $meta['checkedAt'] = time();
    $write($metaFile, json_encode($meta));
    $send((string)@file_get_contents($body), (int)$meta['fetchedAt']);
}
if (!$response || $response['status'] < 200 || $response['status'] >= 300 || $response['body'] === '' || $response['body'] === null) {
    $status = $response['status'] ?? null;
    $reason = !$response ? 'upstream-unreachable' : ($status === 401 || $status === 403 ? 'upstream-auth' : ($status >= 200 && $status < 300 ? 'upstream-empty' : 'upstream-http'));
    if ($cause) mbf_log('rt-fetch-failed', $network, ['feed' => $feedName, 'host' => mbf_host($url), 'cause' => $cause]);
    // The last good copy, while it is recent enough to still describe the network.
    if ($hasCopy && time() - (int)$meta['fetchedAt'] <= $staleLimit) {
        $data = @file_get_contents($body);
        if ($data !== false && $data !== '') {
            mbf_log('rt-stale', $network, ['feed' => $feedName, 'reason' => $reason, 'upstream' => $status]);
            $send($data, (int)$meta['fetchedAt'], true);
        }
    }
    $fail($reason, $status);
}
if ($body) {
    $write($body, $response['body']);
    $write($metaFile, json_encode(['fetchedAt' => time(), 'checkedAt' => time(), 'etag' => $response['headers']['etag'] ?? null,
        'lastModified' => $response['headers']['last-modified'] ?? null]));
}
$send($response['body'], time());
