// Lines and areas keyed point by point, so new data that slides along x tweens as a scroll (marks.js
// scrollTween): kept points move along, new ones come in from past the box's end and leaving ones go
// out past the other, the line cut at the box's ends meanwhile.
import { afterAll, describe, expect, it } from 'vitest'
import { Scene } from '../src/index.js'
import { chart } from '../src/charts/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

/** Rows x = from..from+n-1 in each series, y from x. */
const rows = (from, n = 10, series = ['a', 'b']) => series.flatMap((s, k) => Array.from({ length: n }, (_, i) => ({ x: from + i, s, y: 10 + k * 5 + ((from + i) % 4) })))
const make = (mark = 'line', data = rows(0)) => {
  const scene = new Scene()
  const c = /** @type {any} */ (scene.add(chart({ mark, data, x: { field: 'x', scale: { nice: false } }, y: { field: 'y', scale: { domain: [0, 30] } }, color: 's' })))
  scene.update(1 / 60, 0)
  return { scene, c }
}
/** Advance the chart's clock by s seconds. */
const run = (scene, s, t = { now: 0 }) => {
  for (let k = 0; k < Math.round(s * 60); k++) scene.update(1 / 60, (t.now += 1 / 60))
}
const linesOf = (c) => c.marks.find((m) => m.constructor.type === 'lines')
const dotsOf = (c) => c.marks.find((m) => m.constructor.type === 'points')
/** The x of each line vertex drawn. */
const xs = (c) => [...linesOf(c).geometry.positions.subarray(0, linesOf(c).geometry.drawnVertices * 3)].filter((_, i) => i % 3 === 0)
/** Where the dot for a row is drawn, or undefined. */
const dotX = (c, pred) => {
  const dots = dotsOf(c), i = dots.data.findIndex(pred)
  return i < 0 ? undefined : dots.geometry.positions[i * 3]
}

describe('a line keyed by x', () => {
  it('scrolls when the window slides: kept points move left, the newest comes in at the right', () => {
    const { scene, c } = make()
    const [lo, hi] = c.scales.x.range
    const at5 = dotX(c, (r) => r.x === 5 && r.s === 'a')
    c.update(rows(1))
    // straight after: nothing has moved yet, and nothing is drawn past the box's ends
    expect(dotX(c, (r) => r.x === 5 && r.s === 'a')).toBeCloseTo(at5, 5)
    expect(Math.max(...xs(c))).toBeLessThanOrEqual(hi + 1e-5)
    expect(Math.min(...xs(c))).toBeGreaterThanOrEqual(lo - 1e-5)
    // the new point is not drawn yet: it is past the right end
    expect(dotX(c, (r) => r.x === 10)).toBeUndefined()
    const t = { now: 0 }
    run(scene, 0.15, t)
    const mid = dotX(c, (r) => r.x === 5 && r.s === 'a')
    expect(mid).toBeLessThan(at5)
    expect(Math.max(...xs(c))).toBeLessThanOrEqual(hi + 1e-5)
    expect(Math.min(...xs(c))).toBeGreaterThanOrEqual(lo - 1e-5)
    run(scene, 1, t)
    // at the end: x = 5 where x = 4 was, the new point at the right end, the oldest gone
    expect(dotX(c, (r) => r.x === 5 && r.s === 'a')).toBeCloseTo(c.scales.x(5), 5)
    expect(dotX(c, (r) => r.x === 10 && r.s === 'a')).toBeCloseTo(hi, 5)
    expect(dotX(c, (r) => r.x === 0)).toBeUndefined()
    expect(dotsOf(c).data.length).toBe(20)
  })

  it('keeps its dots the size the data gives them through a scroll, which carries a point more', () => {
    const { scene, c } = make('line', rows(0, 40))
    expect(dotsOf(c).material.size).toBe(7)
    c.update(rows(1, 40))
    run(scene, 0.2)
    expect(dotsOf(c).material.size).toBe(7)
    c.update(rows(0, 41))
    run(scene, 1)
    expect(dotsOf(c).material.size).toBe(4)
  })

  it('moves every point by the same step as it scrolls - a slide, not a ripple', () => {
    const { scene, c } = make()
    c.update(rows(1))
    run(scene, 0.2)
    const a = dotX(c, (r) => r.x === 3 && r.s === 'a'), b = dotX(c, (r) => r.x === 7 && r.s === 'a')
    const step = c.scales.x(1) - c.scales.x(0)
    // four steps apart throughout
    expect(b - a).toBeCloseTo(4 * step, 4)
  })

  it('grows from its old end when a point is added, rather than snapping', () => {
    const { scene, c } = make()
    const [, hi] = c.scales.x.range
    const at9 = dotX(c, (r) => r.x === 9 && r.s === 'b')
    c.update([...rows(0), { x: 10, s: 'a', y: 12 }, { x: 10, s: 'b', y: 18 }])
    // the last point is where it was, at the right end; the axis now reaches 10, so it moves in
    expect(dotX(c, (r) => r.x === 9 && r.s === 'b')).toBeCloseTo(at9, 5)
    expect(at9).toBeCloseTo(hi, 5)
    run(scene, 1)
    expect(dotX(c, (r) => r.x === 9 && r.s === 'b')).toBeLessThan(at9)
    expect(dotX(c, (r) => r.x === 10 && r.s === 'b')).toBeCloseTo(hi, 5)
  })

  it('takes a series that appears or goes', () => {
    const { scene, c } = make()
    c.update(rows(0, 10, ['a', 'b', 'c']))
    run(scene, 1)
    expect(dotsOf(c).data.length).toBe(30)
    c.update(rows(0, 10, ['a']))
    run(scene, 1)
    expect(dotsOf(c).data.length).toBe(10)
    expect(linesOf(c).geometry.drawnVertices).toBe(9 * 2)
  })

  it('scrolls an area too, its fill cut at the box with its line', () => {
    const { scene, c } = make('area')
    const [lo, hi] = c.scales.x.range
    c.update(rows(1))
    run(scene, 0.2)
    const fill = c.marks.find((m) => m.constructor.type === 'mesh')
    const fx = [...fill.geometry.positions].filter((_, i) => i % 3 === 0)
    expect(Math.max(...fx)).toBeLessThanOrEqual(hi + 1e-5)
    expect(Math.min(...fx)).toBeGreaterThanOrEqual(lo - 1e-5)
    // the fill reaches the box's left end while the oldest point leaves through it
    expect(Math.min(...fx)).toBeCloseTo(lo, 4)
  })
})
