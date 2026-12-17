import { StreetMap } from './map.js'
import {
  modes,
  priorities,
  request,
  minutes,
  miles,
  search,
  sharedTrip,
  routeLink,
  distances,
} from './trip.js'

const $ = (id) => document.getElementById(id)
const icon = (id) => '<svg aria-hidden="true"><use href="icons.svg#' + id + '"/></svg>'
const dialog = document.querySelector('dialog')
document.querySelectorAll('[data-icon]').forEach((el) => (el.outerHTML = icon(el.dataset.icon)))
const trip = sharedTrip()
let map,
  suggestions,
  stops = trip?.stops ?? [],
  mode = trip?.mode ?? 'car',
  choice = trip?.choice ?? 0
let version = 0,
  searchId = 0,
  toastTimer,
  simulation
const avoid = [false, false, false]

function toast(message) {
  $('toast').textContent = message
  $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => ($('toast').hidden = true), 3600)
}

function modal(title, description) {
  $('dialogBody').innerHTML = '<h2></h2><p></p>'
  $('dialogBody').firstChild.textContent = title
  $('dialogBody').lastChild.textContent = description
  dialog.showModal()
}
function action(label, symbol, handler) {
  const button = document.createElement('button')
  button.className = 'choice'
  button.innerHTML = icon(symbol)
  button.append(label)
  button.onclick = () => {
    dialog.close()
    handler()
  }
  $('dialogBody').append(button)
}
$('close').onclick = () => dialog.close()
$('region').onclick = () => {
  modal(
    'Atlanta, Georgia',
    'Central Atlanta is stored on this device. The map, address search and route planner work offline. Travel times use estimated speeds. Quieter roads favors smaller streets using road type, without live traffic.',
  )
  const badge = document.createElement('img')
  badge.src = '/icon.png'
  badge.alt = ''
  badge.className = 'appIcon'
  $('dialogBody').prepend(badge)
  action('Show full route', 'map', () => map.fit())
}

function renderFields() {
  $('modes').replaceChildren()
  for (const [key, [symbol, name]] of Object.entries(modes)) {
    const button = document.createElement('button')
    button.innerHTML = icon(symbol) + name
    button.setAttribute('aria-pressed', key === mode)
    button.onclick = () => {
      mode = key
      renderFields()
      plan()
    }
    $('modes').append(button)
  }
  $('stops').replaceChildren()
  stops.forEach((place, i) => {
    const row = document.createElement('div')
    row.className = 'stop'
    const final = i === stops.length - 1
    const label = i === 0 ? 'Starting point' : final ? 'Destination' : 'Stop ' + i
    row.innerHTML =
      '<span class="' +
      (i === 0 ? 'from' : final ? 'to' : 'via') +
      '">' +
      (final ? icon('map-pin') : i || '') +
      '</span><div class="entry"><input autocomplete="off"></div>'
    const input = row.querySelector('input')
    input.placeholder = label
    input.setAttribute('aria-label', label)
    input.value = place?.[0] ?? ''
    if (i > 0 && !final) {
      const remove = document.createElement('button')
      remove.className = 'tool'
      remove.setAttribute('aria-label', 'Remove stop ' + i)
      remove.innerHTML = icon('x')
      remove.onclick = () => {
        stops.splice(i, 1)
        renderFields()
        plan()
      }
      row.lastChild.append(remove)
    }
    input.onfocus = () => {
      input.select()
      showResults(i, '')
    }
    input.oninput = () => {
      stops[i] = null
      clearRoutes()
      showResults(i, input.value)
    }
    input.onkeydown = (e) => {
      if (e.key === 'Escape') {
        hideResults()
        input.blur()
      }
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        e.preventDefault()
        const first = $('results').querySelector('button')
        if (e.key === 'Enter') first?.click()
        else first?.focus()
      }
    }
    $('stops').append(row)
  })
  $('add').disabled = stops.length >= 12
  $('swap').disabled = !stops.every(Boolean)
}

function hideResults() {
  searchId++
  $('results').hidden = true
  $('options').hidden = !map?.routes.length
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#results, .entry')) hideResults()
})

async function showResults(index, text) {
  const id = ++searchId
  $('options').hidden = true
  const box = $('results')
  box.hidden = false
  box.replaceChildren()
  try {
    const results = text.trim() ? await search(text) : suggestions
    if (id !== searchId) return
    if (!results.length) box.textContent = 'No match in the Atlanta map.'
    for (const result of results.slice(0, 5)) {
      const button = document.createElement('button')
      button.innerHTML = icon('map-pin') + '<span></span>'
      const detail = document.createElement('small')
      detail.textContent = result[1]
      button.lastChild.append(result[0], detail)
      button.onclick = () => {
        stops[index] = result
        hideResults()
        renderFields()
        plan()
        const empty = stops.indexOf(null)
        if (empty >= 0) focusField(empty)
      }
      box.append(button)
    }
  } catch (error) {
    toast(error.message)
  }
}
function focusField(i) {
  $('stops').querySelectorAll('input')[i].focus()
}

function clearRoutes() {
  version++
  map.routes = []
  map.position = null
  map.draw()
  $('options').hidden = true
  $('start').textContent = 'Preview routes'
  $('start').disabled = true
  $('swap').disabled = true
  $('status').textContent = ''
}

async function plan(fit = true) {
  hideResults()
  if (!stops.every(Boolean)) {
    clearRoutes()
    return
  }
  const id = ++version
  $('start').disabled = true
  $('status').textContent = 'Planning…'
  try {
    const routes = await Promise.all(
      priorities.map(({ key }, i) =>
        request({
          action: 'route',
          mode,
          priority: key,
          stops: stops.map((s) => s[2]),
          obstacles: avoid[i] ? map.reports.map((r) => r.point) : [],
        }),
      ),
    )
    if (id !== version) return
    map.routes = routes
    $('status').textContent = ''
    $('options').hidden = false
    $('start').disabled = false
    $('start').innerHTML = icon('navigation') + 'Start simulation'
    select(choice, fit)
  } catch (error) {
    if (id !== version) return
    clearRoutes()
    $('status').textContent = error.message
  }
}

function select(index, fit = false) {
  map.selected = choice = index
  $('routes').replaceChildren()
  map.routes.forEach((r, i) => {
    const { icon: symbol, name } = priorities[i]
    const button = document.createElement('button')
    button.className = 'choice'
    button.setAttribute('aria-pressed', i === choice)
    button.innerHTML =
      '<span class="symbol">' +
      icon(symbol) +
      '</span><span><strong>' +
      name +
      '</strong><small>' +
      miles(r) +
      '</small></span><div class="time">' +
      minutes(r) +
      ' <span>min</span></div>'
    button.onclick = () => {
      select(i)
      $('routes').children[i].focus({ preventScroll: true })
    }
    $('routes').append(button)
  })
  $('avoid').checked = avoid[choice]
  const order = map.routes[choice].order
  const reordered = order.some((v, i) => i !== v)
  $('status').textContent = reordered
    ? 'Stop order · ' +
      order
        .slice(1)
        .map((i) => stops[i][0])
        .join(' → ')
    : ''
  if (fit) map.fit()
  else map.draw()
}

$('avoid').onchange = () => {
  avoid[choice] = $('avoid').checked
  if (avoid[choice] && !map.reports.length)
    toast('No active local reports. Use the yellow button to add one.')
  plan(false)
}
$('add').onclick = () => {
  stops.splice(-1, 0, null)
  clearRoutes()
  renderFields()
  focusField(stops.length - 2)
}
$('swap').onclick = () => {
  stops.reverse()
  renderFields()
  plan()
}
$('new').onclick = () => {
  stopSimulation()
  history.replaceState(null, '', location.pathname)
  stops = [null, null]
  choice = 0
  avoid.fill(false)
  clearRoutes()
  renderFields()
  focusField(0)
}
async function share() {
  const url = routeLink(stops, mode, choice)
  try {
    if (navigator.share) await navigator.share({ title: 'Pilo route', url })
    else {
      await navigator.clipboard.writeText(url)
      toast('Local route link copied. Open it on a device running Pilo.')
    }
  } catch (error) {
    if (error.name !== 'AbortError') modal('Local route link', url)
  }
}
$('share').onclick = share
$('in').onclick = () => map.zoom(1.4)
$('out').onclick = () => map.zoom(1 / 1.4)
$('center').onclick = () => map.fit()

function marker(type, i) {
  const clickable = type.startsWith('bubble') || type === 'report'
  const el = document.createElement(clickable ? 'button' : 'div')
  el.className = type
  if (type === 'end') el.innerHTML = icon('map-pin')
  if (type === 'intermediate') el.textContent = i
  if (type === 'moving') el.innerHTML = icon('navigation')
  if (type.startsWith('bubble')) {
    el.textContent = minutes(map.routes[i]) + ' min'
    el.setAttribute('aria-label', priorities[i].name + ' route')
    el.onclick = () => {
      if (!simulation) {
        hideResults()
        select(i)
      }
    }
  }
  if (type === 'report') {
    const report = map.reports[i]
    el.setAttribute('aria-label', report.name)
    el.innerHTML = icon(report.icon)
    el.onclick = () => {
      modal(report.name, 'Is this still here? Reports stay in this session.')
      action('Still here', 'check', () => toast('Report confirmed'))
      action('Gone', 'x', () => {
        map.reports.splice(i, 1)
        reportsChanged()
      })
    }
  }
  return el
}

function reportsChanged() {
  map.drawPins()
  if (!simulation && stops.every(Boolean) && avoid.some(Boolean)) plan(false)
}
$('report').onclick = () => {
  if (map.reports.length >= 64) {
    toast('Clear a report before adding another.')
    return
  }
  const position = map.position
  modal(
    'Report an obstacle',
    position
      ? 'Add a local report at the simulated position.'
      : 'Choose a type, then tap the location on the map. Reports stay in this session.',
  )
  for (const [name, symbol] of [
    ['Traffic', 'car'],
    ['Crash', 'ambulance'],
    ['Police', 'siren'],
    ['Road work', 'construction'],
  ]) {
    action(name, symbol, () => {
      function add(point) {
        map.reports.push({ name, icon: symbol, point })
        reportsChanged()
        toast(name + ' reported locally')
      }
      if (position) add(position)
      else {
        toast('Tap the map to place the report. Esc to cancel.')
        $('map').style.cursor = 'crosshair'
        $('map').onclick = (e) => {
          add(map.pointAt(e.clientX, e.clientY))
          cancelReport()
        }
      }
    })
  }
}
function cancelReport() {
  $('map').style.cursor = ''
  $('map').onclick = null
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') cancelReport()
})

function stopSimulation() {
  if (!simulation) return
  window.speechSynthesis?.cancel()
  clearInterval(simulation.timer)
  simulation = null
  $('drive').hidden = true
  $('plan').hidden = false
  map.position = null
  map.fit()
}
$('start').onclick = () => {
  cancelReport()
  const route = map.routes[choice],
    d = distances(route.line)
  $('plan').hidden = true
  $('drive').hidden = false
  $('drive').innerHTML =
    '<span class="hint">Route simulation · 60×</span><h2 id="street"></h2>' +
    '<p id="remaining"></p><div class="row"><button class="outline" id="pause">Pause</button>' +
    '<button class="outline" id="voice" aria-label="Toggle spoken street names" aria-pressed="false">' +
    icon('volume-x') +
    '</button>' +
    '<button class="outline" id="send">' +
    icon('share-2') +
    'Share route</button></div>' +
    '<button class="primary" id="end">End simulation</button>'
  $('send').onclick = share
  $('end').onclick = () => {
    stopSimulation()
    plan()
  }
  let elapsed = 0,
    index = 0,
    paused = false,
    voice = null,
    spoken = null
  $('voice').onclick = () => {
    if (voice) {
      voice = null
      window.speechSynthesis.cancel()
    } else {
      voice = window.speechSynthesis
        ?.getVoices()
        .find((v) => v.localService && v.lang.startsWith('en'))
      if (!voice) {
        toast('No offline English voice available on this device.')
        return
      }
      spoken = null
    }
    $('voice').setAttribute('aria-pressed', Boolean(voice))
    $('voice').innerHTML = icon(voice ? 'volume-2' : 'volume-x')
  }
  function tick() {
    if (paused) return
    const progress = Math.min(1, elapsed / Math.max(1, route.seconds))
    const target = d.at(-1) * progress
    while (index < d.length - 2 && d[index + 1] <= target) index++
    const t = (target - d[index]) / Math.max(0.001, d[index + 1] - d[index])
    map.position = route.line[index].map((v, k) => v + t * (route.line[index + 1][k] - v))
    const step = route.steps.findLast((step) => step.index <= index)
    const street = progress === 1 ? 'Arrived' : step.street || 'Continue on path'
    $('street').textContent = street
    if (voice && street !== spoken && !window.speechSynthesis.speaking) {
      const message = new SpeechSynthesisUtterance(street)
      message.voice = voice
      window.speechSynthesis.speak(message)
      spoken = street
    }
    $('remaining').textContent =
      miles({ meters: route.meters * (1 - progress) }) + ' left to ' + stops.at(-1)[0]
    map.drawPins()
    if (progress === 1) {
      clearInterval(simulation.timer)
      $('pause').disabled = true
    }
    elapsed += 3
  }
  $('pause').onclick = () => {
    paused = !paused
    $('pause').textContent = paused ? 'Resume' : 'Pause'
  }
  simulation = { timer: setInterval(tick, 50) }
  tick()
  map.fit()
}

async function boot() {
  $('options').hidden = true
  const names = [
    'Georgia Aquarium',
    'Piedmont Park',
    'Fox Theatre',
    'Atlanta Botanical Garden',
    'Ponce City Market',
  ]
  const [data, places] = await Promise.all([
    fetch('/map').then((r) => r.json()),
    Promise.all(names.map(search)),
    document.fonts.ready,
  ])
  suggestions = places.map((list) => list[0]).filter(Boolean)
  if (!trip) stops = suggestions.slice(0, 2)
  map = new StreetMap($('map'), data)
  map.marker = marker
  renderFields()
  await plan()
}
boot().catch((error) => {
  $('status').textContent = 'Could not open the Atlanta map. ' + error.message
})
