import { collect, holdFrame, toScreen, zoomedOut } from './frame.js'
import { labelSlot } from './labelSlot.js'
import { DRAG_START, OrbitControl } from './OrbitControl.js'
import { cameraPreset, fitPoints, framingScale, presetDirection } from './presets.js'
import { EASES } from './ease.js'
import { Raycaster } from './Raycaster.js'
import { pickArea } from './area.js'
import { ChangeWatch } from './watch.js'
import { REVEAL, defaultSamples, lightSample, sampleFrame } from './refine.js'
import { Box3 } from './value/Box3.js'
import { Color } from './value/Color.js'
import { Vec3 } from './value/Vec3.js'
import { Mat4 } from './value/Mat4.js'
import { Scene } from './scene/Scene.js'
import { Camera, PerspectiveCamera } from './scene/cameras.js'
import { DirectionalLight, HemisphereLight } from './scene/lights.js'
import { WebGLRenderer } from './webgl/WebGLRenderer.js'
import { checkOneOf, checkOptions, checkRange, describe, fail, warnOnce } from './validate.js'
import { lazy, loadsInFlight } from './lazy.js'
import { isInstanced } from './scene/kinds.js'

/** @import { OrbitOptions } from './OrbitControl.js' */
/** @import { CameraPreset, FramingKeep } from './presets.js' */
/** @import { Hit } from './Raycaster.js' */
/** @import { FrameDescription, FrameHighlight } from './frame.js' */
/** @import { Texture, TextureOptions } from './material/Texture.js' */
/** @import { LabelStats } from './labels.js' */

// HTML labels and overlays (labels.js, with labelLayout.js) are loaded the first time a view has a
// label or an overlay to show - a scene with none never carries them (phoria2/charts brings them up
// front). Once loaded the code is kept in labelSlot.js, and any view makes its layer straight away;
// the views that asked while it was loading are drawn again when it arrives.
const loadLabels = lazy('labels', () => import('./labels.js'))
/** Views that asked for labels while their code was still loading. @type {Set<View>} */
const waitingForLabels = new Set()
// GPU labels (render: 'gpu' - text/labels.js, with the glyph atlas) likewise, the first time a view has one
const loadGpuLabels = lazy('GPU labels', () => import('./text/labels.js'))
/** @type {typeof import('./text/labels.js') | null} */
let gpuLabelCode = null
/** Views that asked for GPU labels while their code was still loading. @type {Set<View>} */
const waitingForGpuLabels = new Set()
// Text's layout (text/world.js) likewise, the first time a frame has a Text: views drawn again once it's in
const loadWorldText = lazy('Text', () => import('./text/world.js'))
/** @type {Set<View>} */
const waitingForText = new Set()
const wakeText = () => {
  for (const view of waitingForText) view.invalidate()
  waitingForText.clear()
}
/** @import { ImageOptions } from './snapshot.js' */
/** @import { Tooltip, TooltipContent } from './tooltip.js' */
/** @import { ToneMapping, BloomOptions, AmbientOcclusionOptions, GroundShadowOptions } from './webgl/WebGLRenderer.js' */
/** @import { CameraLens, PerspectiveCameraOptions } from './scene/cameras.js' */
/** @import { ColorInput, Vec3Input } from './types.js' */
/** @import { Node } from './scene/Node.js' */
/** @import { Keyboard, KeyboardOptions } from './keyboard.js' */
/** @import { DebugDraw, DebugOptions } from './debug.js' */

/**
 * @typedef {'auto' | 'always' | 'manual'} RenderMode
 * auto: draw when something visible changed (checked cheaply each frame); always: every frame;
 * manual: only when view.render() or view.invalidate() is called.
 */

/**
 * @typedef {object} ViewOptions
 * @property {HTMLCanvasElement | string} [canvas] element or CSS selector; default: a new canvas filling the window
 * @property {Scene} [scene] default: a new Scene (from a description: create({ type: 'scene', ... }))
 * @property {Camera | CameraPreset | PerspectiveCameraOptions} [camera] a camera, a preset
 *   ('perspective', 'isometric', 'top', 'front', 'side' - fitted to the scene on the first frame), or
 *   PerspectiveCamera options. Default: 'perspective' - a three-quarter view from the front right
 *   and above, fitted to the scene
 * @property {boolean | OrbitOptions} [orbit] mouse/touch camera control (default false)
 * @property {ColorInput | Texture | TextureOptions | null} [background] shortcut for scene.background: a colour or a panorama
 * @property {RenderMode} [renderMode] when to draw (default 'auto': only when something changed, so a still view
 *   costs nothing). 'always' draws every frame without that check - a little faster for scenes that move every
 *   frame, at the cost of the idle saving and refine. 'manual' only when asked: view.render(), or view.invalidate()
 *   for the next frame
 * @property {FramingKeep | { keep?: FramingKeep, aspect?: number }} [framing] what stays in view when the canvas
 *   changes shape: 'height' (default - the width varies), 'width', or 'both' (nothing framed is ever cut off); or
 *   { keep, aspect }, where aspect is the width / height the camera was set up for (default: the canvas's shape
 *   when the camera was set or framed)
 * @property {ColorInput | null} [highlight] tint whatever is under the pointer with this colour (default none)
 * @property {boolean} [labels] show the scene's labels and overlays (default true). false for a second view of a
 *   scene another view shows - a minimap, an inset: an HTML label is one element, and sits over one canvas
 * @property {(hit: Hit) => TooltipContent} [tooltip] what to show for the thing under the pointer - see tooltip()
 * @property {number} [pixelRatio] default min(devicePixelRatio, 2)
 * @property {boolean} [antialias] (default true)
 * @property {boolean} [outlineAntialias] soft-edged outlines with round corners (default: as antialias); change it
 *   any time with view.renderer.outlineAntialias
 * @property {'auto' | 'own' | 'shared'} [context] which WebGL context draws it: 'own' gives the canvas one of
 *   its own; 'shared' draws with the page's one shared context and copies the picture over, so a page can hold
 *   any number of views (browsers allow about 16 live contexts). 'auto' (default): own for the first four
 *   views on a page, shared after that
 * @property {ToneMapping} [toneMapping] 'neutral' keeps colours true (default), 'aces' is filmic, 'none' clips
 * @property {number} [exposure] (default 1)
 * @property {boolean | BloomOptions} [bloom] glow round the bright parts of the picture - emissive materials,
 *   additive points and lines (default off). true for the defaults, or { strength, radius, threshold }
 * @property {boolean | AmbientOcclusionOptions} [ambientOcclusion] shading in the creases - ambient and
 *   environment light dimmed where surfaces close in (default off). true, or { strength, radius }
 * @property {boolean | GroundShadowOptions} [groundShadow] a soft shadow on the ground under the solids,
 *   with no light needed - the product viewer's floor shadow (default off). true, or
 *   { opacity, softness, height, y, size }
 * @property {boolean} [fxaa] smooth jagged edges with a pass over the finished picture (default off)
 * @property {boolean | RefineOptions} [refine] while nothing changes, keep drawing the scene and show
 *   the average: edges antialiased far past multisampling, and soft shadows exact - each sample's
 *   shadows drawn from a different point across the light. It shows once 16 samples are in, improves
 *   until `samples` (default 64; 32 on touch screens), then the GPU rests; any change starts it
 *   again. Needs float render targets (nearly every device); without them, the plain frame. Default off
 * @property {boolean} [autoLight] light a scene that has no lights, with one console note (default true)
 * @property {number} [update] draw at most every nth animation frame (default 1, every frame): a small second
 *   view - a minimap - needn't keep up with the screen. As a RenderTexture's `update: n`
 * @property {number} [maxDelta] longest frame step in seconds, so a background tab doesn't jump (default 0.1)
 * @property {'auto' | boolean} [reducedMotion] cut motion short, for people it makes unwell: frame() jumps rather
 *   than glides, auto-rotation holds, and charts change at once with their flows still. Default 'auto': as the
 *   system's setting (prefers-reduced-motion), followed as it changes
 * @property {boolean | KeyboardOptions} [keyboard] use without a pointer: the canvas joins the page's tab order, and
 *   the arrow keys step through what can be hovered or clicked - each with the hover tint, the tooltip and hover
 *   handlers - with Enter or Space to click and Escape to leave. A screen reader hears each one. { label: (hit) =>
 *   text } says what it hears (default: the tooltip's text, the data, or the name). Default false
 * @property {string | null} [description] what the view shows, for screen readers: the canvas's label. With keyboard
 *   on and no description, one is made from the scene (charts describe themselves)
 * @property {boolean | DebugOptions} [debug] pictures for checking a scene: lights, shadow cameras, bounds,
 *   normals, axes, the orbit target and a stats readout. true shows all but normals. Default false
 */

/**
 * @typedef {object} RefineOptions
 * @property {number} [samples] how many to average before resting (default 64; 32 on touch screens)
 */

/** @typedef {'click' | 'hover'} ViewEvent */
/** @typedef {(hit: Hit | null, event: PointerEvent | MouseEvent | null) => void} ViewHandler */

/** What View.prepare() can ready besides the scene as it is. @typedef {'dissolve' | 'outline' | 'silhouette'} PrepareAlso */
const PREPARE_ALSO = /** @type {PrepareAlso[]} */ (['dissolve', 'outline', 'silhouette'])
const OPTIONS = ['canvas', 'scene', 'camera', 'orbit', 'background', 'renderMode', 'framing', 'highlight', 'tooltip', 'pixelRatio',
  'antialias', 'outlineAntialias', 'context', 'toneMapping', 'exposure', 'bloom', 'ambientOcclusion', 'groundShadow', 'fxaa', 'refine', 'autoLight', 'maxDelta', 'reducedMotion',
  'keyboard', 'description', 'debug', 'labels', 'update']
/** A scene's driving view not having advanced it for this long (ms), another view of it takes over. */
const DRIVER_GONE_MS = 1000
// what debug: true shows - everything but normals, which bristle on a big model
/** @type {Required<DebugOptions>} */
const DEBUG_ALL = { lights: true, shadows: true, bounds: true, normals: false, axes: true, camera: true, stats: 'top-left' }
const DEBUG_OPTIONS = Object.keys(DEBUG_ALL)
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
const FRAMING_OPTIONS = ['keep', 'aspect']
const HINTS = {
  renderer: 'the View makes its renderer - read it from view.renderer',
  controls: "use orbit: true (or orbit options); the control is then view.controls",
  container: "use canvas: an element or selector (a full-window canvas is made when omitted)",
  onClick: "use view.on('click', (hit) => ...)",
  onHover: "use view.on('hover', (hit) => ...)",
  frameloop: "use renderMode: 'auto' | 'always' | 'manual'",
  keep: "use framing: { keep: 'width' | 'height' | 'both' }",
  fit: "use framing: { keep: 'both' } to keep everything framed in view as the canvas changes shape",
  aspect: "the canvas sets the aspect; framing: { aspect } says which shape the camera was set up for",
}
const EVENT_HINTS = {
  mouseover: 'hover', mouseenter: 'hover', mousemove: 'hover', pointermove: 'hover', pointerover: 'hover', pointerenter: 'hover',
  mouseleave: 'hover', pointerleave: 'hover', tap: 'click', pick: 'click', select: 'click', pointerdown: 'click', mousedown: 'click',
}
// how far the highlight colour is mixed in
const HIGHLIGHT_AMOUNT = 0.45
// what the keyboard's focus is tinted with when nothing says otherwise - focus must always show
const FOCUS_COLOR = Color.fromInput('#ffcc00')
// views that get a WebGL context of their own before 'auto' starts sharing one
const OWN_CONTEXTS = 4
// above this many things to test (instances, triangles, points, segments), picking goes to the
// GPU; below it, rays on the CPU are quicker than a GPU round trip
const GPU_PICKING = 5000
// under a pointer that hasn't moved, a scene in motion is picked on the GPU this often, not every
// frame: each pick is a pass and a read-back, and one a frame can hold frames back from the screen -
// a camera turned or panned by the keys judders, at a steady frame rate
const STILL_PICK_MS = 100
let ownContexts = 0

/**
 * The one object most apps touch: it owns the canvas, renderer, camera, controls, loop and pointer
 * interaction. It draws only when something changed, so an idle view costs almost nothing.
 *
 *     const view = new View({ canvas: '#c', orbit: true })
 *     const cube = view.scene.add(new Mesh({ geometry: box(2), material: { color: 'orange' } }))
 *     view.on('click', (hit) => console.log(hit?.node))
 *     view.start((dt) => cube.rotateY(0.6 * dt))
 */
export class View {
  /** The options it takes, and hints for names people reach for instead. */
  static OPTIONS = OPTIONS
  static HINTS = HINTS
  /** What framing: { ... } takes. */
  static FRAMING_OPTIONS = FRAMING_OPTIONS
  /** @type {HTMLCanvasElement} */ canvas
  /** @type {Scene} */ scene
  /** @type {Camera} */ #camera
  /** @type {WebGLRenderer} */ renderer
  /** @type {OrbitControl | null} */ controls = null
  /** Seconds the loop has run. */
  time = 0
  #autoLight = true
  /** Light the scene when it has none. Changing it draws again. */
  get autoLight() { return this.#autoLight }
  set autoLight(v) {
    if (!!v === this.#autoLight) return
    this.#autoLight = !!v
    this.#dirty = true
    this.#schedule()
  }
  maxDelta = 0.1
  /**
   * Does this view show the scene's labels and overlays? false for a second view of a scene another
   * view shows (a minimap, an inset): an HTML label is one element, and sits over one canvas.
   */
  labels = true
  #update = 1
  /** Animation frames since the loop last drew, for `update` - the first is drawn at once. */ #sinceDraw = Infinity

  /**
   * How often the loop draws: at most every nth animation frame - 1 (the default) every frame. For a
   * small second view that needn't keep up with the screen (a minimap at 6: ten pictures a second on
   * a 60Hz screen). Time, handlers, controls and hover go on every frame; render() draws at once.
   * @returns {number}
   */
  get update() { return this.#update }
  /** @param {number} n */
  set update(n) {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) fail('View', `'update' is how many animation frames apart it draws - a whole number, 1 or more, got ${describe(n)}`)
    this.#update = n
  }
  /** @type {RenderMode} */ #renderMode = 'auto'
  /**
   * When to draw. Changing it draws once in the new mode - which, for 'auto', takes the scene as it is
   * to watch for changes from, and for 'always' starts the loop.
   * @returns {RenderMode}
   */
  get renderMode() { return this.#renderMode }
  set renderMode(v) {
    const mode = checkOneOf('View', 'renderMode', v, ['auto', 'always', 'manual'])
    if (mode === this.#renderMode) return
    this.#renderMode = mode
    this.#dirty = true
    this.#schedule()
  }
  /**
   * @internal The last frame drawn - good until the next: that one takes its draw items over, leaving
   * this stale and empty (frame.js RECORDS). Whatever reads it later than that holds it (holdFrame).
   * @type {FrameDescription | null}
   */
  lastFrame = null

  /** @type {((dt: number, t: number) => void) | null} */ #onFrame = null
  // time runs from the start, so update handlers (transitions, particles) work without start()
  #running = true
  #disposed = false
  #ownContext = false
  #ownCanvas = false
  #rafId = 0
  #lastTime = 0
  /** When the frame being worked on began, for the stats corner; 0 outside a tick. */
  #tickStarted = 0
  /** The tick has just taken the scene's signature, and found it changed: the frame it draws needn't take it again. */
  #watchFresh = false
  /** The tick's scene update has just brought every world matrix up to date, and no handler has run since. */
  #worldFresh = false
  #dirty = true
  #onScreen = true
  #width = 0
  #height = 0
  #pixelRatio = 1
  /** While toImage() draws larger or smaller: how much, against the canvas's own buffer. */
  #imageFactor = 1
  /** While toImage({ labels: false }) draws: GPU labels left out of the picture, as HTML ones are. */
  #withoutLabels = false
  /** whenComplete(), while it is waited for: everyone who asks meanwhile shares it. @type {Promise<View> | null} */
  #completing = null
  /** The toImage() calls made, one after another: each draws the canvas at its own size. @type {Promise<unknown>} */
  #images = Promise.resolve()
  #explicitPixelRatio = false
  #autoFrame = false
  // where a preset camera started, so fitting it on the first frame never undoes the app's own move
  /** @type {number[] | null} */ #autoFrameFrom = null
  // framing kept as the canvas changes shape: what to keep, the shape it was set for, and the
  // scale applied so far, so further changes stay relative (zooming by hand still works)
  /** @type {FramingKeep} */ #keep = 'height'
  #designed = 0
  #applied = 1
  #watch = new ChangeWatch()
  /** @type {(() => void)[]} */ #cleanup = []
  /** The label layer, made on the first frame with a label or an overlay once the labels' code has loaded. @type {import('./labels.js').LabelLayer | null} */
  #labels = null
  /** @type {LabelStats | null} */ #labelStats = null
  /** GPU labels, made on the first frame with one once their code has loaded. @type {import('./text/labels.js').GpuLabels | null} */
  #gpuLabels = null
  /** What the GPU draws for the labels, as last laid out - drawn on refine samples too. @type {import('./webgl/text.js').TextBatch | null} */
  #text = null
  // pointer interaction
  /** @type {{ click: Set<ViewHandler>, hover: Set<ViewHandler> }} */ #handlers = { click: new Set(), hover: new Set() }
  // the tooltip's code loads when first asked for, so apps without one don't carry it
  /** @type {Tooltip | null} */ #tooltip = null
  /** @type {((hit: Hit) => TooltipContent) | null} */ #tooltipContent = null
  #tooltipClass = ''
  /** @type {Color | null} */ #highlight = null
  /** @type {'auto' | boolean} */ #motion = 'auto'
  // keyboard use: its code loads when asked for; the thing it has stepped to shows as hovered
  /** @type {Keyboard | null} */ #keyboard = null
  /** @type {Hit | null} */ #keyFocus = null
  /** @type {string | null} */ #description = null
  // debug drawing: its code loads when turned on; the helpers are added to each frame, then taken out
  /** @type {Required<DebugOptions> | null} */ #debug = null
  /** @type {DebugDraw | null} */ #debugDraw = null
  // refining a still view: its settings, and how many samples the average holds since the last change
  /** @type {Required<RefineOptions> | null} */ #refine = null
  #samples = 0
  // the code of the tooltip, keyboard use and debug drawing, each loaded the first time it is wanted
  #load = {
    tooltip: lazy('tooltips', () => import('./tooltip.js')),
    keyboard: lazy('keyboard use', () => import('./keyboard.js')),
    debug: lazy('debug drawing', () => import('./debug.js')),
  }
  #drawnAt = 0
  #frameMs = 0
  // the canvas had no role, so describing it gave it one - taken away again with the description
  #gaveRole = false
  // the system's prefers-reduced-motion, kept up to date
  #systemReduced = false
  /** @type {{ x: number, y: number, clientX: number, clientY: number, event: PointerEvent } | null} */ #pointer = null
  #pickPending = false
  // a frame was drawn under a pointer that hasn't moved: look under it again, when it is next due
  #stillPick = false
  // when the GPU last picked for hovering
  #gpuPickAt = -Infinity
  // a hover pick is out on the GPU
  #hoverBusy = false
  #dragging = false
  /**
   * A node being dragged: from the press, until the pointer lets go.
   * @type {{ drag: import('./scene/Node.js').Drag, id: number, x: number, y: number, press: import('./value/Ray.js').Ray, started: boolean } | null}
   */
  #drag = null
  /** The orbit's pointer handlers, once it has handed the pointer to the view. @type {ReturnType<OrbitControl['handOverPointer']> | null} */
  #orbitPointer = null
  /** The press in progress, and whether it has moved far enough to be a drag rather than a click. @type {{ id: number, x: number, y: number, moved: boolean } | null} */
  #press = null
  /** @type {Hit | null} */ #hovered = null
  /** The camera on its way to where frame() put it: from and to, and how far along. @type {Flight | null} */
  #flight = null
  /** A label the pointer is on, as a hit on what it labels - the canvas can't see the pointer there. @type {Hit | null} */
  #labelHover = null
  // used for scenes without lights; never added to the scene itself
  #autoSky = new HemisphereLight({ sky: '#ffffff', ground: '#444444', intensity: 0.5 })
  #autoSun = new DirectionalLight({ direction: [-0.5, -1, -0.6], intensity: 1.5 })
  #noted = false

  /** @param {ViewOptions} [options] */
  constructor(options = {}) {
    checkOptions('View', options, OPTIONS, HINTS)
    this.canvas = resolveCanvas(options.canvas)
    // a canvas the view made itself is removed from the page on dispose()
    this.#ownCanvas = options.canvas === undefined

    if (options.scene === undefined) this.scene = new Scene()
    else if (options.scene instanceof Scene) this.scene = options.scene
    else fail('View', `'scene' must be a Scene${options.scene && typeof options.scene === 'object' && 'type' in options.scene ? " - build one from a description with create({ type: 'scene', ... })" : `, got ${describe(options.scene)}`}`)
    if (options.background !== undefined) this.scene.background = options.background

    if (options.camera instanceof Camera) {
      this.#camera = options.camera
    } else if (typeof options.camera === 'string') {
      this.#camera = cameraPreset(options.camera)
      this.#autoFrame = true
    } else if (options.camera === undefined) {
      // a three-quarter view, fitted to whatever the scene holds on its first frame
      this.#camera = cameraPreset('perspective')
      this.#autoFrame = true
    } else {
      this.#camera = new PerspectiveCamera({ position: [0, 1.5, 6], target: [0, 0, 0], ...options.camera })
    }
    if (this.#autoFrame) this.#autoFrameFrom = cameraPlace(this.#camera)

    const context = options.context === undefined ? 'auto' : checkOneOf('View', 'context', options.context, ['auto', 'own', 'shared'])
    // the renderer checks these too; checked here, the error names the View
    if (options.exposure !== undefined) checkRange('View', 'exposure', options.exposure, 0)
    const shared = context === 'shared' || (context === 'auto' && ownContexts >= OWN_CONTEXTS)
    this.renderer = new WebGLRenderer({ canvas: this.canvas, shared, antialias: options.antialias, outlineAntialias: options.outlineAntialias, toneMapping: options.toneMapping, exposure: options.exposure, bloom: options.bloom,
      ambientOcclusion: options.ambientOcclusion, groundShadow: options.groundShadow, fxaa: options.fxaa })
    if (!shared) {
      this.#ownContext = true
      ownContexts++
    }
    // shadows and HDR environments load their code on first use, then want another frame
    this.renderer.onReady = () => {
      // the picking code may have just loaded, so look under the pointer again
      this.#pickPending = true
      this.invalidate()
    }
    if (options.autoLight !== undefined) this.autoLight = !!options.autoLight
    if (options.reducedMotion !== undefined) this.#setMotion(options.reducedMotion)
    if (options.maxDelta !== undefined) this.maxDelta = checkRange('View', 'maxDelta', options.maxDelta, 0, Infinity, { above: true })
    if (options.renderMode !== undefined) this.renderMode = options.renderMode
    if (options.update !== undefined) this.update = options.update
    if (options.pixelRatio !== undefined) {
      this.#pixelRatio = checkRange('View', 'pixelRatio', options.pixelRatio, 0, Infinity, { above: true })
      this.#explicitPixelRatio = true
    }
    if (options.orbit !== undefined && options.orbit !== false && options.orbit !== true &&
      (typeof options.orbit !== 'object' || Array.isArray(options.orbit) || options.orbit === null)) {
      fail('View', `'orbit' must be true, false or orbit options such as { autoRotate: true }, got ${describe(options.orbit)}`)
    }
    if (options.orbit) {
      const orbit = options.orbit === true ? {} : options.orbit
      // a plan view pans like a map unless told otherwise
      const mode = orbit.mode ?? (options.camera === 'top' ? 'map' : undefined)
      this.controls = new OrbitControl(this.camera, this.canvas, mode ? { ...orbit, mode } : orbit)
      // the view owns the pointer and gives the orbit the presses that aren't drags of a node
      this.#orbitPointer = this.controls.handOverPointer()
    }
    if (options.highlight !== undefined) this.#setHighlight(options.highlight)
    if (options.tooltip !== undefined) this.tooltip(options.tooltip)
    if (options.labels !== undefined) {
      if (typeof options.labels !== 'boolean') fail('View', `'labels' must be true or false, got ${describe(options.labels)}`)
      this.labels = options.labels
    }
    if (options.description !== undefined) this.description = options.description
    if (options.keyboard !== undefined && options.keyboard !== false) this.#loadKeyboard(options.keyboard)
    if (options.debug !== undefined) this.debug = options.debug
    if (options.refine !== undefined) this.#setRefine(options.refine)

    if (options.framing !== undefined) {
      // 'both' is short for { keep: 'both' }
      const f = typeof options.framing === 'string' ? { keep: options.framing } : options.framing
      checkOptions('View', f, FRAMING_OPTIONS, {}, 'framing')
      if (f.keep !== undefined) this.#keep = checkOneOf('View', 'framing.keep', f.keep, ['height', 'width', 'both'])
      if (f.aspect !== undefined) {
        if (!(f.aspect > 0)) fail('View', `framing.aspect is a width / height above 0, got ${describe(f.aspect)}`)
        this.#designed = f.aspect
      }
    }
    this.resize()
    this.#listen()
    this.#schedule()
  }

  /**
   * Refining a still view: null for off, or its settings. Set true, false or { samples }. While nothing
   * changes the view keeps drawing the scene, each time from a slightly different point in each pixel
   * and with each shadow from a different point across its light, and shows the average once 16 are
   * in - antialiased edges and exact soft shadows - until `samples`.
   * @returns {Required<RefineOptions> | null}
   */
  get refine() { return this.#refine }
  /** @param {boolean | RefineOptions | null} v */
  set refine(v) {
    this.#setRefine(v)
  }

  /** @param {boolean | RefineOptions | null} v */
  #setRefine(v) {
    if (v === false || v === null) {
      this.#refine = null
    } else if (v === true) {
      this.#refine = { samples: defaultSamples() }
    } else if (typeof v === 'object' && !Array.isArray(v)) {
      checkOptions('View refine', v, ['samples'], { count: "use 'samples'", passes: "use 'samples'", frames: "use 'samples'" })
      const samples = v.samples === undefined ? defaultSamples() : checkRange('View', 'refine.samples', v.samples, 1, 4096)
      this.#refine = { samples: Math.round(samples) }
    } else {
      fail('View', `'refine' must be true, false or { samples }, got ${describe(v)}`)
    }
    this.invalidate()
  }

  /** Is the view still refining - on, with samples to go, and able to? */
  #refining() {
    return !!this.#refine && this.#samples < this.#refine.samples && this.renderMode !== 'always' && !this.#debug && this.renderer.canRefine
  }

  /**
   * Draw refine sample n into the average - shown once REVEAL are in, or when `show`.
   * @param {number} n from 0 @param {boolean} wait complete: wait for shaders @param {boolean} [show]
   * @returns {boolean} whether it was drawn complete (nothing still compiling)
   */
  #refineSample(n, wait, show = false) {
    // the plain frame placed the labels: a sample draws only the picture
    const frame = this.#collect({ labels: false, lightSample: lightSample(n) })
    sampleFrame(frame, n, this.camera, this.canvas.width, this.canvas.height)
    this.#draw(frame, { wait, accumulate: { index: n, show: show || n + 1 >= REVEAL }, text: this.#withoutLabels ? null : this.#text })
    return this.renderer.info.compiling === 0
  }

  /**
   * What the view draws now: the scene as the camera sees it, lit (by the auto lights, if it has none),
   * at the view's time, with the hover highlight - the one place a plain frame and a refine sample are
   * made. @param {{ labels?: boolean, lightSample?: [number, number], rehearse?: { dissolve?: boolean | Set<any> }, reuse?: FrameDescription | null }} [options] as collect's
   * @returns {FrameDescription}
   */
  #collect(options) {
    if (!this.#worldFresh) this.scene.updateWorldTree()
    const frame = collect(this.scene, this.camera, options)
    // a Text waiting for its code, or its font: drawn again when that's in
    if (frame.wantsText) {
      waitingForText.add(this)
      loadWorldText((module) => {
        module.install(wakeText)
        wakeText()
      })
    }
    if (this.autoLight && frame.lights.length === 0) this.#addAutoLights(frame)
    frame.time = this.time
    frame.highlight = this.#highlightFor(this.#hovered)
    frame.shadowTexels = this.#debug?.shadows === 'texels'
    return frame
  }

  /**
   * Draw a frame with the debug helpers added to the end of its draw lists, and take them off
   * afterwards, so they are never picked, explained or kept in lastFrame.
   * @param {FrameDescription} frame @param {Parameters<WebGLRenderer['renderFrame']>[1]} options
   */
  #draw(frame, options) {
    const debug = this.#debug && this.#debugDraw
      ? this.#debugDraw.add(frame, this.#debug, { camera: this.camera, hovered: this.#hovered, bounds: () => this.scene.boundsFrom(this.camera) })
      : null
    this.renderer.renderFrame(frame, options)
    if (debug) {
      frame.opaque.length -= debug.opaque
      frame.transparent.length -= debug.transparent
    }
  }

  /**
   * The camera drawn from. Set another camera, or a preset name to switch view - the orbit control
   * moves over, and a preset keeps looking at the same point, fitted to the scene. Typed with a
   * perspective camera's lens (fov, aperture, focusDistance) as optional, so they can be set without
   * a cast; an orthographic camera ignores them.
   * @returns {Camera & CameraLens}
   */
  get camera() { return this.#camera }
  /** @param {Camera | CameraPreset} camera */
  set camera(camera) {
    if (typeof camera === 'string') {
      const old = /** @type {any} */ (this.#camera)
      const target = old.target ?? new Vec3()
      camera = cameraPreset(camera, { target, distance: Math.max(1e-3, old.position.distanceTo(target)) })
      this.#autoFrame = true
    } else {
      // a camera given explicitly stays where it was put, as one given to the constructor does
      this.#autoFrame = false
    }
    if (!(camera instanceof Camera)) fail('View', `'camera' must be a camera or a preset name, got ${describe(camera)}`)
    this.#flight = null
    this.#camera = camera
    if (this.#height) camera.aspect = this.#width / this.#height
    // a new camera is framed for the canvas as it is now
    this.#designed = camera.aspect
    this.#applied = 1
    if (this.controls) {
      // the control orbits the camera's target, so give it one where the old camera was looking
      camera.target ??= this.controls.target.clone()
      this.controls.camera = camera
    }
    if (this.#autoFrame) this.#autoFrameFrom = cameraPlace(camera)
    this.invalidate()
  }

  /**
   * Glow round the bright parts of the picture: null for none, or its settings. Set true, false or
   * { strength, radius, threshold }. (After changing its numbers in place, call invalidate().)
   * @returns {Required<BloomOptions> | null}
   */
  get bloom() { return this.renderer.bloom }
  /** @param {boolean | BloomOptions | null} v */
  set bloom(v) {
    this.renderer.bloom = v
    this.invalidate()
  }

  /** How lit colours are mapped to the screen: 'neutral' keeps colours true (default), 'aces' is filmic, 'none' clips. @returns {ToneMapping} */
  get toneMapping() { return this.renderer.toneMapping }
  /** @param {ToneMapping} v */
  set toneMapping(v) {
    this.renderer.toneMapping = v
    this.invalidate()
  }

  /** How bright lit colours are made before tone mapping (default 1). @returns {number} */
  get exposure() { return this.renderer.exposure }
  /** @param {number} v */
  set exposure(v) {
    this.renderer.exposure = v
    this.invalidate()
  }

  /**
   * Shading in the creases: null for none, or its settings. Set true, false or { strength, radius }.
   * (After changing its numbers in place, call invalidate().)
   * @returns {{ strength: number, radius: number | null } | null}
   */
  get ambientOcclusion() { return this.renderer.ambientOcclusion }
  /** @param {boolean | AmbientOcclusionOptions | null} v */
  set ambientOcclusion(v) {
    this.renderer.ambientOcclusion = v
    this.invalidate()
  }

  /**
   * A soft shadow on the ground under the solids: null for none, or its settings. Set true, false or
   * { opacity, softness, height, y, size }. (After changing its numbers in place, call invalidate().)
   * @returns {{ opacity: number, softness: number, height: number | null, y: number | null, size: number | null } | null}
   */
  get groundShadow() { return this.renderer.groundShadow }
  /** @param {boolean | GroundShadowOptions | null} v */
  set groundShadow(v) {
    this.renderer.groundShadow = v
    this.invalidate()
  }

  /** Smoothing jagged edges with a pass over the finished picture. @returns {boolean} */
  get fxaa() { return this.renderer.fxaa }
  /** @param {boolean} v */
  set fxaa(v) {
    this.renderer.fxaa = !!v
    this.invalidate()
  }

  /** The colour mixed into whatever is under the pointer, or null for none. @returns {Color | null} */
  get highlight() { return this.#highlight }
  /** @param {ColorInput | null} v */
  set highlight(v) { this.#setHighlight(v) }

  /** @param {ColorInput | null} v */
  #setHighlight(v) {
    this.#highlight = v == null ? null : Color.fromInput(v, 'View')
    this.#pickPending = true
    this.invalidate()
  }

  /**
   * Is motion cut short - glides, auto-rotation, chart transitions? Set true or false, or 'auto' (the
   * default) to follow the system's setting. Read it for motion of your own, such as a timeline.
   * @returns {boolean}
   */
  get reducedMotion() { return this.#motion === 'auto' ? this.#systemReduced : this.#motion }
  /** @param {'auto' | boolean} v */
  set reducedMotion(v) { this.#setMotion(v) }

  /** @param {'auto' | boolean} v */
  #setMotion(v) {
    if (v !== 'auto' && typeof v !== 'boolean') fail('View', `'reducedMotion' is 'auto' (as the system's setting), true or false, got ${describe(v)}`)
    this.#motion = v
    this.invalidate()
  }

  /**
   * Debug drawing, or false: what it shows, as DebugOptions. Assign true for everything but normals,
   * options for some, or false. Its code loads the first time it's turned on.
   *
   *     view.debug = { lights: true, shadows: true, bounds: 'hovered', stats: 'bottom-right' }
   * @returns {boolean | DebugOptions} the options in force, every one given, or false
   */
  get debug() { return this.#debug ?? false }
  /** @param {boolean | DebugOptions} v */
  set debug(v) {
    this.#debug = debugOptions(v)
    if (this.#debug && !this.#debugDraw) {
      this.#load.debug(({ DebugDraw }) => {
        if (this.#disposed) return
        this.#debugDraw = new DebugDraw(() => this.#labelLayer()?.root ?? null)
        this.invalidate()
      })
    }
    // hovered helpers need the pointer followed
    if (this.#debug && (this.#debug.bounds === 'hovered' || this.#debug.normals === 'hovered')) this.#pickPending = true
    if (!this.#debug) this.#debugDraw?.stats(false, /** @type {any} */ ({}), 0, 0)
    this.invalidate()
  }

  /**
   * What the view shows, for screen readers - the canvas's label - or null. With keyboard on and no
   * description, one is made from the scene.
   * @returns {string | null}
   */
  get description() { return this.#description }
  /** @param {string | null} v */
  set description(v) {
    if (v !== null && typeof v !== 'string') fail('View', `'description' is text for screen readers, or null, got ${describe(v)}`)
    this.#description = v
    if (this.#keyboard) {
      this.#keyboard.setDescription(v)
      return
    }
    const canvas = this.canvas
    if (v === null) {
      canvas.removeAttribute('aria-label')
      if (this.#gaveRole) canvas.removeAttribute('role')
      this.#gaveRole = false
      return
    }
    canvas.setAttribute('aria-label', v)
    // a picture, to a screen reader, unless the page has said otherwise
    if (!canvas.hasAttribute('role')) {
      canvas.setAttribute('role', 'img')
      this.#gaveRole = true
    }
  }

  /** Canvas width in CSS pixels. */
  get width() { return this.#width }
  /** Canvas height in CSS pixels. */
  get height() { return this.#height }

  /** Resolves when every texture in the scene has loaded - whenComplete() waits for shaders too. @returns {Promise<void>} */
  get ready() {
    return this.scene.ready
  }

  /** The thing under the pointer, as of the last pointer move or redraw. @returns {Hit | null} */
  get hovered() {
    return this.#hovered
  }

  /** @internal
   * A layer over the canvas for HTML of your own - a title, a key, buttons. It tracks the canvas and
   * doesn't take pointer events itself; give children `pointer-events: auto` to make them clickable.
   * Null until the labels' code has loaded - the first ask starts it, and the view draws again then.
   * @returns {HTMLDivElement | null}
   */
  get overlay() {
    return this.#labelLayer()?.root ?? null
  }

  /**
   * Lay out a frame's labels - HTML ones in their layer, GPU ones (render: 'gpu') for the renderer,
   * together so they give way to each other - and say how it went. Leaves what the GPU draws in #text.
   * @param {FrameDescription} frame
   * @returns {LabelStats | null}
   */
  #layOutLabels(frame) {
    // a view that shows none lays none out - and so takes none from the view that does
    const all = this.labels ? frame.labels : []
    if (!this.labels) frame.overlays = []
    const gpu = all.some((l) => l.style.render === 'gpu') ? all.filter((l) => l.style.render === 'gpu') : null
    const html = gpu ? all.filter((l) => l.style.render !== 'gpu') : all
    const text = gpu || this.#gpuLabels ? this.#gpuLabelsOf() : null
    const measured = text ? text.measure(gpu ?? [], this.canvas.clientHeight) : null
    const items = measured?.items ?? []
    const layer = html.length || frame.overlays.length || this.#labels ? this.#labelLayer() : null
    /** @type {LabelStats | null} */
    let stats = layer ? layer.update(html, frame.overlays, items) : html.length ? waiting(html.length) : null
    if (text && !layer && items.length) {
      const own = text.arrange(items, this.canvas.clientWidth, this.canvas.clientHeight)
      stats ??= waiting(0)
      stats.shown += own.shown
      stats.dimmed += own.dimmed
      stats.overlapped += own.overlapped
    }
    if (measured) {
      const c = measured.counts
      if (c.total) {
        stats ??= waiting(0)
        stats.total += c.total
        stats.offscreen += c.offscreen
        stats.zoomedOut += c.zoomedOut
        stats.occluded += c.occluded
      }
    } else if (gpu) {
      // their code still loading: none shown yet
      stats ??= waiting(0)
      stats.total += gpu.length
    }
    if (stats && gpu) stats.gpu = gpu.length
    this.#text = text ? text.batch(items, this.canvas.clientWidth, this.canvas.clientHeight) : null
    return stats
  }

  /**
   * GPU labels, made on first use - or null while their code loads: asking starts it, and this view
   * is drawn again when it arrives.
   */
  #gpuLabelsOf() {
    if (this.#gpuLabels || this.#disposed) return this.#gpuLabels
    if (gpuLabelCode) {
      this.#gpuLabels = new gpuLabelCode.GpuLabels(this.canvas)
      // a label waiting for its web font shows once it's in
      this.#gpuLabels.onFontLoad = () => this.invalidate()
      return this.#gpuLabels
    }
    waitingForGpuLabels.add(this)
    loadGpuLabels((module) => {
      gpuLabelCode = module
      for (const view of waitingForGpuLabels) view.invalidate()
      waitingForGpuLabels.clear()
    })
    return null
  }

  /**
   * The layer of HTML labels and overlays over the canvas, made on first use - or null while their
   * code loads: asking starts it, and this view is drawn again when it arrives.
   */
  #labelLayer() {
    if (this.#labels || this.#disposed) return this.#labels
    const labels = labelSlot.module
    if (labels) {
      this.#labels = new labels.LabelLayer(this.canvas, {
        interactive: (label) => labelHandlers(label, 'click').length > 0 || labelHandlers(label, 'hover').length > 0,
        on: (type, label, e) => this.#labelPointer(type, label, e),
        changed: () => this.invalidate(),
      })
      return this.#labels
    }
    waitingForLabels.add(this)
    loadLabels((module) => {
      // kept in the slot for every view - unless a chart, which imports labels up front, has filled it
      labelSlot.module ??= { LabelLayer: module.LabelLayer }
      for (const view of waitingForLabels) view.invalidate()
      waitingForLabels.clear()
    })
    return null
  }

  /**
   * Call fn(dt, t) every frame (seconds), for app-level animation, and resume time if it was
   * stopped. Time - and the scene's update handlers - run from the start anyway; in 'auto' mode a
   * frame is still only drawn when something changed.
   * @param {(dt: number, t: number) => void} [fn]
   * @returns {this}
   */
  start(fn) {
    if (fn) this.#onFrame = fn
    if (!this.#running) {
      this.#running = true
      this.#lastTime = 0
    }
    this.#schedule()
    return this
  }

  /** Freeze time: the frame function and update handlers stop until start(). The view still redraws on changes. @returns {this} */
  stop() {
    this.#running = false
    return this
  }

  /** Is time running (not stopped)? */
  get running() {
    return this.#running
  }

  /**
   * Draw on the next frame even if nothing seems to have changed - after editing data the View
   * can't see, such as geometry arrays without needsUpdate(). Needed in 'manual' mode.
   * @returns {this}
   */
  invalidate() {
    this.#dirty = true
    this.#schedule()
    return this
  }

  /**
   * Advance exactly one frame by dt seconds and draw it. Deterministic - for tests, screenshots
   * and stepping a paused scene.
   * @param {number} dt
   * @returns {FrameDescription} what was drawn - good until the view draws again, when its draw lists are taken over
   */
  step(dt) {
    this.time += dt
    this.#onFrame?.(dt, this.time)
    // the same order as the live loop, so a stepped frame is the frame a user sees
    this.scene.motionReduced = this.reducedMotion
    this.scene.update(dt, this.time)
    this.#updateControls(dt)
    return this.#render(true)
  }

  /**
   * Move the camera by its control: auto-rotation and the glide after a drag. That isn't the app
   * moving the camera, so a camera still waiting to be fitted to the scene stays waiting.
   * @param {number} dt
   */
  #updateControls(dt) {
    if (this.#flight) return this.#fly(dt)
    if (!this.controls) return
    const waiting = this.#autoFrame && samePlace(cameraPlace(this.camera), this.#autoFrameFrom)
    this.controls.update(dt, this.reducedMotion)
    if (waiting) this.#autoFrameFrom = cameraPlace(this.camera)
  }

  /**
   * Draw the current state now, without advancing time. Shaders compile in the background on the
   * first frames, and what is still compiling appears a frame or two later.
   * @returns {FrameDescription} what was drawn - good until the view draws again, when its draw lists are taken over
   */
  render() {
    return this.#render(false)
  }

  /**
   * Resolves (with the view) once it has drawn a complete picture: every texture in the scene loaded,
   * and the shaders and code of everything in view. Until then parts of the scene can be missing, for
   * a few seconds the first time a page with many materials opens - so keep a loading screen up
   * until it. Unlike step(), it never holds the page up. The canvas can be hidden meanwhile. Call it
   * again after adding more, to wait for that. A texture that fails to load rejects it, as it does
   * `ready` (the textures alone); a view disposed of first never settles it.
   *
   *     view.whenComplete().then(() => loading.remove())
   * @returns {Promise<View>}
   */
  whenComplete() {
    if (!this.#completing) {
      const done = () => { this.#completing = null }
      this.#completing = this.#complete()
      this.#completing.then(done, done)
    }
    return this.#completing
  }

  /**
   * Get everything the scene could come to draw ready, before anyone is watching: for a game or a
   * big app behind its loading screen. A shader is compiled the first time something needs it, and
   * the first draw with it costs a little more - a few frames late for a chart, but a hitch in the
   * middle of play. prepare() draws the scene a few times as it could be - hidden nodes and those a
   * showFrom turns away shown, nothing culled, instances not yet made counted in, everything picked
   * once - until nothing is left compiling, then draws the true picture again and resolves.
   *
   *     await view.prepare({ also: ['dissolve', 'outline'], onProgress: (done, total) => bar.value = done / total })
   *
   * It prepares what is in the scene as it stands, with the lights it has: add what will be needed
   * first (hidden is fine), and name in `also` what nodes will be given later. A material nothing
   * wears yet, or a different number of lights, still compiles when it is first met - without
   * holding the page up, as ever.
   *
   * Each thing in `also` is a shader more for every shape, so where only some of the scene will ever
   * dissolve or be outlined, say which - the nodes it is under - and the wait is shorter:
   *
   *     await view.prepare({ also: { dissolve: [units], outline: [units] } })
   * @param {{ also?: PrepareAlso[] | Partial<Record<PrepareAlso, true | Node[]>>, pick?: boolean, onProgress?: (done: number, total: number) => void }} [options]
   *   `also`: prepare drawables as they would be dissolving, outlined or shown as a silhouette too - a
   *   list of those for every drawable, or each with the nodes whose subtrees it is for (true: all);
   *   `pick`: for hover, click and tooltips as well (default true); `onProgress`: called as programs
   *   finish, with how many are done of how many there are so far
   * @returns {Promise<View>}
   */
  async prepare({ also = [], pick = true, onProgress } = {}) {
    // each extra, with the nodes it is for - null for everything
    /** @type {[PrepareAlso, Set<Node> | null][]} */
    const extras = []
    if (Array.isArray(also)) for (const what of also) extras.push([checkOneOf('View', 'prepare: also', what, PREPARE_ALSO), null])
    else if (also && typeof also === 'object') {
      for (const [what, nodes] of Object.entries(also)) {
        checkOneOf('View', 'prepare: also', what, PREPARE_ALSO)
        if (nodes === true) extras.push([/** @type {PrepareAlso} */ (what), null])
        else if (Array.isArray(nodes) && nodes.every((n) => typeof n?.shownTo === 'function')) {
          if (nodes.length) extras.push([/** @type {PrepareAlso} */ (what), new Set(nodes)])
        } else fail('View', `prepare: also.${what} is true or a list of nodes, got ${describe(nodes)}`)
      }
    } else fail('View', `prepare: 'also' is a list such as ['dissolve', 'outline'], or { dissolve: [nodes], outline: [nodes] }, got ${describe(also)}`)
    /** Is a drawable under one of these nodes? @param {any} node @param {Set<Node>} under */
    const within = (node, under) => {
      for (let n = node; n; n = n.parent) if (under.has(n)) return true
      return false
    }
    // the scene as it is, then once for each extra - and an outline or a silhouette again round what
    // is dissolving, where that is asked for too: a fading thing can be outlined
    const dissolve = extras.find(([what]) => what === 'dissolve')
    /** @type {[PrepareAlso | null, Set<Node> | null, (Set<Node> | true)?][]} */
    const passes = [[null, null], ...extras]
    if (dissolve) for (const [what, under] of extras) if (what !== 'dissolve') passes.push([what, under, dissolve[1] ?? true])
    await this.scene.ready
    const tint = /** @type {any} */ (new Color('#ffffff'))
    while (!this.#disposed && !this.renderer.gl?.isContextLost?.()) {
      let waiting = 0
      for (const [what, under, fading] of passes) {
        // with the view's own lights, as its pictures have: how many there are is compiled in
        const frame = this.#collect({ labels: false, rehearse: { dissolve: what === 'dissolve' ? under ?? true : fading ?? false } })
        const solids = () => [...frame.opaque, ...frame.transparent].filter((item) => /** @type {any} */ (item.node).drawMode === 'triangles' && (!under || within(item.node, under)))
        if (what === 'outline') frame.outlines.push({ color: tint, width: 2, occlude: false, items: solids() })
        if (what === 'silhouette') frame.silhouettes.push({ color: tint, opacity: 0.5, items: solids() })
        this.#draw(frame, { wait: false, text: null })
        waiting += this.renderer.info.compiling
        // every shape picked once: the pick programs, and the picking code itself
        if (what === null && pick && this.renderer.pick(frame, 0, 0) === undefined) waiting++
      }
      // the true picture again, before the page is shown this one
      this.render()
      const loading = loadsInFlight()
      const [total, compiling] = this.renderer.programCounts
      onProgress?.(total - compiling, total)
      if (!loading && !waiting && !this.renderer.info.compiling) return this
      await (loading ?? new Promise((r) => setTimeout(r, 16)))
    }
    return this
  }

  /** @returns {Promise<View>} */
  async #complete() {
    await this.scene.ready
    while (!this.#disposed) {
      // drawing is what asks for the programs and the code a scene needs; a load can ask for more
      this.render()
      const loading = loadsInFlight()
      if (!loading && !this.renderer.info.compiling) return this
      await (loading ?? new Promise((r) => setTimeout(r, 16)))
    }
    return new Promise(() => {})
  }

  /** @param {boolean} wait wait for shaders, for a complete frame (step, toImage) */
  #render(wait) {
    // the stats corner's cpu: the whole frame's work - from the tick's start (the app's frame
    // callback, the scene's update, the change check) or else from here
    const started = this.#tickStarted || performance.now()
    // fitting the camera moves it after the tick took the scene's signature, so the signature is taken
    // again once this frame is drawn (noted here, as the fit below clears #autoFrame)
    const fitting = this.#autoFrame
    if (this.#autoFrame) {
      // fitted to the canvas as laid out now: a page still being built (a grid of tiles filling up)
      // can change its shape before the browser reports the resize, which comes after this frame
      this.resize()
      const bounds = this.scene.bounds
      // the app moved the camera itself: leave it where it put it
      if (!samePlace(cameraPlace(this.camera), this.#autoFrameFrom)) this.#autoFrame = false
      // frame() fits what is drawn from the preset's direction, leaving out showFrom sets turned away -
      // the bounds above count every candidate label set
      else if (!bounds.isEmpty()) this.frame(this.scene)
    }
    // the one frame that takes over the draw items of the frame before it - the one it replaces as
    // lastFrame, below. No other frame the view makes does (frame.js RECORDS)
    const frame = this.#collect({ reuse: this.lastFrame })
    this.#occlude(frame)
    // the labels laid out before the picture is drawn: GPU labels are drawn with it, giving way to
    // HTML ones as those do to them
    this.#labelStats = this.#layOutLabels(frame)
    this.#draw(frame, { wait, text: this.#withoutLabels ? null : this.#text })
    if (this.#debugDraw) {
      const now = performance.now()
      // time between frames drawn one after another, smoothed; after a pause, none
      const gap = this.#drawnAt ? now - this.#drawnAt : 0
      this.#frameMs = gap > 0 && gap < 250 ? this.#frameMs * 0.9 + gap * 0.1 : 0
      this.#drawnAt = now
      this.#debugDraw.stats(this.#debug?.stats ?? false, this.renderer.info, this.#frameMs, now - started)
    }
    // a node with its own tooltip needs the tooltip's code
    if (frame.tooltips && !this.#tooltip) this.#loadTooltip()
    this.lastFrame = frame
    this.#dirty = false
    // a new picture: the average starts again from it
    this.#samples = 0
    // remember what was drawn - including what drawing changed, such as fitting the camera - so
    // the next frame compares against it and doesn't draw the same picture again. Skipped when this
    // frame's tick has just done so and nothing has moved since: that would be a second walk of
    // every node
    if (this.renderMode === 'auto' && (fitting || !this.#watchFresh)) this.#watch.changed(this.scene, this.camera, this.time)
    this.#watchFresh = false
    // things may have moved under a still pointer - or the keyboard's focus moved on screen: looked
    // at by the next tick, or when a GPU pick is next due
    if ((this.#pointer || this.#keyFocus) && this.#needsHover()) this.#stillPick = true
    return frame
  }

  /** Match the drawing buffer and camera to the canvas's displayed size. Automatic; call after manual changes. */
  resize() {
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight
    // hidden (display: none, a closed tab): keep the size it had, and pick up where it was when shown
    if ((!cw || !ch) && this.#width) return
    // a canvas sized only by its width and height attributes grows with every buffer it is given - at a
    // pixel ratio of 2, without end. Seen growing to exactly the buffer just set, it may be that - or a
    // real resize by just the pixel ratio (a 720 x 450 tile going full screen at 2x). Told apart by
    // giving it the buffer its new size wants: one sized by its attributes grows again, and is held at
    // the size it had
    if (this.#width && this.#pixelRatio !== 1 && cw === Math.round(this.#width * this.#pixelRatio) && ch === Math.round(this.#height * this.#pixelRatio)) {
      this.renderer.setSize(cw, ch, this.#pixelRatio * this.#imageFactor)
      if (this.canvas.clientWidth !== cw || this.canvas.clientHeight !== ch) {
        this.renderer.setSize(this.#width, this.#height, this.#pixelRatio * this.#imageFactor)
        this.canvas.style.width = `${this.#width}px`
        this.canvas.style.height = `${this.#height}px`
        this.#dirty = true
        return
      }
    }
    const w = cw || this.canvas.width || 1
    const h = ch || this.canvas.height || 1
    if (!this.#explicitPixelRatio) this.#pixelRatio = Math.min(globalThis.devicePixelRatio || 1, 2)
    this.#width = w
    this.#height = h
    // toImage() drawing larger keeps its size through a resize mid-capture
    this.renderer.setSize(w, h, this.#pixelRatio * this.#imageFactor)
    this.camera.aspect = w / h
    // keeping the framing can move the camera; that isn't the app placing it, so a camera still
    // waiting to be fitted to the scene stays waiting
    const waiting = this.#autoFrame && samePlace(cameraPlace(this.camera), this.#autoFrameFrom)
    this.#keepFraming()
    if (waiting) this.#autoFrameFrom = cameraPlace(this.camera)
    this.#dirty = true
  }

  /**
   * Move the camera so a node, a box or (with no argument) the whole scene fills the view. The orbit
   * target moves to its centre. It keeps the viewing direction unless given one - a preset's name
   * ('perspective', 'top', 'front'...) or a vector from the target towards the camera - and with a
   * duration it glides there, as a tour or a Reset button wants.
   *
   *     view.frame(rack, { duration: 0.8 })                           // fly to the rack
   *     view.frame(undefined, { direction: 'perspective', duration: 0.6 }) // back to the start
   * @param {Node | Box3} [target] (default the scene)
   * @param {{ padding?: number, direction?: CameraPreset | Vec3Input, duration?: number }} [options] padding is
   *   the margin around it, as a fraction of its size: 0 is a tight fit, 0.2 (the default) leaves a fifth.
   *   duration is in seconds (default 0: straight there); a press or the wheel stops the glide, and with
   *   reducedMotion it goes straight there
   * @returns {this}
   */
  frame(target = this.scene, { padding = 0.2, direction: towards, duration = 0 } = {}) {
    checkRange('View', 'frame() duration', duration, 0)
    const cam = /** @type {any} */ (this.camera)
    const from = placeOf(cam)
    this.#flight = null
    // the camera placed here, not carried on by a fling still going
    this.controls?.stop()
    const fit = this.#fit('frame', target, padding, towards)
    // an explicit frame replaces the preset camera's fit on the first frame
    this.#autoFrame = false
    if (!fit) return this
    setPlace(cam, fit.place)
    cam.near = fit.near ?? cam.near
    cam.far = Math.max(cam.far, fit.far)
    // framed for the canvas as it is now
    this.#designed = cam.aspect
    this.#applied = 1
    if (duration > 0 && !this.reducedMotion) {
      // the camera starts where it was and glides there, frame by frame
      this.#flight = { from, to: placeOf(cam), time: 0, duration }
      setPlace(cam, from)
    }
    this.invalidate()
    return this
  }

  /**
   * Where frame() would put the camera, without moving it: its position, target and - for an
   * orthographic camera - height, or null when there is nothing to frame. For a camera of your own
   * that eases after something moving rather than jumping each frame:
   *
   *     const aim = view.framing(debris)
   *     if (aim) {
   *       view.camera.position.lerp(aim.position, 0.1)
   *       view.camera.target.lerp(aim.target, 0.1)
   *     }
   * @param {Node | Box3} [target] (default the scene)
   * @param {{ padding?: number, direction?: CameraPreset | Vec3Input }} [options] as frame()
   * @returns {{ position: Vec3, target: Vec3, height?: number } | null}
   */
  framing(target = this.scene, { padding = 0.2, direction } = {}) {
    const fit = this.#fit('framing', target, padding, direction)
    if (!fit) return null
    const { position, target: at, height } = fit.place
    return height === undefined ? { position, target: at } : { position, target: at, height }
  }

  /**
   * The camera's place to frame something, worked out without moving it - for frame() and framing().
   * @param {string} method its caller, for errors @param {Node | Box3} target @param {number} padding
   * @param {CameraPreset | Vec3Input | undefined} towards
   * @returns {{ place: Place, near: number | undefined, far: number } | null}
   */
  #fit(method, target, padding, towards) {
    if (!(padding >= 0)) fail('View', `${method}() padding is the margin around, as a fraction of the size (0.2 = 20%), got ${describe(padding)}`)
    if (padding >= 1) warnOnce(this, `${method}() padding ${padding} leaves a margin of ${Math.round(padding * 100)}% - it is a fraction of the size (0.2 = 20%)`)
    const cam = /** @type {any} */ (this.camera)
    const direction = towards === undefined ? cam.position.clone().sub(cam.target ?? new Vec3()).normalize()
      : typeof towards === 'string' ? presetDirection(/** @type {CameraPreset} */ (towards)) : Vec3.fromInput(towards, 'View').normalize()
    if (towards !== undefined && !(direction.len() > 0)) fail('View', `${method}() direction is a preset name or a vector from the target towards the camera, got ${describe(towards)}`)
    if (direction.len() === 0) direction.set(0, 0.3, 1).normalize()
    const points = target instanceof Box3 ? corners(target) : this.#drawnPoints(target, direction)
    if (!points.length) return null
    const ortho = cam.isOrthographic
    const { center, size } = fitPoints(points, direction, { aspect: cam.aspect, fov: ortho ? undefined : cam.fov, padding })
    const radius = Math.max(1e-3, ...points.map((p) => Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2])))
    if (ortho) {
      return { place: { position: center.clone().add(direction.clone().multiplyScalar(radius * 4)), target: center, height: size },
        near: undefined, far: radius * 10 }
    }
    // keep the near/far range sensible for the model's size
    const distance = size
    return { place: { position: center.clone().add(direction.clone().multiplyScalar(distance)), target: center },
      near: Math.max(1e-3, distance / 1000), far: distance * 10 }
  }

  /**
   * One frame of a glide: round the target as it moves, closing the distance evenly, so the picture
   * turns and zooms rather than cutting through what is in view.
   * @param {number} dt
   */
  #fly(dt) {
    const f = /** @type {Flight} */ (this.#flight)
    f.time = Math.min(f.duration, f.time + dt)
    const e = EASES.inOut(f.time / f.duration)
    const cam = /** @type {any} */ (this.camera)
    const target = f.from.target.clone().lerp(f.to.target, e)
    const d0 = f.from.position.clone().sub(f.from.target), d1 = f.to.position.clone().sub(f.to.target)
    const r0 = d0.len() || 1e-6, r1 = d1.len() || 1e-6
    const way = turnBetween(d0.multiplyScalar(1 / r0), d1.multiplyScalar(1 / r1), e)
    setTarget(cam, target)
    cam.position.copy(target).add(way.multiplyScalar(r0 * (r1 / r0) ** e))
    if (f.to.height !== undefined) cam.height = f.from.height * (f.to.height / f.from.height) ** e
    if (f.time >= f.duration) {
      setPlace(cam, f.to)
      this.#flight = null
    }
    this.invalidate()
  }

  /**
   * The corners of each thing a node draws seen from along a direction - leaving out what a camera
   * there wouldn't show (hidden nodes, showFrom sets turned away), measured from where framing will
   * put the camera. All its bounds' corners when that leaves nothing.
   * @param {Node} node @param {Vec3} direction from the node towards the camera
   * @returns {number[][]}
   */
  #drawnPoints(node, direction) {
    const all = node.bounds
    if (all.isEmpty()) return []
    const cam = this.camera, at = cam.position.clone()
    cam.position.copy(all.getCenter()).add(direction.clone().multiplyScalar(Math.max(all.getRadius(), 1e-3) * 3))
    cam.updateWorld()
    const points = drawnPoints(node, cam)
    cam.position.copy(at)
    cam.updateWorld()
    return points.length ? points : corners(all)
  }

  /**
   * The nearest hit under a canvas position - CSS pixels from the canvas's top left, or a pointer
   * event. Found on the GPU from the last frame drawn (one pass, however many instances), then made
   * exact on the CPU; on the CPU alone until the picking code has loaded.
   * @param {number | MouseEvent} x
   * @param {number} [y]
   * @returns {Hit | null}
   */
  pick(x, y) {
    ;[x, y] = this.#canvasPoint(x, y)
    const frame = this.#gpuFrame()
    const found = frame ? this.renderer.pick(frame, x, y) : undefined
    if (found === undefined) return this.pickAll(x, y)[0] ?? null
    return found && this.#exact(found, frame)
  }

  /**
   * The ray from the camera through a canvas position - CSS pixels from its top left, or a pointer
   * event - in world space: for finding where the pointer is on a floor or any plane.
   *
   *     const ray = view.rayAt(event)
   *     const t = ray.intersectPlane([0, 1, 0], [0, 0, 0])
   *     if (t !== null) chair.position.copy(ray.at(t))
   * @param {number | MouseEvent} x
   * @param {number} [y]
   * @returns {import('./value/Ray.js').Ray}
   */
  rayAt(x, y) {
    return new Raycaster().setFromCamera(this.#ndc(...this.#canvasPoint(x, y)), this.camera).ray
  }

  /**
   * A canvas position - CSS pixels from its top left - given as those or as a pointer event.
   * @param {number | { clientX: number, clientY: number }} x @param {number} [y]
   * @returns {[number, number]}
   */
  #canvasPoint(x, y) {
    if (typeof x !== 'object') return [x, /** @type {number} */ (y)]
    const rect = this.canvas.getBoundingClientRect()
    return [x.clientX - rect.left, x.clientY - rect.top]
  }

  /** A canvas position in normalised device coordinates: -1 to 1 across, y up. @param {number} x @param {number} y @returns {[number, number]} */
  #ndc(x, y) {
    return [(x / (this.#width || 1)) * 2 - 1, 1 - (y / (this.#height || 1)) * 2]
  }

  /**
   * Where the pointer is, from one of its events: on the canvas, and in the page.
   * @param {{ clientX: number, clientY: number }} e
   */
  #pointerAt(e) {
    const [x, y] = this.#canvasPoint(e)
    return { x, y, clientX: e.clientX, clientY: e.clientY, event: /** @type {PointerEvent} */ (e) }
  }

  /** The last frame, when it is big enough that picking on the GPU pays. */
  #gpuFrame() {
    const frame = this.lastFrame
    // none yet - or one a frame that then failed to draw took over: picked on the CPU, from the scene
    if (!frame || frame.stale) return null
    let work = 0
    for (const list of [frame.opaque, frame.transparent]) {
      for (const { node, geometry, instances, material } of list) {
        // a shader hook moves vertices where only the GPU knows, and a cut-out's holes are in its
        // texture, which the CPU can't read - as are a fragment hook's: picked there, however small
        // the scene
        // Gaussian splats: their shapes are only on the GPU
        if (material.shader?.vertex || material.shader?.fragment || material.alphaTest > 0 || /** @type {any} */ (node).isSplats) return frame
        const mode = /** @type {any} */ (node).drawMode
        work += instances ? instances.count : mode === 'points' ? geometry.drawnVertices : mode === 'lines' ? geometry.drawnCount / 2 : geometry.drawnCount / 3
        // big enough for the GPU: no need to count the rest (a warehouse's thousands of parts)
        if (work > GPU_PICKING) return frame
      }
    }
    return null
  }

  /**
   * A GPU hit made exact: the ray against just that instance, point or segment, for the point,
   * face, normal and uv.
   * @param {import('./webgl/picking.js').GPUHit} found @param {FrameDescription} frame
   * @returns {Hit}
   */
  #exact(found, frame) {
    const node = /** @type {any} */ (found.item.node)
    const raycaster = new Raycaster().setFromCamera(found.ndc, this.camera)
    // moved by a shader hook, the CPU's copy isn't where it was drawn: the GPU's depth is the hit
    const hit = node.material.shader?.vertex ? null : raycaster.intersectElement(node, found.element)
    // where the GPU found it
    const inverse = new Mat4().copy(frame.camera.viewProjection).invert()
    const point = new Vec3(found.ndc[0], found.ndc[1], found.ndc[2]).applyMatrix4(inverse)
    // a cut-out's ray can meet one of its own holes first - a nearer leaf card's empty corner - which
    // the GPU saw through (a fragment hook's discards likewise): the CPU's hit stands only if it is
    // where the GPU found the surface
    const holes = node.material.alphaTest > 0 || !!node.material.shader?.fragment
    const seenThrough = hit && holes && hit.distance < point.distanceTo(raycaster.ray.origin) * 0.999
    if (hit && !seenThrough) return hit
    // the ray grazed an edge the GPU drew: place the hit at the depth the GPU found
    const instanced = isInstanced(node), element = found.element
    const indexed = instanced || node.drawMode !== 'triangles'
    return { node, point, distance: point.distanceTo(raycaster.ray.origin), normal: null, face: indexed && !instanced ? element : null,
      instance: instanced ? element : null, uv: null, datum: node.datumAt(indexed ? element : null) }
  }

  /**
   * Where a world position is on the canvas - CSS pixels from its top left - with its depth (0 at
   * the near plane, 1 at the far) and whether it's in view: for placing HTML of your own over the
   * scene, beside what it's about.
   *
   *     const { x, y } = view.project(cube.worldPosition)
   * @param {Vec3Input} point
   * @returns {{ x: number, y: number, depth: number, visible: boolean }}
   */
  project(point) {
    const { ndc: [x, y, z], visible } = toScreen(Vec3.fromInput(point, 'View'), this.#viewProjection())
    return { x: (x * 0.5 + 0.5) * this.#width, y: (0.5 - y * 0.5) * this.#height, depth: z * 0.5 + 0.5, visible }
  }

  /**
   * The rectangle on the canvas that a node, a box or (with no argument) the whole scene covers - CSS
   * pixels, from the corners of each thing the camera draws of it (as node.boundsFrom counts them).
   * Null when there's nothing there, or part of it is behind the camera.
   *
   *     const { left, top, width } = view.screenBounds(model)   // put a title above it
   * @param {Node | Box3} [target]
   * @returns {{ left: number, top: number, right: number, bottom: number, width: number, height: number } | null}
   */
  screenBounds(target = this.scene) {
    // asked every frame to place things over a model: the quick bounds of a posed mesh, not its vertices
    const points = target instanceof Box3 ? corners(target) : drawnPoints(target, this.camera, false)
    if (!points.length) return null
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const point of points) {
      const { x, y, depth } = this.project(point)
      if (!(depth >= 0 && depth <= 1)) return null
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
    return { left, top, right, bottom, width: right - left, height: bottom - top }
  }

  /** The camera's world to clip space matrix, up to date. @returns {Mat4} */
  #viewProjection() {
    const camera = this.camera
    camera.updateWorld()
    return new Mat4().multiplyMatrices(camera.projectionMatrix, camera.viewMatrix)
  }

  /**
   * Everything inside an area of the canvas, nearest first: a box `{ x, y, width, height }` or a
   * lasso of `[x, y]` points, CSS pixels from the canvas's top left. Each point, instance and line
   * segment is its own hit, found by where it is (a mesh by its middle) - hidden behind others or
   * not - so a box dragged over a scatter selects that region of it.
   *
   *     const picked = view.pickArea({ x: 40, y: 30, width: 200, height: 120 }).map((h) => h.datum)
   * @param {import('./area.js').PickArea} area
   * @returns {Hit[]}
   */
  pickArea(area) {
    this.scene.updateWorldTree()
    return pickArea(this.scene, this.camera, this.#viewProjection(), this.#width, this.#height, area)
  }

  /** Every hit under a canvas position, nearest first. @param {number | MouseEvent} x @param {number} [y] @returns {Hit[]} */
  pickAll(x, y) {
    const raycaster = new Raycaster().setFromCamera(this.#ndc(...this.#canvasPoint(x, y)), this.camera)
    // a few pixels' tolerance for points and lines, as world units at the target's distance
    const cam = /** @type {any} */ (this.camera)
    const worldPerPixel = cam.viewHeightAt(cam.position.distanceTo(cam.target ?? [0, 0, 0])) / (this.#height || 1)
    raycaster.threshold = 4 * worldPerPixel
    this.scene.updateWorldTree()
    return raycaster.intersect(this.scene)
  }

  /**
   * Listen for clicks on, or hovering over, the scene. Handlers get the hit (with .node, .instance
   * and .datum) or null for empty space. 'hover' fires when the thing under the pointer changes,
   * including to null when it leaves. Returns a function that removes the handler.
   *
   *     view.on('click', (hit) => hit && select(hit.datum))
   * @param {ViewEvent} type
   * @param {ViewHandler} fn
   * @returns {() => void}
   */
  on(type, fn) {
    if (!(type in this.#handlers)) {
      const hint = EVENT_HINTS[type]
      if (hint) fail('View', `on('${type}') - use '${hint}'${hint === 'hover' ? ', which fires as the thing under the pointer changes (null when it leaves)' : ''}`)
      checkOneOf('View', 'event', type, ['click', 'hover'])
    }
    if (typeof fn !== 'function') fail('View', `on('${type}', fn) needs a function, got ${describe(fn)}`)
    const set = this.#handlers[type]
    set.add(fn)
    this.#pickPending = true
    // gone, the hover is looked at again: the last handler gone lets go of what was hovered
    return () => {
      set.delete(fn)
      this.#pickPending = true
      this.#schedule()
    }
  }

  /**
   * Show a tooltip by the pointer for whatever it is over. The function gets the hit and returns
   * text (new lines kept), an element, or { title, rows } - rows as { name: value } - or null for
   * none. Style it with the .phoria-tooltip class. Pass null to remove it.
   *
   *     view.tooltip((hit) => ({ title: hit.datum.name, rows: { Sales: hit.datum.sales } }))
   * @param {((hit: Hit) => TooltipContent) | null} content
   * @param {{ className?: string }} [options]
   * @returns {this}
   */
  tooltip(content, { className } = {}) {
    if (content !== null && typeof content !== 'function') fail('View', `tooltip() takes a function (hit) => text, or null, got ${describe(content)}`)
    this.#tooltipContent = content
    if (className !== undefined) this.#tooltipClass = className
    if (this.#tooltip) this.#tooltip.el.className = `phoria-tooltip${this.#tooltipClass ? ` ${this.#tooltipClass}` : ''}`
    if (content) this.#loadTooltip()
    this.#pickPending = true
    return this
  }

  // the tooltip's code loads when first needed, so apps without one don't carry it
  #loadTooltip() {
    this.#load.tooltip(({ Tooltip }) => {
      if (this.#disposed) return
      this.#tooltip = new Tooltip((hit) => this.#tooltipFor(hit)?.(hit), this.#tooltipClass)
      this.#pickPending = true
      this.#schedule()
    })
  }

  /** @param {true | KeyboardOptions} options */
  #loadKeyboard(options) {
    if (options !== true && (typeof options !== 'object' || options === null || Array.isArray(options))) {
      fail('View', `'keyboard' is true, false or { label: (hit) => text }, got ${describe(options)}`)
    }
    const o = options === true ? {} : options
    checkOptions('View', o, ['label'], { describe: "use 'label: (hit) => text'", text: "use 'label: (hit) => text'" }, 'keyboard')
    if (o.label !== undefined && typeof o.label !== 'function') fail('View', `keyboard.label is a function (hit) => text, got ${describe(o.label)}`)
    this.#load.keyboard(({ Keyboard }) => {
      if (this.#disposed) return
      // the label and role the description gave the canvas taken back first: the keyboard keeps what
      // the canvas had of its own, to put back on dispose, and labels it from here (setDescription)
      if (this.#description !== null) {
        this.canvas.removeAttribute('aria-label')
        if (this.#gaveRole) this.canvas.removeAttribute('role')
        this.#gaveRole = false
      }
      this.#keyboard = new Keyboard(this, {
        focus: (hit) => {
          this.#keyFocus = hit
          this.#pickPending = true
          this.invalidate()
        },
        press: (hit) => {
          for (const fn of handlersAbove(hit.node, 'click')) fn(hit)
          for (const fn of this.#handlers.click) fn(hit, null)
        },
        tooltip: (hit) => this.#tooltipFor(hit)?.(hit),
        viewWide: () => this.#handlers.hover.size > 0 || this.#handlers.click.size > 0 || !!this.#tooltipContent,
      }, o)
      this.#keyboard.setDescription(this.#description)
    })
  }

  /** Where the keyboard's focus shows - its middle, on screen - in place of the pointer. @param {Hit} hit */
  #keyAt(hit) {
    const { x, y } = this.project(hit.point), rect = this.canvas.getBoundingClientRect()
    return { x, y, clientX: rect.left + x, clientY: rect.top + y, event: null }
  }

  /** The nearest node tooltip above the hit, or the View's. @param {Hit} hit */
  #tooltipFor(hit) {
    for (let n = /** @type {any} */ (hit.node); n; n = n.parent) if (n.tooltip) return n.tooltip
    return this.#tooltipContent
  }

  /**
   * The current picture as an image file (PNG by default), with the visible labels painted in. At
   * the canvas's own size, or larger or smaller: `scale` times it, or `width` or `height` in pixels
   * (the other follows the canvas's shape) - drawn again at that size, lines, points and labels
   * scaled with it, not stretched.
   *
   *     const png = await view.toImage()
   *     const print = await view.toImage({ scale: 2, samples: 64 })   // twice the size, refined
   *     const thumb = await view.toImage({ width: 320, type: 'image/jpeg', quality: 0.8 })
   * @param {ImageOptions} [options]
   * @returns {Promise<Blob>}
   */
  toImage(options) {
    // one at a time: a capture resizes the canvas's buffer until it's read, so two at once would
    // each see the other's size
    const image = this.#images.then(() => this.#image(options))
    this.#images = image.catch(() => {})
    return image
  }

  /** @param {ImageOptions} [options] @returns {Promise<Blob>} */
  async #image(options) {
    const { snapshot, imageFactor } = await import('./snapshot.js')
    this.#stillThere()
    const factor = imageFactor(options ?? {}, this.canvas, this.#width * this.#pixelRatio, this.#height * this.#pixelRatio, this.renderer.largestPicture, this)
    // drawn at the size asked for, and back to the canvas's own once it's read
    const restore = factor === 1 ? null : this.#scaleBuffer(factor)
    try {
      return await this.#capture(snapshot, options)
    } finally {
      restore?.()
    }
  }

  /**
   * Draw the picture complete and read it, in one task - the drawing buffer is only there until the
   * browser shows it. @param {typeof import('./snapshot.js').snapshot} snapshot @param {ImageOptions} [options]
   * @returns {Promise<Blob>}
   */
  async #capture(snapshot, options) {
    // without labels: GPU labels left out of the picture too, and the view drawn again with them after
    this.#withoutLabels = options?.labels === false
    try {
      return await this.#draws(snapshot, options)
    } finally {
      if (this.#withoutLabels) {
        this.#withoutLabels = false
        this.#dirty = true
        this.#schedule()
      }
    }
  }

  /** @param {typeof import('./snapshot.js').snapshot} snapshot @param {ImageOptions} [options] @returns {Promise<Blob>} */
  async #draws(snapshot, options) {
    // draw - complete, shaders and all - and read back in the same task, while the drawing
    // buffer is still there. What loads the first time it's drawn (shadows' passes, bloom, some
    // materials' GLSL) is waited for and drawn again - a load can start another, so a few rounds
    this.#render(true)
    for (let round = 0; round < 4; round++) {
      const loading = loadsInFlight()
      if (!loading) break
      await loading
      this.#stillThere()
      this.#render(true)
    }
    const samples = options?.samples === undefined ? 1 : Math.round(checkRange('View', 'toImage samples', options.samples, 1, 4096))
    if (samples > 1 && this.renderer.canRefine) {
      // refined: that many samples averaged, the last shown
      for (let n = 0; n < samples; n++) this.#refineSample(n, true, n === samples - 1)
      // what the view shows now is that average; refining carries on from it
      this.#samples = samples
    }
    return snapshot(this.canvas, this.#labels?.shown ?? [], options ?? {}, this.#labels?.leaders ?? [])
  }

  /**
   * A picture asked for before dispose() is never drawn after it: a disposed view's scene would be
   * sent to the GPU again (on a shared context, and never freed). toImage() rejects instead.
   */
  #stillThere() {
    if (this.#disposed) fail('View', 'toImage(): the view was disposed before its picture was drawn')
  }

  /**
   * Draw at `factor` times the drawing buffer's size - the canvas kept its size on the page - until
   * the returned function puts it back. @param {number} factor @returns {() => void}
   */
  #scaleBuffer(factor) {
    const style = this.canvas.style, was = [style.width, style.height]
    // its size on the page stays put while its buffer grows (a canvas sized by its buffer would grow)
    style.width = `${this.#width}px`
    style.height = `${this.#height}px`
    this.#imageFactor = factor
    this.renderer.setSize(this.#width, this.#height, this.#pixelRatio * factor)
    return () => {
      this.#imageFactor = 1
      this.renderer.setSize(this.#width, this.#height, this.#pixelRatio)
      style.width = was[0]
      style.height = was[1]
      // the canvas was drawn larger: drawn again at its own size
      this.#dirty = true
      this.#schedule()
    }
  }

  /**
   * A plain-text report of what the view is drawing - camera, what is drawn and culled, bounds,
   * lights, labels - with warnings for the usual reasons a picture is wrong ("nothing in view").
   * Draws a fresh frame first.
   *
   *     console.log(await view.explain())
   * @returns {Promise<string>}
   */
  async explain() {
    const { explain } = await import('./explain.js')
    const frame = this.render()
    // read across the awaits in the report's making, while the loop may draw again: held, so no later
    // frame takes its draw items over meanwhile (frame.js RECORDS)
    const release = holdFrame(frame)
    try {
      return await this.#explained(explain, frame)
    } finally {
      release()
    }
  }

  /** @param {typeof import('./explain.js').explain} explain @param {FrameDescription} frame @returns {Promise<string>} */
  async #explained(explain, frame) {
    let nodes = 0, texts = 0, unmade = 0
    const notes = []
    this.scene.traverse((n) => {
      nodes++
      const t = /** @type {any} */ (n)
      if (t.isText) {
        texts++
        if (t.builtKey !== t.layoutKey()) unmade++
      }
      // nodes that can describe themselves (charts) add a line each
      if (n !== this.scene && typeof (/** @type {any} */ (n)).explain === 'function') notes.push(/** @type {any} */ (n).explain())
    })
    // how much of the view the scene covers: what is drawn, projected - a share of each side
    // the glyph atlas GPU labels and Text share, when there is any GPU text
    const atlas = texts || this.#labelStats?.gpu ? (await import('./text/atlas.js')).pageAtlas() : null
    const text = texts || atlas ? { texts, waiting: unmade, pages: atlas?.pages.length ?? 0, glyphs: atlas?.size ?? 0 } : null
    const drawn = this.scene.boundsFrom(this.camera), onScreen = this.screenBounds(this.scene)
    const fills = onScreen ? { height: onScreen.height / this.#height, width: onScreen.width / this.#width } : null
    return explain({
      notes, fills,
      width: this.#width, height: this.#height, pixelRatio: this.#pixelRatio, renderMode: this.renderMode, running: this.#running,
      sharedContext: this.renderer.shared,
      frame, labels: this.#labelStats, text, bounds: drawn, nodes, autoLight: this.autoLight,
      contextLost: !!this.renderer.gl?.isContextLost?.(),
      interaction: { hover: this.#handlers.hover.size, click: this.#handlers.click.size, tooltip: !!this.#tooltipContent, highlight: !!this.#highlight,
        keyboard: !!this.#keyboard, reducedMotion: this.reducedMotion, description: this.canvas.getAttribute?.('aria-label') ?? this.#description },
      debug: this.#debug,
      effects: { bloom: this.bloom, ambientOcclusion: this.ambientOcclusion, groundShadow: this.groundShadow, fxaa: this.fxaa },
      refine: this.#refine ? { samples: this.#refine.samples, supported: this.renderer.canRefine } : null,
    })
  }

  /**
   * Stop the loop, remove listeners, labels and the tooltip, and free GPU resources - the context
   * itself when the view has its own, or what only this view drew when it shares one.
   */
  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.#running = false
    cancelAnimationFrame(this.#rafId)
    if (this.scene.driven.view === this) this.scene.driven.view = null
    for (const fn of this.#cleanup) fn()
    this.controls?.dispose()
    this.#labels?.dispose()
    waitingForLabels.delete(this)
    this.#gpuLabels?.dispose()
    waitingForGpuLabels.delete(this)
    waitingForText.delete(this)
    this.#tooltip?.dispose()
    this.#keyboard?.dispose()
    this.#debugDraw?.dispose()
    if (this.#description !== null && !this.#keyboard) this.description = null
    this.renderer.dispose(this.scene)
    if (this.#ownContext) ownContexts--
    if (this.#ownCanvas) this.canvas.remove()
  }

  // widen or narrow the view so the framing chosen with `framing.keep` survives a change of shape
  #keepFraming() {
    const cam = /** @type {any} */ (this.#camera)
    if (!this.#designed) this.#designed = cam.aspect
    const scale = framingScale(this.#keep, this.#designed, cam.aspect)
    const k = scale / this.#applied
    this.#applied = scale
    if (Math.abs(k - 1) < 1e-9) return
    if (cam.isOrthographic) cam.height *= k
    else if (cam.target) {
      const offset = cam.position.clone().sub(cam.target).multiplyScalar(k)
      cam.position.copy(cam.target).add(offset)
    } else {
      // no target to move away from: widen the field of view instead
      cam.fov = Math.min(170, 2 * Math.atan(Math.tan(cam.fov * Math.PI / 360) * k) * 360 / Math.PI)
    }
  }

  // One requestAnimationFrame per frame at most, and none while the canvas is off screen or (in
  // manual mode) while there is nothing to do.
  #schedule() {
    if (this.#rafId || this.#disposed || !this.#onScreen) return
    if (this.renderMode === 'manual' && !(this.#running && this.#onFrame) && !this.#dirty && !this.#pickPending && !this.#stillPick && !this.#refining()) return
    this.#rafId = requestAnimationFrame(this.#tick)
  }

  /** @param {number} now */
  #tick = (now) => {
    this.#rafId = 0
    this.#tickStarted = performance.now()
    const dt = this.#lastTime ? Math.min(this.maxDelta, (now - this.#lastTime) / 1000) : 0
    this.#lastTime = now
    try {
      if (this.#running) {
        this.time += dt
        this.#onFrame?.(dt, this.time)
        // a scene shown by several views is advanced by one of them, so its handlers run once a
        // frame, not once a view
        const driven = this.scene.driven
        if (this.#drives()) {
          driven.view = this
          driven.at = this.#tickStarted
          this.scene.motionReduced = this.reducedMotion
          this.scene.update(dt, this.time)
          // its world matrices are current: the frame drawn in this tick needn't work them out again
          this.#worldFresh = true
        }
      }
      this.#updateControls(dt)
      if (this.#stillPick && this.#stillPickDue()) this.#pickPending = true
      if (this.#pickPending) this.#updateHover()
      // drawn every nth frame: between them nothing is drawn or looked at - what changed waits
      const due = ++this.#sinceDraw >= this.#update
      let draw = due && (this.#dirty || this.renderMode === 'always')
      if (due && !draw && this.renderMode === 'auto') {
        // the scene's signature, just taken: drawing needn't take it again
        draw = this.#watchFresh = this.#watch.changed(this.scene, this.camera, this.time)
      }
      if (draw) {
        this.#sinceDraw = 0
        this.render()
      } else if (due && this.#refining()) {
        // nothing changed: one more sample - or, if some of it was still compiling, the average restarts
        const n = this.#samples
        this.#samples = this.#refineSample(n, false, n + 1 === /** @type {Required<RefineOptions>} */ (this.#refine).samples) ? n + 1 : 0
      }
    } finally {
      this.#tickStarted = 0
      this.#watchFresh = false
      this.#worldFresh = false
      // the next frame comes even if this one threw - the error still reaches the console, but one
      // bad handler doesn't freeze the view. In manual mode it sleeps until something asks for a frame
      this.#schedule()
    }
  }

  /**
   * Is this the view that advances its scene? The one that has been, while it still can: running,
   * on screen, not disposed, showing this scene still. A view that draws each frame takes over from
   * one that draws only when asked ('manual'), whose frames come too far apart to keep time by. And
   * one silent for a while (a tab in the background wakes its views in any order) gives way.
   */
  #drives() {
    const driven = this.scene.driven, other = /** @type {View | null} */ (driven.view)
    if (other === this || !other) return true
    if (other.#disposed || !other.#running || !other.#onScreen || other.scene !== this.scene) return true
    if (other.renderMode === 'manual' && this.renderMode !== 'manual') return true
    return this.#tickStarted - driven.at > DRIVER_GONE_MS
  }

  #needsHover() {
    return this.#handlers.hover.size > 0 || !!this.#tooltipContent || !!this.#highlight || this.#handlers.click.size > 0 ||
      !!this.lastFrame?.interactive || this.#debugHovers()
  }

  /**
   * Is it time to look again under a pointer that hasn't moved? At once on the CPU, and for the
   * keyboard's focus (no pick at all); on the GPU, STILL_PICK_MS after the last. A pointer that moves,
   * and anything else that asks for a pick, is never held back.
   */
  #stillPickDue() {
    return !!this.#keyFocus || performance.now() - this.#gpuPickAt >= STILL_PICK_MS || !this.#gpuFrame()
  }

  /** Does debug draw something for what is under the pointer? */
  #debugHovers() {
    return !!this.#debug && (this.#debug.bounds === 'hovered' || this.#debug.normals === 'hovered')
  }

  // pick under the pointer and tell everyone when the thing under it changes - on the GPU without
  // waiting for it in big scenes, so hovering never stalls a frame
  #updateHover() {
    this.#pickPending = false
    this.#stillPick = false
    if (!this.#needsHover()) {
      // nothing needs it any more (the last handler gone, tooltip(null), highlight = null): let go of
      // what was hovered - its tooltip, its highlight, the hand over it
      if (this.#hovered) this.#setHovered(null)
      this.#tooltip?.hide()
      if (this.canvas.style.cursor === 'pointer' || this.canvas.style.cursor === 'grab') this.canvas.style.cursor = ''
      return
    }
    const p = this.#pointer
    // what the keyboard stepped to is shown until the pointer moves
    if (this.#keyFocus) return this.#setHovered(this.#keyFocus, this.#keyAt(this.#keyFocus))
    if (this.#labelHover) return this.#setHovered(this.#labelHover)
    if (!p || this.#dragging) return this.#setHovered(null)
    const frame = this.#gpuFrame()
    if (frame && this.#hoverBusy) {
      // a hover pick is already out on the GPU: look again when it lands
      this.#pickPending = true
      return
    }
    if (frame) this.#gpuPickAt = performance.now()
    const request = frame ? this.renderer.pickAsync(frame, p.x, p.y) : undefined
    if (!request) return this.#setHovered(this.pick(p.x, p.y))
    this.#hoverBusy = true
    request.then((found) => {
      this.#hoverBusy = false
      if (this.#disposed) return
      // the pointer may have gone, or moved on (then a newer pick is due) - and what it found may have
      // left the scene while the pick was out (a chart's update dropping its marks): nothing then
      // (the frame is held while the pick is out, so its draw items are still its own: were it ever
      // not, nothing is hovered rather than something else)
      const there = found && !frame.stale && /** @type {any} */ (found.item.node)?.root === this.scene ? found : null
      this.#setHovered(this.#labelHover ?? (there && this.#pointer ? this.#exact(there, frame) : null))
      this.#schedule()
    })
  }

  /**
   * @param {Hit | null} hit
   * @param {{ clientX: number, clientY: number, event: PointerEvent | null } | null} [p] where it is shown - the pointer, or the keyboard's focus
   */
  #setHovered(hit, p = this.#pointer) {
    const before = this.#hovered
    // the same thing under the pointer: the same node, instance and row of data - a line's segments
    // and a surface's rows are told apart by their data, without a plain mesh changing per triangle
    const same = before === hit || (before && hit && before.node === hit.node && before.instance === hit.instance &&
      before.datum === hit.datum && (/** @type {any} */ (hit.node).drawMode !== 'points' || before.face === hit.face))
    this.#hovered = hit
    if (p && hit && this.#tooltip) this.#tooltip.show(hit, p.clientX, p.clientY)
    else this.#tooltip?.hide()
    if (same) return
    // hover handlers may move things
    this.#worldFresh = false
    if (this.#highlightFor(before) || this.#highlightFor(hit) || this.#debugHovers()) this.invalidate()
    if (this.#handlers.click.size || this.lastFrame?.interactive) {
      this.canvas.style.cursor = hit && nearestAbove(hit.node, 'onDrag') ? 'grab' : hit && this.#clickable(hit) ? 'pointer' : ''
    }
    // node handlers: those that lose the pointer hear null, those that gain or keep it hear the hit
    const was = handlersAbove(before?.node, 'hover'), now = handlersAbove(hit?.node, 'hover')
    for (const fn of was) if (!now.includes(fn)) fn(null)
    for (const fn of now) fn(hit)
    for (const fn of this.#handlers.hover) fn(hit, p?.event ?? null)
  }

  /**
   * The pointer on a label that answers it: a click or hover there is one on what the label labels.
   * @param {'click' | 'over' | 'out'} type @param {import('./frame.js').FrameLabel} label @param {MouseEvent | null} e
   */
  #labelPointer(type, label, e) {
    const node = /** @type {any} */ (label.node), index = label.index
    const points = index !== null && node.drawMode === 'points'
    /** @type {Hit} */
    const hit = { node, point: label.position.clone(), distance: label.position.distanceTo(this.camera.worldPosition), normal: null,
      face: points ? index : null, instance: index !== null && !points ? index : null, uv: null, datum: node.datumAt?.(index) ?? null }
    if (type === 'click') {
      for (const fn of handlersAbove(node, 'click')) fn(hit)
      for (const fn of this.#handlers.click) fn(hit, e)
      return
    }
    this.#labelHover = type === 'over' ? hit : null
    if (e) this.#pointer = this.#pointerAt(e)
    if (type === 'out') this.#pointer = null
    this.#pickPending = true
    this.#schedule()
  }

  /** Does clicking this hit do anything? @param {Hit} hit */
  #clickable(hit) {
    return this.#handlers.click.size > 0 || handlersAbove(hit.node, 'click').length > 0
  }

  /** @param {Hit | null} hit @returns {FrameHighlight | null} */
  #highlightFor(hit) {
    if (!hit) return null
    // the nearest colour wins - or the nearest false, which tints nothing - and the nearest
    // highlightWhole is what is tinted as one; a node can tint more gently (a chart's surface, lit
    // whole, would otherwise turn nearly white)
    let color = null, whole = null, amount = null
    for (let n = /** @type {any} */ (hit.node); n; n = n.parent) {
      color ??= n.highlight
      whole ??= n.highlightWhole ? n : null
      amount ??= n.highlightAmount ?? null
    }
    amount ??= HIGHLIGHT_AMOUNT
    color ??= this.#highlight
    // the keyboard's focus always shows
    if (!color && hit === this.#keyFocus) color = FOCUS_COLOR
    if (!color) return null
    const node = /** @type {any} */ (hit.node)
    if (whole) {
      /** @type {Set<Node>} */
      const nodes = new Set()
      whole.traverse((n) => { nodes.add(n) })
      return { node, index: null, nodes, color, amount }
    }
    const index = hit.instance ?? (node.drawMode === 'points' ? hit.face : null)
    return { node, index, color, amount }
  }

  // hide labels that asked to be hidden behind geometry, by casting a ray to each
  /** @param {FrameDescription} frame */
  #occlude(frame) {
    const labels = /** @type {(import('./frame.js').FrameLabel & { occluded?: boolean })[]} */ (frame.labels)
    const halfHeight = this.height / 2
    let raycaster = null, solids = null, asked = 0
    for (let i = 0; i < labels.length; i++) {
      const label = labels[i]
      // a label waiting to be zoomed in to won't show either way, so it needs no ray
      if (!label.style.occlude || !label.visible || zoomedOut(label, halfHeight)) continue
      if (!raycaster || !solids) {
        // the first label to ask: the camera read once for every ray, and what this frame drew - the
        // same surfaces the picture shows - placed once for them all. A ray asks only whether anything
        // is nearer than its label
        raycaster = (this.#occluder ??= new Raycaster()).from(this.camera)
        solids = Raycaster.solids(frame.opaque, frame.transparent)
      }
      // more than a few labels: the solids sorted across the screen, so each ray tests only what
      // could be where it goes
      if (++asked === SORT_FOR_LABELS) raycaster.sortForScreen(solids)
      raycaster.through(label.ndc)
      const distance = label.position.distanceTo(raycaster.ray.origin)
      // only solid surfaces hide labels, and not the instance or point being labelled
      label.occluded = raycaster.blocked(solids, distance * 0.995, label.node, label.index, label.ndc)
    }
  }

  /** The raycaster label occlusion aims, kept from frame to frame. @type {Raycaster | null} */
  #occluder = null

  #listen() {
    const canvas = this.canvas
    const at = (e) => this.#pointerAt(e)
    const move = (e) => {
      // the pointer takes over from the keyboard
      if (this.#keyFocus) this.#keyboard?.clear()
      this.#pointer = at(e)
      const press = this.#press
      if (press && press.id === e.pointerId && !press.moved && Math.hypot(this.#pointer.x - press.x, this.#pointer.y - press.y) >= DRAG_START) press.moved = true
      if (this.#drag) this.#moveDrag(e, this.#pointer)
      else this.#orbitPointer?.move(e)
      this.#dragging = e.buttons !== 0
      if (this.#dragging) this.#tooltip?.hide()
      else this.#tooltip?.move(e.clientX, e.clientY)
      if (!this.#needsHover()) return
      this.#pickPending = true
      this.#schedule()
    }
    const leave = () => {
      this.#pointer = null
      this.#pickPending = true
      this.#schedule()
    }
    const up = (e) => {
      if (this.#drag) this.#endDrag(e)
      else this.#orbitPointer?.up(e)
      this.#dragging = false
      this.#pickPending = true
      this.#schedule()
    }
    // every press starts here: on something with onDrag it drags that, anywhere else it orbits - and
    // one that moves far enough, either way, isn't a click
    const down = (e) => {
      // a drag still going is over: its letting go never arrived (released outside the window, say),
      // or another pointer pressed - its handler hears the end, then this press goes on as any other
      if (this.#drag) this.#endDrag(e, true)
      // and takes the camera from a glide
      this.#flight = null
      const pressedAt = at(e)
      this.#press = { id: e.pointerId, x: pressedAt.x, y: pressedAt.y, moved: false }
      const hit = this.lastFrame?.draggable && !(e.pointerType === 'mouse' && e.button !== 0) ? this.pick(e) : null
      const node = hit && nearestAbove(hit.node, 'onDrag')
      if (!hit || !node) {
        this.#orbitPointer?.down(e)
        return
      }
      try { canvas.setPointerCapture(e.pointerId) } catch { /* drags still work inside the canvas */ }
      const p = at(e)
      const start = hit.point.clone()
      /** @type {import('./scene/Node.js').Drag} */
      const drag = { phase: 'start', hit, node, ray: this.rayAt(p.x, p.y), plane: { normal: new Vec3(0, 1, 0), point: start.clone() },
        start, point: start.clone(), delta: new Vec3(), event: e }
      this.#drag = { drag, id: e.pointerId, x: p.x, y: p.y, press: drag.ray, started: false }
    }
    const click = (e) => {
      // the end of a drag - of a node or of the orbit - isn't a click
      if (this.#press?.moved) {
        this.#press = null
        return
      }
      if (!this.#handlers.click.size && !this.lastFrame?.interactive) return
      const hit = this.pick(e)
      if (hit) for (const fn of handlersAbove(hit.node, 'click')) fn(hit)
      for (const fn of this.#handlers.click) fn(hit, e)
    }
    canvas.addEventListener('pointerdown', down)
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerleave', leave)
    canvas.addEventListener('pointerup', up)
    canvas.addEventListener('pointercancel', up)
    canvas.addEventListener('click', click)
    const wheel = () => { this.#flight = null }
    canvas.addEventListener('wheel', wheel, { passive: true })
    this.#cleanup.push(() => {
      canvas.removeEventListener('wheel', wheel)
      canvas.removeEventListener('pointerdown', down)
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerleave', leave)
      canvas.removeEventListener('pointerup', up)
      canvas.removeEventListener('pointercancel', up)
      canvas.removeEventListener('click', click)
    })

    if (typeof ResizeObserver !== 'undefined') {
      const resize = new ResizeObserver(() => {
        this.resize()
        // draw straight away: a resized canvas is blank until the next draw
        this.render()
      })
      resize.observe(canvas)
      this.#cleanup.push(() => resize.disconnect())
    }
    // the system's reduced-motion setting, followed as it changes
    const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (motion) {
      const follow = () => {
        this.#systemReduced = motion.matches
        this.invalidate()
      }
      this.#systemReduced = motion.matches
      motion.addEventListener?.('change', follow)
      this.#cleanup.push(() => motion.removeEventListener?.('change', follow))
    }
    // an off-screen view (a dashboard tile scrolled away) does no work at all
    if (typeof IntersectionObserver !== 'undefined') {
      const visible = new IntersectionObserver(([entry]) => {
        this.#onScreen = entry.isIntersecting
        if (this.#onScreen) this.invalidate()
      })
      visible.observe(canvas)
      this.#cleanup.push(() => visible.disconnect())
    }
  }

  /**
   * The pointer moved while something is pressed: once it has moved far enough to be a drag, tell
   * the node's handler it started, then where it is on the plane each move.
   * @param {PointerEvent} e @param {{ x: number, y: number }} p
   */
  #moveDrag(e, p) {
    const d = this.#drag
    if (!d || e.pointerId !== d.id) return
    const { drag } = d
    drag.event = e
    drag.ray = this.rayAt(p.x, p.y)
    if (!d.started) {
      if (Math.hypot(p.x - d.x, p.y - d.y) < DRAG_START) return
      d.started = true
      this.canvas.style.cursor = 'grabbing'
      drag.phase = 'start'
      const plane = drag.plane
      drag.node.onDrag?.(drag)
      // a handler that chose another plane drags across that, from where the press meets it
      if (drag.plane !== plane || !drag.plane.point.equals(plane.point) || !drag.plane.normal.equals(plane.normal)) {
        drag.plane = { normal: Vec3.fromInput(drag.plane.normal, 'Drag').normalize(), point: Vec3.fromInput(drag.plane.point, 'Drag') }
        const t = d.press.intersectPlane(drag.plane.normal, drag.plane.point)
        if (t !== null) drag.start.copy(d.press.at(t))
      }
    }
    drag.phase = 'move'
    const t = drag.ray.intersectPlane(drag.plane.normal, drag.plane.point)
    if (t !== null) {
      drag.point = drag.ray.at(t)
      drag.delta.copy(drag.point).sub(drag.start)
    } else drag.point = null
    drag.node.onDrag?.(drag)
    this.invalidate()
  }

  /**
   * The pointer let go: a drag ends, and the click that follows isn't one. A stale drag - another
   * press came first - ends whichever pointer the event is from.
   * @param {PointerEvent} e @param {boolean} [stale]
   */
  #endDrag(e, stale = false) {
    const d = this.#drag
    if (!d || (!stale && e.pointerId !== d.id)) return
    this.#drag = null
    try { this.canvas.releasePointerCapture(d.id) } catch { /* already gone */ }
    if (!d.started) return
    d.drag.phase = 'end'
    d.drag.event = e
    d.drag.node.onDrag?.(d.drag)
    this.canvas.style.cursor = ''
    this.invalidate()
  }

  /** @param {FrameDescription} frame */
  #addAutoLights(frame) {
    if (!this.#noted) {
      this.#noted = true
      console.info('phoria2: the scene has no lights, so the View is lighting it (autoLight: false turns this off)')
    }
    frame.lights.push(this.#autoSky.toFrameLight(), this.#autoSun.toFrameLight())
  }
}

/** Where a camera is and looks, to tell whether the app has moved it. @param {any} camera @returns {number[]} */
function cameraPlace(camera) {
  return [...camera.position, ...(camera.target ?? []), camera.fov ?? camera.height]
}
/** @param {number[]} a @param {number[] | null} b */
const samePlace = (a, b) => !!b && a.length === b.length && a.every((v, i) => v === b[i])

/** A box's eight corners - one point when it is a point. @param {Box3} box @returns {number[][]} */
function corners(box) {
  if (box.isEmpty()) return []
  if (box.min.equals(box.max)) return [box.min.toArray()]
  const out = []
  for (let i = 0; i < 8; i++) out.push([i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]])
  return out
}

// past this many instances or vertices, a drawable is fitted by the box round it all
const FIT_DETAIL = 4000

/**
 * The points a camera draws of a subtree, to fit a view round: the corners of each thing's box, so
 * the empty space between things doesn't count as filled - and closer still, the corners of each
 * instance and the vertices of lines and points, so a cloud of them isn't fitted by the corners of
 * the cube round it.
 * @param {Node} node @param {Camera} camera
 * @param {boolean} [exact] a skinned or morphed mesh by its posed vertices (framing), or its quick box (every frame)
 * @returns {number[][]}
 */
function drawnPoints(node, camera, exact = true) {
  node.updateWorld()
  /** @type {number[][]} */
  const points = []
  node.eachShownTo(camera, (n) => {
    const d = /** @type {any} */ (n)
    if (isInstanced(d) && d.count <= FIT_DETAIL) {
      d.eachInstanceBox((x0, y0, z0, x1, y1, z1) => { points.push(...corners(new Box3([x0, y0, z0], [x1, y1, z1]))) })
    } else if ((d.drawMode === 'lines' || d.drawMode === 'points') && d.geometry.vertexCount <= FIT_DETAIL) {
      // the vertices drawn - every one, when indices pick them
      const g = d.geometry, p = g.positions, m = d.worldMatrix, count = g.indices ? g.vertexCount : g.drawnVertices
      for (let i = 0; i < count; i++) {
        const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2]
        points.push([m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]])
      }
    } else points.push(...corners(exact ? n.expandExactBounds(new Box3()) : n.expandBounds(new Box3())))
  })
  return points
}

/** The nearest node at or above this one with a handler of this kind. @param {any} node @param {string} key */
function nearestAbove(node, key) {
  for (let n = node; n; n = n.parent) if (n[key]) return n
  return null
}

/** @typedef {{ position: Vec3, target: Vec3, height?: number }} Place */
/** @typedef {{ from: Place, to: Place, time: number, duration: number }} Flight */

/** Where a camera is, and an orthographic one's view height. @param {any} cam @returns {Place} */
function placeOf(cam) {
  return { position: cam.position.clone(), target: (cam.target ?? new Vec3()).clone(), height: cam.height }
}

/** @param {any} cam @param {Place} place */
function setPlace(cam, place) {
  cam.position.copy(place.position)
  setTarget(cam, place.target)
  if (place.height !== undefined) cam.height = place.height
}

// How many labels asking whether they are hidden make it worth sorting the frame's solids across the
// screen first (Raycaster.sortForScreen): a pass over every solid, repaid by each ray after it
const SORT_FOR_LABELS = 8

/**
 * A frame's label stats while the labels' code is still loading: none shown yet.
 * @param {number} total @returns {LabelStats}
 */
const waiting = (total) => ({ total, shown: 0, overlapped: 0, dimmed: 0, occluded: 0, offscreen: 0, zoomedOut: 0 })

/** Move a camera's target, keeping the one it has. @param {any} cam @param {Vec3} target */
function setTarget(cam, target) {
  if (cam.target) cam.target.copy(target)
  else cam.target = target.clone()
}

/**
 * Part way from one unit direction to another, along the great circle - by way of a side, when they
 * are opposite and every way round is as short.
 * @param {Vec3} a @param {Vec3} b @param {number} t
 * @returns {Vec3}
 */
function turnBetween(a, b, t) {
  const cos = Math.max(-1, Math.min(1, a.dot(b)))
  if (cos > 0.9999) return a.clone().lerp(b, t).normalize()
  if (cos < -0.9999) {
    const side = Math.abs(a[1]) < 0.9 ? new Vec3(0, 1, 0) : new Vec3(1, 0, 0)
    const mid = a.clone().cross(side).normalize()
    return t < 0.5 ? turnBetween(a, mid, t * 2) : turnBetween(mid, b, t * 2 - 1)
  }
  const angle = Math.acos(cos), s = Math.sin(angle)
  return a.clone().multiplyScalar(Math.sin((1 - t) * angle) / s).add(b.clone().multiplyScalar(Math.sin(t * angle) / s))
}

/**
 * The handlers a label answers: those of a Label node that has its own, or those of the instance or
 * point it labels.
 * @param {import('./frame.js').FrameLabel} label @param {'hover' | 'click'} event @returns {Function[]}
 */
function labelHandlers(label, event) {
  if (label.index === null && !label.node.handlersFor(event).length) return []
  return handlersAbove(label.node, event)
}

/**
 * A node's hover or click handlers and its ancestors', nearest first: each one's own, then its listeners.
 * @param {any} node @param {'hover' | 'click'} event @returns {Function[]}
 */
function handlersAbove(node, event) {
  const list = []
  for (let n = node; n; n = n.parent) list.push(...n.handlersFor(event))
  return list
}

/** @param {HTMLCanvasElement | string | undefined} canvas @returns {HTMLCanvasElement} */
function resolveCanvas(canvas) {
  if (canvas === undefined) {
    const c = document.createElement('canvas')
    Object.assign(c.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh', display: 'block' })
    document.body.append(c)
    return c
  }
  if (typeof canvas === 'string') {
    const el = document.querySelector(canvas)
    if (!el) fail('View', `canvas '${canvas}' not found`)
    if (!(el instanceof HTMLCanvasElement)) fail('View', `'${canvas}' is a <${el.tagName.toLowerCase()}>, not a <canvas>`)
    return el
  }
  if (!(canvas instanceof HTMLCanvasElement)) fail('View', `'canvas' must be a <canvas> element or a selector, got ${describe(canvas)}`)
  return canvas
}

/**
 * Debug options checked: true for everything but normals, false or null for none.
 * @param {boolean | DebugOptions | null} v
 * @returns {Required<DebugOptions> | null}
 */
function debugOptions(v) {
  if (v === false || v === null) return null
  if (v === true) return { ...DEBUG_ALL }
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('View', `'debug' is true, false or { ${DEBUG_OPTIONS.join(', ')} }, got ${describe(v)}`)
  checkOptions('View', v, DEBUG_OPTIONS, { helpers: "list what to draw: { lights: true, bounds: true, ... }", fps: "use 'stats: true'", wireframe: "use new Lines({ geometry: edges(geometry) }) for a wireframe" }, 'debug')
  /** @type {any} */
  const o = {}
  for (const key of DEBUG_OPTIONS) {
    const value = /** @type {any} */ (v)[key]
    if (value === undefined) o[key] = false
    else if (key === 'bounds' || key === 'normals') o[key] = value === 'hovered' ? 'hovered' : checkBool(key, value, "true, false or 'hovered'")
    else if (key === 'shadows') o[key] = value === 'texels' ? 'texels' : checkBool(key, value, "true, false or 'texels'")
    else if (key === 'stats') o[key] = value === true ? 'top-left' : value === false ? false : checkOneOf('View', 'debug.stats', value, CORNERS)
    else o[key] = checkBool(key, value, 'true or false')
  }
  return o
}

/** @param {string} key @param {unknown} v @param {string} expected */
function checkBool(key, v, expected) {
  if (typeof v !== 'boolean') fail('View', `debug.${key} is ${expected}, got ${describe(v)}`)
  return v
}
