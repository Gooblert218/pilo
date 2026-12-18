// Cache only the application shell. Packs use a separate, hash-checked store.
// POSTs (including accounts and reports) never enter this cache.
const version = 'pilo-shell-4'
const files = [
  '/',
  '/app.js',
  '/index.html',
  '/style.css',
  '/map.js',
  '/national.js',
  '/overlay.js',
  '/vendor/maplibre-gl.js',
  '/vendor/maplibre-gl.css',
  '/map-worker.js',
  '/projection.js',
  '/planner-worker.js',
  '/planner.wasm',
  '/trip.js',
  '/regions.js',
  '/community.js',
  '/guidance.js',
  '/icons.svg',
  '/mark.svg',
  '/dm-sans.woff2',
  '/icon.png',
  '/app.webmanifest',
]
self.addEventListener('install', (event) =>
  event.waitUntil(caches.open(version).then((cache) => cache.addAll(files))),
)
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith('pilo-shell-') && key !== version) await caches.delete(key)
      await self.clients.claim()
    })(),
  ),
)
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (
    event.request.method !== 'GET' ||
    url.origin !== location.origin ||
    !files.includes(url.pathname)
  )
    return
  event.respondWith(
    (async () => {
      const cache = await caches.open(version)
      try {
        const response = await fetch(event.request)
        if (response.ok) return response
      } catch {}
      return (await cache.match(url.pathname)) || Response.error()
    })(),
  )
})
