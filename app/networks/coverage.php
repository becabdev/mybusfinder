<?php
// Only read indexes already produced by the GTFS cache builder. A map visit
// must never start a national batch of downloads or stop-time indexing.
header('Content-Type: application/json');
header('Cache-Control: public, max-age=300, stale-while-revalidate=900');
// The official networks are those of the official pack manifest (one directory per network).
$pack = json_decode((string)@file_get_contents(__DIR__ . '/pack.mbf'), true);
$indexes = [];
foreach ((array)($pack['networks'] ?? []) as $file) {
    if (!is_string($file) || !preg_match('#^([a-z0-9-]+)/network\.mbf$#D', $file, $match)) continue;
    $id = $match[1];
    $directory = __DIR__ . '/' . $id . '/proxy-cors/cache/feed';
    $path = $directory . '/coverage.json';
    $contents = @file_get_contents($path);
    if ($contents === false) continue;
    $cells = json_decode($contents, true);
    if (is_array($cells) && $cells) $indexes[$id] = [
        'cells' => $cells, 'generated' => @filemtime($path)
    ];
}
echo json_encode((object)$indexes);
