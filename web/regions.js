export const regions = {
  atlanta: {
    name: 'Atlanta',
    bounds: [-84.46, 33.697, -84.313, 33.843],
    examples: [
      'Georgia Aquarium',
      'Piedmont Park',
      'Fox Theatre',
      'Atlanta Botanical Garden',
      'Ponce City Market',
    ],
  },
  decatur: {
    name: 'Decatur',
    bounds: [-84.331, 33.724, -84.24, 33.821],
    examples: [
      'Oakhurst Park',
      'Agnes Scott College',
      'East Lake Park',
      'Winnona Park Elementary School',
    ],
  },
  savannah: {
    name: 'Savannah',
    bounds: [-81.147, 32.024, -81.052, 32.101],
    examples: ['Forsyth Park', 'Ellis Square', 'Daffin Park', 'Wright Square'],
  },
}
export const region = localStorage.getItem('region') || 'atlanta'
export function inRegion(key, [x, y]) {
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
    if (previous && previous !== versions[key].hash) {
      await download(key, versions[key])
      updated = true
    }
  }
  return updated
}
export async function changeRegion(key) {
  await openPack(key)
  localStorage.setItem('region', key)
  history.replaceState(null, '', location.pathname)
  location.reload()
}
