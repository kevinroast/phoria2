import { Box3 } from '../value/Box3.js'
import { Vec3 } from '../value/Vec3.js'
import { checkOneOf, checkRange, describe, fail } from '../validate.js'
import { NODE_OPTIONS, Node } from './Node.js'

/** @import { NodeOptions } from './Node.js' */
/** @import { Box3Input } from '../types.js' */

/**
 * @typedef {NodeOptions & {
 *   bounds?: Box3Input | null, resolution?: number, update?: 'manual' | 'frame' | number,
 *   near?: number, far?: number, intensity?: number, exclude?: Node | Node[], serves?: Node | Node[] | null,
 * }} ReflectionProbeOptions
 */

const OPTIONS = [...NODE_OPTIONS, 'bounds', 'resolution', 'update', 'near', 'far', 'intensity', 'exclude', 'serves']
const HINTS = {
  box: "use 'bounds' - the box in the world, { min: [x, y, z], max: [x, y, z] }, that its reflections are fitted to",
  size: "use 'bounds' - the box in the world, { min: [x, y, z], max: [x, y, z] }: a room's walls, floor and ceiling",
  width: "use 'resolution' - each of its six views is that many pixels square",
  renderTarget: "a probe keeps its own picture - set 'resolution', and call needsUpdate() to take it again",
  camera: 'a probe looks all round from its own position - place it as any node',
  layers: "use 'exclude' - the nodes it leaves out of its picture - and 'serves' - the nodes that take their reflections from it",
  include: "use 'serves' - the nodes that take their reflections from it (all that is lit, when left out)",
  only: "use 'serves' - the nodes that take their reflections from it (all that is lit, when left out)",
}
const RESOLUTIONS = [32, 64, 128, 256, 512, 1024]

/**
 * The scene as seen from a point, reflected by shiny things near it: place one where the reflections
 * should be seen from - the middle of a room, or of a model on its floor. Its picture is taken once
 * (and again on needsUpdate(), or as `update` says) all round, and what is lit takes its reflections
 * and ambient light from it rather than from the scene's environment - which the picture has too,
 * wherever nothing is in the way.
 *
 * It shows what it saw as if far away, which is right for something small beside its surroundings - a
 * model reflecting the floor and the things round it. With `bounds` - a box in the world: a room's
 * walls, floor and ceiling - it is the probe for what stands inside that box (a mesh by its middle),
 * and its reflections are fitted to the box's sides, so a room's walls are reflected where they are.
 * What stands in the middle of the box is not: a floor doesn't mirror the things on it. Where boxes
 * overlap the smallest wins. `serves` names the nodes that use it, where that isn't everything lit.
 */
export class ReflectionProbe extends Node {
  static type = 'reflection-probe'
  static OPTIONS = OPTIONS
  static HINTS = HINTS
  /** @internal Marks it for the frame, which hands it to the renderer. */
  isReflectionProbe = true
  /** When its picture is taken: once and after needsUpdate() ('manual'), each frame, or every nth. @type {'manual' | 'frame' | number} */
  update = 'manual'
  /** How bright its reflections and light are, beside what it saw: 1 as seen. */
  intensity = 1
  /** Nearest and farthest it sees. */
  near = 0.05
  far = 1000
  /** Left out of its picture, with all under them: what the probe sits inside, say. @type {Node[]} */
  exclude = []
  /** The nodes that take their reflections and ambient light from it, with all under them; null for everything lit (in its bounds, where it has them). @type {Node[] | null} */
  serves = null
  /** @internal Bumped by needsUpdate(). */
  version = 0
  /** @type {Box3 | null} */ #bounds = null
  #resolution = 256

  /** @param {ReflectionProbeOptions} [options] */
  constructor(options = {}) {
    super(options)
    if (options.bounds !== undefined) this.bounds = /** @type {any} */ (options.bounds)
    if (options.resolution !== undefined) this.resolution = options.resolution
    if (options.update !== undefined) this.update = checkUpdate(options.update)
    if (options.near !== undefined) this.near = checkRange('ReflectionProbe', 'near', options.near, 0, Infinity, { above: true })
    if (options.far !== undefined) this.far = checkRange('ReflectionProbe', 'far', options.far, 0, Infinity, { above: true })
    if (this.far <= this.near) fail('ReflectionProbe', `'far' (${this.far}) must be beyond 'near' (${this.near})`)
    if (options.intensity !== undefined) this.intensity = checkRange('ReflectionProbe', 'intensity', options.intensity, 0)
    if (options.exclude !== undefined) this.exclude = nodes('exclude', options.exclude)
    if (options.serves !== undefined && options.serves !== null) this.serves = nodes('serves', options.serves)
  }

  /**
   * The box in the world whose sides its reflections are fitted to, and whose contents it serves; null
   * for no box - the whole scene's probe. The probe should be inside it.
   * @returns {Box3 | null}
   */
  get bounds() { return this.#bounds }
  /** @param {Box3Input | null} v */
  set bounds(v) {
    if (v === null) {
      this.#bounds = null
      return
    }
    const given = /** @type {any} */ (v)
    if (!(given instanceof Box3) && !(given && typeof given === 'object' && given.min !== undefined && given.max !== undefined)) {
      fail('ReflectionProbe', `'bounds' is a box - { min: [x, y, z], max: [x, y, z] } or a Box3 - or null, got ${describe(v)}`)
    }
    const box = new Box3(Vec3.fromInput(given.min, 'ReflectionProbe'), Vec3.fromInput(given.max, 'ReflectionProbe'))
    if (!(box.max.x > box.min.x && box.max.y > box.min.y && box.max.z > box.min.z)) fail('ReflectionProbe', `'bounds' must have some size each way - its max beyond its min - got ${describe(v)}`)
    this.#bounds = box
  }

  /** Each of its six views is this many pixels square: a power of two, 32 to 1024. @returns {number} */
  get resolution() { return this.#resolution }
  /** @param {number} v */
  set resolution(v) {
    if (!RESOLUTIONS.includes(v)) fail('ReflectionProbe', `'resolution' must be one of ${RESOLUTIONS.join(', ')}, got ${describe(v)}`)
    if (v !== this.#resolution) this.version++
    this.#resolution = v
  }

  /** @type {Set<() => void>} */ #onDispose = new Set()

  /** @internal A renderer frees its picture when it is disposed. @param {() => void} fn */
  onDispose(fn) {
    this.#onDispose.add(fn)
  }

  /** Free its picture; taken again if it is drawn again. */
  dispose() {
    super.dispose()
    for (const fn of this.#onDispose) fn()
    this.#onDispose.clear()
  }

  /** Take its picture again, the next time it is drawn: call it when what it sees has changed. */
  needsUpdate() {
    this.version++
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), bounds: this.#bounds?.clone() ?? null, resolution: this.#resolution, update: this.update, near: this.near, far: this.far, intensity: this.intensity, exclude: this.exclude, serves: this.serves }
  }

  /** @internal What it leaves out, and what it serves, can't be written - lists of live nodes. @returns {Record<string, unknown>} */
  jsonOptions() {
    /** @type {Record<string, unknown>} */
    const json = {}
    if (this.#bounds) json.bounds = { min: this.#bounds.min.toArray(), max: this.#bounds.max.toArray() }
    if (this.#resolution !== 256) json.resolution = this.#resolution
    if (this.update !== 'manual') json.update = this.update
    if (this.near !== 0.05) json.near = this.near
    if (this.far !== 1000) json.far = this.far
    if (this.intensity !== 1) json.intensity = this.intensity
    return json
  }
}

/** @param {string} name @param {Node | Node[]} v @returns {Node[]} */
function nodes(name, v) {
  const list = Array.isArray(v) ? v : [v]
  for (const node of list) if (!(node instanceof Node)) fail('ReflectionProbe', `'${name}' takes a node or a list of them, got ${describe(node)}`)
  return [...list]
}

/** @param {unknown} v @returns {'manual' | 'frame' | number} */
function checkUpdate(v) {
  if (typeof v === 'number') {
    if (!Number.isInteger(v) || v < 1) fail('ReflectionProbe', `'update' as a number is how many frames apart its picture is taken - a whole number, 1 or more, got ${v}`)
    return v
  }
  return /** @type {'manual' | 'frame'} */ (checkOneOf('ReflectionProbe', 'update', v, ['manual', 'frame']))
}
