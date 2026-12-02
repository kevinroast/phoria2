// What a shadow map was last drawn from, so one that would come out the same is kept rather than
// drawn again. A shadow map depends on its light and on what casts into it - never on the camera -
// so orbiting a still scene, a refine sample of a light that doesn't move, or another view of the
// same scene finds it as it was.
//
// The record is numbers, compared one by one: the light's view, then each caster as the depth pass
// draws it - which node, its world matrix, its geometry and how much of it is drawn, its instances,
// its section plane, its pose (a skin's joints, its blend shapes' weights), and what of its material
// shapes it (a cut-out's threshold, map and the map's placement; glass's colour and sides). A caster
// with shader hooks can move or cut itself with time,
// so a map with one is drawn every frame. Anything that changes a map must be in its record: a test
// for each (test/shadow-cache.test.js).
import { morphCount, skinOf } from './shape.js'
import { glassFilter } from '../material/features.js'
import { uvMatrix } from './resources.js'

/** @import { DrawItem } from '../frame.js' */

/** @type {WeakMap<object, number>} */
const ids = new WeakMap()
let made = 0

/** A number for an object (a node, a geometry, a texture, a target): the same for the same one. @param {object | null | undefined} o */
export function idOf(o) {
  if (o == null) return 0
  let id = ids.get(o)
  if (id === undefined) ids.set(o, id = ++made)
  return id
}

/**
 * Whether shader hooks can change a shape as a depth pass draws it: a vertex hook moves it; a
 * fragment hook cuts holes where it discards or sets the alpha (base.a, or all of base). One that
 * only colours (base.rgb, emissive, normal) can't.
 * @param {{ vertex: string, fragment: string }} shader
 */
export function changesShape(shader) {
  if (shader.vertex) return true
  return /\bdiscard\b|\bbase\s*(?:[*/+-]?=(?!=)|\.\s*[rgbaxyzwstpq]*[aw][rgbaxyzwstpq]*\b)/.test(shader.fragment)
}

// the most numbers a caster adds before its maps, its glass and its blend shapes' weights: which and
// what (4), its world matrix (16), its pose (1), its instances (2), its section plane (5), its
// cut-out (2) and no map (1)
const CASTER = 31
// a map: which, its version, UV set and projection, and where it is read (uvMatrix's nine)
const MAP = 13

export class DrawnFrom {
  // the record is thousands of numbers a frame - a caster's is some thirty - so both are kept and
  // written over: nothing is made while the casters are the same in number
  /** the last record */ #last = new Float64Array(0)
  /** how much of it is the record */ #lastLength = 0
  /** the record being made */ #next = new Float64Array(64)
  /** how much of it is written */ #n = 0
  /** the last record can be compared against */ #held = false
  /** this record can be kept - nothing in it moves by itself */ #keepable = true

  /** Start a new record. @returns {this} */
  begin() {
    this.#n = 0
    this.#keepable = true
    return this
  }

  /** The record being made, with room for this many more numbers. @param {number} more @returns {Float64Array} */
  #room(more) {
    const need = this.#n + more
    if (need > this.#next.length) {
      const grown = new Float64Array(Math.max(need, this.#next.length * 2))
      grown.set(this.#next.subarray(0, this.#n))
      this.#next = grown
    }
    return this.#next
  }

  /** @param {number} n @returns {this} */
  number(n) {
    this.#room(1)[this.#n++] = n
    return this
  }

  /** @param {ArrayLike<number>} values @returns {this} */
  numbers(values) {
    const r = this.#room(values.length)
    for (let i = 0; i < values.length; i++) r[this.#n++] = values[i]
    return this
  }

  /** @param {object | null | undefined} o @returns {this} */
  object(o) {
    this.#room(1)[this.#n++] = idOf(o)
    return this
  }

  /**
   * A map as a caster reads it: which, its version, where it is read. @param {any} map
   * @param {number} triplanar the material's projection, in place of UVs
   */
  #map(map, triplanar) {
    const r = this.#room(MAP)
    let n = this.#n
    r[n++] = idOf(map)
    r[n++] = map.version
    r[n++] = map.uvSet
    r[n++] = triplanar
    const m = uvMatrix(map)
    for (let i = 0; i < 9; i++) r[n++] = m[i]
    this.#n = n
  }

  /**
   * Casters as the depth pass draws them. `glass`: drawn into a glass layer, which their colour and
   * sides decide too.
   * @param {DrawItem[]} casters @param {boolean} [glass]
   * @returns {this}
   */
  casters(casters, glass = false) {
    this.#room(1)[this.#n++] = casters.length
    for (let c = 0; c < casters.length; c++) {
      const { node, geometry, material, worldMatrix, instances, clip } = casters[c]
      // shader hooks that move or cut the shape, perhaps with time: the map is drawn every frame. A
      // fragment hook that only colours - a pattern on a floor - leaves a depth map as it was; a glass
      // layer is drawn with what its hooks do to its normal as well (caustics), so there any hook counts
      if (material.shader && (glass || changesShape(material.shader))) this.#keepable = false
      /** @type {ArrayLike<number> | null} */
      const weights = morphCount(node, geometry) ? /** @type {any} */ (node).morphWeights : null
      let r = this.#room(CASTER + (weights ? weights.length : 0))
      let n = this.#n
      r[n++] = idOf(node)
      r[n++] = idOf(geometry)
      r[n++] = geometry.version
      r[n++] = geometry.drawnCount
      for (let i = 0; i < 16; i++) r[n++] = worldMatrix[i]
      // a skinned or morphed mesh moves with its pose while its own matrix stands still: its joints'
      // matrices (their version) and its blend shapes' weights
      const skin = skinOf(node, geometry)
      if (skin) {
        skin.update(worldMatrix)
        r[n++] = skin.version
      } else r[n++] = -1
      if (weights) for (let i = 0; i < weights.length; i++) r[n++] = weights[i]
      if (instances) {
        // where the instances are: their colours are no part of a depth map, and are of a glass layer
        r[n++] = glass ? instances.version : instances.matrixVersion
        r[n++] = instances.count
      } else {
        r[n++] = -1
        r[n++] = -1
      }
      if (clip) {
        const p = clip.plane
        r[n++] = 1
        r[n++] = p[0]
        r[n++] = p[1]
        r[n++] = p[2]
        r[n++] = p[3]
      } else r[n++] = 0
      // a cut-out's holes: its threshold, its opacity and its map, where the map is read
      // - the opacity with or without a map: a cut-out below its threshold is all hole
      r[n++] = material.alphaTest
      r[n++] = material.alphaTest > 0 ? material.opacity : 1
      const map = material.alphaTest > 0 ? material.map : null
      this.#n = n
      if (map) this.#map(map, material.triplanar)
      else r[this.#n++] = 0
      if (glass) {
        const [fr, fg, fb] = glassFilter(material, worldMatrix)
        // the record is asked for again: writing the cut-out's map may have grown it into a new array
        r = this.#room(8)
        n = this.#n
        r[n++] = fr
        r[n++] = fg
        r[n++] = fb
        r[n++] = material.ior
        r[n++] = material.flatShading ? 1 : 0
        r[n++] = material.doubleSided ? 1 : 0
        this.#n = n
        // its thickness and colour maps: its tint and bending at each pixel, where each is read
        if (material.thicknessMap) this.#map(material.thicknessMap, material.triplanar)
        else this.#room(1)[this.#n++] = 0
        if (material.map) this.#map(material.map, material.triplanar)
        else this.#room(1)[this.#n++] = 0
      }
    }
    return this
  }

  /** Whether the last record couldn't be kept - something in it moves by itself (a shader hook). */
  get moving() {
    return !this.#keepable
  }

  /** Never kept: drawn every frame. @returns {this} */
  never() {
    this.#keepable = false
    return this
  }

  /**
   * Whether this record is the last one - the map drawn then is what would be drawn now. The new
   * record becomes the last either way.
   * @returns {boolean}
   */
  same() {
    const a = this.#next, b = this.#last, n = this.#n
    let same = this.#held && this.#keepable && n === this.#lastLength
    // NaN (a value left undefined) counts as the same as NaN
    for (let i = 0; same && i < n; i++) same = a[i] === b[i] || (a[i] !== a[i] && b[i] !== b[i])
    this.#last = a
    this.#lastLength = n
    // the next record is written over the one before last
    this.#next = b.length ? b : new Float64Array(a.length)
    this.#held = this.#keepable
    return same
  }

  /** Forget the last record: the next is drawn. */
  forget() {
    this.#held = false
  }
}
