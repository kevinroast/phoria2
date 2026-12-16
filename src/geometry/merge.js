// Several shapes as one Geometry: a model made of pieces drawn in one go rather than one draw a piece.
import { Geometry } from './Geometry.js'
import * as mat3 from '../math/mat3.js'
import * as mat4 from '../math/mat4.js'
import * as quat from '../math/quat.js'
import { Color } from '../value/Color.js'
import { Vec3 } from '../value/Vec3.js'
import { checkOptions, describe, fail } from '../validate.js'

/** @import { ColorInput, Vec3Input } from '../types.js' */

const OWNER = 'merge()'
const PART = ['geometry', 'position', 'rotation', 'scale', 'color']

/**
 * A piece of a merged shape, placed as a node is.
 * @typedef {object} MergePart
 * @property {Geometry} geometry triangles, indexed or not
 * @property {Vec3Input} [position] default [0, 0, 0]
 * @property {Vec3Input} [rotation] Euler XYZ radians, default none
 * @property {number | Vec3Input} [scale] default 1; negative mirrors it
 * @property {ColorInput} [color] the piece's colour, into the geometry's `colors` - draw it with
 *   `vertexColors: true` and a white material. Without one, a piece keeps its own colours, or is white
 */

/**
 * One Geometry from several, each moved, turned, scaled and coloured as it goes in: a model built of
 * pieces that move together, drawn once instead of once a piece (and once again for its shadow).
 * Pieces that move apart - a wheel, an arm - stay meshes of their own. The shapes given are copied,
 * not changed. UVs are kept when every piece has them.
 * @example merge([{ geometry: box(), color: '#c33' }, { geometry: sphere(0.4), position: [0, 0.9, 0], color: '#eee' }])
 * @param {(Geometry | MergePart)[]} parts
 * @returns {Geometry}
 */
export function merge(parts) {
  if (!Array.isArray(parts) || !parts.length) fail(OWNER, `expected a list of geometries or { geometry, position, rotation, scale, color }, got ${Array.isArray(parts) ? 'an empty one' : describe(parts)}`)
  const pieces = parts.map((part, i) => {
    const p = part instanceof Geometry ? { geometry: part } : part
    checkOptions(OWNER, p, PART)
    if (!(p?.geometry instanceof Geometry)) fail(OWNER, `part ${i} needs a 'geometry' - a Geometry, got ${describe(p?.geometry)}`)
    return p
  })
  const total = pieces.reduce((n, p) => n + p.geometry.vertexCount, 0)
  const positions = new Float32Array(total * 3), normals = new Float32Array(total * 3)
  const uvs = pieces.every((p) => p.geometry.uvs) ? new Float32Array(total * 2) : undefined
  const colors = pieces.some((p) => p.color !== undefined || p.geometry.colors) ? new Float32Array(total * 3).fill(1) : undefined
  /** @type {number[]} */
  const indices = []
  const m = mat4.create(), nm = mat3.create(), q = quat.create()
  let at = 0
  for (const { geometry: g, position = [0, 0, 0], rotation = [0, 0, 0], scale = 1, color } of pieces) {
    const r = Vec3.fromInput(rotation, OWNER)
    const s = typeof scale === 'number' ? [scale, scale, scale] : Vec3.fromInput(scale, OWNER)
    if (!(s[0] && s[1] && s[2])) fail(OWNER, `'scale' can't be 0, got ${describe(scale)}`)
    quat.fromEulerXYZ(q, r[0], r[1], r[2])
    mat4.fromRotationTranslationScale(m, q, Vec3.fromInput(position, OWNER), s)
    mat3.normalFromMat4(nm, m)
    const p = g.positions, n = g.normals, count = g.vertexCount
    const rgb = color === undefined ? null : Color.fromInput(color, OWNER).toSRGB()
    for (let i = 0; i < count; i++) {
      const from = i * 3, to = (at + i) * 3
      const x = p[from], y = p[from + 1], z = p[from + 2], nx = n[from], ny = n[from + 1], nz = n[from + 2]
      const wx = nm[0] * nx + nm[3] * ny + nm[6] * nz, wy = nm[1] * nx + nm[4] * ny + nm[7] * nz, wz = nm[2] * nx + nm[5] * ny + nm[8] * nz
      const len = Math.hypot(wx, wy, wz) || 1
      for (let k = 0; k < 3; k++) positions[to + k] = m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]
      normals[to] = wx / len
      normals[to + 1] = wy / len
      normals[to + 2] = wz / len
      if (colors && rgb) colors.set(rgb, to)
    }
    if (colors && !rgb && g.colors) colors.set(g.colors, at * 3)
    if (uvs && g.uvs) uvs.set(g.uvs, at * 2)
    // a mirrored piece is inside out unless its triangles turn the other way
    const mirrored = s[0] * s[1] * s[2] < 0
    const corners = g.elementCount
    for (let t = 0; t + 2 < corners; t += 3) {
      const a = g.indices ? g.indices[t] : t, b = g.indices ? g.indices[t + 1] : t + 1, c = g.indices ? g.indices[t + 2] : t + 2
      indices.push(at + a, at + (mirrored ? c : b), at + (mirrored ? b : c))
    }
    at += count
  }
  return new Geometry({ positions, normals, uvs, colors, indices })
}
