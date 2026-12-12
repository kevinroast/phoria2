// A Gaussian splat capture in the scene. Its centres are its geometry's positions, so bounds, framing,
// culling and finding a splat by ray work as they do for Points; how it draws - each splat an ellipse
// blended back to front - is the renderer's splat code (webgl/splat-gpu.js).
import { Points } from '../scene/drawables.js'
import { Geometry } from '../geometry/Geometry.js'
import { Box3 } from '../value/Box3.js'
import { NODE_OPTIONS } from '../scene/Node.js'
import { registerType } from '../registry.js'
import { describe, fail, warnOnce } from '../validate.js'
import { splatData } from './data.js'
import { SPLAT_OPTIONS, fetchSplats, nameOfUrl, splatSettings } from './decode.js'

/** @import { SplatData } from './data.js' */
/** @import { SplatOptions } from './decode.js' */
/** @import { NodeOptions } from '../scene/Node.js' */

/**
 * A capture's data in hand (`splats`), or the url of a file to load it from (`src`, read with the
 * load options) - the node is empty until it has loaded, and `ready` says when. Its `scale` is the node's,
 * as for any node: loadSplats()' own `scale` sizes the capture itself.
 * @typedef {NodeOptions & Omit<SplatOptions, 'scale'> & { splats?: SplatData, src?: string, opacity?: number, renderOrder?: number, frustumCulled?: boolean }} SplatsOptions
 */

/** Each capture's geometry: its centres, made once and shared by every node drawing it. @type {WeakMap<SplatData, Geometry>} */
const GEOMETRY = new WeakMap()
/** Where a capture came from, for toJSON(): its url and load options. @type {WeakMap<SplatData, { src: string, options: SplatOptions }>} */
const SOURCE = new WeakMap()
/** A capture still on its way, by the empty one standing in for it: a copy made meanwhile gets it too. @type {WeakMap<SplatData, Promise<SplatData>>} */
const ARRIVING = new WeakMap()

/** @param {SplatData} d @returns {Geometry} */
function geometryOf(d) {
  let g = GEOMETRY.get(d)
  if (!g) {
    g = new Geometry({ positions: d.positions })
    // the geometry's copy of the centres is the capture's from now: one copy, not two
    d.positions = g.positions
    GEOMETRY.set(d, g)
  }
  return g
}

/**
 * @internal Remember where a capture was loaded from, so a scene's JSON can name the file.
 * @param {SplatData} d @param {string} src @param {SplatOptions} options
 */
export function sourceOf(d, src, options) {
  /** @type {SplatOptions} */
  const kept = {}
  for (const key of SPLAT_OPTIONS) {
    const v = /** @type {any} */ (options)[key]
    if (v !== undefined) /** @type {any} */ (kept)[key] = v
  }
  SOURCE.set(d, { src, options: kept })
}

export class Splats extends Points {
  static type = 'splats'
  // geometry and material are its own, made from the capture - refused when given
  static get OPTIONS() { return [...NODE_OPTIONS, 'geometry', 'material', 'renderOrder', 'frustumCulled', 'splats', 'src', 'format', 'up', 'shDegree', 'maxSplats', 'opacity'] }

  /** The capture: its centres, shapes, colours and opacities. @type {SplatData} */
  #splats
  /** Where most of it is, in its own space - made when first asked. @type {Box3 | null} */
  #core = null
  /** Where most of it is in the world, and the world matrix that was for. @type {Box3 | null} */
  #placed = null
  /** @type {number[]} */
  #placedBy = []
  /** @type {Promise<this>} */
  #ready
  #awaited = false

  /** @param {SplatsOptions} options */
  constructor(options) {
    if (!options || typeof options !== 'object') fail('Splats', `needs { splats } or { src }, got ${describe(options)}`)
    const given = /** @type {Record<string, any>} */ (options)
    if (given.geometry !== undefined || given.material !== undefined) {
      fail('Splats', "its geometry and material come from the capture - use 'opacity' to fade it")
    }
    const { splats: d, src, opacity, format, up, shDegree, maxSplats, ...rest } = options
    const load = { format, up, shDegree, maxSplats }
    const loadGiven = Object.values(load).some((v) => v !== undefined)
    /** @type {ReturnType<typeof splatSettings> | null} */
    let s = null
    if (d !== undefined && src !== undefined) fail('Splats', "give 'splats' (a capture in hand) or 'src' (a file to load), not both")
    if (d !== undefined) {
      if (!d || typeof d !== 'object' || !(d.positions instanceof Float32Array)) {
        fail('Splats', "'splats' is a capture's data - load one with loadSplats(url) from phoria2/splat")
      }
      if (loadGiven) fail('Splats', `'${Object.keys(load).find((k) => /** @type {any} */ (load)[k] !== undefined)}' is how a file is read - it goes with 'src', not a capture in hand`)
    } else if (src !== undefined) {
      if (typeof src !== 'string' || !src) fail('Splats', `'src' is a splat file's url, got ${describe(src)}`)
      s = splatSettings('Splats', Object.fromEntries(Object.entries(load).filter(([, v]) => v !== undefined)))
    } else {
      fail('Splats', "needs 'splats' (a capture's data) or 'src' (a .ply, .splat, .spz or .sog file's url) - or use await loadSplats(url) from phoria2/splat")
    }
    const data = d ?? splatData(0)
    // where it is loading from, known from the start: its JSON and its src say so before it's in
    if (src !== undefined) sourceOf(data, src, load)
    // see-through, its order its own: in the blended pass, not writing depth
    super({
      ...rest,
      ...(src !== undefined && rest.name === undefined ? { name: nameOfUrl(src) } : {}),
      geometry: geometryOf(data),
      material: { transparent: true, depthWrite: false, unlit: true, ...(opacity !== undefined ? { opacity } : {}) },
    })
    this.#splats = data
    if (src !== undefined && s) {
      ARRIVING.set(data, fetchSplats(src, s, 'Splats').then((loaded) => {
        sourceOf(loaded, src, load)
        return loaded
      }))
    }
    // its own file, or - a copy of a node still loading - the one that node is waiting for
    const arriving = ARRIVING.get(data)
    if (arriving) {
      this.#ready = arriving.then((loaded) => {
        this.#set(loaded)
        return this
      })
      // a node described in a scene's JSON loads on its own: nobody may wait on it, so say if it fails
      // (once: the node that asked for the file, not each copy of it)
      this.#ready.catch((e) => { if (!this.#awaited && src !== undefined) console.error(`phoria2: ${/** @type {Error} */ (e).message}`) })
    } else {
      this.#ready = Promise.resolve(this)
    }
  }

  /** Resolves once its capture is in - at once for one given as `splats`; after loading for `src`, or for a copy of a node still loading. @returns {Promise<this>} */
  get ready() {
    this.#awaited = true
    return this.#ready
  }

  /** The capture's data. @returns {SplatData} */
  get splats() { return this.#splats }

  /** How many splats (0 until a `src` has loaded). */
  get count() { return this.#splats.count }

  /** The url its capture was loaded from - or is loading from - or null for one from parseSplats() or made in code. @returns {string | null} */
  get src() { return SOURCE.get(this.#splats)?.src ?? null }

  /** Its centres - the capture's own; not replaceable. @returns {Geometry} */
  get geometry() { return super.geometry }
  /** @param {any} _v */
  set geometry(_v) {
    fail('Splats', "its geometry is the capture's centres - it can't take another (make a new Splats)")
  }

  /** @param {SplatData} d */
  #set(d) {
    super.geometry = geometryOf(d)
    this.#splats = d
    this.#core = this.#placed = null
  }

  /**
   * @internal Its bounds: where most of the capture is - the 1st to 99th percentile of the centres
   * each way - not every splat. A capture has floaters far off, which would have view.frame() look at
   * an empty room.
   * @param {Box3} box
   */
  expandBounds(box) {
    if (!this.#splats.count) return box
    this.#core ??= coreBox(this.#splats)
    return box.union(SCRATCH.copy(this.#core).applyMatrix4(this.worldMatrix))
  }

  /**
   * @internal Its bounds as node.bounds and view.frame() take them: the percentiles of the centres as
   * they are in the world - a capture turned to stand level has its own box turned too, which sticks
   * out past it. From a sample, worked out again when the node moves.
   * @param {Box3} box
   */
  expandExactBounds(box) {
    if (!this.#splats.count) return box
    const m = this.worldMatrix
    if (!this.#placed || !this.#placedBy.every((v, i) => v === m[i])) {
      this.#placed = coreBox(this.#splats, m, 20000)
      this.#placedBy = Array.from(m)
    }
    return box.union(this.#placed)
  }

  /** @internal Drawn by the renderer's splat code. */
  get isSplats() { return true }

  /** @internal never drawn as squares by the points code */
  get drawsSprites() { return false }

  /** @internal A copy shares the capture. @returns {Record<string, unknown>} */
  cloneOptions() {
    const o = /** @type {Record<string, unknown>} */ (super.cloneOptions())
    for (const k of ['geometry', 'material', 'labels', 'sort', 'castShadow', 'receiveShadow', 'data']) delete o[k]
    return { ...o, splats: this.#splats, opacity: this.material.opacity }
  }

  /**
   * @internal Its file's url and how it was read - not a million splats' numbers. A capture from
   * parseSplats() or made in code has no url, so it can't be kept.
   * @returns {Record<string, unknown>}
   */
  jsonOptions() {
    /** @type {Record<string, unknown>} */
    const json = {}
    const source = SOURCE.get(this.#splats)
    if (source) {
      const { scale: k, ...read } = source.options
      Object.assign(json, { src: source.src }, read)
      // sized as it was read: the same as the node scaled by as much
      if (k !== undefined && k !== 1) json.scale = this.scale.toArray().map((v) => v * k)
    }
    else warnOnce(this, "Splats: toJSON() can't keep a capture that wasn't loaded from a url - load it with loadSplats(url) (or new Splats({ src })) for the JSON to name its file")
    if (this.material.opacity !== 1) json.opacity = this.material.opacity
    if (this.renderOrder) json.renderOrder = this.renderOrder
    if (!this.frustumCulled) json.frustumCulled = false
    return json
  }
}

// create({ type: 'splats', src }) and scenes' JSON know it once phoria2/splat is imported
registerType(Splats)

const SCRATCH = new Box3()

/**
 * The box from the 1st to the 99th percentile of the centres each way - from a sample of them for a
 * big capture - in its own space, or through a matrix.
 * @param {SplatData} d @param {ArrayLike<number> | null} [m] @param {number} [sample] at most this many centres
 * @returns {Box3}
 */
export function coreBox(d, m = null, sample = 100000) {
  const n = d.count, step = Math.max(1, Math.floor(n / sample)), taken = Math.ceil(n / step)
  const values = new Float32Array(taken)
  const min = [0, 0, 0], max = [0, 0, 0]
  const p = d.positions
  for (let axis = 0; axis < 3; axis++) {
    if (m) {
      const a = m[axis], b = m[axis + 4], c = m[axis + 8], t = m[axis + 12]
      for (let i = 0, k = 0; i < n; i += step, k++) values[k] = a * p[i * 3] + b * p[i * 3 + 1] + c * p[i * 3 + 2] + t
    } else {
      for (let i = 0, k = 0; i < n; i += step, k++) values[k] = p[i * 3 + axis]
    }
    values.sort()
    min[axis] = values[Math.floor((taken - 1) * 0.01)]
    max[axis] = values[Math.ceil((taken - 1) * 0.99)]
  }
  const box = new Box3()
  box.min.set(min[0], min[1], min[2])
  box.max.set(max[0], max[1], max[2])
  return box
}
