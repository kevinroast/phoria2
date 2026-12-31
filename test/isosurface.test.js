import { describe, expect, it } from 'vitest'
import { chart, isosurface } from '../src/charts/index.js'
import { normalise } from '../src/charts/spec.js'
import { cutGrid, sampleGrid } from '../src/charts/isosurface.js'

/**
 * A mesh's measure: how many triangles meet at each edge, its Euler number (corners - edges +
 * triangles: 2 for a sphere, 0 for a ring), its area, and whether every triangle faces its normals.
 * @param {{ positions: ArrayLike<number>, normals: ArrayLike<number>, indices: ArrayLike<number> }} g
 */
function measure(g) {
  const p = g.positions, n = g.normals, ix = g.indices
  /** @type {Map<string, number>} */
  const edges = new Map()
  let area = 0, facing = true, degenerate = 0
  for (let t = 0; t < ix.length; t += 3) {
    const [a, b, c] = [ix[t], ix[t + 1], ix[t + 2]]
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const key = u < v ? `${u} ${v}` : `${v} ${u}`
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2]
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2]
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx
    const twice = Math.sqrt(cx * cx + cy * cy + cz * cz)
    area += twice / 2
    if (twice < 1e-12) { degenerate++; continue }
    const dot = cx * (n[a * 3] + n[b * 3] + n[c * 3]) + cy * (n[a * 3 + 1] + n[b * 3 + 1] + n[c * 3 + 1]) + cz * (n[a * 3 + 2] + n[b * 3 + 2] + n[c * 3 + 2])
    if (dot < 0) facing = false
  }
  const counts = [...edges.values()]
  return {
    corners: p.length / 3, triangles: ix.length / 3, area, facing, degenerate,
    open: counts.filter((c) => c === 1).length, crowded: counts.filter((c) => c > 2).length,
    euler: p.length / 3 - edges.size + ix.length / 3,
  }
}
const sphere = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) => x * x + y * y + z * z

describe('isosurface()', () => {
  it('cuts a sphere: closed, on the level, facing outwards', () => {
    const g = isosurface(sphere, { level: 1, x: [-1.3, 1.3], samples: 32 })
    const m = measure(g)
    expect(m.triangles).toBeGreaterThan(3000)
    // a closed surface: two triangles at every edge, and a sphere's Euler number
    expect([m.open, m.crowded, m.euler]).toEqual([0, 0, 2])
    expect(m.facing).toBe(true)
    expect(m.area).toBeGreaterThan(4 * Math.PI * 0.98)
    expect(m.area).toBeLessThan(4 * Math.PI * 1.001)
    const p = g.positions, n = g.normals
    let far = 0, askew = 1
    for (let i = 0; i < p.length; i += 3) {
      const r = Math.hypot(p[i], p[i + 1], p[i + 2])
      far = Math.max(far, Math.abs(r - 1))
      // the normal is the gradient: straight out from the middle
      askew = Math.min(askew, (p[i] * n[i] + p[i + 1] * n[i + 1] + p[i + 2] * n[i + 2]) / r)
      expect(Math.hypot(n[i], n[i + 1], n[i + 2])).toBeCloseTo(1, 5)
    }
    expect(far).toBeLessThan(0.004)
    expect(askew).toBeGreaterThan(0.995)
  })

  it('has no cracks in a shape with a hole through it, or in two that touch', () => {
    const ring = isosurface((x, y, z) => (Math.hypot(x, z) - 1) ** 2 + y * y, { level: 0.16, x: [-1.7, 1.7], y: [-0.7, 0.7], samples: [40, 20, 40] })
    const r = measure(ring)
    expect([r.open, r.crowded, r.euler]).toEqual([0, 0, 0])
    expect(r.facing).toBe(true)
    // two blobs, apart: two spheres' worth
    const blobs = isosurface((x, y, z) => 1 / ((x - 1) ** 2 + y * y + z * z) + 1 / ((x + 1) ** 2 + y * y + z * z), { level: 3, x: [-2, 2], y: [-1, 1], z: [-1, 1], samples: [48, 24, 24] })
    const b = measure(blobs)
    expect([b.open, b.crowded, b.euler]).toEqual([0, 0, 4])
    // and the value falls outwards here, so its normals point in - the way the value rises
    expect(b.facing).toBe(true)
  })

  it('stops at the box, open, where the surface runs out of it', () => {
    const g = isosurface(sphere, { level: 1, x: [-0.8, 0.8], samples: 16 })
    const m = measure(g)
    expect(m.open).toBeGreaterThan(0)
    expect(m.crowded).toBe(0)
    for (let i = 0; i < g.positions.length; i++) expect(Math.abs(g.positions[i])).toBeLessThanOrEqual(0.8 + 1e-6)
    // nothing of it in the box: an empty geometry, not an error
    expect(isosurface(sphere, { level: 9, x: [-1, 1], samples: 8 }).positions.length).toBe(0)
  })

  it('leaves the surface open where the function has no value', () => {
    const g = isosurface((x, y, z) => Math.sqrt(x) + y * y + z * z, { level: 1, x: [-1, 1.2], samples: 20 })
    const m = measure(g)
    expect(m.triangles).toBeGreaterThan(50)
    expect(m.crowded).toBe(0)
    for (let i = 0; i < g.positions.length; i += 3) expect(g.positions[i]).toBeGreaterThanOrEqual(0)
  })

  it('takes a formula as text, with params, and a grid of values', () => {
    const coded = isosurface((x, y, z) => x * x / 4 + y * y + z * z, { level: 1, x: [-2.2, 2.2], y: [-1.2, 1.2], z: [-1.2, 1.2], samples: [24, 14, 14] })
    const typed = isosurface('x^2 / a + y^2 + z^2', { level: 1, x: [-2.2, 2.2], y: [-1.2, 1.2], z: [-1.2, 1.2], samples: [24, 14, 14], params: { a: 4 } })
    expect([...typed.positions]).toEqual([...coded.positions])
    expect([...typed.indices]).toEqual([...coded.indices])
    const { values } = sampleGrid((x, y, z) => x * x / 4 + y * y + z * z, [[-2.2, 2.2], [-1.2, 1.2], [-1.2, 1.2]], [24, 14, 14])
    const measured = isosurface({ values, size: [24, 14, 14] }, { level: 1, x: [-2.2, 2.2], y: [-1.2, 1.2], z: [-1.2, 1.2] })
    expect([...measured.positions]).toEqual([...coded.positions])
    expect([...measured.normals]).toEqual([...coded.normals])
    // the grid is x fastest: its first row runs along x
    const cut = cutGrid([0, 2, 0, 2, 0, 2, 0, 2], 2, 2, 2, 1, [0, 0, 0], [1, 1, 1])
    for (let i = 0; i < cut.positions.length; i += 3) expect(cut.positions[i]).toBeCloseTo(0.5, 6)
    for (let i = 0; i < cut.normals.length; i += 3) expect([cut.normals[i], cut.normals[i + 1], cut.normals[i + 2]]).toEqual([1, 0, 0])
  })

  it('says what is wrong with what it is given', () => {
    expect(() => isosurface(/** @type {any} */ (5))).toThrow(/isosurface\(\): its first argument is a function of x, y and z, its formula as text/)
    expect(() => isosurface('x + w')).toThrow(/isosurface\(\): formula "x \+ w" at 5: 'w' isn't a name it knows/)
    expect(() => isosurface('a * x', { params: { a: /** @type {any} */ ('2') } })).toThrow(/uses the param 'a' as a number/)
    expect(() => isosurface(sphere, { x: /** @type {any} */ ([1, 1]) })).toThrow(/x is the box's range along it, two different numbers/)
    expect(() => isosurface(sphere, { samples: 1 })).toThrow(/samples is how many along each of x, y and z, 2 or more/)
    expect(() => isosurface(sphere, { samples: 200 })).toThrow(/at most 4000000/)
    expect(() => isosurface(sphere, { level: /** @type {any} */ ('1') })).toThrow(/level is the value the surface is at/)
    expect(() => isosurface(sphere, /** @type {any} */ ({ levels: 1 }))).toThrow(/unknown option 'levels' - it takes level, x, y, z, samples and params/)
    expect(() => isosurface({ values: [1, 2, 3], size: [2, 2, 2] })).toThrow(/a grid of size \[2, 2, 2\] has 8 values \(x fastest, z slowest\), got 3/)
    expect(() => isosurface({ values: [], size: /** @type {any} */ ([2, 2]) })).toThrow(/a grid's size is its count of values along x, y and z/)
  })
})

describe("a chart's surface at a level", () => {
  it('is a surface of the corners where fn is the level, joined as its mesh says', () => {
    const s = normalise({ mark: 'surface', fn: 'x^2 + y^2 + z^2', level: 1, x: [-1.3, 1.3], samples: 20 })
    expect(s.mark).toBe('surface')
    expect(s.grid).toBeNull()
    const mesh = /** @type {{ indices: Uint32Array }} */ (s.mesh)
    expect(mesh.indices.length % 3).toBe(0)
    expect(Math.max(...mesh.indices)).toBe(s.rows.length - 1)
    expect(/** @type {Float32Array} */ (s.normals).length).toBe(s.rows.length * 3)
    for (const row of s.rows) expect(Math.hypot(row.x, row.y, row.z)).toBeCloseTo(1, 1)
    // y and z take x's range, every axis is pinned to the box, in equal units
    expect(s.channels.y.scale.domain).toEqual([-1.3, 1.3])
    expect(s.channels.z.scale.domain).toEqual([-1.3, 1.3])
    expect(s.options.equal).toBe(true)
    expect(s.about).toMatch(/the surface where fn\(x, y, z\) = 1, 20 × 20 × 20 samples, \d+ triangles/)
    // a function does as well as its text
    const coded = normalise({ mark: 'surface', fn: (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) => x * x + y * y + z * z, level: 1, x: [-1.3, 1.3], samples: 20 })
    expect(coded.rows).toEqual(s.rows)
  })

  it('draws, and draws again as its level, params and time change', () => {
    const plot = chart({ mark: 'surface', fn: 'x^2 / a + y^2 + z^2', level: 1, x: [-2.2, 2.2], y: [-1.2, 1.2], z: [-1.2, 1.2], samples: [20, 12, 12], params: { a: 4 }, transition: false })
    const mesh = /** @type {any} */ (plot.marks[0])
    const first = mesh.geometry.vertexCount
    expect(first).toBeGreaterThan(100)
    expect(mesh.geometry.indices.length % 3).toBe(0)
    expect(mesh.geometry.hasNormals).toBe(true)
    expect(mesh.data.length).toBe(first)
    plot.update({ level: 0.5 })
    expect(mesh.geometry.vertexCount).toBeLessThan(first)
    plot.update({ params: { a: 1 }, level: 1 })
    for (const row of mesh.data) expect(Math.hypot(row.x, row.y, row.z)).toBeCloseTo(1, 1)
    expect(plot.toJSON()).toMatchObject({ fn: 'x^2 / a + y^2 + z^2', level: 1, params: { a: 1 } })
    const moving = chart({ mark: 'surface', fn: 'x^2 + y^2 + z^2 - sin(t) / 4', level: 1, x: [-1.4, 1.4], samples: 12, time: true })
    expect(/** @type {any} */ (moving.marks[0]).geometry.vertexCount).toBeGreaterThan(50)
  })

  it('says what is wrong with a spec', () => {
    const box = { mark: 'surface', x: [-1, 1] }
    expect(() => normalise({ ...box, fn: 'x^2 + y^2 + z^2', level: 9 })).toThrow(/fn is never 9 in the box sampled \(x -1 to 1, y -1 to 1, z -1 to 1\) - it runs from 0\.\d+ to 3 there: give a level between those, or other ranges/)
    expect(() => normalise({ ...box, fn: 'x^2 + y^2 + z^2', level: '1' })).toThrow(/'level' is the value the surface is drawn at - fn\(x, y, z\) = level - a number such as 0/)
    expect(() => normalise({ mark: 'surface', fn: 'x + y + z', level: 0 })).toThrow(/needs the range of x to sample/)
    expect(() => normalise({ mark: 'curve', fn: 'x + y + z', level: 0, x: [-1, 1] })).toThrow(/'level' is the value a surface is drawn at - fn\(x, y, z\) = level, with mark: 'surface', not 'curve'/)
    expect(() => normalise({ ...box, coords: 'spherical', fn: '1', level: 0 })).toThrow(/with mark: 'surface' and no coords/)
    expect(() => normalise({ ...box, fn: 'x + y + z', level: 0, u: [0, 1] })).toThrow(/a surface at a level is over x, y and z - fn\(x, y, z\) = level - not u/)
    expect(() => normalise({ ...box, fn: () => [1, 2, 3], level: 0 })).toThrow(/with a level, fn\(x, y, z\) returns one number/)
    expect(() => normalise({ ...box, fn: 'x + y', level: 0, samples: [8, 8] })).toThrow(/'samples' is how many points to sample, for all or for each of x, y and z/)
    expect(() => normalise({ mark: 'bar', data: [{ a: 1, b: 2 }], x: 'a', y: 'b', level: 0 })).toThrow(/'level' is for charts of a function/)
    // and a height surface whose formula uses y is told about level
    expect(() => normalise({ ...box, z: [-1, 1], fn: 'x^2 + y^2 + z^2 - 1' })).toThrow(/'y' isn't a name it knows - it knows x, z .* for the surface where fn\(x, y, z\) is one value, add level: 0/)
  })
})
