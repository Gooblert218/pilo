const system = matchMedia('(prefers-color-scheme: dark)')
export function appearance() {
  return localStorage.getItem('appearance') || 'auto'
}

function apply() {
  const dark = appearance() === 'night' || (appearance() === 'auto' && system.matches)
  document.documentElement.dataset.theme = dark ? 'night' : 'day'
  document.querySelector('meta[name=theme-color]').content = dark ? '#182334' : '#ffffff'
  window.dispatchEvent(new Event('appearancechange'))
}
system.addEventListener('change', apply)
apply()

export function appearanceControl() {
  const group = document.createElement('div')
  group.className = 'segment'
  group.setAttribute('aria-label', 'Map appearance')
  for (const [value, label] of [
    ['auto', 'System'],
    ['day', 'Day'],
    ['night', 'Night'],
  ]) {
    const button = document.createElement('button')
    button.textContent = label
    button.setAttribute('aria-pressed', appearance() === value)
    button.onclick = () => {
      localStorage.setItem('appearance', value)
      for (const other of group.children) other.setAttribute('aria-pressed', other === button)
      apply()
    }
    group.append(button)
  }
  return group
}

// Change paint in place so the current camera, route, labels and tile
// requests survive a theme change during navigation.
export function mapPalette(map, style, night) {
  const palette = style.layers.filter((l) => night[l.id]).map((l) => [l.id, l.paint, night[l.id]])
  palette.push([
    'address-labels',
    style.layers.find((l) => l.id === 'numbers').paint,
    night.numbers,
  ])
  for (const active of [true, false]) {
    const id = 'route-' + active
    palette.push(
      [id + 'border', { 'line-color': '#ffffff' }, { 'line-color': '#0c1b30' }],
      [
        id + 'layer',
        { 'line-color': active ? '#1a61ff' : '#8a99bd' },
        { 'line-color': active ? '#519aff' : '#62738b' },
      ],
    )
  }
  const update = () => {
    const dark = document.documentElement.dataset.theme === 'night'
    for (const [id, day, night] of palette) {
      if (!map.getLayer(id)) continue
      for (const key of Object.keys(night)) map.setPaintProperty(id, key, (dark ? night : day)[key])
    }
  }
  map.on('style.load', update)
  window.addEventListener('appearancechange', update)
}
