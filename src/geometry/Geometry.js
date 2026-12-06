import { Box3 } from '../value/Box3.js'
import { checkOptions, describe, fail } from '../validate.js'

/**
 * @typedef {object} GeometryOptions
 * @property {ArrayLike<number>} positions xyz per vertex
 * @property {ArrayLike<number>} [normals] xyz per vertex; computed (smooth) when missing
 * @property {ArrayLike<number>} [uvs] uv per vertex - glTF convention, (0, 0) is the image's top left
 * @property {ArrayLike<number>} [uvs2] a second uv per vertex, for maps that need every surface on its own
 *   patch of texture - baked occlusion and light maps (a texture's uvSet: 1 reads it)
 * @property {ArrayLike<number>} [colors] rgb per vertex, sRGB 0-1 like every colour input
 * @property {ArrayLike<number>} [sizes] points: one per vertex, a multiple of the material's size
 * @property {ArrayLike<number>} [opacities] points: one per vertex, 0-1, multiplying the material's opacity
 * @property {ArrayLike<number>} [angles] points: one per vertex, radians anticlockwise on screen - turns
 *   each point's texture
 * @property {ArrayLike<number>} [indices] vertex indices; triangles for meshes, pairs for lines
 */

const OPTIONS = ['positions', 'normals', 'uvs', 'uvs2', 'colors', 'sizes', 'opacities', 'angles', 'indices']
// the per-point arrays: Points with any of them draw each point as its own square, sized, faded and turned
const POINT_ARRAYS = /** @type {const} */ (['sizes', 'opacities', 'angles'])

/**
 * Vertex data: flat typed arrays plus an optional index. Generators such as box() and sphere()
 * return one; build your own from arrays. Change the arrays in place and call needsUpdate().
 */
export class Geometry {
  /** The options it takes. */
  static OPTIONS = OPTIONS
  /** @type {Float32Array} */ positions
  /** @type {Float32Array | null} */ uvs = null
  /** A second UV set, for baked occlusion and light maps. @type {Float32Array | null} */ uvs2 = null
  /** @type {Float32Array | null} */ colors = null
  /** Points: each one's size, as a multiple of the material's. @type {Float32Array | null} */ sizes = null
  /** Points: each one's opacity, 0-1, times the material's. @type {Float32Array | null} */ opacities = null
  /** Points: each one's turn on screen, in radians anticlockwise. @type {Float32Array | null} */ angles = null
  /** @type {Uint16Array | Uint32Array | null} */ indices = null

  /** @internal Bumped by needsUpdate() so renderers know to re-upload. */
  version = 0
  /**
   * @internal The names of the only arrays the last needsUpdate() changed ('positions', 'colors',
   * ...), so a renderer refills just those. Set by code that knows what it changed - an Emitter, whose
   * colours seldom change. null: any of them may have changed. needsUpdate() clears it, so set it
   * after that call.
   * @type {readonly string[] | null}
   */
  changedOnly = null

  /**
   * Draw only the first `drawCount` vertices (indices, when indexed), or all of them when null -
   * for geometry that fills up over time, such as particles. Picking honours it too.
   * @type {number | null}
   */
  drawCount = null

  /**
   * How this geometry was made, when it came from a generator - lets toJSON() stay small.
   * @type {{ type: string } & Record<string, unknown> | null}
   */
  source = null
  /**
   * @internal Skinning and blend shapes, from a glTF model: the joints and weights each vertex
   * follows, and its morph targets. Kept by clone(); not by toJSON().
   * @type {import('../scene/deform.js').Deform | null}
   */
  deform = null

  /** @type {Float32Array | null} */
  #normals = null
  /** The normals were worked out on first read, rather than given or asked for: they follow the shape. */
  #autoNormals = false
  /** @type {Box3 | null} */
  #bounds = null
  /** @type {Set<() => void>} */
  #onDispose = new Set()

  /** @param {GeometryOptions} options */
  constructor(options) {
    checkOptions('Geometry', options, OPTIONS)
    if (!options?.positions) fail('Geometry', "'positions' is required - an array of x, y, z per vertex")
    this.positions = toFloat32('positions', options.positions, 3)
    const n = this.vertexCount
    if (options.normals) this.#normals = toFloat32('normals', options.normals, 3, n)
    if (options.uvs) this.uvs = toFloat32('uvs', options.uvs, 2, n)
    if (options.uvs2) this.uvs2 = toFloat32('uvs2', options.uvs2, 2, n)
    if (options.colors) this.colors = toFloat32('colors', options.colors, 3, n)
    for (const name of POINT_ARRAYS) if (options[name]) this[name] = toFloat32(name, options[name], 1, n)
    if (options.indices) {
      // starts at -1, so an empty index list passes the check below even when there are no vertices
      let max = -1
      for (let i = 0; i < options.indices.length; i++) {
        const v = options.indices[i]
        if (!Number.isInteger(v) || v < 0) fail('Geometry', `'indices' must be whole numbers 0 or more, found ${describe(v)} at ${i}`)
        if (v > max) max = v
      }
      if (max >= n) fail('Geometry', `'indices' refers to vertex ${max} but there are only ${n} vertices`)
      this.indices = n > 65535 ? Uint32Array.from(options.indices) : Uint16Array.from(options.indices)
    }
  }

  /**
   * xyz per vertex. Computed (smooth) from the triangles on first read when not supplied, so
   * points and lines - whose geometry has no triangles - never pay for them - and computed again after
   * needsUpdate(), so they follow positions edited in place. Normals that were supplied, assigned or
   * made by calling computeNormals() are kept as they are.
   * @type {Float32Array}
   */
  get normals() {
    if (!this.#normals) {
      this.computeNormals()
      this.#autoNormals = true
    }
    return /** @type {Float32Array} */ (this.#normals)
  }

  set normals(v) {
    this.#normals = v
    this.#autoNormals = false
  }

  /** True once normals exist, supplied or computed. */
  get hasNormals() {
    return this.#normals !== null
  }

  /** @returns {number} */
  get vertexCount() {
    return this.positions.length / 3
  }

  /** Number of indices if indexed, otherwise vertices. @returns {number} */
  get elementCount() {
    return this.indices ? this.indices.length : this.vertexCount
  }

  /** The elements actually drawn: elementCount, limited by drawCount. @returns {number} */
  get drawnCount() {
    return this.drawCount === null ? this.elementCount : Math.max(0, Math.min(this.drawCount, this.elementCount))
  }

  /**
   * The vertices actually drawn as points: vertexCount, limited by drawCount. Points draw each vertex
   * once and ignore the index, so a mesh's indexed geometry can be shown as its vertices too.
   * @returns {number}
   */
  get drawnVertices() {
    return this.drawCount === null ? this.vertexCount : Math.max(0, Math.min(this.drawCount, this.vertexCount))
  }

  /** Local space bounds, cached until needsUpdate(). @returns {Box3} */
  get bounds() {
    return this.#bounds ??= new Box3().expandByPositions(this.positions)
  }

  /**
   * Call after editing the arrays in place. It is no longer what its generator made, so toJSON() saves
   * the arrays; normals that were worked out on first read are worked out again on the next.
   * @returns {this}
   */
  needsUpdate() {
    this.changedOnly = null
    this.source = null
    if (this.#autoNormals) this.#normals = null
    return this.#changed()
  }

  #changed() {
    this.version++
    this.#bounds = null
    return this
  }

  /**
   * Compute vertex normals from the triangles. Smooth normals average the faces sharing each vertex;
   * flat normals give every face its own vertices (a faceted look), so indexed geometry becomes
   * non-indexed. Non-indexed geometry is assumed to already have its own vertices per triangle.
   * @param {{ flat?: boolean }} [options]
   * @returns {this}
   */
  computeNormals({ flat = false } = {}) {
    if (flat && this.indices) this.#unweld()
    const p = this.positions
    const normals = new Float32Array(p.length)
    const triangles = this.elementCount - (this.elementCount % 3)
    for (let t = 0; t < triangles; t += 3) {
      const a = this.#index(t), b = this.#index(t + 1), c = this.#index(t + 2)
      // face normal (b - a) x (c - a), unnormalised so larger faces weigh more
      const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2]
      const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2]
      const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx
      for (const v of [a, b, c]) {
        normals[v * 3] += nx
        normals[v * 3 + 1] += ny
        normals[v * 3 + 2] += nz
      }
    }
    for (let i = 0; i < normals.length; i += 3) {
      const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2])
      if (len > 0) {
        normals[i] /= len
        normals[i + 1] /= len
        normals[i + 2] /= len
      }
    }
    this.normals = normals
    // #changed(), not needsUpdate(), so `source` is kept: the positions are still what the generator
    // made, and the normals follow from them
    return this.#changed()
  }

  /** A copy with its own arrays. @returns {Geometry} */
  clone() {
    // normals worked out from the triangles are the copy's to work out again: given ones would be
    // kept as they are through its own edits
    const given = this.#autoNormals ? null : this.#normals
    const g = new Geometry({
      positions: this.positions,
      normals: given ?? undefined,
      uvs: this.uvs ?? undefined,
      uvs2: this.uvs2 ?? undefined,
      colors: this.colors ?? undefined,
      sizes: this.sizes ?? undefined,
      opacities: this.opacities ?? undefined,
      angles: this.angles ?? undefined,
      indices: this.indices ?? undefined,
    })
    g.source = this.source && { ...this.source }
    g.drawCount = this.drawCount
    const d = this.deform
    if (d) {
      g.deform = { joints: d.joints && d.joints.slice(), weights: d.weights && d.weights.slice(),
        targets: d.targets.map((t) => ({ positions: t.positions.slice(), normals: t.normals && t.normals.slice(), reach: t.reach })) }
    }
    return g
  }

  /** Release GPU resources made from this geometry. It can still be used; it is re-uploaded on next render. */
  dispose() {
    for (const fn of this.#onDispose) fn()
  }

  /** @internal For renderers: called when dispose() is. Returns an unsubscribe function. @param {() => void} fn */
  onDispose(fn) {
    this.#onDispose.add(fn)
    return () => this.#onDispose.delete(fn)
  }

  /** A generator description when made by one, otherwise the raw arrays. */
  toJSON() {
    if (this.source) return { ...this.source }
    /** @type {Record<string, number[]>} */
    const json = { positions: Array.from(this.positions) }
    // worked-out normals are left to be worked out again on load
    if (this.#normals && !this.#autoNormals) json.normals = Array.from(this.#normals)
    if (this.uvs) json.uvs = Array.from(this.uvs)
    if (this.uvs2) json.uvs2 = Array.from(this.uvs2)
    if (this.colors) json.colors = Array.from(this.colors)
    for (const name of POINT_ARRAYS) if (this[name]) json[name] = Array.from(/** @type {Float32Array} */ (this[name]))
    if (this.indices) json.indices = Array.from(this.indices)
    return json
  }

  /** @param {number} i */
  #index(i) {
    return this.indices ? this.indices[i] : i
  }

  // Expand indexed vertices so no two triangles share one.
  #unweld() {
    const idx = /** @type {Uint16Array | Uint32Array} */ (this.indices)
    const expand = (src, size) => {
      if (!src) return null
      const out = new Float32Array(idx.length * size)
      for (let i = 0; i < idx.length; i++) {
        for (let k = 0; k < size; k++) out[i * size + k] = src[idx[i] * size + k]
      }
      return out
    }
    this.positions = /** @type {Float32Array} */ (expand(this.positions, 3))
    this.uvs = expand(this.uvs, 2)
    this.uvs2 = expand(this.uvs2, 2)
    this.colors = expand(this.colors, 3)
    for (const name of POINT_ARRAYS) this[name] = expand(this[name], 1)
    const d = this.deform
    if (d) {
      d.joints = expand(d.joints, 4)
      d.weights = expand(d.weights, 4)
      for (const t of d.targets) {
        t.positions = /** @type {Float32Array} */ (expand(t.positions, 3))
        t.normals = expand(t.normals, 3)
      }
    }
    this.indices = null
    this.source = null
  }
}

/**
 * @param {string} name @param {ArrayLike<number>} values @param {number} size per vertex
 * @param {number} [count] expected vertex count
 * @returns {Float32Array}
 */
function toFloat32(name, values, size, count) {
  if (!values || typeof values !== 'object' || typeof values.length !== 'number') {
    fail('Geometry', `'${name}' must be an array of numbers, got ${describe(values)}`)
  }
  if (values.length % size !== 0) fail('Geometry', `'${name}' has ${values.length} numbers - expected ${size} per vertex`)
  if (count !== undefined && values.length !== count * size) {
    fail('Geometry', `'${name}' has ${values.length / size} entries but 'positions' has ${count} vertices`)
  }
  const out = Float32Array.from(values)
  for (let i = 0; i < out.length; i++) {
    if (Number.isNaN(out[i])) fail('Geometry', `'${name}' contains a non-number at index ${i}`)
  }
  return out
}
