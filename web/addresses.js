import { addressTile, cachedAddresses, tilePoint } from './travel-cache.js'
import { distance } from './projection.js'

const suffixes = {
  street: 'st',
  avenue: 'ave',
  road: 'rd',
  drive: 'dr',
  boulevard: 'blvd',
  lane: 'ln',
  court: 'ct',
  place: 'pl',
  circle: 'cir',
  terrace: 'ter',
  highway: 'hwy',
  parkway: 'pkwy',
  trail: 'trl',
  square: 'sq',
  north: 'n',
  south: 's',
  east: 'e',
  west: 'w',
  northwest: 'nw',
  northeast: 'ne',
  southwest: 'sw',
  southeast: 'se',
}
const tokens = (text) =>
  (text.toLowerCase().match(/[\p{L}\d]+/gu) || []).map((w) =>
    Object.hasOwn(suffixes, w) ? suffixes[w] : w,
  )

export function mergeResults(query, rows) {
  const number = query.match(/^\d+\S*(?=\s)/)?.[0]
  const seen = new Map()
  const rank = ([name, detail]) => {
    if (!number) return 0
    if (detail.startsWith('Estimated')) return 2
    if (name.split(' ')[0] === number) return 0
    if (detail.startsWith(number + ' ')) return 1
    return 3
  }
  const results = []
  for (const row of rows.sort((a, b) => rank(a) - rank(b))) {
    const key = tokens(row[0]).join(' ')
    const points = seen.get(key) || []
    if (points.some((p) => distance(p, row[2]) < 80)) continue
    points.push(row[2])
    seen.set(key, points)
    results.push(row)
  }
  return results
}

export async function addressSuggestions(query, current) {
  if (!/^\d+\S*\s+\S/.test(query) || query.length > 190) return []
  // Don't read every matching IndexedDB bucket for each intermediate keystroke.
  await new Promise((resolve) => setTimeout(resolve, 180))
  if (!current()) return []
  const terms = tokens(query)
  const saved = (await cachedAddresses(query).catch(() => [])).filter(([label, detail]) => {
    const words = tokens(label + ' ' + detail)
    return (
      terms[0] === words[0] &&
      terms.every((word, i) =>
        words.some((w) => (i === terms.length - 1 ? w.startsWith(word) : w === word)),
      )
    )
  })
  if (!navigator.onLine || saved.length >= 5) return saved
  if (!current()) return saved
  try {
    // Autocomplete stays on the Pilo server. Only submitted searches go upstream.
    const response = await fetch('/addresses/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(1600),
    })
    if (response.ok) return saved.concat(await response.json())
  } catch {
    /* A local match is still useful with a weak connection. */
  }
  return saved
}

const collection = (features) => ({ type: 'FeatureCollection', features })
function inside([x, y], ring) {
  let odd = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i],
      [c, d] = ring[j]
    if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) odd = !odd
  }
  return odd
}

function contains(point, polygon) {
  return inside(point, polygon[0]) && !polygon.slice(1).some((hole) => inside(point, hole))
}

// Render nearby address tiles only. MapLibre handles collisions with roads,
// POIs and existing OSM house numbers on its own symbol placement pass.
export class AddressLayer {
  tiles = new Map()
  constructor(map) {
    this.map = map
    map.on('moveend', () => this.refresh())
    map.on('idle', () => this.highlight())
  }
  install() {
    const map = this.map
    this.tiles.clear()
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
          if (this.tiles.has(key)) want.set(key, this.tiles.get(key))
          else {
            const item = { rows: [] }
            want.set(key, item)
            addressTile(x, y)
              .then((rows) => {
                if (this.tiles.get(key) !== item) return
                item.rows = rows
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
      const features = []
      // A downtown tile can have thousands of points. Send only a padded
      // viewport to the renderer and reuse it between small GPS movements.
      const view = this.map.getBounds()
      const dx = (view.getEast() - view.getWest()) / 2
      const dy = (view.getNorth() - view.getSouth()) / 2
      this.drawn = new window.maplibregl.LngLatBounds(
        [view.getWest() - dx, view.getSouth() - dy],
        [view.getEast() + dx, view.getNorth() + dy],
      )
      for (const { rows } of this.tiles.values())
        for (const [label, , point] of rows) {
          if (!this.drawn.contains(point)) continue
          features.push({
            type: 'Feature',
            properties: { housenumber: label.split(' ')[0] },
            geometry: { type: 'Point', coordinates: point },
          })
        }
      this.map.getSource('address-points')?.setData(collection(features))
    })
  }
  building(screen) {
    const point = this.map.unproject(screen).toArray()
    // A single vector feature can contain a whole block of separate houses.
    for (const { geometry } of this.map.queryRenderedFeatures(screen, { layers: ['buildings'] })) {
      const parts = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
      const coordinates = parts.find((part) => contains(point, part))
      if (coordinates) return { type: 'Polygon', coordinates }
    }
  }
  pick(x, y) {
    if (this.map.getZoom() < 16 || !this.map.getLayer('buildings')) return
    const point = this.map.unproject([x, y]).toArray()
    const building = this.building([x, y])
    const matches = []
    for (const { rows } of this.tiles.values())
      for (const row of rows) {
        const d = distance(row[2], point)
        if (d > 130) continue
        if (building ? contains(row[2], building.coordinates) : d < 9) matches.push([d, row])
      }
    return matches.sort((a, b) => a[0] - b[0]).map((pair) => pair[1])
  }
  highlight() {
    const source = this.map.getSource('arrival-building')
    if (!source) return
    const geometry =
      this.destination && this.map.getZoom() >= 16
        ? this.building(this.map.project(this.destination))
        : null
    const next = JSON.stringify(geometry ?? null)
    if (this.highlighted === next) return
    this.highlighted = next
    source.setData(collection(geometry ? [{ type: 'Feature', geometry, properties: {} }] : []))
  }
}
