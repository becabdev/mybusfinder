<?php
header('Access-Control-Allow-Origin: *');
header('Access-Control-Expose-Headers: Age, X-GTFS-Fetched-At');
header('Cache-Control: no-store');
if (empty($url)) {
    http_response_code(404);
    exit;
}

$context = stream_context_create(['http' => [
    'timeout' => 8,
    'header' => 'Accept: application/x-protobuf, application/octet-stream'
]]);
$data = @file_get_contents($url, false, $context, 0, 16 * 1024 * 1024 + 1);
if ($data === false || $data === '' || strlen($data) > 16 * 1024 * 1024) {
    http_response_code(502);
    exit;
}
header('Content-Type: application/x-protobuf');
header('X-GTFS-Fetched-At: ' . time());
echo $data;
