import { project, shape, setOrigin } from './projection.js'

const districts = [
  ['MIDTOWN', -84.383, 33.782],
  ['DOWNTOWN', -84.388, 33.756],
  ['OLD FOURTH WARD', -84.369, 33.766],
  ['VIRGINIA HIGHLAND', -84.354, 33.781],
  ['HOME PARK', -84.405, 33.787],
  ['INMAN PARK', -84.352, 33.76],
  ['PONCEY-HIGHLAND', -84.353, 33.772],
  ['WEST END', -84.419, 33.738],
  ['GRANT PARK', -84.374, 33.738],
  ['CABBAGETOWN', -84.363, 33.749],
  ['VINE CITY', -84.415, 33.761],
  ['ANSLEY PARK', -84.38, 33.797],
  ['LORING HEIGHTS', -84.404, 33.799],
  ['SWEET AUBURN', -84.375, 33.755],
  ['ATLANTIC STATION', -84.397, 33.792],
  ['CANDLER PARK', -84.337, 33.764],
  ['ENGLISH AVENUE', -84.417, 33.773],
  ['GEORGIA TECH', -84.4, 33.775],
  ['SUMMERHILL', -84.384, 33.737],
  ['WEST MIDTOWN', -84.418, 33.788],
]
const landmarks = [
  ['Piedmont Park', -84.372, 33.785],
  ['Freedom Park', -84.349, 33.767],
  ['Historic Fourth Ward Park', -84.364, 33.768],
  ['Grant Park', -84.371, 33.734],
  ['Centennial Olympic Park', -84.393, 33.76],
  ['Candler Park', -84.335, 33.766],
  ['Oakland Cemetery', -84.372, 33.748],
  ['Atlanta Botanical Garden', -84.373, 33.791],
]
function shortName(name) {
  return name
    .replace(/ (North|South)(east|west)$/, (_, a, b) => ' ' + a[0] + b[0].toUpperCase())
    .replace('Street', 'St')
    .replace('Avenue', 'Ave')
    .replace('Boulevard', 'Blvd')
    .replace('Road', 'Rd')
    .replace('Drive', 'Dr')
    .replace('Parkway', 'Pkwy')
}

// Store each feature in the cells its bounding box intersects. Sorting happens
// once at load, so a pan only visits nearby geometry in label priority order.
const cell = (x) => Math.floor(x / 640)
const cells = new Map()
function visit(box, fn) {
  for (let y = cell(box.top); y <= cell(box.bottom); y++) {
    for (let x = cell(box.left); x <= cell(box.right); x++) fn(y * 65536 + x)
  }
}
function insert(points, layer, name = '') {
  const entry = shape(points)
  entry.layer = layer
  entry.name = name
  entry.size = entry.right - entry.left + entry.bottom - entry.top
  visit(entry, (key) => {
    if (!cells.has(key)) cells.set(key, [])
    cells.get(key).push(entry)
  })
}
const colors = ['#e8e4ec', '#c2e5bd', '#9cd5fb', '#e2e0da']
function index(data) {
  const points = data.points.map(project)
  for (const [name, rank, , , , ids] of data.roads)
    insert(
      ids.map((id) => points[id]),
      rank,
      name,
    )
  for (const [i, type] of ['campus', 'park', 'water', 'building'].entries()) {
    for (const ring of data.areas[type] || []) insert(ring.map(project), i + 6)
  }
  for (const features of cells.values()) features.sort((a, b) => b.size - a.size)
}

let pass = 0
function draw({ center, scale: s, width: innerWidth, height: innerHeight, d }) {
  const canvas = new OffscreenCanvas(Math.ceil(innerWidth * d), Math.ceil(innerHeight * d))
  const c = canvas.getContext('2d', { alpha: false })
  const left = center[0] - innerWidth / (2 * s),
    top = center[1] - innerHeight / (2 * s)
  const right = left + innerWidth / s,
    bottom = top + innerHeight / s
  const screen = ([x, y]) => [(x - left) * s, (y - top) * s]
  const layers = Array.from({ length: 10 }, () => [])
  pass++
  visit({ left, right, top, bottom }, (key) => {
    for (const f of cells.get(key) || []) {
      if (f.pass === pass) continue
      f.pass = pass
      if (f.left > right || f.right < left || f.bottom < top || f.top > bottom) continue
      if (f.layer === 9 && (s < 0.12 || (f.right - f.left) * s < 3)) continue
      if ((f.layer === 0 && s < 0.26) || (f.layer === 1 && s < 0.115)) continue
      layers[f.layer].push(f)
    }
  })
  c.scale(d, d)
  c.fillStyle = '#eeede9'
  c.fillRect(0, 0, innerWidth, innerHeight)
  c.lineCap = c.lineJoin = 'round'
  // Bound the complexity of each raster operation, especially building fills.
  function batch(features, paint) {
    for (let i = 0; i < features.length; i += 64) {
      c.beginPath()
      for (let j = i; j < Math.min(i + 64, features.length); j++) {
        const pts = features[j].points
        c.moveTo((pts[0][0] - left) * s, (pts[0][1] - top) * s)
        for (let k = 1; k < pts.length; k++) c.lineTo((pts[k][0] - left) * s, (pts[k][1] - top) * s)
      }
      paint()
    }
  }
  colors.forEach((color, i) => {
    c.fillStyle = color
    batch(layers[i + 6], () => c.fill())
  })
  function stroke(list, color, width) {
    c.strokeStyle = color
    c.lineWidth = width
    batch(list, () => c.stroke())
  }
  for (let rank = 0; rank < 6; rank++) {
    const width =
      [1.2, 2.2, 4.3, 6.5, 7.5, 9][rank] * Math.max(0.48, Math.min(2.5, (s / 0.16) ** 0.6))
    if (rank >= 2) stroke(layers[rank], rank >= 5 ? '#ead3a2' : '#dcdad5', width + 1.6)
    stroke(layers[rank], rank >= 5 ? '#ffe1a0' : rank === 4 ? '#fffaf1' : '#fff', width)
  }
  labels(c, layers, screen, innerWidth, innerHeight)
  return canvas.transferToImageBitmap()
}
function labels(c, roads, screen, innerWidth, innerHeight) {
  const occupied = [],
    names = new Set()
  c.textBaseline = 'middle'
  c.textAlign = 'center'
  function put(text, [x, y], color, size, angle = 0, weight = 550, pad = 8) {
    if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) return
    c.font = weight + ' ' + size + 'px DM, sans-serif'
    const width = c.measureText(text).width / 2
    const w = Math.abs(Math.cos(angle)) * width + pad,
      h = Math.abs(Math.sin(angle)) * width + size / 2 + pad
    if (occupied.some(([a, b, u, v]) => Math.abs(x - a) < w + u && Math.abs(y - b) < h + v)) return
    occupied.push([x, y, w, h])
    c.save()
    c.translate(x, y)
    c.rotate(angle)
    c.lineWidth = 3
    c.strokeStyle = '#ffffffbc'
    c.strokeText(text, 0, 0)
    c.fillStyle = color
    c.fillText(text, 0, 0)
    c.restore()
    return true
  }
  for (const [name, lon, lat] of landmarks)
    put(name, screen(project([lon, lat])), '#438456', 12, 0, 680)
  for (const [name, lon, lat] of districts)
    put(name.split('').join('\u200a'), screen(project([lon, lat])), '#7c8390', 13, 0, 760)
  for (let rank = 4; rank >= 2; rank--) {
    const list = roads[rank]
    for (const { name, points } of list) {
      if (!name || names.has(name)) continue
      const a = screen(points[0]),
        b = screen(points.at(-1))
      const dx = b[0] - a[0],
        dy = b[1] - a[1],
        text = shortName(name)
      if (Math.hypot(dx, dy) < text.length * 4) continue
      const mid =
        points.length > 2
          ? screen(points[Math.floor(points.length / 2)])
          : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      if (
        put(text, mid, '#737a83', rank === 2 ? 10.5 : 11.5, Math.atan(dy / (dx || 0.01)), 550, 12)
      )
        names.add(name)
    }
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.pack) {
      setOrigin(data.home)
      const font = new FontFace('DM', 'url(./dm-sans.woff2)', { weight: '100 1000' })
      self.fonts.add(font)
      await font.load()
      index(JSON.parse(new TextDecoder().decode(data.pack)))
      self.postMessage({ ready: true })
    } else {
      const bitmap = draw(data)
      self.postMessage({ bitmap, view: data }, [bitmap])
    }
  } catch (error) {
    self.postMessage({ error: error.message })
  }
}
