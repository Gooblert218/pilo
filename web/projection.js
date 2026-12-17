// A local metric projection is sufficient for this city-sized pack.
const X = 92400,
  Y = 111195
export const project = ([lon, lat]) => [(lon + 84.39) * X, (33.77 - lat) * Y]
export const unproject = ([x, y]) => [x / X - 84.39, 33.77 - y / Y]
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
