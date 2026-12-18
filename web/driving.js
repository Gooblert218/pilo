import { mapResource, tilePoint } from './travel-cache.js'

// Match the route tangent as well as distance. Reject ambiguous parallel
// carriageways and locations where the GPS fix is too uncertain.
export function postedLimit(roads, [lon, lat], heading) {
  const east = 111195 * Math.cos((lat * Math.PI) / 180)
  const angle = (heading * Math.PI) / 180
  const candidates = []
  for (const [limit, line] of roads) {
    let gap = Infinity
    for (let i = 1; i < line.length; i++) {
      const [x, y] = line[i - 1]
      const a = (lon - x) * east,
        b = (lat - y) * 111195
      const dx = (line[i][0] - x) * east,
        dy = (line[i][1] - y) * 111195
      const length = Math.hypot(dx, dy)
      if (!length || Math.abs(dx * Math.sin(angle) + dy * Math.cos(angle)) < 0.92 * length) continue
      const t = Math.max(0, Math.min(1, (a * dx + b * dy) / (length * length)))
      gap = Math.min(gap, Math.hypot(a - t * dx, b - t * dy))
    }
    if (gap < 13) candidates.push({ limit, gap })
  }
  candidates.sort((a, b) => a.gap - b.gap)
  const first = candidates[0]
  if (
    !first?.limit ||
    first.gap > 8 ||
    candidates.some((c) => c.limit !== first.limit && c.gap - first.gap < 4)
  )
    return null
  return first.limit
}

export class SpeedDisplay {
  constructor() {
    this.panel = document.getElementById('speed')
    this.limit = document.getElementById('limit')
    this.speed = document.getElementById('mph')
    this.generation = 0
  }
  hide() {
    this.generation++
    this.panel.hidden = true
    this.showLimit(null)
  }
  showLimit(limit) {
    this.limit.hidden = !limit
    this.limit.querySelector('strong').textContent = limit || ''
    this.panel.classList.toggle(
      'over',
      Boolean(limit && this.mph > limit && localStorage.getItem('speedAlert') === 'on'),
    )
  }
  async update(speed, match, accuracy) {
    const id = ++this.generation
    this.mph = Number.isFinite(speed) && speed >= 0 ? Math.round(speed * 2.23694) : null
    this.speed.textContent = this.mph ?? '–'
    this.panel.hidden = this.mph === null
    if (!match || accuracy > 20 || match.offset > 14 || this.mph === null)
      return this.showLimit(null)
    const key = 'tiles/limits/' + tilePoint(match.point).map(Math.floor).join('/')
    if (this.key !== key) {
      this.showLimit(null)
      this.key = key
      this.data = mapResource({ url: 'pilo://' + key }).then(({ data }) =>
        JSON.parse(new TextDecoder().decode(data)),
      )
    }
    try {
      const roads = await this.data
      if (id === this.generation) this.showLimit(postedLimit(roads, match.point, match.bearing))
    } catch {
      if (id === this.generation) {
        this.showLimit(null)
        this.retry ??= setTimeout(() => {
          this.key = null
          this.retry = null
        }, 60000)
      }
    }
  }
}

const arrows = {
  straight: '↑',
  left: '←',
  right: '→',
  'slight left': '↖',
  'slight right': '↗',
  'sharp left': '↙',
  'sharp right': '↘',
  uturn: '↶',
  none: '·',
}
export function showLanes(lanes) {
  const strip = document.getElementById('lanes')
  strip.hidden = !lanes?.length
  if (strip.hidden || strip.lanes === lanes) return
  strip.lanes = lanes
  strip.replaceChildren()
  const valid = []
  lanes.forEach(({ valid: use, indications }, i) => {
    const el = document.createElement('span')
    el.textContent = indications.map((s) => arrows[s] ?? '·').join('')
    if (use) {
      el.className = 'recommended'
      valid.push(i + 1)
    }
    strip.append(el)
  })
  strip.setAttribute(
    'aria-label',
    'Use ' + (valid.length === 1 ? 'lane ' : 'lanes ') + valid.join(' and ') + ' from the left',
  )
}

export function turnIcon(text, modifier, icon) {
  if (modifier === 'stop' || text === 'Arrived') return icon('flag')
  const right = text.includes('right')
  const uturn = modifier === 'uturn' || text.includes('around')
  if (!uturn && !right && !text.includes('left')) return icon('navigation')
  const d = uturn
    ? 'M18 21V9a6 6 0 0 0-12 0v5m-4-4 4 4 4-4'
    : modifier?.startsWith('slight')
      ? 'M6 21v-6L18 3M9 3h9v9'
      : 'M5 21V11a4 4 0 0 1 4-4h11m-5-5 5 5-5 5'
  const transform = right || uturn ? '' : 'translate(24 0) scale(-1 1)'
  return (
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path transform="' +
    transform +
    '" d="' +
    d +
    '"/></svg>'
  )
}
