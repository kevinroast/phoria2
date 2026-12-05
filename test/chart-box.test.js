// Box plots: mark: 'box' draws each row's q1 to q3 as a box, a darker slab at its median, and a
// whisker from min to max with a plate at each end - coloured as bars are, keyed by place so they
// update and stream in place (marks.js boxMark, spec.js summaryOf, Chart.js halfStep).
import { afterAll, describe, expect, it } from 'vitest'
import { Color, Scene } from '../src/index.js'
import { chart } from '../src/charts/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

const SERVICES = ['checkout', 'search', 'payments']
/** A service's latency summary, ms. */
const stats = (service, k = SERVICES.indexOf(service), lift = 0) => ({ service, min: 20 + k + lift, q1: 40 + k * 5 + lift, median: 60 + k * 10 + lift, q3: 90 + k * 20 + lift, max: 200 + k * 50 + lift })
const FIVE = { min: 'min', q1: 'q1', median: 'median', q3: 'q3', max: 'max' }
const make = (spec = {}, data = SERVICES.map((s) => stats(s))) => {
  const scene = new Scene()
  const c = /** @type {any} */ (scene.add(chart({ mark: 'box', data, x: 'service', ...FIVE, ...spec })))
  const t = { now: 0 }
  /** Advance the scene's clock by s seconds. */
  const run = (s) => {
    for (let k = 0; k < Math.round(s * 60); k++) scene.update(1 / 60, (t.now += 1 / 60))
  }
  run(2)
  return { c, run }
}
const parts = (c) => {
  const [whiskers, lows, highs, boxes, medians] = c.marks
  return { whiskers, lows, highs, boxes, medians }
}
/** An instance's centre and size - its matrix's translation and scale. */
const at = (mesh, i) => {
  const m = mesh.instanceMatrices.subarray(i * 16, i * 16 + 16)
  return { x: m[12], y: m[13], z: m[14], w: m[0], h: m[5], d: m[10] }
}
const colorOf = (mesh, i) => Array.from(mesh.instanceColors.subarray(i * 3, i * 3 + 3))
const linear = (input) => Array.from(new Color(input)).slice(0, 3)
const near = (a, b) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 4))

describe("mark: 'box'", () => {
  it('draws a box from q1 to q3, a slab at the median, and a whisker from min to max', () => {
    const { c } = make()
    const { whiskers, lows, highs, boxes, medians } = parts(c)
    for (const p of [whiskers, lows, highs, boxes, medians]) expect(p.count).toBe(3)
    const { x, y } = c.scales
    c.data.forEach((row, i) => {
      const box = at(boxes, i)
      expect(box.x).toBeCloseTo(x(row.service), 4)
      expect(box.y).toBeCloseTo((y(row.q1) + y(row.q3)) / 2, 4)
      expect(box.h).toBeCloseTo(y(row.q3) - y(row.q1), 4)
      expect(at(medians, i).y).toBeCloseTo(y(row.median), 4)
      // a little proud of the box, so it shows all round
      expect(at(medians, i).w).toBeGreaterThan(box.w)
      expect(at(whiskers, i).y).toBeCloseTo((y(row.min) + y(row.max)) / 2, 4)
      expect(at(whiskers, i).h).toBeCloseTo(y(row.max) - y(row.min), 4)
      expect(at(whiskers, i).w).toBeLessThan(box.w / 10)
      expect(at(lows, i).y).toBeCloseTo(y(row.min), 4)
      expect(at(highs, i).y).toBeCloseTo(y(row.max), 4)
      expect(at(highs, i).w).toBeCloseTo(box.w / 2, 4)
    })
    // half the band by default; width says otherwise
    const step = x('search') - x('checkout')
    expect(at(boxes, 0).w).toBeCloseTo(step * 0.5, 4)
    expect(at(parts(make({ width: 0.8 }).c).boxes, 0).w).toBeCloseTo(step * 0.8, 4)
  })

  it('colours by color as bars do, the median a darker shade', () => {
    const { boxes, medians, whiskers } = parts(make({ color: 'service', legend: false }).c)
    const c0 = colorOf(boxes, 0), c1 = colorOf(boxes, 1)
    expect(c0).not.toEqual(c1)
    near(colorOf(whiskers, 1), c1)
    // a third of the box's colour in sRGB - far darker in the linear values kept
    colorOf(medians, 1).forEach((v, k) => expect(v).toBeLessThan(c1[k] * 0.2))
    const one = parts(make({ color: '#76b7b2' }).c)
    near(colorOf(one.boxes, 2), linear('#76b7b2'))
  })

  it('takes in every min and max on y, and styles that axis with a y that has no field', () => {
    const { c } = make({ y: { title: 'ms' } })
    const [lo, hi] = c.scales.y.domain
    expect(lo).toBeLessThanOrEqual(20)
    expect(hi).toBeGreaterThanOrEqual(300)
    expect(c.spec.channels.y.title).toBe('ms')
    expect(c.spec.channels.y.field).toBe('min')
    expect(make().c.spec.channels.y.title).toBe('')
  })

  it('pads a number or time x by half a step each side', () => {
    const data = [0, 1, 2].map((i) => ({ hour: i * 2, ...stats('search') }))
    expect(make({ x: 'hour' }, data).c.scales.x.domain).toEqual([-1, 5])
  })

  it('shows where it is and its five numbers in its tooltip', () => {
    const { c } = make({ color: 'service', legend: false })
    const tip = c.tooltip({ datum: c.data[1] })
    expect(tip.title).toBe('search')
    expect(Object.keys(tip.rows)).toEqual(['min', 'q1', 'median', 'q3', 'max'])
    expect(tip.rows.median).toBe('70')
  })

  it('updates in place, keyed by place: a new row grows from its median', () => {
    const { c, run } = make()
    c.update([...SERVICES.map((s) => stats(s, undefined, 30)), stats('catalog', 3)])
    run(0.05)
    const { whiskers, boxes } = parts(c)
    const { y } = c.scales
    // catalog has barely begun to grow from its median
    expect(at(boxes, 3).h).toBeLessThan((y(c.data[3].q3) - y(c.data[3].q1)) * 0.5)
    run(2)
    expect(boxes.count).toBe(4)
    expect(at(boxes, 3).h).toBeCloseTo(y(c.data[3].q3) - y(c.data[3].q1), 4)
    expect(at(whiskers, 0).h).toBeCloseTo(y(c.data[0].max) - y(c.data[0].min), 4)
  })

  it('streams along a time axis with a window', () => {
    const t0 = Date.UTC(2026, 11, 5, 9)
    const minute = (i) => ({ t: new Date(t0 + i * 60000), ...stats('search', 1, i) })
    const { c, run } = make({ x: 't' }, [0, 1, 2, 3].map(minute))
    for (let i = 4; i < 8; i++) c.append(minute(i), { window: 4 })
    run(2)
    expect(c.data.map((r) => (+r.t - t0) / 60000)).toEqual([4, 5, 6, 7])
    expect(parts(c).boxes.count).toBe(4)
  })

  it('stands boxes side by side in depth with z', () => {
    const data = ['eu', 'us'].flatMap((region, r) => SERVICES.map((s) => ({ region, ...stats(s, undefined, r * 10) })))
    const { boxes } = parts(make({ z: 'region', color: 'region', legend: false }, data).c)
    expect(boxes.count).toBe(6)
    expect(at(boxes, 0).x).toBeCloseTo(at(boxes, 3).x, 4)
    expect(at(boxes, 0).z).not.toBeCloseTo(at(boxes, 3).z, 3)
  })

  it('points boxplot at box', () => {
    expect(() => chart({ mark: 'boxplot', data: [stats('search')], x: 'service', ...FIVE })).toThrow("use 'box'")
  })

  it('says what is wrong with a spec', () => {
    const data = SERVICES.map((s) => stats(s))
    const bad = (spec, re) => expect(() => chart({ mark: 'box', data, x: 'service', ...FIVE, ...spec })).toThrow(re)
    expect(() => chart({ mark: 'box', data, x: 'service', min: 'min', median: 'median', max: 'max' })).toThrow(/missing q1, q3/)
    bad({ y: 'median' }, /y styles their axis/)
    bad({ y2: 'max' }, /y2 isn't for box plots/)
    bad({ q1: 'service' }, /q1 on a 'box' chart is a field of numbers/)
    bad({ median: { value: 3 } }, /median on a 'box' chart is a field of numbers/)
    bad({ stack: true }, /box plots don't stack/)
    expect(() => chart({ mark: 'bar', data, x: 'service', y: 'max', median: 'median' })).toThrow(/min, q1, median, q3 and max are for mark: 'box'/)
    expect(() => chart({ mark: 'candle', data, x: 'service', open: 'min', high: 'max', low: 'min', close: 'q3', q1: 'q1' })).toThrow(/for mark: 'box', not 'candle'/)
  })
})
