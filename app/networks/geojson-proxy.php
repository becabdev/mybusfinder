<?php
// The network wrappers supply the upstream URL. Preserve its cache validators.
header('Access-Control-Allow-Origin: *');
header('Content-Type: application/json');
if (empty($url)) {
    http_response_code(404);
    return;
}

// The conversion service can reject an explicit GeoJSON Accept header.
$requestHeaders = [];
foreach (['If-None-Match' => 'HTTP_IF_NONE_MATCH', 'If-Modified-Since' => 'HTTP_IF_MODIFIED_SINCE'] as $name => $key) {
    $value = $_SERVER[$key] ?? '';
    if ($value !== '' && !preg_match('/[\r\n]/', $value)) $requestHeaders[] = $name . ': ' . $value;
}
$context = stream_context_create(['http' => [
    'timeout' => 14, 'ignore_errors' => true, 'header' => $requestHeaders
]]);
$source = @fopen($url, 'rb', false, $context);
if (!$source) {
    http_response_code(502);
    return;
}

try {
    $status = 0;
    $headers = [];
    foreach (stream_get_meta_data($source)['wrapper_data'] ?? [] as $line) {
        if (preg_match('/^HTTP\/\S+ (\d{3})\b/', $line, $match)) {
            $status = (int)$match[1];
            $headers = [];
        } elseif (str_contains($line, ':')) {
            [$name, $value] = explode(':', $line, 2);
            $headers[strtolower($name)][] = trim($value);
        }
    }
    if ($status !== 200 && $status !== 304) {
        http_response_code(502);
        return;
    }
    foreach (['etag', 'last-modified', 'cache-control', 'expires', 'age', 'date'] as $name) {
        foreach ($headers[$name] ?? [] as $value) header($name . ': ' . $value, false);
    }
    if (!isset($headers['cache-control'])) header('Cache-Control: no-cache');
    if ($status === 304) {
        http_response_code(304);
        return;
    }
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'HEAD') fpassthru($source);
} finally {
    fclose($source);
}
