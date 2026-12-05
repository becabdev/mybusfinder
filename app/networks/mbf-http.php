<?php
// Hardened outgoing HTTP for the proxies (official networks and catalogue).
//
// - HTTPS only (no credentials, no unusual port), hosts resolved and checked: private, loopback, link-local,
//   CGNAT and reserved addresses are refused unless the host is explicitly trusted (MBF_HTTP_TRUSTED_HOSTS).
// - The connection is pinned to the address that was checked (CURLOPT_RESOLVE, or the IP plus SNI without cURL),
//   so DNS rebinding cannot redirect it afterwards.
// - Redirects are followed by hand (5 at most) and every hop is checked again.
// - Bounded size, connect and total timeouts. The body goes to memory, to a file or to a callback.
// The URLs always come from documents written by the maintainers (network.mbf), never from a request.
if (!function_exists('mbf_http_fetch')) {

    // Hosts allowed to resolve to non-public addresses (e.g. the server's own feeds behind a local resolver).
    if (!defined('MBF_HTTP_TRUSTED_HOSTS')) define('MBF_HTTP_TRUSTED_HOSTS', ['mybusfinder.fr']);

    function mbf_http_public_ip(string $ip): bool
    {
        if (preg_match('/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i', $ip, $mapped)) $ip = $mapped[1];
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) return false;
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
            $long = ip2long($ip);
            foreach ([['100.64.0.0', 10], ['192.0.0.0', 24], ['192.0.2.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24],
                ['203.0.113.0', 24], ['224.0.0.0', 3]] as [$network, $bits]) {
                $mask = -1 << (32 - $bits);
                if (($long & $mask) === (ip2long($network) & $mask)) return false;
            }
            return true;
        }
        $lower = strtolower($ip);
        return !preg_match('/^(?:fe[89ab]|ff|2001:db8|64:ff9b|100::)/', $lower) && $lower !== '::';
    }

    // Parses and checks a URL; returns [scheme, host, port, path+query] or throws.
    function mbf_http_parse(string $url): array
    {
        if (strlen($url) > 2048 || preg_match('/[\s\\\\]/', $url)) throw new RuntimeException('URL invalide');
        $parts = parse_url($url);
        if (!is_array($parts) || strtolower($parts['scheme'] ?? '') !== 'https' || empty($parts['host']) ||
            isset($parts['user']) || isset($parts['pass'])) throw new RuntimeException('URL refusée');
        $host = strtolower(trim($parts['host'], '[]'));
        $port = (int)($parts['port'] ?? 443);
        if (!in_array($port, [443, 8443], true)) throw new RuntimeException('Port refusé');
        if (!filter_var($host, FILTER_VALIDATE_IP) && (!preg_match('/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/', $host) ||
            preg_match('/\.(?:localhost|local|localdomain|internal|lan|home|corp|arpa|test|invalid|onion)$/', $host))) {
            throw new RuntimeException('Hôte refusé');
        }
        $target = ($parts['path'] ?? '/') . (isset($parts['query']) ? '?' . $parts['query'] : '');
        return [$host, $port, $target === '' ? '/' : $target];
    }

    function mbf_http_resolve(string $host): string
    {
        $trusted = in_array($host, MBF_HTTP_TRUSTED_HOSTS, true);
        if (filter_var($host, FILTER_VALIDATE_IP)) {
            if (!$trusted && !mbf_http_public_ip($host)) throw new RuntimeException('Adresse non publique refusée');
            return $host;
        }
        $addresses = @gethostbynamel($host) ?: [];
        if (function_exists('dns_get_record')) {
            foreach ((@dns_get_record($host, DNS_AAAA) ?: []) as $record) if (!empty($record['ipv6'])) $addresses[] = $record['ipv6'];
        }
        if (!$addresses) throw new RuntimeException('Résolution DNS impossible');
        // Every answer must be public: a mixed answer is how rebinding attacks start.
        if (!$trusted) foreach ($addresses as $address) {
            if (!mbf_http_public_ip($address)) throw new RuntimeException('Adresse non publique refusée');
        }
        return $addresses[0];
    }

    function mbf_http_location(string $base, string $location): string
    {
        if (preg_match('#^https?://#i', $location)) return $location;
        $parts = parse_url($base);
        $origin = 'https://' . $parts['host'] . (isset($parts['port']) ? ':' . $parts['port'] : '');
        if (str_starts_with($location, '//')) return 'https:' . $location;
        if (str_starts_with($location, '/')) return $origin . $location;
        $path = $parts['path'] ?? '/';
        return $origin . substr($path, 0, strrpos($path, '/') + 1) . $location;
    }

    /**
     * Options: maxBytes (default 16 Mio), timeout (s, default 10), connectTimeout (s, default 5), headers (list of
     * "Name: value"), file (path receiving the body), write (callable receiving chunks), maxRedirects (5).
     * Returns ['status' => int, 'headers' => [lowercase name => value], 'body' => ?string, 'size' => int, 'url' => final URL].
     * Statuses other than 2xx/304 are returned, not thrown; transport and policy failures throw RuntimeException.
     */
    function mbf_http_fetch(string $url, array $options = []): array
    {
        $maxBytes = (int)($options['maxBytes'] ?? 16 * 1048576);
        $timeout = (int)($options['timeout'] ?? 10);
        $connectTimeout = (int)($options['connectTimeout'] ?? 5);
        $headers = array_values(array_filter((array)($options['headers'] ?? []), fn($h) => is_string($h) && !preg_match('/[\r\n]/', $h)));
        $deadline = microtime(true) + $timeout;
        for ($hop = 0; $hop <= (int)($options['maxRedirects'] ?? 5); $hop++) {
            [$host, $port, $target] = mbf_http_parse($url);
            $ip = mbf_http_resolve($host);
            $remaining = max(1, (int)ceil($deadline - microtime(true)));
            $result = function_exists('curl_init')
                ? mbf_http_curl($url, $host, $port, $ip, $headers, $maxBytes, $remaining, $connectTimeout, $options)
                : mbf_http_stream($url, $host, $port, $target, $ip, $headers, $maxBytes, $remaining, $options);
            if (in_array($result['status'], [301, 302, 303, 307, 308], true) && isset($result['headers']['location'])) {
                $url = mbf_http_location($url, $result['headers']['location']);
                continue;
            }
            $result['url'] = $url;
            return $result;
        }
        throw new RuntimeException('Trop de redirections');
    }

    function mbf_http_sink(array $options, int $maxBytes, int &$size, ?string &$body)
    {
        $file = isset($options['file']) ? fopen($options['file'], 'wb') : null;
        if (isset($options['file']) && !$file) throw new RuntimeException('Fichier de destination inaccessible');
        $write = $options['write'] ?? null;
        return [function (string $chunk) use (&$size, &$body, $file, $write, $maxBytes): bool {
            $size += strlen($chunk);
            if ($size > $maxBytes) return false;
            if ($file) return fwrite($file, $chunk) === strlen($chunk);
            if ($write) { $write($chunk); return true; }
            $body .= $chunk;
            return true;
        }, $file];
    }

    function mbf_http_curl(string $url, string $host, int $port, string $ip, array $headers, int $maxBytes, int $timeout, int $connectTimeout, array $options): array
    {
        $size = 0;
        $body = isset($options['file']) || isset($options['write']) ? null : '';
        $status = 0;
        $responseHeaders = [];
        $started = false;
        [$sink, $file] = mbf_http_sink($options, $maxBytes, $size, $body);
        $handle = curl_init($url);
        curl_setopt_array($handle, [
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_RESOLVE => [$host . ':' . $port . ':' . (str_contains($ip, ':') ? '[' . $ip . ']' : $ip)],
            CURLOPT_CONNECTTIMEOUT => $connectTimeout, CURLOPT_TIMEOUT => $timeout, CURLOPT_HTTPHEADER => $headers,
            CURLOPT_ENCODING => '', CURLOPT_USERAGENT => 'MyBusFinder/1.0 (+https://mybusfinder.fr)',
            CURLOPT_HEADERFUNCTION => function ($handle, $line) use (&$status, &$responseHeaders) {
                if (preg_match('#^HTTP/\S+\s+(\d{3})#', $line, $match)) { $status = (int)$match[1]; $responseHeaders = []; }
                elseif (str_contains($line, ':')) {
                    [$name, $value] = explode(':', $line, 2);
                    $responseHeaders[strtolower(trim($name))] = trim($value);
                }
                return strlen($line);
            },
            CURLOPT_WRITEFUNCTION => function ($handle, $chunk) use ($sink, &$status) {
                // Redirect and error bodies are discarded; only the final 2xx body reaches the sink.
                if ($status < 200 || $status >= 300) return strlen($chunk);
                return $sink($chunk) ? strlen($chunk) : 0;
            }
        ]);
        $ok = curl_exec($handle);
        $error = curl_error($handle);
        curl_close($handle);
        if ($file) fclose($file);
        if ($size > $maxBytes) throw new RuntimeException('Réponse trop volumineuse');
        if ($ok === false) throw new RuntimeException('Téléchargement impossible : ' . $error);
        return ['status' => $status, 'headers' => $responseHeaders, 'body' => $body, 'size' => $size];
    }

    // Without cURL: the IP is used as the connection target and the host name is kept for TLS (SNI and
    // certificate verification) and for the Host header.
    function mbf_http_stream(string $url, string $host, int $port, string $target, string $ip, array $headers, int $maxBytes, int $timeout, array $options): array
    {
        $address = (str_contains($ip, ':') ? '[' . $ip . ']' : $ip) . ':' . $port;
        $context = stream_context_create([
            'http' => ['method' => 'GET', 'timeout' => $timeout, 'follow_location' => 0, 'ignore_errors' => true,
                'header' => array_merge(['Host: ' . $host . ($port !== 443 ? ':' . $port : ''), 'User-Agent: MyBusFinder/1.0 (+https://mybusfinder.fr)',
                    'Connection: close'], $headers)],
            'ssl' => ['peer_name' => $host, 'SNI_enabled' => true, 'verify_peer' => true, 'verify_peer_name' => true]
        ]);
        $source = @fopen('https://' . $address . $target, 'rb', false, $context);
        if (!$source) throw new RuntimeException('Téléchargement impossible');
        $status = 0;
        $responseHeaders = [];
        foreach (stream_get_meta_data($source)['wrapper_data'] ?? [] as $line) {
            if (preg_match('#^HTTP/\S+\s+(\d{3})#', $line, $match)) { $status = (int)$match[1]; $responseHeaders = []; }
            elseif (str_contains($line, ':')) {
                [$name, $value] = explode(':', $line, 2);
                $responseHeaders[strtolower(trim($name))] = trim($value);
            }
        }
        $size = 0;
        $body = isset($options['file']) || isset($options['write']) ? null : '';
        [$sink, $file] = mbf_http_sink($options, $maxBytes, $size, $body);
        try {
            if ($status >= 200 && $status < 300) {
                while (!feof($source)) {
                    $chunk = fread($source, 65536);
                    if ($chunk === false) throw new RuntimeException('Lecture interrompue');
                    if ($chunk !== '' && !$sink($chunk)) throw new RuntimeException('Réponse trop volumineuse');
                    if (stream_get_meta_data($source)['timed_out']) throw new RuntimeException('Délai dépassé');
                }
                if (($responseHeaders['content-encoding'] ?? '') === 'gzip' && $body !== null) {
                    $decoded = @gzdecode($body);
                    if ($decoded === false || strlen($decoded) > $maxBytes) throw new RuntimeException('Réponse compressée invalide');
                    $body = $decoded;
                    $size = strlen($body);
                }
            }
        } finally {
            fclose($source);
            if ($file) fclose($file);
        }
        return ['status' => $status, 'headers' => $responseHeaders, 'body' => $body, 'size' => $size];
    }
}
