const OFFLINE_CACHE = 'offline-only-v2';
const OFFLINE_PAGE = 'offline.html';

self.addEventListener('install', event => {
  self.skipWaiting();
  
  event.waitUntil(
    caches.open(OFFLINE_CACHE).then(cache => {
      return cache.add(new Request(OFFLINE_PAGE, { cache: 'no-cache' }));
    })
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keyList => {
      return Promise.all(keyList.map(key => {
        if (key.startsWith('offline-only-') && key !== OFFLINE_CACHE) {
          return caches.delete(key);
        }
      }));
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.url.includes('/api/') || 
      !event.request.url.startsWith(self.location.origin)) {
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request, { cache: 'no-store' })
        .catch(() => {
          return caches.match(OFFLINE_PAGE);
        })
    );
  } else {
    const { pathname, searchParams } = new URL(event.request.url);
    const staticFile = /\.(?:js|css|proto|png|jpe?g|webp|avif|svg|woff2?|ttf|ico)$/i.test(pathname)
      || pathname.endsWith('.mbf') || pathname.endsWith('/networks/pack.php') || pathname.endsWith('/networks/coverage.php')
      || /\/locales\/[a-z-]+\.json$/i.test(pathname);
    const staticGtfs = pathname.endsWith('/proxy_gtfs.php')
      && ['core', 'routes', 'stops', 'route', 'trip_index'].includes(searchParams.get('action'));
    const staticGeometry = pathname.endsWith('/proxy_geojson.php');
    const useHttpCache = event.request.method === 'GET' && (staticFile || staticGtfs || staticGeometry);
    event.respondWith(
      fetch(event.request, useHttpCache ? undefined : { cache: 'no-store' })
        .catch(() => {
          return new Response('', {
            status: 503,
            statusText: 'Service temporairement indisponible'
          });
        })
    );
  }
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});