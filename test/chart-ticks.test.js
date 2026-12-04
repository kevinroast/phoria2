// A chart that tweens moves its axes with its data (axes.js chartFrame from/was, frameAt): a tick the
// axis keeps goes from where it is drawn to its new place in step with the marks, a new one comes in
// from where the old axis put it and fades in, one the axis drops goes out past the box's end and fades
// out - and none is drawn outside the box.
import { afterAll, describe, expect, it } from 'vitest'
import { Scene } from '../src/index.js'
import { chart } from '../src/charts/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

/** Rows x = from..from+n-1 in each series. */
const rows = (from, n = 10, series = ['a', 'b']) => series.flatMap((s, k) => Array.from({ length: n }, (_, i) => ({ x: from + i, s, y: 10 + k * 5 + ((from + i) % 4) })))
const make = (options = {}) => {
  const scene = new Scene()
  const c = /** @type {any} */ (scene.add(chart({ mark: 'line', data: rows(0), x: { field: 'x', scale: { nice: false } }, y: { field: 'y', scale: { domain: [0, 30] } }, color: 's',
    transition: { duration: 1, ease: 'linear' }, ...options })))
  scene.update(1 / 60, 0)
  return { scene, c }
}
/** Advance the chart's clock by s seconds. */
const run = (scene, s, t = { now: 0 }) => {
  for (let k = 0; k < Math.round(s * 60); k++) scene.update(1 / 60, (t.now += 1 / 60))
}
const frameOf = (c) => c.children.find((n) => n.name === 'axes')
/** The frame's x tick labels with this text: one per edge they can be drawn on. */
const xTicks = (c, text) => {
  const out = []
  frameOf(c).traverse((n) => { if (n.isLabel && n.place === 'below' && n.className.includes('axis-tick') && n.text === text) out.push(n) })
  return out
}
const dotX = (c, pred) => {
  const dots = c.marks.find((m) => m.constructor.type === 'points'), i = dots.data.findIndex(pred)
  return i < 0 ? undefined : dots.geometry.positions[i * 3]
}
/** The x of every gridline and border vertex the frame draws. */
const gridXs = (c) => {
  const out = []
  frameOf(c).traverse((n) => { if (n.constructor.type === 'lines') out.push(...[...n.geometry.positions].filter((_, i) => i % 3 === 0)) })
  return out
}

describe('ticks that move with the data', () => {
  it('keeps a tick the axis keeps - its label too - and moves it in step with the marks', () => {
    const { scene, c } = make()
    const [four] = xTicks(c, '4')
    const was = four.position[0]
    expect(was).toBeCloseTo(c.scales.x(4), 5)
    c.update(rows(1))
    // the same label, so its element stays on the page; not moved yet
    expect(xTicks(c, '4')[0]).toBe(four)
    expect(four.position[0]).toBeCloseTo(was, 5)
    const t = { now: 0 }
    run(scene, 0.4, t)
    // part way: where the dot for x = 4 is
    expect(four.position[0]).toBeLessThan(was)
    expect(four.position[0]).toBeCloseTo(dotX(c, (r) => r.x === 4 && r.s === 'a'), 4)
    run(scene, 1, t)
    expect(four.position[0]).toBeCloseTo(c.scales.x(4), 5)
    expect(four.fade).toBe(1)
  })

  it('brings a new tick in from past the end and takes a dropped one out past the other', () => {
    const { scene, c } = make()
    const [hi] = [c.scales.x.range[1]]
    // 0..9 has ticks 0, 2, .. 8; 1..10 has 2, .. 10
    expect(xTicks(c, '10')).toHaveLength(0)
    c.update(rows(1))
    const [ten] = xTicks(c, '10'), [zero] = xTicks(c, '0')
    // the new one starts where the old axis put 10 - past the right end - so isn't drawn
    expect(ten.position[0]).toBeGreaterThan(hi)
    expect(ten.fade).toBe(0)
    expect(zero.fade).toBe(1)
    const t = { now: 0 }
    run(scene, 0.75, t)
    // a step along at the data's pace: 10 reaches the end only as the move ends, as the data does
    expect(ten.position[0]).toBeGreaterThan(hi)
    expect(ten.position[0]).toBeLessThan(hi + (c.scales.x(1) - c.scales.x(0)) / 2)
    expect(ten.fade).toBe(0)
    // 0 has slid out past the left end
    expect(zero.position[0]).toBeLessThan(c.scales.x.range[0])
    expect(zero.fade).toBe(0)
    run(scene, 1, t)
    expect(ten.position[0]).toBeCloseTo(hi, 5)
    expect(ten.fade).toBe(1)
    // and goes with the next update
    c.update(rows(2))
    expect(xTicks(c, '0')).toHaveLength(0)
  })

  it('draws no gridline outside the box as they move', () => {
    const { scene, c } = make()
    const [lo, hi] = c.scales.x.range
    c.update(rows(3))
    const t = { now: 0 }
    for (let k = 0; k < 6; k++) {
      const x = gridXs(c)
      expect(Math.min(...x)).toBeGreaterThanOrEqual(lo - 1e-5)
      expect(Math.max(...x)).toBeLessThanOrEqual(hi + 1e-5)
      run(scene, 0.2, t)
    }
  })

  it('starts each tick from where it is drawn when an update comes mid-move', () => {
    const { scene, c } = make()
    c.update(rows(1))
    run(scene, 0.5)
    const [four] = xTicks(c, '4'), at = four.position[0]
    c.update(rows(2))
    expect(xTicks(c, '4')[0]).toBe(four)
    expect(four.position[0]).toBeCloseTo(at, 5)
    run(scene, 1.2)
    expect(four.position[0]).toBeCloseTo(c.scales.x(4), 5)
  })

  it('puts the ticks straight in place with transitions off', () => {
    const { c } = make({ transition: false })
    c.update(rows(1))
    expect(xTicks(c, '4')[0].position[0]).toBeCloseTo(c.scales.x(4), 5)
    expect(xTicks(c, '10')[0].fade).toBe(1)
    expect(xTicks(c, '0')).toHaveLength(0)
  })

  it('squeezes the y ticks down as the y domain grows, the new ones fading in', () => {
    const scene = new Scene()
    const c = /** @type {any} */ (scene.add(chart({ mark: 'bar', data: [{ k: 'a', v: 10 }, { k: 'b', v: 20 }], x: 'k', y: 'v', transition: { duration: 1, ease: 'linear' } })))
    scene.update(1 / 60, 0)
    const yTick = (text) => {
      let found = null
      frameOf(c).traverse((n) => { if (!found && n.isLabel && n.place === 'left' && n.className.includes('axis-tick') && n.text === text) found = n })
      return found
    }
    // 0..20 has ticks every 5; 0..80 every 10 or 20
    const ten = yTick('10'), five = yTick('5'), was = ten.position[1]
    expect(five).not.toBeNull()
    c.update([{ k: 'a', v: 10 }, { k: 'b', v: 80 }])
    expect(yTick('10')).toBe(ten)
    const t = { now: 0 }
    run(scene, 0.5, t)
    expect(ten.position[1]).toBeLessThan(was)
    expect(ten.position[1]).toBeGreaterThan(c.scales.y(10))
    // 5 is on its way out, fading as it goes down with the rest
    expect(five.fade).toBeGreaterThan(0.3)
    expect(five.fade).toBeLessThan(0.7)
    run(scene, 1, t)
    expect(ten.position[1]).toBeCloseTo(c.scales.y(10), 5)
    expect(five.fade).toBe(0)
  })
})
