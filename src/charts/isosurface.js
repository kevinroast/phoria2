// The surface where a function of x, y and z takes one value - x² + y² + z² = 1 is a sphere - as
// triangles: an isosurface. For a chart (mark: 'surface' with a level) and, as isosurface(), a
// Geometry for any Mesh - blobs that merge, a scan's skin, an orbital.
//
// The box is sampled on a grid, and each cell of it cut into six tetrahedra round one diagonal (the
// same way in every cell, so neighbours agree on the faces between them and the surface has no
// cracks). A tetrahedron is cut by the surface in a triangle or a quad, its corners where the value
// crosses the level along its edges - which needs no table of cases, as marching cubes does.
// Corners are shared between the triangles round them, and each has the function's gradient as its
// normal, so the surface shades as the smooth thing it is.
import { Geometry } from '../geometry/Geometry.js'
import { describe, fail } from '../validate.js'
import { formula } from './expression.js'

// a cell's eight corners are its low corner plus 0 or 1 along x (bit 0), y (bit 1) and z (bit 2);
// each tetrahedron walks from corner 0 to corner 7 along the three axes in one of their six orders
const TETRAHEDRA = [[0, 1, 3, 7], [0, 1, 5, 7], [0, 2, 3, 7], [0, 2, 6, 7], [0, 4, 5, 7], [0, 4, 6, 7]]

// a crossing this near an end of its edge (as a fraction of the edge) is put on the grid point there,
// one corner for every edge that ends at it: the triangles between such corners would be thinner
// than 32-bit positions hold the shape of, and are left out
const SNAP = 0.01

// the most samples there can be in all: a grid is read whole, and a typed-in count can be anything
const MAX_POINTS = 4_000_000

/**
 * A grid of values cut at a level. The grid is nx × ny × nz values, x fastest and z slowest
 * (values[i + nx * (j + ny * k)]), its corners at `from` and a `step` apart along each axis.
 * @internal
 * @param {ArrayLike<number>} values @param {number} nx @param {number} ny @param {number} nz
 * @param {number} level
 * @param {[number, number, number]} from @param {[number, number, number]} step
 * @returns {{ positions: Float32Array, normals: Float32Array, indices: Uint32Array }} normals: the
 *   gradient, unit length, pointing the way the value rises - and the triangles wound to face it
 */
export function cutGrid(values, nx, ny, nz, level, from, step) {
  const slab = nx * ny
  /** @type {number[]} */
  const positions = [], normals = [], indices = []
  // a corner of the surface for each grid edge it crosses, found by the edge's two ends
  /** @type {Map<number, number>} */
  const made = new Map()
  const total = nx * ny * nz
  /** The value's gradient at a grid point: central differences, one-sided at the box's faces. @param {number} p @param {number} axis */
  const slope = (p, axis) => {
    const i = p % nx, j = Math.floor(p / nx) % ny, k = Math.floor(p / slab)
    const at = axis === 0 ? i : axis === 1 ? j : k, n = axis === 0 ? nx : axis === 1 ? ny : nz, stride = axis === 0 ? 1 : axis === 1 ? nx : slab
    // a neighbour with no value (outside the function's domain) is left out, as one past the box is
    const lo = at > 0 && values[p - stride] === values[p - stride] ? p - stride : p, hi = at < n - 1 && values[p + stride] === values[p + stride] ? p + stride : p
    return hi === lo ? 0 : (values[hi] - values[lo]) / ((hi - lo) / stride * step[axis])
  }
  /** The surface's corner on the edge between two grid points, one each side of the level. @param {number} a @param {number} b */
  const corner = (a, b) => {
    const va = values[a], vb = values[b]
    let t = (level - va) / (vb - va)
    // on a grid point: keyed by the point alone (past every pair's key)
    const on = t < SNAP ? a : t > 1 - SNAP ? b : -1
    if (on >= 0) t = on === a ? 0 : 1
    const key = on >= 0 ? total * total + on : a < b ? a * total + b : b * total + a
    let index = made.get(key)
    if (index !== undefined) return index
    const s = 1 - t
    index = positions.length / 3
    for (let axis = 0; axis < 3; axis++) {
      const stride = axis === 0 ? 1 : axis === 1 ? nx : slab, n = axis === 0 ? nx : axis === 1 ? ny : nz
      const pa = Math.floor(a / stride) % n, pb = Math.floor(b / stride) % n
      positions.push(from[axis] + (pa * s + pb * t) * step[axis])
    }
    const gx = slope(a, 0) * s + slope(b, 0) * t, gy = slope(a, 1) * s + slope(b, 1) * t, gz = slope(a, 2) * s + slope(b, 2) * t
    const length = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1
    normals.push(gx / length, gy / length, gz / length)
    made.set(key, index)
    return index
  }
  /** A triangle, wound so that it faces the way its corners' normals do. @param {number} a @param {number} b @param {number} c */
  const triangle = (a, b, c) => {
    if (a === b || b === c || a === c) return
    const p = a * 3, q = b * 3, r = c * 3
    const ux = positions[q] - positions[p], uy = positions[q + 1] - positions[p + 1], uz = positions[q + 2] - positions[p + 2]
    const vx = positions[r] - positions[p], vy = positions[r + 1] - positions[p + 1], vz = positions[r + 2] - positions[p + 2]
    const facing = (uy * vz - uz * vy) * (normals[p] + normals[q] + normals[r]) + (uz * vx - ux * vz) * (normals[p + 1] + normals[q + 1] + normals[r + 1]) +
      (ux * vy - uy * vx) * (normals[p + 2] + normals[q + 2] + normals[r + 2])
    if (facing >= 0) indices.push(a, b, c)
    else indices.push(a, c, b)
  }
  const cell = [0, 0, 0, 0, 0, 0, 0, 0], inside = [0, 0, 0, 0], outside = [0, 0, 0, 0]
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const p = i + nx * j + slab * k
        // most cells are wholly one side of the level, and are passed over here. A value that isn't a
        // number (outside the function's domain) leaves its cells open: NaN compares as neither side
        let below = 0, above = 0
        for (let c = 0; c < 8; c++) {
          const q = cell[c] = p + (c & 1) + (c & 2 ? nx : 0) + (c & 4 ? slab : 0)
          const v = values[q]
          if (v < level) below++
          else if (v >= level) above++
        }
        if (below === 0 || above === 0 || below + above < 8) continue
        for (const tetrahedron of TETRAHEDRA) {
          let n = 0, m = 0
          for (const c of tetrahedron) {
            if (values[cell[c]] < level) inside[n++] = cell[c]
            else outside[m++] = cell[c]
          }
          if (n === 0 || n === 4) continue
          if (n === 1) triangle(corner(inside[0], outside[0]), corner(inside[0], outside[1]), corner(inside[0], outside[2]))
          else if (n === 3) triangle(corner(outside[0], inside[0]), corner(outside[0], inside[1]), corner(outside[0], inside[2]))
          else {
            // two each side: a quad, round the four edges that cross
            const a = corner(inside[0], outside[0]), b = corner(inside[0], outside[1]), c = corner(inside[1], outside[1]), d = corner(inside[1], outside[0])
            triangle(a, b, c)
            triangle(a, c, d)
          }
        }
      }
    }
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) }
}

/**
 * A function of x, y and z sampled over a box, as the grid cutGrid() takes.
 * @internal
 * @param {(x: number, y: number, z: number) => number} fn
 * @param {[number, number][]} ranges x, y and z @param {number[]} counts samples along each
 * @param {(v: any, x: number, y: number, z: number) => number} [check] a look at each value, to refuse what isn't a number
 */
export function sampleGrid(fn, ranges, counts, check) {
  const [nx, ny, nz] = counts
  const from = /** @type {[number, number, number]} */ (ranges.map((r) => r[0]))
  const step = /** @type {[number, number, number]} */ (ranges.map((r, a) => (r[1] - r[0]) / (counts[a] - 1)))
  const values = new Float32Array(nx * ny * nz)
  let p = 0
  for (let k = 0; k < nz; k++) {
    const z = from[2] + k * step[2]
    for (let j = 0; j < ny; j++) {
      const y = from[1] + j * step[1]
      for (let i = 0; i < nx; i++) {
        const x = from[0] + i * step[0], v = fn(x, y, z)
        values[p++] = check ? check(v, x, y, z) : v
      }
    }
  }
  return { values, nx, ny, nz, from, step }
}

/**
 * The surface where a function of x, y and z takes one value, as a Geometry - with normals, so it
 * shades smoothly, and its triangles facing the way the value rises (outwards, for x² + y² + z²).
 *
 *     isosurface((x, y, z) => x * x + y * y + z * z, { level: 1, x: [-1.2, 1.2] })       // a sphere
 *     isosurface('cos(x) + cos(y) + cos(z)', { x: [-6, 6], samples: 48 })                // text, as a chart's fn
 *     isosurface({ values, size: [64, 64, 40] }, { level: 300, x: [0, 32], y: [0, 32], z: [0, 20] })   // measured: a scan
 *
 * The box is x, y and z - each [low, high], y and z as x where left out. `samples` is how many
 * along each (one number, or three; default 40): more is smoother and slower, by the cube. A grid of
 * values is size[0] × size[1] × size[2] numbers, x fastest and z slowest. The surface stops at the
 * box's faces, open. To move it - blobs that merge - make it again and give the mesh the new one
 * (and dispose() of the old).
 * @param {((x: number, y: number, z: number) => number) | string | { values: ArrayLike<number>, size: [number, number, number] }} field
 * @param {{ level?: number, x?: [number, number], y?: [number, number], z?: [number, number], samples?: number | [number, number, number], params?: Record<string, number> }} [options]
 *   params: the values of a formula's other names
 * @returns {Geometry}
 */
export function isosurface(field, options = {}) {
  const { level = 0, x = [-1, 1], y = x, z = x, samples = 40, params = {} } = options
  for (const key of Object.keys(options)) {
    if (!['level', 'x', 'y', 'z', 'samples', 'params'].includes(key)) fail('isosurface()', `unknown option '${key}' - it takes level, x, y, z, samples and params`)
  }
  if (typeof level !== 'number' || !Number.isFinite(level)) fail('isosurface()', `level is the value the surface is at, a number (default 0), got ${describe(level)}`)
  const ranges = /** @type {[number, number][]} */ ([['x', x], ['y', y], ['z', z]].map(([name, r]) => {
    if (!Array.isArray(r) || r.length !== 2 || !r.every((n) => typeof n === 'number' && Number.isFinite(n)) || r[0] === r[1]) {
      fail('isosurface()', `${name} is the box's range along it, two different numbers such as [-2, 2], got ${describe(r)}`)
    }
    return r
  }))
  let grid
  if (field && typeof field === 'object') {
    const { values, size } = field
    if (!Array.isArray(size) || size.length !== 3 || !size.every((n) => Number.isInteger(n) && n >= 2)) fail('isosurface()', `a grid's size is its count of values along x, y and z, each 2 or more, such as [64, 64, 40], got ${describe(size)}`)
    const [nx, ny, nz] = size
    if (!values || typeof values.length !== 'number' || values.length !== nx * ny * nz) fail('isosurface()', `a grid of size [${size.join(', ')}] has ${nx * ny * nz} values (x fastest, z slowest), got ${values && typeof values.length === 'number' ? values.length : describe(values)}`)
    const from = /** @type {[number, number, number]} */ (ranges.map((r) => r[0]))
    const step = /** @type {[number, number, number]} */ (ranges.map((r, a) => (r[1] - r[0]) / (size[a] - 1)))
    grid = { values, nx, ny, nz, from, step }
  } else {
    const counts = Array.isArray(samples) ? samples : [samples, samples, samples]
    if (counts.length !== 3 || !counts.every((n) => Number.isInteger(n) && n >= 2)) fail('isosurface()', `samples is how many along each of x, y and z, 2 or more - one number or three - got ${describe(samples)}`)
    if (counts[0] * counts[1] * counts[2] > MAX_POINTS) fail('isosurface()', `samples ${counts.join(' × ')} is ${counts[0] * counts[1] * counts[2]} points - at most ${MAX_POINTS} (158 a side)`)
    let fn = field
    if (typeof field === 'string') {
      const names = ['x', 'y', 'z', ...Object.keys(params).filter((k) => !['x', 'y', 'z'].includes(k))]
      const { step, used } = formula(field, names, 'isosurface()', undefined, (i) => (i >= 3 && typeof params[names[i]] === 'number' ? params[names[i]] : undefined))
      const env = new Float64Array(names.length)
      for (let i = 3; i < names.length; i++) {
        if (used[i] && typeof params[names[i]] !== 'number') fail('isosurface()', `formula "${field}" uses the param '${names[i]}' as a number, got ${describe(params[names[i]])}`)
        env[i] = params[names[i]]
      }
      fn = (a, b, c) => {
        env[0] = a
        env[1] = b
        env[2] = c
        return step(env)
      }
    }
    if (typeof fn !== 'function') fail('isosurface()', `its first argument is a function of x, y and z, its formula as text ("x^2 + y^2 + z^2"), or a grid { values, size }, got ${describe(field)}`)
    grid = sampleGrid(/** @type {(x: number, y: number, z: number) => number} */ (fn), ranges, counts)
  }
  const cut = cutGrid(grid.values, grid.nx, grid.ny, grid.nz, level, grid.from, grid.step)
  return new Geometry(cut)
}
