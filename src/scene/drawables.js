import * as mat4 from '../math/mat4.js'
import { Box3 } from '../value/Box3.js'
import { Color } from '../value/Color.js'
import { Euler } from '../value/Euler.js'
import { Quat } from '../value/Quat.js'
import { Vec3 } from '../value/Vec3.js'
import { checkNumber, checkOneOf, describe, fail, warnOnce } from '../validate.js'
import { resolveGeometry, resolveMaterial } from '../resolve.js'
import { NODE_OPTIONS, Node } from './Node.js'
import { isInstanced } from './kinds.js'
import { isDeformed, localBounds, posedPositions } from './deform.js'

/** @import { Geometry } from '../geometry/Geometry.js' */
/** @import { Material, MaterialOptions } from '../material/Material.js' */
/** @import { GeometryOptions } from '../geometry/Geometry.js' */
/** @import { NodeOptions } from './Node.js' */
/** @import { ColorInput, QuatInput, Vec3Input } from '../types.js' */

/**
 * @typedef {NodeOptions & {
 *   geometry: Geometry | GeometryOptions,
 *   material?: Material | MaterialOptions,
 *   castShadow?: boolean,
 *   receiveShadow?: boolean,
 *   renderOrder?: number,
 *   frustumCulled?: boolean,
 *   data?: unknown,
 * }} DrawableOptions
 * data: what this node shows - picking hands it back as hit.datum. An array is one row per instance
 * (InstancedMesh), point (Points) or segment (Lines); on a Mesh, an array as long as its vertices is
 * a row per vertex, and a hit gives the nearest vertex's row (a surface).
 */

/**
 * Where a label sits and how it competes for space.
 * @typedef {object} LabelPlacement
 * @property {LabelPlace} [place] where the label goes relative to its point (default 'center')
 * @property {[number, number]} [offset] extra shift in CSS pixels, +y down (default [0, 0])
 * @property {string} [className] CSS class(es) for the label element
 * @property {number} [priority] when labels overlap, the higher priority stays (default 0)
 * @property {'hide' | 'dim' | 'show'} [overlap] when the label is covered - by a higher-priority label, or by
 *   geometry with occlude - 'hide' drops it, 'dim' draws it faint and behind; 'show' always shows it (default 'hide')
 * @property {boolean} [occlude] the label counts as covered when geometry is in front of its point (default false)
 * @property {boolean} [leader] a line from the label's point to the label, with a dot on the point - for
 *   callouts set off to the side with offset, as on a diagram (default false). It takes the label's text
 *   colour; style it with CSS on .phoria-leader
 * @property {'left' | 'right' | null} [edge] set the label at the view's left or right edge, level with its
 *   point - callouts in a column down the side of a diagram, with leader: true. offset then moves it in from
 *   the edge and up or down (default null: by its point)
 * @property {number} [minScale] show the label only when zoomed in this far: at least this many CSS pixels to
 *   one world unit, at the label's point - details that appear as you come closer (default 0: always)
 * @property {'html' | 'gpu'} [render] 'html': an element over the canvas, styled by CSS (default); 'gpu': drawn by
 *   the GPU over the picture - thousands of labels for about the cost of one mesh - in the font, colour and
 *   text-shadow (as a halo) its CSS class gives. Placed, given way and hidden as HTML labels are; no
 *   'content', and not clickable
 * @property {string} [font] a CSS font - '600 14px Inter, sans-serif' - over the one its class gives (default: the class's)
 * @property {ColorInput | null} [color] the text's colour, over its class's (default: the class's)
 * @property {LabelHalo | ColorInput | false | null} [halo] an outline behind the text, so it reads over anything: a
 *   colour (a 1px outline, softened over 1px more), { color, width, blur } in CSS pixels, or false for none - over its
 *   class's text-shadow (default: the class's). On an HTML label it is a text-shadow
 */
/**
 * @typedef {object} LabelHalo
 * @property {ColorInput} [color] default black
 * @property {number} [width] a solid outline this wide, CSS pixels (default 1)
 * @property {number} [blur] then fading out over this far, CSS pixels (default 1)
 */
/** @typedef {'center' | 'above' | 'below' | 'left' | 'right'} LabelPlace */

/**
 * One label per instance or point, from its row of data - or a list of these, for several each (a symbol
 * always, its details when zoomed in).
 * @typedef {Omit<LabelPlacement, 'priority'> & {
 *   text: (datum: any, index: number) => string | number | null | undefined,
 *   priority?: number | ((datum: any, index: number) => number),
 *   at?: 'top' | 'center',
 * }} InstanceLabels
 * text: the label for a row - return null for none. priority: a number, or one per row (say, by
 * status, so problems win the space). at: the instance's top (default) or centre; points always
 * label the point itself.
 */

export const LABEL_PLACES = /** @type {LabelPlace[]} */ (['center', 'above', 'below', 'left', 'right'])
const PLACEMENT_OPTIONS = ['place', 'offset', 'className', 'priority', 'overlap', 'occlude', 'leader', 'edge', 'minScale', 'render', 'font', 'color', 'halo']
const LABEL_HINTS = {
  line: 'use leader: true - a line from the point to the label',
  callout: "use leader: true, with edge: 'left' | 'right' to line the labels up down the side",
  column: "use edge: 'left' | 'right' - the label sits at that edge of the view, level with its point",
  align: "use edge: 'left' | 'right' - the label sits at that edge of the view, level with its point",
  pointer: 'use leader: true - a line from the point to the label',
  anchor: "use place: 'center' | 'above' | 'below' | 'left' | 'right' (where the label goes)",
  zIndex: "use 'priority': higher stays when labels overlap",
  minZoom: "use 'minScale': CSS pixels to one world unit at the label's point",
  lod: "use 'minScale': the label shows when zoomed in at least this far (CSS pixels to one world unit)",
  collision: "use overlap: 'hide' | 'dim' | 'show'",
  gpu: "use render: 'gpu' - drawn by the GPU, for thousands of labels",
  sdf: "use render: 'gpu' - drawn by the GPU from a distance-field atlas",
  webgl: "use render: 'gpu' - drawn by the GPU, in WebGL",
  mode: "use render: 'html' | 'gpu'",
  renderer: "use render: 'html' | 'gpu'",
  fontSize: "use font: a CSS font, '14px sans-serif' - or a CSS class (className)",
  fontFamily: "use font: a CSS font, '14px Inter, sans-serif' - or a CSS class (className)",
  fontWeight: "use font: a CSS font, '600 14px sans-serif' - or a CSS class (className)",
  size: "use font: a CSS font, '14px sans-serif' - or a CSS class (className)",
  textColor: "use 'color'",
  fill: "use 'color'",
  stroke: "use halo: a colour, or { color, width, blur }",
  shadow: "use halo: a colour, or { color, width, blur } - or a text-shadow in a CSS class",
  textShadow: "use halo: a colour, or { color, width, blur } - or a text-shadow in a CSS class",
}
// labels per instance or point take one more: they can't be moved anywhere but by offset
// (a Label takes outline - every node does - so its hint is only for these)
const INSTANCE_LABEL_HINTS = { ...LABEL_HINTS, position: 'labels per instance sit on their instance - offset moves them in pixels',
  outline: 'use halo: a colour, or { color, width, blur }' }

/**
 * Validated placement options, with defaults filled in.
 * @param {string} owner @param {Record<string, any>} o
 * @returns {Required<LabelPlacement>}
 */
function placement(owner, o) {
  const offset = o.offset ?? [0, 0]
  if (!Array.isArray(offset) || offset.length !== 2 || !offset.every(Number.isFinite)) {
    fail(owner, `'offset' must be [x, y] in pixels, got ${describe(offset)}`)
  }
  return {
    place: o.place === undefined ? 'center' : checkOneOf(owner, 'place', o.place, LABEL_PLACES),
    offset: /** @type {[number, number]} */ ([offset[0], offset[1]]),
    className: o.className ? String(o.className) : '',
    priority: o.priority === undefined ? 0 : checkNumber(owner, 'priority', o.priority),
    overlap: o.overlap === undefined ? 'hide' : checkOneOf(owner, 'overlap', o.overlap, ['hide', 'dim', 'show']),
    occlude: !!o.occlude,
    leader: !!o.leader,
    edge: o.edge == null ? null : /** @type {'left' | 'right'} */ (checkOneOf(owner, 'edge', o.edge, ['left', 'right'])),
    minScale: o.minScale === undefined ? 0 : minScale(owner, o.minScale),
    render: o.render === undefined ? 'html' : /** @type {'html' | 'gpu'} */ (checkOneOf(owner, 'render', o.render, ['html', 'gpu'])),
    font: o.font == null || o.font === '' ? '' : labelFont(owner, o.font),
    color: o.color == null ? null : Color.fromInput(o.color, `${owner} color`).getStyle(),
    halo: o.halo == null ? null : labelHalo(owner, o.halo),
  }
}

/** @param {string} owner @param {unknown} v @returns {string} */
function labelFont(owner, v) {
  // a size with its unit, then a family: '14px sans-serif', 'italic 600 1.2em/1.4 Georgia, serif' - a
  // size without one ('14 sans-serif') is no CSS font, and the browser would ignore it
  if (typeof v !== 'string' || !/(^|\s)(\d+(\.\d+)?|\.\d+)(px|pt|pc|em|rem|ex|ch|%|vw|vh|vmin|vmax|cm|mm|in|q)(\/\S+)?\s+\S/i.test(v)) {
    fail(owner, `'font' is a CSS font, a size then a family - '14px sans-serif', '600 13px Inter, sans-serif' - got ${describe(v)}`)
  }
  return v.trim()
}

/**
 * A halo, checked: a colour, { color, width, blur }, or false for none.
 * @param {string} owner @param {unknown} v
 * @returns {{ color: string, width: number, blur: number } | false}
 */
function labelHalo(owner, v) {
  if (v === false || v === 'none') return false
  const o = /** @type {any} */ (typeof v === 'object' && !Array.isArray(v) && !(v instanceof Color) ? v : { color: v })
  for (const key of Object.keys(o)) {
    if (!['color', 'width', 'blur'].includes(key)) fail(owner, `'halo' takes color, width and blur, got '${key}'`)
  }
  const width = o.width === undefined ? 1 : checkNumber(owner, 'halo.width', o.width)
  const blur = o.blur === undefined ? 1 : checkNumber(owner, 'halo.blur', o.blur)
  if (!(width >= 0) || !(blur >= 0)) fail(owner, `'halo' width and blur are CSS pixels, 0 or more, got ${width} and ${blur}`)
  return { color: Color.fromInput(o.color ?? '#000000', `${owner} halo`).getStyle(), width, blur }
}

/** @param {string} owner @param {unknown} v @returns {number} */
function minScale(owner, v) {
  const n = checkNumber(owner, 'minScale', v)
  if (!(n >= 0)) fail(owner, `'minScale' is CSS pixels to one world unit, 0 or more, got ${n}`)
  return n
}

/** @typedef {InstanceLabels & Required<Omit<LabelPlacement, 'priority'>> & { priority: number | ((datum: any, index: number) => number) }} CheckedLabels */

/** @param {string} owner @param {unknown} v @returns {CheckedLabels | CheckedLabels[] | null} */
function instanceLabels(owner, v) {
  if (v == null) return null
  if (Array.isArray(v)) {
    if (!v.length) fail(owner, "'labels' as a list needs at least one { text: (datum, index) => string, ... }")
    return v.map((one) => /** @type {CheckedLabels} */ (instanceLabels(owner, one)))
  }
  if (typeof v !== 'object' || typeof (/** @type {any} */ (v)).text !== 'function') {
    fail(owner, `'labels' must be { text: (datum, index) => string, ... }, got ${describe(v)}`)
  }
  const o = /** @type {Record<string, any>} */ (v)
  for (const key of Object.keys(o)) {
    if (key !== 'text' && key !== 'at' && !PLACEMENT_OPTIONS.includes(key)) {
      fail(owner, `unknown labels option '${key}'${INSTANCE_LABEL_HINTS[key] ? ` - ${INSTANCE_LABEL_HINTS[key]}` : ` - expected text, at, ${PLACEMENT_OPTIONS.join(', ')}`}`)
    }
  }
  const at = o.at === undefined ? 'top' : checkOneOf(owner, 'labels.at', o.at, ['top', 'center'])
  const byRow = typeof o.priority === 'function'
  const style = placement(owner, byRow ? { ...o, priority: 0 } : o)
  return { text: o.text, at, ...style, priority: byRow ? o.priority : style.priority }
}

/** Scratch for a drawable's world box, unioned into the caller's at once. */
const OWN = new Box3()
// scratch for the local box of an instanced mesh's one copy - posed, when it is morphed - before its
// instances place it
const INSTANCE_LOCAL = new Box3()

const DRAWABLE_OPTIONS = [...NODE_OPTIONS, 'geometry', 'material', 'castShadow', 'receiveShadow', 'renderOrder', 'frustumCulled', 'data']

const DRAWABLE_HINTS = {
  mesh: "pass 'geometry' and 'material' directly",
  materials: "one 'material' per node - use a Group of meshes for several",
  rows: "use 'data' - one row per instance or point",
}

/** Base for nodes with geometry and a material: Mesh, InstancedMesh, Points and Lines. */
export class Drawable extends Node {
  static OPTIONS = DRAWABLE_OPTIONS
  static HINTS = DRAWABLE_HINTS

  /** @type {Geometry} */ #geometry
  /** @type {Material} */ #material
  castShadow = false
  receiveShadow = false
  /** Draw order override within its pass; lower first. */
  renderOrder = 0
  /** Skip drawing when outside the camera's view. */
  frustumCulled = true
  /** What this node shows: one row per instance or point for InstancedMesh and Points. Picking returns it as hit.datum. */
  data = /** @type {any} */ (null)

  /** @param {DrawableOptions} options */
  constructor(options) {
    super(options)
    const owner = this.constructor.name
    // a kind that makes its own geometry (Text) starts with none
    const makes = !!(/** @type {any} */ (new.target).makesGeometry)
    if (!makes && (!options || options.geometry === undefined)) {
      fail(owner, `'geometry' is required, e.g. new ${owner}({ geometry: box(1), material: { color: 'orange' } })`)
    }
    this.#geometry = resolveGeometry(makes ? { positions: [] } : options.geometry, owner)
    this.#material = resolveMaterial(options.material)
    if (options.castShadow !== undefined) this.castShadow = !!options.castShadow
    if (options.receiveShadow !== undefined) this.receiveShadow = !!options.receiveShadow
    if (options.renderOrder !== undefined) this.renderOrder = checkNumber(owner, 'renderOrder', options.renderOrder)
    if (options.frustumCulled !== undefined) this.frustumCulled = !!options.frustumCulled
    if (options.data !== undefined) this.data = options.data
    this.checkGeometry()
  }

  /** What it draws. Assign a Geometry, or a description of one; it is checked as the constructor checks it. @returns {Geometry} */
  get geometry() { return this.#geometry }
  /** @param {Geometry | import('../geometry/Geometry.js').GeometryOptions} v */
  set geometry(v) {
    this.#geometry = resolveGeometry(v, this.constructor.name)
    this.checkGeometry()
  }

  /** How it looks. Assign a Material, or its options - mesh.material = { color: 'red' } makes one. @returns {Material} */
  get material() { return this.#material }
  /** @param {Material | import('../material/Material.js').MaterialOptions} v */
  set material(v) { this.#material = resolveMaterial(v) }

  /** @internal
   * The data for a hit: this node's row at `index` when data is an array and the node draws many
   * things (instances, points, line segments), otherwise the data itself.
   * @param {number | null} index
   * @returns {any}
   */
  datumAt(index) {
    const many = isInstanced(this) || this.drawMode !== 'triangles'
    if (many && Array.isArray(this.data)) return index === null ? null : this.data[index] ?? null
    return this.data ?? null
  }

  /** True for anything with geometry and a material - lets renderers test without importing this class. */
  get isDrawable() {
    return true
  }

  /** How the geometry is drawn: 'triangles', 'points' or 'lines'. @returns {'triangles' | 'points' | 'lines'} */
  get drawMode() {
    return 'triangles'
  }

  /** @internal Subclasses check the geometry suits them. */
  checkGeometry() {}

  /** @internal @param {Box3} box */
  expandBounds(box) {
    if (!this.geometry.vertexCount) return box
    // into a scratch box, not a clone: asked for every shadow caster every frame. For a skinned or
    // morphed mesh it is the box of its pose now
    const own = OWN.copy(localBounds(this, OWN)).applyMatrix4(this.worldMatrix)
    return box.union(padForHooks(own, this.material))
  }

  /** The box of a turned mesh's vertices in the world, kept while it and its geometry stay as they are. @type {{ box: Box3, geometry: Geometry, version: number, world: Float32Array } | null} */
  #turned = null

  /**
   * @internal By its vertices where the quick box is loose - a model stood on a floor needs its feet:
   * - a skinned or morphed mesh, as it is posed now (its bounds per frame are a sphere round each joint);
   * - a mesh turned off the world's axes, whose box is otherwise the box round its own box turned - a
   *   car's wheel on a tilted axle, a part set at an angle - and reaches past it. Kept until the mesh
   *   moves or its geometry changes; one of very many vertices keeps the quick box, since a big mesh
   *   that turns every frame would be walked every frame.
   * @param {Box3} box
   */
  expandExactBounds(box) {
    if (this.drawMode !== 'triangles') return this.expandBounds(box)
    const m = this.worldMatrix
    if (isDeformed(this)) return box.union(padForHooks(boxOfPoints(OWN, posedPositions(/** @type {any} */ (this)), m), this.material))
    const g = this.geometry
    if (!g.vertexCount || g.vertexCount > EXACT_VERTICES || axisAligned(m)) return this.expandBounds(box)
    let kept = this.#turned
    if (!kept || kept.geometry !== g || kept.version !== g.version || !sameMatrix(kept.world, m)) {
      kept = this.#turned ??= { box: new Box3(), geometry: g, version: 0, world: new Float32Array(16) }
      boxOfPoints(kept.box, g.positions, m)
      kept.geometry = g
      kept.version = g.version
      kept.world.set(m)
    }
    return box.union(padForHooks(OWN.copy(kept.box), this.material))
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return {
      ...super.cloneOptions(),
      geometry: this.geometry,
      material: this.material,
      castShadow: this.castShadow,
      receiveShadow: this.receiveShadow,
      renderOrder: this.renderOrder,
      frustumCulled: this.frustumCulled,
      data: this.data,
    }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    /** @type {Record<string, unknown>} */
    const json = { geometry: this.geometry.toJSON(), material: this.material.toJSON() }
    if (this.castShadow) json.castShadow = true
    if (this.receiveShadow) json.receiveShadow = true
    if (this.renderOrder) json.renderOrder = this.renderOrder
    if (!this.frustumCulled) json.frustumCulled = false
    if (this.data != null) json.data = this.data
    return json
  }

  /** Release this node's geometry, material and textures from the GPU (and its children's). */
  dispose() {
    this.geometry.dispose()
    this.material.dispose()
    for (const [, t] of this.material.allTextures) t.dispose()
    super.dispose()
  }
}

/** Triangles: the usual solid object. */
export class Mesh extends Drawable {
  static type = 'mesh'
  /** @internal A glTF skin: the joints this mesh follows - posed on the GPU. @type {import('./deform.js').Skin | null} */
  skin = null
  /** @internal Its morph targets' weights, in the geometry's order - shared by a glTF mesh's parts, which animations set. @type {Float32Array | null} */
  morphWeights = null
  /** @internal Its morph targets' names, in the same order. @type {string[]} */
  morphNames = []

  /**
   * The weights of a loaded model's morph targets (glTF blend shapes), by name - a face's `smile`, a
   * box's `lid`: 0 is the shape as modelled, 1 the target fully on. Read it for them all; set it with
   * just the ones to change: `mesh.morphs = { smile: 0.7 }`. An animation of the weights sets them
   * too, as it plays. Empty for a mesh with none. Parts of one glTF mesh share their weights.
   * @returns {Record<string, number>}
   */
  get morphs() {
    const w = this.morphWeights
    /** @type {Record<string, number>} */
    const out = {}
    if (w) this.morphNames.forEach((name, i) => { out[name] = w[i] })
    return out
  }

  set morphs(values) {
    if (!values || typeof values !== 'object') fail('Mesh', `'morphs' must be an object of weights by name, like { smile: 0.7 }, got ${describe(values)}`)
    const w = this.morphWeights
    for (const [name, value] of Object.entries(values)) {
      const i = this.morphNames.indexOf(name)
      if (!w || i < 0) {
        const names = this.morphNames.map((n) => `'${n}'`).join(', ')
        warnOnce(this, `Mesh '${this.name}': no morph target '${name}' - ${names ? `it has ${names}` : 'it has none'}`)
        continue
      }
      w[i] = checkNumber('Mesh', `morphs.${name}`, value)
    }
  }

  /** @internal */
  checkGeometry() {
    const n = this.geometry.elementCount
    if (n % 3 !== 0) {
      fail('Mesh', `geometry has ${n} ${this.geometry.indices ? 'indices' : 'vertices'}, not a multiple of 3 - ` +
        'triangles need three each (use Lines for pairs, Points for single vertices)')
    }
  }
}

/**
 * @typedef {object} InstanceOptions
 * @property {Vec3Input} [position]
 * @property {Vec3Input | Euler} [rotation] Euler angles in radians, XYZ order
 * @property {QuatInput} [quaternion] [x, y, z, w] or { x, y, z, w } - as physics engines give them
 * @property {Vec3Input | number} [scale]
 * @property {ColorInput} [color] multiplies the material colour
 */

const INSTANCE_OPTIONS = new Set(['position', 'rotation', 'quaternion', 'scale', 'color'])
// reused by setInstance, so updating every instance of a large mesh each frame allocates nothing
const scratch = { position: new Vec3(), scale: new Vec3(), quaternion: new Quat(), rotation: new Euler() }
const SCRATCH_COLOR = new Color()
const scratchMatrix = new Float32Array(16)

/**
 * True when an instance is scaled to nothing - hidden: it draws nothing, takes no room in its mesh's
 * bounds and shows no label.
 * @internal @param {ArrayLike<number>} m instance matrices @param {number} i
 */
export function hiddenInstance(m, i) {
  const o = i * 16
  return !m[o] && !m[o + 1] && !m[o + 2] && !m[o + 4] && !m[o + 5] && !m[o + 6] && !m[o + 8] && !m[o + 9] && !m[o + 10]
}

/**
 * Room for `count` instance matrices: the first `from` copied from `keep`, the rest identity - just
 * the diagonal, written straight in.
 * @param {number} count @param {number} from @param {Float32Array} [keep]
 */
function identities(count, from, keep) {
  const m = new Float32Array(count * 16)
  if (keep) m.set(keep.subarray(0, from * 16))
  for (let o = from * 16; o < m.length; o += 16) m[o] = m[o + 5] = m[o + 10] = m[o + 15] = 1
  return m
}

/** Whether two 4x4 matrices hold the same numbers. @param {ArrayLike<number>} a @param {ArrayLike<number>} b */
function sameMatrix(a, b) {
  for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * Many copies of one geometry and material, drawn together. Set each copy with setInstance().
 * Picking reports which instance was hit. An instance scaled to 0 is hidden - it draws nothing, and
 * framing, culling, shadows and labels leave it out - so a pool of instances can keep spares.
 */
export class InstancedMesh extends Mesh {
  static type = 'instanced-mesh'
  static get OPTIONS() { return [...DRAWABLE_OPTIONS, 'count', 'instances', 'instanceMatrices', 'instanceColors', 'labels'] }

  /** How many instances are drawn (at most the count it was created with - its instanceMatrices' room). */
  count = 0
  /** A 4x4 matrix per instance. @type {Float32Array} */
  instanceMatrices
  /** Linear rgb per instance, or null until a colour is set. @type {Float32Array | null} */
  instanceColors = null
  /** @internal Bumped when instance data changes, so renderers re-upload. */
  version = 0
  // How many of those changes were to the transforms alone, and to the colours alone - so what reads
  // only one of the two (the buffer of each, the instances' bounds, a shadow map) can tell a change
  // to the other from one of its own. A change that says neither - needsUpdate(), more room, the
  // version counted up by hand - is a change to both.
  #matrixOnly = 0
  #colorOnly = 0
  /** @internal The version of the transforms: changes when they may have, and not for a colour alone. */
  get matrixVersion() { return this.version - this.#colorOnly }
  /** @internal The version of the colours: changes when they may have, and not for a transform alone. */
  get colorVersion() { return this.version - this.#matrixOnly }
  /** A label per instance from its row of data - or a list of them, several per instance. @type {ReturnType<typeof instanceLabels>} */
  labels = null

  /**
   * @param {DrawableOptions & { count?: number, instances?: InstanceOptions[], instanceMatrices?: ArrayLike<number>,
   *   instanceColors?: ArrayLike<number>, labels?: InstanceLabels | InstanceLabels[] | null }} options count defaults to the number
   *   of instances or rows of data; instanceMatrices/instanceColors are raw data, as toJSON() writes
   */
  constructor(options) {
    super(options)
    this.labels = instanceLabels('InstancedMesh', options.labels)
    const count = options.count ?? options.instances?.length ?? (Array.isArray(options.data) ? options.data.length : undefined)
    if (!Number.isInteger(count) || count < 0) fail('InstancedMesh', `'count' must be a whole number, got ${describe(count)}`)
    this.count = count
    this.instanceMatrices = identities(count, 0)
    options.instances?.forEach((inst, i) => this.setInstance(i, inst))
    if (options.instanceMatrices) {
      if (options.instanceMatrices.length !== count * 16) fail('InstancedMesh', `'instanceMatrices' needs ${count * 16} numbers (16 per instance)`)
      this.instanceMatrices.set(options.instanceMatrices)
    }
    if (options.instanceColors) {
      if (options.instanceColors.length !== count * 3) fail('InstancedMesh', `'instanceColors' needs ${count * 3} numbers (linear rgb per instance)`)
      this.instanceColors = Float32Array.from(options.instanceColors)
    }
  }

  /**
   * Set an instance's transform and optional colour. Unset transform parts default to identity.
   * @param {number} i
   * @param {InstanceOptions} options
   * @returns {this}
   */
  setInstance(i, options) {
    this.#checkIndex(i)
    for (const key in options) {
      if (!INSTANCE_OPTIONS.has(key)) fail('InstancedMesh', `unknown instance option '${key}' - expected position, rotation, quaternion, scale or color`)
    }
    const { position, scale, quaternion: q } = scratch
    if (options.position !== undefined) position.copy(options.position, 'InstancedMesh')
    else position.set(0, 0, 0)
    if (options.scale !== undefined) {
      if (typeof options.scale === 'number') scale.set(options.scale, options.scale, options.scale)
      else scale.copy(options.scale, 'InstancedMesh')
    } else scale.set(1, 1, 1)
    const m = this.instanceMatrices, at = i * 16
    if (!options.quaternion && !options.rotation) {
      // not turned - a chart's bars, a grid of anything: its size down the diagonal and its place
      m[at] = scale[0]; m[at + 1] = 0; m[at + 2] = 0; m[at + 3] = 0
      m[at + 4] = 0; m[at + 5] = scale[1]; m[at + 6] = 0; m[at + 7] = 0
      m[at + 8] = 0; m[at + 9] = 0; m[at + 10] = scale[2]; m[at + 11] = 0
      m[at + 12] = position[0]; m[at + 13] = position[1]; m[at + 14] = position[2]; m[at + 15] = 1
    } else {
      if (options.quaternion) q.copy(options.quaternion, 'InstancedMesh').normalize()
      else {
        const r = options.rotation instanceof Euler ? options.rotation : scratch.rotation.copy(/** @type {any} */ (options.rotation), 'InstancedMesh')
        q.setFromEuler(r.x, r.y, r.z)
      }
      // straight into its place in the array: a view of it would be an object made at every call
      mat4.fromRotationTranslationScale(m, q, position, scale, at)
    }
    if (options.color !== undefined) this.#setColor(i, options.color)
    else this.#matrixOnly++
    this.version++
    return this
  }

  /**
   * Say instanceMatrices or instanceColors were written directly - the fast path for large data:
   * write the arrays (16 numbers a matrix, column-major; linear rgb), then call this once.
   *
   *     const m = bars.instanceMatrices
   *     for (let i = 0; i < n; i++) m[i * 16 + 5] = heights[i]   // y scale
   *     bars.needsUpdate()
   * @returns {this}
   */
  needsUpdate() {
    this.version++
    return this
  }

  /**
   * @internal Make room for at least `capacity` instances, keeping the ones there - for marks that
   * grow with their data, so the node itself (its material, handlers, place in the scene) stays the
   * same. The new room holds identity matrices, and white where there are colours.
   * @param {number} capacity
   * @returns {this}
   */
  reserve(capacity) {
    const had = this.instanceMatrices.length / 16
    if (capacity <= had) return this
    this.instanceMatrices = identities(capacity, had, this.instanceMatrices)
    if (this.instanceColors) {
      const colors = new Float32Array(capacity * 3).fill(1)
      colors.set(this.instanceColors)
      this.instanceColors = colors
    }
    this.version++
    return this
  }

  /**
   * Set just an instance's colour, leaving its transform alone - for highlighting a picked instance.
   * @param {number} i
   * @param {ColorInput} color multiplies the material colour
   * @returns {this}
   */
  setColor(i, color) {
    this.#checkIndex(i)
    this.#setColor(i, color)
    this.#colorOnly++
    this.version++
    return this
  }

  /** @param {number} i */
  #checkIndex(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.instanceMatrices.length / 16) {
      fail('InstancedMesh', `instance ${describe(i)} is out of range 0-${this.instanceMatrices.length / 16 - 1}`)
    }
  }

  /** @param {number} i @param {ColorInput} color */
  #setColor(i, color) {
    if (!this.instanceColors) this.instanceColors = new Float32Array(this.instanceMatrices.length / 16 * 3).fill(1)
    this.instanceColors.set(SCRATCH_COLOR.set(color, 'InstancedMesh'), i * 3)
  }

  /** What mirroring was last found for, and what it was. */
  #mirroring = { version: -1, count: -1, value: /** @type {0 | 1 | 2} */ (0) }

  /**
   * @internal Whether the drawn instances' own matrices mirror them (a negative scale), which turns
   * their faces' winding round: 0 none, 1 all, 2 some - drawn then in two goes, each side with its own
   * winding (resources.drawWound). Hidden instances (scale 0) are neither.
   * @returns {0 | 1 | 2}
   */
  get mirroring() {
    const c = this.#mirroring
    if (c.version !== this.matrixVersion || c.count !== this.count) {
      const m = this.instanceMatrices
      let mirrored = 0, kept = 0
      for (let i = 0, a = 0; i < this.count; i++, a += 16) {
        // the turning part's determinant: its x axis dotted with y cross z
        const d = m[a] * (m[a + 5] * m[a + 10] - m[a + 6] * m[a + 9]) + m[a + 1] * (m[a + 6] * m[a + 8] - m[a + 4] * m[a + 10]) +
          m[a + 2] * (m[a + 4] * m[a + 9] - m[a + 5] * m[a + 8])
        if (d < 0) mirrored++
        else if (d > 0) kept++
      }
      c.value = !mirrored ? 0 : kept ? 2 : 1
      c.version = this.matrixVersion
      c.count = this.count
    }
    return c.value
  }

  /** The instances' world box as last found, and what it was found for. @type {{ box: Box3, version: number, count: number, geometry: Geometry, geometryVersion: number, pad: number, world: Float32Array } | null} */
  #bounds = null

  /**
   * @internal The same as expandBounds, which takes in every copy. A Mesh's exact bounds are the
   * posed vertices of the one mesh, which would leave the copies out.
   * @param {Box3} box
   */
  expandExactBounds(box) {
    return this.expandBounds(box)
  }

  /** @internal @param {Box3} box */
  expandBounds(box) {
    // as far as a shader hook can move a vertex, round each copy
    const pad = this.material.shader?.vertex ? this.material.shader.bounds ?? 0 : 0
    // O(instances), and asked for several times a frame (each shadow-casting light's fit, the
    // effects' size) - so kept until the instances, their geometry or the node's place change
    let b = this.#bounds
    // morphed copies reshape as their weights move: found again each time then
    if (!b || isDeformed(this) || b.version !== this.matrixVersion || b.count !== this.count || b.geometry !== this.geometry || b.geometryVersion !== this.geometry.version || b.pad !== pad || !sameMatrix(b.world, this.worldMatrix)) {
      b = this.#bounds ??= { box: new Box3(), version: 0, count: 0, geometry: this.geometry, geometryVersion: 0, pad: 0, world: new Float32Array(16) }
      const own = b.box.makeEmpty()
      this.eachInstanceBox((x0, y0, z0, x1, y1, z1) => {
        own.expandByXYZ(x0 - pad, y0 - pad, z0 - pad)
        own.expandByXYZ(x1 + pad, y1 + pad, z1 + pad)
      })
      Object.assign(b, { version: this.matrixVersion, count: this.count, geometry: this.geometry, geometryVersion: this.geometry.version, pad })
      b.world.set(this.worldMatrix)
    }
    return box.union(b.box)
  }

  /**
   * @internal Each instance's world box, as its low and high corners - for fitting a view round the
   * instances themselves rather than the box round them all. Hidden instances (scale 0) are left
   * out, so each box comes with its instance's index.
   * @param {(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, index: number) => void} fn
   */
  eachInstanceBox(fn) {
    if (!this.count || !this.geometry.vertexCount) return
    // as the copies are posed now: morphed (EXT_mesh_gpu_instancing with morph targets), as far as
    // their weights reach
    const local = localBounds(this, INSTANCE_LOCAL)
    // each instance's box from the geometry's centre and half size: the centre moves with the
    // matrix, and the half size grows by the matrix's absolute values - no allocation per instance
    const cx = (local.min[0] + local.max[0]) / 2, cy = (local.min[1] + local.max[1]) / 2, cz = (local.min[2] + local.max[2]) / 2
    const ex = (local.max[0] - local.min[0]) / 2, ey = (local.max[1] - local.min[1]) / 2, ez = (local.max[2] - local.min[2]) / 2
    const w = this.worldMatrix, im = this.instanceMatrices, m = scratchMatrix
    for (let i = 0; i < this.count; i++) {
      if (hiddenInstance(im, i)) continue
      mat4.multiply(m, w, im, i * 16)
      const x = m[0] * cx + m[4] * cy + m[8] * cz + m[12]
      const y = m[1] * cx + m[5] * cy + m[9] * cz + m[13]
      const z = m[2] * cx + m[6] * cy + m[10] * cz + m[14]
      const hx = Math.abs(m[0]) * ex + Math.abs(m[4]) * ey + Math.abs(m[8]) * ez
      const hy = Math.abs(m[1]) * ex + Math.abs(m[5]) * ey + Math.abs(m[9]) * ez
      const hz = Math.abs(m[2]) * ex + Math.abs(m[6]) * ey + Math.abs(m[10]) * ez
      fn(x - hx, y - hy, z - hz, x + hx, y + hy, z + hz, i)
    }
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), count: this.count, labels: this.labels }
  }

  clone(options) {
    const copy = super.clone(options)
    // with the same room, which may be more than it draws (a chart's marks keep room to grow)
    copy.reserve(this.instanceMatrices.length / 16)
    copy.instanceMatrices.set(this.instanceMatrices)
    if (this.instanceColors) copy.instanceColors = this.instanceColors.slice()
    return copy
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    // the instances drawn, not the room past them
    const n = this.count
    return { ...super.jsonOptions(), count: n, instanceMatrices: Array.from(this.instanceMatrices.subarray(0, n * 16)),
      ...(this.instanceColors ? { instanceColors: Array.from(this.instanceColors.subarray(0, n * 3)) } : {}) }
  }
}

/** Each vertex drawn as a square point sprite: star fields, particles, scatter plots. */
export class Points extends Drawable {
  static type = 'points'
  static get OPTIONS() { return [...DRAWABLE_OPTIONS, 'labels', 'sort'] }

  /** A label per point from its row of data - or a list of them, several per point. @type {ReturnType<typeof instanceLabels>} */
  labels = null
  /**
   * Draw the points back to front, furthest first, each frame - for soft points that cover what is
   * behind them (smoke, with blending 'normal'), which then layer the right way round. Drawn as squares.
   */
  sort = false

  /** @param {DrawableOptions & { labels?: InstanceLabels | InstanceLabels[] | null, sort?: boolean }} options */
  constructor(options) {
    super(options)
    this.labels = instanceLabels(this.constructor.name, options?.labels)
    if (options?.sort !== undefined) {
      if (typeof options.sort !== 'boolean') fail(this.constructor.name, `'sort' is true or false, got ${describe(options.sort)}`)
      this.sort = options.sort
    }
  }

  /**
   * @internal Drawn as squares, one a point, rather than as GL points: when the geometry gives each
   * point its own size, opacity or angle, or the points are sorted. Squares can be any size and stay
   * whole at the edge of the view.
   */
  get drawsSprites() {
    const g = this.geometry
    return this.sort || !!(g.sizes || g.opacities || g.angles)
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), labels: this.labels, sort: this.sort }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    return { ...super.jsonOptions(), ...(this.sort ? { sort: true } : {}) }
  }

  /** @returns {'points'} */
  get drawMode() {
    return 'points'
  }
}

const ARROWS = ['none', 'start', 'end', 'both']

/**
 * @typedef {DrawableOptions & { arrows?: 'none' | 'start' | 'end' | 'both', arrowSize?: number }} LinesOptions
 */

/**
 * Line segments: indices (or consecutive vertices) in pairs. Width is in pixels and works on
 * every platform. edges(geometry) makes a wireframe of any geometry. Segments each starting where
 * the one before ended make a chain - a polyline - which dashes run on along and arrowheads finish.
 */
export class Lines extends Drawable {
  static type = 'lines'
  static get OPTIONS() { return [...DRAWABLE_OPTIONS, 'arrows', 'arrowSize'] }

  /** Arrowheads at the ends of each chain: at its 'start', its 'end', 'both' or 'none'. @type {'none' | 'start' | 'end' | 'both'} */
  arrows = 'none'
  /** Arrowhead length in pixels; 0 sizes them from the material's width. */
  arrowSize = 0

  /** @param {LinesOptions} options */
  constructor(options) {
    super(options)
    if (options?.arrows !== undefined) this.arrows = /** @type {any} */ (checkOneOf('Lines', 'arrows', options.arrows, ARROWS))
    if (options?.arrowSize !== undefined) this.arrowSize = Math.max(0, checkNumber('Lines', 'arrowSize', options.arrowSize))
  }

  /** @internal Which ends get arrowheads, for the shader: 1 the start, 2 the end. */
  get arrowBits() {
    return ARROWS.indexOf(this.arrows)
  }

  /** @internal An arrowhead's length in pixels, before the pixel ratio. @param {number} width */
  arrowPixels(width) {
    return this.arrowSize || 6 + width * 3
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), arrows: this.arrows, arrowSize: this.arrowSize }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    return { ...super.jsonOptions(), ...(this.arrows !== 'none' ? { arrows: this.arrows } : {}), ...(this.arrowSize ? { arrowSize: this.arrowSize } : {}) }
  }

  /** @returns {'lines'} */
  get drawMode() {
    return 'lines'
  }

  /** @internal */
  checkGeometry() {
    const n = this.geometry.elementCount
    if (n % 2 !== 0) fail('Lines', `geometry has ${n} ${this.geometry.indices ? 'indices' : 'vertices'} - segments need them in pairs`)
  }
}

/**
 * @typedef {NodeOptions & LabelPlacement & { text?: string | number, content?: Element | null }} LabelOptions
 * text, or content - an element of your own (an equation typeset by KaTeX, an icon, a badge) - or
 * both, when the text stands in for the content where an element can't go: an exported image, the
 * scene's JSON
 */

/**
 * HTML text pinned to a 3D position: crisp at any pixel ratio and styleable with CSS. Hidden when
 * behind the camera or invisible. Its content can be an element of your own instead of text.
 */
export class Label extends Node {
  static type = 'label'
  static get OPTIONS() { return [...NODE_OPTIONS, 'text', 'content', ...PLACEMENT_OPTIONS] }
  static get HINTS() { return LABEL_HINTS }

  text = ''
  /** CSS class(es) for the label element. */
  className = ''
  /** @type {Element | null} */ #content = null
  /** Where the label goes relative to its point. @type {LabelPlace} */
  place = 'center'
  /** Extra shift in CSS pixels, +y down. @type {[number, number]} */
  offset = [0, 0]
  /** When labels overlap, the higher priority stays. */
  priority = 0
  /** When covered by a higher-priority label (or geometry, with occlude): 'hide' drops it, 'dim' fades it, 'show' always shows it. @type {'hide' | 'dim' | 'show'} */
  overlap = 'hide'
  /** The label counts as covered when geometry is in front of its point. */
  occlude = false
  /** A line from the label's point to the label, for callouts. */
  leader = false
  /** Set at the view's left or right edge, level with its point, or null for by its point. @type {'left' | 'right' | null} */
  edge = null
  /** Shown only when zoomed in this far: CSS pixels to one world unit at its point; 0 for always. */
  minScale = 0
  /** 'html': an element over the canvas; 'gpu': drawn by the GPU over the picture. @type {'html' | 'gpu'} */
  render = 'html'
  /** A CSS font over its class's, or '' for the class's. */
  font = ''
  /** The text's colour, '#rrggbb', over its class's - or null for the class's. @type {string | null} */
  color = null
  /** An outline behind the text, over its class's text-shadow: false for none, null for the class's. @type {{ color: string, width: number, blur: number } | false | null} */
  halo = null
  /** @internal How far shown, 0-1, for a label that fades in and out as it moves (a chart's ticks); 0 takes it out of the layout. */
  fade = 1

  /** @param {LabelOptions} options */
  constructor(options) {
    super(options)
    const hasText = typeof options?.text === 'string' || typeof options?.text === 'number'
    if (options?.content !== undefined && options.content !== null) this.content = options.content
    if (!hasText && options?.text !== undefined) fail('Label', `'text' is a string or a number, got ${describe(options.text)}`)
    if (!hasText && !this.#content) fail('Label', `'text' is required - or 'content', an element of your own - got ${describe(options?.text)}`)
    if (hasText) this.text = String(options.text)
    Object.assign(this, placement('Label', options))
    if (this.render === 'gpu' && this.#content) fail('Label', "'content' (an element of your own) can't be drawn by the GPU - give it 'text', or leave render as 'html'")
  }

  /**
   * An element shown as the label in place of its text - an equation typeset by KaTeX, an icon, a
   * badge - or null for the text. It's placed, given way to and dimmed as text is; the text (if
   * any) is what an exported image shows instead, and what the scene's JSON keeps.
   * @returns {Element | null}
   */
  get content() { return this.#content }
  /** @param {Element | null} v */
  set content(v) {
    if (v !== null && !(typeof Element !== 'undefined' && v instanceof Element)) {
      fail('Label', `'content' is an element - one KaTeX has rendered into, say - or null; for plain text use 'text'. Got ${describe(v)}`)
    }
    this.#content = v
  }

  /** @internal Lets renderers spot labels without importing this class. */
  get isLabel() {
    return true
  }

  /** @internal A label counts as the point it is pinned to, so framing leaves room for axis ticks and titles. @param {Box3} box */
  expandBounds(box) {
    return box.expandByPoint(this.worldPosition)
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    // an element can only be in one place: the copy gets a copy of it
    return { ...super.cloneOptions(), text: this.text, content: this.#content ? this.#content.cloneNode(true) : null, className: this.className, place: this.place,
      offset: [...this.offset], priority: this.priority, overlap: this.overlap, occlude: this.occlude, leader: this.leader, edge: this.edge,
      minScale: this.minScale, render: this.render, font: this.font, color: this.color, halo: this.halo ? { ...this.halo } : this.halo }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    // content is an element of the page's, which JSON can't hold - its text stands in for it
    if (this.#content && !this.text) warnOnce(this, "Label: toJSON() can't keep 'content' (an element) - give the label 'text' too, which the JSON keeps in its place")
    /** @type {Record<string, unknown>} */
    const json = { text: this.text }
    if (this.className) json.className = this.className
    if (this.place !== 'center') json.place = this.place
    if (this.offset[0] || this.offset[1]) json.offset = [...this.offset]
    if (this.priority) json.priority = this.priority
    if (this.overlap !== 'hide') json.overlap = this.overlap
    if (this.occlude) json.occlude = true
    if (this.leader) json.leader = true
    if (this.edge) json.edge = this.edge
    if (this.minScale) json.minScale = this.minScale
    if (this.render !== 'html') json.render = this.render
    if (this.font) json.font = this.font
    if (this.color) json.color = this.color
    if (this.halo !== null) json.halo = this.halo ? { ...this.halo } : false
    return json
  }
}

/**
 * A drawable's world box, grown by as far as its shader's vertex hook says it can move a vertex.
 * @param {import('../value/Box3.js').Box3} box @param {import('../material/Material.js').Material} material
 */
/** The most vertices a turned mesh's exact bounds are found from. */
const EXACT_VERTICES = 100_000

/** The box of points placed by a matrix. @param {Box3} out @param {ArrayLike<number>} p xyz each @param {ArrayLike<number>} m @returns {Box3} */
function boxOfPoints(out, p, m) {
  out.makeEmpty()
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2]
    out.expandByXYZ(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14])
  }
  return out
}

/** Does a matrix keep a box's sides along the world's axes - each of its axes along one of them? Then the box of a box it places is exact. @param {ArrayLike<number>} m */
function axisAligned(m) {
  for (let c = 0; c < 12; c += 4) {
    const x = Math.abs(m[c]), y = Math.abs(m[c + 1]), z = Math.abs(m[c + 2]), most = Math.max(x, y, z)
    if (x + y + z - most > most * 1e-6) return false
  }
  return true
}

function padForHooks(box, material) {
  const pad = material.shader?.vertex ? material.shader.bounds ?? 0 : 0
  if (pad > 0 && !box.isEmpty()) {
    box.min.set(box.min[0] - pad, box.min[1] - pad, box.min[2] - pad)
    box.max.set(box.max[0] + pad, box.max[1] + pad, box.max[2] + pad)
  }
  return box
}
