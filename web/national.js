import { MapOverlay } from './overlay.js'
import { unproject } from './projection.js'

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
  if (responses.size >= 10) responses.delete(responses.keys().next().value)
  responses.set(key, result)
  return result
}

export function searchUS(query) {
  const coords = query.match(/^\s*(-?\d+(?:\.\d+)?)[, ]+(-?\d+(?:\.\d+)?)\s*$/)
  if (coords) return [[query, 'Coordinates', [Number(coords[2]), Number(coords[1])]]]
  return online({ action: 'search', query })
}

// The US basemap is isolated from the local canvas renderer. Routes and pins
// remain usable if the network drops after the geometry has been received.
export class NationalMap extends MapOverlay {
  static async create(canvas, notify) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = '/vendor/maplibre-gl.js'
      script.onload = resolve
      script.onerror = () => reject(Error('Could not load the map renderer.'))
      document.head.append(script)
    })
    const container = document.createElement('div')
    container.id = 'map'
    canvas.replaceWith(container)
    return new NationalMap(container, notify)
  }
  constructor(container, notify) {
    super()
    const gl = window.maplibregl
    const style = 'https://tiles.openfreemap.org/styles/liberty'
    const blank = {
      version: 8,
      sources: {},
      layers: [{ id: 'land', type: 'background', paint: { 'background-color': '#eaedf1' } }],
    }
    this.gl = new gl.Map({
      container,
      style: navigator.onLine ? style : blank,
      center: [-99, 38],
      zoom: 3,
      dragRotate: false,
      touchPitch: false,
      attributionControl: false,
    })
    this.gl.touchZoomRotate.disableRotation()
    this.gl.on('move', () => {
      if (this.pins) this.movePins()
    })
    this.gl.on('moveend', () => {
      if (!this.position) this.drawPins()
    })
    this.gl.on('dragstart', () => this.onGesture?.())
    this.gl.on('zoomstart', (e) => {
      if (e.originalEvent) this.onGesture?.()
    })
    this.gl.on('style.load', () => {
      for (const layer of this.gl.getStyle().layers) {
        if (layer.type === 'fill-extrusion')
          this.gl.setLayoutProperty(layer.id, 'visibility', 'none')
      }
      if (this.gl.getSource('pilo-lines')) return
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
    this.gl.on('error', () => {
      if (this.warned) return
      this.warned = true
      if (!this.gl.getStyle()) this.gl.setStyle(blank)
      notify('Some map detail is unavailable. Check your connection.')
    })
    window.addEventListener('online', () => {
      this.warned = false
      this.gl.setStyle(style)
    })
    window.addEventListener('resize', () => {
      if (!this.position) this.fit()
    })
    this.fit()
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
    } else {
      bounds.extend([-124.8, 24.5])
      bounds.extend([-66.8, 49.5])
    }
    const pad = Math.min(54, width * 0.1)
    this.gl.fitBounds(bounds, {
      duration: 0,
      maxZoom: 16,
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
