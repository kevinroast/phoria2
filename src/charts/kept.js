// Geometry a chart keeps from frame to frame and writes in place: lines, dots and fills redrawn every
// frame of a tween, or every append of a stream, make no new Geometry - nor GPU buffer - until they
// outgrow the room they have, and then get twice what they need.
import { Geometry } from '../geometry/Geometry.js'

/** @type {WeakMap<Geometry, number>} how many vertices were written into each, last time */
const writtenTo = new WeakMap()

/**
 * A geometry with room for so many vertices (and indices), colours with them or not: the one given
 * when it has the room and the same arrays, else a new one with room to spare - the old one disposed.
 * Write into its arrays from the start, then call written().
 * @param {Geometry} old
 * @param {number} vertices
 * @param {{ indices?: number, colors?: boolean }} [options] indices: how many (0 for none)
 * @returns {Geometry}
 */
export function room(old, vertices, { indices = 0, colors = true } = {}) {
  const fits = old.positions.length >= vertices * 3 && !!old.colors === colors && (!colors || old.colors?.length === old.positions.length) &&
    (indices ? !!old.indices && old.indices.length >= indices : !old.indices) && !old.hasNormals && !old.uvs && writtenTo.has(old)
  if (fits) return old
  // a power of two at least half again as many: an even count, so segments pair up; and indices in
  // whole triangles (two a quad)
  const cap = Math.max(8, 2 ** Math.ceil(Math.log2(Math.max(1, vertices * 1.5))))
  const g = new Geometry({
    positions: new Float32Array(cap * 3),
    ...(colors ? { colors: new Float32Array(cap * 3) } : {}),
    ...(indices ? { indices: new Uint32Array(Math.max(6, Math.ceil((indices * 1.5) / 6) * 6)) } : {}),
  })
  writtenTo.set(g, 0)
  g.drawCount = 0
  old.dispose()
  return g
}

/**
 * After writing a room() geometry from the start: draw that many vertices (or indices, for an indexed
 * one), and clear what is left of the last frame's past them, so its bounds are only what is drawn
 * (and the origin).
 * @param {Geometry} g @param {number} vertices @param {number} [indices]
 * @returns {Geometry}
 */
export function written(g, vertices, indices = 0) {
  const was = writtenTo.get(g) ?? 0
  if (was > vertices) g.positions.fill(0, vertices * 3, was * 3)
  writtenTo.set(g, vertices)
  g.drawCount = g.indices ? indices : vertices
  return g.needsUpdate()
}

/**
 * A kept geometry holding these positions (and colours) - for marks that build their arrays first.
 * @param {Geometry} old @param {ArrayLike<number>} positions @param {ArrayLike<number> | null} [colors]
 * @returns {Geometry}
 */
export function keep(old, positions, colors = null) {
  const n = positions.length / 3
  const g = room(old, n, { colors: !!colors })
  g.positions.set(positions)
  if (colors) /** @type {Float32Array} */ (g.colors).set(colors)
  return written(g, n)
}
