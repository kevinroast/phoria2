import * as mat3 from '../math/mat3.js'
import * as mat4 from '../math/mat4.js'
import * as quat from '../math/quat.js'
import { Mat4 } from '../value/Mat4.js'
import { Vec3 } from '../value/Vec3.js'
import { checkNumber, fail } from '../validate.js'
import { NODE_OPTIONS, Node, inParentSpace, setPoint } from './Node.js'

/** @import { NodeOptions } from './Node.js' */
/** @import { Vec3Input } from '../types.js' */

const UP = new Float32Array([0, 1, 0])
const tmp = new Float32Array(16)
const tmp3 = new Float32Array(9)

/**
 * The up a camera looking along `dir` is turned by. World up keeps the picture upright, and turns it
 * smoothly with the view right up to straight up or down - the orbit stops a thousandth of a radian
 * short. Only within a hair of exactly vertical (the 'top' preset's view), where world up can't say
 * which way the screen faces, is north (-Z) up instead. Fitting a view (fitPoints) asks the same, so
 * it fits the axes the camera will have.
 * @param {ArrayLike<number>} dir either way along the view
 * @returns {Float32Array}
 */
export function upFor(dir) {
  return Math.hypot(dir[0], dir[2]) < 5e-4 * Math.hypot(dir[0], dir[1], dir[2]) ? NORTH : UP
}
const NORTH = new Float32Array([0, 0, -1])

/**
 * Turn a node to face a target given in its parent's space (the same space as its position).
 * @param {Node} node @param {Vec3} target
 */
export function aimAt(node, target) {
  if (node.position.equals(target, 1e-9)) return
  const dir = target.clone().sub(node.position).normalize()
  mat4.targetTo(tmp, node.position, target, upFor(dir))
  const q = quat.normalize(new Float32Array(4), quat.fromMat3(new Float32Array(4), mat3.fromMat4(tmp3, tmp)))
  node.quaternion.copy(q)
}

/**
 * @typedef {NodeOptions & { near?: number, far?: number, target?: Vec3Input }} CameraOptions
 */

/**
 * A perspective camera's lens settings, each optional. They are part of view.camera's type, which
 * may be either kind of camera as presets switch it, so the lens can be set without a cast. An
 * orthographic camera has no lens and ignores these; view.explain() warns when one is set on it.
 * @typedef {{ fov?: number, aperture?: number, focusDistance?: number | null }} CameraLens
 */

const CAMERA_OPTIONS = [...NODE_OPTIONS, 'near', 'far', 'target', 'aspect']
const CAMERA_HINTS = {
  lookAt: "use target: [x, y, z], or call camera.lookAt(...) after creating it",
  zoom: "move the camera, or change 'fov' (perspective) or 'height' (orthographic)",
}

/** Base for cameras. Cameras look down their local -Z axis. */
export class Camera extends Node {
  static OPTIONS = CAMERA_OPTIONS
  static HINTS = CAMERA_HINTS

  near = 0.1
  far = 1000
  /** Width / height - set by the View to match the canvas. */
  aspect = 1
  /** @type {Vec3 | null} */ #target = null

  /** @param {CameraOptions & { aspect?: number }} [options] */
  constructor(options = {}) {
    super(options)
    const owner = this.constructor.name
    if (options.near !== undefined) this.near = checkNumber(owner, 'near', options.near)
    // null is JSON's spelling of Infinity: a camera with no far plane written out and read back
    if (options.far !== undefined) this.far = options.far === null ? Infinity : checkNumber(owner, 'far', options.far)
    if (options.aspect !== undefined) this.aspect = checkNumber(owner, 'aspect', options.aspect)
    if (!(this.near > 0) || !(this.far > this.near)) fail(owner, `needs 0 < near < far, got near ${this.near} and far ${this.far}`)
    if (options.target !== undefined) this.target = Vec3.fromInput(options.target, owner)
  }

  /** @internal Draws in parallel - the same size at any distance - rather than in perspective. @returns {boolean} */
  get isOrthographic() {
    return false
  }

  /**
   * @internal How tall the view is, in world units, this far ahead of the camera - a pixel's size there
   * is this over the view's height in pixels. From the projection, for any camera.
   * @param {number} distance @returns {number}
   */
  viewHeightAt(distance) {
    const p = this.projectionMatrix
    return p[11] === 0 ? 2 / p[5] : 2 * distance / p[5]
  }

  /**
   * When set, the camera turns to face it every frame. In the same space as `position` (world
   * space for a camera that isn't parented). Orbit controls use it as their pivot. Assigning copies
   * the point in: camera.target = [0, 1, 0]; null lets the camera turn freely.
   * @returns {Vec3 | null}
   */
  get target() { return this.#target }
  /** @param {import('../types.js').Vec3Input | null} v */
  set target(v) { this.#target = setPoint(this.#target, v, this.constructor.name) }

  updateMatrix() {
    if (this.target) aimAt(this, this.target)
    return super.updateMatrix()
  }

  /**
   * Look at a world position or node. A camera with a target keeps aiming at it - every View camera
   * has one, and its orbit control turns about it - so the target moves there instead.
   * @param {import('../types.js').Vec3Input | Node} target @param {import('../types.js').Vec3Input} [up]
   * @returns {this}
   */
  lookAt(target, up) {
    if (!this.target) return super.lookAt(target, up)
    this.target.copy(inParentSpace(this, target))
    return this
  }

  /** The projection matrix for the current settings. @returns {Mat4} */
  get projectionMatrix() {
    return new Mat4()
  }

  /** The inverse of the world matrix, as of the last update. @returns {Mat4} */
  get viewMatrix() {
    return this.worldMatrix.clone().invert()
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), near: this.near, far: this.far, aspect: this.aspect, ...(this.target ? { target: this.target.toArray() } : {}) }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    /** @type {Record<string, unknown>} */
    const json = {}
    if (this.near !== 0.1) json.near = this.near
    if (this.far !== 1000) json.far = this.far
    if (this.target) json.target = this.target.toArray()
    return json
  }
}

/**
 * @typedef {CameraOptions & { fov?: number, aperture?: number, focusDistance?: number | null }} PerspectiveCameraOptions
 */

/** A camera with perspective: things further away look smaller. */
export class PerspectiveCamera extends Camera {
  static type = 'perspective-camera'
  static get OPTIONS() { return [...CAMERA_OPTIONS, 'fov', 'aperture', 'focusDistance'] }
  static HINTS = { ...CAMERA_HINTS, focus: "use 'focusDistance'", focalDistance: "use 'focusDistance'", fStop: "use 'aperture' - the lens's radius in world units", dof: "give 'aperture' (and 'focusDistance')" }

  /** Vertical field of view in degrees. */
  fov = 50

  /** @internal @param {number} distance @returns {number} */
  viewHeightAt(distance) {
    return 2 * distance * Math.tan(this.fov * Math.PI / 360)
  }
  /**
   * Depth of field: the lens's radius, in world units - 0 (default) a pinhole, everything sharp.
   * Wider, what is nearer or further than `focusDistance` blurs. Shown in a refined picture (the
   * View's `refine`, or toImage({ samples })) - a plain frame is sharp throughout.
   */
  aperture = 0
  /**
   * How far ahead the plane in focus is, world units - or null (default) for the distance to
   * `target`, the orbit's pivot, so what it turns about stays sharp.
   * @type {number | null}
   */
  focusDistance = null

  /** @param {PerspectiveCameraOptions} [options] */
  constructor(options = {}) {
    super(options)
    if (options.fov !== undefined) {
      this.fov = checkNumber('PerspectiveCamera', 'fov', options.fov)
      if (this.fov <= 0 || this.fov >= 180) fail('PerspectiveCamera', `'fov' is the vertical angle in degrees, 0-180 exclusive, got ${this.fov}`)
    }
    if (options.aperture !== undefined) {
      this.aperture = checkNumber('PerspectiveCamera', 'aperture', options.aperture)
      if (!(this.aperture >= 0)) fail('PerspectiveCamera', `'aperture' is the lens's radius in world units, 0 or more, got ${this.aperture}`)
    }
    if (options.focusDistance !== undefined && options.focusDistance !== null) {
      this.focusDistance = checkNumber('PerspectiveCamera', 'focusDistance', options.focusDistance)
      if (!(this.focusDistance > 0)) fail('PerspectiveCamera', `'focusDistance' is how far ahead the sharp plane is, more than 0 (or null for the target's distance), got ${this.focusDistance}`)
    }
  }

  /** @internal Where the plane in focus is: focusDistance, or the target's distance (10 without one). */
  get focus() {
    return this.focusDistance ?? (this.target ? Math.max(1e-3, this.position.distanceTo(this.target)) : 10)
  }

  get projectionMatrix() {
    return mat4.perspective(new Mat4(), this.fov * Math.PI / 180, this.aspect, this.near, this.far)
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), fov: this.fov, aperture: this.aperture, focusDistance: this.focusDistance }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    return { ...super.jsonOptions(), ...(this.fov !== 50 ? { fov: this.fov } : {}), ...(this.aperture ? { aperture: this.aperture } : {}),
      ...(this.focusDistance !== null ? { focusDistance: this.focusDistance } : {}) }
  }
}

/** A camera without perspective: sizes don't change with distance. Isometric views, 2D-ish data viz. */
export class OrthographicCamera extends Camera {
  static type = 'orthographic-camera'
  static get OPTIONS() { return [...CAMERA_OPTIONS, 'height'] }

  /** Height of the view in world units; the width follows the aspect. */
  height = 10

  /** @internal @returns {boolean} */
  get isOrthographic() {
    return true
  }

  /** @internal The same at any distance. @returns {number} */
  viewHeightAt() {
    return this.height
  }

  /** @param {CameraOptions & { height?: number }} [options] */
  constructor(options = {}) {
    super(options)
    if (options.height !== undefined) this.height = checkNumber('OrthographicCamera', 'height', options.height)
  }

  get projectionMatrix() {
    const h = this.height / 2, w = h * this.aspect
    return mat4.ortho(new Mat4(), -w, w, -h, h, this.near, this.far)
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), height: this.height }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    return { ...super.jsonOptions(), ...(this.height !== 10 ? { height: this.height } : {}) }
  }
}
