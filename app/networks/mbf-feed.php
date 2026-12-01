<?php
// Resolves the upstream URL of an official network feed from its MBF network document, the single source of
// truth shared with the application. The proxies only ever read the document of their own directory, written by
// the maintainers of the official pack: the URL is never taken from a request.
// Credentials (API keys, tokens) are not part of the public document; mbf-secrets.php appends them here.
return static function (string $networkDir, string $feed): ?string {
    $file = $networkDir . '/network.mbf';
    $size = @filesize($file);
    if ($size === false || $size > 65536) return null;
    $document = json_decode((string)@file_get_contents($file), true);
    if (!is_array($document) || ($document['formatVersion'] ?? null) !== 2 || ($document['type'] ?? null) !== 'network' ||
        ($document['id'] ?? null) !== basename($networkDir)) return null;
    $feeds = is_array($document['feeds'] ?? null) ? $document['feeds'] : [];
    $entry = null;
    if ($feed === 'gtfs' || $feed === 'geojson') {
        $entry = $feeds[$feed] ?? null;
    } elseif (in_array($feed, ['vehiclePositions', 'tripUpdates', 'serviceAlerts'], true)) {
        $realtime = is_array($feeds['gtfsRealtime'] ?? null) ? $feeds['gtfsRealtime'] : [];
        $entry = $realtime[$feed] ?? null;
        if (!is_array($entry) || ($entry['enabled'] ?? true) === false) {
            // A combined feed carries several entity types at one URL.
            $combined = $realtime['combined'] ?? null;
            $entry = is_array($combined) && ($combined['enabled'] ?? true) !== false &&
                in_array($feed, (array)($combined['entities'] ?? []), true) ? $combined : null;
            if ($entry) $feed = 'combined';
        }
    }
    $url = is_array($entry) ? ($entry['url'] ?? null) : null;
    if (!is_string($url) || strlen($url) > 400 || !preg_match('#^https://[a-z0-9.-]+(?:[/?]|$)#i', $url) ||
        preg_match('/[\s\\\\#]/', $url)) return null;
    $secrets = @include __DIR__ . '/mbf-secrets.php';
    $extra = is_array($secrets) ? ($secrets[basename($networkDir)][$feed] ?? null) : null;
    if (is_array($extra) && $extra) $url .= (strpos($url, '?') === false ? '?' : '&') . http_build_query($extra);
    return $url;
};
