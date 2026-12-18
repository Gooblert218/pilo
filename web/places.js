// A small set of category glyphs drawn once per style, at double density.
// Label collisions and viewport filtering stay in MapLibre's worker.
const symbols = {
  parking: ['#3878c8', 'M7 16V4h4a4 4 0 0 1 0 8H7'],
  fuel: ['#117f80', 'M4 16V4h8v12M4 9h8M12 10h2v4a1.5 1.5 0 0 0 3 0V7l-2-2'],
  food: ['#bf623b', 'M5 4v5h5V4M7.5 4v12M15 4q-3 3-2 7h2V4v12'],
  care: ['#b24666', 'M10 5v10M5 10h10'],
  shop: ['#8361aa', 'M5 8h10l1 8H4L5 8M8 8V6a2 2 0 0 1 4 0v2'],
}
export function installPlaces(map) {
  for (const [kind, [color, path]] of Object.entries(symbols)) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 40
    const c = canvas.getContext('2d')
    c.scale(2, 2)
    c.fillStyle = color
    c.strokeStyle = 'white'
    c.lineCap = 'round'
    c.lineJoin = 'round'
    c.beginPath()
    c.arc(10, 10, 9.4, 0, Math.PI * 2)
    c.fill()
    c.stroke()
    c.lineWidth = 1.65
    c.stroke(new Path2D(path))
    map.addImage('poi-' + kind, c.getImageData(0, 0, 40, 40), { pixelRatio: 2 })
  }
  const category = [
    'match',
    ['get', 'class'],
    'parking',
    'poi-parking',
    'fuel',
    'poi-fuel',
    ['restaurant', 'fast_food', 'cafe', 'bar', 'food_court'],
    'poi-food',
    ['pharmacy', 'hospital', 'clinic'],
    'poi-care',
    ['shop', 'grocery', 'supermarket'],
    'poi-shop',
    '',
  ]
  map.setLayoutProperty('sites', 'icon-image', category)
  map.setLayoutProperty('sites', 'icon-optional', true)
  map.setLayoutProperty('sites', 'text-optional', true)
  map.setLayoutProperty('sites', 'text-offset', [
    'case',
    ['==', category, ''],
    ['literal', [0, 0]],
    ['literal', [0, 1.5]],
  ])
  map.setLayoutProperty('sites', 'text-anchor', 'top')
}

function place(feature) {
  const p = feature.properties
  const type = (p.subclass || p.class || 'Place').replaceAll('_', ' ')
  const name = p['name:en'] || p.name
  if (!name || feature.geometry.type !== 'Point') return null
  return [name, type[0].toUpperCase() + type.slice(1), feature.geometry.coordinates]
}

export function visiblePlaces(map, query) {
  if (!map?.getLayer('sites') || map.getZoom() < 14 || query.length < 2) return []
  const words = query.toLowerCase().split(/\s+/)
  return map
    .queryRenderedFeatures({ layers: ['sites'] })
    .map(place)
    .filter(
      (row) => row && words.every((word) => (row[0] + ' ' + row[1]).toLowerCase().includes(word)),
    )
}

export function placeAt(map, point) {
  if (!map.getLayer('sites')) return []
  return map
    .queryRenderedFeatures(point, { layers: ['sites'] })
    .map(place)
    .filter(Boolean)
    .slice(0, 1)
}
