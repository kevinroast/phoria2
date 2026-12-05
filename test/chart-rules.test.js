// Reference lines and bands (rules): placed by the chart's scales on the walls they cross, a line with a
// faint plane across the box, a band filled; y and z take their rules in, x doesn't; they move with the
// axes as a window scrolls, and a rule whose value changes slides to it.
import { afterAll, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Scene } from '../src/index.js'
import { chart } from '../src/charts/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

const rows = (from, n = 10, series = ['a', 'b']) => series.flatMap((s, k) => Array.from({ length: n }, (_, i) => ({ x: from + i, s, y: 10 + k * 5 + ((from + i) % 4) })))
const make = (options = {}) => {
  const scene = new Scene()
  const c = /** @type {any} */ (scene.add(chart({ mark: 'line', data: rows(0), x: { field: 'x', scale: { nice: false } }, y: 'y', color: 's', box: [10, 4, 2],
    transition: { duration: 1, ease: 'linear' }, ...options })))
  scene.update(1 / 60, 0)
  const t = { now: 0 }
  const run = (/** @type {number} */ s) => {
    for (let k = 0; k < Math.round(s * 60); k++) scene.update(1 / 60, (t.now += 1 / 60))
  }
  return { scene, c, run }
}
const frameOf = (c) => c.children.find((n) => n.name === 'axes')
const named = (c, name) => frameOf(c).children.filter((n) => n.name === name)
const ruleLabels = (c) => {
  const out = []
  for (const set of named(c, 'rule-labels')) for (const l of set.children) out.push(l)
  return out
}
/** Each vertex of a node, as [x, y, z]. */
const points = (n) => Array.from({ length: n.geometry.positions.length / 3 }, (_, i) => [...n.geometry.positions.subarray(i * 3, i * 3 + 3)])

describe('chart rules', () => {
  it('draws a y rule on the four walls it crosses, with a plane across the box and its label at the end', () => {
    const { c } = make({ rules: [{ y: 14, label: 'SLA', color: '#e15759' }] })
    const y = c.scales.y(14)
    const lines = named(c, 'rule-line')
    expect(lines).toHaveLength(4)
    for (const l of lines) for (const p of points(l)) expect(p[1]).toBeCloseTo(y, 5)
    // on the walls - just inside them, so a rule on a border or a gridline draws in front of it: x at an
    // end, or z at an end
    for (const l of lines) {
      const [a, b] = points(l)
      const onX = Math.abs(Math.abs(a[0]) - 5) < 0.05 && Math.abs(a[0]) < 5 && a[0] === b[0], onZ = Math.abs(Math.abs(a[2]) - 1) < 0.05 && Math.abs(a[2]) < 1 && a[2] === b[2]
      expect(onX || onZ).toBe(true)
    }
    const [plane] = named(c, 'rule-plane')
    expect(points(plane).map((p) => p[1]).every((v) => Math.abs(v - y) < 1e-6)).toBe(true)
    expect(named(c, 'rule-fill')).toHaveLength(0)
    const labels = ruleLabels(c)
    expect(labels).toHaveLength(2)
    expect(labels.every((l) => l.text === 'SLA' && l.className.includes('phoria-rule') && l.place === 'right')).toBe(true)
    expect(labels[0].position[1]).toBeCloseTo(y, 5)
    expect(labels[0].position[0]).toBeCloseTo(5, 5)
  })

  it('fills a band on its walls, edged with two lines, cut at the box', () => {
    const { c } = make({ rules: [{ y: [12, 999] }] })
    const fills = named(c, 'rule-fill')
    expect(fills).toHaveLength(4)
    expect(named(c, 'rule-plane')).toHaveLength(0)
    const lo = c.scales.y(12)
    for (const f of fills) {
      const ys = points(f).map((p) => p[1])
      expect(Math.min(...ys)).toBeCloseTo(lo, 5)
      expect(Math.max(...ys)).toBeLessThanOrEqual(4 + 1e-6)
    }
    expect(points(named(c, 'rule-line')[0])).toHaveLength(4)
  })

  it('keeps a y or z rule in view, and lets an x rule scroll out', () => {
    const { c } = make({ rules: [{ y: 80, label: 'far above' }, { x: 50, label: 'later' }] })
    expect(c.scales.y.domain[1]).toBeGreaterThanOrEqual(80)
    expect(c.scales.x.domain[1]).toBe(9)
    const lines = named(c, 'rule-line')
    // the y rule's walls are drawn; the x rule, off the axis, isn't
    expect(lines.filter((l) => l.visible)).toHaveLength(4)
    expect(ruleLabels(c).filter((l) => l.text === 'later').every((l) => l.fade === 0)).toBe(true)
  })

  it('moves an x rule with the axis as a window scrolls', () => {
    const { c, run } = make({ rules: [{ x: 6, label: 'deploy' }] })
    const xOf = () => points(named(c, 'rule-line')[0])[0][0]
    const before = xOf()
    expect(before).toBeCloseTo(c.scales.x(6), 5)
    c.append(rows(10, 3), { window: 10 })
    run(0.5)
    const mid = xOf()
    expect(mid).toBeLessThan(before)
    run(1)
    expect(xOf()).toBeCloseTo(c.scales.x(6), 5)
    expect(xOf()).toBeLessThan(mid)
  })

  it('slides a rule to its new value, and keeps the frame while nothing changes', () => {
    const { c, run } = make({ rules: [{ y: 12 }] })
    const frame = frameOf(c)
    c.update(rows(0))
    run(1.2)
    expect(frameOf(c)).toBe(frame)
    const at = () => points(named(c, 'rule-line')[0])[0][1]
    const was = at()
    c.update({ rules: [{ y: 16 }] })
    run(0.5)
    expect(at()).toBeGreaterThan(was)
    expect(at()).toBeLessThan(c.scales.y(16))
    run(1)
    expect(at()).toBeCloseTo(c.scales.y(16), 5)
  })

  it('marks a category at its centre and a band of them whole', () => {
    const scene = new Scene()
    const data = ['n', 's', 'e', 'w'].map((r, i) => ({ r, v: 10 + i }))
    const c = /** @type {any} */ (scene.add(chart({ mark: 'bar', data, x: 'r', y: 'v', box: [8, 4, 2], rules: [{ x: 's' }, { x: ['s', 'e'] }] })))
    scene.update(1 / 60, 0)
    const [line, , , , band] = named(c, 'rule-line')
    expect(points(line)[0][0]).toBeCloseTo(c.scales.x('s'), 5)
    const step = c.scales.x.step
    const xs = points(band).map((p) => p[0])
    expect(Math.min(...xs)).toBeCloseTo(c.scales.x('s') - step / 2, 5)
    expect(Math.max(...xs)).toBeCloseTo(c.scales.x('e') + step / 2, 5)
  })

  it('shows a wall part from the side it is behind, and a plane only when not seen edge-on', () => {
    const { c } = make({ rules: [{ y: 14 }] })
    const camera = new PerspectiveCamera({ position: [0, 2.2, 13], target: [0, 2, 0], aspect: 1.5 }).updateWorld()
    const shown = named(c, 'rule-line').filter((l) => l.shownTo(camera)).map((l) => points(l)[0][2])
    expect(shown).toHaveLength(1)
    expect(shown[0]).toBeCloseTo(-1, 1)
    expect(shown[0]).toBeGreaterThan(-1)
    expect(named(c, 'rule-plane')[0].shownTo(camera)).toBe(false)
    const above = new PerspectiveCamera({ position: [6, 9, 9], target: [0, 2, 0], aspect: 1.5 }).updateWorld()
    expect(named(c, 'rule-plane')[0].shownTo(above)).toBe(true)
  })
})

describe('chart rules are checked', () => {
  const base = { mark: 'line', data: rows(0), x: 'x', y: 'y', color: 's' }
  const bad = (rules, extra = {}) => () => chart({ ...base, ...extra, rules })
  it('names what is wrong', () => {
    expect(bad({ y: 1 })).toThrow(/'rules' is a list of reference lines and bands/)
    expect(bad([5])).toThrow(/rules\[0\] is \{ y: value \}/)
    expect(bad([{ y: 1, width: 2 }])).toThrow(/rules\[0\] has no 'width'/)
    expect(bad([{ label: 'x' }])).toThrow(/rules\[0\] needs one of x, y or z/)
    expect(bad([{ x: 1, y: 2 }])).toThrow(/not both x and y/)
    expect(bad([{ z: 1 }])).toThrow(/rules\[0\] is on z, and the chart has no z field/)
    expect(bad([{ y: [1, 2, 3] }])).toThrow(/\[from, to\] for a band/)
    expect(bad([{ y: NaN }])).toThrow(/is a number, a date or a category/)
    expect(bad([{ y: 1, label: 5 }])).toThrow(/rules\[0\].label is text/)
    expect(bad([{ y: 1, color: 'nope' }])).toThrow(/rules\[0\].color/)
    expect(bad([{ y: 1 }], { frame: false })).toThrow(/they need its frame/)
  })
})
