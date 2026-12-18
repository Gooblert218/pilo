import assert from 'node:assert/strict'
import test from 'node:test'
import { placeNumbers, contains } from '../web/footprints.js'
import { distance } from '../web/projection.js'

const origin = [-84, 34]
const pos = (x, y) => [origin[0] + x / 92200, origin[1] + y / 111195]
const rect = (x, y, w, h) => [pos(x, y), pos(x + w, y), pos(x + w, y + h), pos(x, y + h), pos(x, y)]
const roof = (outer, ...holes) => ({
  geometry: { type: 'Polygon', coordinates: [outer, ...holes] },
})
const house = roof(rect(0, 0, 16, 12))
const address = (x, y, number = 12) => [number + ' Main St', 'Town, GA', pos(x, y)]

test('center a single label without changing the address or routing point', () => {
  const row = address(2, 1)
  const [label] = placeNumbers([row], [house, house], origin)
  assert.deepEqual(row[2], pos(2, 1))
  assert.equal(label.row, row)
  assert.ok(distance(label.point, pos(8, 6)) < 0.01)
})

test('a missing footprint must not attach the address to the neighboring roof', () => {
  const row = address(-1, 6)
  for (const buildings of [[], [house], [house, roof(rect(-18, 0, 16, 12))]]) {
    assert.equal(placeNumbers([row], buildings, origin)[0].point, row[2])
  }
})

test('keep shared-building numbers apart and respect separate multipolygon parts', () => {
  const block = {
    geometry: {
      type: 'MultiPolygon',
      coordinates: [house.geometry.coordinates, [rect(30, 0, 16, 12)]],
    },
  }
  const rows = [address(4, 6), address(11, 6, 14), address(31, 2, 16)]
  const labels = placeNumbers(rows, [block], origin)
  assert.equal(labels[0].point, rows[0][2])
  assert.equal(labels[1].point, rows[1][2])
  assert.ok(distance(labels[2].point, pos(38, 6)) < 0.01)
})

test('avoid courtyards, uncertain overlaps, and parcel estimates', () => {
  const courtyard = roof(rect(0, 0, 16, 12), rect(6, 4, 4, 4))
  const row = address(1, 6)
  assert.ok(
    contains(placeNumbers([row], [courtyard], origin)[0].point, courtyard.geometry.coordinates),
  )
  const hole = address(8, 6)
  assert.equal(placeNumbers([hole], [courtyard], origin)[0].point, hole[2])
  assert.equal(placeNumbers([row], [house, courtyard], origin)[0].point, row[2])
  row[1] = 'Estimated parcel'
  assert.equal(placeNumbers([row], [house], origin)[0].point, row[2])
})
