import { addressTile, cachedAddresses, tilePoint } from './travel-cache.js'
import { contains, placeNumbers } from './footprints.js'
import { distance } from './projection.js'

let vocabulary
let suffixes = {}
let states = {}
async function loadVocabulary() {
  vocabulary ??= fetch('./address-terms.json')
    .then((r) => r.json())
    .then((data) => {
      suffixes = data.suffixes
      states = data.states
    })
    .catch(() => {
      vocabulary = null
    })
  await vocabulary
}

function queryWords(text) {
  const words = text
    .toLowerCase()
    .replace(/(\d{5})-\d{4}$/, '$1')
    .split(/[,\s]+/)
    .filter(Boolean)
  const end = words.length - Number(/^\d{5}$/.test(words.at(-1)))
  for (let n = 3; n >= 1; n--) {
    if (end < n + 2) continue
    const state = words.slice(end - n, end).join(' ')
    if (Object.hasOwn(states, state)) {
      words.splice(end - n, n, states[state])
      break
    }
  }
  return tokens(words.join(' '))
}

const tokens = (text) =>
  (text.toLowerCase().match(/[\p{L}\d]+/gu) || []).map((w) =>
    Object.hasOwn(suffixes, w) ? suffixes[w] : w,
  )

// The index stores one coordinate per building, independent of suite or unit.
export function streetQuery(text) {
  if (!/^\d+\S*\s/.test(text)) return text
  return text.replace(
    /(\S+\s+\S+.*?)\s*,?\s+(?:(?:apt|suite|unit|ste|apartment)\.?\s+#?\s*|#)\s*([a-z0-9-]+)(?=,|\s|$)/i,
    '$1',
  )
}

export function mergeResults(query, rows, near) {
  const number = query.match(/^\d+\S*(?=\s)/)?.[0]
  const seen = new Map()
  const rank = ([name, detail]) => {
    if (!number) return name.toLowerCase() === query.toLowerCase() ? 0 : 1
    if (detail.startsWith('Estimated')) return 2
    if (name.split(' ')[0] === number) return 0
    if (detail.startsWith(number + ' ')) return 1
    return 3
  }
  const results = []
  const proximity = (row) => (near ? distance(row[2], near) : 0)
  for (const row of rows.sort((a, b) => rank(a) - rank(b) || proximity(a) - proximity(b))) {
    if (number && rank(row) === 3 && /^\d+\S*\s/.test(row[0])) continue
    const key = tokens(row[0]).join(' ')
    const points = seen.get(key) || []
    if (points.some((p) => distance(p, row[2]) < 80)) continue
    points.push(row[2])
    seen.set(key, points)
    results.push(row)
  }
  return results
}

export async function addressSuggestions(query, current, near) {
  if (!/^\d+\S*\s+\S/.test(query) || query.length > 190) return []
  // Don't read every matching IndexedDB bucket for each intermediate keystroke.
  await new Promise((resolve) => setTimeout(resolve, 180))
  if (!current()) return []
  await loadVocabulary()
  const terms = queryWords(query)
  const saved = (await cachedAddresses(query).catch(() => [])).filter(([label, detail]) => {
    const words = tokens(label + ' ' + detail)
    return (
      terms[0] === words[0] &&
      terms.every((word, i) =>
        words.some((w) => (i === terms.length - 1 ? w.startsWith(word) : w === word)),
      )
    )
  })
  if (!navigator.onLine) return saved
  if (!current()) return saved
  try {
    // Autocomplete stays on the Pilo server. Only submitted searches go upstream.
    const response = await fetch('/addresses/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, near: near?.map((n) => Math.round(n * 100) / 100) }),
      signal: AbortSignal.timeout(1600),
    })
    if (response.ok) return saved.concat(await response.json())
  } catch {
    /* A local match is still useful with a weak connection. */
  }
  return saved
}

const collection = (features) => ({ type: 'FeatureCollection', features })
const numberText = ([name, detail]) =>
  (detail?.startsWith('Estimated') ? '~' : '') + name.split(' ')[0]
// Keep OSM-only numbers, but do not draw the same number again at a
// slightly different position. OSM labels alone have no routable street.
function addMapNumbers(items, numbers, bounds) {
  const known = new Map()
  function remember(number, point) {
    if (!known.has(number)) known.set(number, [])
    known.get(number).push(point)
  }
  for (const { row, point } of items) {
    const number = row[0].split(' ')[0]
    remember(number, point)
    remember(number, row[2])
  }
  for (const { geometry, properties } of numbers) {
    const number = String(properties.housenumber ?? '')
    if (!number) continue
    const points =
      geometry.type === 'Point'
        ? [geometry.coordinates]
        : geometry.type === 'MultiPoint'
          ? geometry.coordinates
          : []
    for (const point of points) {
      if (!bounds.contains(point) || known.get(number)?.some((p) => distance(point, p) < 16))
        continue
      remember(number, point)
      items.push({ row: [number], point })
    }
  }
}

export class AddressLayer {
  tiles = new Map()
  items = []
  constructor(map, redrawPins) {
    this.redrawPins = redrawPins
    this.map = map
    map.on('moveend', () => this.refresh())
    // Basemap tiles and address tiles can finish in either order. Ignore
    // events from our own GeoJSON updates to avoid a render loop.
    map.on('sourcedata', (event) => {
      if (
        ['streets', 'footprints'].includes(event.sourceId) &&
        (event.tile || event.sourceDataType === 'content') &&
        map.getZoom() >= 16
      )
        this.pendingBuildings = true
    })
    map.on('idle', () => {
      if (this.pendingBuildings) {
        this.pendingBuildings = false
        this.render()
      } else this.highlight()
    })
  }
  get displayDestination() {
    const dest = this.destination
    if (!dest || this.map.getZoom() < 16) return dest
    return (
      this.items.find(({ row }) => row[2][0] === dest[0] && row[2][1] === dest[1])?.point ?? dest
    )
  }
  install() {
    const map = this.map
    this.tiles.clear()
    this.items = []
    this.drawn = null
    this.highlighted = null
    map.addSource('address-points', { type: 'geojson', data: collection([]) })
    map.addSource('arrival-building', { type: 'geojson', data: collection([]) })
    map.addLayer(
      {
        id: 'arrival-fill',
        source: 'arrival-building',
        type: 'fill',
        minzoom: 16,
        paint: { 'fill-color': '#fe7159', 'fill-opacity': 0.48, 'fill-outline-color': '#d3422d' },
      },
      'numbers',
    )
    const { layout, paint } = map.getStyle().layers.find((l) => l.id === 'numbers')
    map.addLayer(
      {
        id: 'address-labels',
        type: 'symbol',
        source: 'address-points',
        minzoom: 16,
        layout,
        paint,
      },
      'sites',
    )
    map.setLayoutProperty('numbers', 'visibility', 'none')
    this.refresh()
  }
  refresh() {
    const map = this.map
    if (!map.getSource('address-points')) return
    const want = new Map()
    if (map.getZoom() >= 16) {
      const bounds = map.getBounds()
      const [west, north] = tilePoint(bounds.getNorthWest().toArray())
      const [east, south] = tilePoint(bounds.getSouthEast().toArray())
      for (let x = Math.floor(west); x <= east; x++)
        for (let y = Math.floor(north); y <= south; y++) {
          const key = x + '/' + y
          const prior = this.tiles.get(key)
          if (prior && (!prior.retry || prior.retry > Date.now())) want.set(key, prior)
          else {
            const item = { rows: [] }
            want.set(key, item)
            addressTile(x, y)
              .then((rows) => {
                if (this.tiles.get(key) !== item) return
                item.rows = rows
                if (!rows.length) item.retry = Date.now() + 3600000
                this.render()
              })
              .catch(() => {
                if (this.tiles.get(key) === item) this.tiles.delete(key)
              })
          }
        }
    }
    const removed = [...this.tiles.keys()].some((key) => !want.has(key))
    this.tiles = want
    const bounds = map.getBounds()
    if (
      removed ||
      (want.size &&
        (!this.drawn ||
          !this.drawn.contains(bounds.getSouthWest()) ||
          !this.drawn.contains(bounds.getNorthEast())))
    )
      this.render()
  }
  render() {
    cancelAnimationFrame(this.frame)
    this.frame = requestAnimationFrame(() => {
      const map = this.map
      const source = map.getSource('address-points')
      if (!source) return
      const rows = []
      // A downtown tile can have thousands of points. Send only a padded
      // viewport to the renderer and reuse it between small GPS movements.
      const view = this.map.getBounds()
      const dx = (view.getEast() - view.getWest()) / 2
      const dy = (view.getNorth() - view.getSouth()) / 2
      this.drawn = new window.maplibregl.LngLatBounds(
        [view.getWest() - dx, view.getSouth() - dy],
        [view.getEast() + dx, view.getNorth() + dy],
      )
      for (const tile of this.tiles.values())
        for (const row of tile.rows) if (this.drawn.contains(row[2])) rows.push(row)
      const before = this.displayDestination
      const width = map.getCanvas().clientWidth,
        height = map.getCanvas().clientHeight
      const buildings = rows.length
        ? map.queryRenderedFeatures(
            [
              [-width / 2, -height / 2],
              [width * 1.5, height * 1.5],
            ],
            { layers: ['buildings', 'extra-buildings'] },
          )
        : []
      this.items = placeNumbers(rows, buildings, map.getCenter().toArray())
      if (before && distance(before, this.displayDestination) > 0.1) this.redrawPins()
      const labels = this.items.slice()
      if (map.getZoom() >= 16)
        addMapNumbers(
          labels,
          map.querySourceFeatures('streets', { sourceLayer: 'housenumber' }),
          this.drawn,
        )
      source.setData(
        collection(
          labels.map(({ row, point }, index) => ({
            type: 'Feature',
            properties: { housenumber: numberText(row), index },
            geometry: { type: 'Point', coordinates: point },
          })),
        ),
      )
    })
  }
  building(screen) {
    const point = this.map.unproject(screen).toArray()
    // A single vector feature can contain a whole block of separate houses.
    for (const { geometry } of this.map.queryRenderedFeatures(screen, {
      layers: ['buildings', 'extra-buildings'],
    })) {
      const parts = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
      const coordinates = parts.find((part) => contains(point, part))
      if (coordinates) return { type: 'Polygon', coordinates }
    }
  }
  pick(x, y) {
    if (this.map.getZoom() < 16 || !this.map.getLayer('buildings')) return
    const [symbol] = this.map.queryRenderedFeatures([x, y], { layers: ['address-labels'] })
    const direct = symbol && this.items[symbol.properties.index]
    const point = this.map.unproject([x, y]).toArray()
    if (
      direct &&
      numberText(direct.row) === symbol.properties.housenumber &&
      distance(direct.point, point) < 20
    )
      return [direct.row]
    const building = this.building([x, y])
    const matches = []
    for (const item of this.items) {
      const d = distance(item.point, point)
      if (d > 130) continue
      if (building ? contains(item.point, building.coordinates) : d < 9) matches.push([d, item.row])
    }
    return matches.sort((a, b) => a[0] - b[0]).map((pair) => pair[1])
  }
  highlight() {
    const source = this.map.getSource('arrival-building')
    if (!source) return
    const geometry =
      this.destination && this.map.getZoom() >= 16
        ? this.building(this.map.project(this.displayDestination))
        : null
    const next = JSON.stringify(geometry ?? null)
    if (this.highlighted === next) return
    this.highlighted = next
    source.setData(collection(geometry ? [{ type: 'Feature', geometry, properties: {} }] : []))
  }
}
