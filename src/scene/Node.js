import * as mat3 from '../math/mat3.js'
import * as mat4 from '../math/mat4.js'
import * as quat from '../math/quat.js'
import * as vec3 from '../math/vec3.js'
import { Box3 } from '../value/Box3.js'
import { Color } from '../value/Color.js'
import { Euler } from '../value/Euler.js'
import { Mat4 } from '../value/Mat4.js'
import { Quat } from '../value/Quat.js'
import { Vec3 } from '../value/Vec3.js'
import { checkOptions, checkRange, describe, fail } from '../validate.js'
import { Clip } from '../clip.js'

/** @import { ColorInput, QuatInput, Vec3Input } from '../types.js' */
/** @import { Hit } from '../Raycaster.js' */
/** @import { Camera } from './cameras.js' */
/** @import { ClipOptions } from '../clip.js' */
/** @import { Ray } from '../value/Ray.js' */

/**
 * A drag in progress, given to onDrag handlers: 'start' once the pointer has moved off where it
 * was pressed, 'move' as it moves, 'end' when it lets go.
 * @typedef {object} Drag
 * @property {'start' | 'move' | 'end'} phase
 * @property {Hit} hit what was pressed
 * @property {Node} node the node whose handler this is (the hit's, or the nearest above it with one)
 * @property {Ray} ray the pointer's ray now, in world space
 * @property {{ normal: Vec3, point: Vec3 }} plane what it is dragged across - horizontal through the
 *   pressed point unless the handler sets another at 'start'
 * @property {Vec3} start where the drag began on the plane
 * @property {Vec3 | null} point where the pointer is on the plane now (null if it has left the plane, as at the horizon)
 * @property {Vec3} delta point - start (the last good point's, when it has left the plane)
 * @property {PointerEvent} event
 */

// rotate's and translate's working values - one of each, not new ones at every call: an app's frame
// callback may turn thousands of nodes
const AXIS = new Vec3(), MOVE = new Vec3(), TURN = new Quat()
const X_AXIS = [1, 0, 0], Y_AXIS = [0, 1, 0], Z_AXIS = [0, 0, 1]

/** @typedef {{ color: Color, width: number, occlude: boolean }} Outline */
/** @typedef {{ color: Color, opacity: number }} Silhouette */
/**
 * @typedef {object} SilhouetteOptions
 * @property {ColorInput} [color] the tint (default '#ffcc00')
 * @property {number} [opacity] how strongly it tints what is in front, above 0 and up to 1 (default 0.5)
 */
/**
 * @typedef {object} OutlineOptions
 * @property {ColorInput} [color] default '#ffcc00'
 * @property {number} [width] pixels, above 0 and up to 8 (default 2)
 * @property {boolean} [occlude] hide the line where the edge it runs along is behind something (default false: over everything)
 */

/**
 * Per-frame behaviour: `(node, dt, t) => void`, with dt and t in seconds.
 * @typedef {(node: any, dt: number, t: number) => void} UpdateHandler
 */

/**
 * @typedef {object} NodeOptions
 * @property {string} [name]
 * @property {Vec3Input} [position]
 * @property {Vec3Input | Euler} [rotation] Euler angles in radians, XYZ order
 * @property {QuatInput} [quaternion] [x, y, z, w] or { x, y, z, w } - instead of rotation
 * @property {Vec3Input | number} [scale] a number scales uniformly
 * @property {boolean} [visible]
 * @property {boolean} [pickable] include in view.pick() (default true)
 * @property {boolean} [matrixAutoUpdate] recompose the local matrix each frame (default true)
 * @property {ArrayLike<number>} [matrix] the local matrix, 16 numbers column by column - for a node with
 *   matrixAutoUpdate: false, as toJSON() writes one (otherwise the next frame makes it again from
 *   position, rotation and scale)
 * @property {Node[]} [children]
 * @property {Record<string, unknown>} [userData] anything of your own
 * @property {UpdateHandler | UpdateHandler[]} [onUpdate]
 * @property {((hit: Hit) => any) | null} [tooltip] tooltip for anything picked in this subtree; nearer nodes win, and
 *   all win over the View's
 * @property {ColorInput | null | false} [highlight] hover tint for this subtree, over the View's; false for none - a
 *   floor or wall left plain under a View that tints everything else (null: the View's)
 * @property {boolean} [highlightWhole] hovering any part of this subtree tints all of it, as one thing - a
 *   piece of furniture, a machine - rather than just the part under the pointer (default false)
 * @property {((hit: Hit | null) => void) | null} [onHover] called as the thing under the pointer in this subtree changes
 *   (null when it leaves the subtree)
 * @property {((hit: Hit) => void) | null} [onClick] called when something in this subtree is clicked
 * @property {((camera: Camera) => boolean) | null} [showFrom] draw this subtree only for cameras this returns true for
 * @property {((drag: Drag) => void) | null} [onDrag] drag this subtree with the pointer: called as a drag starts, moves and ends
 *   (the camera stays still meanwhile); a press without a drag still clicks
 * @property {ColorInput | OutlineOptions | null} [outline] draw a line round this subtree's silhouette, on top of
 *   everything - for selection. A colour, or { color, width, occlude }: width in pixels (default 2); occlude: true
 *   hides the line where what it runs round is behind something - for inked edges
 * @property {ClipOptions | Clip | null} [clip] cut away everything in this subtree on one side of a plane in this
 *   node's space - for cutaways. The nearest clip above a mesh is the one that cuts it
 * @property {ColorInput | SilhouetteOptions | null} [silhouette] show this subtree's shape, as a flat tint, wherever
 *   something is in front of it - a figure behind a wall, a unit behind a hill. A colour, or { color, opacity }
 * @property {number} [dissolve] 0-1: how much of this subtree has faded away, as one thing - 0 all there (the
 *   default), 1 gone. In between its pixels thin out in a fine pattern, so a model of many meshes and materials
 *   fades as a whole, its shadow with it. Parents' and children's multiply
 */

export const NODE_OPTIONS = ['name', 'position', 'rotation', 'quaternion', 'scale', 'visible', 'pickable',
  'matrixAutoUpdate', 'matrix', 'children', 'userData', 'onUpdate', 'tooltip', 'highlight', 'highlightWhole', 'onHover', 'onClick', 'showFrom', 'clip', 'onDrag', 'outline', 'dissolve', 'silhouette']

// three.js habits that would otherwise fail with a plain "unknown option"
export const NODE_HINTS = {
  rotationX: "use rotation: [x, y, z] (radians)",
  scaleX: 'use scale: [x, y, z] or a single number',
  translate: "use position: [x, y, z]",
  parent: 'add the node to its parent instead: parent.add(node)',
  type: "'type' is only used in descriptions passed to create() or add()",
  opacity: "a node has no opacity of its own: use dissolve (0-1) to fade it and everything under it as one, or its material's opacity",
  clippingPlanes: 'use clip: { normal, offset, cap } - one plane, cutting this node and everything under it',
  draggable: 'give the node an onDrag handler: onDrag: (drag) => { ... }',
  onDragStart: "use onDrag - drag.phase is 'start', 'move' or 'end'",
  onDragEnd: "use onDrag - drag.phase is 'start', 'move' or 'end'",
  selected: "outline what's selected: node.outline = '#ffcc00'",
  xray: "to show a node through what is in front of it: node.silhouette = '#ffcc00'",
}

/** @type {Function[]} */
const NO_HANDLERS = []
const UP = new Float32Array([0, 1, 0])
const tmpMat = new Float32Array(16)
const tmpMat3 = new Float32Array(9)

/**
 * userData for a clone: a deep copy of plain data; anything structuredClone can't copy - a function,
 * an element - makes it a copy of the top level, those values shared.
 * @param {Record<string, unknown>} data
 */
function copyData(data) {
  try {
    return structuredClone(data)
  } catch {
    return { ...data }
  }
}

/** Update handlers a node made for itself, which clone() leaves out (Node.ownUpdate). @type {WeakSet<Function>} */
const OWN_HANDLERS = new WeakSet()

/** The base of everything in a scene: a transform (position, rotation, scale) and children. */

export class Node {
  /** The description type, used by create() and toJSON(). */
  static type = 'node'
  /**
   * The options it takes, and hints for names people reach for instead. A subclass with options of
   * its own adds to its parent's: static get OPTIONS() { return [...super.OPTIONS, 'blink'] }
   * @type {string[]}
   */
  static OPTIONS = NODE_OPTIONS
  /** @type {Record<string, string>} */
  static HINTS = NODE_HINTS

  name = ''
  #position = new Vec3()
  #scale = new Vec3(1, 1, 1)
  #quaternion = new Quat()
  #rotation = new Euler()
  visible = true
  /** Include in picking. */
  pickable = true
  /** Recompose the local matrix from position/rotation/scale each frame. */
  matrixAutoUpdate = true
  /** Local transform. @type {Mat4} */ matrix = new Mat4()
  /** Read only: parent's world matrix x local matrix, as of the last update. @type {Mat4} */
  worldMatrix = new Mat4()
  /** Anything of your own; copied by clone() (deeply where it is plain data, its own keys otherwise - a function or an element is shared) and kept in toJSON() when it is plain data. */
  userData = {}
  /** Tooltip for anything picked in this subtree (nearest wins, over the View's). @type {((hit: Hit) => any) | null} */
  tooltip = null
  /** Called as the thing under the pointer in this subtree changes; null when it leaves. @type {((hit: Hit | null) => void) | null} */
  onHover = null
  /** Called when something in this subtree is clicked. @type {((hit: Hit) => void) | null} */
  onClick = null
  /** Draw this subtree only for cameras this returns true for - per frame, without changing the scene. @type {((camera: Camera) => boolean) | null} */
  showFrom = null
  /** @internal An HTML element shown over the canvas while this node is drawn (a chart's legend). @type {HTMLElement | null} */
  overlay = null
  /** @type {Clip | null} */
  #clip = null
  #dissolve = 0
  /** Called as the pointer drags this subtree: see Drag. @type {((drag: Drag) => void) | null} */
  onDrag = null
  /** @type {Outline | null} */
  #outline = null
  /** @type {Silhouette | null} */
  #silhouette = null
  /** @type {Color | null | false} */
  #highlight = null
  /** Hovering any part of this subtree tints all of it, not just the part under the pointer. */
  highlightWhole = false
  /** Hover and click listeners besides onHover and onClick, made on the first on(). @type {{ hover: Set<Function>, click: Set<Function> } | null} */
  #listeners = null

  /** @type {Node | null} */
  #parent = null
  /** @type {Node[]} */
  #children = []
  /** @type {UpdateHandler[]} */
  #handlers = []

  /** Where it is, in its parent's space. Assigning copies the value in: node.position = [1, 2, 3]. @returns {Vec3} */
  get position() { return this.#position }
  /** @param {Vec3Input} v */
  set position(v) { this.#position.copy(v, this.constructor.name) }
  /** Its size along each axis; assigning copies, and a number scales all three. @returns {Vec3} */
  get scale() { return this.#scale }
  /** @param {Vec3Input | number} v */
  set scale(v) { this.#scale.copy(/** @type {any} */ (v), this.constructor.name) }
  /** Euler angles in radians, XYZ order; kept in sync with quaternion. Assigning copies. @returns {Euler} */
  get rotation() { return this.#rotation }
  /** @param {Vec3Input} v */
  set rotation(v) { this.#rotation.copy(/** @type {any} */ (v), this.constructor.name) }
  /** Kept in sync with rotation. Assigning copies, normalised. @returns {Quat} */
  get quaternion() { return this.#quaternion }
  /** @param {QuatInput} v */
  set quaternion(v) { this.#quaternion.copy(v, this.constructor.name).normalize() }

  /** @param {NodeOptions} [options] */
  constructor(options = {}) {
    const Class = /** @type {typeof Node & { OPTIONS?: string[], HINTS?: Record<string, string> }} */ (new.target)
    checkOptions(Class.name, options, Class.OPTIONS, { ...NODE_HINTS, ...Class.HINTS })
    this.rotation.onChange = () => quat.fromEulerXYZ(this.quaternion, this.rotation.x, this.rotation.y, this.rotation.z)
    // the angles follow the quaternion, worked out when next asked for (Euler.follow)
    this.quaternion.onChange = () => this.rotation.follow(this.quaternion)

    const owner = Class.name
    if (options.name !== undefined) this.name = String(options.name)
    if (options.position !== undefined) this.position.copy(options.position, owner)
    if (options.rotation !== undefined) this.rotation.copy(/** @type {any} */ (options.rotation), owner)
    if (options.quaternion !== undefined) this.quaternion.copy(options.quaternion, owner).normalize()
    if (options.scale !== undefined) this.scale.copy(options.scale, owner)
    if (options.visible !== undefined) this.visible = !!options.visible
    if (options.pickable !== undefined) this.pickable = !!options.pickable
    if (options.matrixAutoUpdate !== undefined) this.matrixAutoUpdate = !!options.matrixAutoUpdate
    if (options.matrix !== undefined) {
      const m = options.matrix
      if (!m || typeof m !== 'object' || m.length !== 16 || !Array.from(m).every((v) => typeof v === 'number' && Number.isFinite(v))) {
        fail(owner, `'matrix' is 16 numbers, column by column, got ${describe(m)}`)
      }
      this.matrix.set(m)
    } else if (!this.matrixAutoUpdate) {
      // a still node's matrix, made once from where it was put - Node's own, as a subclass's
      // (a camera aiming at its target) isn't set up yet
      Node.prototype.updateMatrix.call(this)
    }
    if (options.userData !== undefined) this.userData = options.userData
    if (options.onUpdate) [options.onUpdate].flat().forEach((fn) => this.onUpdate(fn))
    for (const key of ['tooltip', 'onHover', 'onClick', 'showFrom', 'onDrag']) {
      const fn = options[key]
      if (fn === undefined || fn === null) continue
      if (typeof fn !== 'function') fail(owner, `'${key}' must be a function, got ${describe(fn)}`)
      this[key] = fn
    }
    if (options.highlight != null) this.#setHighlight(options.highlight, owner)
    if (options.highlightWhole !== undefined) {
      if (typeof options.highlightWhole !== 'boolean') fail(owner, `'highlightWhole' must be true or false, got ${describe(options.highlightWhole)}`)
      this.highlightWhole = options.highlightWhole
    }
    if (options.clip != null) this.#clip = Clip.fromInput(options.clip, owner)
    if (options.dissolve !== undefined) this.#dissolve = checkRange(owner, 'dissolve', options.dissolve, 0, 1)
    if (options.outline != null) this.#setOutline(options.outline)
    if (options.silhouette != null) this.#setSilhouette(options.silhouette)
    if (options.children) for (const child of options.children) this.add(child)
  }

  /**
   * Hover tint for this subtree, over the View's: a colour, false for none, or null to use the View's.
   * @returns {Color | null | false}
   */
  get highlight() {
    return this.#highlight
  }

  /** @param {ColorInput | null | false} value */
  set highlight(value) {
    this.#setHighlight(value, this.constructor.name)
  }

  /** @param {ColorInput | null | false | true} value @param {string} owner */
  #setHighlight(value, owner) {
    if (value === true) fail(owner, "'highlight' is a colour, false for no tint, or null to use the View's - got true")
    this.#highlight = value == null ? null : value === false ? false : Color.fromInput(value, owner)
  }

  /**
   * The section plane cutting this subtree, or null. Set { normal, offset, cap }, a Clip or null;
   * move the cut by changing its offset or normal in place.
   * @returns {Clip | null}
   */
  get clip() {
    return this.#clip
  }

  /** @param {ClipOptions | Clip | null} value */
  set clip(value) {
    this.#clip = value == null ? null : Clip.fromInput(value, this.constructor.name)
  }

  /**
   * How much of this subtree has faded away, 0-1: 0 all there, 1 gone - not drawn, casting no shadow,
   * not picked. In between, a share of its pixels is left out in a fine screen pattern, so the whole
   * subtree fades as one thing whatever its meshes and materials, its shadow thinning with it; it
   * needs no blending or sorting, and nothing inside shows through. Ease it for a fade in or out.
   * A dissolving child of a dissolving parent has both: what is left of each, multiplied.
   * @returns {number}
   */
  get dissolve() {
    return this.#dissolve
  }

  set dissolve(value) {
    this.#dissolve = checkRange(this.constructor.name, 'dissolve', value, 0, 1)
  }

  /**
   * A line round this subtree's silhouette, drawn over everything - for showing what is selected -
   * or null. Set a colour, { color, width, occlude } or null: width in pixels (default 2); with
   * occlude: true the line is hidden where the edge it runs along is behind something, as an inked
   * edge is (default false).
   * @returns {Outline | null}
   */
  get outline() {
    return this.#outline
  }

  /** @param {ColorInput | OutlineOptions | null} value */
  set outline(value) {
    this.#setOutline(value)
  }

  /** @param {ColorInput | OutlineOptions | null} value */
  #setOutline(value) {
    const owner = this.constructor.name
    if (value == null) {
      this.#outline = null
      return
    }
    const options = typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value) && !(value instanceof Color)
      ? /** @type {OutlineOptions} */ (value) : { color: /** @type {ColorInput} */ (value) }
    checkOptions(owner, options, ['color', 'width', 'occlude'], {}, 'outline')
    const width = options.width ?? 2
    if (typeof width !== 'number' || !(width > 0) || width > 8) fail(owner, `'outline.width' is in pixels, above 0 and up to 8, got ${describe(width)}`)
    const occlude = options.occlude ?? false
    if (typeof occlude !== 'boolean') fail(owner, `'outline.occlude' is true or false, got ${describe(occlude)}`)
    this.#outline = { color: Color.fromInput(options.color ?? '#ffcc00', owner), width, occlude }
  }

  /**
   * This subtree's shape shown through whatever is in front of it, as a flat tint over that - so a
   * figure behind a wall or a unit behind a hill can still be found - or null. Where the subtree is
   * in view it is drawn as ever. Set a colour, { color, opacity } or null: opacity is how strongly
   * the tint lies over what hides it (default 0.5). The subtree's meshes tint as one shape, each
   * pixel once.
   * @returns {Silhouette | null}
   */
  get silhouette() {
    return this.#silhouette
  }

  /** @param {ColorInput | SilhouetteOptions | null} value */
  set silhouette(value) {
    this.#setSilhouette(value)
  }

  /** @param {ColorInput | SilhouetteOptions | null} value */
  #setSilhouette(value) {
    const owner = this.constructor.name
    if (value == null) {
      this.#silhouette = null
      return
    }
    const options = typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value) && !(value instanceof Color)
      ? /** @type {SilhouetteOptions} */ (value) : { color: /** @type {ColorInput} */ (value) }
    checkOptions(owner, options, ['color', 'opacity'], {}, 'silhouette')
    const opacity = options.opacity ?? 0.5
    if (typeof opacity !== 'number' || !(opacity > 0) || opacity > 1) fail(owner, `'silhouette.opacity' is above 0 and up to 1, got ${describe(opacity)}`)
    this.#silhouette = { color: Color.fromInput(options.color ?? '#ffcc00', owner), opacity }
  }

  /** The silhouette as a description gives it. */
  #silhouetteJSON() {
    const { color, opacity } = /** @type {Silhouette} */ (this.#silhouette)
    return { color: color.getStyle(), opacity }
  }

  /** The outline as a description gives it: occlude only when it is on. */
  #outlineJSON() {
    const { color, width, occlude } = /** @type {Outline} */ (this.#outline)
    return occlude ? { color: color.getStyle(), width, occlude } : { color: color.getStyle(), width }
  }

  /** @returns {Node | null} */
  get parent() {
    return this.#parent
  }

  /** Read only - use add() and remove(). @returns {readonly Node[]} */
  get children() {
    return this.#children
  }

  /** The topmost ancestor (the scene, once added to one). @returns {Node} */
  get root() {
    /** @type {Node} */
    let n = this
    while (n.#parent) n = n.#parent
    return n
  }

  /**
   * Add children. Returns the first one, so `const cube = scene.add(new Mesh({...}))` keeps a
   * reference. A list works too: `group.add(...parts)`. For a description, add(create({ type: 'mesh', ... })).
   * @template {Node} T
   * @param {T} [first] optional only in its type, so a spread list type-checks - add() needs one
   * @param {...Node} more
   * @returns {T}
   */
  add(first, ...more) {
    if (first === undefined) fail(this.constructor.name, 'add() needs a node to add - add(new Mesh({...})), or add(...nodes) for several')
    const nodes = [first, ...more].map((n) => toNode(n))
    for (const node of nodes) {
      if (node === this) fail(this.constructor.name, "can't add a node to itself")
      for (let p = this.#parent; p; p = p.#parent) {
        if (p === node) fail(this.constructor.name, "can't add an ancestor as a child - that would make a loop")
      }
      if (node.#parent) node.#parent.#detach(node)
      node.#parent = this
      this.#children.push(node)
    }
    return /** @type {T} */ (nodes[0])
  }

  /**
   * Add a child without moving it: it keeps the place, turn and size it has in the world, and its
   * position, rotation and scale are set to what that takes under this node. For picking something
   * up, mounting one thing on another, or dropping it back into the scene - `hand.attach(item)`,
   * `scene.attach(item)`. (add() keeps a node's own position, so it jumps to wherever that is under
   * its new parent.) Exact unless the two parents' uneven scales and turns differ in a way that would
   * shear it, which position, rotation and scale can't hold - then it is the nearest fit.
   * @template {Node} T
   * @param {T} node
   * @returns {T}
   */
  attach(node) {
    const child = /** @type {T} */ (toNode(node))
    child.updateWorld()
    this.updateWorld()
    // its world matrix, in this node's space
    const local = this.worldMatrix.clone().invert().multiply(child.worldMatrix)
    this.add(child)
    local.getPosition(child.position)
    const q = quat.fromMat3(new Float32Array(4), normalizedRotation(local))
    child.quaternion.copy(quat.normalize(q, q))
    local.getScale(child.scale)
    if (mat4.determinant(local) < 0) child.scale[0] = -child.scale[0]
    // one placed by its matrix alone keeps that, exactly
    if (!child.matrixAutoUpdate) child.matrix.copy(local)
    child.updateWorldTree()
    return child
  }

  /** Remove children. Safe inside update handlers and traverse(): the walk goes on over the children as they were. @param {...Node} nodes @returns {this} */
  remove(...nodes) {
    for (const node of nodes) {
      if (node.#parent === this) this.#detach(node)
    }
    return this
  }

  /** @returns {this} */
  removeFromParent() {
    this.#parent?.remove(this)
    return this
  }

  /** @param {Node} node */
  #detach(node) {
    this.#children.splice(this.#children.indexOf(node), 1)
    node.#parent = null
  }

  /**
   * Visit this node and every descendant, depth first. The children are copied before they are
   * visited, so fn can remove or move nodes without the walk skipping one.
   * @param {(node: Node) => void} fn
   */
  traverse(fn) {
    fn(this)
    if (this.#children.length) for (const child of [...this.#children]) child.traverse(fn)
  }

  /** The first descendant (or this) with a name. @param {string} name @returns {Node | undefined} */
  find(name) {
    if (this.name === name) return this
    for (const child of this.#children) {
      const found = child.find(name)
      if (found) return found
    }
    return undefined
  }

  /** Every descendant (and this) matching a predicate. @param {(node: Node) => boolean} predicate @returns {Node[]} */
  findAll(predicate) {
    /** @type {Node[]} */
    const found = []
    this.traverse((n) => predicate(n) && found.push(n))
    return found
  }

  /**
   * Per-frame behaviour: node.onUpdate((node, dt, t) => {}) adds a handler and returns a function
   * that removes it. A node can have several, so it's called, not assigned like onClick.
   * @returns {(fn: UpdateHandler) => () => void}
   */
  get onUpdate() { return (fn) => this.#addUpdate(fn) }
  /** @param {unknown} _fn */
  set onUpdate(_fn) {
    fail(this.constructor.name, "call onUpdate rather than assigning it - node.onUpdate((node, dt, t) => {}) adds a handler (a node can have several)")
  }

  /**
   * @internal An update handler of the node's own making (an emitter's step): clone() leaves it out,
   * as the copy's constructor makes its own, bound to the copy.
   * @param {UpdateHandler} fn @returns {() => void}
   */
  ownUpdate(fn) {
    OWN_HANDLERS.add(fn)
    return this.#addUpdate(fn)
  }

  /** @param {UpdateHandler} fn @returns {() => void} */
  #addUpdate(fn) {
    if (typeof fn !== 'function') fail(this.constructor.name, `onUpdate expects a function (node, dt, t) => {}, got ${describe(fn)}`)
    this.#handlers.push(fn)
    return () => {
      const i = this.#handlers.indexOf(fn)
      if (i !== -1) this.#handlers.splice(i, 1)
    }
  }

  /**
   * Listen for the pointer on this subtree as well as its own onHover and onClick - for add-ons, and
   * anything that mustn't replace the app's handler. Returns a function that stops listening. (A drag
   * has one handler, onDrag: one thing moves a node at a time.)
   * @param {'hover' | 'click'} event
   * @param {(hit: Hit | null) => void} fn hover hears null when the pointer leaves
   * @returns {() => void}
   */
  on(event, fn) {
    const owner = this.constructor.name
    if (event !== 'hover' && event !== 'click') fail(owner, `on() listens for 'hover' or 'click', got ${describe(event)}${event === 'drag' ? " - a drag has one handler: onDrag" : ''}`)
    if (typeof fn !== 'function') fail(owner, `on('${event}', fn) needs a function, got ${describe(fn)}`)
    this.#listeners ??= { hover: new Set(), click: new Set() }
    const set = this.#listeners[event]
    set.add(fn)
    return () => { set.delete(fn) }
  }

  /** @internal Everything to tell of the pointer on this node: its own handler, then its listeners. @param {'hover' | 'click'} event @returns {Function[]} */
  handlersFor(event) {
    const own = event === 'hover' ? this.onHover : this.onClick
    const more = this.#listeners?.[event]
    if (!more?.size) return own ? [own] : NO_HANDLERS
    return own ? [own, ...more] : [...more]
  }

  /**
   * @internal What of the pointer this node asks for, as bits - 1 a click handler, 2 a hover handler
   * (each its own or a listener's), 4 a tooltip, 8 a drag handler, 16 highlightWhole. Asked of every
   * node at every frame (the redraw check, the frame's walk), so it builds no lists as handlersFor does.
   * @returns {number}
   */
  get pointerBits() {
    const more = this.#listeners
    return (this.onClick || (more && more.click.size) ? 1 : 0) | (this.onHover || (more && more.hover.size) ? 2 : 0) |
      (this.tooltip ? 4 : 0) | (this.onDrag ? 8 : 0) | (this.highlightWhole ? 16 : 0)
  }

  /** @internal Run this node's update handlers. @param {number} dt @param {number} t */
  runHandlers(dt, t) {
    for (const fn of this.#handlers) fn(this, dt, t)
  }

  /** @internal @returns {boolean} */
  get hasHandlers() {
    return this.#handlers.length > 0
  }

  // ---- transforms: all chainable, and all in the node's local frame ----

  /** @param {number} x @param {number} y @param {number} z @returns {this} */
  translate(x, y, z) {
    this.position.add(MOVE.set(x, y, z).applyQuaternion(this.quaternion))
    return this
  }

  /** @param {number} d @returns {this} */
  translateX(d) { return this.translate(d, 0, 0) }
  /** @param {number} d @returns {this} */
  translateY(d) { return this.translate(0, d, 0) }
  /** @param {number} d @returns {this} */
  translateZ(d) { return this.translate(0, 0, d) }

  /** Rotate about a local axis. @param {Vec3Input} axis @param {number} rad @returns {this} */
  rotate(axis, rad) {
    return this.#turn(AXIS.copy(axis, this.constructor.name).normalize(), rad)
  }

  /** @param {number} rad @returns {this} */
  rotateX(rad) { return this.#turn(X_AXIS, rad) }
  /** @param {number} rad @returns {this} */
  rotateY(rad) { return this.#turn(Y_AXIS, rad) }
  /** @param {number} rad @returns {this} */
  rotateZ(rad) { return this.#turn(Z_AXIS, rad) }

  /** Turn about a local axis of length 1. @param {ArrayLike<number>} axis @param {number} rad @returns {this} */
  #turn(axis, rad) {
    this.quaternion.multiply(TURN.setFromAxisAngle(axis, rad))
    return this
  }

  /**
   * Turn so the node's -Z axis points at a world position or node (cameras and lights look down -Z),
   * with its +Y leaning toward up - a world direction, +Y unless given. The roll is undefined when
   * looking straight along up, so for something that turns through every heading in a plane - a
   * craft seen face on, moving in x-y - give an up out of that plane: [0, 0, 1].
   * @param {Vec3Input | Node} target
   * @param {Vec3Input} [up]
   * @returns {this}
   */
  lookAt(target, up) {
    const at = target instanceof Node ? target.updateWorld().worldPosition : Vec3.fromInput(target, this.constructor.name)
    const toward = up === undefined ? new Vec3(0, 1, 0) : Vec3.fromInput(up, `${this.constructor.name}.lookAt() up`).normalize()
    this.updateWorld()
    // worked out in the parent's space, where the node's position and turn are: the target and up
    // taken into it, so the parent's own turn, scale - uneven or mirroring - carry -Z onto the target
    if (this.#parent) {
      const inverse = this.#parent.worldMatrix.clone().invert()
      at.applyMatrix4(inverse)
      vec3.transformMat3(toward, toward, mat3.fromMat4(tmpMat3, inverse))
      toward.normalize()
    }
    const eye = this.position
    if (eye.equals(at, 1e-9)) return this
    // looking straight along up leaves the roll undefined: lean toward another axis instead
    const dir = at.clone().sub(eye).normalize()
    const along = Math.abs(dir.dot(toward)) > 0.9999
    const lean = along ? (Math.abs(toward[1]) > 0.9 ? [0, 0, -1] : UP) : toward
    mat4.targetTo(tmpMat, eye, at, lean)
    const q = quat.fromMat3(new Float32Array(4), mat3.fromMat4(tmpMat3, tmpMat))
    this.quaternion.copy(quat.normalize(q, q))
    return this
  }

  /** Recompose `matrix` from position, rotation and scale. @returns {this} */
  updateMatrix() {
    this.matrix.compose(this.position, this.quaternion, this.scale)
    return this
  }

  /**
   * Bring world matrices up to date: this node's ancestors, then this node and its descendants.
   * Scenes do this every frame; call it to read world values in between.
   * @returns {this}
   */
  updateWorld() {
    if (this.#parent) this.#parent.#updateAncestors()
    this.updateWorldTree()
    return this
  }

  #updateAncestors() {
    if (this.#parent) this.#parent.#updateAncestors()
    this.#updateSelf()
  }

  #updateSelf() {
    if (this.matrixAutoUpdate) this.updateMatrix()
    if (this.#parent) mat4.multiply(this.worldMatrix, this.#parent.worldMatrix, this.matrix)
    else this.worldMatrix.copy(this.matrix)
  }

  /**
   * Bring the world matrices of this node and everything under it up to date now, from the parent's
   * current world matrix - before reading worldPosition or bounds after moving things, without
   * waiting for the next frame.
   */
  updateWorldTree() {
    this.#updateSelf()
    for (const child of this.#children) child.updateWorldTree()
  }

  /** World position as of the last update. @returns {Vec3} */
  get worldPosition() {
    return this.worldMatrix.getPosition()
  }

  /** World rotation as of the last update. @returns {Quat} */
  get worldQuaternion() {
    const q = quat.fromMat3(new Float32Array(4), normalizedRotation(this.worldMatrix))
    return new Quat(q[0], q[1], q[2], q[3]).normalize()
  }

  /**
   * World scale as of the last update. A mirroring transform shows as a negative x, so this and
   * worldQuaternion make the world matrix's turn and scale again.
   * @returns {Vec3}
   */
  get worldScale() {
    const s = this.worldMatrix.getScale()
    if (mat4.determinant(this.worldMatrix) < 0) s[0] = -s[0]
    return s
  }

  /** World space bounds of this node and its descendants, brought up to date first. @returns {Box3} */
  get bounds() {
    this.updateWorld()
    const box = new Box3()
    this.traverse((n) => n.expandExactBounds(box))
    return box
  }

  /**
   * The world-space box of what a camera draws of this subtree: like bounds, but leaving out hidden
   * nodes and those whose showFrom turns them away from that camera - a chart's axis labels for
   * the edges it isn't showing, say. Framing fits this, so the picture fills the view.
   * @param {Camera} camera
   * @returns {Box3}
   */
  boundsFrom(camera) {
    this.updateWorld()
    const box = new Box3()
    this.eachShownTo(camera, (n) => n.expandExactBounds(box))
    return box
  }

  /** @internal
   * Does this camera draw this node (leaving its ancestors aside)? Visible, and not turned away by
   * showFrom. The one rule drawing, picking, framing and redraw-watching all use.
   * @param {Camera} camera
   * @returns {boolean}
   */
  shownTo(camera) {
    return this.visible && (!this.showFrom || this.showFrom(camera))
  }

  /** @internal Visit this node and every descendant the camera draws - a hidden node's subtree is skipped. @param {Camera} camera @param {(node: Node) => void} fn */
  eachShownTo(camera, fn) {
    if (!this.shownTo(camera)) return
    fn(this)
    for (const child of this.#children) child.eachShownTo(camera, fn)
  }

  /**
   * @internal This node and its descendants' world box, quick: a skinned or morphed mesh's a little loose
   * (bounds is exact). For what asks every frame - a handle round what it moves, a title over a model.
   * @returns {Box3}
   */
  quickBounds() {
    this.updateWorld()
    const box = new Box3()
    this.traverse((n) => n.expandBounds(box))
    return box
  }

  /** @internal Grow a world space box by this node's own geometry (none for a plain node). @param {Box3} box */
  expandBounds(box) {
    return box
  }

  /**
   * @internal As expandBounds, but exact where that is loose to be quick - a skinned or morphed mesh by
   * its posed vertices. For bounds asked for now and then (framing, placing), not every frame.
   * @param {Box3} box
   */
  expandExactBounds(box) {
    return this.expandBounds(box)
  }

  /**
   * A copy of this node; with `deep` (the default) its children are cloned too. Geometry and
   * materials are shared, not copied.
   * @param {{ deep?: boolean }} [options]
   * @returns {this}
   */
  clone({ deep = true } = {}) {
    const Class = /** @type {any} */ (this.constructor)
    const copy = new Class(this.cloneOptions())
    copy.userData = copyData(this.userData)
    copy.matrixAutoUpdate = this.matrixAutoUpdate
    if (!copy.matrixAutoUpdate) copy.matrix.copy(this.matrix)
    for (const fn of this.#handlers) if (!OWN_HANDLERS.has(fn)) copy.onUpdate(fn)
    if (deep) for (const child of this.#children) copy.add(child.clone())
    return copy
  }

  /** @internal Constructor options that recreate this node (without children). @returns {Record<string, unknown>} */
  cloneOptions() {
    return {
      name: this.name,
      position: this.position.toArray(),
      quaternion: this.quaternion.toArray(),
      scale: this.scale.toArray(),
      visible: this.visible,
      pickable: this.pickable,
      tooltip: this.tooltip,
      highlight: this.highlight,
      highlightWhole: this.highlightWhole,
      onHover: this.onHover,
      onClick: this.onClick,
      showFrom: this.showFrom,
      clip: this.#clip ? this.#clip.toJSON() : null,
      dissolve: this.#dissolve,
      onDrag: this.onDrag,
      outline: this.#outline ? this.#outlineJSON() : null,
      silhouette: this.#silhouette ? this.#silhouetteJSON() : null,
    }
  }

  /**
   * This node and its descendants as a plain description that create() rebuilds. Handlers are
   * behaviour, not data, and are left out.
   * @returns {Record<string, unknown>}
   */
  toJSON() {
    /** @type {Record<string, unknown>} */
    const json = { type: /** @type {typeof Node} */ (this.constructor).type }
    if (this.name) json.name = this.name
    if (!this.position.equals([0, 0, 0])) json.position = this.position.toArray()
    if (this.rotation.x || this.rotation.y || this.rotation.z) json.rotation = this.rotation.toArray()
    if (!this.scale.equals([1, 1, 1])) json.scale = this.scale.toArray()
    if (!this.visible) json.visible = false
    if (!this.pickable) json.pickable = false
    // a still node's matrix may be its own, set by hand rather than made from position, rotation and scale
    if (!this.matrixAutoUpdate) {
      json.matrixAutoUpdate = false
      json.matrix = Array.from(this.matrix)
    }
    if (this.highlight) json.highlight = this.highlight.getStyle()
    else if (this.highlight === false) json.highlight = false
    if (this.highlightWhole) json.highlightWhole = true
    if (this.#clip) json.clip = this.#clip.toJSON()
    if (this.#dissolve) json.dissolve = this.#dissolve
    if (this.#outline) json.outline = this.#outlineJSON()
    if (this.#silhouette) json.silhouette = this.#silhouetteJSON()
    if (Object.keys(this.userData).length) json.userData = this.userData
    Object.assign(json, this.jsonOptions())
    if (this.#children.length) json.children = this.#children.map((c) => c.toJSON())
    return json
  }

  /** @internal Subclass-specific description fields. @returns {Record<string, unknown>} */
  jsonOptions() {
    return {}
  }

  /** Release GPU resources used by this subtree (shared resources are released by the renderer only when unused). */
  dispose() {
    this.traverse((n) => n !== this && n.dispose())
  }
}

/**
 * A point property's new value: copied into the vector it has, so references to it stay good, or
 * null to clear it. @internal
 * @param {Vec3 | null} current @param {import('../types.js').Vec3Input | null | undefined} v @param {string} owner
 * @returns {Vec3 | null}
 */
export function setPoint(current, v, owner) {
  if (v === null || v === undefined) return null
  return current ? current.copy(v, owner) : Vec3.fromInput(v, owner)
}

/**
 * @internal Where a world position or node is in a node's parent's space - the space its position,
 * and a camera's or light's target, are in.
 * @param {Node} node @param {Vec3Input | Node} target
 * @returns {Vec3}
 */
export function inParentSpace(node, target) {
  const at = target instanceof Node ? target.updateWorld().worldPosition : Vec3.fromInput(target, `${node.constructor.name}.lookAt()`)
  const parent = node.parent
  return parent ? at.applyMatrix4(parent.updateWorld().worldMatrix.clone().invert()) : at
}

/** @param {unknown} n @returns {Node} */
function toNode(n) {
  if (n instanceof Node) return n
  if (n && typeof n === 'object' && 'type' in n) {
    return fail('Node', `add() takes nodes - build one from a description with add(create({ type: '${n.type}', ... }))`)
  }
  return fail('Node', `add() expects nodes, got ${describe(n)}`)
}

// The rotation part of a matrix with any scale divided out, as a 3x3 - a turn, always: a mirroring
// matrix has its x axis flipped back (its mirror is worldScale's negative x)
/** @param {Float32Array} m @returns {Float32Array} */
function normalizedRotation(m) {
  const out = mat3.fromMat4(new Float32Array(9), m)
  const flip = mat4.determinant(m) < 0
  for (let c = 0; c < 3; c++) {
    // by hand: Math.hypot is slow, and makes a number each call - three a node that turns, every frame
    const x = out[c * 3], y = out[c * 3 + 1], z = out[c * 3 + 2]
    const len = (Math.sqrt(x * x + y * y + z * z) || 1) * (flip && c === 0 ? -1 : 1)
    out[c * 3] /= len
    out[c * 3 + 1] /= len
    out[c * 3 + 2] /= len
  }
  return out
}

/** A node for grouping others - nothing more. */
export class Group extends Node {
  static type = 'group'
}
