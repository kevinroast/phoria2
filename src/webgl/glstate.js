// The render state the scene's draws set - depth, culling, winding, blending, polygon offset
// - remembered, so a draw sends only what differs from the last. Two thousand meshes of one material
// each set the same depth mask, culling and offset; this sends them once. It knows only what went
// through it: the renderer calls reset() before each run of draws, after anything that sets state
// directly (passes, effects, the clip-cap stencil, picking) - and a lost context starts it again.
//
// The program in use and the vertex array bound are remembered for the whole context (Bound), not a
// run of draws: every pass asks for them through it, so it is exact - a shadow pass's five thousand
// casters of a dozen shapes ask for a dozen vertex arrays and a program or two, not five thousand each.

/**
 * What a context has in use - its program and its vertex array - so one is asked for only when it
 * isn't there already. Exact while every gl.useProgram and gl.bindVertexArray in the library goes
 * through here (test/draw-state.test.js reads the source for any that doesn't). One a context, shared
 * by everything that draws with it: boundOf().
 */
export class Bound {
  /** @type {WebGLProgram | null | undefined} undefined: not known */ #program
  /** @type {WebGLVertexArrayObject | null | undefined} undefined: not known */ #array
  /**
   * Every draw sent to the context since a renderer last zeroed it - at the start of its frame - and
   * the mesh triangles in them: the shadow maps', the depth pass's and the full-screen passes' too.
   * renderer.info's totals.
   */
  drawn = { calls: 0, triangles: 0 }

  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl
  }

  /** @param {WebGLProgram | null} program */
  useProgram(program) {
    if (program === this.#program) return
    this.gl.useProgram(program)
    this.#program = program
  }

  /** @param {WebGLVertexArrayObject | null} array */
  bindVertexArray(array) {
    if (array === this.#array) return
    this.gl.bindVertexArray(array)
    this.#array = array
  }

  /**
   * Forget what is in use, so the next of each is sent - when a frame begins (an app may have drawn
   * with the context itself) or a context comes back. Given a vertex array, forget only that, if it
   * is the one bound: it is about to be deleted, which unbinds it.
   * @param {WebGLVertexArrayObject | null} [array]
   */
  forget(array) {
    if (array !== undefined) {
      if (array === this.#array) this.#array = undefined
      return
    }
    this.#program = this.#array = undefined
  }
}

/** @type {WeakMap<WebGL2RenderingContext, Bound>} */
const BOUND = new WeakMap()

/** A context's record of what it has in use. @param {WebGL2RenderingContext} gl @returns {Bound} */
export function boundOf(gl) {
  let bound = BOUND.get(gl)
  if (!bound) BOUND.set(gl, bound = new Bound(gl))
  return bound
}

export class GLState {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl
    this.bound = boundOf(gl)
    this.reset()
  }

  /** Forget everything: the next of each call is sent. */
  reset() {
    /** @type {boolean | undefined} */ this.depthWrite = undefined
    /** @type {Map<number, boolean>} capabilities on or off */ this.caps = new Map()
    /** @type {number | undefined} */ this.cull = undefined
    /** @type {number | undefined} */ this.winding = undefined
    /** @type {number | undefined} */ this.blendSource = undefined
    /** @type {number | undefined} */ this.blendDest = undefined
    /** @type {number | undefined} */ this.offsetFactor = undefined
    /** @type {number | undefined} */ this.offsetUnits = undefined
    // not forgotten: whatever turns colour writes off turns them on again (alphaMask's users too)
    /** @type {boolean} */ this.alphaWrite = true
  }

  /** @param {WebGLProgram} program */
  useProgram(program) {
    this.bound.useProgram(program)
  }

  /** @param {boolean} on */
  depthMask(on) {
    if (on === this.depthWrite) return
    this.gl.depthMask(on)
    this.depthWrite = on
  }

  /** gl.enable or gl.disable. @param {number} cap @param {boolean} on */
  set(cap, on) {
    if (this.caps.get(cap) === on) return
    if (on) this.gl.enable(cap)
    else this.gl.disable(cap)
    this.caps.set(cap, on)
  }

  /** @param {number} face */
  cullFace(face) {
    if (face === this.cull) return
    this.gl.cullFace(face)
    this.cull = face
  }

  /** @param {number} winding */
  frontFace(winding) {
    if (winding === this.winding) return
    this.gl.frontFace(winding)
    this.winding = winding
  }

  /** @param {number} source @param {number} dest */
  blendFunc(source, dest) {
    if (source === this.blendSource && dest === this.blendDest) return
    this.gl.blendFunc(source, dest)
    this.blendSource = source
    this.blendDest = dest
  }

  /** Whether draws write the picture's alpha - its colour always. @param {boolean} on */
  alphaMask(on) {
    if (on === this.alphaWrite) return
    this.gl.colorMask(true, true, true, on)
    this.alphaWrite = on
  }

  /** @param {number} factor @param {number} units */
  polygonOffset(factor, units) {
    if (factor === this.offsetFactor && units === this.offsetUnits) return
    this.gl.polygonOffset(factor, units)
    this.offsetFactor = factor
    this.offsetUnits = units
  }
}
