// Candlesticks: mark: 'candle' draws each row's open to close as a body and its low to high as a wick,
// coloured up or down, keyed by period so a stream of them slides on without blending (marks.js
// candleMark, spec.js candleOf, Chart.js halfStep).
import { afterAll, describe, expect, it } from 'vitest'
import { Color, Scene } from '../src/index.js'
import { chart } from '../src/charts/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

const DAY = 864e5, t0 = Date.UTC(2026, 10, 2)
/** A day's prices: up on even days, down on odd. */
const day = (i, base = 100) => {
  const open = base + i, close = i % 2 ? open - 3 : open + 4
  return { t: new Date(t0 + i * DAY), open, close, high: Math.max(open, close) + 2, low: Math.min(open, close) - 1 }
}
const ohlc = { x: 't', open: 'open', high: 'high', low: 'low', close: 'close' }
const make = (spec = {}, data = [0, 1, 2, 3, 4].map((i) => day(i))) => {
  const scene = new Scene()
  const c = /** @type {any} */ (scene.add(chart({ mark: 'candle', data, ...ohlc, ...spec })))
  const t = { now: 0 }
  /** Advance the scene's clock by s seconds. */
  const run = (s) => {
    for (let k = 0; k < Math.round(s * 60); k++) scene.update(1 / 60, (t.now += 1 / 60))
  }
  run(2)
  return { c, run }
}
const parts = (c) => {
  const [wicks, bodies] = c.marks
  return { wicks, bodies }
}
/** An instance's centre and size - its matrix's translation and scale. */
const at = (mesh, i) => {
  const m = mesh.instanceMatrices.subarray(i * 16, i * 16 + 16)
  return { x: m[12], y: m[13], z: m[14], w: m[0], h: m[5], d: m[10] }
}
const colorOf = (mesh, i) => Array.from(mesh.instanceColors.subarray(i * 3, i * 3 + 3))
const linear = (input) => Array.from(new Color(input)).slice(0, 3)
const near = (a, b) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 4))

describe("mark: 'candle'", () => {
  it('draws a body from open to close and a wick from low to high', () => {
    const { c } = make()
    const { wicks, bodies } = parts(c)
    expect(bodies.count).toBe(5)
    expect(wicks.count).toBe(5)
    const { x, y } = c.scales
    c.data.forEach((row, i) => {
      const body = at(bodies, i), wick = at(wicks, i)
      expect(body.x).toBeCloseTo(x(row.t), 4)
      expect(body.y).toBeCloseTo((y(row.open) + y(row.close)) / 2, 4)
      expect(body.h).toBeCloseTo(Math.abs(y(row.close) - y(row.open)), 4)
      expect(wick.x).toBeCloseTo(body.x, 4)
      expect(wick.y).toBeCloseTo((y(row.low) + y(row.high)) / 2, 4)
      expect(wick.h).toBeCloseTo(y(row.high) - y(row.low), 4)
      // the wick is thinner than the body, square in section
      expect(wick.w).toBeLessThan(body.w)
      expect(wick.w).toBeCloseTo(wick.d, 6)
    })
    // bodies take most of the gap between days (width 0.7)
    expect(at(bodies, 0).w).toBeCloseTo((x(c.data[1].t) - x(c.data[0].t)) * 0.7, 4)
  })

  it('colours a close at or above the open up, and below it down', () => {
    const { bodies, wicks } = parts(make().c)
    near(colorOf(bodies, 0), linear('#59a14f'))
    near(colorOf(bodies, 1), linear('#e15759'))
    near(colorOf(wicks, 1), linear('#e15759'))
    const own = parts(make({ color: { up: '#4e79a7', down: 'orange' } }).c)
    near(colorOf(own.bodies, 2), linear('#4e79a7'))
    near(colorOf(own.bodies, 3), linear('orange'))
    // a level day is up, and still shows a body, as a line
    const level = parts(make({}, [{ ...day(0), close: 100 }, day(1)]).c)
    near(colorOf(level.bodies, 0), linear('#59a14f'))
    expect(at(level.bodies, 0).h).toBeGreaterThan(0)
  })

  it('pads x by half a period each side, and takes in every low and high on y', () => {
    const { c } = make()
    expect(c.scales.x.domain.map((d) => +d)).toEqual([t0 - DAY / 2, t0 + 4.5 * DAY])
    const [lo, hi] = c.scales.y.domain
    expect(lo).toBeLessThanOrEqual(Math.min(...c.data.map((r) => r.low)))
    expect(hi).toBeGreaterThanOrEqual(Math.max(...c.data.map((r) => r.high)))
    // numbers pad the same way; a set domain is left alone
    const n = make({ x: 'i' }, [0, 1, 2].map((i) => ({ i: i * 10, ...day(i) }))).c
    expect(n.scales.x.domain).toEqual([-5, 25])
    const set = make({ x: { field: 'i', scale: { domain: [0, 20] } } }, [0, 1, 2].map((i) => ({ i: i * 10, ...day(i) }))).c
    expect(set.scales.x.domain).toEqual([0, 20])
  })

  it('styles its value axis with a y that has no field', () => {
    const { c } = make({ y: { title: 'GBP' } })
    expect(c.spec.channels.y.title).toBe('GBP')
    expect(c.spec.channels.y.field).toBe('low')
    // untitled by default - prices speak for themselves
    expect(make().c.spec.channels.y.title).toBe('')
  })

  it('shows its time and four prices in its tooltip', () => {
    const { c } = make()
    const tip = c.tooltip({ datum: c.data[1] })
    expect(Object.keys(tip.rows)).toEqual(['t', 'open', 'high', 'low', 'close'])
    expect(tip.rows.close).toBe('98')
    expect(make({ tooltip: ['close'] }).c.tooltip({ datum: c.data[1] }).rows).toEqual({ close: '98' })
  })

  it('streams: a new candle grows from its body, and the rest keep their own colours as they slide', () => {
    const { c, run } = make()
    c.append(day(5), { window: 5 })
    run(0.05)
    const { bodies, wicks } = parts(c)
    // the newest has barely begun to grow: its wick is still short of low to high
    const i = c.data.findIndex((r) => +r.t === t0 + 5 * DAY)
    const { y } = c.scales
    expect(at(wicks, i).h).toBeLessThan((y(c.data[i].high) - y(c.data[i].low)) * 0.6)
    // mid-slide, each candle is its own colour, not part way to its neighbour's
    c.data.forEach((row, k) => near(colorOf(bodies, k), linear(row.close >= row.open ? '#59a14f' : '#e15759')))
    run(2)
    expect(c.data.map((r) => +r.t)).toEqual([1, 2, 3, 4, 5].map((k) => t0 + k * DAY))
    expect(bodies.count).toBe(5)
    expect(at(wicks, i).h).toBeCloseTo(y(c.data[i].high) - y(c.data[i].low), 4)
  })

  it('draws a candle per x and z, for several series side by side', () => {
    const data = ['a', 'b'].flatMap((s, k) => [0, 1, 2].map((i) => ({ s, ...day(i, 100 + k * 20) })))
    const { c } = make({ z: 's' }, data)
    const { bodies } = parts(c)
    expect(bodies.count).toBe(6)
    expect(at(bodies, 0).z).not.toBeCloseTo(at(bodies, 3).z, 3)
    expect(at(bodies, 0).x).toBeCloseTo(at(bodies, 3).x, 4)
  })

  it('takes candlestick and ohlc as its name', () => {
    expect(() => chart({ mark: 'candlestick', data: [day(0)], ...ohlc })).toThrow(/use mark: 'candle'|'candle'/)
  })

  it('says what is wrong with a spec', () => {
    const data = [day(0), day(1)]
    const bad = (spec, re) => expect(() => chart({ mark: 'candle', data, ...ohlc, ...spec })).toThrow(re)
    expect(() => chart({ mark: 'candle', data, x: 't', open: 'open', close: 'close' })).toThrow(/missing high, low/)
    bad({ y: 'close' }, /y styles their axis/)
    bad({ y: { field: 'close' } }, /y styles their axis/)
    bad({ y2: 'high' }, /y2 isn't for candles/)
    bad({ color: 'red' }, /color: \{ up, down \}/)
    bad({ color: { up: 'red', sideways: 'blue' } }, /color: \{ up, down \}/)
    bad({ color: { up: 'not a colour' } }, /color\.up/)
    bad({ open: 'missing' }, /open/)
    bad({ stack: true }, /candles don't stack/)
    expect(() => chart({ mark: 'bar', data, x: 't', y: 'close', open: 'open' })).toThrow(/open, high, low and close are for mark: 'candle'/)
  })
})
