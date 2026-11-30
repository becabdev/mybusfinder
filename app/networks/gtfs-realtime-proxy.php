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
$source = @fopen($url, 'rb', false, $context);
$buffer = $source ? fopen('php://temp/maxmemory:1048576', 'w+b') : false;
$limit = 16 * 1024 * 1024;
$size = $buffer ? stream_copy_to_stream($source, $buffer, $limit + 1) : false;
$timedOut = $source && stream_get_meta_data($source)['timed_out'];
if ($source) fclose($source);
if ($timedOut || !$size || $size > $limit || !rewind($buffer)) {
    if ($buffer) fclose($buffer);
    http_response_code(502);
    exit;
}
header('Content-Type: application/x-protobuf');
header('X-GTFS-Fetched-At: ' . time());
fpassthru($buffer);
fclose($buffer);
