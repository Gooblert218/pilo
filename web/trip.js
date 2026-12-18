import { distance } from './projection.js'
export const modes = {
  car: ['car-front', 'Drive'],
  bike: ['bike', 'Bike'],
  walk: ['footprints', 'Walk'],
}
export const priorities = [
  { key: 'fastest', icon: 'clock-3', name: 'Fastest' },
  { key: 'shortest', icon: 'route', name: 'Shortest' },
  { key: 'quiet', icon: 'trees', name: 'Quieter roads' },
]

const worker = new Worker('./planner-worker.js', { type: 'module' })
const pending = new Map()
let sequence = 0
worker.onmessage = ({ data: { id, result, error } }) => {
  const job = pending.get(id)
  pending.delete(id)
  if (error) job.reject(new Error(error))
  else job.resolve(result)
}
worker.onerror = () => {
  for (const job of pending.values()) job.reject(new Error('Offline planner failed to start.'))
  pending.clear()
}
export function request(body, pack) {
  return new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, { resolve, reject })
    worker.postMessage({ id, body, pack }, pack ? [pack] : [])
  })
}

export const minutes = (r) => Math.max(1, Math.round(r.seconds / 60))
export const miles = (r) =>
  r.meters < 160 ? Math.round(r.meters * 3.28084) + ' ft' : (r.meters / 1609.344).toFixed(1) + ' mi'
export const search = (query) => request({ action: 'search', query })

export function sharedTrip() {
  try {
    const { stops, mode, choice, region } = JSON.parse(decodeURIComponent(location.hash.slice(1)))
    if (
      typeof mode !== 'string' ||
      !Object.hasOwn(modes, mode) ||
      !Number.isInteger(choice) ||
      !priorities[choice]
    )
      return
    if (!Array.isArray(stops) || stops.length < 2 || stops.length > 12) return
    if (
      stops.every(
        (p) =>
          Array.isArray(p) &&
          typeof p[0] === 'string' &&
          typeof p[1] === 'string' &&
          p[0].length < 256 &&
          Array.isArray(p[2]) &&
          p[2].length === 2 &&
          p[2].every(Number.isFinite),
      )
    )
      return { stops, mode, choice, region }
  } catch {
    /* No valid trip in this URL. */
  }
}

export function routeLink(stops, mode, choice, region) {
  return (
    location.origin + '/#' + encodeURIComponent(JSON.stringify({ stops, mode, choice, region }))
  )
}

export function distances(line) {
  const result = [0]
  for (let i = 1; i < line.length; i++) {
    result.push(result.at(-1) + distance(line[i], line[i - 1]))
  }
  return result
}

// A GPX track preserves the exact path even without a Pilo server.
export function exportTrack(route, stops) {
  const xml = document.implementation.createDocument('http://www.topografix.com/GPX/1/1', 'gpx')
  const root = xml.documentElement
  root.setAttribute('creator', 'Pilo')
  root.setAttribute('version', '1.1')
  function child(parent, name, point) {
    const el = xml.createElementNS(root.namespaceURI, name)
    if (point) {
      el.setAttribute('lat', point[1])
      el.setAttribute('lon', point[0])
    }
    parent.appendChild(el)
    return el
  }
  for (const i of route.order) {
    const marker = child(root, 'wpt', stops[i][2])
    child(marker, 'name').textContent = stops[i][0]
  }
  const track = child(root, 'trk')
  child(track, 'name').textContent = stops.at(-1)[0]
  const line = child(track, 'trkseg')
  for (const point of route.line) child(line, 'trkpt', point)
  const blob = new Blob([new XMLSerializer().serializeToString(xml)], {
    type: 'application/gpx+xml',
  })
  const link = document.createElement('a')
  link.download = 'Pilo.gpx'
  link.href = URL.createObjectURL(blob)
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
