<?php
// The official pack in a single response: its manifest and every network document, as written on disk (the
// documents stay separate files; this is only a transport optimisation of the first start). Vehicle files are not
// included: the application loads them on demand. The application validates everything it receives.
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: public, max-age=300, stale-while-revalidate=86400');
header('Vary: Accept-Encoding');

$read = static function (string $file): ?string {
    $size = @filesize($file);
    if ($size === false || $size > 32768) return null;
    $text = @file_get_contents($file);
    if ($text === false) return null;
    $text = preg_replace('/^\xEF\xBB\xBF/', '', $text);
    json_decode($text);
    return json_last_error() === JSON_ERROR_NONE ? $text : null;
};

// pack.php: the base pack (pack.mbf). pack.php?pack={id}: a generated pack (packs/{id}.mbf, tools/mbf-catalog),
// whose networks are directories of this folder exactly like those of the base pack.
$packId = $_GET['pack'] ?? null;
if ($packId !== null && (!is_string($packId) || !preg_match('/^mybusfinder(?:\.[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?){1,3}$/D', $packId))) {
    http_response_code(404);
    exit;
}
$manifestFile = $packId === null ? __DIR__ . '/pack.mbf' : __DIR__ . '/packs/' . $packId . '.mbf';
$manifest = $read($manifestFile);
$pack = $manifest === null ? null : json_decode($manifest, true);
if ($packId !== null && ($pack['id'] ?? null) !== $packId) {
    http_response_code(404);
    exit;
}
if (!is_array($pack) || !is_array($pack['networks'] ?? null)) {
    http_response_code(503);
    exit;
}
$files = [];
foreach ($pack['networks'] as $path) {
    // Official network documents live in their own proxy directory: {id}/network.mbf.
    if (is_string($path) && preg_match('#^[a-z0-9-]+/network\.mbf$#D', $path)) $files[$path] = __DIR__ . '/' . $path;
}
$stamp = [filemtime($manifestFile), filesize($manifestFile)];
foreach ($files as $file) array_push($stamp, @filemtime($file), @filesize($file));
$tag = '"' . substr(sha1(implode(':', $stamp)), 0, 20) . '"';
header('ETag: ' . $tag);
$match = array_map('trim', explode(',', $_SERVER['HTTP_IF_NONE_MATCH'] ?? ''));
if (in_array($tag, $match, true) || in_array('W/' . $tag, $match, true)) {
    http_response_code(304);
    exit;
}

// A missing or unreadable document is left out; the application then requests it separately and reports it.
$documents = [];
foreach ($files as $path => $file) {
    $text = $read($file);
    if ($text !== null) $documents[] = json_encode($path) . ':' . $text;
}
echo '{"pack":' . $manifest . ',"documents":{' . implode(',', $documents) . '}}';
