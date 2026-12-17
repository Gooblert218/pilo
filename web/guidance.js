import { project, unproject } from './projection.js'
import { distances } from './trip.js'

export const distance = (a, b) => {
  const [x, y] = project(a),
    [u, v] = project(b)
  return Math.hypot(x - u, y - v)
}

function instruction(points, index, name) {
  if (!index) return 'Head along ' + name
  const [x, y] = points[index]
  const [a, b] = points[index - 1],
    [c, d] = points[index + 1]
  const angle =
    (Math.atan2((x - a) * (d - y) - (y - b) * (c - x), (x - a) * (c - x) + (y - b) * (d - y)) *
      180) /
    Math.PI
  if (Math.abs(angle) > 150) return 'Turn around onto ' + name
  if (Math.abs(angle) < 25) return 'Continue onto ' + name
  return (angle > 0 ? 'Turn right onto ' : 'Turn left onto ') + name
}

export class Guidance {
  constructor(route) {
    this.route = route
    this.points = route.line.map(project)
    this.lengths = distances(route.line)
    this.total = this.lengths.at(-1)
    this.steps = route.steps.map(({ index, street }) => ({
      at: this.lengths[index],
      text: instruction(this.points, index, street || 'the path'),
    }))
    this.progress = 0
  }

  // Project onto the closest segment. On loops, favor the current leg over
  // a slightly closer segment that would skip a scheduled stop.
  match(point) {
    const [x, y] = project(point)
    let best = Infinity,
      result
    const next =
      this.route.arrivals.find((i) => this.lengths[i] > this.progress + 20) ??
      this.points.length - 1
    for (let i = 0; i < next; i++) {
      if (this.lengths[i + 1] < this.progress - 70) continue
      const [a, b] = this.points[i],
        dx = this.points[i + 1][0] - a,
        dy = this.points[i + 1][1] - b
      const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)))
      const u = a + t * dx,
        v = b + t * dy,
        offset = Math.hypot(u - x, v - y)
      const at = this.lengths[i] + t * (this.lengths[i + 1] - this.lengths[i])
      const score = offset + Math.min(25, Math.abs(at - this.progress) * 0.02)
      if (score < best) {
        best = score
        result = { point: unproject([u, v]), offset, at }
      }
    }
    return result
  }

  sample(at) {
    const i = Math.max(
      1,
      this.lengths.findIndex((v) => v >= at),
    )
    const t = (at - this.lengths[i - 1]) / Math.max(0.001, this.lengths[i] - this.lengths[i - 1])
    return this.route.line[i].map((v, k) => this.route.line[i - 1][k] * (1 - t) + v * t)
  }

  directions(at) {
    this.progress = at
    const remaining = this.total - at
    if (remaining <= 12) return { text: 'Arrived', remaining: 0 }
    const next = this.steps.find((step) => step.at > at + 5)
    const meters = (next?.at ?? this.total) - at
    const units =
      meters < 160
        ? 'in ' + Math.max(20, Math.round((meters * 3.28084) / 20) * 20) + ' ft'
        : 'in ' + (meters / 1609.344).toFixed(1) + ' mi'
    const text = next?.text ?? 'Reach destination'
    return { text, units, remaining }
  }
}
