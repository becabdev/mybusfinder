<?php
// Only read indexes already produced by the GTFS cache builder. A map visit
// must never start a national batch of downloads or stop-time indexing.
header('Content-Type: application/json');
header('Cache-Control: public, max-age=300, stale-while-revalidate=900');
require_once __DIR__ . '/mbf-runtime.php';
// The networks of the base pack manifest and of the generated packs (packs/index.json): one directory per network.
$ids = [];
$pack = json_decode((string)@file_get_contents(__DIR__ . '/pack.mbf'), true);
foreach ((array)($pack['networks'] ?? []) as $file) {
    if (is_string($file) && preg_match('#^([a-z0-9-]+)/network\.mbf$#D', $file, $match)) $ids[] = $match[1];
}
$generated = json_decode((string)@file_get_contents(__DIR__ . '/packs/index.json'), true);
foreach ((array)($generated['packs'] ?? []) as $item) {
    foreach ((array)($item['networks'] ?? []) as $id) if (is_string($id) && preg_match('/^[a-z0-9-]+$/D', $id)) $ids[] = $id;
}
$root = mbf_cache_root();
$indexes = [];
foreach (array_unique($ids) as $id) {
    $directory = $root !== null ? $root . '/gtfs/' . $id : __DIR__ . '/' . $id . '/proxy-cors/cache';
    $path = $directory . '/feed/coverage.json';
    $contents = @file_get_contents($path);
    if ($contents === false) continue;
    $cells = json_decode($contents, true);
    if (is_array($cells) && $cells) $indexes[$id] = ['cells' => $cells, 'generated' => @filemtime($path)];
}
echo json_encode((object)$indexes);
