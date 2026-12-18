// All local map layers share a tangent plane centered on the active pack.
const Y = 111195
let origin = [-84.39, 33.77],
  X = 92400
export function setOrigin(point) {
  origin = point
  X = Y * Math.cos((point[1] * Math.PI) / 180)
}
export const project = ([lon, lat]) => [(lon - origin[0]) * X, (origin[1] - lat) * Y]
export const unproject = ([x, y]) => [x / X + origin[0], origin[1] - y / Y]
export const eastScale = (lat) => (Y * Math.cos((lat * Math.PI) / 180)) / X
export function distance(a, b) {
  const east = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) * Math.PI) / 360)
  return Math.hypot(east, b[1] - a[1]) * Y
}
export function shape(points) {
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity
  for (const [x, y] of points) {
    left = Math.min(x, left)
    right = Math.max(x, right)
    top = Math.min(y, top)
    bottom = Math.max(y, bottom)
  }
  return { left, right, top, bottom, points }
}

export function distances(line) {
  const result = [0]
  for (let i = 1; i < line.length; i++) {
    result.push(result.at(-1) + distance(line[i], line[i - 1]))
  }
  return result
}
