import { describe, fail } from '../validate.js'

/**
 * Euler angles in radians, applied in XYZ order (three.js's default). A node's `rotation` is an
 * Euler kept in sync with its `quaternion`: `node.rotation.y += 0.01` works as expected.
 */
export class Euler {
  #x = 0
  #y = 0
  #z = 0
  /**
   * The quaternion these angles are still to be read from (follow), or null. A node that turns by its
   * quaternion - rotateY each frame, an animation, a physics body - turns thousands of times for
   * each time anyone reads its angles: three atan2 a turn, for nothing. So they are worked out when
   * asked for.
   * @type {ArrayLike<number> | null}
   */
  #from = null

  /** Only XYZ is supported. */
  get order() { return 'XYZ' }

  /** @internal Called after any change. @type {(() => void) | null} */
  onChange = null

  /** @param {number} [x] @param {number} [y] @param {number} [z] */
  constructor(x = 0, y = 0, z = 0) {
    this.#x = x
    this.#y = y
    this.#z = z
  }

  get x() { if (this.#from) this.#read(); return this.#x }
  set x(v) { if (this.#from) this.#read(); this.#x = v; this.onChange?.() }
  get y() { if (this.#from) this.#read(); return this.#y }
  set y(v) { if (this.#from) this.#read(); this.#y = v; this.onChange?.() }
  get z() { if (this.#from) this.#read(); return this.#z }
  set z(v) { if (this.#from) this.#read(); this.#z = v; this.onChange?.() }

  /**
   * @internal These angles are now a quaternion's, whatever it holds when they are next asked for -
   * without firing onChange (how a node's rotation follows its quaternion).
   * @param {ArrayLike<number>} q
   */
  follow(q) { this.#from = q }

  #read() {
    const q = /** @type {ArrayLike<number>} */ (this.#from)
    this.#from = null
    this.setFromQuat(q)
  }

  /** @param {number} x @param {number} y @param {number} z @returns {this} */
  set(x, y, z) {
    this.#from = null
    this.#x = x
    this.#y = y
    this.#z = z
    this.onChange?.()
    return this
  }

  /** @param {Euler | ArrayLike<number> | { x: number, y: number, z: number }} e [x, y, z] or { x, y, z } @param {string} [owner] @returns {this} */
  copy(e, owner = 'Euler') {
    if (e instanceof Euler) return this.set(e.x, e.y, e.z)
    const o = /** @type {any} */ (e)
    // { x, y, z }, as a Vec3Input may be given
    if (o && typeof o === 'object' && !(o.length >= 3) && typeof o.x === 'number' && typeof o.y === 'number' && typeof o.z === 'number') return this.set(o.x, o.y, o.z)
    if (!o || typeof o !== 'object' || !(o.length >= 3)) fail(owner, `expected rotation angles [x, y, z] or { x, y, z } in radians, got ${describe(e)}`)
    return this.set(o[0], o[1], o[2])
  }

  /** @returns {Euler} */
  clone() {
    return new Euler(this.x, this.#y, this.#z)
  }

  /**
   * The XYZ angles of a quaternion, without firing onChange (used to sync from a node's quaternion).
   * @param {ArrayLike<number>} q
   * @returns {this}
   */
  setFromQuat(q) {
    this.#from = null
    const x = q[0], y = q[1], z = q[2], w = q[3]
    // elements of the rotation matrix the angles are read from
    const m11 = 1 - 2 * (y * y + z * z), m12 = 2 * (x * y - z * w), m13 = 2 * (x * z + y * w)
    const m22 = 1 - 2 * (x * x + z * z), m23 = 2 * (y * z - x * w)
    const m32 = 2 * (y * z + x * w), m33 = 1 - 2 * (x * x + y * y)
    // y from atan2 rather than asin(m13), which loses precision near 90 degrees (asin's slope runs away there);
    // the length by hand: Math.hypot is slow, and makes garbage each call (60 bytes a node a turn)
    this.#y = Math.atan2(m13, Math.sqrt(m11 * m11 + m12 * m12))
    if (Math.abs(m13) < 0.9999999) {
      this.#x = Math.atan2(-m23, m33)
      this.#z = Math.atan2(-m12, m11)
    } else {
      // gimbal lock: x and z rotate about the same axis
      this.#x = Math.atan2(m32, m22)
      this.#z = 0
    }
    return this
  }

  /** @returns {[number, number, number]} */
  toArray() {
    return [this.x, this.#y, this.#z]
  }

  toJSON() {
    return this.toArray()
  }

  *[Symbol.iterator]() {
    yield this.x
    yield this.#y
    yield this.#z
  }
}
