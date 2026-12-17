import { project, unproject, shape } from './projection.js'

export class StreetMap {
  center = [0, 0]
  scale = 0.14
  routes = []
  selected = 0
  reports = []
  pointers = new Map()

  constructor(canvas, pack, home) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.home = project(home)
    this.center = [...this.home]
    this.back = document.createElement('canvas')
    this.back.id = 'basemap'
    this.back.setAttribute('aria-hidden', 'true')
    canvas.before(this.back)
    this.buffer = this.back.getContext('bitmaprenderer')
    this.worker = new Worker('./map-worker.js', { type: 'module' })
    this.worker.onmessage = ({ data }) => {
      if (data.error) {
        document.querySelector('#status').textContent = data.error
        return
      }
      this.busy = false
      if (data.ready) {
        this.ready = true
        this.refresh()
        return
      }
      this.frame = data.view
      const { width, height } = this.frame
      this.back.style.width = width + 'px'
      this.back.style.height = height + 'px'
      if (this.back.width !== data.bitmap.width) this.back.width = data.bitmap.width
      if (this.back.height !== data.bitmap.height) this.back.height = data.bitmap.height
      if (this.buffer) this.buffer.transferFromImageBitmap(data.bitmap)
      else {
        this.back.getContext('2d').drawImage(data.bitmap, 0, 0)
        data.bitmap.close()
      }
      this.moveBackground()
      if (this.dirty) this.refresh()
    }
    this.worker.postMessage({ pack }, [pack])
    this.bind()
    this.draw()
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
        : [this.home.map((v) => v - 3000), this.home.map((v) => v + 3000)],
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
      this.onGesture?.()
      this.zoom(Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY)
    }
    c.onpointerdown = (e) => {
      this.onGesture?.()
      c.setPointerCapture(e.pointerId)
      this.pointers.set(e.pointerId, e)
    }
    c.onpointermove = (e) => {
      const prev = this.pointers.get(e.pointerId)
      if (!prev) return
      this.pointers.set(e.pointerId, e)
      const divisor = this.pointers.size
      this.center[0] -= (e.clientX - prev.clientX) / this.scale / divisor
      this.center[1] -= (e.clientY - prev.clientY) / this.scale / divisor
      if (divisor === 2) {
        const other = [...this.pointers.values()].find((p) => p.pointerId !== e.pointerId)
        const dist = (p) => Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY)
        this.zoom(
          dist(e) / Math.max(1, dist(prev)),
          (e.clientX + other.clientX) / 2,
          (e.clientY + other.clientY) / 2,
        )
      }
      this.requestDraw()
    }
    c.onpointercancel =
      c.onpointerup =
      c.onlostpointercapture =
        (e) => this.pointers.delete(e.pointerId)
  }
  // An overscanned bitmap stays attached to world coordinates while the worker
  // draws the next view. Never queue stale views behind a running render.
  refresh() {
    if (!this.ready) return
    if (this.busy) {
      this.dirty = true
      return
    }
    this.busy = true
    this.dirty = false
    const padding = Math.min(256, Math.ceil(innerWidth * 0.36))
    const width = innerWidth + 2 * padding,
      height = innerHeight + 2 * padding
    const d = Math.min(devicePixelRatio, 2, Math.sqrt(4500000 / (width * height)))
    this.worker.postMessage({ width, height, d, center: this.center, scale: this.scale })
  }
  moveBackground() {
    if (!this.frame) return
    const { center, width, height, scale } = this.frame
    const [x, y] = this.screen(center),
      ratio = this.scale / scale
    const dx = x - (width * ratio) / 2,
      dy = y - (height * ratio) / 2
    this.back.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + ratio + ')'
    if (
      dx > -48 ||
      dy > -48 ||
      dx + width * ratio < innerWidth + 48 ||
      dy + height * ratio < innerHeight + 48 ||
      ratio > 1.6
    )
      this.refresh()
  }
  requestDraw() {
    if (!this.pending)
      this.pending = requestAnimationFrame(() => {
        this.pending = null
        this.moveBackground()
        this.paintRoutes()
        this.movePins()
      })
    clearTimeout(this.settle)
    this.settle = setTimeout(() => {
      this.refresh()
      this.drawPins()
    }, 140)
  }
  draw() {
    this.paths = this.routes.map((route) => {
      const path = new Path2D()
      for (const p of route.line) path.lineTo(...project(p))
      return path
    })
    this.moveBackground()
    if (!this.frame || this.frame.scale !== this.scale) this.refresh()
    this.paintRoutes()
    this.drawPins()
  }
  paintRoutes() {
    const c = this.ctx,
      d = Math.min(2, devicePixelRatio)
    const width = Math.round(innerWidth * d),
      height = Math.round(innerHeight * d)
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
    c.resetTransform()
    c.clearRect(0, 0, width, height)
    c.scale(d, d)
    c.translate(...this.screen([0, 0]))
    c.scale(this.scale, this.scale)
    c.lineCap = c.lineJoin = 'round'
    for (const active of [false, true]) {
      if (this.position && !active) continue
      this.paths.forEach((path, i) => {
        if ((i === this.selected) !== active) return
        const stroke = (color, width) => {
          c.strokeStyle = color
          c.lineWidth = width / this.scale
          c.stroke(path)
        }
        stroke('#ffffffef', active ? 12 : 9)
        stroke(active ? '#1149da' : '#848fb5', active ? 9 : 6)
        stroke(active ? '#347aff' : '#acb7d5', active ? 5.5 : 4)
      })
    }
  }
  movePins() {
    for (const [element, point] of this.pins) {
      const [x, y] = this.screen(point)
      element.style.translate = x + 'px ' + y + 'px'
    }
  }
  updatePosition(point, follow = false) {
    this.position = point
    if (!this.cursor) {
      this.drawPins()
    } else this.pins.set(this.cursor, project(point))
    if (follow) {
      const [left, , w, h] = this.viewport()
      const [x, y] = project(point)
      this.center = [
        x + (innerWidth / 2 - left - w / 2) / this.scale,
        y + (innerHeight / 2 - h / 2) / this.scale,
      ]
      this.requestDraw()
    } else this.movePins()
  }
  drawPins() {
    const pins = document.querySelector('#pins')
    pins.replaceChildren()
    this.pins = new Map()
    this.cursor = null
    const pin = (p, element) => {
      this.pins.set(element, project(p))
      if (element.classList.contains('moving')) this.cursor = element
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
            .flatMap((r) =>
              r.line
                .filter((_, k) => k % Math.ceil(r.line.length / 120) === 0)
                .map((p) => this.screen(project(p))),
            )
          let best = null,
            score = -1
          for (let j = 1; j < line.length - 1; j += Math.ceil(line.length / 120)) {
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
    this.movePins()
  }
}
