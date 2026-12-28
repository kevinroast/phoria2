// What every perf scene shares: the page's stage and results table, timing with the GPU waited for,
// recording a result, a picture of each library's frame (?pictures, to see both draw the same
// thing), and plain phoria2 and three.js setups lit the same way. Like for like: both tone map with
// Khronos PBR Neutral at 800 x 600 and pixel ratio 1, and light intensities match (three.js's are π
// times phoria2's, its physical units against phoria2's).
import * as P from 'phoria2'
import * as THREE from 'three'

export const WIDTH = 800, HEIGHT = 600
export const stage = /** @type {HTMLElement} */ (document.getElementById('stage'))
const table = /** @type {HTMLTableElement} */ (document.getElementById('results'))

/**
 * What the run found, read by perf/run.mjs: results, the environment, and - with ?pictures - a PNG
 * of each scene as each library drew it.
 * @type {{ done: boolean, results: { scene: string, metric: string, unit: string, phoria2: number | null, three: number | null }[], env: Record<string, string>, pictures: Record<string, string> }}
 */
export const perf = { done: false, results: [], env: {}, pictures: {} }
// @ts-ignore - read by perf/run.mjs
window.__perf = perf
const params = new URLSearchParams(location.search)
const wantPictures = params.has('pictures')

// ?cold: every fragment shader made new to the graphics driver, for both libraries. A driver keeps
// the shaders it has compiled on disk, across browser profiles, so a "build + first frame" is quick
// for shaders it has met and slow for those it hasn't - a library whose shaders changed since the
// last run is timed cold against one timed warm. Here each shader gets a test no compiler can fold
// away, with a number of this run's own, so nothing is in any cache. It is never true, but a discard
// in every shader can cost a frame a little: use it for first-frame times, not frame times.
export const cold = params.has('cold')
// ?warm: the pass perf/run.mjs makes before the timed one - every scene built, by both libraries, so
// the driver has compiled every shader; nothing it measures is kept, so frames are drawn only briefly
export const warming = params.has('warm')
// ?nonce=n gives the shaders a number of your choosing: new to the driver the first time, met after -
// how the warm pass is checked (run.mjs --nonce)
const nonce = params.get('nonce') ?? (cold ? (Math.random() * 1e6 + 1).toFixed(3) : null)
if (nonce) {
  const proto = WebGL2RenderingContext.prototype, source = proto.shaderSource
  proto.shaderSource = function (shader, text) {
    if (this.getShaderParameter(shader, this.SHADER_TYPE) === this.FRAGMENT_SHADER) {
      text = text.replace(/void\s+main\s*\(\s*\)\s*\{/, (m) => `${m} if (gl_FragCoord.x < -${nonce}) discard;`)
    }
    return source.call(this, shader, text)
  }
}

const pixel = new Uint8Array(4)
/** Wait for the GPU: reading a pixel back can't finish before the drawing has. @param {WebGL2RenderingContext} gl */
export const sync = (gl) => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
export const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1]
export const nextFrame = () => new Promise((r) => setTimeout(r, 0))

// How a frame is timed: drawn flat out for a second or more, with a wait for the GPU after every ten
// frames, and the median of the later half of those tens taken. Timed one frame at a time in a burst
// of thirty - as this did until December 2026 - a short frame's reading was mostly not the frame: the
// clock steps by 0.1 ms, each wait costs about a tenth of a millisecond whatever was drawn, and a GPU
// kept busy for 30 ms at a time changes its speed over a long run (a 1 ms frame has read 2.6 ms).
// Every row is timed this way, long frames too, so that the two libraries in a row never differ in
// how they were timed. What it reads is frames a second turned upside down: the JavaScript of one
// frame may run while the GPU draws the one before, as in an app, so a frame of 2 ms of each reads
// nearer 2 ms than 4.
const STEADY_MS = warming ? 150 : 1000
const PER_WAIT = 10
// and at least this many tens, however long the frame
const LEAST = warming ? 1 : 4

/**
 * Median ms of fn(), drawn flat out with the GPU waited for after every ten.
 * @param {() => void} fn @param {WebGL2RenderingContext | WebGL2RenderingContext[]} contexts every context drawn
 */
export async function frames(fn, contexts) {
  const all = [contexts].flat()
  const syncAll = () => all.forEach(sync)
  // a wait is one read a context: with twenty contexts, twenty times the frames between waits
  const per = PER_WAIT * all.length
  for (let i = 0; i < 3; i++) fn()
  syncAll()
  const each = []
  const start = performance.now()
  let last = start
  while (last - start < STEADY_MS || each.length < LEAST) {
    for (let i = 0; i < per; i++) fn()
    syncAll()
    const now = performance.now()
    each.push((now - last) / per)
    last = now
    // a long frame's tens: the page gets a turn between them
    if (now - start > STEADY_MS) await nextFrame()
  }
  await nextFrame()
  return median(each.slice(each.length >> 1))
}

/**
 * What a frame leaves for the garbage collector: the median growth of the JS heap over fn(), in KB -
 * frames a collection ran in (the heap shrank) left out. Garbage is what makes frames uneven: a
 * collection is a pause, and the more a frame makes the more often they come. Null where the
 * browser doesn't report its heap exactly - Chrome does with --enable-precise-memory-info, which
 * perf/run.mjs passes; a page opened by hand reads it rounded, so the rows stay empty there.
 * @param {() => void} fn a frame's work @param {number} [n]
 * @returns {Promise<number | null>}
 */
export async function garbage(fn, n = 90) {
  if (!preciseHeap() || warming) return null
  for (let i = 0; i < 5; i++) fn()
  // reading the heap's size makes a little garbage itself: taken off
  const reading = heapGrowth(() => {}, 30)
  const grown = heapGrowth(fn, n)
  await nextFrame()
  return grown === null ? null : Math.max(0, grown - (reading ?? 0)) / 1024
}

// performance.memory is a snapshot, made anew at each read
const heapNow = () => /** @type {any} */ (performance).memory.usedJSHeapSize

/** The median growth of the heap over fn(), in bytes; null if a collection ran every time. @param {() => void} fn @param {number} n */
function heapGrowth(fn, n) {
  const grown = []
  for (let i = 0; i < n; i++) {
    const before = heapNow()
    fn()
    const after = heapNow()
    if (after >= before) grown.push(after - before)
  }
  return grown.length ? median(grown) : null
}

/** @type {boolean | undefined} */
let precise
/** Does the heap's size read exactly? Rounded, a small allocation doesn't move it. */
function preciseHeap() {
  if (precise !== undefined) return precise
  if (!(/** @type {any} */ (performance).memory)) return (precise = false)
  const before = heapNow()
  // a few hundred bytes: seen at once when exact, lost in the rounding when not
  const kept = [new Array(32).fill(0), { a: 1, b: 2 }]
  precise = heapNow() !== before && kept.length === 2
  return precise
}

/** @param {number} w @param {number} h @param {number} [x] @param {number} [y] */
export function canvas(w = WIDTH, h = HEIGHT, x = 0, y = 0) {
  const c = document.createElement('canvas')
  Object.assign(c.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` })
  stage.append(c)
  return c
}

/** @param {string} scene @param {string} metric @param {string} unit @param {number | null} phoria2 @param {number | null} three */
export function record(scene, metric, unit, phoria2, three) {
  perf.results.push({ scene, metric, unit, phoria2, three })
  const row = table.insertRow()
  const cell = (text, win = false) => {
    const td = row.insertCell()
    td.textContent = text
    if (win) td.className = 'win'
  }
  const fmt = (v) => (v === null ? '-' : v >= 100 ? v.toFixed(0) : v.toFixed(2))
  cell(scene)
  cell(metric)
  cell(unit)
  const better = phoria2 !== null && three !== null ? (phoria2 <= three ? 'p' : 't') : ''
  cell(fmt(phoria2), better === 'p')
  cell(fmt(three), better === 't')
  cell(phoria2 && three ? `${(three / phoria2).toFixed(1)}x` : '')
}

/**
 * With ?pictures, keep what a canvas shows - called straight after drawing, before the browser
 * presents and clears it. @param {string} name @param {HTMLCanvasElement} c
 */
export function picture(name, c) {
  if (wantPictures) perf.pictures[name] = c.toDataURL('image/png')
}

/**
 * The renderer's next onReady - a part loaded, or every shader compiled - or the timeout, whichever
 * comes first; its own handler, if it has one, still hears it.
 * @param {any} renderer @param {number} ms
 */
function nextReady(renderer, ms) {
  const before = renderer.onReady
  return new Promise((r) => {
    const done = () => {
      renderer.onReady = before
      r(undefined)
    }
    renderer.onReady = () => {
      before?.()
      done()
    }
    setTimeout(done, ms)
  })
}

/**
 * Draw until the picture is complete - every shader compiled - and the GPU done. While shaders
 * compile it waits to be told they're ready, as a View does, rather than drawing over and over.
 * @param {any} view
 */
export async function firstPicture(view) {
  view.render()
  while (view.renderer.info.compiling) {
    await nextReady(view.renderer, 100)
    view.render()
  }
  sync(view.renderer.gl)
}

/**
 * Draw until nothing more is coming: no shader compiling, and no part loaded since the last frame
 * (shadows, effects, an environment's prefiltering - each loads the first time a scene has one).
 * Resolves with the time the last frame that changed anything was done.
 * @param {any} view
 * @returns {Promise<number>}
 */
export async function complete(view) {
  const renderer = view.renderer, before = renderer.onReady
  let loaded = true, done = performance.now()
  /** @type {(() => void) | null} */
  let wake = null
  renderer.onReady = () => {
    loaded = true
    wake?.()
    before?.()
  }
  for (let i = 0; i < 400 && (loaded || renderer.info.compiling); i++) {
    loaded = false
    view.render()
    sync(renderer.gl)
    done = performance.now()
    // shaders: drawn again when the renderer says they're ready (onReady), as a View does - not over
    // and over meanwhile, which in a big scene keeps the main thread from the very loads and compile
    // checks being waited for; otherwise wait for a part to load - drawn again the moment one does,
    // or, with nothing coming, finished (that last wait isn't counted)
    if (renderer.info.compiling) await new Promise((r) => { wake = r; setTimeout(r, 100) })
    else await new Promise((r) => { wake = r; setTimeout(r, 300) })
    wake = null
  }
  renderer.onReady = before
  return done
}

/** A phoria2 view at 800 x 600, drawn when asked, with a sky light and a sun. */
export function phoriaView(c, camera = { position: [0, 140, 300], target: [0, 0, 0] }) {
  const view = phoriaBare(c, camera)
  view.scene.add(new P.HemisphereLight({ sky: '#ffffff', ground: '#444444', intensity: 0.6 }))
  view.scene.add(new P.DirectionalLight({ direction: [-1, -2, -1], intensity: 1.4 }))
  return view
}

/**
 * A phoria2 view with no lights of its own, on black - as three.js clears, so both fill every pixel.
 * @param {HTMLCanvasElement} c @param {object} camera @param {object} [options]
 */
export function phoriaBare(c, camera, options = {}) {
  return new P.View({ canvas: c, renderMode: 'manual', pixelRatio: 1, autoLight: false, background: '#000000', camera: { ...camera, far: 2000 }, ...options })
}

/**
 * Wait until a GPU pick answers: the picking code loads, and its shaders compile in the background,
 * on first use - until then pickAsync() gives undefined, and timing it times nothing.
 * @param {View} view @param {number[]} point
 */
export async function pickReady(view, [x, y]) {
  for (let i = 0; i < 200; i++) {
    view.render()
    const request = view.renderer.pickAsync(/** @type {any} */ (view.lastFrame), x, y)
    if (request !== undefined) return void await request
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('picking was not ready in 5 seconds')
}

/** The three.js side: a renderer, a scene with a sky light and a sun, and a camera. */
export function threeRenderer(c) {
  const t = threeBare(c, [0, 140, 300])
  t.scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 0.6 * Math.PI))
  const sun = new THREE.DirectionalLight(0xffffff, 1.4 * Math.PI)
  sun.position.set(1, 2, 1)
  t.scene.add(sun)
  return t
}

/**
 * A three.js renderer, scene and camera with no lights. @param {HTMLCanvasElement} c
 * @param {number[]} position @param {number[]} [target]
 */
export function threeBare(c, position, target = [0, 0, 0]) {
  const renderer = new THREE.WebGLRenderer({ canvas: c, antialias: true })
  // phoria2's default tone mapping, so both do the same work per pixel
  renderer.toneMapping = THREE.NeutralToneMapping
  renderer.setPixelRatio(1)
  renderer.setSize(parseFloat(c.style.width), parseFloat(c.style.height), false)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(50, parseFloat(c.style.width) / parseFloat(c.style.height), 0.1, 2000)
  camera.position.set(position[0], position[1], position[2])
  camera.lookAt(target[0], target[1], target[2])
  return { renderer, scene, camera, gl: /** @type {WebGL2RenderingContext} */ (renderer.getContext()) }
}

/** A white disc, for three.js round points. */
export function roundSprite() {
  const c = document.createElement('canvas')
  c.width = c.height = 32
  const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'))
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  ctx.arc(16, 16, 15.5, 0, Math.PI * 2)
  ctx.fill()
  return new THREE.CanvasTexture(c)
}

export function disposeThree(t) {
  t.renderer.dispose()
  t.renderer.forceContextLoss()
  t.renderer.domElement.remove()
}

/** n positions in a cube 200 across, the same every run. @param {number} n */
export function cloud(n) {
  const positions = new Float32Array(n * 3)
  let seed = 1
  for (let i = 0; i < positions.length; i++) {
    seed = (seed * 16807) % 2147483647
    positions[i] = (seed / 2147483647 - 0.5) * 200
  }
  return positions
}

/** A camera position on a circle round the middle, a little further on each call. @param {number} [radius] @param {number} [height] */
export function orbiter(radius = 300, height = 140) {
  let a = 0
  return () => {
    a += 0.01
    return [Math.sin(a) * radius, height, Math.cos(a) * radius]
  }
}

/** Seeded random numbers in [0, 1), the same every run. @param {number} [seed] */
export function random(seed = 7) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}
