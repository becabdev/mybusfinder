<?php
// Upstream URL read from ../network.mbf (official pack); see ../../mbf-feed.php.
$url = (require dirname(__DIR__, 2) . '/mbf-feed.php')(dirname(__DIR__), 'gtfs');
$networkProxyDir = __DIR__;
require dirname(__DIR__, 2) . '/gtfs-proxy.php';
