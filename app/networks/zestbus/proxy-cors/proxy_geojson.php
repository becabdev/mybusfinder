<?php
// Upstream URL read from ../network.mbf (official pack); see ../../mbf-feed.php.
$url = (require dirname(__DIR__, 2) . '/mbf-feed.php')(dirname(__DIR__), 'geojson');
require dirname(__DIR__, 2) . '/geojson-proxy.php';
