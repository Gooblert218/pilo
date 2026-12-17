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

export async function request(body) {
  const res = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error)
  return data
}

export const minutes = (r) => Math.max(1, Math.round(r.seconds / 60))
export const miles = (r) => (r.meters / 1609.344).toFixed(1) + ' mi'
export const search = (query) => request({ action: 'search', query })

export function sharedTrip() {
  try {
    const { stops, mode, choice } = JSON.parse(decodeURIComponent(location.hash.slice(1)))
    if (!Object.hasOwn(modes, mode) || !Number.isInteger(choice) || !priorities[choice]) return
    if (!Array.isArray(stops) || stops.length < 2 || stops.length > 12) return
    if (
      stops.every(
        (p) =>
          Array.isArray(p) &&
          typeof p[0] === 'string' &&
          p[0].length < 256 &&
          Array.isArray(p[2]) &&
          p[2].length === 2 &&
          p[2].every(Number.isFinite),
      )
    )
      return { stops, mode, choice }
  } catch {
    /* No valid trip in this URL. */
  }
}

export function routeLink(stops, mode, choice) {
  return location.origin + '/#' + encodeURIComponent(JSON.stringify({ stops, mode, choice }))
}

export function distances(line) {
  const result = [0]
  for (let i = 1; i < line.length; i++) {
    const dx = (line[i][0] - line[i - 1][0]) * 92400
    const dy = (line[i][1] - line[i - 1][1]) * 111195
    result.push(result.at(-1) + Math.hypot(dx, dy))
  }
  return result
}
