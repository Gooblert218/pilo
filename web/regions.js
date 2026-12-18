export const regions = JSON.parse(localStorage.getItem('catalog') || '{}')
export const region = localStorage.getItem('region') || 'atlanta'
export async function loadCatalog() {
  try {
    const response = await fetch('/versions', {
      cache: 'no-store',
      signal: AbortSignal.timeout(3500),
    })
    if (!response.ok) throw Error()
    const catalog = await response.json()
    for (const [key, value] of Object.entries(catalog)) {
      if (value.info) regions[key] = { ...value.info, size: value.size }
    }
    localStorage.setItem('catalog', JSON.stringify(regions))
  } catch {
    if (!Object.keys(regions).length) throw Error('Connect to Pilo for the first map download.')
  }
}
export function inRegion(key, [x, y]) {
  if (key === 'usa')
    return (
      (x >= -125.5 && x <= -66 && y >= 24 && y <= 49.6) ||
      ((x <= -129 || x >= 170) && Math.abs(x) <= 180 && y >= 50 && y <= 72) ||
      (x >= -161 && x <= -154 && y >= 18 && y <= 23)
    )
  const [west, south, east, north] = regions[key].bounds
  return x >= west && x <= east && y >= south && y <= north
}

export function center(key) {
  const [a, b, c, d] = regions[key].bounds
  return [(a + c) / 2, (b + d) / 2]
}
const storage = 'pilo-maps-v1'
const path = (key) => '/packs/' + key
const cache = () => caches.open(storage)
export async function saved(key) {
  const entry = await (await cache()).match(path(key))
  return entry?.headers.get('X-Map-Version')
}
export const goodConnection = () =>
  navigator.onLine &&
  !navigator.connection?.saveData &&
  !['slow-2g', '2g'].includes(navigator.connection?.effectiveType)

async function download(key, version) {
  const response = await fetch(path(key), { cache: 'no-store' })
  if (!response.ok) throw Error('Map download failed.')
  const bytes = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hash = Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('')
  if (hash !== version.hash || bytes.byteLength !== version.size)
    throw Error('Map changed during download. Try again.')
  // A failed download never replaces a working offline pack.
  await (await cache()).put(path(key), new Response(bytes, { headers: { 'X-Map-Version': hash } }))
  return bytes
}
export async function openPack(key) {
  const existing = await (await cache()).match(path(key))
  if (existing) return existing.arrayBuffer()
  const versions = await (await fetch('/versions', { cache: 'no-store' })).json()
  return download(key, versions[key])
}
export async function updatePacks() {
  if (!goodConnection() || localStorage.getItem('autoUpdates') === 'off') return
  const versions = await (await fetch('/versions', { cache: 'no-store' })).json()
  let updated = false
  for (const key of Object.keys(regions)) {
    const previous = await saved(key)
    if (previous && versions[key] && previous !== versions[key].hash) {
      await download(key, versions[key])
      updated = true
    }
  }
  return updated
}
export async function changeRegion(key) {
  if (key !== 'usa') {
    await openPack(key)
    localStorage.removeItem('usOnline')
  }
  localStorage.setItem('region', key)
  history.replaceState(null, '', location.pathname)
  location.reload()
}
