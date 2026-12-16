import { describe, expect, it } from 'vitest'
import { Geometry, box, merge, plane, sphere } from '../src/index.js'

/** The signed volume inside a closed shape: positive when its triangles face out. @param {Geometry} g */
const volume = (g) => {
  const p = g.positions, ix = /** @type {Uint16Array} */ (g.indices)
  let v = 0
  for (let t = 0; t < ix.length; t += 3) {
    const [a, b, c] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3]
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6
  }
  return v
}

describe('merge', () => {
  it('puts several shapes in one geometry, each placed and scaled', () => {
    const b = box()
    const g = merge([b, { geometry: b, position: [3, 0, 0], scale: [2, 1, 1] }])
    expect(g.vertexCount).toBe(b.vertexCount * 2)
    expect(g.elementCount).toBe(b.elementCount * 2)
    expect(Array.from(g.bounds.min)).toEqual([-0.5, -0.5, -0.5])
    expect(Array.from(g.bounds.max)).toEqual([4, 0.5, 0.5])
    expect(volume(g)).toBeCloseTo(3)
    expect(b.bounds.max[0]).toBe(0.5)
  })

  it('turns positions and normals together, normals staying square to a squashed surface', () => {
    const g = merge([{ geometry: plane(), rotation: [Math.PI / 2, 0, 0] }])
    for (let i = 0; i < g.vertexCount; i++) {
      expect(g.positions[i * 3 + 1] ** 2).toBeCloseTo(0.25)
      expect(g.normals[i * 3 + 2]).toBeCloseTo(1)
    }
    const s = merge([{ geometry: sphere(1), scale: [1, 0.5, 1] }])
    for (let i = 0; i < s.vertexCount; i++) {
      const [x, y, z] = s.positions.subarray(i * 3, i * 3 + 3), n = s.normals.subarray(i * 3, i * 3 + 3)
      const l = Math.hypot(x, y * 4, z)
      expect(n[0] * x / l + n[1] * y * 4 / l + n[2] * z / l).toBeCloseTo(1, 4)
    }
  })

  it('keeps a mirrored piece facing out', () => {
    expect(volume(merge([{ geometry: box(), scale: [-1, 1, 1] }]))).toBeCloseTo(1)
  })

  it('colours each piece, the rest white or as they were', () => {
    const own = new Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], colors: [0, 1, 0, 0, 1, 0, 0, 1, 0] })
    const g = merge([{ geometry: box(), color: '#ff0000' }, box(), own])
    const c = /** @type {Float32Array} */ (g.colors), n = box().vertexCount
    expect(Array.from(c.subarray(0, 3))).toEqual([1, 0, 0])
    expect(Array.from(c.subarray(n * 3, n * 3 + 3))).toEqual([1, 1, 1])
    expect(Array.from(c.subarray(-3))).toEqual([0, 1, 0])
    expect(merge([box()]).colors).toBe(null)
  })

  it('keeps uvs only when every piece has them', () => {
    expect(merge([box(), sphere()]).uvs).toHaveLength((box().vertexCount + sphere().vertexCount) * 2)
    expect(merge([box(), new Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] })]).uvs).toBe(null)
  })

  it('says what is wrong', () => {
    expect(() => merge([])).toThrow('merge(): expected a list')
    expect(() => merge(/** @type {any} */ ([{ position: [0, 0, 0] }]))).toThrow("part 0 needs a 'geometry'")
    expect(() => merge(/** @type {any} */ ([{ geometry: box(), colour: 'red' }]))).toThrow('colour')
    expect(() => merge([{ geometry: box(), scale: 0 }])).toThrow("'scale' can't be 0")
  })
})
