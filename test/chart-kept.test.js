// Chart marks keep their geometry and write it in place (kept.js room, written, keep): a tween or a
// steady stream makes no new Geometry - nor GPU buffer - until a mark outgrows its room, and then it
// gets room to spare. What is drawn is drawCount of it; what is past that is cleared, out of the bounds.
import { afterAll, describe, expect, it } from 'vitest'
import { Geometry, Scene } from '../src/index.js'
import { chart } from '../src/charts/index.js'
import { keep, room, written } from '../src/charts/kept.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

const rows = (from, n = 10, series = ['a', 'b']) => series.flatMap((s, k) => Array.from({ length: n }, (_, i) => ({ x: from + i, s, y: 10 + k * 5 + ((from + i) % 4) })))
const make = (mark = 'line', data = rows(0)) => {
  const scene = new Scene()
  const c = /** @type {any} */ (scene.add(chart({ mark, data, x: 'x', y: { field: 'y', scale: { domain: [0, 30] } }, color: 's' })))
  scene.update(1 / 60, 0)
  const t = { now: 0 }
  const run = (/** @type {number} */ s) => {
    for (let k = 0; k < Math.round(s * 60); k++) scene.update(1 / 60, (t.now += 1 / 60))
  }
  return { scene, c, run }
}
const geometries = (c) => c.marks.map((m) => m.geometry)

describe('kept chart geometry', () => {
  it('makes no geometry through a tween, or a stream of appends that keeps its size', () => {
    for (const mark of ['line', 'area']) {
      const { c, run } = make(mark)
      c.append(rows(10, 1), { window: 10 })
      run(0.1)
      const kept = geometries(c)
      for (let i = 11; i < 40; i++) {
        c.append(rows(i, 1))
        run(0.1)
        expect(geometries(c), `${mark} at ${i}`).toEqual(kept)
        kept.forEach((g, k) => expect(g, `${mark} node ${k}`).toBe(geometries(c)[k]))
      }
      // what is drawn: 9 segments and 10 dots a series
      const [first, , last] = c.marks
      const lines = mark === 'area' ? c.marks[1] : first, dots = mark === 'area' ? last : c.marks[1]
      expect(lines.geometry.drawnVertices).toBe(2 * 9 * 2)
      expect(dots.geometry.drawnVertices).toBe(20)
      if (mark === 'area') expect(first.geometry.drawnCount).toBe(2 * 9 * 6)
    }
  })

  it('outgrows its room into a geometry with room to spare', () => {
    const { c, run } = make()
    const before = c.marks[0].geometry
    c.append(rows(10, 200))
    run(1)
    const after = c.marks[0].geometry
    expect(after).not.toBe(before)
    expect(after.vertexCount).toBeGreaterThanOrEqual(after.drawnVertices * 1.5)
    // and a stream of the same size keeps it
    c.append(rows(210, 1), { window: 210 })
    run(1)
    expect(c.marks[0].geometry).toBe(after)
  })

  it('clears what it drew before past what it draws now, so its bounds are what is drawn', () => {
    const { c, run } = make('line', rows(0, 40))
    const g = c.marks[0].geometry
    c.update(rows(0, 5).map((r) => ({ ...r, x: r.x * 8 })))
    run(1)
    expect(c.marks[0].geometry).toBe(g)
    const drawn = g.positions.subarray(0, g.drawnVertices * 3)
    expect([...g.positions.subarray(g.drawnVertices * 3)].every((v) => v === 0)).toBe(true)
    const xs = [...drawn].filter((_, i) => i % 3 === 0)
    expect(g.bounds.max[0]).toBeCloseTo(Math.max(0, ...xs), 5)
  })
})

describe('room, written and keep', () => {
  it('reuse a geometry with the room and the same arrays, and make one with room to spare otherwise', () => {
    const g = room(new Geometry({ positions: [0, 0, 0] }), 10)
    expect(g.vertexCount).toBeGreaterThanOrEqual(15)
    expect(g.colors).not.toBeNull()
    expect(room(g, 12)).toBe(g)
    // more than it has, no colours, or indices: another
    expect(room(g, 100)).not.toBe(g)
    const plain = room(new Geometry({ positions: [0, 0, 0] }), 10, { colors: false })
    expect(plain.colors).toBeNull()
    expect(room(plain, 10)).not.toBe(plain)
    const indexed = room(new Geometry({ positions: [0, 0, 0] }), 8, { indices: 12 })
    expect(indexed.indices?.length).toBeGreaterThanOrEqual(18)
    expect(indexed.indices?.length % 6).toBe(0)
    expect(room(indexed, 8, { indices: 12 })).toBe(indexed)
    expect(room(indexed, 8)).not.toBe(indexed)
  })

  it('draw what was written, indices for an indexed geometry', () => {
    const g = room(new Geometry({ positions: [0, 0, 0] }), 4, { indices: 6 })
    const v = g.version
    written(g, 4, 6)
    expect(g.drawCount).toBe(6)
    expect(g.version).toBeGreaterThan(v)
    const k = keep(new Geometry({ positions: [0, 0, 0] }), [1, 2, 3, 4, 5, 6], [1, 0, 0, 0, 1, 0])
    expect(k.drawnVertices).toBe(2)
    expect([...k.positions.subarray(0, 6)]).toEqual([1, 2, 3, 4, 5, 6])
    expect(keep(k, [7, 8, 9, 1, 1, 1], [0, 0, 1, 0, 0, 1])).toBe(k)
  })
})
