// A long line or area series is drawn as the lowest and highest point in each bucket of x (decimate.js):
// a spike keeps its height, a short series is drawn whole, and the buckets are pinned to x values so a
// series that scrolls keeps the same points from one append to the next.
import { afterAll, describe, expect, it } from 'vitest'
import { Scene } from '../src/index.js'
import { chart } from '../src/charts/index.js'
import { DECIMATE_OVER, bucketWidth, decimate } from '../src/charts/decimate.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

// a wavy series with a one-point spike at x = 7,777
const wave = (from, n, s = 'a') => Array.from({ length: n }, (_, i) => ({ x: from + i, s, y: x0(from + i) }))
const x0 = (x) => (x === 7777 ? 500 : x === 3333 ? -400 : 50 + 30 * Math.sin(x / 40) + ((x * 7919) % 13))
const make = (spec) => {
  const scene = new Scene()
  const c = /** @type {any} */ (scene.add(chart({ mark: 'line', x: 'x', y: 'y', color: 's', ...spec })))
  scene.update(1 / 60, 0)
  const t = { now: 0 }
  const run = (/** @type {number} */ s) => {
    for (let k = 0; k < Math.round(s * 60); k++) scene.update(1 / 60, (t.now += 1 / 60))
  }
  run(1)
  return { c, run }
}
const dotsOf = (c) => c.marks.find((m) => m.data)
const drawn = (c, s = 'a') => dotsOf(c).data.filter((r) => r.s === s)

describe('decimated lines', () => {
  it('draws a long series as a bucket of x a pixel or two wide, its spikes kept', () => {
    const { c } = make({ data: wave(0, 20000) })
    const rows = drawn(c)
    expect(rows.length).toBeLessThan(2100)
    expect(rows.length).toBeGreaterThan(700)
    const ys = rows.map((r) => r.y)
    expect(Math.max(...ys)).toBe(500)
    expect(Math.min(...ys)).toBe(-400)
    // the ends, and x order
    expect(rows[0].x).toBe(0)
    expect(rows[rows.length - 1].x).toBe(19999)
    expect(rows.every((r, i) => i === 0 || r.x > rows[i - 1].x)).toBe(true)
    // the line drawn through the same points
    expect(c.marks[0].geometry.drawnVertices).toBe((rows.length - 1) * 2)
  })

  it('draws a short series whole, beside a long one', () => {
    const { c } = make({ data: [...wave(0, 20000), ...wave(0, DECIMATE_OVER, 'b')] })
    expect(drawn(c, 'b')).toHaveLength(DECIMATE_OVER)
    expect(drawn(c, 'a').length).toBeLessThan(2100)
  })

  it('draws every point with decimate: false, and checks the option', () => {
    const { c } = make({ data: wave(0, 5000), decimate: false })
    expect(drawn(c)).toHaveLength(5000)
    expect(() => chart({ mark: 'line', data: wave(0, 5), x: 'x', y: 'y', decimate: 'yes' })).toThrow(/'decimate' is true or false/)
  })

  it('keeps the same points in a bucket as a window scrolls', () => {
    const { c, run } = make({ data: wave(0, 10000) })
    c.append(wave(10000, 1), { window: 10000 })
    run(1)
    const before = new Set(drawn(c).map((r) => r.x))
    c.append(wave(10001, 25))
    run(1)
    const after = new Set(drawn(c).map((r) => r.x))
    // away from the ends, what is drawn is what was drawn
    const middle = (set) => [...set].filter((x) => x > 2000 && x < 9000)
    expect(middle(after).length).toBeGreaterThan(500)
    expect(middle(after)).toEqual(middle(before))
    expect(after.has(10025)).toBe(true)
  })

  it('buckets dates and a log axis', () => {
    const start = Date.UTC(2026, 0, 1)
    const dated = wave(0, 8000).map((r) => ({ ...r, x: new Date(start + r.x * 1000) }))
    const t = make({ data: dated })
    expect(drawn(t.c).length).toBeLessThan(2100)
    expect(Math.max(...drawn(t.c).map((r) => r.y))).toBe(500)
    const log = make({ data: wave(1, 8000), x: { field: 'x', scale: { type: 'log' } } })
    expect(drawn(log.c).length).toBeLessThan(2100)
    expect(Math.max(...drawn(log.c).map((r) => r.y))).toBe(500)
  })

  it('stacks areas on every point before it decimates', () => {
    const flat = (s, y) => Array.from({ length: 5000 }, (_, i) => ({ x: i, s, y }))
    const { c } = make({ mark: 'area', data: [...flat('a', 1), ...flat('b', 2)], stack: true })
    const lines = c.marks[1].geometry
    const ys = new Set()
    for (let v = 0; v < lines.drawnVertices; v++) ys.add(Math.round(lines.positions[v * 3 + 1] * 1e4))
    // two lines, each level: at 1 and at 3
    expect(ys.size).toBe(2)
  })
})

describe('decimate()', () => {
  it('keeps the first and last, and the lowest and highest of each bucket in x order', () => {
    const n = DECIMATE_OVER + 7
    const state = new Float32Array(n * 4)
    for (let i = 0; i < n; i++) state[i * 4 + 1] = (i * 37) % 11
    const cut = /** @type {any} */ (decimate([n], (i) => i, state, 4, 100))
    const keep = [...cut.keep]
    expect(keep[0]).toBe(0)
    expect(keep[keep.length - 1]).toBe(n - 1)
    expect(keep.every((j, i) => i === 0 || j > keep[i - 1])).toBe(true)
    expect(cut.lengths).toEqual([keep.length])
    // each bucket of 100 between the ends: two points, its lowest and highest
    const inBucket = keep.filter((j) => j >= 100 && j < 200)
    expect(inBucket).toHaveLength(2)
    expect(inBucket.map((j) => state[j * 4 + 1]).sort()).toEqual([0, 10])
  })

  it('leaves short series alone, and picks a width that holds while the span wavers', () => {
    expect(decimate([10, 20], (i) => i, new Float32Array(120), 4, 1)).toBeNull()
    const w = bucketWidth(10000)
    expect(Math.log2(w) % 1).toBe(0)
    expect(10000 / w).toBeGreaterThan(350)
    expect(10000 / w).toBeLessThan(710)
    expect(bucketWidth(10000 * 1.3, w)).toBe(w)
    expect(bucketWidth(10000 * 3, w)).not.toBe(w)
    expect(bucketWidth(0)).toBe(0)
  })
})
