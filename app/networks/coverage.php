<?php
// Only read indexes already produced by the GTFS cache builder. A map visit
// must never start a national batch of downloads or stop-time indexing.
header('Content-Type: application/json');
header('Cache-Control: public, max-age=300, stale-while-revalidate=900');
$catalog = json_decode(file_get_contents(dirname(__DIR__) . '/networks-index.json'), true);
$indexes = [];
foreach ($catalog['groups'] ?? [] as $group) {
    foreach ($group['networks'] as $network) {
        $id = $network['id'];
        if (!preg_match('/^[a-z0-9-]+$/D', $id)) continue;
        $directory = __DIR__ . '/' . $id . '/proxy-cors/cache/feed';
        $path = $directory . '/coverage.json';
        $contents = @file_get_contents($path);
        if ($contents === false) continue;
        $cells = json_decode($contents, true);
        if (is_array($cells) && $cells) $indexes[$id] = [
            'cells' => $cells, 'generated' => @filemtime($path)
        ];
    }
}
echo json_encode((object)$indexes);
