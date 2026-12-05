<?php
header('Access-Control-Allow-Origin: *');
header('Access-Control-Expose-Headers: Age, X-GTFS-Fetched-At');
header('Cache-Control: no-store');
if (empty($url)) {
    http_response_code(404);
    exit;
}
require_once __DIR__ . '/mbf-http.php';

// Hardened fetch (public HTTPS only, checked redirects, pinned DNS, 16 Mio and 8 s at most); see mbf-http.php.
try {
    $response = mbf_http_fetch($url, [
        'timeout' => 8, 'maxBytes' => 16 * 1024 * 1024,
        'headers' => ['Accept: application/x-protobuf, application/octet-stream']
    ]);
} catch (Throwable $error) {
    $response = null;
}
if (!$response || $response['status'] < 200 || $response['status'] >= 300 || $response['body'] === '' || $response['body'] === null) {
    http_response_code(502);
    exit;
}
header('Content-Type: application/x-protobuf');
header('X-GTFS-Fetched-At: ' . time());
echo $response['body'];
