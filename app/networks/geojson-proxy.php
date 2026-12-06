<?php
// The network wrappers supply the upstream URL. Preserve its cache validators.
header('Access-Control-Allow-Origin: *');
header('Content-Type: application/json');
if (empty($url)) {
    http_response_code(404);
    return;
}
require_once __DIR__ . '/mbf-http.php';

// The conversion service can reject an explicit GeoJSON Accept header.
$requestHeaders = [];
foreach (['If-None-Match' => 'HTTP_IF_NONE_MATCH', 'If-Modified-Since' => 'HTTP_IF_MODIFIED_SINCE'] as $name => $key) {
    $value = $_SERVER[$key] ?? '';
    if ($value !== '' && !preg_match('/[\r\n]/', $value)) $requestHeaders[] = $name . ': ' . $value;
}
try {
    $response = mbf_http_fetch($url, ['timeout' => 14, 'maxBytes' => 64 * 1024 * 1024, 'headers' => $requestHeaders]);
} catch (Throwable $error) {
    http_response_code(502);
    return;
}
$status = $response['status'];
if ($status !== 200 && $status !== 304) {
    http_response_code(502);
    return;
}
foreach (['etag', 'last-modified', 'cache-control', 'expires', 'age', 'date'] as $name) {
    if (isset($response['headers'][$name])) header($name . ': ' . $response['headers'][$name]);
}
if (!isset($response['headers']['cache-control'])) header('Cache-Control: no-cache');
if ($status === 304) {
    http_response_code(304);
    return;
}
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'HEAD') echo $response['body'];
