// Persistent route history and road tiles stay on this device. Keep the small
// eviction index separate so pruning never loads every vector tile into RAM.
import { distance } from './projection.js'

const DAY = 86400000
const MAX_BYTES = 120_000_000
const MAX_TRIPS = 12
const MAX_DOWNLOAD = 46_000_000
const MAX_TILES = 2900
let database,
  generation = 0,
  run = 0,
  active,
  writes = 0
const pending = new Map()
const recent = new Set()
let knownStops
export async function stopSuggestions(query) {
  // Never decode twelve large routes on each keystroke.
  knownStops ??= trips().then((rows) => rows.flatMap((t) => t.stops))
  return (await knownStops).filter(
    (p) => p[0] !== 'My location' && p[0].toLowerCase().includes(query.toLowerCase()),
  )
}

function open() {
  return (database ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('pilo-travel', 1)
    req.onupgradeneeded = () => {
      for (const name of ['data', 'index', 'trips']) req.result.createObjectStore(name)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))
}
async function transaction(names, access, fn) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, access)
    const result = fn(...names.map((name) => tx.objectStore(name)))
    tx.oncomplete = () => resolve(result?.result)
    tx.onabort = () => reject(tx.error)
  })
}
const read = (name, key) => transaction([name], 'readonly', (s) => s.get(key))
const all = (name) => transaction([name], 'readonly', (s) => s.getAll())
const put = (name, value) => transaction([name], 'readwrite', (s) => s.put(value, value.key))

// A new route always gets a slot. Older frequent trips outrank one-off
// previews, with a two-week half-life so retired commutes eventually expire.
function score(t) {
  return (1 + Math.min(20, t.uses)) * 2 ** ((t.used - Date.now()) / (14 * DAY))
}
export async function trips() {
  const rows = await all('trips')
  return rows.sort((a, b) => score(b) - score(a))
}
export async function matching(stops, mode) {
  return (await trips()).find(
    (t) =>
      t.mode === mode &&
      t.stops.length === stops.length &&
      stops.every((s, i) => distance(t.stops[i][2], s[2]) < (i === 0 ? 40 : 5)),
  )
}
export async function clearHistory() {
  run++
  generation++
  active = null
  knownStops = null
  recent.clear()
  pending.clear()
  await transaction(['trips', 'index', 'data'], 'readwrite', (...stores) =>
    stores.forEach((s) => s.clear()),
  )
}
async function prune() {
  const [items, history] = await Promise.all([all('index'), trips()])
  const ranked = new Set([active, ...history.map((t) => t.key)].filter(Boolean))
  const keep = new Set([...ranked].slice(0, MAX_TRIPS))
  const protectedBy = new Map()
  for (const t of history)
    if (keep.has(t.key)) {
      const rank = t.key === active ? Infinity : score(t)
      for (const key of t.assets) protectedBy.set(key, Math.max(rank, protectedBy.get(key) || 0))
    }
  const rank = (item) => protectedBy.get(item.key) || 0
  items.sort((a, b) => rank(b) - rank(a) || b.used - a.used)
  let bytes = 0
  const removed = items.filter((item) => (bytes += item.size) > MAX_BYTES)
  await transaction(['trips', 'index', 'data'], 'readwrite', (routes, index, data) => {
    for (const t of history) if (!keep.has(t.key)) routes.delete(t.key)
    for (const { key, prefixes } of removed) {
      index.delete(key)
      data.delete(key)
      for (const prefix of prefixes || []) data.delete([prefix, key])
    }
  })
}
export async function inventory() {
  const items = await all('index')
  const keys = new Set(items.map((i) => i.key))
  return {
    bytes: items.reduce((n, i) => n + i.size, 0),
    rows: (await trips()).map((t) => ({
      ...t,
      ready: t.complete && t.assets.every((k) => keys.has(k)),
    })),
  }
}

async function resource(key, epoch) {
  const hit = await read('data', key).catch(() => null)
  if (hit && (!navigator.onLine || Date.now() - hit.saved < 14 * DAY)) {
    if (Date.now() - hit.saved > DAY && !recent.has(key)) {
      recent.add(key)
      if (epoch === generation && localStorage.getItem('saveTrips') !== 'off')
        put('index', { key, size: hit.bytes.byteLength, used: Date.now() }).catch(() => {})
    }
    return { bytes: hit.bytes, saved: true, download: 0 }
  }
  let bytes
  try {
    if (!navigator.onLine) throw Error('Offline')
    const response = await fetch('/' + key, { signal: AbortSignal.timeout(14000) })
    if (!response.ok) throw Error('Map data unavailable')
    bytes = await response.arrayBuffer()
  } catch (error) {
    if (hit) return { bytes: hit.bytes, saved: true, download: 0 }
    throw error
  }
  let saved = false
  if (epoch === generation && localStorage.getItem('saveTrips') !== 'off') {
    const now = Date.now()
    try {
      await transaction(['index', 'data'], 'readwrite', (index, data) => {
        index.put({ key, size: bytes.byteLength, used: now }, key)
        data.put({ bytes, saved: now }, key)
      })
      saved = true
      if (++writes % 32 === 0) prune().catch(() => {})
    } catch {
      /* Quota or private browsing. Keep rendering the live map. */
    }
  }
  return { bytes, saved, download: bytes.byteLength }
}
// A tile is stored in small house-number buckets. The same records support
// both offline search and map drawing without a second copy or a DB upgrade.
const prefixOf = (text) => text.toLowerCase().split(/\s/)[0].slice(0, 2)
export async function cachedAddresses(query) {
  if (!/^\d+\S*\s/.test(query)) return []
  const prefix = prefixOf(query)
  const range = IDBKeyRange.bound([prefix], [prefix, []])
  return (await transaction(['data'], 'readonly', (s) => s.getAll(range))).flat()
}

async function addressResource(key, epoch) {
  const meta = await read('index', key).catch(() => null)
  async function cached() {
    const rows = await Promise.all(meta.prefixes.map((p) => read('data', [p, key])))
    if (rows.some((r) => !r)) throw Error('Address tile evicted')
    return { rows: rows.flat(), saved: true, download: 0 }
  }
  // Legacy tiles could be empty even for populated neighborhoods. Recheck
  // those immediately after upgrading, then retry empty results hourly.
  const lifetime = meta?.prefixes.length ? 14 * DAY : DAY / 24
  if (meta && (!navigator.onLine || (meta.version === 2 && Date.now() - meta.used < lifetime)))
    return cached()
  let rows
  try {
    if (!navigator.onLine) throw Error('Offline')
    const signal = AbortSignal.timeout(14000)
    let result = await fetch('/' + key, { signal })
    // Concurrent first loads can hit a briefly busy index. Prefer an existing
    // device copy, otherwise retry once within the same download deadline.
    if (!meta && result.status === 503) {
      await new Promise((resolve) => setTimeout(resolve, 300))
      result = await fetch('/' + key, { signal })
    }
    if (!result.ok) throw Error('No address data')
    rows = await result.json()
  } catch (error) {
    if (meta) return cached()
    throw error
  }
  // Charge the uncompressed size against both the trip and storage budgets.
  const size = Math.max(128, new TextEncoder().encode(JSON.stringify(rows)).length)
  let saved = false
  if (epoch === generation && localStorage.getItem('saveTrips') !== 'off') {
    const groups = new Map()
    for (const row of rows) {
      const p = prefixOf(row[0])
      if (!groups.has(p)) groups.set(p, [])
      groups.get(p).push(row)
    }
    try {
      await transaction(['index', 'data'], 'readwrite', (index, data) => {
        for (const p of meta?.prefixes || []) data.delete([p, key])
        for (const [p, bucket] of groups) data.put(bucket, [p, key])
        index.put({ key, size, version: 2, used: Date.now(), prefixes: [...groups.keys()] }, key)
      })
      saved = true
      if (++writes % 32 === 0) prune().catch(() => {})
    } catch {
      /* Render live addresses when storage is unavailable. */
    }
  }
  return { rows, saved, download: size }
}
export function addressTile(x, y) {
  return load('addresses/' + x + '/' + y).then((r) => r.rows)
}
function load(key) {
  if (!pending.has(key)) {
    const fetcher = key.startsWith('addresses/') ? addressResource : resource
    const job = fetcher(key, generation).finally(() => {
      if (pending.get(key) === job) pending.delete(key)
    })
    pending.set(key, job)
  }
  return pending.get(key)
}
export async function mapResource({ url }) {
  const key = url.slice('pilo://'.length).split('?')[0]
  if (!/^(tiles\/(?:\d+|buildings|limits)\/\d+\/\d+|glyphs\/\d+-\d+)$/.test(key))
    throw Error('Invalid map request')
  // MapLibre transfers this buffer to a worker. A concurrent reader needs its own copy.
  return { data: (await load(key)).bytes.slice(0) }
}

export function tilePoint([lon, lat]) {
  return [
    ((lon + 180) / 360) * 16384,
    (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) * 8192,
  ]
}

// OpenMapTiles contains all street detail at zoom 14. Subdivide long edges
// in tile space, padding each sample for the screen around the car.
export function corridor(line) {
  const keys = new Set(['glyphs/0-255', 'glyphs/8192-8447'])
  let prev
  for (const [lon, lat] of line) {
    const [x, y] = tilePoint([lon, lat])
    prev ??= [x, y]
    const dx = x - prev[0],
      dy = y - prev[1]
    const count = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 8))
    const margin = 0.07 + 420 / (2446 * Math.cos((lat * Math.PI) / 180))
    for (let j = 1; j <= count; j++) {
      const a = prev[0] + (dx * j) / count,
        b = prev[1] + (dy * j) / count
      for (let i = Math.floor(a - margin); i <= a + margin; i++) {
        for (let k = Math.floor(b - margin); k <= b + margin; k++) {
          keys.add('tiles/14/' + ((i + 16384) % 16384) + '/' + k)
          if (keys.size > MAX_TILES) return { keys: [...keys].slice(0, MAX_TILES), limited: true }
        }
      }
    }
    prev = [x, y]
  }
  // Also retain a compact overview for long routes. It is lower priority
  // than every street-level tile along the actual drive.
  if (keys.size > 18) {
    for (const key of keys) {
      const [, z, x, y] = key.split('/')
      if (z !== '14') continue
      keys.add('tiles/11/' + Math.floor(x / 8) + '/' + Math.floor(y / 8))
      if (keys.size > MAX_TILES) return { keys: [...keys].slice(0, MAX_TILES), limited: true }
    }
  }
  return { keys: [...keys], limited: false }
}

export function pauseSaving() {
  run++
}
export async function saveTrip(stops, mode, route, local, started, update) {
  const id = ++run
  if (localStorage.getItem('saveTrips') === 'off') {
    update('')
    return
  }
  try {
    const old = await matching(stops, mode)
    if (run !== id) return
    const key = old?.key ?? crypto.randomUUID()
    active = key
    if (old && stops[0][0] === 'My location' && old.stops[0][0] !== 'My location') {
      stops = [[old.stops[0][0], old.stops[0][1], stops[0][2]], ...stops.slice(1)]
    }
    const record = {
      key,
      stops,
      mode,
      route,
      local,
      used: Date.now(),
      uses: (old?.uses || 0) + (started ? 1 : 0),
      assets: [],
      complete: false,
    }
    const corridorMap = corridor(route.line)
    const keys = corridorMap.keys
    // Roads and guidance take priority on long routes. Fetch addresses at
    // both endpoints before the rest of the strip.
    const addresses = new Set()
    for (const stop of stops) {
      const [x, y] = tilePoint(stop[2]).map(Math.floor)
      addresses.add('addresses/' + x + '/' + y)
    }
    for (const path of keys)
      if (path.startsWith('tiles/14/')) addresses.add(path.replace('tiles/14/', 'addresses/'))
    const footprints = [...addresses].map((key) => key.replace('addresses/', 'tiles/buildings/'))
    const limited =
      corridorMap.limited || addresses.size + footprints.length + keys.length > MAX_TILES
    keys.push(...[...addresses, ...footprints].slice(0, MAX_TILES - keys.length))
    record.assets = keys
    record.complete =
      !!old?.complete &&
      !limited &&
      old.assets.length === keys.length &&
      keys.every((k, i) => k === old.assets[i])
    await put('trips', record)
    knownStops = null
    if (run !== id) return
    update('Saving map…')
    let downloaded = 0,
      done = 0,
      next = 0,
      failed = 0
    async function download() {
      while (run === id && next < keys.length && downloaded < MAX_DOWNLOAD && failed < 4) {
        const key = keys[next++]
        try {
          const part = await load(key)
          downloaded += part.download
          if (part.saved) done++
          else failed++
        } catch {
          failed++
        }
        if (id === run && done % 4 === 0)
          update('Saving map · ' + Math.floor((100 * done) / keys.length) + '%')
      }
    }
    await Promise.all([download(), download()])
    if (run !== id) return
    record.complete = !limited && done === keys.length
    await put('trips', record)
    await prune()
    knownStops = null
    if (run === id) {
      if (record.complete) update('Map saved offline')
      else if (failed) update('Route saved · Partial map', true)
      else update('Partial map · Download limit')
    }
    // Optional limits come last. A missing road attribute must not downgrade
    // an otherwise complete offline trip or compete with street downloads.
    if (mode === 'car' && record.complete) {
      let count = keys.length
      for (const key of addresses) {
        if (id !== run || ++count > MAX_TILES || downloaded >= MAX_DOWNLOAD || !navigator.onLine)
          break
        const part = await load(key.replace('addresses/', 'tiles/limits/')).catch(() => null)
        if (!part) break
        downloaded += part.download
      }
    }
  } catch {
    if (id === run) update('Can’t save offline · Check storage')
  }
}
