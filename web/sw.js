// The server prepends the content-derived base and asset list. Only activate
// after the entire release is available, including the offline entry point.
const version = 'pilo-shell-' + base.split('/')[2]
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(version)
      await cache.addAll(files)
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim()
      for (const key of await caches.keys()) {
        if (key.startsWith('pilo-shell-') && key !== version) await caches.delete(key)
      }
    })(),
  )
})

async function page(request) {
  // Always try fresh HTML. On a failed connection the saved page references
  // only files from the last complete install, never individual stale scripts.
  if (self.navigator.onLine) {
    try {
      const response = await fetch(request, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      })
      if (response.ok) return response
    } catch {
      // The connection may have disappeared before the browser noticed.
    }
  }
  return (await caches.match(base + 'index.html', { cacheName: version })) || Response.error()
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== location.origin) return
  if (request.mode === 'navigate' && ['/', '/index.html'].includes(url.pathname)) {
    event.respondWith(page(request))
  } else if (files.includes(url.pathname)) {
    event.respondWith(
      caches.match(url.pathname, { cacheName: version }).then((hit) => hit || fetch(request)),
    )
  }
})
