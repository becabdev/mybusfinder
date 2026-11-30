<?php
$url = 'https://s3.eu-west-1.amazonaws.com/files.orchestra.ratpdev.com/networks/rd-toulon/exports/gtfs-complet.zip';
$networkProxyDir = __DIR__;
require dirname(__DIR__, 2) . '/gtfs-proxy.php';
