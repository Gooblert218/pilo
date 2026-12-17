// A local metric projection is sufficient for this city-sized pack.
const X = 92400,
  Y = 111195
const project = ([lon, lat]) => [(lon + 84.39) * X, (33.77 - lat) * Y]
const unproject = ([x, y]) => [x / X - 84.39, 33.77 - y / Y]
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
function shape(points) {
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity
  for (const [x, y] of points) {
    left = Math.min(x, left)
    right = Math.max(x, right)
    top = Math.min(y, top)
    bottom = Math.max(y, bottom)
  }
  return { left, right, top, bottom, points }
}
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

export class StreetMap {
  center = [0, 0]
  scale = 0.14
  routes = []
  selected = 0
  reports = []
  pointers = new Map()

  constructor(canvas, data) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    const points = data.points.map(project)
    this.roads = Array.from({ length: 6 }, () => [])
    for (const [name, rank, , , , ids] of data.roads) {
      const road = shape(ids.map((id) => points[id]))
      road.name = name
      this.roads[rank].push(road)
    }
    this.areas = Object.entries(data.areas).map(([type, rings]) => [
      type,
      rings.map((r) => shape(r.map(project))),
    ])
    this.areas.sort(
      ([a], [b]) =>
        ['campus', 'park', 'water', 'building'].indexOf(a) -
        ['campus', 'park', 'water', 'building'].indexOf(b),
    )
    this.bind()
    this.fit()
  }

  viewport() {
    const panel = document.querySelector('#planner').getBoundingClientRect()
    return innerWidth <= 700
      ? [0, 0, innerWidth, panel.top]
      : [panel.right, 0, innerWidth - panel.right, innerHeight]
  }
  fit() {
    const [left, , w, h] = this.viewport()
    const bounds = shape(
      this.routes.length
        ? this.routes.flatMap((r) => r.line.map(project))
        : [
            [-3000, -3000],
            [3000, 3000],
          ],
    )
    const mobile = innerWidth <= 700
    const usableHeight = mobile ? Math.max(80, h - 145) : h * 0.68
    this.scale = Math.max(
      0.025,
      Math.min(
        1.4,
        (w * 0.72) / Math.max(1, bounds.right - bounds.left),
        usableHeight / Math.max(1, bounds.bottom - bounds.top),
      ),
    )
    this.center = [
      (bounds.left + bounds.right) / 2 + (innerWidth / 2 - left - w / 2) / this.scale,
      (bounds.top + bounds.bottom) / 2 +
        (innerHeight / 2 - h / 2 + (mobile ? -32 : 0)) / this.scale,
    ]
    this.draw()
  }
  screen([x, y]) {
    return [
      (x - this.center[0]) * this.scale + innerWidth / 2,
      (y - this.center[1]) * this.scale + innerHeight / 2,
    ]
  }
  world(x, y) {
    return [
      this.center[0] + (x - innerWidth / 2) / this.scale,
      this.center[1] + (y - innerHeight / 2) / this.scale,
    ]
  }
  pointAt(x, y) {
    return unproject(this.world(x, y))
  }
  zoom(factor, x = innerWidth / 2, y = innerHeight / 2) {
    const before = this.world(x, y)
    this.scale = Math.min(4, Math.max(0.025, this.scale * factor))
    const after = this.world(x, y)
    this.center = this.center.map((v, i) => v + before[i] - after[i])
    this.requestDraw()
  }
  bind() {
    const c = this.canvas
    window.addEventListener('resize', () => this.fit())
    c.onwheel = (e) => {
      e.preventDefault()
      this.zoom(Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY)
    }
    c.onpointerdown = (e) => {
      c.setPointerCapture(e.pointerId)
      this.pointers.set(e.pointerId, e)
    }
    c.onpointermove = (e) => {
      const prev = this.pointers.get(e.pointerId)
      if (!prev) return
      this.pointers.set(e.pointerId, e)
      if (this.pointers.size === 2) {
        const other = [...this.pointers.values()].find((p) => p.pointerId !== e.pointerId)
        const dist = (p) => Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY)
        this.zoom(
          dist(e) / Math.max(1, dist(prev)),
          (e.clientX + other.clientX) / 2,
          (e.clientY + other.clientY) / 2,
        )
      } else {
        this.center[0] -= (e.clientX - prev.clientX) / this.scale
        this.center[1] -= (e.clientY - prev.clientY) / this.scale
        this.requestDraw()
      }
    }
    c.onlostpointercapture = (e) => this.pointers.delete(e.pointerId)
  }
  requestDraw() {
    if (this.pending) return
    this.pending = requestAnimationFrame(() => {
      this.pending = null
      this.draw()
    })
  }
  draw() {
    const c = this.ctx,
      s = this.scale,
      d = Math.min(devicePixelRatio, 2)
    const [x, y] = this.world(0, 0),
      [r, b] = this.world(innerWidth, innerHeight)
    this.canvas.width = innerWidth * d
    this.canvas.height = innerHeight * d
    c.scale(d, d)
    c.fillStyle = '#eeede9'
    c.fillRect(0, 0, innerWidth, innerHeight)
    const visible = (f) => f.right >= x && f.left <= r && f.bottom >= y && f.top <= b
    const path = (points) => {
      c.moveTo(...this.screen(points[0]))
      for (let i = 1; i < points.length; i++) c.lineTo(...this.screen(points[i]))
    }
    for (const [type, rings] of this.areas) {
      if (type === 'building' && s < 0.09) continue
      c.fillStyle = { park: '#c2e5bd', water: '#9cd5fb', campus: '#e8e4ec', building: '#e2e0da' }[
        type
      ]
      c.beginPath()
      for (const ring of rings) {
        if (!visible(ring) || (type === 'building' && (ring.right - ring.left) * s < 2.5)) continue
        path(ring.points)
        c.closePath()
      }
      c.fill()
    }
    c.lineCap = c.lineJoin = 'round'
    const roads = this.roads.map((list) => list.filter(visible))
    const stroke = (color, width) => {
      c.strokeStyle = color
      c.lineWidth = width
      c.stroke()
    }
    for (let rank = 0; rank < 6; rank++) {
      if ((rank === 0 && s < 0.26) || (rank === 1 && s < 0.115)) continue
      const width =
        [1.2, 2.2, 4.3, 6.5, 7.5, 9][rank] * Math.max(0.48, Math.min(2.5, (s / 0.16) ** 0.6))
      c.beginPath()
      for (const road of roads[rank]) path(road.points)
      if (rank >= 2) stroke(rank >= 5 ? '#ead3a2' : '#dcdad5', width + 1.6)
      stroke(rank >= 5 ? '#ffe1a0' : rank === 4 ? '#fffaf1' : '#fff', width)
    }
    this.labels(roads)
    for (const active of [false, true]) {
      this.routes.forEach((route, i) => {
        if ((i === this.selected) !== active) return
        c.beginPath()
        path(route.line.map(project))
        stroke('#ffffffef', active ? 12 : 9)
        stroke(active ? '#1149da' : '#848fb5', active ? 9 : 6)
        stroke(active ? '#347aff' : '#acb7d5', active ? 5.5 : 4)
      })
    }
    this.drawPins()
  }
  labels(roads) {
    const c = this.ctx,
      occupied = [],
      names = new Set()
    c.textBaseline = 'middle'
    c.textAlign = 'center'
    function put(text, [x, y], color, size, angle = 0, weight = 550, pad = 8) {
      if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) return
      c.font = weight + ' ' + size + 'px DM, sans-serif'
      const width = c.measureText(text).width / 2
      const w = Math.abs(Math.cos(angle)) * width + pad,
        h = Math.abs(Math.sin(angle)) * width + size / 2 + pad
      if (occupied.some(([a, b, u, v]) => Math.abs(x - a) < w + u && Math.abs(y - b) < h + v))
        return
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
      put(name, this.screen(project([lon, lat])), '#438456', 12, 0, 680)
    for (const [name, lon, lat] of districts)
      put(name.split('').join('\u200a'), this.screen(project([lon, lat])), '#7c8390', 13, 0, 760)
    for (let rank = 4; rank >= 2; rank--) {
      const list = roads[rank]
        .filter((f) => f.name)
        .sort((a, b) => b.right - b.left + b.bottom - b.top - (a.right - a.left + a.bottom - a.top))
      for (const { name, points } of list) {
        if (names.has(name)) continue
        const a = this.screen(points[0]),
          b = this.screen(points.at(-1))
        const dx = b[0] - a[0],
          dy = b[1] - a[1],
          text = shortName(name)
        if (Math.hypot(dx, dy) < text.length * 4) continue
        const mid =
          points.length > 2
            ? this.screen(points[Math.floor(points.length / 2)])
            : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
        if (
          put(text, mid, '#737a83', rank === 2 ? 10.5 : 11.5, Math.atan(dy / (dx || 0.01)), 550, 12)
        )
          names.add(name)
      }
    }
  }
  drawPins() {
    const pins = document.querySelector('#pins')
    pins.replaceChildren()
    const pin = (p, element) => {
      const [x, y] = this.screen(project(p))
      element.style.left = x + 'px'
      element.style.top = y + 'px'
      element.classList.add('pin')
      pins.append(element)
    }
    const route = this.routes[this.selected]
    if (route) {
      const used = route.arrivals.map((i) => this.screen(project(route.line[i])))
      if (!this.position) {
        for (const i of new Set([this.selected, ...this.routes.keys()])) {
          const line = this.routes[i].line
          const others = this.routes
            .filter((_, j) => j !== i)
            .flatMap((r) => r.line.map((p) => this.screen(project(p))))
          let best = null,
            score = -1
          for (let j = 1; j < line.length - 1; j++) {
            const [x, y] = this.screen(project(line[j]))
            if (
              x < 45 ||
              x > innerWidth - 45 ||
              y < 45 ||
              y > innerHeight - 45 ||
              used.some(([a, b]) => Math.hypot(a - x, b - y) < 88)
            )
              continue
            const gap = others.reduce((min, [a, b]) => Math.min(min, Math.hypot(a - x, b - y)), 100)
            if (gap < 20 && i !== this.selected) continue
            const value = gap + 25 * (1 - Math.abs(j / line.length - 0.5))
            if (value > score) {
              best = line[j]
              score = value
            }
          }
          if (best) {
            used.push(this.screen(project(best)))
            pin(best, this.marker('bubble' + (i === this.selected ? ' active' : ''), i))
          }
        }
      }
      route.arrivals.forEach((j, i) =>
        pin(
          route.line[j],
          this.marker(
            i === 0 ? 'origin' : i === route.arrivals.length - 1 ? 'end' : 'intermediate',
            i,
          ),
        ),
      )
    }
    this.reports.forEach((report, i) => pin(report.point, this.marker('report', i)))
    if (this.position) pin(this.position, this.marker('moving'))
  }
}
