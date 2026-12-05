// Live data: chart.append(rows, { window }) adds rows and keeps a window of them - a number a series, or
// a span of x - its tweens paced to the appends so a steady stream glides, its x axis not rounded out,
// and its y axis growing at once and shrinking only lazily (Chart.js append, #windowed, #liveScales).
import { afterAll, describe, expect, it } from 'vitest'
import { Scene } from '../src/index.js'
import { chart } from '../src/charts/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

/** Row x = i in series s. */
const row = (i, s = 'a', y = 10 + (i % 4)) => ({ x: i, s, y })
const make = (spec = {}, data = [0, 1, 2, 3].flatMap((i) => [row(i, 'a'), row(i, 'b')])) => {
  const scene = new Scene()
  const c = /** @type {any} */ (scene.add(chart({ mark: 'line', data, x: 'x', y: 'y', color: 's', ...spec })))
  const t = { now: 0 }
  scene.update(1 / 60, 0)
  /** Advance the scene's clock by s seconds. */
  const run = (s) => {
    for (let k = 0; k < Math.round(s * 60); k++) scene.update(1 / 60, (t.now += 1 / 60))
  }
  return { scene, c, run }
}
const dotsOf = (c) => c.marks.find((m) => m.constructor.type === 'points')
const dotX = (c, pred) => {
  const dots = dotsOf(c), i = dots.data.findIndex(pred)
  return i < 0 ? undefined : dots.geometry.positions[i * 3]
}

describe('chart.append', () => {
  it('adds a row or rows, keeping them all without a window', () => {
    const { c } = make()
    c.append(row(4, 'a'))
    c.append([row(4, 'b'), row(5, 'a')])
    expect(c.data).toHaveLength(11)
    expect(c.data.at(-1)).toEqual(row(5, 'a'))
    expect(c.scales.x.domain).toEqual([0, 5])
  })

  it('keeps the last so many rows of each series - a busy one leaves a quiet one be', () => {
    const { c } = make()
    for (let i = 4; i < 20; i++) c.append(row(i, 'a'), { window: 6 })
    const of = (s) => c.data.filter((r) => r.s === s).map((r) => r.x)
    expect(of('a')).toEqual([14, 15, 16, 17, 18, 19])
    // b has had nothing new, and keeps its four
    expect(of('b')).toEqual([0, 1, 2, 3])
    // the window holds for later appends
    c.append([row(20, 'a'), row(4, 'b')])
    expect(of('a')).toEqual([15, 16, 17, 18, 19, 20])
    expect(of('b')).toEqual([0, 1, 2, 3, 4])
    // and null lets them all stay again
    c.append(row(21, 'a'), { window: null })
    expect(of('a')).toHaveLength(7)
  })

  it('keeps the rows within a span of the newest x, and holds the axis to that span', () => {
    const t0 = Date.UTC(2026, 11, 4)
    const at = (s, k) => ({ t: new Date(t0 + s * 1000), s: k, v: s % 7 })
    const { c } = make({ x: 't', y: 'v' }, [at(0, 'a'), at(0, 'b')])
    for (let s = 1; s <= 30; s++) c.append([at(s, 'a'), at(s, 'b')], { window: { time: 10_000 } })
    expect(Math.min(...c.data.map((r) => r.t.getTime()))).toBe(t0 + 20_000)
    expect(c.data).toHaveLength(22)
    expect(c.scales.x.domain.map(Number)).toEqual([t0 + 20_000, t0 + 30_000])
    // irregular rows: the axis still ends at the newest and spans the window
    c.append([at(30.4, 'a')])
    expect(c.scales.x.domain.map(Number)).toEqual([t0 + 20_400, t0 + 30_400])
  })

  it('keeps a span of x whatever order rows come in, and reads the rows afresh after an update', () => {
    const t0 = Date.UTC(2026, 11, 4)
    const at = (s) => ({ t: t0 + s * 1000, s: 'a', v: s % 7 })
    const kept = (c) => c.data.map((r) => (r.t - t0) / 1000).sort((a, b) => a - b)
    const { c } = make({ x: { field: 't', type: 'temporal' }, y: 'v' }, [at(0)])
    const window = { time: 10_000 }
    for (let s = 1; s <= 20; s++) c.append(at(s), { window })
    expect(kept(c)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
    // a late row, older than the newest: it stays while it is within the span, and no row after it is
    // dropped for being behind it
    c.append([at(25), at(12.5)], { window })
    expect(kept(c)).toEqual([15, 16, 17, 18, 19, 20, 25])
    c.append([at(24), at(26)], { window })
    expect(kept(c)).toEqual([16, 17, 18, 19, 20, 24, 25, 26])
    expect(c.scales.x.domain.map(Number)).toEqual([t0 + 16_000, t0 + 26_000])
    // new data altogether: the newest x is theirs, not the old rows'
    c.update([at(1), at(2), at(3)])
    c.append(at(12), { window })
    expect(kept(c)).toEqual([2, 3, 12])
    expect(c.scales.x.domain.map(Number)).toEqual([t0 + 2_000, t0 + 12_000])
  })

  it("doesn't round a number x axis out to nice ends - unless asked to", () => {
    const { c } = make({ x: 'x' }, [row(0), row(1)])
    expect(c.scales.x.domain).toEqual([0, 1])
    for (let i = 2; i <= 13; i++) c.append(row(i), { window: 10 })
    // 4..13, not 0..14 or 4..14
    expect(c.scales.x.domain).toEqual([4, 13])
    const nice = make({ x: { field: 'x', scale: { nice: true } } }, [row(0), row(1)]).c
    for (let i = 2; i <= 13; i++) nice.append(row(i), { window: 10 })
    expect(nice.scales.x.domain).not.toEqual([4, 13])
  })

  it('glides at the pace rows arrive: each tween lasts until the next append is due, at an even speed', () => {
    const { c, run } = make({}, [0, 1, 2, 3, 4, 5].map((i) => row(i)))
    // four appends a quarter second apart set the pace
    for (let i = 6; i < 10; i++) {
      c.append(row(i), { window: 6 })
      run(0.25)
    }
    const x7 = () => dotX(c, (r) => r.x === 7)
    c.append(row(10), { window: 6 })
    const from = x7(), to = c.scales.x(7)
    run(0.1)
    // 0.1 s of the quarter second: 40% of the way, as a linear tween is
    expect(x7()).toBeCloseTo(from + (to - from) * 0.4, 4)
    run(0.15)
    expect(x7()).toBeCloseTo(to, 4)
  })

  it('takes the duration transition gives over the pace', () => {
    const { c, run } = make({ transition: { duration: 1, ease: 'linear' } }, [0, 1, 2, 3, 4, 5].map((i) => row(i)))
    for (let i = 6; i < 10; i++) {
      c.append(row(i), { window: 6 })
      run(0.25)
    }
    c.append(row(10), { window: 6 })
    const from = dotX(c, (r) => r.x === 7), to = c.scales.x(7)
    run(0.25)
    // a quarter of the way through its second, not done
    expect(dotX(c, (r) => r.x === 7)).toBeCloseTo(from + (to - from) / 4, 1)
  })

  it('grows the y axis at once, and shrinks it only once the data has used under half of it for a while', () => {
    const { c, run } = make({}, [0, 1, 2, 3].map((i) => row(i, 'a', 10)))
    c.append(row(4, 'a', 100), { window: 5 })
    const big = c.scales.y.domain
    expect(big[1]).toBeGreaterThanOrEqual(100)
    // the spike leaves the window: the data is back under half the axis - which stays, for now
    for (let i = 5; i < 10; i++) {
      c.append(row(i, 'a', 10 + (i % 2)))
      run(0.5)
    }
    expect(c.data.every((r) => r.y < 20)).toBe(true)
    expect(c.scales.y.domain).toEqual(big)
    // five seconds on, it shrinks to fit
    for (let i = 10; i < 22; i++) {
      c.append(row(i, 'a', 10 + (i % 2)))
      run(0.5)
    }
    expect(c.scales.y.domain[1]).toBeLessThan(big[1] / 2)
    // and grows at once again
    c.append(row(22, 'a', 60))
    expect(c.scales.y.domain[1]).toBeGreaterThanOrEqual(60)
  })

  it('keeps a y domain that is set, and starts afresh on update() with new data', () => {
    const pinned = make({ y: { field: 'y', scale: { domain: [0, 50] } } }).c
    pinned.append(row(4, 'a', 500))
    expect(pinned.scales.y.domain).toEqual([0, 50])
    const { c } = make({}, [0, 1, 2, 3].map((i) => row(i, 'a', 10)))
    c.append(row(4, 'a', 100), { window: 5 })
    c.update([0, 1, 2].map((i) => row(i, 'a', 10 + i)))
    // the new data's own axes: nice again, and not held to the spike
    expect(c.scales.y.domain[1]).toBeLessThan(20)
    c.append(row(3, 'a', 10))
    // no window now: every row stays
    expect(c.data).toHaveLength(4)
  })

  it('says what is wrong with what it is given', () => {
    const { c } = make()
    expect(() => c.append(5)).toThrow(/a row \(an object\) or an array of them/)
    expect(() => c.append([row(9), null])).toThrow(/a row \(an object\)/)
    expect(() => c.append(row(9), { window: 0 })).toThrow(/window is a number of rows a series, or \{ time \}/)
    expect(() => c.append(row(9), { window: { rows: 5 } })).toThrow(/window is a number/)
    const net = chart({ mark: 'network', data: { nodes: [{ id: 'a' }, { id: 'b' }], links: [{ source: 'a', target: 'b' }] } })
    expect(() => net.append({ id: 'c' })).toThrow(/append\(\) adds rows to a chart of rows/)
  })
})

describe('a chart that starts empty', () => {
  it('draws its axes with nothing in them, then the rows appended - types read from them', () => {
    for (const mark of ['line', 'area', 'bar', 'point']) {
      const { c, run } = make({ mark, x: 'time', rules: [{ y: 30, label: 'SLA' }] }, [])
      // the rule is all there is to go by: the axis takes it in
      expect(c.scales.y.domain[0], mark).toBeLessThanOrEqual(30)
      expect(c.scales.y.domain[1], mark).toBeGreaterThanOrEqual(30)
      expect(c.spec.channels.x.type).toBe('quantitative')
      c.append([0, 1, 2].map((i) => ({ time: new Date(i * 1000), s: 'a', y: 5 + i })), { window: { time: 60_000 } })
      run(1)
      expect(c.data, mark).toHaveLength(3)
      expect(c.spec.channels.x.type).toBe('temporal')
      expect(c.scales.x.kind).toBe(mark === 'bar' ? 'band' : 'time')
      for (const m of c.marks) expect([...m.geometry.positions].every(Number.isFinite), `${mark} finite`).toBe(true)
    }
  })

  it('takes a colour name as a colour, and checks the fields once rows come', () => {
    const { c } = make({ color: 'orange' }, [])
    expect(c.spec.channels.color.value).toBe('orange')
    const typo = make({ x: 'tme' }, []).c
    expect(() => typo.append({ time: 1, s: 'a', y: 2 })).toThrow("did you mean 'time'")
  })
})
