import { Vec3 } from './value/Vec3.js'
import { Box3 } from './value/Box3.js'
import { checkOneOf, checkOptions, checkRange, describe, fail } from './validate.js'

/** @import { Camera } from './scene/cameras.js' */

/** How far (CSS pixels) a press moves before it is a drag rather than a click - the View's rule too. */
export const DRAG_START = 4

/**
 * @typedef {object} OrbitOptions
 * @property {boolean} [enabled] (default true)
 * @property {'orbit' | 'map'} [mode] 'map' makes every drag pan and the view never turn - for plans and maps (default 'orbit')
 * @property {number} [rotateSpeed] radians per pixel of drag (default 0.005)
 * @property {number} [zoomSpeed] fraction of the distance per wheel step (default 0.1)
 * @property {boolean} [zoom] false to leave the wheel scrolling the page (default true)
 * @property {boolean} [zoomToCursor] the wheel zooms towards the point under the pointer (default true)
 * @property {boolean | 'screen' | 'ground'} [pan] right-drag (or two-finger drag) pans (default true). How it
 *   moves: 'screen' (true) moves the camera and target across the screen; 'ground' across the level
 *   plane through the target, so the target keeps its height - for a tilted map, whose turns should be
 *   about a point on the ground. An orthographic camera's picture moves the same either way
 * @property {{ min: ArrayLike<number>, max: ArrayLike<number> }} [targetBounds] where the target may go:
 *   panning and zooming to the pointer stop at this world box's edges, so a map can't be lost off screen
 *   (default none)
 * @property {number | boolean} [inertia] how much of a fling carries on after release: the fraction of its speed kept
 *   every 1/60 s - 0 stops dead, 0.95 glides a long way (default 0.85); true is the default, false is 0
 * @property {number} [smoothing] seconds the camera takes to catch up with a drag (to about two thirds of the way):
 *   it turns and pans a little each frame rather than at each mouse move, so it moves evenly whatever the mouse's
 *   rate - 0 follows each move as it comes (default 0.05)
 * @property {boolean | number} [autoRotate] spin around the target; a number is radians per second (default false)
 * @property {number} [minDistance] how close zooming gets to the target; for an orthographic camera, the
 *   smallest height of the view (default 0.1)
 * @property {number} [maxDistance] how far zooming goes; for an orthographic camera, the largest height
 *   of the view (default Infinity)
 * @property {number} [minPitch] the lowest the camera goes: radians above the target's horizon, negative below it - 0
 *   keeps it above the ground (default just short of -π/2, looking straight up from below)
 * @property {number} [maxPitch] the highest it goes, likewise (default just short of π/2, looking straight down)
 */

const OPTIONS = ['enabled', 'mode', 'rotateSpeed', 'zoomSpeed', 'zoom', 'zoomToCursor', 'pan', 'inertia', 'smoothing', 'autoRotate',
  'minDistance', 'maxDistance', 'minPitch', 'maxPitch', 'targetBounds']
const HINTS = {
  enableDamping: "use 'inertia' (0 to turn it off)",
  enableRotate: "use mode: 'map' to make dragging pan instead of turning",
  rotate: "use mode: 'map' to make dragging pan instead of turning",
  enableZoom: "use 'zoom'",
  enablePan: "use 'pan'",
  screenSpacePanning: 'panning always follows the screen',
  dampingFactor: "use 'smoothing' (seconds to catch up with a drag) or 'inertia' (the glide after it)",
  target: 'set camera.target - the control orbits around it',
  bounds: "use 'targetBounds' - where the target may go",
  panBounds: "use 'targetBounds' - where the target may go",
}
const LIMIT = Math.PI / 2 - 0.001
// fastest fling, radians per second
const MAX_FLING = 4

/** An eased turn's progress at t (0-1): slow to start and to stop. @param {number} t */
const easeTurn = (t) => t * t * (3 - 2 * t)

/**
 * A world box for targetBounds, from a Box3 or { min, max }; null for none.
 * @param {unknown} value
 * @returns {Box3 | null}
 */
function boxOf(value) {
  if (value == null) return null
  const v = /** @type {{ min?: unknown, max?: unknown }} */ (value)
  if (typeof value !== 'object' || !v.min || !v.max) fail('OrbitControl', `'targetBounds' is { min: [x, y, z], max: [x, y, z] }, got ${describe(value)}`)
  const box = new Box3(Vec3.fromInput(/** @type {any} */ (v.min), 'OrbitControl targetBounds.min'), Vec3.fromInput(/** @type {any} */ (v.max), 'OrbitControl targetBounds.max'))
  for (let k = 0; k < 3; k++) if (box.min[k] > box.max[k]) fail('OrbitControl', `'targetBounds' min is above max on ${'xyz'[k]}`)
  return box
}

/** How much of a fling's speed is kept each 1/60 s, by default. */
const INERTIA = 0.85
/** Seconds a drag takes to catch up, by default. */
const SMOOTHING = 0.05
// a control whose update() hasn't run this long isn't being driven each frame (a page drawing only
// when asked, or one that never calls it): its drags move the camera at once
const UNDRIVEN_MS = 100

/** Check the numbers and modes in orbit options. @param {Record<string, any>} o */
function checkSettings(o) {
  const owner = 'OrbitControl'
  if (o.mode !== undefined) checkOneOf(owner, 'mode', o.mode, ['orbit', 'map'])
  if (o.pan !== undefined && typeof o.pan !== 'boolean' && o.pan !== 'screen' && o.pan !== 'ground') {
    fail(owner, `'pan' is true, false, 'screen' or 'ground', got ${describe(o.pan)}`)
  }
  if (o.rotateSpeed !== undefined) checkRange(owner, 'rotateSpeed', o.rotateSpeed, 0)
  if (o.zoomSpeed !== undefined) checkRange(owner, 'zoomSpeed', o.zoomSpeed, 0)
  // the share of speed kept each 1/60 s: 1 would never slow down
  if (o.inertia !== undefined && typeof o.inertia !== 'boolean') checkRange(owner, 'inertia', o.inertia, 0, 0.99)
  if (o.smoothing !== undefined) checkRange(owner, 'smoothing', o.smoothing, 0, 1)
  if (o.autoRotate !== undefined && typeof o.autoRotate !== 'boolean' && (typeof o.autoRotate !== 'number' || !Number.isFinite(o.autoRotate))) {
    fail(owner, `'autoRotate' is true, false or a speed in radians per second, got ${describe(o.autoRotate)}`)
  }
  if (o.minDistance !== undefined) checkRange(owner, 'minDistance', o.minDistance, 0)
  if (o.maxDistance !== undefined) checkRange(owner, 'maxDistance', o.maxDistance, 0, Infinity, { above: true })
  if (o.minPitch !== undefined) checkRange(owner, 'minPitch', o.minPitch, -Math.PI / 2, Math.PI / 2)
  if (o.maxPitch !== undefined) checkRange(owner, 'maxPitch', o.maxPitch, -Math.PI / 2, Math.PI / 2)
}

/**
 * Mouse and touch camera control: drag (or one finger) orbits the camera around its target,
 * right-drag (or two fingers) pans, the wheel (or a pinch) zooms, towards the pointer. With
 * `mode: 'map'` it is a map control - every drag pans. A drag never counts as a click, so picking
 * on click keeps working. The View creates one with `orbit: true` and calls update()
 * each frame; standalone, call update(dt) yourself for smoothing, inertia and auto-rotate (a control
 * whose update() isn't called moves the camera at each drag, unsmoothed).
 */
export class OrbitControl {
  /** The options it takes, and hints for names people reach for instead. */
  static OPTIONS = OPTIONS
  static HINTS = HINTS
  enabled = true
  /** 'map' makes every drag pan. @type {'orbit' | 'map'} */
  mode = 'orbit'
  rotateSpeed = 0.005
  zoomSpeed = 0.1
  zoom = true
  zoomToCursor = true
  /** Right-drag pans: true or 'screen' across the screen, 'ground' across the level plane through the target. @type {boolean | 'screen' | 'ground'} */
  pan = true
  /** @type {Box3 | null} */ #targetBounds = null
  /** Where the target may go: panning and zooming to the pointer stop at this box's edges; null for anywhere. @returns {Box3 | null} */
  get targetBounds() { return this.#targetBounds }
  /** @param {Box3 | { min: ArrayLike<number>, max: ArrayLike<number> } | null} v */
  set targetBounds(v) { this.#targetBounds = boxOf(v) }
  #inertia = INERTIA
  /** How much of a fling carries on after release (0 to 0.99); true is the default glide, false none. @returns {number} */
  get inertia() { return this.#inertia }
  /** @param {number | boolean} v */
  set inertia(v) { this.#inertia = typeof v === 'boolean' ? (v ? INERTIA : 0) : v }
  /** Seconds the camera takes to catch up with a drag; 0 follows each move as it comes. */
  smoothing = SMOOTHING
  /** @type {boolean | number} */
  autoRotate = false
  minDistance = 0.1
  maxDistance = Infinity
  minPitch = -LIMIT
  maxPitch = LIMIT

  /** @type {Camera} */ camera
  /** @type {HTMLElement} */ element
  /** @type {Map<number, { x: number, y: number }>} */ #pointers = new Map()
  // fling speed in radians per second, measured while dragging
  #velocity = { yaw: 0, pitch: 0 }
  // the drag not yet applied, which update() turns and pans towards: radians, and pan in CSS pixels
  #pending = { yaw: 0, pitch: 0, x: 0, y: 0 }
  /** turns under way, each eased over its duration: radians, and seconds gone @type {{ yaw: number, pitch: number, duration: number, t: number }[]} */
  #turns = []
  /** the move to a point under way: what is left to go, eased over its duration @type {{ by: Vec3, duration: number, t: number } | null} */
  #flight = null
  /** zooms under way, each eased over its duration: the factor's logarithm @type {{ log: number, duration: number, t: number }[]} */
  #zooms = []
  /** shakes under way: pixels, and seconds gone @type {{ strength: number, duration: number, t: number }[]} */
  #shakes = []
  /** how far the shake has the camera off where it would be, to take off again */
  #shaken = new Vec3()
  #lastUpdate = 0
  #lastMove = 0
  #panning = false
  #dragged = false
  /** where the press began, to tell a drag from a tap that wobbles @type {{ x: number, y: number }} */
  #pressed = { x: 0, y: 0 }
  #pinchDistance = 0
  /** @type {() => void} */ #removeListeners
  /** @type {(() => void) | null} */ #removePointer = null

  /**
   * @param {Camera} camera its target is the pivot; set to the origin if it has none
   * @param {HTMLElement} element usually the canvas
   * @param {OrbitOptions} [options]
   */
  constructor(camera, element, options = {}) {
    checkOptions('OrbitControl', options, OPTIONS, HINTS)
    if (!camera || !('target' in camera)) fail('OrbitControl', 'expects a camera, e.g. new OrbitControl(view.camera, view.canvas)')
    this.camera = camera
    this.element = element
    checkSettings(options)
    const { targetBounds, ...settings } = options
    Object.assign(this, settings)
    this.targetBounds = targetBounds ?? null
    // the limits must still make sense with the defaults they're paired with
    if (this.minDistance > this.maxDistance) fail('OrbitControl', `'minDistance' (${this.minDistance}) is more than 'maxDistance' (${this.maxDistance})`)
    if (this.minPitch > this.maxPitch) fail('OrbitControl', `'minPitch' (${this.minPitch}) is more than 'maxPitch' (${this.maxPitch})`)
    camera.target ??= new Vec3()

    // touch-action: none stops the browser claiming touch drags for scrolling before we see them
    element.style.touchAction = 'none'
    const down = (e) => this.#down(e), move = (e) => this.#move(e), up = (e) => this.#up(e)
    const wheel = (e) => this.#wheel(e)
    const menu = (e) => { if (this.enabled && this.pan) e.preventDefault() }
    // capture phase, so a drag that ends over the element doesn't also count as a click
    const click = (e) => {
      if (this.#dragged) {
        e.stopImmediatePropagation()
        this.#dragged = false
      }
    }
    element.addEventListener('pointerdown', down)
    element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', up)
    element.addEventListener('pointercancel', up)
    element.addEventListener('wheel', wheel, { passive: false })
    element.addEventListener('contextmenu', menu)
    element.addEventListener('click', click, true)
    this.#pointerHandlers = { down, move, up }
    this.#removePointer = () => {
      element.removeEventListener('pointerdown', down)
      element.removeEventListener('pointermove', move)
      element.removeEventListener('pointerup', up)
      element.removeEventListener('pointercancel', up)
      element.removeEventListener('click', click, true)
    }
    this.#removeListeners = () => {
      this.#removePointer?.()
      element.removeEventListener('wheel', wheel)
      element.removeEventListener('contextmenu', menu)
    }
  }

  /** @type {{ down: (e: PointerEvent) => void, move: (e: PointerEvent) => void, up: (e: PointerEvent) => void }} */
  #pointerHandlers

  /**
   * @internal Give the pointer to a View, which routes each press - to this orbit, or to dragging a
   * node - and decides what counts as a click. The wheel stays here. Returns what to call for each.
   * @returns {{ down: (e: PointerEvent) => void, move: (e: PointerEvent) => void, up: (e: PointerEvent) => void }}
   */
  handOverPointer() {
    this.#removePointer?.()
    this.#removePointer = null
    return this.#pointerHandlers
  }

  /** The target (pivot). @returns {Vec3} */
  get target() {
    return /** @type {Vec3} */ (this.camera.target)
  }

  /**
   * Camera position relative to the target: yaw 0 looks from +Z (the front), π/2 from +X (the right);
   * pitch is above the horizon. Setting it moves the camera, within the limits.
   * @returns {{ yaw: number, pitch: number, distance: number }}
   */
  get spherical() {
    const offset = this.camera.position.clone().sub(this.target)
    const distance = offset.len() || this.minDistance
    return { yaw: Math.atan2(offset[0], offset[2]), pitch: Math.asin(Math.max(-1, Math.min(1, offset[1] / distance))), distance }
  }

  set spherical({ yaw, pitch, distance }) {
    pitch = Math.min(this.maxPitch, Math.max(this.minPitch, pitch))
    // an orthographic camera's distance doesn't change the picture, so the limits are on its height
    if (!this.#orthographic) distance = Math.min(this.maxDistance, Math.max(this.minDistance, distance))
    const t = this.target
    this.camera.position.set(
      t[0] + distance * Math.cos(pitch) * Math.sin(yaw),
      t[1] + distance * Math.sin(pitch),
      t[2] + distance * Math.cos(pitch) * Math.cos(yaw))
  }

  /**
   * Orbit by angles in radians - at once, or over `duration` seconds, easing in and out. Turns given
   * while one is under way add to it: two quick presses of a "turn 60°" key turn 120°. A turn over
   * time needs update() each frame (the View calls it); with `still` passed to update() - the View's
   * reduced motion - it finishes at once.
   * @example view.controls.rotate(Math.PI / 3, 0, { duration: 0.35 }) // a sixth of a turn, eased
   * @param {number} dYaw @param {number} dPitch
   * @param {{ duration?: number }} [options]
   */
  rotate(dYaw, dPitch, { duration = 0 } = {}) {
    if (duration > 0 && Number.isFinite(duration)) {
      this.#turns.push({ yaw: dYaw, pitch: dPitch, duration, t: 0 })
      // nothing calling update() would leave it unturned: turn now
      if (performance.now() - this.#lastUpdate >= UNDRIVEN_MS) this.#finishTurns()
      return
    }
    const s = this.spherical
    this.spherical = { yaw: s.yaw + dYaw, pitch: s.pitch + dPitch, distance: s.distance }
  }

  /** Is a turn given a duration still under way? */
  get turning() {
    return this.#turns.length > 0
  }

  /** Each turn under way a step further, or all the way. @param {number} dt @param {boolean} [now] */
  #stepTurns(dt, now = false) {
    for (const turn of this.#turns) {
      const before = easeTurn(Math.min(1, turn.t / turn.duration))
      turn.t = now ? turn.duration : turn.t + dt
      const k = easeTurn(Math.min(1, turn.t / turn.duration)) - before
      if (k) this.rotate(turn.yaw * k, turn.pitch * k)
    }
    this.#turns = this.#turns.filter((turn) => turn.t < turn.duration)
  }

  #finishTurns() {
    this.#stepTurns(0, true)
  }

  /**
   * Move the target to a point, the camera with it - the view keeps its angle and its zoom. At once,
   * or over `duration` seconds, easing in and out; a press or the wheel stops it where it is, and
   * another moveTo() takes over from it. With `pan: 'ground'` the target keeps its height, and it
   * stops at targetBounds. Over time it needs update() each frame (the View calls it); with `still`
   * passed to update() - the View's reduced motion - it goes at once.
   * @example view.controls.moveTo(unit.worldPosition, { duration: 0.6 }) // fly over to it
   * @param {ArrayLike<number>} point in the world
   * @param {{ duration?: number }} [options]
   */
  moveTo(point, { duration = 0 } = {}) {
    // from where the target is without the shake's throw, which comes off again
    const t = this.target, off = this.#shaken
    const by = new Vec3(point[0] - (t[0] - off[0]), this.pan === 'ground' ? 0 : point[1] - (t[1] - off[1]), point[2] - (t[2] - off[2]))
    this.#flight = null
    if (duration > 0 && Number.isFinite(duration) && performance.now() - this.#lastUpdate < UNDRIVEN_MS) this.#flight = { by, duration, t: 0 }
    else this.#moveTarget(by)
  }

  /** Is a moveTo() or a zoomBy() given a duration still under way? */
  get moving() {
    return this.#flight !== null || this.#zooms.length > 0
  }

  /**
   * Shake the view: a quick judder across the screen that dies away - an impact, a landing. It is
   * laid over wherever the camera is, so panning, turning and moveTo() go on under it, and the
   * camera is back exactly where it would have been when it ends. Shakes add up. It needs update()
   * each frame (the View calls it); reduced motion leaves it out.
   * @example view.controls.shake(8) // 8 pixels at its worst, over 0.4 s
   * @param {number} strength how far it throws the picture at its start, in CSS pixels
   * @param {{ duration?: number }} [options] seconds (default 0.4)
   */
  shake(strength, { duration = 0.4 } = {}) {
    if (strength > 0 && duration > 0 && Number.isFinite(strength) && Number.isFinite(duration)) this.#shakes.push({ strength, duration, t: 0 })
  }

  /** The move and the zooms under way a step further, or all the way. @param {number} dt @param {boolean} [now] */
  #stepMoves(dt, now = false) {
    const move = this.#flight
    if (move) {
      const before = easeTurn(Math.min(1, move.t / move.duration))
      move.t = now ? move.duration : move.t + dt
      const k = easeTurn(Math.min(1, move.t / move.duration)) - before
      if (k) this.#moveTarget(move.by.clone().multiplyScalar(k))
      if (move.t >= move.duration && this.#flight === move) this.#flight = null
    }
    for (const zoom of this.#zooms) {
      const before = easeTurn(Math.min(1, zoom.t / zoom.duration))
      zoom.t = now ? zoom.duration : zoom.t + dt
      const k = easeTurn(Math.min(1, zoom.t / zoom.duration)) - before
      if (k) this.zoomBy(Math.exp(zoom.log * k))
    }
    if (this.#zooms.length) this.#zooms = this.#zooms.filter((zoom) => zoom.t < zoom.duration)
  }

  /**
   * The shake: last frame's throw taken off the camera, and this frame's put on - across the screen,
   * so many pixels at the target's distance. @param {number} dt @param {boolean} still
   */
  #stepShake(dt, still) {
    const off = this.#shaken
    if (off[0] || off[1] || off[2]) {
      this.camera.position.sub(off)
      this.target.sub(off)
      off.set(0, 0, 0)
    }
    if (!this.#shakes.length) return
    let x = 0, y = 0
    for (const s of this.#shakes) {
      s.t += dt
      const left = Math.max(0, 1 - s.t / s.duration), a = s.strength * left * left
      // two rates that don't share a beat, so it doesn't trace a line or a loop
      x += a * Math.sin(s.t * 71 + s.strength)
      y += a * Math.sin(s.t * 97 + 1.3 + s.strength)
    }
    this.#shakes = still ? [] : this.#shakes.filter((s) => s.t < s.duration)
    if (still || (!x && !y)) return
    this.camera.updateWorld()
    const m = this.camera.worldMatrix
    const worldPerPixel = /** @type {any} */ (this.camera).viewHeightAt(this.spherical.distance) / (this.element.clientHeight || 1)
    off.set(m[0], m[1], m[2]).normalize().multiplyScalar(x * worldPerPixel).add(new Vec3(m[4], m[5], m[6]).normalize().multiplyScalar(y * worldPerPixel))
    this.camera.position.add(off)
    this.target.add(off)
  }

  /**
   * Scale the distance to the target (0.9 moves closer) - at once, or over `duration` seconds, easing
   * in and out; zooms given while one is under way multiply. Orthographic cameras zoom their view
   * height. Over time it needs update() each frame (the View calls it), and a press or the wheel
   * stops it where it is.
   * @param {number} factor @param {{ duration?: number }} [options]
   */
  zoomBy(factor, { duration = 0 } = {}) {
    if (duration > 0 && Number.isFinite(duration) && factor > 0 && performance.now() - this.#lastUpdate < UNDRIVEN_MS) {
      this.#zooms.push({ log: Math.log(factor), duration, t: 0 })
      return
    }
    const cam = /** @type {any} */ (this.camera)
    if (this.#orthographic) {
      cam.height = Math.min(this.maxDistance, Math.max(this.minDistance, 1e-4, cam.height * factor))
      return
    }
    const s = this.spherical
    this.spherical = { ...s, distance: s.distance * factor }
  }

  /**
   * Zoom by a factor, keeping the point under the pointer still - where the pointer is, in -1..1
   * across the view (x right, y up). The target moves with it, so orbiting then turns about there.
   * @param {number} factor below 1 zooms in
   * @param {number} x @param {number} y
   */
  zoomAt(factor, x, y) {
    const before = this.#halfHeight()
    this.zoomBy(factor)
    // the zoom actually applied, after the distance limits
    const k = 1 - this.#halfHeight() / before
    if (!k) return
    this.camera.updateWorld()
    const m = this.camera.worldMatrix
    const right = new Vec3(m[0], m[1], m[2]).normalize().multiplyScalar(x * before * this.camera.aspect * k)
    const move = new Vec3(m[4], m[5], m[6]).normalize().multiplyScalar(y * before * k).add(right)
    this.#moveTarget(move)
  }

  /** Move the camera and target together, the target kept inside targetBounds. @param {Vec3} move */
  #moveTarget(move) {
    const box = this.#targetBounds
    if (box) {
      const t = this.target
      for (let k = 0; k < 3; k++) move[k] = Math.min(box.max[k], Math.max(box.min[k], t[k] + move[k])) - t[k]
    }
    this.camera.position.add(move)
    this.target.add(move)
  }

  get #orthographic() {
    return this.camera.isOrthographic
  }

  // half the view's height at the target, in world units
  #halfHeight() {
    const cam = /** @type {any} */ (this.camera)
    return cam.viewHeightAt(this.spherical.distance) / 2
  }

  /**
   * Move the camera and target together by screen pixels; the scene follows the pointer. With
   * `pan: 'ground'` they move across the level plane through the target, as far as moves the ground
   * there by those pixels, so the target keeps its height. They stop at targetBounds.
   * @param {number} dx @param {number} dy
   */
  panBy(dx, dy) {
    this.camera.updateWorld()
    const m = this.camera.worldMatrix
    const right = new Vec3(m[0], m[1], m[2]).normalize()
    const up = new Vec3(m[4], m[5], m[6]).normalize()
    const cam = /** @type {any} */ (this.camera)
    const height = this.element.clientHeight || 1
    const worldPerPixel = cam.viewHeightAt(this.spherical.distance) / height
    if (this.pan === 'ground') {
      // screen up, flattened onto the ground: a step of s along it moves the ground there up the
      // screen by s times its level length, so divide by that squared. Looking near level, it
      // would run away to the horizon: the screen's way then
      const level = Math.hypot(up[0], up[2])
      if (level > 0.1) {
        right[1] = 0
        right.normalize()
        up.set(up[0] / level / level, 0, up[2] / level / level)
      }
    }
    this.#moveTarget(right.multiplyScalar(-dx * worldPerPixel).add(up.multiplyScalar(dy * worldPerPixel)))
  }

  /**
   * Apply inertia and auto-rotate; the View calls this each frame.
   * @param {number} dt seconds
   * @param {boolean} [still] hold auto-rotation - the View passes its reducedMotion
   */
  update(dt, still = false) {
    this.#lastUpdate = performance.now()
    // the shake comes off before anything else moves the camera, and goes on again after
    if (this.#shakes.length || this.#shaken[0] || this.#shaken[1] || this.#shaken[2]) this.#stepShake(dt, still || !this.enabled)
    if (!this.enabled) return
    if (this.#turns.length) this.#stepTurns(dt, still)
    if (this.#flight || this.#zooms.length) this.#stepMoves(dt, still)
    this.#catchUp(dt)
    if (this.#pointers.size === 0) {
      const v = this.#velocity
      if (Math.abs(v.yaw) > 1e-3 || Math.abs(v.pitch) > 1e-3) {
        this.rotate(v.yaw * dt, v.pitch * dt)
        // the same glide at any frame rate
        const keep = Math.pow(Math.min(0.99, Math.max(0, this.inertia)), dt * 60)
        v.yaw *= keep
        v.pitch *= keep
      }
      if (this.autoRotate && !still) this.rotate(-(this.autoRotate === true ? 0.5 : this.autoRotate) * dt, 0)
    }
  }

  /**
   * Turn and pan a share of the drag not yet applied - the same share of the way each second at any
   * frame rate - or all of it, once it is too little to see.
   * @param {number} dt
   */
  #catchUp(dt) {
    const p = this.#pending
    if (!p.yaw && !p.pitch && !p.x && !p.y) return
    const share = this.smoothing > 0 ? 1 - Math.exp(-dt / this.smoothing) : 1
    const rest = Math.abs(p.yaw) + Math.abs(p.pitch) < 1e-5 && Math.abs(p.x) + Math.abs(p.y) < 0.05
    const k = rest ? 1 : share
    if (p.yaw || p.pitch) this.rotate(p.yaw * k, p.pitch * k)
    if (p.x || p.y) this.panBy(p.x * k, p.y * k)
    p.yaw -= p.yaw * k
    p.pitch -= p.pitch * k
    p.x -= p.x * k
    p.y -= p.y * k
  }

  /** Does a frame loop call update()? Then drags are applied there, smoothed. */
  get #driven() {
    return this.smoothing > 0 && performance.now() - this.#lastUpdate < UNDRIVEN_MS
  }

  /**
   * Let go of the gesture under way - for an app taking the pointer over, such as to drag
   * something across the scene. The camera stays where it is; the next press orbits as usual.
   */
  cancel() {
    this.#pointers.clear()
    this.#pinchDistance = 0
    this.#velocity = { yaw: 0, pitch: 0 }
    this.#pending = { yaw: 0, pitch: 0, x: 0, y: 0 }
    this.#dragged = false
  }

  /**
   * @internal Stop where it is: the glide after a fling, and a smoothed drag's catching up, dropped -
   * for the app placing the camera itself (View.frame), which a fling carrying on would turn away from.
   * A drag under way goes on from here.
   */
  stop() {
    this.#velocity = { yaw: 0, pitch: 0 }
    this.#pending = { yaw: 0, pitch: 0, x: 0, y: 0 }
    this.#turns = []
    this.#flight = null
    this.#zooms = []
  }

  dispose() {
    this.#removeListeners()
    this.element.style.touchAction = ''
  }

  /** @param {PointerEvent} e */
  #down(e) {
    if (!this.enabled || (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2)) return
    if (e.button === 2 && !this.pan) return
    // capture is best-effort: it throws for pointers the browser doesn't know, such as scripted events
    try { this.element.setPointerCapture(e.pointerId) } catch { /* drags still work inside the element */ }
    this.#pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    this.#pressed = { x: e.clientX, y: e.clientY }
    this.#dragged = false
    this.#velocity = { yaw: 0, pitch: 0 }
    // the user takes the camera from a move or a zoom under way
    this.#flight = null
    this.#zooms = []
    this.#lastMove = performance.now()
    this.#pinchDistance = this.#spread()
    // as a map control, every drag pans
    this.#panning = e.button === 2 || this.mode === 'map'
    if (this.#panning && !this.pan) this.#pointers.delete(e.pointerId)
  }

  /** @param {PointerEvent} e */
  #move(e) {
    const last = this.#pointers.get(e.pointerId)
    if (!last || !this.enabled) return
    const dx = e.clientX - last.x, dy = e.clientY - last.y
    last.x = e.clientX
    last.y = e.clientY
    // a tap that moves a pixel or two is still a click - touch and pens nearly always do
    if (!this.#dragged && Math.hypot(e.clientX - this.#pressed.x, e.clientY - this.#pressed.y) >= DRAG_START) this.#dragged = true

    if (this.#pointers.size >= 2) {
      // two fingers: pinch zooms, moving together pans (applied per finger, so halve it)
      const spread = this.#spread()
      if (this.zoom && this.#pinchDistance > 0 && spread > 0) this.zoomBy(this.#pinchDistance / spread)
      this.#pinchDistance = spread
      if (this.pan) this.panBy(dx / 2, dy / 2)
    } else if (this.#panning) {
      if (this.#driven) {
        this.#pending.x += dx
        this.#pending.y += dy
      } else this.panBy(dx, dy)
    } else {
      // grab the scene: dragging right turns it right, dragging down tips its top towards you
      const dYaw = -dx * this.rotateSpeed, dPitch = dy * this.rotateSpeed
      if (this.#driven) {
        const p = this.#pending
        p.yaw += dYaw
        // pitch heads no further than its limits, so dragging back answers at once
        const pitch = this.spherical.pitch
        p.pitch = Math.min(this.maxPitch, Math.max(this.minPitch, pitch + p.pitch + dPitch)) - pitch
      } else this.rotate(dYaw, dPitch)
      // speed from the time since the last move, capped so one big jump can't fling it round
      const now = performance.now()
      const elapsed = Math.max(1 / 60, (now - this.#lastMove) / 1000)
      const cap = (w) => Math.max(-MAX_FLING, Math.min(MAX_FLING, w / elapsed))
      this.#velocity = { yaw: cap(dYaw), pitch: cap(dPitch) }
      this.#lastMove = now
    }
  }

  /** @param {PointerEvent} e */
  #up(e) {
    this.#pointers.delete(e.pointerId)
    this.#pinchDistance = this.#spread()
    // no fling if the pointer had come to rest before letting go
    if (this.inertia <= 0 || performance.now() - this.#lastMove > 80) this.#velocity = { yaw: 0, pitch: 0 }
  }

  /** @param {WheelEvent} e */
  #wheel(e) {
    if (!this.enabled || !this.zoom) return
    e.preventDefault()
    this.#flight = null
    this.#zooms = []
    const factor = 1 + Math.sign(e.deltaY) * this.zoomSpeed
    if (!this.zoomToCursor) return this.zoomBy(factor)
    const r = this.element.getBoundingClientRect()
    this.zoomAt(factor, ((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2)
  }

  #spread() {
    if (this.#pointers.size < 2) return 0
    const [a, b] = [...this.#pointers.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
}
