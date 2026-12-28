// Shader programs, compiled on first use and cached by kind and feature defines. Compiling is the
// most of a first frame, so it runs in parallel where the browser can (KHR_parallel_shader_compile):
// programs are started without waiting, drawing skips the ones still compiling, and the renderer
// draws again when they are done. Nothing waits on a status check until a program is used.
import { shaderSource } from './shaders.js'
import { boundOf } from './glstate.js'

// textures a program can sample: WebGL 2 guarantees 16 units, and the last is kept for uploads and
// making targets (resources.js, TEXTURE15), so a draw's samplers never have it taken from under them
export const SAMPLER_UNITS = 15
/**
 * Whether a program over the device's texture units can be drawn with less: a lit mesh's, which the
 * renderer draws again without its extensions' maps, then without the frame's extras (selection.js
 * SHED). Any other program over them is a bug, thrown at once.
 * @param {string} key its kind, then its defines
 */
const sheddable = (key) => key.startsWith('mesh|')

/** @import { HookSource, ShaderKind } from './shaders.js' */

/**
 * @typedef {object} Program
 * @property {WebGLProgram} program
 * @property {string} key
 * @property {(name: string, value: any) => void} set set a uniform by name (ignored if the shader doesn't use it)
 * @property {(matrix: ArrayLike<number>) => void} model set its model matrix (uModel) - set at every draw, so
 *   found once, not by name each time
 * @property {(matrix: ArrayLike<number>) => void} normalMatrix set its normal matrix (uNormalMatrix), likewise
 * @property {number} frame the frame its per-frame uniforms were last set for
 * @property {number} run the run of draws its once-a-run uniforms were last set for - a pass's own
 *   count (a depth pass's light), where `frame` is the picture's
 * @property {boolean} highlighted its uHighlightIndex may be saying a draw is highlighted - true until
 *   the picture's first draw with it says none is, and after any draw that is
 * @property {boolean} ready compiled, linked and its uniforms found
 * @property {string} [failed] the compiler's log, for a program with a material's shader hooks that
 *   failed - those are reported and drawn without, rather than thrown
 * @property {boolean} [tooManyTextures] it samples more textures than the device has units for, the
 *   extensions' maps among them: drawn without those maps instead (WebGLRenderer)
 */

/**
 * @typedef {Program & { shaders: [WebGLShader, WebGLShader], sources: [string, string], hooked: boolean }} Building
 */

export class Programs {
  /** @type {Map<string, Program>} */ #cache = new Map()
  /** Compiling off the main thread is possible. */
  #parallel
  /** Full-screen passes have no attributes, but still want a vertex array of their own. @type {WebGLVertexArrayObject | null} */
  #empty = null

  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl
    /** The context's program in use and vertex array bound: asked for through it, by every pass. */
    this.bound = boundOf(gl)
    this.#parallel = !!gl.getExtension('KHR_parallel_shader_compile')
  }

  get count() {
    return this.#cache.size
  }

  /** soon() waits for a program, as ready() does: set for a frame that must be drawn whole. */
  wait = false
  /** How many times soon() has had nothing ready to give: a frame, or a pick, reads how far it rose. */
  pending = 0

  /** Programs started but not finished compiling. */
  get compiling() {
    let n = 0
    for (const p of this.#cache.values()) if (!p.ready && !this.isReady(p)) n++
    return n
  }

  /**
   * A program, started compiling on first ask. It may not be ready yet - check isReady() before
   * drawing with it, or use ready() to wait.
   * @param {ShaderKind | string} kind a drawable kind, or a pass's name when it brings its sources
   * @param {string[]} defines
   * @param {[string, string]} [sources] a pass's vertex and fragment shaders
   * @param {HookSource | null} [hooks] a material's shader hooks, spliced in (its id is in the defines)
   * @returns {Program}
   */
  get(kind, defines, sources, hooks = null) {
    const key = `${kind}|${defines.join(',')}`
    let p = this.#cache.get(key)
    if (!p) {
      p = this.#start(key, shaderSource(sources ?? /** @type {ShaderKind} */ (kind), defines, hooks), !!hooks)
      this.#cache.set(key, p)
    }
    return p
  }

  /**
   * A program, waiting for it to finish compiling if it hasn't - for passes and picking, which
   * need their programs now.
   * @param {ShaderKind | string} kind @param {string[]} defines @param {[string, string]} [sources]
   * @param {HookSource | null} [hooks]
   * @returns {Program}
   */
  ready(kind, defines, sources, hooks = null) {
    const p = this.get(kind, defines, sources, hooks)
    if (!p.ready) this.#finish(/** @type {Building} */ (p))
    return p
  }

  /**
   * A program if it has finished compiling, else null - for a pass that draws many things, each with
   * a program of its own: what isn't ready is left out of this frame, counted in `pending`, and drawn
   * once it is, so a shape met for the first time doesn't hold the page up while it compiles. With
   * `wait` set - a picture that must be whole - it waits instead, as ready() does.
   * @param {ShaderKind | string} kind @param {string[]} defines @param {[string, string]} [sources]
   * @param {HookSource | null} [hooks]
   * @returns {Program | null}
   */
  soon(kind, defines, sources, hooks = null) {
    const p = this.get(kind, defines, sources, hooks)
    if (p.ready || this.isReady(p)) return p
    if (this.wait) {
      this.#finish(/** @type {Building} */ (p))
      return p
    }
    this.pending++
    return null
  }

  /**
   * Has it finished compiling? Asks without waiting, and finishes it (finding its uniforms) once
   * it has.
   * @param {Program} p
   * @returns {boolean}
   */
  isReady(p) {
    if (p.ready) return true
    if (this.#parallel && !this.gl.getProgramParameter(p.program, 0x91b1 /* COMPLETION_STATUS_KHR */)) return false
    this.#finish(/** @type {Building} */ (p))
    return true
  }

  /** Forget every program - after a lost context, when they are already gone. */
  reset() {
    this.#cache.clear()
    // and what the texture units held: a restored context starts with nothing bound
    forgetBindings(this.gl)
    this.bound.forget()
    this.#empty = null
    // a lost context drops its extensions: ask again, which turns it back on (or finds it gone)
    this.#parallel = !!this.gl.getExtension('KHR_parallel_shader_compile')
  }

  /**
   * Draw one triangle over the whole target with the program in use - a full-screen pass, its corners
   * made in the vertex shader from the vertex index. Depth, culling and blending are the pass's own -
   * set by fullscreenPasses.
   */
  drawFullscreen() {
    this.drawEmpty(this.gl.TRIANGLES, 3)
  }

  /**
   * Draw this many vertices of nothing - the program in use makes each from its index: a full-screen
   * triangle, a square laid on the ground, a grid of caustic splats. One empty vertex array for all.
   * @param {number} mode gl.TRIANGLES, gl.TRIANGLE_STRIP... @param {number} count
   */
  drawEmpty(mode, count) {
    const gl = this.gl
    this.#empty ??= gl.createVertexArray()
    this.bound.bindVertexArray(this.#empty)
    gl.drawArrays(mode, 0, count)
    this.bound.drawn.calls++
  }

  /**
   * Run full-screen passes: `draw` binds its targets and draws (drawFullscreen), with no depth test
   * or writes, no culling and no blending - unless it turns blending on. After, the state the scene's
   * drawing expects again: depth tested and written, no blending, no vertex array bound.
   * @param {() => void} draw
   */
  fullscreenPasses(draw) {
    const gl = this.gl
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.BLEND)
    gl.depthMask(false)
    draw()
    gl.disable(gl.BLEND)
    gl.depthMask(true)
    gl.enable(gl.DEPTH_TEST)
    this.bound.bindVertexArray(null)
  }

  dispose() {
    for (const p of this.#cache.values()) this.gl.deleteProgram(p.program)
    this.#cache.clear()
    if (this.#empty) {
      this.bound.forget(this.#empty)
      this.gl.deleteVertexArray(this.#empty)
    }
    this.#empty = null
  }

  /**
   * Start compiling and linking, without asking how it went - that would wait for it.
   * @param {string} key @param {[string, string]} sources @param {boolean} [hooked] has a material's own code
   * @returns {Program}
   */
  #start(key, sources, hooked = false) {
    const gl = this.gl
    const shader = (type, source) => {
      const s = /** @type {WebGLShader} */ (gl.createShader(type))
      gl.shaderSource(s, source)
      gl.compileShader(s)
      return s
    }
    const program = /** @type {WebGLProgram} */ (gl.createProgram())
    const vs = shader(gl.VERTEX_SHADER, sources[0])
    const fs = shader(gl.FRAGMENT_SHADER, sources[1])
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    /** @type {Building} */
    const p = { program, key, frame: -1, run: -1, highlighted: true, ready: false, set() {}, model: NOTHING, normalMatrix: NOTHING, shaders: [vs, fs], sources, hooked }
    // without parallel compiling there is nothing to gain by waiting until it's used
    if (!this.#parallel) this.#finish(p)
    return p
  }

  /** Check how compiling went - throwing the log if it failed - and find the uniforms. @param {Building} p */
  #finish(p) {
    const gl = this.gl
    const { program, key, shaders, sources } = p
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      const compiled = shaders.every((s) => gl.getShaderParameter(s, gl.COMPILE_STATUS))
      // compiled, but too much for the device to link - a lit mesh sampling more textures than it has
      // units: drawn with less (WebGLRenderer), not a bug - and not its hooks' fault, when it has hooks
      if (compiled && sheddable(key)) {
        p.failed = gl.getProgramInfoLog(program) || 'failed to link'
        p.tooManyTextures = true
        p.ready = true
        return
      }
      // a material's own code failing is its problem, not the frame's: kept to be reported
      if (p.hooked) {
        p.failed = shaders.map((s) => gl.getShaderParameter(s, gl.COMPILE_STATUS) ? '' : gl.getShaderInfoLog(s) ?? '').join('\n') || (gl.getProgramInfoLog(program) ?? 'failed to link')
        p.ready = true
        return
      }
      // the shader that failed says why, with its source numbered to match the log
      shaders.forEach((s, i) => {
        if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return
        throw new Error(`phoria2: ${i ? 'fragment' : 'vertex'} shader '${key}' failed to compile:\n${gl.getShaderInfoLog(s)}\n${numbered(sources[i])}`)
      })
      throw new Error(`phoria2: shader program '${key}' failed to link: ${gl.getProgramInfoLog(program)}`)
    }
    for (const s of shaders) gl.deleteShader(s)

    // every active uniform, with a setter for its type; arrays are set from flat typed arrays, and
    // each sampler gets a texture unit of its own
    /** @type {Map<string, (value: any) => void>} */
    const setters = new Map()
    const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS)
    let unit = 0
    for (let i = 0; i < n; i++) {
      const info = /** @type {WebGLActiveInfo} */ (gl.getActiveUniform(program, i))
      const name = info.name.replace(/\[0\]$/, '')
      const loc = gl.getUniformLocation(program, info.name)
      const target = samplerTarget(gl, info.type)
      if (target && info.size > 1) throw new Error(`phoria2: shader '${key}' has an array of samplers ('${name}'), which nothing binds`)
      // a uniform that differs at every draw (EVERY_DRAW) is sent as it is: remembering it would compare
      // and copy for nothing
      const setter = target ? bindTo(gl, target, loc, unit++) : EVERY_DRAW.has(name) ? sendFor(gl, info.type, loc) : setterFor(gl, info.type, loc, info.size)
      if (!setter) throw new Error(`phoria2: shader '${key}' has uniform '${name}' of a type nothing sets (0x${info.type.toString(16)})`)
      setters.set(name, setter)
    }
    // more textures than the device has units: a material's own (its hooks') is reported and drawn
    // without them, as a hook that doesn't compile is; one of phoria2's own is a bug, said at once
    if (unit > SAMPLER_UNITS) {
      const why = `shader '${key}' samples ${unit} textures, more than the ${SAMPLER_UNITS} a draw can have`
      if (sheddable(key)) {
        // a lit mesh's maps and the frame's shadows, glass and occlusion, more than a draw has: drawn
        // with less (WebGLRenderer) - and, with nothing left to leave out, its hooks blamed
        p.failed = p.hooked ? `${why} - give its hooks fewer texture uniforms` : why
        p.tooManyTextures = true
      } else if (!p.hooked) throw new Error(`phoria2: ${why}`)
      else p.failed = `${why} - give its hooks fewer texture uniforms`
    }
    p.set = (name, value) => setters.get(name)?.(value)
    p.model = setters.get('uModel') ?? NOTHING
    p.normalMatrix = setters.get('uNormalMatrix') ?? NOTHING
    p.ready = true
  }
}

/**
 * Uniforms that differ at every draw - where a thing is: sent without being remembered. Any other
 * uniform is compared with what its program was last sent, which for these would be 16 numbers compared
 * and 16 copied at every draw - thousands of times a frame - only to send them all the same.
 */
const EVERY_DRAW = new Set(['uModel'])

/** A setter for a uniform a shader doesn't have. */
const NOTHING = () => {}

/**
 * A setter for a uniform of a type that isn't a sampler, or null for a type nothing sets. A single
 * number sets a scalar; an array or typed array sets a vector, a matrix, or an array of them. A
 * uniform keeps its value in its program, so the setter remembers what it last sent and sends only a
 * change - most of a draw's uniforms (a material's colour, surface and the rest) are what the last
 * draw with the program sent.
 * @param {WebGL2RenderingContext} gl @param {number} type @param {WebGLUniformLocation | null} loc
 * @param {number} [count] how many of them the uniform is - more than 1 for an array
 * @returns {((value: any) => void) | null}
 */
function setterFor(gl, type, loc, count = 1) {
  const send = sendFor(gl, type, loc)
  if (!send) return null
  if (type === gl.FLOAT_MAT2 || type === gl.FLOAT_MAT3 || type === gl.FLOAT_MAT4) return matrixSetter(send, type === gl.FLOAT_MAT4 ? 16 : type === gl.FLOAT_MAT3 ? 9 : 4)
  const parts = vectorParts(gl, type)
  if (parts) return vectorSetter(send, parts * count)
  /** @type {Float64Array | null} */
  let last = null
  // a number last sent is kept in an array of its own: kept in a variable, each new one is made anew
  const number = new Float64Array(1)
  let numbered = false
  return (v) => {
    if (typeof v === 'number' || typeof v === 'boolean') {
      if (numbered && +v === number[0]) return
      number[0] = +v
      numbered = true
      last = null
    } else if (v != null) {
      numbered = false
      const n = v.length
      if (last instanceof Float64Array && last.length === n) {
        let same = true
        for (let i = 0; i < n; i++) {
          if (last[i] !== v[i]) {
            same = false
            break
          }
        }
        if (same) return
        last.set(v)
      } else last = Float64Array.from(v)
    } else {
      last = null
      numbered = false
    }
    send(v)
  }
}

/**
 * How many numbers a vector type holds, or 0 for a type that isn't one.
 * @param {WebGL2RenderingContext} gl @param {number} type
 */
function vectorParts(gl, type) {
  switch (type) {
    case gl.FLOAT_VEC2: case gl.INT_VEC2: case gl.BOOL_VEC2: case gl.UNSIGNED_INT_VEC2: return 2
    case gl.FLOAT_VEC3: case gl.INT_VEC3: case gl.BOOL_VEC3: case gl.UNSIGNED_INT_VEC3: return 3
    case gl.FLOAT_VEC4: case gl.INT_VEC4: case gl.BOOL_VEC4: case gl.UNSIGNED_INT_VEC4: return 4
    default: return 0
  }
}

/**
 * A vector's setter (or an array of vectors'): as setterFor's, in a function of its own, for the
 * reason matrixSetter is. A material's colour is a vector, and differs at every draw of a scene with
 * a material a mesh: compared in the function every scalar shares, its numbers were read the slow way -
 * 125 bytes of garbage a draw. And a function of its own is not enough: what it is given is a Color,
 * a Vec3, a Vec2, a plain array or a Float32Array - more kinds than an engine keeps a fast read for,
 * and read the slow way each number of a typed array is made anew. So the value is copied whole into
 * an array of this setter's own (set() reads any of them without that), and that is what is compared.
 * 64-bit numbers, as a plain array gives them, so [0.1, 0.2, 0.3] sent twice is sent once.
 * @param {(value: any) => void} send @param {number} size how many numbers
 * @returns {(value: any) => void}
 */
function vectorSetter(send, size) {
  const last = new Float64Array(size), next = new Float64Array(size)
  let sent = false
  return (v) => {
    // something of another length is sent every time
    if (v == null || v.length !== size) {
      sent = false
      return void send(v)
    }
    next.set(v)
    if (sent) {
      let same = true
      for (let i = 0; i < size; i++) {
        if (last[i] !== next[i]) {
          same = false
          break
        }
      }
      if (same) return
    }
    sent = true
    last.set(next)
    send(v)
  }
}

/**
 * A matrix's setter: as setterFor's, in a function of its own. A normal matrix is compared at every
 * draw, and there the comparison shared with every other uniform - numbers, arrays, colours, vectors,
 * each a different kind of value - read its numbers the slow way, making garbage of each: a hundred
 * bytes a draw. Here both sides are 32-bit floats, read as they are.
 * @param {(value: any) => void} send @param {number} size how many numbers
 * @returns {(value: any) => void}
 */
function matrixSetter(send, size) {
  const last = new Float32Array(size)
  let sent = false
  return (v) => {
    if (sent && v.length === size) {
      let same = true
      for (let i = 0; i < size; i++) {
        if (last[i] !== v[i]) {
          same = false
          break
        }
      }
      if (same) return
    }
    // an array of matrices, or something not a matrix, is sent every time
    sent = v.length === size
    if (sent) last.set(v)
    send(v)
  }
}

/**
 * The GL call that sends a uniform of a type, or null for a type nothing sets.
 * @param {WebGL2RenderingContext} gl @param {number} type @param {WebGLUniformLocation | null} loc
 * @returns {((value: any) => void) | null}
 */
function sendFor(gl, type, loc) {
  switch (type) {
    case gl.FLOAT: return (v) => typeof v === 'number' ? gl.uniform1f(loc, v) : gl.uniform1fv(loc, v)
    case gl.FLOAT_VEC2: return (v) => gl.uniform2fv(loc, v)
    case gl.FLOAT_VEC3: return (v) => gl.uniform3fv(loc, v)
    case gl.FLOAT_VEC4: return (v) => gl.uniform4fv(loc, v)
    case gl.INT:
    case gl.BOOL: return (v) => typeof v === 'number' || typeof v === 'boolean' ? gl.uniform1i(loc, +v) : gl.uniform1iv(loc, v)
    case gl.INT_VEC2:
    case gl.BOOL_VEC2: return (v) => gl.uniform2iv(loc, v)
    case gl.INT_VEC3:
    case gl.BOOL_VEC3: return (v) => gl.uniform3iv(loc, v)
    case gl.INT_VEC4:
    case gl.BOOL_VEC4: return (v) => gl.uniform4iv(loc, v)
    case gl.UNSIGNED_INT: return (v) => typeof v === 'number' ? gl.uniform1ui(loc, v) : gl.uniform1uiv(loc, v)
    case gl.UNSIGNED_INT_VEC2: return (v) => gl.uniform2uiv(loc, v)
    case gl.UNSIGNED_INT_VEC3: return (v) => gl.uniform3uiv(loc, v)
    case gl.UNSIGNED_INT_VEC4: return (v) => gl.uniform4uiv(loc, v)
    case gl.FLOAT_MAT2: return (v) => gl.uniformMatrix2fv(loc, false, v)
    case gl.FLOAT_MAT3: return (v) => gl.uniformMatrix3fv(loc, false, v)
    case gl.FLOAT_MAT4: return (v) => gl.uniformMatrix4fv(loc, false, v)
    default: return null
  }
}

/**
 * The texture target a sampler type reads, or null when the type isn't a sampler.
 * @param {WebGL2RenderingContext} gl @param {number} type
 * @returns {number | null}
 */
function samplerTarget(gl, type) {
  switch (type) {
    case gl.SAMPLER_2D:
    case gl.SAMPLER_2D_SHADOW:
    case gl.INT_SAMPLER_2D:
    case gl.UNSIGNED_INT_SAMPLER_2D: return gl.TEXTURE_2D
    case gl.SAMPLER_CUBE:
    case gl.SAMPLER_CUBE_SHADOW:
    case gl.INT_SAMPLER_CUBE:
    case gl.UNSIGNED_INT_SAMPLER_CUBE: return gl.TEXTURE_CUBE_MAP
    case gl.SAMPLER_3D:
    case gl.INT_SAMPLER_3D:
    case gl.UNSIGNED_INT_SAMPLER_3D: return gl.TEXTURE_3D
    case gl.SAMPLER_2D_ARRAY:
    case gl.SAMPLER_2D_ARRAY_SHADOW:
    case gl.INT_SAMPLER_2D_ARRAY:
    case gl.UNSIGNED_INT_SAMPLER_2D_ARRAY: return gl.TEXTURE_2D_ARRAY
    default: return null
  }
}

/**
 * What each context's texture units hold - the texture on each target, and the sampler object -
 * so a draw binds only what isn't there already. Exact while every bind to units 0-14 goes through
 * bindTo(); everything else binds on unit 15 (SAMPLER_UNITS). Keyed by unit and target, as GL keeps
 * a texture per target on each unit.
 * @typedef {{ textures: Map<number, unknown>, samplers: unknown[] }} Bindings
 * @type {WeakMap<WebGL2RenderingContext, Bindings>}
 */
const bindings = new WeakMap()

/** Forget what a context's units hold - a restored context has nothing bound. @param {WebGL2RenderingContext} gl */
export function forgetBindings(gl) {
  bindings.delete(gl)
}

/**
 * A sampler's setter: binds the texture to the sampler's own unit, on its target - or, given
 * { texture, sampler }, with a sampler object of its own, to read the texture another way than its
 * own settings say (a shadow map's depths, say, beside the comparisons its texture is set up for).
 * Only what changed is bound; the sampler's unit is set the first time, its program in use - a
 * uniform keeps its value in its program.
 * @param {WebGL2RenderingContext} gl @param {number} target @param {WebGLUniformLocation | null} loc @param {number} unit
 * @returns {(value: WebGLTexture | { texture: WebGLTexture, sampler: WebGLSampler }) => void}
 */
function bindTo(gl, target, loc, unit) {
  let assigned = false
  const slot = unit * 0x10000 + target
  return (value) => {
    if (!assigned) {
      gl.uniform1i(loc, unit)
      assigned = true
    }
    const paired = /** @type {any} */ (value)?.sampler ? /** @type {{ texture: WebGLTexture, sampler: WebGLSampler }} */ (value) : null
    const texture = paired ? paired.texture : value, sampler = paired ? paired.sampler : null
    let held = bindings.get(gl)
    if (!held) bindings.set(gl, held = { textures: new Map(), samplers: [] })
    if (held.textures.get(slot) !== texture || !held.textures.has(slot)) {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(target, /** @type {WebGLTexture} */ (texture))
      held.textures.set(slot, texture)
    }
    // a plain texture after a paired one unbinds the sampler object, or it would go on reading the
    // new texture its own way
    if (held.samplers[unit] !== sampler) {
      gl.bindSampler(unit, /** @type {WebGLSampler | null} */ (sampler))
      held.samplers[unit] = sampler
    }
  }
}

/** @param {string} source */
const numbered = (source) => source.split('\n').map((line, i) => `${String(i + 1).padStart(4)}  ${line}`).join('\n')
