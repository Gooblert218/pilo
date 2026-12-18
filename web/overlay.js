import { project, distance } from './projection.js'

export const DRIVE_SCALE = 2
export class MapOverlay {
  routes = []
  selected = 0
  scale = 0.14
  reports = []
  viewport() {
    const panel = document.querySelector('#planner').getBoundingClientRect()
    return innerWidth <= 700
      ? [0, 0, innerWidth, panel.top]
      : [panel.right, 0, innerWidth - panel.right, innerHeight]
  }
  movePins() {
    for (const [element, point] of this.pins) {
      const [x, y] = this.screen(point)
      if (element === this.cursor)
        element.firstElementChild.style.transform = 'rotate(' + ((this.bearing || 0) - 45) + 'deg)'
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
      const bearing = ((this.bearing || 0) * Math.PI) / 180
      const east = Math.sin(bearing),
        north = Math.cos(bearing)
      const banner = document.querySelector('#maneuver').getBoundingClientRect()
      const top = banner.right > left ? banner.bottom + 10 : 0
      const x = left + w * (0.5 - 0.1 * east)
      const y = top + (h - top) * (0.5 + 0.12 * north)
      // Keep an approaching intersection clear of the banner and the sheet.
      if (this.turnMeters > 0 && this.turnMeters < 180) {
        const roomX = (east > 0 ? left + w - x - 65 : x - left - 24) / Math.abs(east)
        const roomY = (north > 0 ? y - top - 24 : h - y - 40) / Math.abs(north)
        this.scale = Math.min(this.scale, Math.max(0.65, Math.min(roomX, roomY) / this.turnMeters))
      }
      this.followPoint(point, x, y)
    } else this.movePins()
  }
  drawPins() {
    const pins = document.querySelector('#pins')
    pins.replaceChildren()
    this.pins = new Map()
    this.cursor = null
    const pin = (p, element) => {
      if (this.position && element.classList.contains('origin')) return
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
          i === route.arrivals.length - 1 && this.destination
            ? (this.addresses?.displayDestination ?? this.destination[2])
            : route.line[j],
          this.marker(
            i === 0 ? 'origin' : i === route.arrivals.length - 1 ? 'end' : 'intermediate',
            i,
          ),
        ),
      )
      if (this.destination && distance(route.line.at(-1), this.destination[2]) > 14)
        pin(route.line.at(-1), this.marker('road-end'))
      if (this.destination?.[3] && distance(this.destination[3].original, this.destination[2]) > 10)
        pin(this.destination[3].original, this.marker('original'))
    }
    this.reports.forEach((report, i) => pin(report.point, this.marker('report', i)))
    if (this.position) pin(this.position, this.marker('moving'))
    this.movePins()
  }
}
