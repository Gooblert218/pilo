import { mapResource } from './travel-cache.js'
import { AddressLayer } from './addresses.js'
import { MapOverlay } from './overlay.js'
import { unproject } from './projection.js'
import { mapPalette } from './appearance.js'
import { installPlaces, placeAt } from './places.js'

const responses = new Map()
let lastRoute
export async function online(body) {
  const key = JSON.stringify(body)
  if (lastRoute?.key === key) return lastRoute.result
  if (responses.has(key)) return responses.get(key)
  const response = await fetch('/national', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: key,
    signal: AbortSignal.timeout(52000),
  })
  if (!response.ok) throw new Error(await response.text())
  const result = await response.json()
  if (body.action === 'route') {
    lastRoute = { key, result }
    return result
  }
  // Numbered results can change as new address tiles arrive.
  if (result.length && !/^\d/.test(body.query)) {
    if (responses.size >= 10) responses.delete(responses.keys().next().value)
    responses.set(key, result)
  }
  return result
}

export async function searchUS(query) {
  const coords = query.match(/^\s*(-?\d+(?:\.\d+)?)[, ]+(-?\d+(?:\.\d+)?)\s*$/)
  if (coords) return [[query, 'Coordinates', [Number(coords[2]), Number(coords[1])]]]
  return online({ action: 'search', query })
}

// All vector tiles, including map requests made while panning, use the same
// device cache as the route downloader.
export class NationalMap extends MapOverlay {
  static async create(canvas, notify) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'vendor/maplibre-gl.js'
      script.onload = resolve
      script.onerror = () => reject(Error('Could not load the map renderer.'))
      document.head.append(script)
    })
    const container = document.createElement('div')
    container.id = 'map'
    canvas.replaceWith(container)
    const [style, night] = await Promise.all(
      ['streets', 'night'].map(async (name) => (await fetch('./' + name + '.json')).json()),
    )
    window.maplibregl.addProtocol('pilo', mapResource)
    const map = new NationalMap(container, notify, style)
    mapPalette(map.gl, style, night)
    return map
  }
  constructor(container, notify, style) {
    super()
    this.notify = notify
    const gl = window.maplibregl
    const [center, zoom] = JSON.parse(localStorage.getItem('view') || 'null') || [
      [-84.389, 33.763],
      12,
    ]
    this.gl = new gl.Map({
      container,
      style,
      pixelRatio: Math.min(devicePixelRatio, 1.75),
      fadeDuration: 0,
      center,
      zoom,
      dragRotate: false,
      touchPitch: false,
      attributionControl: false,
    })
    this.gl.touchZoomRotate.disableRotation()
    this.addresses = new AddressLayer(this.gl, () => this.drawPins())
    this.gl.on('click', ({ point }) => {
      if (!container.onclick && !this.position && !this.editing) {
        const site = placeAt(this.gl, point)
        this.onAddress?.(site.length ? site : this.addresses.pick(point.x, point.y))
      }
    })
    this.gl.on('move', () => {
      if (this.pins) this.movePins()
    })
    this.gl.on('moveend', () => {
      if (!this.position && !this.editing && localStorage.getItem('saveTrips') !== 'off') {
        const { lng, lat } = this.gl.getCenter()
        localStorage.setItem('view', JSON.stringify([[lng, lat], this.gl.getZoom()]))
      }
      if (!this.position) this.drawPins()
    })
    this.gl.on('dragstart', () => this.onGesture?.())
    this.gl.on('zoomstart', (e) => {
      if (e.originalEvent) this.onGesture?.()
    })
    this.gl.on('style.load', () => {
      if (this.gl.getSource('pilo-lines')) return
      installPlaces(this.gl)
      this.addresses.install()
      this.gl.addSource('pilo-lines', { type: 'geojson', data: this.lines() })
      for (const active of [false, true]) {
        for (const [layer, width, color] of [
          ['border', active ? 11 : 8, '#ffffff'],
          ['line', active ? 7 : 5, active ? '#1a61ff' : '#8a99bd'],
        ]) {
          this.gl.addLayer({
            id: 'route-' + active + layer,
            type: 'line',
            source: 'pilo-lines',
            filter: ['==', ['get', 'active'], active],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': color, 'line-width': width },
          })
        }
      }
    })
    this.gl.on('error', (event) => {
      if (event.sourceId === 'arrival-aerial') return
      if (this.warned) return
      this.warned = true
      notify('Some map detail is unavailable. Check your connection.')
    })
    window.addEventListener('online', () => {
      this.warned = false
      if (this.editing) return
      this.gl.setStyle(style, { diff: false })
    })
    window.addEventListener('resize', () => {
      if (!this.editing && !this.position && this.routes.length) this.fit()
    })
  }
  location() {
    return this.gl.getCenter().toArray()
  }
  locate() {
    if (!navigator.geolocation) return
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (this.routes.length || this.position) return
        this.gl.easeTo({ center: [coords.longitude, coords.latitude], zoom: 17, duration: 400 })
      },
      () => this.notify('Location unavailable. Check your browser permission.'),
      { timeout: 12000 },
    )
  }
  lines() {
    return {
      type: 'FeatureCollection',
      features: this.routes.flatMap((route, i) => {
        if (this.position && this.selected !== i) return []
        return [
          {
            type: 'Feature',
            properties: { active: i === this.selected },
            geometry: { type: 'LineString', coordinates: route.line },
          },
        ]
      }),
    }
  }
  pointAt(x, y) {
    return this.gl.unproject([x, y]).toArray()
  }
  screen(point) {
    const { x, y } = this.gl.project(unproject(point))
    return [x, y]
  }
  zoom(factor) {
    this.gl.zoomTo(this.gl.getZoom() + Math.log2(factor), { duration: 180 })
  }
  draw() {
    this.gl.getSource('pilo-lines')?.setData(this.lines())
    this.drawPins()
  }
  followPoint(point, x, y) {
    const zoom = Math.log2((this.scale * 40075016 * Math.cos((point[1] * Math.PI) / 180)) / 512)
    this.gl.easeTo({
      center: point,
      zoom,
      offset: [x - innerWidth / 2, y - innerHeight / 2],
      duration: 280,
    })
    this.movePins()
  }
  fit() {
    const [left, , width, h] = this.viewport()
    const bounds = new window.maplibregl.LngLatBounds()
    if (this.routes.length) {
      for (const route of this.routes) for (const p of route.line) bounds.extend(p)
      if (this.destination) bounds.extend(this.destination[2])
    } else {
      this.draw()
      return
    }
    const pad = Math.min(54, width * 0.1)
    this.gl.fitBounds(bounds, {
      duration: 0,
      maxZoom: 18,
      padding: {
        top: Math.min(100, h * 0.25),
        left: left + pad,
        right: pad,
        bottom: innerHeight - h + Math.min(h * 0.2, 55),
      },
    })
    this.draw()
  }
}
