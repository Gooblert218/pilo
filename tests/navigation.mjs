import test from 'node:test'
import assert from 'node:assert/strict'
import { Guidance, Deviation, followScale } from '../web/guidance.js'
import { postedLimit } from '../web/driving.js'
import { mergeResults, streetQuery } from '../web/addresses.js'

test('fast roads widen the view, close decisions tighten it again', () => {
  assert.ok(followScale('car', 30, 800) < followScale('car', 10, 800))
  assert.ok(followScale('car', 30, 50) > followScale('car', 30, 250))
  assert.equal(followScale('walk', 0, 300), followScale('walk', 10, 100))
})

test('lanes and speech follow the next maneuver and adapt to speed', () => {
  const lanes = [
    { valid: false, indications: ['straight'] },
    { valid: true, indications: ['right'] },
  ]
  const guide = new Guidance({
    arrivals: [0, 2],
    line: [
      [-74, 40],
      [-74, 40.01],
      [-73.99, 40.01],
    ],
    steps: [{ index: 1, street: 'Main St', modifier: 'right', lanes }],
  })
  const at = guide.lengths[1]
  assert.equal(guide.directions(at - 700, 30).lanes, null)
  assert.equal(guide.directions(at - 400, 30).lanes, lanes)
  assert.match(guide.directions(at - 400, 30).cue, /approach$/)
  assert.match(guide.directions(at - 400, 10).cue, /ahead$/)
  assert.equal(guide.directions(at - 45, 15).speech, 'Turn right onto Main St')
  assert.equal(guide.directions(at + 1, 10).lanes, null)
})

test('rerouting needs sustained deviation, not an isolated bad fix', () => {
  const dev = new Deviation()
  assert.equal(dev.check(80, 5, 0), 'off')
  assert.equal(dev.check(80, 5, 2000), 'off')
  assert.equal(dev.check(90, 45, 4000), 'uncertain')
  assert.equal(dev.check(80, 5, 6000), 'off')
  assert.equal(dev.check(80, 5, 8000), 'off')
  assert.equal(dev.check(80, 5, 10000), 'reroute')
  assert.equal(dev.check(12, 5, 11000), 'on')
})

test('do not borrow a limit from a crossing or a parallel freeway', () => {
  const road = [
    35,
    [
      [0, -0.002],
      [0, 0.002],
    ],
  ]
  const cross = [
    25,
    [
      [-0.002, 0],
      [0.002, 0],
    ],
  ]
  const parallel = [
    65,
    [
      [0.00002, -0.002],
      [0.00002, 0.002],
    ],
  ]
  assert.equal(postedLimit([road, cross], [0, 0], 0), 35)
  assert.equal(postedLimit([road, cross], [0, 0], 90), 25)
  assert.equal(postedLimit([road, parallel], [0, 0], 0), null)
  assert.equal(postedLimit([[null, road[1]], parallel], [0, 0], 0), null)
  assert.equal(postedLimit([road], [0.0002, 0], 180), null)
})

test('street lookup handles unit numbers and ranks nearby exact points first', () => {
  assert.equal(streetQuery('315 Main St Apt 4B, Miami FL'), '315 Main St, Miami FL')
  assert.equal(streetQuery('315 Main St, Unit #12, Miami FL'), '315 Main St, Miami FL')
  assert.equal(streetQuery('12 East Stevens Rd'), '12 East Stevens Rd')
  const near = ['12 Main St', 'Miami FL', [-80.19, 25.75]]
  const far = ['12 Main St', 'Other City', [-80, 28]]
  const wrong = ['120 Main St', 'Other City', [-80, 28]]
  const estimate = ['12 Main St', 'Estimated parcel', [-80.19, 25.751]]
  assert.deepEqual(mergeResults('12 Main St', [wrong, estimate, far, near], near[2]), [
    near,
    far,
    estimate,
  ])
})
