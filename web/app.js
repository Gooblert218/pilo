import { Reports, community, kinds, accountForm } from './community.js'
import { Guidance, distance } from './guidance.js'
import {
  regions,
  region,
  openPack,
  inRegion,
  updatePacks,
  goodConnection,
  center,
  changeRegion,
  saved,
} from './regions.js'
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
  exportTrack,
} from './trip.js'

const $ = (id) => document.getElementById(id)
const icon = (id) => '<svg aria-hidden="true"><use href="icons.svg#' + id + '"/></svg>'
const dialog = document.querySelector('dialog')
document.querySelectorAll('[data-icon]').forEach((el) => (el.outerHTML = icon(el.dataset.icon)))
const trip = sharedTrip()
const activeRegion =
  typeof trip?.region === 'string' && Object.hasOwn(regions, trip.region) ? trip.region : region
let reports,
  map,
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
function settings() {
  modal(
    'Offline maps',
    'Only the selected Georgia area downloads. GPS and directions are experimental. Do not rely on them for driving.',
  )
  for (const [key, info] of Object.entries(regions)) {
    action(
      info.name + (key === activeRegion ? ' · Current' : ''),
      key === activeRegion ? 'circle-check' : 'download',
      async () => {
        if (key === activeRegion) {
          map.fit()
          return
        }
        toast('Opening ' + info.name + '…')
        try {
          await changeRegion(key)
        } catch {
          toast('Map unavailable. Connect to download it.')
        }
      },
    )
    const button = $('dialogBody').lastChild
    if (key !== activeRegion)
      saved(key).then((hash) => {
        if (hash) button.append(' · Saved')
      })
  }
  for (const [key, label] of [
    ['autoUpdates', 'Update maps automatically'],
    ['autoRegion', 'Download nearby maps during GPS'],
  ]) {
    const row = document.createElement('label')
    row.className = 'avoid'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked =
      key === 'autoUpdates'
        ? localStorage.getItem(key) !== 'off'
        : localStorage.getItem(key) === 'on'
    input.onchange = () => localStorage.setItem(key, input.checked ? 'on' : 'off')
    row.append(input, label)
    $('dialogBody').append(row)
  }
  if (reports?.user)
    action('Sign out · ' + reports.user, 'x', async () => {
      try {
        await community('logout')
        reports.user = null
        toast('Signed out')
      } catch (error) {
        toast(error.message)
      }
    })
  else
    action('Sign in for shared reports', 'siren', () => {
      modal(
        'Community reports',
        'Accounts belong to this Pilo server. When signed in, new reports share their location and type with other users. Guest reports stay on this device.',
      )
      accountForm($('dialogBody'), (user) => {
        reports.user = user
        dialog.close()
        toast('Signed in as ' + user)
      })
    })
}
$('region').onclick = settings

function expand(open) {
  $('planner').classList.toggle('collapsed', !open)
  $('grip').setAttribute('aria-expanded', open)
  $('grip').setAttribute('aria-label', open ? 'Collapse planner' : 'Expand planner')
  $('planner').scrollTop = 0
  if (map && !simulation) map.fit()
}
$('grip').onclick = () => expand($('planner').classList.contains('collapsed'))
let touchY
$('grip').onpointerdown = (e) => {
  touchY = e.clientY
  e.currentTarget.setPointerCapture(e.pointerId)
}
$('grip').onpointerup = (e) => {
  if (Math.abs(e.clientY - touchY) > 18) {
    expand(e.clientY < touchY)
    $('grip').addEventListener('click', (e) => e.stopImmediatePropagation(), {
      capture: true,
      once: true,
    })
  }
}
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--sheet', $('planner').offsetHeight + 'px')
}).observe($('planner'))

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
    if (!text && index === 0) {
      const here = document.createElement('button')
      here.innerHTML = icon('locate') + 'Use my location'
      here.onclick = () => useLocation()
      box.append(here)
    }
    if (!results.length) box.append('No match in ' + regions[region].name + '.')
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
  $('export').disabled = $('share').disabled = $('gps').disabled = $('start').disabled = true
  $('swap').disabled = true
  $('status').textContent = ''
}

function routeFor(points, i) {
  return request({
    action: 'route',
    mode,
    priority: priorities[i].key,
    stops: points,
    obstacles: avoid[i] ? map.reports.map((r) => r.point) : [],
    traffic: map.reports.filter((r) => r.name === 'Traffic').map((r) => r.point),
  })
}

async function plan(fit = true) {
  hideResults()
  if (!stops.every(Boolean)) {
    clearRoutes()
    return
  }
  const id = ++version
  $('export').disabled = $('share').disabled = $('gps').disabled = $('start').disabled = true
  $('status').textContent = 'Planning…'
  try {
    const points = stops.map((s) => s[2])
    const routes = await Promise.all(priorities.map((_, i) => routeFor(points, i)))
    if (id !== version) return
    map.routes = routes
    $('status').textContent = ''
    $('options').hidden = false
    $('export').disabled = $('share').disabled = $('gps').disabled = $('start').disabled = false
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
  expand(true)
  history.replaceState(null, '', location.pathname)
  stops = [null, null]
  choice = 0
  avoid.fill(false)
  clearRoutes()
  renderFields()
  focusField(0)
}
async function share() {
  const url = routeLink(stops, mode, choice, activeRegion)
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
$('export').onclick = () => exportTrack(map.routes[choice], stops)
$('in').onclick = () => map.zoom(1.4)
$('out').onclick = () => map.zoom(1 / 1.4)
$('center').onclick = () => {
  if (simulation && map.position) {
    simulation.follow = true
    map.scale = 0.55
    map.updatePosition(map.position, true)
  } else map.fit()
}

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
    el.onclick = () => review(report)
  }
  return el
}

function review(report) {
  modal(
    report.name,
    'Is this still here? ' + (report.id ? 'Shared report.' : 'Only visible on this device.'),
  )
  for (const keep of [true, false]) {
    action(keep ? 'Still here' : 'Gone', keep ? 'check' : 'x', async () => {
      try {
        await reports.update(report, keep)
        toast(keep ? 'Report confirmed' : 'Report removed')
      } catch (error) {
        toast(error.message)
      }
    })
  }
}
function reportsChanged(items) {
  const reroute =
    items.some((r) => r.name === 'Traffic') ||
    map.reports.some((r) => r.name === 'Traffic') ||
    avoid.some(Boolean)
  map.reports = items
  map.drawPins()
  if (!simulation && stops.every(Boolean) && reroute && map.routes.length) plan(false)
}
function reportAt(name, point) {
  if (!inRegion(activeRegion, point)) {
    toast('Choose a point in the current map.')
    return
  }
  reports
    .add(name, point, simulation?.demo)
    .then(() =>
      toast(reports.user && !simulation?.demo ? 'Report shared' : 'Report saved on this device'),
    )
    .catch((error) => toast(error.message))
}
$('report').onclick = () => {
  if (map.reports.length >= 64) {
    toast('The map already has 64 active reports.')
    return
  }
  const position = map.position
  const shared = reports.user && !simulation?.demo
  modal(
    'Report an obstacle',
    (position ? 'Use the current position. ' : 'Choose a type, then tap the map. ') +
      (shared ? 'Shared for 30 minutes.' : 'Visible on this device for 30 minutes.'),
  )
  for (const [name, symbol] of Object.entries(kinds)) {
    action(name, symbol, () => {
      if (position) reportAt(name, position)
      else {
        toast('Tap the map to place the report.')
        $('map').style.cursor = 'crosshair'
        $('map').onclick = (e) => {
          reportAt(name, map.pointAt(e.clientX, e.clientY))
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

const geoOptions = { enableHighAccuracy: true, timeout: 15000, maximumAge: 3000 }
function useLocation(start = false) {
  if (!navigator.geolocation) {
    toast('Location needs a supported browser on HTTPS or localhost.')
    return
  }
  const id = ++version
  toast('Looking for your position…')
  navigator.geolocation.getCurrentPosition(
    async ({ coords }) => {
      if (id !== version) return
      const point = [coords.longitude, coords.latitude]
      if (!inRegion(activeRegion, point)) {
        await nearby(point)
        return
      }
      if (coords.accuracy > 80) {
        toast('Location is too imprecise. Try again outdoors.')
        return
      }
      stops[0] = ['My location', regions[activeRegion].name, point]
      renderFields()
      await plan()
      if (start && version === id + 1 && map.routes.length) begin(false)
    },
    () => toast('Could not get a location. Check location permission and try again.'),
    geoOptions,
  )
}
const offered = new Set()
async function nearby(point) {
  const next = Object.keys(regions).find((key) => key !== activeRegion && inRegion(key, point))
  if (!next) {
    toast('Outside the available Georgia maps.')
    return
  }
  const outside = !inRegion(activeRegion, point)
  if (offered.has(next) && simulation) return
  if (
    !offered.has(next + '-download') &&
    localStorage.getItem('autoRegion') === 'on' &&
    goodConnection()
  ) {
    offered.add(next + '-download')
    try {
      await openPack(next)
      toast(regions[next].name + ' is ready offline.')
    } catch {
      toast('Could not download the nearby map.')
    }
  }
  if (outside && !dialog.open) {
    offered.add(next)
    modal(
      'Entering ' + regions[next].name,
      'Switching maps ends this trip. Routes currently stay inside one region.',
    )
    action('Switch map', 'map', () =>
      changeRegion(next).catch(() => toast('Map unavailable offline.')),
    )
  }
}
function stopSimulation() {
  if (!simulation) return
  window.speechSynthesis?.cancel()
  clearInterval(simulation.timer)
  if (simulation.watch !== undefined) navigator.geolocation.clearWatch(simulation.watch)
  simulation = null
  $('drive').hidden = true
  $('plan').hidden = false
  map.position = null
  map.fit()
}
$('start').onclick = () => begin(true)
$('gps').onclick = () => {
  modal(
    'GPS field test',
    'Replan from your current location and follow your position while Pilo is open. Turn restrictions and lane guidance are incomplete. Test as a passenger, never rely on this for driving.',
  )
  action('Use my location', 'locate', () => useLocation(true))
}

function begin(demo) {
  cancelReport()
  expand(true)
  const tripState = (simulation = { demo, follow: !demo })
  let route = map.routes[choice],
    guide = new Guidance(route)
  let destinations = route.order.map((i) => stops[i])
  $('plan').hidden = true
  $('drive').hidden = false
  $('drive').innerHTML =
    '<span class="hint">' +
    (demo ? 'Route simulation · 60×' : 'GPS field test') +
    '</span><h2 id="street"></h2>' +
    '<p id="remaining"></p><button id="checkReport" class="outline" hidden></button><div class="row">' +
    (demo ? '<button class="outline" id="pause">Pause</button>' : '') +
    '<button class="outline" id="voice" aria-label="Toggle spoken directions" aria-pressed="false">' +
    icon('volume-x') +
    '</button>' +
    '<button class="outline" id="send">' +
    icon('share-2') +
    'Share</button><button class="outline" id="gpx">GPX</button></div>' +
    '<button class="primary" id="end">End ' +
    (demo ? 'simulation' : 'GPS test') +
    '</button>'
  $('send').onclick = share
  $('gpx').onclick = () => exportTrack(route, stops)
  $('end').onclick = () => {
    stopSimulation()
    plan()
  }
  let paused = false,
    voice = null,
    spoken = null,
    misses = 0,
    planning = false,
    elapsed = 0
  const reviewed = new Set()
  $('voice').onclick = () => {
    if (voice) {
      voice = null
      window.speechSynthesis.cancel()
    } else {
      voice = window.speechSynthesis
        ?.getVoices()
        .find((v) => v.localService && v.lang.startsWith('en'))
      if (!voice) {
        toast('No local English voice available.')
        return
      }
      spoken = null
    }
    $('voice').setAttribute('aria-pressed', Boolean(voice))
    $('voice').innerHTML = icon(voice ? 'volume-2' : 'volume-x')
  }
  function show(point, at) {
    const { text, units, remaining } = guide.directions(at)
    $('street').textContent = text
    $('remaining').textContent = remaining
      ? units + ' · ' + miles({ meters: remaining }) + ' left'
      : 'Trip complete'
    if (voice && text !== spoken && !window.speechSynthesis.speaking) {
      const utterance = new SpeechSynthesisUtterance(text + ' ' + (units || ''))
      utterance.voice = voice
      window.speechSynthesis.speak(utterance)
      spoken = text
    }
    map.updatePosition(point, tripState.follow)
    const near = map.reports.find(
      (r) => distance(point, r.point) < 100 && !reviewed.has(r.id || r.localId),
    )
    $('checkReport').hidden = !near
    if (near) {
      $('checkReport').textContent = near.name + ' nearby · Still here?'
      $('checkReport').onclick = () => {
        reviewed.add(near.id || near.localId)
        review(near)
      }
    }
    if (!remaining) {
      clearInterval(tripState.timer)
      if (demo) $('pause').disabled = true
      else navigator.geolocation.clearWatch(tripState.watch)
    }
  }
  if (demo) {
    $('pause').onclick = () => {
      paused = !paused
      $('pause').textContent = paused ? 'Resume' : 'Pause'
    }
    const tick = () => {
      if (paused) return
      const at = guide.total * Math.min(1, elapsed / Math.max(1, route.seconds))
      show(guide.sample(at), at)
      elapsed += 3
    }
    tripState.timer = setInterval(tick, 50)
    tick()
    map.fit()
    return
  }
  map.scale = 0.5
  show(route.line[0], 0)
  tripState.watch = navigator.geolocation.watchPosition(
    async ({ coords }) => {
      if (tripState !== simulation || planning || coords.accuracy > 65) return
      const point = [coords.longitude, coords.latitude]
      if (!inRegion(activeRegion, point)) {
        nearby(point)
        return
      }
      if (
        localStorage.getItem('autoRegion') === 'on' &&
        Object.keys(regions).some((k) => k !== activeRegion && inRegion(k, point))
      )
        nearby(point)
      const match = guide.match(point)
      if (match.offset < Math.max(40, coords.accuracy)) {
        misses = 0
        show(match.point, match.at)
        return
      }
      map.updatePosition(point, tripState.follow)
      if (++misses < 3) return
      misses = 0
      planning = true
      try {
        const outstanding = destinations.filter(
          (_, i) => guide.lengths[route.arrivals[i]] > guide.progress + 12,
        )
        const revised = [['My location', 'GPS', point], ...outstanding]
        const next = await routeFor(
          revised.map((p) => p[2]),
          choice,
        )
        if (simulation !== tripState) return
        destinations = next.order.map((i) => revised[i])
        guide = new Guidance(next)
        route = next
        stops = revised
        renderFields()
        map.routes[choice] = next
        map.draw()
        show(point, 0)
        toast('Route updated from your location.')
      } catch (error) {
        toast(error.message)
      } finally {
        planning = false
      }
    },
    () => toast('Location unavailable. Waiting for a new fix.'),
    geoOptions,
  )
}

$('mic').onclick = () => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
  modal(
    'Voice command',
    Recognition
      ? 'Try “Navigate to Fox Theatre”, “report traffic”, “zoom in”, “recenter” or “end trip”. Your browser may send audio to its speech service.'
      : 'Speech recognition is unavailable in this browser.',
  )
  if (!Recognition) return
  action('Listen once', 'volume-2', () => {
    const listener = new Recognition()
    listener.lang = 'en-US'
    listener.onstart = () => toast('Listening…')
    listener.onerror = () => toast('Voice input unavailable. Check microphone permission.')
    listener.onresult = async (e) => {
      const phrase = e.results[0][0].transcript
        .toLowerCase()
        .trim()
        .replace(/[.!?]$/, '')
      const commands = {
        'zoom in': 'in',
        'zoom out': 'out',
        recenter: 'center',
        'end trip': 'end',
        'new route': 'new',
        pause: 'pause',
        resume: 'pause',
      }
      if (Object.hasOwn(commands, phrase) && $(commands[phrase])) {
        $(commands[phrase]).click()
        return
      }
      const type = Object.keys(kinds).find((kind) => 'report ' + kind.toLowerCase() === phrase)
      if (type && map.position) {
        reportAt(type, map.position)
        return
      }
      if (!simulation && phrase.startsWith('navigate to ')) {
        expand(true)
        const field = $('stops').querySelectorAll('input')[stops.length - 1]
        field.focus()
        field.value = phrase.slice(12)
        field.dispatchEvent(new Event('input'))
      } else toast('Command unavailable.')
    }
    listener.start()
  })
}

async function boot() {
  $('options').hidden = true
  const key = activeRegion
  $('city').textContent = regions[key].name + ', GA'
  $('map').setAttribute(
    'aria-label',
    'Street map of ' + regions[key].name + '. Drag to pan and pinch or scroll to zoom.',
  )
  $('status').textContent = 'Opening ' + regions[key].name + ' map…'
  document.title = 'Pilo · ' + regions[key].name
  const bytes = await openPack(key)
  const pack = await request(null, bytes)
  map = new StreetMap($('map'), pack, center(key))
  map.marker = marker
  map.onGesture = () => {
    if (simulation) simulation.follow = false
  }
  const places = await Promise.all(regions[key].examples.map(search))
  suggestions = places.map((list) => list[0]).filter(Boolean)
  if (!trip) stops = suggestions.slice(0, 2)
  reports = new Reports(key, reportsChanged)
  renderFields()
  await plan()
  const check = () =>
    updatePacks()
      .then((changed) => {
        if (changed) toast('Map updated. Reopen Pilo to use it.')
      })
      .catch(() => {})
  window.addEventListener('online', check)
  setInterval(check, 3600000)
  check()
  if ('serviceWorker' in navigator)
    navigator.serviceWorker.register('/sw.js').catch(() => toast('Offline launch unavailable.'))
}
boot().catch((error) => {
  $('status').textContent = 'Could not open map. ' + error.message
})
