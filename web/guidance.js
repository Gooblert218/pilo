import { project, unproject, eastScale, distances } from './projection.js'

function describe(step, points) {
  const { index, street, modifier, maneuver, exit } = step
  const onto = street ? ' onto ' + street : ''
  if (maneuver === 'roundabout' || maneuver === 'rotary')
    return exit ? 'Take exit ' + exit + ' at the roundabout' + onto : 'Enter the roundabout' + onto
  if (maneuver === 'off ramp') return 'Take the exit' + onto
  if (maneuver === 'merge') return 'Merge' + onto
  if (modifier === 'uturn') return 'Make a U-turn' + onto
  if (maneuver === 'fork' && modifier) return 'Keep ' + modifier.replace('slight ', '') + onto
  if (modifier?.startsWith('slight ')) return 'Bear ' + modifier.slice(7) + onto
  if (modifier?.includes('left') || modifier?.includes('right')) return 'Turn ' + modifier + onto
  if (modifier === 'straight') return 'Continue' + onto
  return instruction(points, index, street || 'the path')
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
    this.steps = route.steps.map((step) => ({
      at: this.lengths[step.index],
      text: describe(step, this.points),
      lanes: step.lanes,
      modifier: step.modifier,
    }))
    this.progress = 0
  }

  // Project onto the closest segment. On loops, favor the current leg over
  // a slightly closer segment that would skip a scheduled stop.
  match(point) {
    const [x, y] = project(point)
    const factor = eastScale(point[1])
    let best = Infinity,
      result
    const next =
      this.route.arrivals.find((i) => this.lengths[i] > this.progress + 20) ??
      this.points.length - 1
    // Search nearby segments first. A long GPS gap can still recover by
    // scanning the rest of this leg if the local window has no close match.
    let low = 0,
      high = next
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (this.lengths[mid + 1] < this.progress - 70) low = mid + 1
      else high = mid
    }
    for (let i = low; i < next; i++) {
      if (this.lengths[i] > this.progress + 600 && result?.offset < 40) break
      const [a, b] = this.points[i],
        dx = this.points[i + 1][0] - a,
        dy = this.points[i + 1][1] - b
      const t = Math.max(
        0,
        Math.min(
          1,
          ((x - a) * dx * factor ** 2 + (y - b) * dy) / (dx * dx * factor ** 2 + dy * dy || 1),
        ),
      )
      const u = a + t * dx,
        v = b + t * dy,
        offset = Math.hypot((u - x) * factor, v - y)
      const at = this.lengths[i] + t * (this.lengths[i + 1] - this.lengths[i])
      const score = offset + Math.min(25, Math.abs(at - this.progress) * 0.02)
      if (score < best) {
        best = score
        result = {
          point: unproject([u, v]),
          offset,
          at,
          bearing: (Math.atan2(dx * factor, -dy) * 180) / Math.PI,
        }
      }
    }
    return result
  }

  directions(at, speed = 0) {
    this.progress = at
    const remaining = this.total - at
    if (remaining <= 12)
      return {
        text: 'Arrived',
        remaining: 0,
        meters: 0,
        cue: 'arrival',
        speech: 'You have arrived.',
      }
    const next = this.steps.find((step) => step.at > at + 5)
    const stop = this.route.arrivals.findIndex((i) => this.lengths[i] > at + 12)
    const stopAt = this.lengths[this.route.arrivals[stop]] ?? this.total
    const atStop = stopAt <= (next?.at ?? this.total)
    const target = atStop ? stopAt : next.at
    const meters = target - at
    const units =
      meters < 160
        ? 'in ' + Math.max(20, Math.round((meters * 3.28084) / 20) * 20) + ' ft'
        : 'in ' + (meters / 1609.344).toFixed(1) + ' mi'
    const text = atStop
      ? stopAt === this.total
        ? 'Reach destination'
        : 'Reach stop ' + stop
      : next.text
    const approach = Math.max(300, speed * 18)
    const close = Math.max(30, speed * 4)
    const cue = target + '/' + (meters > approach ? 'ahead' : meters > close ? 'approach' : 'near')
    const spokenDistance = units.slice(3).replace(' ft', ' feet').replace(' mi', ' miles')
    const speech = meters <= close && !atStop ? text : 'In ' + spokenDistance + ', ' + text
    return {
      text,
      units,
      remaining,
      cue,
      speech,
      meters,
      modifier: atStop ? 'stop' : next.modifier,
      lanes: !atStop && meters < Math.max(250, speed * 22) ? next.lanes : null,
    }
  }
}

// Pixels per meter. Keep a close city view and widen the view only when
// both the vehicle speed and the distance to the next decision warrant it.
export function followScale(mode, speed, meters) {
  if (mode === 'walk') return 2.7
  if (mode === 'bike') return meters < 70 ? 2.5 : 2
  const cruise = Math.max(0.67, 2 - Math.max(0, speed - 8) * 0.065)
  const approach = Math.max(0, Math.min(1, (meters - 45) / Math.max(140, speed * 12)))
  return 2.35 + (cruise - 2.35) * approach
}

export class Deviation {
  count = 0
  check(offset, accuracy, now) {
    if (offset < Math.max(28, accuracy * 1.35)) {
      this.count = 0
      return 'on'
    }
    if (accuracy > 40 || offset < Math.max(40, accuracy * 1.7)) {
      this.count = 0
      return 'uncertain'
    }
    if (!this.count++) this.since = now
    return this.count >= 3 && now - this.since >= 4000 ? 'reroute' : 'off'
  }
}
