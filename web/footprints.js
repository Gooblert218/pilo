// Match in local meters. Label positions are ephemeral and never written back
// to the search index, saved stops or routing requests.
function inside([x, y], ring) {
  let odd = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i],
      [c, d] = ring[j]
    if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) odd = !odd
  }
  return odd
}

export function contains(point, polygon) {
  return inside(point, polygon[0]) && !polygon.slice(1).some((hole) => inside(point, hole))
}

function nearestEdge([x, y], rings) {
  let gap = Infinity,
    edge
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = ring[i - 1]
      const u = ring[i][0] - a,
        v = ring[i][1] - b
      const length = Math.hypot(u, v)
      if (!length) continue
      const t = Math.max(0, Math.min(1, ((x - a) * u + (y - b) * v) / (length * length)))
      const px = a + t * u,
        py = b + t * v
      const d = Math.hypot(px - x, py - y)
      if (d < gap) {
        gap = d
        edge = { gap, px, py, nx: -v / length, ny: u / length }
      }
    }
  }
  return edge
}

// A centroid can lie in a courtyard or outside an L-shaped house. Test it
// before using it. Shared buildings keep the separation between unit numbers.
function anchor({ point, building }) {
  const { center, rings, count } = building
  if (
    count === 1 &&
    Math.hypot(point[0] - center[0], point[1] - center[1]) < 24 &&
    contains(center, rings) &&
    nearestEdge(center, rings).gap > 2
  )
    return center
  const edge = nearestEdge(point, rings)
  if (!edge || edge.gap >= 3) return point
  for (const step of [3, -3, 1.5, -1.5]) {
    const candidate = [edge.px + step * edge.nx, edge.py + step * edge.ny]
    if (contains(candidate, rings) && nearestEdge(candidate, rings).gap >= 1) return candidate
  }
  return point
}

const cell = (value) => Math.floor(value / 40)
const key = (i, j) => i + ',' + j

export function placeNumbers(rows, features, origin) {
  const north = 111195,
    east = north * Math.cos((origin[1] * Math.PI) / 180)
  const project = ([x, y]) => [(x - origin[0]) * east, (y - origin[1]) * north]
  const cells = new Map()
  const items = rows.map((row) => {
    const point = project(row[2])
    const id = key(cell(point[0]), cell(point[1]))
    if (!cells.has(id)) cells.set(id, [])
    return { row, point, near: cells.get(id) }
  })
  const seen = new Set()
  function index(polygon) {
    const ring = polygon[0].map(project)
    let west = Infinity,
      south = Infinity,
      east = -Infinity,
      north = -Infinity
    let area = 0,
      x = 0,
      y = 0
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = ring[i - 1],
        [c, d] = ring[i]
      west = Math.min(west, a)
      south = Math.min(south, b)
      east = Math.max(east, a)
      north = Math.max(north, b)
      const cross = a * d - c * b
      area += cross
      x += (a + c) * cross
      y += (b + d) * cross
    }
    if (Math.abs(area) < 40 || east - west > 400 || north - south > 400) return
    const id = [west, south, east, north, Math.abs(area), polygon.length, ring.length].join(',')
    if (seen.has(id)) return
    seen.add(id)
    const building = {
      rings: [ring, ...polygon.slice(1).map((h) => h.map(project))],
      center: [x / (3 * area), y / (3 * area)],
      count: 0,
    }
    for (let i = cell(west); i <= cell(east); i++)
      for (let j = cell(south); j <= cell(north); j++) cells.get(key(i, j))?.push(building)
  }
  for (const { geometry } of features) {
    if (geometry.type === 'Polygon') index(geometry.coordinates)
    if (geometry.type === 'MultiPolygon') geometry.coordinates.forEach(index)
  }
  for (const item of items) {
    if (item.row[1].startsWith('Estimated')) continue
    // An unmapped home can sit next to a mapped one. Proximity alone
    // cannot identify a building, even when there is only one candidate.
    for (const building of item.near) {
      if (!contains(item.point, building.rings)) continue
      if (item.building) {
        item.building = null
        break
      }
      item.building = building
    }
    if (item.building) item.building.count++
  }
  return items.map((item) => {
    const { row, point, building } = item
    const placed = building ? anchor(item) : point
    return {
      row,
      point:
        placed === point ? row[2] : [origin[0] + placed[0] / east, origin[1] + placed[1] / north],
    }
  })
}
