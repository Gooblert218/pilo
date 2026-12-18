import { DRIVE_SCALE } from './overlay.js'
import { addressSuggestions, mergeResults, streetQuery } from './addresses.js'
import { NationalMap, online, searchUS } from './national.js'
import { distance } from './projection.js'
import { Reports, community, kinds, accountForm, correctionForm } from './community.js'
import { appearanceControl } from './appearance.js'
import { SpeedDisplay, showLanes, turnIcon } from './driving.js'
import { arrivalInfo, editArrival } from './arrival.js'
import { visiblePlaces } from './places.js'
import { Guidance, Deviation, followScale } from './guidance.js'
import {
  regions,
  loadCatalog,
  openPack,
  saved,
  inRegion,
  covering,
  updatePacks,
  center,
} from './regions.js'
import {
  inventory,
  matching,
  pauseSaving,
  saveTrip,
  clearHistory,
  stopSuggestions,
} from './travel-cache.js'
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
let remotePlan = false
let loaded
let loading = Promise.resolve()
function localPlanner(key) {
  loading = loading
    .catch(() => {})
    .then(async () => {
      if (loaded === key) return
      await request(null, await openPack(key))
      loaded = key
    })
  return loading
}
let reports,
  map,
  stops = [null, null],
  mode = trip?.mode ?? 'car',
  choice = trip?.choice ?? 0
let version = 0,
  searchId = 0,
  toastTimer,
  navigation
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
let retryDownload = false
function saveStatus(message, interrupted = false) {
  retryDownload = interrupted
  $('cacheStatus').textContent = $('driveCache').textContent = message
}
let saveTimer
function stopSaving() {
  clearTimeout(saveTimer)
  pauseSaving()
  saveStatus('')
}
function remember(started = false) {
  clearTimeout(saveTimer)
  if (!map.routes.length) return
  const selected = map.routes[choice]
  const record = () => saveTrip(stops, mode, selected, !remotePlan, started, saveStatus)
  if (started) record()
  else {
    pauseSaving()
    saveStatus(localStorage.getItem('saveTrips') === 'off' ? '' : 'Preparing map…')
    saveTimer = setTimeout(record, 450)
  }
}

function restore(item) {
  stopSaving()
  history.replaceState(null, '', location.pathname)
  version++
  stops = item.stops
  mode = item.mode
  choice = 0
  avoid.fill(false)
  renderFields()
  hideResults()
  showRoutes([item.route], true, true)
  $('status').textContent = 'Saved route · ' + new Date(item.used).toLocaleDateString()
}

function navigationSettings() {
  modal('Navigation settings', 'Choose a map appearance. System follows your device.')
  $('dialogBody').append(appearanceControl())
  const label = document.createElement('label')
  label.className = 'avoid'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = localStorage.getItem('speedAlert') === 'on'
  input.onchange = () => localStorage.setItem('speedAlert', input.checked ? 'on' : 'off')
  label.append(input, 'Highlight speed above the mapped limit')
  const note = document.createElement('p')
  note.textContent =
    'Speed limits and lane guidance appear where data is available. Always follow posted signs.'
  $('dialogBody').append(label, note)
}
$('driveSettings').onclick = navigationSettings
function settings() {
  modal(
    'Saved trips',
    'Frequent trips stay on this device. Saved maps follow the route, including nearby streets.',
  )
  action('Navigation settings', 'settings-2', navigationSettings)
  const list = document.createElement('div')
  $('dialogBody').append(list)
  inventory()
    .then(({ rows, bytes }) => {
      for (const item of rows) {
        const button = document.createElement('button')
        button.className = 'choice savedTrip'
        const title = document.createElement('strong')
        title.textContent = item.stops[0][0] + ' → ' + item.stops.at(-1)[0]
        const detail = document.createElement('small')
        detail.textContent =
          modes[item.mode][1] +
          ' · ' +
          miles(item.route) +
          ' · ' +
          (item.ready ? 'Map saved' : 'Partial map')
        button.append(title, detail)
        button.onclick = () => {
          dialog.close()
          restore(item)
        }
        list.append(button)
      }
      const label = document.createElement('p')
      label.textContent = rows.length
        ? rows.length + ' of 12 trips · ' + (bytes / 1e6).toFixed(1) + ' MB of maps'
        : 'Plan a route to save your first trip.'
      list.append(label)
    })
    .catch(() => {
      list.textContent = 'Device storage unavailable.'
    })
  for (const [key, label] of [
    ['saveTrips', 'Save routes and maps automatically'],
    ['autoUpdates', 'Keep local routing data updated'],
  ]) {
    const row = document.createElement('label')
    row.className = 'avoid'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = localStorage.getItem(key) !== 'off'
    input.onchange = () => {
      localStorage.setItem(key, input.checked ? 'on' : 'off')
      if (key === 'saveTrips') {
        if (input.checked) remember()
        else stopSaving()
      }
    }
    row.append(input, label)
    $('dialogBody').append(row)
  }
  action('Clear saved trips and map tiles', 'x', () => {
    modal(
      'Clear saved trips?',
      'Removes saved routes, places from these trips and map tiles on this device. Local routing data stays available.',
    )
    action('Clear this device', 'x', async () => {
      stopSaving()
      localStorage.removeItem('view')
      try {
        await clearHistory()
        toast('Saved trips and tiles cleared.')
      } catch {
        toast('Could not clear device storage.')
      }
    })
  })
  $('dialogBody').lastChild.classList.add('discard')
  const privacy = document.createElement('p')
  privacy.textContent =
    'Pilo requests map tiles from OpenFreeMap. Submitted searches use Photon. When no local route is available, FOSSGIS receives routing coordinates and may log them.'
  $('dialogBody').append(privacy)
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
  if (map && !navigation) map.fit()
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
    if (place?.[1]?.startsWith('Estimated')) {
      input.title = place[1]
      input.value += ' (estimated)'
    }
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
        if (e.key === 'Enter' && input.value.trim()) showResults(i, input.value, true)
        else if (e.key === 'Enter') first?.click()
        else first?.focus()
      }
    }
    $('stops').append(row)
  })
  updateArrival()
  $('add').disabled = stops.length >= 12
  $('swap').disabled = !stops.every(Boolean)
}

function updateArrival(route) {
  const stop = stops.at(-1)
  $('editArrival').hidden = !map?.gl || !stop || !$('results').hidden
  if (stop)
    $('editArrival').querySelector('span').textContent =
      stop[3] || (route && distance(stop[2], route.line.at(-1)) >= 20)
        ? arrivalInfo(stop, route)
        : 'Choose arrival point'
}
$('editArrival').onclick = () => {
  cancelReport()
  editArrival(map, stops.at(-1), mode, (place) => setStop(stops.length - 1, place))
}

function hideResults() {
  searchId++
  $('results').hidden = true
  updateArrival(map?.routes[choice])
  $('options').hidden = !map?.routes.length
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#results, .entry')) hideResults()
})

async function showResults(index, text, submit = false) {
  const id = ++searchId
  $('options').hidden = true
  const box = $('results')
  box.hidden = false
  $('editArrival').hidden = true
  box.replaceChildren()
  try {
    const query = streetQuery(text.trim())
    const near = stops.find((p, i) => i !== index && p)?.[2] ?? map.location?.()
    let results = []
    if (query) {
      if (submit) box.textContent = 'Searching…'
      const addresses = addressSuggestions(query, () => id === searchId, near)
      const remote =
        submit && (navigator.onLine || /^[-.0-9 ,]+$/.test(query))
          ? searchUS(query).catch((error) => ({ error }))
          : Promise.resolve([])
      const prior = await stopSuggestions(query).catch(() => [])
      const known = Object.keys(regions).find((k) =>
        regions[k].examples.some((name) => name.toLowerCase() === query.toLowerCase()),
      )
      const hint =
        known || covering([stops.find(Boolean)?.[2] ?? map.location?.() ?? center('atlanta')])
      if (id !== searchId) return
      if (hint && (hint === loaded || known || (await saved(hint).catch(() => false)))) {
        try {
          await localPlanner(hint)
          if (id !== searchId) return
          results = await search(query)
        } catch {
          /* The remote search button stays available. */
        }
      }
      const [indexed, onlineResults] = await Promise.all([addresses, remote])
      const local = [...indexed, ...results, ...prior, ...visiblePlaces(map.gl, query)]
      if (onlineResults.error && !local.length) throw onlineResults.error
      results = mergeResults(query, [...local, ...(onlineResults.error ? [] : onlineResults)], near)
    }
    if (id !== searchId) return
    box.replaceChildren()
    if (!text && index === 0) {
      const here = document.createElement('button')
      here.innerHTML = icon('locate') + 'Use my location'
      here.onclick = () => useLocation()
      box.append(here)
    }
    if (!text) {
      const pick = document.createElement('button')
      pick.innerHTML = icon('map-pin') + 'Choose on map'
      pick.onclick = () => {
        hideResults()
        toast('Tap a location on the map.')
        $('map').style.cursor = 'crosshair'
        $('map').onclick = (e) => {
          const hits = map.addresses?.pick(e.clientX, e.clientY)
          const point = map.pointAt(e.clientX, e.clientY)
          cancelReport()
          if (hits?.length) {
            if (hits.length === 1) setStop(index, hits[0])
            else chooseAddress(hits, index)
            return
          }
          if (!inRegion('usa', point)) {
            toast('Choose a point within this map.')
            return
          }
          stops[index] = [point[1].toFixed(5) + ', ' + point[0].toFixed(5), 'Map pin', point]
          renderFields()
          plan()
        }
      }
      box.append(pick)
    }
    if (query && !results.length && (submit || !navigator.onLine))
      box.append(
        navigator.onLine
          ? 'No matches. Try including the city and state.'
          : 'No saved matches. Choose a point on the map.',
      )
    for (const result of results.slice(0, 5)) {
      const button = document.createElement('button')
      button.innerHTML = icon('map-pin') + '<span></span>'
      const detail = document.createElement('small')
      const gap = near ? distance(near, result[2]) : null
      detail.textContent = [
        result[1],
        result[3]?.kind,
        gap === null ? null : miles({ meters: gap }),
      ]
        .filter(Boolean)
        .join(' · ')
      button.lastChild.append(result[0], detail)
      button.onclick = () => setStop(index, result)
      box.append(button)
    }
    if (query && !submit && (navigator.onLine || /^[-.0-9 ,]+$/.test(query))) {
      const button = document.createElement('button')
      button.innerHTML = icon('search')
      button.append('Search for “' + query + '”')
      button.onclick = () => showResults(index, text, true)
      box.append(button)
    }
  } catch (error) {
    if (id === searchId) box.textContent = error.message
  }
}
function setStop(index, place) {
  stops[index] = place
  hideResults()
  renderFields()
  plan()
  const empty = stops.indexOf(null)
  if (empty >= 0) focusField(empty)
}
function chooseAddress(hits, index = stops.length - 1) {
  if (!hits?.length || navigation || dialog.open) return
  const [name, detail] = hits[0]
  if (hits.length === 1) {
    modal(name, detail)
    action('Set destination', 'map-pin', () => setStop(index, hits[0]))
    action('Start here', 'locate', () => setStop(0, hits[0]))
    action('Suggest a map correction', 'map-pinned', () => suggestCorrection(hits[0][2]))
  } else {
    modal('Choose an address', detail)
    for (const hit of hits.slice(0, 8)) action(hit[0], 'map-pin', () => setStop(index, hit))
  }
}
function focusField(i) {
  $('stops').querySelectorAll('input')[i].focus()
}

function clearRoutes() {
  map.destination = null
  if (map.addresses) map.addresses.destination = null
  stopSaving()
  version++
  map.routes = []
  map.position = null
  map.draw()
  $('options').hidden = true
  const fromGPS = !stops[0] && stops.slice(1).every(Boolean)
  $('start').textContent = fromGPS ? 'Navigate from my location' : 'Start navigation'
  $('center').setAttribute('aria-label', 'Show my location')
  $('start').disabled = !fromGPS
  $('export').disabled = $('share').disabled = true
  $('swap').disabled = !stops.every(Boolean)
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
  stopSaving()
  const id = ++version
  $('export').disabled = $('share').disabled = $('start').disabled = true
  $('status').textContent = 'Planning…'
  try {
    const points = stops.map((s) => s[2])
    const pack = covering(points)
    let routes
    if (pack) {
      try {
        await localPlanner(pack)
        if (id !== version) return
        routes = await Promise.all(priorities.map((_, i) => routeFor(points, i)))
      } catch (error) {
        if (id !== version) return
        // An unavailable graph can still have a matching trip on this device.
        if (!navigator.onLine && loaded === pack) {
          const item = await matching(stops, mode).catch(() => null)
          if (id !== version) return
          if (!item) throw error
          restore(item)
          return
        }
      }
    }
    const remote = !routes
    if (remote) {
      try {
        if (!navigator.onLine) throw Error('Offline · Open a saved trip or choose nearby stops.')
        routes = await online({ action: 'route', stops: points, mode })
      } catch (error) {
        const item = await matching(stops, mode).catch(() => null)
        if (!item) throw error
        if (id !== version) return
        showRoutes([item.route], true, fit)
        $('status').textContent = 'Using a saved route'
        return
      }
    }
    if (id === version) showRoutes(routes, remote, fit)
  } catch (error) {
    if (id !== version) return
    clearRoutes()
    $('status').textContent = error.message
  }
}

function showRoutes(routes, remote, fit) {
  map.destination = stops.at(-1)
  if (map.addresses)
    map.addresses.destination =
      map.destination[3] || map.destination[1].startsWith('Estimated') ? null : map.destination[2]
  $('center').setAttribute('aria-label', 'Fit route')
  remotePlan = remote
  map.routes = routes
  $('options').hidden = false
  $('options').querySelector('.avoid').hidden = remote
  $('routes').style.setProperty('--count', routes.length)
  $('export').disabled = $('share').disabled = $('start').disabled = false
  $('start').innerHTML = icon('navigation') + 'Start navigation'
  select(Math.min(choice, routes.length - 1), fit)
}

function select(index, fit = false) {
  map.selected = choice = index
  $('routes').replaceChildren()
  map.routes.forEach((r, i) => {
    const symbol = remotePlan ? 'route' : priorities[i].icon
    const name = remotePlan ? (i === 0 ? 'Suggested' : 'Alternate ' + i) : priorities[i].name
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
  updateArrival(map.routes[choice])
  const order = map.routes[choice].order
  const reordered = order.some((v, i) => i !== v)
  $('status').textContent = reordered
    ? 'Stop order · ' +
      order
        .slice(1)
        .map((i) => stops[i][0])
        .join(' → ')
    : remotePlan
      ? 'No live traffic estimates'
      : ''
  remember()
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
  endNavigation()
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
  const url = routeLink(stops, mode, choice, 'usa')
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
function zoomBy(factor) {
  if (navigation) navigation.follow = false
  map.zoom(factor)
}
$('in').onclick = () => zoomBy(1.4)
$('out').onclick = () => zoomBy(1 / 1.4)
$('center').onclick = () => {
  if (navigation && map.position) {
    navigation.follow = true
    map.scale = navigation.scale ?? DRIVE_SCALE
    map.updatePosition(map.position, true)
  } else if (!map.routes.length && map.locate) map.locate()
  else map.fit()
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
    el.setAttribute('aria-label', remotePlan ? 'Route ' + (i + 1) : priorities[i].name + ' route')
    el.onclick = () => {
      if (!navigation) {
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
  if (!navigation && !remotePlan && stops.every(Boolean) && reroute && map.routes.length)
    plan(false)
}
function reportAt(name, point) {
  if (!inRegion('usa', point)) {
    toast('Choose a point in the current map.')
    return
  }
  reports
    .add(name, point)
    .then(() => toast(reports.user ? 'Report shared' : 'Report saved on this device'))
    .catch((error) => toast(error.message))
}
function suggestCorrection(point) {
  if (!reports.user) {
    modal('Suggest a map correction', 'Sign in to send a correction to the server operator.')
    accountForm($('dialogBody'), (user) => {
      reports.user = user
      dialog.close()
      suggestCorrection(point)
    })
    return
  }
  if (!point) {
    toast('Tap the location that needs a correction.')
    $('map').style.cursor = 'crosshair'
    $('map').onclick = (e) => {
      cancelReport()
      suggestCorrection(map.pointAt(e.clientX, e.clientY))
    }
    return
  }
  if (!inRegion('usa', point)) return toast('Choose a location within the US.')
  modal(
    'Suggest a map correction',
    'The server operator will receive your username, this location and your note for review. Leave out personal details.',
  )
  correctionForm($('dialogBody'), point, () => {
    dialog.close()
    toast('Correction sent for review.')
  })
}
$('report').onclick = () => {
  if (map.reports.length >= 64) {
    toast('The map already has 64 active reports.')
    return
  }
  const position = map.position
  const shared = reports.user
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
  if (!position) action('Suggest a map correction', 'map-pinned', () => suggestCorrection())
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
      $('toast').hidden = true
      const point = [coords.longitude, coords.latitude]
      if (!inRegion('usa', point)) {
        toast('GPS is outside US coverage.')
        return
      }
      if (coords.accuracy > 80) {
        toast('Location is too imprecise. Try again outdoors.')
        return
      }
      if (
        start &&
        map.routes.length &&
        (distance(point, map.routes[choice].line[0]) < 40 ||
          (!navigator.onLine && new Guidance(map.routes[choice]).match(point).offset < 40))
      ) {
        begin(point, coords)
        return
      }
      stops[0] = ['My location', 'GPS', point]
      renderFields()
      await plan()
      if (start && version === id + 1 && map.routes.length) begin(point, coords)
      else if (!start && stops.includes(null)) focusField(stops.indexOf(null))
    },
    () => toast('Could not get a location. Check location permission and try again.'),
    geoOptions,
  )
}
function endNavigation() {
  if (!navigation) return
  window.speechSynthesis?.cancel()
  if (navigation.watch !== undefined) navigator.geolocation.clearWatch(navigation.watch)
  navigation.lock?.release()
  navigation.speedDisplay.hide()
  navigation = null
  document.body.classList.remove('driving')
  $('new').before($('mic'))
  $('drive').hidden = $('maneuver').hidden = true
  $('plan').hidden = false
  $('center').setAttribute('aria-label', 'Fit route')
  map.position = null
  map.fit()
}
$('start').onclick = () => {
  modal(
    'Start navigation',
    'Use your current location and follow GPS while Pilo is open. This build is for passenger testing. Directions can miss restrictions, closures and lane changes.' +
      ' Outside local coverage, planning and rerouting send coordinates to the routing service.',
  )
  action('Use my location', 'locate', () => useLocation(true))
}

async function keepAwake() {
  const session = navigation
  if (!session || session.arrived || document.hidden || !navigator.wakeLock) return
  try {
    const lock = await navigator.wakeLock.request('screen')
    if (session !== navigation || session.arrived) lock.release()
    else session.lock = lock
  } catch {
    /* Some platforms decline wake locks in low power mode. */
  }
}
document.addEventListener('visibilitychange', keepAwake)

function begin(firstFix, coords) {
  cancelReport()
  expand(true)
  const tripState = (navigation = { follow: true, speedDisplay: new SpeedDisplay() })
  const deviation = new Deviation()
  let speed = 0
  const spokenCues = new Set()
  function updateSpeed(fix, match) {
    speed = Number.isFinite(fix.speed) && fix.speed > 0 ? fix.speed : 0
    if (mode === 'car') tripState.speedDisplay.update(fix.speed, match, fix.accuracy)
  }
  keepAwake()
  remember(true)
  let route = map.routes[choice],
    guide = new Guidance(route)
  let destinations = route.order.map((i) => stops[i])
  $('plan').hidden = true
  $('drive').hidden = $('maneuver').hidden = false
  document.body.classList.add('driving')
  $('voice').after($('mic'))
  $('center').setAttribute('aria-label', 'Recenter on my location')
  $('send').onclick = share
  $('gpx').onclick = () => exportTrack(route, stops)
  $('end').onclick = () => {
    endNavigation()
    plan()
  }
  let voice = null,
    planning = false,
    retryAfter = 0
  $('voice').setAttribute('aria-pressed', 'false')
  $('voice').innerHTML = icon('volume-x')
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
      spokenCues.clear()
    }
    $('voice').setAttribute('aria-pressed', Boolean(voice))
    $('voice').innerHTML = icon(voice ? 'volume-2' : 'volume-x')
  }
  function show(point, at) {
    const { text, units, remaining, cue, meters, speech, lanes, modifier } = guide.directions(
      at,
      speed,
    )
    const scale = followScale(mode, speed, meters)
    map.turnMeters = meters
    tripState.scale = tripState.scale ? 0.55 * tripState.scale + 0.45 * scale : scale
    if (tripState.follow) map.scale = tripState.scale
    showLanes(mode === 'car' ? lanes : null)
    $('tripProgress').firstChild.style.transform =
      'scaleX(' + Math.max(0, 1 - remaining / (guide.total || 1)) + ')'
    const destination = destinations.at(-1)
    $('arrivalAddress').hidden = remaining > 220
    $('arrivalAddress').textContent =
      (destination[1].startsWith('Estimated') ? 'Estimated · ' : '') + destination[0]
    const note = arrivalInfo(destination, route)
    $('lastStretch').hidden = remaining > 220 || (!destination[3] && !note.includes('Route ends'))
    $('lastStretch').textContent = note
    const shortOfPin = !remaining && distance(destination[2], route.line.at(-1)) >= 20
    $('street').textContent = shortOfPin ? 'End of route' : text
    $('turnDistance').textContent = units?.replace(/^in /, '') || 'Destination'
    $('turnIcon').innerHTML = turnIcon(text, modifier, icon)
    const seconds = (remaining / guide.total) * route.seconds
    $('eta').textContent = new Date(Date.now() + seconds * 1000).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    })
    $('remaining').textContent = remaining
      ? minutes({ seconds }) + ' min · ' + miles({ meters: remaining })
      : 'Trip complete'
    if (
      voice &&
      !spokenCues.has(cue) &&
      (!window.speechSynthesis.speaking || cue === 'arrival' || cue.endsWith('/near'))
    ) {
      if (window.speechSynthesis.speaking) window.speechSynthesis.cancel()
      const utterance = new SpeechSynthesisUtterance(
        shortOfPin ? 'End of route. Check the pin for your destination.' : speech,
      )
      utterance.voice = voice
      window.speechSynthesis.speak(utterance)
      spokenCues.add(cue)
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
      tripState.arrived = true
      tripState.speedDisplay.hide()
      if (tripState.watch !== undefined) navigator.geolocation.clearWatch(tripState.watch)
      tripState.lock?.release()
    }
  }
  map.scale = DRIVE_SCALE
  map.position = firstFix
  map.draw()
  const initial = guide.match(firstFix)
  map.bearing = initial.bearing
  updateSpeed(coords, initial)
  show(firstFix, initial.offset < 40 ? initial.at : 0)
  if (tripState.arrived) return
  function weakSignal() {
    if (tripState !== navigation || tripState.arrived) return
    deviation.count = 0
    tripState.speedDisplay.hide()
    showLanes(null)
    $('arrivalAddress').hidden = $('lastStretch').hidden = true
    $('turnIcon').innerHTML = icon('locate')
    $('street').textContent = 'Checking your position'
    $('turnDistance').textContent = 'Weak GPS'
  }
  tripState.watch = navigator.geolocation.watchPosition(
    async ({ coords }) => {
      if (tripState !== navigation || tripState.arrived || planning) return
      if (coords.accuracy > 65) return weakSignal()
      const point = [coords.longitude, coords.latitude]
      if (!inRegion('usa', point)) return
      const match = guide.match(point)
      map.bearing =
        Number.isFinite(coords.heading) && coords.speed > 1 ? coords.heading : match.bearing
      const status = deviation.check(match.offset, coords.accuracy, Date.now())
      updateSpeed(coords, status === 'on' ? match : null)
      if (status === 'on') {
        show(match.point, match.at)
        return
      }
      showLanes(null)
      $('arrivalAddress').hidden = $('lastStretch').hidden = true
      $('turnIcon').innerHTML = icon('locate')
      map.updatePosition(point, tripState.follow)
      $('street').textContent = 'Checking your position'
      $('turnDistance').textContent = status === 'uncertain' ? 'Weak GPS' : 'Off route'
      if (status !== 'reroute' || Date.now() < retryAfter) return
      $('street').textContent = 'Finding a new route'
      deviation.count = 0
      planning = true
      try {
        const outstanding = destinations.filter(
          (_, i) => guide.lengths[route.arrivals[i]] > guide.progress + 12,
        )
        const revised = [['My location', 'GPS', point], ...outstanding]
        const points = revised.map((p) => p[2])
        const local = covering(points)
        if (local) await localPlanner(local)
        if (navigation !== tripState) return
        const updated = !local ? await online({ action: 'route', mode, stops: points }) : null
        const next = updated ? updated[0] : await routeFor(points, choice)
        if (navigation !== tripState) return
        destinations = next.order.map((i) => revised[i])
        guide = new Guidance(next)
        spokenCues.clear()
        route = next
        stops = revised
        renderFields()
        if (updated) {
          map.routes = updated
          map.selected = choice = 0
        } else map.routes[choice] = next
        remotePlan = !local
        remember()
        map.bearing = guide.match(point).bearing
        map.draw()
        show(point, 0)
        toast('Route updated from your location.')
      } catch (error) {
        if (navigation !== tripState) return
        retryAfter = Date.now() + 15000
        $('street').textContent = 'Waiting to reroute'
        toast(error.message)
      } finally {
        planning = false
      }
    },
    weakSignal,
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
      if (!navigation && phrase.startsWith('navigate to ')) {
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
  await loadCatalog()
  try {
    map = await NationalMap.create($('map'), toast)
  } catch (error) {
    const key = covering([trip?.stops[0][2] ?? center('atlanta')])
    if (!key) throw error
    const canvas = document.createElement('canvas')
    canvas.id = 'map'
    $('map').replaceWith(canvas)
    const pack = await request(null, await openPack(key))
    loaded = key
    map = new StreetMap(canvas, pack, center(key))
    toast('WebGL unavailable. Showing local streets only.')
  }
  map.marker = marker
  map.onAddress = chooseAddress
  map.onGesture = () => {
    if (navigation) navigation.follow = false
  }
  if (trip) stops = trip.stops
  reports = new Reports('usa', reportsChanged)
  renderFields()
  await plan()
  if (!map.routes.length) map.fit()

  const check = () =>
    updatePacks()
      .then((changed) => {
        if (changed) toast('Map updated. Reopen Pilo to use it.')
      })
      .catch(() => {})
  window.addEventListener('online', () => {
    check()
    if (retryDownload) remember()
  })
  setInterval(check, 3600000)
  check()
}
boot().catch((error) => {
  $('status').textContent = 'Could not open map. ' + error.message
})
