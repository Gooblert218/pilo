import { distance } from './projection.js'
import { inRegion } from './regions.js'

const $ = (id) => document.getElementById(id)
export const arrivalKinds = ['Driveway', 'Entrance', 'Parking']

export function validArrival(stop) {
  if (stop.length === 3) return true
  const a = stop[3]
  return (
    stop.length === 4 &&
    arrivalKinds.includes(a?.kind) &&
    Array.isArray(a.original) &&
    a.original.length === 2 &&
    a.original.every(Number.isFinite) &&
    inRegion('usa', a.original) &&
    distance(stop[2], a.original) <= 1000
  )
}

export function arrivalInfo(stop, route) {
  if (!stop) return ''
  const kind =
    stop[3]?.kind ?? (stop[1].startsWith('Estimated') ? 'Estimated address' : 'Destination')
  if (!route) return kind
  const gap = distance(stop[2], route.line.at(-1))
  if (gap < 20) return kind
  const units =
    gap < 161 ? Math.round(gap * 0.328084) * 10 + ' ft' : (gap / 1609.344).toFixed(1) + ' mi'
  return kind + ' · Route ends ' + units + ' from pin'
}

// Keep the recorded address available to reset a custom access point.
// The edited stop travels with the trip, never into the public address index.
export function editArrival(map, stop, mode, commit) {
  const gl = map.gl
  const [name, detail, point, custom] = stop
  const original = custom?.original ?? point
  const view = { center: gl.getCenter(), zoom: gl.getZoom() }
  const buttons = [...$('arrivalKinds').children]
  let kind
  const choose = (label) => {
    kind = label
    for (const b of buttons) b.setAttribute('aria-pressed', b.textContent === label)
  }
  for (const b of buttons) b.onclick = () => choose(b.textContent)
  choose(custom?.kind ?? (mode === 'car' ? 'Driveway' : 'Entrance'))
  $('arrivalTitle').textContent = name
  $('arrivalEditor').hidden = false
  document.body.classList.add('editingArrival')
  map.editing = true
  gl.jumpTo({ center: point, zoom: 17.7 })
  const layer = 'arrival-aerial'
  const button = $('aerial')
  function aerial(on) {
    if (on && !gl.getSource(layer)) {
      gl.addSource(layer, {
        type: 'raster',
        tileSize: 256,
        minzoom: 12,
        maxzoom: 16,
        tiles: [location.origin + '/tiles/aerial/{z}/{x}/{y}'],
      })
      gl.addLayer({ id: layer, type: 'raster', source: layer }, 'cities')
    } else if (!on && gl.getSource(layer)) {
      gl.removeLayer(layer)
      gl.removeSource(layer)
    }
    button.setAttribute('aria-pressed', on)
    $('aerialCredit').hidden = !on
  }
  function unavailable(event) {
    if (event.sourceId !== layer || !gl.getSource(layer)) return
    aerial(false)
    $('arrivalHint').textContent = 'Aerial imagery unavailable. Street map restored.'
  }
  button.onclick = () => {
    if (!navigator.onLine && !gl.getSource(layer)) {
      $('arrivalHint').textContent = 'Connect to view USGS imagery.'
      return
    }
    aerial(!gl.getSource(layer))
  }
  gl.on('error', unavailable)
  function move() {
    const center = gl.getCenter().toArray()
    const far = distance(center, original) > 1000 || !inRegion('usa', center)
    $('arrivalHint').textContent = far
      ? 'Choose a spot within 0.6 mi of this address.'
      : 'Drag the map or tap a spot to move the pin.'
    $('applyArrival').disabled = far
  }
  function tap(e) {
    gl.easeTo({ center: e.lngLat, duration: 170 })
  }
  function escape(e) {
    if (e.key === 'Escape') close()
  }
  function close(next) {
    gl.off('error', unavailable)
    aerial(false)
    gl.off('click', tap)
    gl.off('move', move)
    document.removeEventListener('keydown', escape)
    gl.stop()
    document.body.classList.remove('editingArrival')
    $('arrivalEditor').hidden = true
    gl.jumpTo(view)
    map.editing = false
    if (next) commit(next)
    else $('editArrival').focus()
  }
  gl.on('click', tap)
  gl.on('move', move)
  document.addEventListener('keydown', escape)
  $('cancelArrival').onclick = () => close()
  $('resetArrival').onclick = () => close([name, detail, original])
  $('resetArrival').hidden = !custom
  $('applyArrival').onclick = () =>
    close([name, detail, gl.getCenter().toArray(), { kind, original }])
  move()
  buttons.find((b) => b.textContent === kind).focus()
}
