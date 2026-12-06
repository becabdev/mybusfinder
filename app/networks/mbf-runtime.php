<?php
// Runtime helpers shared by the feed proxies of every network (base pack and generated packs):
// - where the runtime caches live (outside the code when MBF_CACHE_DIR is set, see docs below);
// - a bounded number of simultaneous cold GTFS builds (download + indexation), for the whole server;
// - one structured log line per notable event, without credentials or file paths.
//
// Environment (optional, e.g. Apache `SetEnv` or PHP-FPM `env[...]`):
//   MBF_CACHE_DIR         writable directory for the runtime caches; by default each network keeps its historical
//                         cache in {network}/proxy-cors/cache (unchanged behaviour).
//   MBF_GTFS_BUILD_SLOTS  simultaneous cold GTFS builds (default 2).

if (!function_exists('mbf_network_id')) {
    // The network a proxy stub belongs to: {id}/proxy-cors/proxy_*.php.
    function mbf_network_id(string $proxyDir): string
    {
        $id = basename(dirname($proxyDir));
        return preg_match('/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/D', $id) ? $id : 'unknown';
    }

    function mbf_cache_root(): ?string
    {
        $root = getenv('MBF_CACHE_DIR');
        return is_string($root) && $root !== '' && $root[0] === '/' ? rtrim($root, '/') : null;
    }

    // Cache directory of a network for a kind of data ('gtfs', 'rt'); created on demand.
    function mbf_cache_dir(string $proxyDir, string $kind): string
    {
        $root = mbf_cache_root();
        if ($root !== null) $directory = $root . '/' . $kind . '/' . mbf_network_id($proxyDir);
        else $directory = $proxyDir . '/cache' . ($kind === 'gtfs' ? '' : '/' . $kind);
        if (!is_dir($directory) && !@mkdir($directory, 0755, true) && !is_dir($directory)) {
            throw new RuntimeException('cache-unwritable');
        }
        return $directory;
    }

    // Non-blocking slot among the server's cold build slots; null when all are taken.
    function mbf_build_slot()
    {
        $count = max(1, (int)(getenv('MBF_GTFS_BUILD_SLOTS') ?: 2));
        $directory = (mbf_cache_root() ?? sys_get_temp_dir()) . '/mbf-build-slots';
        if (!is_dir($directory)) @mkdir($directory, 0755, true);
        $start = random_int(0, $count - 1);
        for ($i = 0; $i < $count; $i++) {
            $handle = @fopen($directory . '/' . (($start + $i) % $count) . '.lock', 'c');
            if ($handle && flock($handle, LOCK_EX | LOCK_NB)) return $handle;
            if ($handle) fclose($handle);
        }
        return null;
    }

    // Host of an upstream URL, the only part of it that is logged (query strings may carry credentials).
    function mbf_host(?string $url): string
    {
        $host = is_string($url) ? parse_url($url, PHP_URL_HOST) : null;
        return is_string($host) ? strtolower($host) : '-';
    }

    // One line in the PHP error log: [mbf] event network=… key=value… Messages are stripped of paths and URLs.
    function mbf_log(string $event, string $network, array $fields = []): void
    {
        $parts = ['[mbf]', $event, 'network=' . $network];
        foreach ($fields as $key => $value) {
            if ($value === null || $value === '') continue;
            $text = is_bool($value) ? ($value ? 'yes' : 'no') : (string)$value;
            $text = preg_replace(['#https?://\S+#i', '#(?:/[\w.@+-]+){2,}#'], ['<url>', '<path>'], $text);
            $parts[] = $key . '=' . (preg_match('/\s/', $text) ? json_encode($text, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : $text);
        }
        error_log(implode(' ', $parts));
    }
}
