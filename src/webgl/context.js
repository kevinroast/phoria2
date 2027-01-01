// A WebGL 2 context and everything made on it - programs, buffers, textures, the extra passes -
// used by one renderer (its canvas's own context) or by many (one context shared by views that
// draw into it and copy the picture to their own canvas, so a dashboard of 30 tiles stays well
// under the browser's limit of about 16 live contexts).
import { fail } from '../validate.js'
import { lazy } from '../lazy.js'
import { onParts } from './parts.js'
import { Programs } from './programs.js'
import { Resources } from './resources.js'
import { TargetPool } from './targets.js'

/** @import { Passes } from './passes.js' */
/** @import { Picker } from './picking.js' */
/** @import { Bloom } from './bloom.js' */
/** @import { Effects } from './effects.js' */
/** @import { Ltc } from './ltc.js' */
/** @import { Caustics } from './caustics.js' */
/** @import { TextDrawer } from './text.js' */
/** @import { SplatDrawer } from './splat-gpu.js' */
/** @import { Scene } from '../scene/Scene.js' */

/**
 * A module of the renderer's loaded the first time it is wanted: what it is for (said when its code
 * can't load), its code, and how one is made on a context.
 * @template M, T
 * @param {string} feature @param {() => Promise<M>} code @param {(module: M, gpu: GLContext) => T} make
 */
const loaded = (feature, code, make) => ({ feature, code, make })

/**
 * The modules loaded on first use, each a field of the context once it is here (null till then). A
 * new one is a row here and its field.
 */
const MODULES = {
  passes: loaded('HDR environments, backgrounds, shadows and outlines', () => import('./passes.js'), ({ Passes }, c) => new Passes(c.gl, c.programs, c.resources, c.targets)),
  picker: loaded('GPU picking', () => import('./picking.js'), ({ Picker }, c) => new Picker(c.gl, c.programs, c.resources, () => c.splats)),
  bloom: loaded('bloom', () => import('./bloom.js'), ({ Bloom }, c) => new Bloom(c.gl, c.programs, c.targets)),
  effects: loaded('ambient occlusion, ground shadows and FXAA', () => import('./effects.js'), ({ Effects }, c) => new Effects(c.gl, c.programs, c.targets)),
  ltc: loaded('rect-area lights', () => import('./ltc.js'), ({ Ltc }, c) => new Ltc(c.gl)),
  caustics: loaded('caustics', () => import('./caustics.js'), ({ Caustics }, c) => new Caustics(c.gl, c.programs, c.resources, c.targets)),
  text: loaded('GPU labels', () => import('./text.js'), ({ TextDrawer }, c) => new TextDrawer(c.gl, c.programs)),
  splats: loaded('Gaussian splats', () => import('./splat-gpu.js'), ({ SplatDrawer }, c) => new SplatDrawer(c.gl, c.programs, () => { for (const user of c.users) user.onReady?.() })),
}
/** @typedef {keyof typeof MODULES} ModuleName */

/**
 * Each module's code, once any context has loaded it. A later context makes its module from this at
 * once, in the frame that first asks: an import() of code already on the page still answers a moment
 * later, and a frame drawn in that moment compiles programs without the module's part - a lit
 * program without shadows - that the next frame replaces.
 * @type {Map<string, any>}
 */
const CODE = new Map()

/** @internal For the tests: as if no context had loaded any module's code. */
export function forgetModules() {
  CODE.clear()
}

/** @typedef {{ onReady: (() => void) | null }} ContextUser */

/** @type {GLContext | null} */
let shared = null

// a lost context is asked for back at most this many times in this long (ms)
const RESTORES = 4
const RESTORE_WINDOW = 10000

export class GLContext {
  /** @type {HTMLCanvasElement | OffscreenCanvas} */ canvas
  /** @type {WebGL2RenderingContext} */ gl
  programs
  resources
  /** The render targets passes draw into, kept by name and size, freed when unused. @type {TargetPool} */
  targets
  /** HDR environments, panorama backgrounds and shadows - loaded the first time a frame has one. @type {Passes | null} */
  passes = null
  /** GPU picking - loaded the first time something is picked. @type {Picker | null} */
  picker = null
  /** Bloom - loaded the first time a renderer asks for it. @type {Bloom | null} */
  bloom = null
  /** Ambient occlusion, ground shadows and FXAA - loaded the first time a renderer asks for one. @type {Effects | null} */
  effects = null
  /** Rect-area lights' lookup tables - loaded the first time a frame has one. @type {Ltc | null} */
  ltc = null
  /** Caustics - loaded the first time a light asks for them. @type {Caustics | null} */
  caustics = null
  /** GPU labels' drawing - loaded the first time a frame has them. @type {TextDrawer | null} */
  text = null
  /** Gaussian splats' drawing - loaded the first time a frame has them. @type {SplatDrawer | null} */
  splats = null
  lost = false
  /** Counts frames across every renderer, so programs know when their per-frame uniforms are stale. */
  frame = 0
  /** @type {Set<ContextUser>} */ users = new Set()
  /** Shared by several renderers, each copying its picture out. */
  isShared
  #watchingCompiles = false
  // the extension that loses the context on purpose and asks for it back - kept from the start, as a
  // lost context gives out no extensions
  /** @type {WEBGL_lose_context | null} */ #lose
  // each module's loader - this context's own: a loader hands its code over once, and every context
  // makes a module of its own from the code
  #loaders = Object.fromEntries(Object.entries(MODULES).map(([name, m]) => [name, lazy(m.feature, /** @type {() => Promise<any>} */ (m.code))]))
  /** @type {() => void} */ #removeListeners

  /**
   * @param {HTMLCanvasElement | OffscreenCanvas} canvas
   * @param {{ antialias?: boolean, shared?: boolean }} [options]
   */
  constructor(canvas, { antialias = true, shared: isShared = false } = {}) {
    this.canvas = canvas
    this.isShared = isShared
    // a canvas let go of long enough ago that its context was freed (a moment ago, GLContext.of
    // takes the context up as it is)
    const before = released.get(canvas)
    if (before) released.delete(canvas)
    // a stencil buffer for section planes' caps
    const gl = canvas.getContext('webgl2', { antialias, alpha: true, premultipliedAlpha: true, stencil: true, powerPreference: 'high-performance' })
    if (!gl) fail('WebGLRenderer', 'WebGL 2 is not available in this browser or on this device')
    this.gl = /** @type {WebGL2RenderingContext} */ (gl)
    this.#lose = before?.lose ?? gl.getExtension('WEBGL_lose_context')
    this.programs = new Programs(this.gl)
    this.resources = new Resources(this.gl)
    this.targets = new TargetPool(this.gl)

    // a lost context (GPU reset, too many contexts) is restored by the browser; every GPU object
    // is then recreated from the CPU-side data, and every renderer drawn again
    const lost = (/** @type {Event} */ e) => {
      e.preventDefault()
      this.lost = true
      ask()
    }
    const restored = () => {
      this.lost = false
      this.programs.reset()
      this.resources.reset()
      this.targets.reset()
      for (const module of this.#loaded()) module.reset()
      for (const user of this.users) user.onReady?.()
    }
    // A context the browser took because there were too many (about 16 live at once, across every
    // page it still holds - those in its back/forward cache too) is never given back unless asked
    // for. So it is asked for, while the page is the one on show: when it is lost, when the page comes
    // back from that cache (its contexts stayed live while it was away, and the pages after it may
    // have pushed them out), and when a hidden tab is looked at again. Asking takes the oldest
    // context from some other canvas, which may ask in its turn - on one page of many frames, each
    // with a view, until the ones on show have theirs and those of pages put away don't. Only so
    // often, then: pages that between them show more than the browser allows must not take from
    // each other for ever.
    // Asked a task later: the loss itself is told (webglcontextlost) just after pageshow, and a
    // context can't be restored before its loss has been told and its default prevented
    let away = false, asking = false
    /** @type {number[]} */
    const asked = []
    const ask = () => {
      if (asking) return
      asking = true
      setTimeout(() => {
        asking = false
        if (away || globalThis.document?.visibilityState === 'hidden' || !gl.isContextLost()) return
        const now = Date.now()
        while (asked.length && now - asked[0] > RESTORE_WINDOW) asked.shift()
        if (asked.length >= RESTORES) return
        asked.push(now)
        this.#lose?.restoreContext()
      })
    }
    const shown = (/** @type {PageTransitionEvent} */ e) => {
      away = false
      if (e.persisted) ask()
    }
    const hidden = () => { away = true }
    const seen = () => ask()
    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', restored)
    globalThis.addEventListener?.('pageshow', /** @type {EventListener} */ (shown))
    globalThis.addEventListener?.('pagehide', hidden)
    globalThis.document?.addEventListener?.('visibilitychange', seen)
    // GLSL a material waited for has loaded (parts.js): every renderer draws it now
    const stopHearing = onParts(() => this.#ready())
    this.#removeListeners = () => {
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', restored)
      globalThis.removeEventListener?.('pageshow', /** @type {EventListener} */ (shown))
      globalThis.removeEventListener?.('pagehide', hidden)
      globalThis.document?.removeEventListener?.('visibilitychange', seen)
      stopHearing()
    }
    // a canvas let go of long enough ago that its context was lost asks for it back: drawing waits
    // until the browser restores it, then goes ahead as after any lost context
    if (before && gl.isContextLost()) {
      this.lost = true
      this.#lose?.restoreContext()
    }
  }

  /**
   * A canvas's own context: the one its last renderer let go of moments ago, taken up as it is - its
   * programs, buffers and modules kept (React's StrictMode mounts, disposes and mounts again in one
   * go) - or else a new one.
   * @param {HTMLCanvasElement | OffscreenCanvas} canvas
   * @param {{ antialias?: boolean }} [options]
   * @returns {GLContext}
   */
  static of(canvas, options) {
    const before = released.get(canvas)
    if (before?.context) {
      clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (before.timer))
      released.delete(canvas)
      return before.context
    }
    return new GLContext(canvas, options)
  }

  /** The page's shared context, made on first use. @returns {GLContext} */
  static shared() {
    if (!shared) {
      const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(1, 1)
      shared = new GLContext(canvas, { shared: true })
    }
    return shared
  }

  /**
   * Make the drawing buffer at least this big (a shared context draws each view into its corner).
   * It only grows, so views of different sizes don't reallocate it every frame.
   * @param {number} width @param {number} height
   */
  fit(width, height) {
    const c = this.canvas
    if (c.width >= width && c.height >= height) return
    // round up, so a canvas growing a pixel at a time doesn't reallocate each time
    c.width = Math.max(c.width, Math.ceil(width / 256) * 256)
    c.height = Math.max(c.height, Math.ceil(height / 256) * 256)
  }

  /**
   * The extra passes, once loaded; the first call that needs them starts loading them, and every
   * renderer on this context is told when they arrive.
   * @param {boolean} needed
   * @returns {Passes | null}
   */
  loadPasses(needed) {
    return needed ? this.#module('passes') : this.passes
  }

  /**
   * A module, once its code has loaded and it is made; the first call starts loading it, and every
   * renderer on this context is told when it arrives.
   * @template {ModuleName} K @param {K} name
   * @returns {this[K]}
   */
  #module(name) {
    const self = /** @type {any} */ (this)
    if (self[name]) return self[name]
    const make = /** @type {any} */ (MODULES[name]).make
    if (CODE.has(name)) return (self[name] = make(CODE.get(name), this))
    this.#loaders[name]((/** @type {any} */ code) => {
      CODE.set(name, code)
      // unless made meanwhile, from the code another context's load brought
      self[name] ??= make(code, this)
      this.#ready()
    })
    return self[name]
  }

  /** Every renderer on this context draws again - a module it was waiting for has arrived. */
  #ready() {
    for (const user of this.users) user.onReady?.()
  }

  /** The modules loaded so far, for resetting after a lost context and freeing at the end. */
  #loaded() {
    return Object.keys(MODULES).map((name) => /** @type {any} */ (this)[name]).filter((m) => m !== null)
  }

  /**
   * Programs are compiling in the background: tell every renderer on this context when they are
   * all done, so it draws again with them.
   */
  whenCompiled() {
    if (this.#watchingCompiles) return
    this.#watchingCompiles = true
    const check = () => {
      if (this.lost || !this.users.size) {
        this.#watchingCompiles = false
        return
      }
      if (this.programs.compiling) {
        setTimeout(check, 4)
        return
      }
      this.#watchingCompiles = false
      for (const user of this.users) user.onReady?.()
    }
    setTimeout(check, 4)
  }

  /**
   * GPU picking, once loaded; the first call starts loading it, and every renderer on this context
   * is told when it arrives.
   * @returns {Picker | null}
   */
  loadPicker() {
    return this.#module('picker')
  }

  /**
   * Bloom, once loaded; the first call starts loading it, and every renderer on this context is
   * told when it arrives.
   * @returns {Bloom | null}
   */
  loadBloom() {
    return this.#module('bloom')
  }

  /**
   * Ambient occlusion, ground shadows and FXAA, once loaded; the first call starts loading them, and
   * every renderer on this context is told when they arrive.
   * @returns {Effects | null}
   */
  loadEffects() {
    return this.#module('effects')
  }

  /**
   * Caustics, once loaded; the first call starts loading them, and every renderer on this context is
   * told when they arrive.
   * @returns {Caustics | null}
   */
  loadCaustics() {
    return this.#module('caustics')
  }

  /**
   * Rect-area lights' tables, once loaded; the first call starts loading them, and every renderer
   * on this context is told when they arrive (until then, rect-area lights are left out).
   * @returns {Ltc | null}
   */
  loadLtc() {
    return this.#module('ltc')
  }

  /**
   * GPU labels' drawing, once loaded; the first call starts loading it, and every renderer on this
   * context is told when it arrives (until then, GPU labels are left out).
   * @returns {TextDrawer | null}
   */
  loadText() {
    return this.#module('text')
  }

  /**
   * Gaussian splats' drawing, once loaded; the first call starts loading it, and every renderer on
   * this context is told when it arrives (until then, splats are left out).
   * @returns {SplatDrawer | null}
   */
  loadSplats() {
    return this.#module('splats')
  }

  /**
   * A renderer is done with this context. Its scene's GPU copies are freed unless another renderer
   * still draws them; the last user frees everything, losing the context on purpose so the
   * browser reclaims it. A canvas's own context is freed a moment later rather than at once: a new
   * renderer on the same canvas before then - React's StrictMode mounts, disposes and mounts again
   * in one go - takes it up as it is (GLContext.of), as a canvas only ever has the one context.
   * Letting go twice does nothing the second time - by then the canvas may be another renderer's.
   * @param {ContextUser} user
   * @param {Scene} [scene] what the renderer drew
   */
  release(user, scene) {
    if (!this.users.delete(user)) return
    if (scene) this.resources.release(user, scene)
    if (this.users.size) return
    if (this === shared) {
      shared = null
      this.#free()
      return
    }
    const canvas = this.canvas, lose = this.#lose
    released.set(canvas, { lose, context: this, timer: setTimeout(() => {
      released.set(canvas, { lose, context: null, timer: null })
      this.#free()
    }) })
  }

  /** Free everything, losing the context on purpose so the browser reclaims it. */
  #free() {
    this.programs.dispose()
    this.resources.reset()
    this.targets.dispose()
    for (const module of this.#loaded()) module.reset()
    this.#removeListeners()
    this.#lose?.loseContext()
  }
}

/**
 * Canvases whose last renderer let go of them: the context, until the timer frees it and loses it,
 * and the extension that does that (kept, as a lost context gives out no extensions to restore it with).
 * @type {WeakMap<object, { lose: WEBGL_lose_context | null, context: GLContext | null, timer: ReturnType<typeof setTimeout> | null }>}
 */
const released = new WeakMap()
