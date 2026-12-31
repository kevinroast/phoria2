import * as mat3 from '../math/mat3.js'
import * as mat4 from '../math/mat4.js'
import { Geometry } from '../geometry/Geometry.js'
import { Material } from '../material/Material.js'
import { ACCUMULATE_FRAGMENT, CLIP_ONLY_FRAGMENT, ENCODE_FRAGMENT, FULLSCREEN_VERTEX, MESH_VERTEX } from './shaders.js'
import { hookFailed, setHookUniforms } from './hooks.js'
import { setPlacementUniforms, setShapeUniforms, shapeDefines } from './shape.js'
import { isGlass, nextStamp, setUniformsOf } from '../material/features.js'
import { chooseProgram, materialMemo, shedProgram } from './selection.js'
import { GLState } from './glstate.js'
import { collect, holdFrame, solidItems } from '../frame.js'
import { PerspectiveCamera } from '../scene/cameras.js'
import { Box3 } from '../value/Box3.js'
import { checkNumber, checkOneOf, checkOptions, checkRange, describe, fail, warnOnce } from '../validate.js'
import { GLContext } from './context.js'
import { forgetBindings } from './programs.js'
import { uvMatrix } from './resources.js'
import { blit } from './targets.js'
import { drawKind } from '../scene/kinds.js'
import { fogLight, TONE_MAPPING } from './tone.js'


/** @import { FrameDescription, DrawItem, FrameLight, FrameCap } from '../frame.js' */
/** @import { Scene } from '../scene/Scene.js' */
/** @import { Camera } from '../scene/cameras.js' */
/** @import { Texture } from '../material/Texture.js' */
/** @import { Environment, Passes } from './passes.js' */
/** @import { GPUHit } from './picking.js' */
/** @import { TextBatch } from './text.js' */
/** @import { ShadowMap } from './passes.js' */
/** @import { Occlusion } from './effects.js' */
/** @import { Target } from './targets.js' */
/** @import { RenderTexture } from '../material/RenderTexture.js' */
/** @import { Ltc } from './ltc.js' */
/** @import { Vec3 } from '../value/Vec3.js' */

/**
 * What one frame is drawn with - worked out at its start and passed down, not kept on the renderer,
 * so a frame can be drawn inside another (into a texture) without either overwriting the other.
 * @typedef {object} FrameState
 * @property {boolean} wait complete: wait for shaders rather than leave what is compiling out
 * @property {boolean} linear drawn in linear light into float targets, encoded to sRGB at the end
 * @property {number} width @property {number} height the pixels drawn
 * @property {Environment | null} environment the prefiltered environment, when it is an HDR image
 * @property {Map<import('../frame.js').FrameProbe, Environment> | null} probes the frame's reflection probes whose pictures are taken, each as an environment
 * @property {ShadowMap[]} shadows directional, spot and point, for the meshes that receive them
 * @property {Record<string, any>} lights the lights' uniforms
 * @property {string[]} lightDefines the light counts and environment, compiled into lit programs
 * @property {boolean} studio lit by the built-in studio environment
 * @property {Ltc | null} ltc rect-area lights' tables, once loaded - when the frame has one
 * @property {WebGLTexture | null} more the many small lights past the punctual limit, as a texture - when the frame has any
 * @property {Occlusion | null} occlusion ambient occlusion, for the lit opaque meshes
 * @property {{ light: number[], rest: number[] } | null} fogLight the light the tone map turns into the fog's colour, and what to add at full fog to reach it (tone.js fogLight) - lit
 *   surfaces are fogged in light, towards it
 * @property {WebGLTexture | null} behind the picture behind the see-through things - the opaque ones
 *   drawn - mipmapped, for glass to bend; taken when the frame has glass
 * @property {WebGLTexture | null} glassBack the back surfaces of the solid glass being drawn (#glassBack), or null
 * @property {WebGLTexture | null} glassSelf the one-sided glass being drawn: its own nearest depth, so
 *   only its nearest surface draws - a vase's foot not over its bulb, whatever order they are in
 * @property {boolean} smoothCuts solid cut-outs (alphaTest) have their edges smoothed by the samples they
 *   cover - alpha to coverage: where the picture is multisampled and has a background, so its alpha is 1
 *   all over and the cut-outs needn't write theirs (they'd leave a see-through fringe)
 * @property {number} serial this drawing's number: a material's memo (selection.js) is kept from frame to frame, and
 *   checked - and given this drawing's programs - by its first draw of each
 * @property {number} stamp the frame's number: its materials' features (frameMask) as collect found them for its
 *   sort, so the first draw of each doesn't find them again
 * @property {Map<string, Map<number, import('./selection.js').Chosen>>} programs
 *   the programs found this frame, by a material's features (their key), then the draw's signature -
 *   shared by materials alike, so a thousand materials of one kind work out their program once
 */

/**
 * Where a frame is drawn instead of the canvas: a framebuffer, and its size. An `srgb` target encodes
 * what is written into it itself (SRGB8_ALPHA8), so the frame is drawn in linear light into it.
 * `multisampled`: its pixels have several samples each, so a cut-out's edge can be smoothed by them.
 * @typedef {{ framebuffer: WebGLFramebuffer, width: number, height: number, srgb?: boolean, multisampled?: boolean }} RenderTarget
 */

/**
 * A refine sample: one of the pictures a still view averages. `index` counts from 0, the first
 * replacing what the average held; `show` draws the average, through the post chain, where the
 * frame would have been drawn - otherwise what is there stays.
 * @typedef {{ index: number, show: boolean }} Accumulate
 */

/**
 * A step of the picture's post chain: it reads the picture so far and draws into `output`.
 * @typedef {{ run: (picture: WebGLTexture, output: WebGLFramebuffer | null) => void, linear: boolean }} PostStep
 *   linear: what it draws is still in linear light (so the target between it and the next is float)
 */

/** @typedef {'aces' | 'neutral' | 'none'} ToneMapping */

/**
 * Glow round the bright parts of the picture - emissive materials, additive points and lines, lit
 * highlights - as light spills round them through a lens.
 * @typedef {object} BloomOptions
 * @property {number} [strength] how much glow is added (default 1)
 * @property {number} [radius] 0 - 1: how far it spreads (default 0.6)
 * @property {number} [threshold] how bright the light behind a colour has to be for it to glow, after
 *   the exposure: 1 is a white surface in full light (default 0.6). Above it the glow grows with the
 *   light, levelling off - an emissive at 8 glows more than one at 2, though both show near white,
 *   and a polished surface mirroring a light doesn't swamp the picture. Colours that
 *   aren't lit (unlit materials, points, lines) count as they show: white is 1
 */

/**
 * @typedef {object} WebGLRendererOptions
 * @property {HTMLCanvasElement | OffscreenCanvas} canvas
 * @property {boolean} [shared] draw with the page's one shared WebGL context and copy the picture to
 *   this canvas, instead of giving the canvas a context of its own - for pages with many views
 *   (browsers allow about 16 live contexts). The View decides this; see its 'context' option.
 * @property {boolean} [antialias] multisampling (default true; a shared context always has it)
 * @property {boolean} [outlineAntialias] soft-edged outlines with round corners (default: as antialias)
 * @property {ToneMapping} [toneMapping] how lit colours are mapped to the screen: 'neutral' keeps colours
 *   true (Khronos PBR Neutral, the default), 'aces' is filmic, 'none' clips
 * @property {number} [exposure] (default 1)
 * @property {number} [pixelRatio] drawing buffer pixels per CSS pixel (default 1; View sets it)
 * @property {boolean | BloomOptions} [bloom] glow round bright parts (default off); loads its code the first time
 * @property {boolean | AmbientOcclusionOptions} [ambientOcclusion] shading in the creases (default off);
 *   loads its code the first time
 * @property {boolean | GroundShadowOptions} [groundShadow] a soft shadow on the ground under the solids
 *   (default off); loads its code the first time
 * @property {boolean} [fxaa] smooth jagged edges with a pass over the finished picture - for edges
 *   multisampling misses (cut-outs, thin lines, shader detail) or when antialias is off (default off)
 */

const OPTIONS = ['canvas', 'shared', 'antialias', 'outlineAntialias', 'toneMapping', 'exposure', 'pixelRatio', 'bloom', 'ambientOcclusion', 'groundShadow', 'fxaa']
const BLOOM = { strength: 1, radius: 0.6, threshold: 0.6 }
/** What bloom: { ... } takes, and hints for names people reach for instead. */
export const BLOOM_OPTIONS = Object.keys(BLOOM)
export const BLOOM_HINTS = { intensity: "use 'strength'", amount: "use 'strength'", size: "use 'radius'", blur: "use 'radius'" }
const HINTS = { alpha: 'the canvas is always transparent where the scene has no background' }

/**
 * Bloom options as settings: true for the defaults, false or null for none.
 * @param {string} owner @param {boolean | BloomOptions | null | undefined} value
 * @returns {Required<BloomOptions> | null}
 */
export function bloomSettings(owner, value) {
  // bloom takes any number and clamps it when drawing: one out of range is warned of, not thrown
  return effectSettings(owner, 'bloom', value, BLOOM, BLOOM_HINTS, { strength: [0, Infinity], radius: [0, 1], threshold: [0, Infinity] }, true)
}
/**
 * Shading in the creases: ambient and environment light dimmed where surfaces close in on each other
 * - corners, gaps, where things meet the ground - worked out from the depth of the picture.
 * Direct light from the lights is left alone, and so are unlit materials, points and lines.
 * @typedef {object} AmbientOcclusionOptions
 * @property {number} [strength] how dark the creases get (default 1)
 * @property {number} [radius] how far round each point to look for what hides it, in world units
 *   (default: about a twentieth of the size of the scene's solids)
 */

/**
 * A soft shadow on the ground under the scene's solids, darkest where they touch it - the product
 * viewer's floor shadow, with no light needed. Every opaque mesh casts it but those that only
 * receive shadows (`receiveShadow` on, `castShadow` off - floors).
 * @typedef {object} GroundShadowOptions
 * @property {number} [opacity] 0 - 1: how dark it is where things touch the ground (default 0.6)
 * @property {number} [softness] 0 - 1: how blurred it is (default 0.5)
 * @property {number} [height] how far above the ground something still casts, in world units
 *   (default: half the size of the solids)
 * @property {number} [y] the ground's height (default: the bottom of the solids)
 * @property {number} [size] how wide the shadow's square is, in world units (default: from the solids)
 */

const AMBIENT_OCCLUSION = { strength: 1, radius: /** @type {number | null} */ (null) }
const GROUND_SHADOW = { opacity: 0.6, softness: 0.5, height: /** @type {number | null} */ (null), y: /** @type {number | null} */ (null), size: /** @type {number | null} */ (null) }
/** What ambientOcclusion: { ... } takes, and hints for names people reach for instead. */
export const AMBIENT_OCCLUSION_OPTIONS = Object.keys(AMBIENT_OCCLUSION)
export const AMBIENT_OCCLUSION_HINTS = { intensity: "use 'strength'", amount: "use 'strength'", distance: "use 'radius'", size: "use 'radius'" }
/** What groundShadow: { ... } takes, and hints for names people reach for instead. */
export const GROUND_SHADOW_OPTIONS = Object.keys(GROUND_SHADOW)
export const GROUND_SHADOW_HINTS = { intensity: "use 'opacity'", strength: "use 'opacity'", darkness: "use 'opacity'", blur: "use 'softness'", far: "use 'height'", distance: "use 'height'", width: "use 'size'" }

/**
 * An effect's options as settings: true for the defaults, false or null for none.
 * @template {Record<string, number | null>} T
 * @param {string} owner @param {string} name @param {unknown} value @param {T} defaults
 * @param {Record<string, string>} hints @param {Record<string, [number, number]>} ranges
 * @param {boolean} [warnOutOfRange] warn of a number out of its range rather than throw - for settings
 *   that take any number and are drawn as the nearest in range
 * @returns {T | null}
 */
function effectSettings(owner, name, value, defaults, hints, ranges, warnOutOfRange = false) {
  if (value === undefined || value === null || value === false) return null
  if (value === true) return { ...defaults }
  const keys = Object.keys(defaults)
  if (typeof value !== 'object' || Array.isArray(value)) fail(owner, `${name} is true, false or { ${keys.join(', ')} }, got ${describe(value)}`)
  checkOptions(`${owner} ${name}`, value, keys, hints)
  const settings = /** @type {Record<string, number | null>} */ ({ ...defaults })
  for (const key of keys) {
    const v = /** @type {Record<string, unknown>} */ (value)[key]
    if (v === undefined || (v === null && defaults[key] === null)) continue
    const [min, max] = ranges[key] ?? [-Infinity, Infinity]
    const n = checkNumber(`${owner} ${name}`, key, v)
    if (warnOutOfRange && (n < min || n > max)) warnOnce(value, `${owner} ${name}: '${key}' is ${max === Infinity ? `${min} or more` : `from ${min} to ${max}`}, got ${n} - drawn as the nearest that is`)
    settings[key] = warnOutOfRange ? n : checkRange(`${owner} ${name}`, key, n, min, max)
  }
  return /** @type {T} */ (settings)
}

/**
 * Ambient occlusion options as settings: true for the defaults, false or null for none.
 * @param {string} owner @param {boolean | AmbientOcclusionOptions | null | undefined} value
 * @returns {typeof AMBIENT_OCCLUSION | null}
 */
export function ambientOcclusionSettings(owner, value) {
  return effectSettings(owner, 'ambientOcclusion', value, AMBIENT_OCCLUSION, AMBIENT_OCCLUSION_HINTS, { strength: [0, Infinity], radius: [0, Infinity] })
}

/**
 * Ground shadow options as settings: true for the defaults, false or null for none.
 * @param {string} owner @param {boolean | GroundShadowOptions | null | undefined} value
 * @returns {typeof GROUND_SHADOW | null}
 */
export function groundShadowSettings(owner, value) {
  return effectSettings(owner, 'groundShadow', value, GROUND_SHADOW, GROUND_SHADOW_HINTS, { opacity: [0, 1], softness: [0, 1], height: [0, Infinity], size: [0, Infinity] })
}

// the shift of soft shadows' blue noise in a frame that sets none - any but a refine sample
const NO_SHIFT = [0, 0]
/** @type {import('./passes.js').ShadowMap[]} */
const NO_SHADOWS = []
/** Glass, which bends what is behind it - its material's lit transmission. @param {DrawItem} item */
const refracts = (item) => isGlass(item.material) && item.node.drawMode === 'triangles'
/** Glass with one side: a solid piece, drawn by its nearest surface only. @param {DrawItem} item */
const solidGlass = (item) => refracts(item) && !item.material.doubleSided && drawKind(item.node) === 'mesh'
// The shapes that are one surface thick whichever way they are seen - convex, or flat - by the
// generator that made them (a geometry's `source`, gone once its vertices are edited)
const ONE_SURFACE = new Set(['box', 'roundedBox', 'sphere', 'icosphere', 'cylinder', 'plane'])
/**
 * Solid glass that needs its own depth drawn first to find its nearest surface (#glassSelf): any but
 * a shape of ONE_SURFACE as it was made - with its back faces left out, such a shape has one surface
 * at each pixel already, and a pass of its own for every glass ball would find what is plain. Moved
 * by a vertex hook, a skin or blend shapes, a shape may fold over itself, and instances stand in
 * front of one another: those get the pass.
 * @param {DrawItem} item
 */
const ownDepthGlass = (item) => {
  if (!solidGlass(item)) return false
  const source = item.geometry.source
  return !(source && ONE_SURFACE.has(source.type) && !item.instances && !item.material.shader?.vertex && !item.geometry.deform)
}
/**
 * Solid glass that bends twice - where light goes in, and again where it leaves by its back surface,
 * drawn first to find it (#glassBack): a piece with a thickness of its own - a thickness map's glass
 * where the map says it is thick (the shader's to judge). Not a thin wall, which only shifts what is
 * behind; nor one with something solid inside it (holds), which is in front of its back surface.
 * @param {DrawItem} item
 */
const backGlass = (item) => solidGlass(item) && !item.holds && item.material.thickness > 0 && !item.material.thinWalled
// The most times a frame takes the picture behind glass again, for glass seen through glass
const GLASS_LAYERS = 8
const WHOLE = [-Infinity, -Infinity, Infinity, Infinity]
/**
 * Where a draw is on the screen at most: its bounding sphere's rectangle, in clip coordinates - the
 * whole screen when its bounds aren't known, or reach the camera.
 * @param {DrawItem} item @param {ArrayLike<number>} vp @returns {number[]}
 */
function screenRect(item, vp) {
  const r = item.reach ?? -1, x = item.x, y = item.y, z = item.z
  if (r < 0 || x === undefined || y === undefined || z === undefined) return WHOLE
  const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15]
  // an orthographic view's w is 1 everywhere; otherwise its nearest point's
  const near = vp[3] === 0 && vp[7] === 0 && vp[11] === 0 ? w : w - r
  if (near <= 1e-6) return WHOLE
  const cx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w, cy = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w
  const rx = r * Math.sqrt(vp[0] * vp[0] + vp[4] * vp[4] + vp[8] * vp[8]) / near, ry = r * Math.sqrt(vp[1] * vp[1] + vp[5] * vp[5] + vp[9] * vp[9]) / near
  return [cx - rx, cy - ry, cx + rx, cy + ry]
}
const overlaps = (/** @type {number[]} */ a, /** @type {number[]} */ b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
// renderers made, so each keeps its own refine average in a shared context's pool
let renderers = 0
// the step out of linear light, at the end of a linear frame's chain
const ENCODE = /** @type {[string, string]} */ ([FULLSCREEN_VERTEX, ENCODE_FRAGMENT])
// a refine sample into the running average
const ACCUMULATE = /** @type {[string, string]} */ ([FULLSCREEN_VERTEX, ACCUMULATE_FRAGMENT])
// a level of the picture behind glass, half the one above: four taps 0.75 of a texel out each way,
// so each row and column of the 4 x 4 block under it counts 1, 3, 3, 1. Level after level that adds
// up to a smooth blur, where generateMipmap's 2 x 2 averages leave blocks and ripples along edges
// that sweep about as the picture moves
const BEHIND_DOWN = /** @type {[string, string]} */ ([FULLSCREEN_VERTEX, /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uTexel;
out vec4 fragColor;
void main() {
  vec2 d = uTexel * 0.75;
  fragColor = (texture(uSource, vUv - d) + texture(uSource, vUv + vec2(d.x, -d.y)) +
               texture(uSource, vUv + vec2(-d.x, d.y)) + texture(uSource, vUv + d)) * 0.25;
}
`])
/**
 * The traits of the draw being chosen a program (selection.js) - one object, filled for each draw.
 * @type {import('./selection.js').DrawTraits}
 */
const TRAITS = { kind: 'mesh', item: /** @type {any} */ (null), sprites: false, receives: false, shadows: [], fog: null, shadowTexels: false, ssao: null, behind: false, self: false, back: false, smooth: false, probe: false }

// a probe of the whole scene: its box so far off that what it reflects is seen as from the probe
const PROBE_FAR_MIN = [-1e7, -1e7, -1e7], PROBE_FAR_MAX = [1e7, 1e7, 1e7]
// the six ways a probe looks, and which way is up in each
const PROBE_FACES = /** @type {[number, number, number][][]} */ ([[[1, 0, 0], [0, 1, 0]], [[-1, 0, 0], [0, 1, 0]], [[0, 1, 0], [0, 0, -1]], [[0, -1, 0], [0, 0, 1]], [[0, 0, 1], [0, 1, 0]], [[0, 0, -1], [0, 1, 0]]])

// counting a cap's faces into the stencil: the solids' surfaces, colour and depth left alone
const CLIP_MASK = /** @type {[string, string]} */ ([MESH_VERTEX, CLIP_ONLY_FRAGMENT])
// a cap: a square on the plane, two units across, facing +Y until it is placed
const CAP_SQUARE = new Geometry({
  positions: [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
  uvs: [0, 0, 1, 0, 1, 1, 0, 1], indices: [0, 2, 1, 0, 3, 2],
})
// what a cap is drawn as - a plain node, never in a scene
const CAP_NODE = /** @type {any} */ ({ drawMode: 'triangles', receiveShadow: true, castShadow: false, renderOrder: 0 })

// The lit shaders' light arrays, by group: each uniform's size a light, and what an unused slot holds.
// A light's group (scene/lights.js) says which it takes a slot in.
const LIGHT_ARRAYS = {
  directional: { uDirectionalDirection: [3, 0], uDirectionalColor: [3, 0] },
  punctual: { uPunctualPosition: [3, 0], uPunctualColor: [3, 0], uPunctualRange: [1, 0], uPunctualDirection: [3, 0], uPunctualCone: [2, 0], uPunctualShadow: [1, -1] },
  rect: { uRectPosition: [3, 0], uRectColor: [3, 0], uRectHalfWidth: [3, 0], uRectHalfHeight: [3, 0], uRectShadow: [1, -1] },
}

/** A light's colour times its intensity, added into `out` at `at`. @param {ArrayLike<number> & { [i: number]: number }} out @param {number} at @param {FrameLight} l @param {ArrayLike<number>} [c] */
function addColor(out, at, l, c = l.color) {
  out[at] += c[0] * l.intensity
  out[at + 1] += c[1] * l.intensity
  out[at + 2] += c[2] * l.intensity
}

/**
 * How each kind of light goes into the lit shaders' uniforms - the sums it adds to, or the slot `i`
 * of its group's arrays it fills. A new kind is a new entry (and its group's arrays, and its shader
 * chunk in shaders.js).
 * @type {Record<FrameLight['kind'], (l: FrameLight, u: Record<string, any>, i: number, frame: FrameDescription) => void>}
 */
const LIGHT_PACKING = {
  ambient: (l, u) => addColor(u.uAmbient, 0, l),
  hemisphere: (l, u) => {
    addColor(u.uHemisphereSky, 0, l)
    addColor(u.uHemisphereGround, 0, l, l.ground)
  },
  directional: (l, u, i) => {
    const d = /** @type {ArrayLike<number>} */ (l.direction)
    // the shader wants the direction towards the light
    u.uDirectionalDirection.set([-d[0], -d[1], -d[2]], i * 3)
    addColor(u.uDirectionalColor, i * 3, l)
  },
  point: (l, u, i, frame) => {
    u.uPunctualPosition.set(/** @type {ArrayLike<number>} */ (l.position), i * 3)
    addColor(u.uPunctualColor, i * 3, l)
    u.uPunctualRange[i] = l.range ?? 0
    if (l === frame.pointShadow?.light) u.uPointShadowIndex = i
    // a cone wider than any angle: smoothstep(-2, -1, cos) is always 1
    u.uPunctualCone.set([-2, -1], i * 2)
  },
  spot: (l, u, i, frame) => {
    LIGHT_PACKING.point(l, u, i, frame)
    u.uPunctualDirection.set(/** @type {ArrayLike<number>} */ (l.direction), i * 3)
    u.uPunctualShadow[i] = l.shadowTile ?? -1
    const angle = /** @type {number} */ (l.angle)
    u.uPunctualCone.set([Math.cos(angle), Math.cos(angle * (1 - (l.penumbra ?? 0)))], i * 2)
  },
  rect: (l, u, i) => {
    const hw = /** @type {Vec3} */ (l.halfWidth), hh = /** @type {Vec3} */ (l.halfHeight)
    u.uRectPosition.set(/** @type {ArrayLike<number>} */ (l.position), i * 3)
    u.uRectHalfWidth.set(hw, i * 3)
    u.uRectHalfHeight.set(hh, i * 3)
    // what its face gives off: a point light's intensity spread over its area (and PI, as the
    // shader's form factors are a fraction of the half sphere), so its size softens it, not brightens
    const area = 4 * hw.len() * hh.len()
    addColor(u.uRectColor, i * 3, l, l.color.map((c) => c * Math.PI / Math.max(area, 1e-6)))
    u.uRectShadow[i] = l.shadowTile ?? -1
  },
}

/** What drawing or picking a frame says when a later frame has taken its draw items over (frame.js RECORDS). */
const STALE = "phoria2: this frame's draw items were taken over by a later frame - draw or pick the latest frame, or hold a frame that is read later (holdFrame)"

/**
 * The world bounds of a frame's solids - what the effects' default sizes come from.
 * @param {FrameDescription} frame
 */
function solidsBox(frame) {
  const box = new Box3()
  for (const node of frame.solids) node.expandBounds(box)
  for (const node of frame.glassy ?? []) node.expandBounds(box)
  return box
}

/**
 * Draws a scene with WebGL 2. The View creates one; use it directly to drive your own loop:
 *
 *     const renderer = new WebGLRenderer({ canvas })
 *     renderer.setSize(canvas.clientWidth, canvas.clientHeight, devicePixelRatio)
 *     scene.update(dt, t)
 *     renderer.render(scene, camera)
 */
export class WebGLRenderer {
  /** The options it takes, and hints for names people reach for instead. */
  static OPTIONS = OPTIONS
  static HINTS = HINTS
  /** The canvas the picture ends up on. @type {HTMLCanvasElement | OffscreenCanvas} */ canvas
  /** @type {ToneMapping} */ #toneMapping = 'neutral'
  #exposure = 1
  #pixelRatio = 1
  #outlineAntialias = true
  /** A Texture's GL texture - one function, not one made at each draw. @param {any} t */
  #glTexture = (t) => this.#gpu.resources.texture(t)
  #fxaa = false
  /** @type {Required<BloomOptions> | null} */ #bloom = null
  /** @type {typeof AMBIENT_OCCLUSION | null} */ #ambientOcclusion = null
  /** @type {typeof GROUND_SHADOW | null} */ #groundShadow = null
  /**
   * Counts from the last frame and the GPU caches. drawCalls and triangles are the picture's own: what
   * the scene's things take to draw once (render textures' scenes too). totalDrawCalls and
   * totalTriangles are everything the frame sent to the GPU - those, and the scene drawn again for each
   * shadow map and for the depth pass (ambient occlusion, the ground shadow), and the full-screen
   * passes (bloom, tone mapping...): what a slow GPU feels. renderTextures is how many were drawn for it, probes how many reflection probes' pictures were taken;
   * shadowMaps how many shadow maps (a light's, or the ground shadow) were drawn, and shadowMapsKept
   * how many were as the frame before left them - nothing in their light or casters moved; glyphs the
   * letters of GPU labels sent to be drawn over it (those of hidden labels too, which draw nothing).
   */
  info = { drawCalls: 0, triangles: 0, totalDrawCalls: 0, totalTriangles: 0, programs: 0, geometries: 0, textures: 0, compiling: 0, probes: 0, renderTextures: 0, shadowMaps: 0, shadowMapsKept: 0, glyphs: 0 }
  /** Of info.compiling, the draws left out while their GLSL loads (parts.js) - not compiling yet. */
  #waitingForParts = 0
  // The last draw's program and material, in this run of draws. A draw with the same two sets none of
  // the material's uniforms or maps - they are as that draw left them, the textures still bound to
  // their units (nothing else drew between). Forgotten at each run's start; a material can't change
  // within a run - no app code runs between its draws.
  /** @type {import('./programs.js').Program | null} */ #lastProgram = null
  /** @type {Material | null} */ #lastMaterial = null
  /**
   * Called when something the last frame couldn't draw yet is ready - the code for HDR
   * environments, backgrounds and shadows, which loads the first time a scene has one. The View
   * redraws then. @type {(() => void) | null}
   */
  onReady = null

  /** The context drawn with: the canvas's own, or the page's shared one. @type {GLContext} */
  #gpu
  /** With a shared context: the canvas's 2D context, which the picture is copied into. @type {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null} */
  #copy = null
  /** @type {Float32Array} */ #normalMatrix = new Float32Array(9)
  /** The render state the scene's draws set, remembered between them - see glstate.js. @type {GLState | null} */
  #glState = null
  /**
   * Where a material's features send their uniforms: the program drawing it. One for every draw,
   * rather than one made each draw. @type {import('../material/features.js').UniformSink & { program: import('./programs.js').Program | null }}
   */
  #sink = {
    program: null,
    set: (name, value) => this.#sink.program?.set(name, value),
    map: (uniform, texture, transform) => {
      this.#sink.program?.set(uniform, this.#gpu.resources.texture(texture))
      if (transform) this.#sink.program?.set(`${uniform}Uv`, uvMatrix(texture))
    },
  }
  /** Model-view for sorting points back to front. */
  #modelView = new Float32Array(16)
  /** Each splat node's key to its own drawing order (splat-gpu.js), as this renderer sees it. @type {WeakMap<object, object>} */
  #splatKeys = new WeakMap()
  /** A cap's material, by colour, so each colour compiles and uploads once. @type {Map<number, Material>} */ #capMaterials = new Map()
  /** Its refine average's name in the context's pool - kept from frame to frame, so never another view's. */
  #refineTarget = `refine-${++renderers}`

  /** @param {WebGLRendererOptions} options */
  constructor(options) {
    checkOptions('WebGLRenderer', options, OPTIONS, HINTS)
    if (!options?.canvas) fail('WebGLRenderer', "'canvas' is required")
    this.canvas = options.canvas
    if (options.toneMapping !== undefined) this.toneMapping = options.toneMapping
    if (options.exposure !== undefined) this.exposure = options.exposure
    if (options.pixelRatio !== undefined) this.pixelRatio = options.pixelRatio
    this.#bloom = bloomSettings('WebGLRenderer', options.bloom)
    this.#ambientOcclusion = ambientOcclusionSettings('WebGLRenderer', options.ambientOcclusion)
    this.#groundShadow = groundShadowSettings('WebGLRenderer', options.groundShadow)
    this.fxaa = !!options.fxaa
    // outlines follow the picture's antialiasing unless told otherwise (a shared context always has it)
    this.outlineAntialias = options.outlineAntialias !== undefined ? !!options.outlineAntialias : options.shared || options.antialias !== false

    if (options.shared) {
      this.#gpu = GLContext.shared()
      const copy = this.canvas.getContext('2d')
      if (!copy) fail('WebGLRenderer', "a shared renderer's canvas needs a 2D context - give it a canvas that has no WebGL context yet")
      this.#copy = /** @type {CanvasRenderingContext2D} */ (copy)
    } else {
      this.#gpu = GLContext.of(this.canvas, { antialias: options.antialias })
    }
    this.#gpu.users.add(this)
  }

  /**
   * Glow round the bright parts of the picture: null for none, or its settings. Set true, false or
   * { strength, radius, threshold }; change its numbers in place to tune it.
   * @returns {Required<BloomOptions> | null}
   */
  get bloom() {
    return this.#bloom
  }

  /** @param {boolean | BloomOptions | null} value */
  set bloom(value) {
    this.#bloom = bloomSettings('WebGLRenderer', value)
  }

  /** How lit colours are mapped to the screen: 'neutral' (the default), 'aces' or 'none'. @returns {ToneMapping} */
  get toneMapping() {
    return this.#toneMapping
  }

  /** @param {ToneMapping} value */
  set toneMapping(value) {
    this.#toneMapping = checkOneOf('WebGLRenderer', 'toneMapping', value, ['aces', 'neutral', 'none'])
  }

  /** How bright lit colours are made before they are mapped to the screen (default 1). @returns {number} */
  get exposure() {
    return this.#exposure
  }

  /** @param {number} value */
  set exposure(value) {
    this.#exposure = checkRange('WebGLRenderer', 'exposure', value, 0)
  }

  /** Drawing buffer pixels per CSS pixel - setSize() sets it too. @returns {number} */
  get pixelRatio() {
    return this.#pixelRatio
  }

  /** @param {number} value */
  set pixelRatio(value) {
    this.#pixelRatio = checkRange('WebGLRenderer', 'pixelRatio', value, 0, Infinity, { above: true })
  }

  /** @internal How many shader programs there are, and how many of them are still compiling - for View.prepare()'s progress. @returns {[number, number]} */
  get programCounts() {
    const programs = this.#gpu.programs
    return [programs.count, programs.compiling]
  }

  /** Outlines with soft edges and round corners, or hard pixel steps; takes effect on the next frame. @returns {boolean} */
  get outlineAntialias() {
    return this.#outlineAntialias
  }

  /** @param {boolean} value */
  set outlineAntialias(value) {
    this.#outlineAntialias = !!value
  }

  /** Smoothing jagged edges with a pass over the finished picture; takes effect on the next frame. @returns {boolean} */
  get fxaa() {
    return this.#fxaa
  }

  /** @param {boolean} value */
  set fxaa(value) {
    this.#fxaa = !!value
  }

  /**
   * Shading in the creases: null for none, or its settings. Set true, false or { strength, radius };
   * change its numbers in place to tune it.
   * @returns {typeof AMBIENT_OCCLUSION | null}
   */
  get ambientOcclusion() {
    return this.#ambientOcclusion
  }

  /** @param {boolean | AmbientOcclusionOptions | null} value */
  set ambientOcclusion(value) {
    this.#ambientOcclusion = ambientOcclusionSettings('WebGLRenderer', value)
  }

  /**
   * A soft shadow on the ground under the solids: null for none, or its settings. Set true, false or
   * { opacity, softness, height, y, size }; change its numbers in place to tune it.
   * @returns {typeof GROUND_SHADOW | null}
   */
  get groundShadow() {
    return this.#groundShadow
  }

  /** @param {boolean | GroundShadowOptions | null} value */
  set groundShadow(value) {
    this.#groundShadow = groundShadowSettings('WebGLRenderer', value)
  }

  /** The WebGL 2 context drawn with - shared with other renderers when `shared` is set. @returns {WebGL2RenderingContext} */
  get gl() {
    return this.#gpu.gl
  }

  /** Drawing with the page's shared context? */
  get shared() {
    return this.#gpu.isShared
  }

  /**
   * Size the drawing buffer for a CSS size and pixel ratio. (The canvas's CSS size is left alone.)
   * @param {number} width CSS pixels
   * @param {number} height CSS pixels
   * @param {number} [pixelRatio]
   */
  setSize(width, height, pixelRatio = this.pixelRatio) {
    this.pixelRatio = pixelRatio
    this.canvas.width = Math.max(1, Math.round(width * pixelRatio))
    this.canvas.height = Math.max(1, Math.round(height * pixelRatio))
  }

  /**
   * Bring world matrices up to date, collect what's visible and draw it. Doesn't run update
   * handlers - the loop owner calls scene.update(dt, t) once per frame.
   * @param {Scene} scene
   * @param {Camera} camera
   * @returns {FrameDescription}
   */
  render(scene, camera) {
    scene.updateWorldTree()
    return this.renderFrame(collect(scene, camera))
  }

  /** @internal
   * Draw a frame. Shaders compile in the background where the browser allows, and what is still
   * compiling is left out (info.compiling counts it; onReady fires when it's done) - unless `wait`
   * is set, for a frame that must be complete, such as an image export. Drawn onto the canvas, or
   * into `target`; with `linear`, in linear light into float targets and encoded to sRGB at the end
   * (where float targets can be drawn to) - the same picture, but blending in linear light.
   * With `accumulate`, a refine sample: drawn in linear light and averaged in, the average shown
   * when it says (see Accumulate) - only where float targets can be drawn to (canRefine). With
   * `text`, GPU labels drawn over the finished picture, as HTML labels sit over the canvas.
   * @param {FrameDescription} frame
   * @param {{ wait?: boolean, target?: RenderTarget | null, linear?: boolean, accumulate?: Accumulate | null, text?: TextBatch | null }} [options]
   * @returns {FrameDescription}
   */
  renderFrame(frame, { wait = false, target = null, linear = false, accumulate = null, text = null } = {}) {
    if (frame.stale) throw new Error(STALE)
    const gpu = this.#gpu
    if (gpu.lost) return frame
    // what this frame touches counts as this renderer's, for freeing a shared context's copies
    gpu.resources.owner = this
    this.info.drawCalls = 0
    this.info.triangles = 0
    const drawn = gpu.programs.bound.drawn
    drawn.calls = drawn.triangles = 0
    this.info.compiling = 0
    this.#waitingForParts = 0
    // passes leave out what is still compiling (programs.soon), unless the picture must be whole
    gpu.programs.wait = !!wait
    gpu.programs.pending = 0
    this.info.renderTextures = 0
    this.info.probes = 0
    this.info.shadowMaps = 0
    this.info.shadowMapsKept = 0
    this.info.glyphs = 0
    // the render textures the frame shows, each drawn from its own camera first
    this.#renderTextures(frame, wait)
    // and its reflection probes' pictures, those that are due
    if (frame.probes) this.#probes(frame, frame.probes, wait)
    const acc = accumulate && this.canRefine ? accumulate : null
    this.#drawFrame(frame, { wait, target, linear, plain: false, accumulate: acc })
    // GPU labels over the picture shown (their code loads the first time a frame has them, and the
    // view draws again when it arrives)
    if (text && (text.count || text.lineCount) && (!acc || acc.show)) {
      const drawer = gpu.loadText()
      const width = target ? target.width : this.canvas.width, height = target ? target.height : this.canvas.height
      if (drawer) {
        const calls = drawer.draw(text, target ? target.framebuffer : null, width, height, !!target?.srgb)
        this.info.drawCalls += calls
        drawn.calls += calls
        this.info.glyphs = text.count
      }
    }

    // what the passes left out, still compiling, counts as the draws' own does
    if (gpu.programs.pending) this.info.compiling += gpu.programs.pending
    gpu.programs.wait = false
    // programs compiling: drawn again when they're done. (What waits for its code to load is drawn
    // when that arrives - the context hears of it.)
    if (this.info.compiling > this.#waitingForParts) gpu.whenCompiled()
    if (this.#copy && !target && (!acc || acc.show)) {
      // the picture is the buffer's bottom-left corner; as an image, y runs down from the top
      const copy = this.#copy, source = gpu.canvas, width = this.canvas.width, height = this.canvas.height
      copy.globalCompositeOperation = 'copy'
      copy.drawImage(source, 0, source.height - height, width, height, 0, 0, width, height)
    }
    // targets no frame has used lately go
    gpu.targets.sweep(gpu.users.size)

    this.info.totalDrawCalls = drawn.calls
    this.info.totalTriangles = drawn.triangles
    this.info.programs = gpu.programs.count
    this.info.geometries = gpu.resources.counts.geometries
    this.info.textures = gpu.resources.counts.textures
    return frame
  }

  /**
   * Draw the render textures a frame shows that are due, each from its camera into its own target:
   * a frame of its own (no labels or overlays, none of the view's effects), leaving out whatever
   * shows the texture, so a monitor never films itself.
   * @param {FrameDescription} frame @param {boolean} wait
   */
  #renderTextures(frame, wait) {
    /** @type {Set<RenderTexture>} */
    const shown = new Set()
    // counted loops, here and over a frame's draws below: these functions run once a frame, too seldom
    // to be compiled, and there a for-of makes an object for every item - 20 bytes a draw
    for (const list of [frame.opaque, frame.transparent]) {
      for (let i = 0; i < list.length; i++) {
        const textures = list[i].material.allTextures
        for (let j = 0; j < textures.length; j++) if (/** @type {any} */ (textures[j][1]).isRenderTexture) shown.add(/** @type {RenderTexture} */ (textures[j][1]))
      }
    }
    if (!shown.size) return
    const gl = this.gl
    const samples = this.#samples
    for (const rt of shown) {
      // when it is due: each frame, every nth, or once and after each needsUpdate()
      const due = rt.drawn.version < 0 || (rt.update === 'frame' ? true : rt.update === 'manual' ? rt.drawn.version !== rt.version : rt.drawn.frames + 1 >= rt.update)
      rt.drawn.frames++
      if (!due) continue
      const scene = rt.scene ?? frame.scene
      if (rt.scene) scene.updateWorldTree()
      const camera = /** @type {any} */ (rt.camera)
      camera.aspect = rt.width / rt.height
      const sub = collect(scene, rt.camera, { display: false })
      // what shows this texture isn't drawn into it
      const shows = (/** @type {DrawItem} */ item) => item.material.allTextures.some(([, t]) => t === rt)
      sub.opaque = sub.opaque.filter((item) => !shows(item))
      sub.transparent = sub.transparent.filter((item) => !shows(item))
      sub.solids = sub.solids.filter((node) => !node.material.allTextures.some(([, t]) => t === rt))
      // the view's own scene lit as the view lights it - its automatic lights, when it has none
      if (scene === frame.scene && !sub.lights.length) sub.lights = frame.lights
      sub.time = frame.time
      const targets = this.#gpu.resources.renderTexture(rt, samples)
      this.#drawFrame(sub, { wait, target: { framebuffer: targets.draw.framebuffer, width: rt.width, height: rt.height, srgb: true, multisampled: targets.draw !== targets.picture }, linear: false, plain: true })
      // resolved into the texture materials sample, its smaller levels made from it
      if (targets.draw !== targets.picture) blit(gl, targets.draw, targets.picture)
      if (targets.levels > 1) {
        gl.activeTexture(gl.TEXTURE15)
        gl.bindTexture(gl.TEXTURE_2D, targets.picture.texture)
        gl.generateMipmap(gl.TEXTURE_2D)
      }
      rt.drawn.frames = 0
      rt.drawn.version = rt.version
      this.info.renderTextures++
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  /**
   * Take the pictures of the reflection probes that are due: the scene from each, six ways, as a frame
   * of its own each way (no labels or overlays, none of the view's effects, nothing the probe leaves
   * out, and lit by the scene's environment, not by probes). Whole pictures only: while something a
   * probe sees is still compiling its picture isn't taken, and it is tried again next frame - the page
   * isn't held up - unless the frame itself is to be complete (`wait`).
   * @param {FrameDescription} frame @param {import('../frame.js').FrameProbe[]} probes @param {boolean} wait
   */
  #probes(frame, probes, wait) {
    const gpu = this.#gpu
    const passes = gpu.loadPasses(true)
    if (!passes) return
    if (!gpu.targets.float) return void warnOnce(frame.scene, "reflection probes need a device that can draw to float textures - this one can't, so the scene's environment is used")
    const env = frame.environment
    for (const p of probes) {
      if (!passes.probeDue(p.probe)) continue
      const scene = frame.scene, size = p.probe.resolution
      const camera = new PerspectiveCamera({ fov: 92, near: p.probe.near, far: p.probe.far, position: p.position })
      camera.aspect = 1
      // where nothing is in the way it sees what the scene's environment shows, or the background's colour
      const beyond = {
        environment: typeof env === 'object' ? passes.environment(env) : null, studio: env === 'studio',
        color: frame.background && 'getHex' in frame.background ? frame.background : null,
        intensity: frame.environmentIntensity, turn: frame.environmentRotation ?? 0, exposure: this.exposure, toneMapping: TONE_MAPPING[this.toneMapping],
      }
      const taken = passes.takeProbe(p.probe, beyond, (face, target) => {
        const [toward, up] = PROBE_FACES[face]
        camera.lookAt([p.position[0] + toward[0], p.position[1] + toward[1], p.position[2] + toward[2]], up)
        const sub = collect(scene, camera, { display: false, without: p.probe.exclude })
        sub.background = null
        if (!sub.lights.length) sub.lights = frame.lights
        sub.time = frame.time
        const compiling = this.info.compiling + gpu.programs.pending
        // drawn in linear light, as it is - the target takes it as one that encodes itself does
        this.#drawFrame(sub, { wait, target: { framebuffer: target.framebuffer, width: size, height: size, srgb: true }, linear: false, plain: true })
        // something left out, still compiling: not a picture to keep
        return this.info.compiling + gpu.programs.pending > compiling ? null : sub.camera.viewProjection
      })
      if (taken) this.info.probes++
    }
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null)
  }

  /**
   * Draw one frame - the view's, or a render texture's - into the canvas or `target`. `plain`: none
   * of the view's effects (a render texture's frame).
   * @param {FrameDescription} frame
   * @param {{ wait: boolean, target: RenderTarget | null, linear: boolean, plain: boolean, accumulate?: Accumulate | null }} options
   */
  #drawFrame(frame, { wait, target, linear, plain, accumulate = null }) {
    const gpu = this.#gpu
    const gl = gpu.gl
    // a frame of its own, for programs' once-a-frame uniforms (each frame has its own camera)
    gpu.frame++
    // what the context has in use isn't taken as known across frames: an app may draw with it itself -
    // its program, vertex array, and the textures on its units
    gpu.programs.bound.forget()
    forgetBindings(gl)
    const width = target ? target.width : this.canvas.width, height = target ? target.height : this.canvas.height
    // a shared context draws into the bottom-left corner of its buffer, then copies that out
    if (!target && gpu.isShared) gpu.fit(width, height)

    const env = frame.environment
    const bg = frame.background
    const occlusion = plain ? null : this.#ambientOcclusion, groundShadow = plain ? null : this.#groundShadow
    const passes = gpu.loadPasses(frame.transparent.some(ownDepthGlass) || frame.transparent.some(backGlass) || !!frame.shadow || frame.spotShadows.length > 0 || !!frame.pointShadow || frame.outlines.length > 0 || (typeof env === 'object' && !!env.image) || !!frame.probes || (!!bg && !('getHex' in bg) && !!bg.image) || !!occlusion || !!groundShadow)
    // ambient occlusion, the ground shadow and FXAA: their code loads the first time one is on (their
    // targets, like every pass's, are freed by the pool once no frame uses them)
    const effects = occlusion || groundShadow || (this.fxaa && !plain) ? gpu.loadEffects() : null
    // shader hooks that read the clock read it in the shadow maps and outlines too
    if (passes) {
      passes.time = frame.time ?? 0
      passes.cameraPosition = frame.camera.position
    }
    const glows = !!this.#bloom && !plain, float = gpu.targets.float
    /** @type {FrameState} */
    const state = {
      // in linear light: into float targets encoded at the end, or into a target that encodes itself
      wait, linear: (linear && float) || !!target?.srgb, width, height,
      environment: passes && typeof env === 'object' ? passes.environment(env) : null, shadows: [], occlusion: null, ...this.#lightsOf(frame),
      fogLight: frame.fog ? fogLight(frame.fog.color, TONE_MAPPING[this.toneMapping], this.exposure) : null,
      probes: null, behind: null, glassSelf: null, glassBack: null, smoothCuts: false, programs: new Map(), serial: nextStamp(), stamp: frame.stamp ?? nextStamp(),
    }
    if (passes && typeof env === 'object' && env.image && !state.environment) {
      warnOnce(env, env.isHDR ? "this device can't render to float textures, which HDR environments need - lighting without it"
        : "'environment' needs an HDR image (a .hdr file) - lighting without it")
    }
    if (passes && frame.probes) {
      for (const p of frame.probes) {
        const taken = passes.probeEnvironment(p.probe)
        if (taken) (state.probes ??= new Map()).set(p, taken)
      }
    }
    // an HDR background is prefiltered here too, before the scene's target is bound: prefiltering
    // draws into targets of its own and leaves the framebuffer and viewport behind it
    if (passes && bg && !('getHex' in bg) && bg.isHDR) passes.environment(bg)
    // the lights' views first, each into its own depth texture
    const pending = gpu.programs.pending
    state.shadows = !passes ? [] : [
      frame.shadow && passes.shadowMap(frame.shadow),
      frame.spotShadows.length > 0 && passes.spotShadowMaps(frame.spotShadows),
      frame.pointShadow && passes.pointShadowMap(frame.pointShadow),
    ].filter((s) => !!s)
    // the solids' size, for the effects' defaults
    const solids = effects && passes && (groundShadow || (occlusion && occlusion.radius === null)) ? solidsBox(frame) : null
    // ambient occlusion and the ground shadow, each drawn into targets of its own before the scene
    state.occlusion = effects && passes && occlusion ? effects.occlusion(frame, passes, occlusion, width, height, solids ? solids.getRadius() * 2 : 1) : null
    const ground = effects && passes && groundShadow && solids ? effects.groundShadow(solidItems(frame), solidItems(frame, frame.glassy ?? []), solids, passes, groundShadow) : null
    for (const map of [...state.shadows, ...(ground ? [ground] : [])]) {
      if (map.kept) this.info.shadowMapsKept++
      else this.info.shadowMaps++
    }
    // a caster left out, its program still compiling: these maps aren't to be kept as they are
    if (gpu.programs.pending > pending) {
      passes?.forgetShadows()
      effects?.forgetGround()
    }
    // caustics: the light glass bends, for the light that asks - read by the lit programs as its
    // shadow's are; they need float targets
    if (passes && frame.caustics && frame.caustics.light.castShadow) {
      if (!gpu.targets.float) warnOnce(frame.caustics.light.node, "caustics need a device that can draw to float textures - this one can't, so the light is drawn without them")
      else {
        const caustics = gpu.loadCaustics()
        if (caustics) state.shadows.push(caustics.draw(frame.caustics, passes, frame.spectrum ?? 1, frame.time ?? 0, frame.camera.position))
      }
    }
    // outlines' mask, drawn before the scene, so the scene's own target need not be left
    const outline = passes && frame.outlines.length ? passes.outlineMask(frame.outlines, frame, width, height, this.pixelRatio, this.outlineAntialias) : null

    // the post chain, always in this order: bloom (drawn plainly while its code loads), the encode
    // out of linear light, FXAA. With any step, the scene is drawn into a picture of its own first.
    // A refine sample shows its average through the chain, or nothing; jittered samples antialias it,
    // so no FXAA
    const shows = !accumulate || accumulate.show
    const bloom = glows && shows ? gpu.loadBloom() : null
    const fxaa = this.fxaa && !plain && !accumulate ? effects : null
    /** @type {PostStep[]} */
    const steps = []
    const bloomSettings = this.#bloom
    // a refine sample's average is in linear light, whatever its samples were drawn in
    const chainLinear = state.linear || !!accumulate
    if (bloom && bloomSettings) steps.push({ run: (picture, output) => bloom.apply(picture, output, width, height, bloomSettings, { toneMapping: TONE_MAPPING[this.toneMapping], linear: chainLinear }), linear: chainLinear })
    // the encode out of linear light - a step a target that encodes itself doesn't need
    if (chainLinear && !target?.srgb && shows) steps.push({ run: (picture, output) => this.#encode(picture, output, width, height), linear: false })
    if (fxaa) steps.push({ run: (picture, output) => fxaa.fxaa(picture, output, width, height), linear: false })
    // a shown average with nothing else to do (into a target that encodes itself): copied there as it is
    if (accumulate && shows && !steps.length) steps.push({ run: (picture, output) => this.#pass('accumulate', ['LINEAR_INPUT'], ACCUMULATE, picture, output, width, height), linear: true })
    const output = target ? target.framebuffer : null
    // a float picture, which keeps a colour past white apart from one the tone maps bring close to white,
    // where 8 bits hold both as white - for bloom, which works in light (what is brighter than white
    // glows more: additive points piling up), and for a refine sample's light. Drawn as sRGB, blended
    // as on the canvas, unless the frame is linear
    const sceneFloat = state.linear || ((!!bloom || !!accumulate) && float)
    const scene = steps.length || accumulate ? this.#sceneTargets(width, height, sceneFloat) : null

    gl.bindFramebuffer(gl.FRAMEBUFFER, scene ? scene.draw.framebuffer : output)
    gl.viewport(0, 0, width, height)
    if (bg && 'getHex' in bg) {
      // in linear light, the background's own linear colour
      const [r, g, b] = state.linear ? bg : bg.toSRGB()
      gl.clearColor(r, g, b, 1)
    } else {
      gl.clearColor(0, 0, 0, 0)
    }
    gl.depthMask(true)
    // clear only this view's corner of a shared buffer
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, 0, width, height)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.disable(gl.SCISSOR_TEST)
    let backdrop = !!bg && 'getHex' in bg
    if (passes && bg && !('getHex' in bg) && bg.image) {
      backdrop = passes.background(frame, /** @type {Texture} */ (bg), { exposure: this.exposure, toneMapping: TONE_MAPPING[this.toneMapping], linear: state.linear })
    }
    state.smoothCuts = backdrop && (scene ? scene.draw !== scene.picture : target ? !!target.multisampled : !!gl.getContextAttributes()?.antialias)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)

    gl.disable(gl.BLEND)
    this.#beginDraws()
    for (let i = 0; i < frame.opaque.length; i++) this.#draw(frame.opaque[i], frame, false, state)
    this.#endDraws()
    // section planes' caps fill the cut faces of the solids just drawn, before anything see-through
    for (const cap of frame.caps) this.#cap(cap, frame, state)
    // the ground shadow over the opaque things - a floor among them - and under anything see-through;
    // not while some are still compiling, or it shows before what casts it
    if (ground && effects && !this.info.compiling) effects.drawGround(ground, frame)
    // glass bends what is behind it: the picture so far, taken before anything see-through is drawn
    const glassy = frame.transparent.some(refracts)
    const drawingInto = scene ? scene.draw.framebuffer : output
    const behindColor = scene ? (sceneFloat ? gl.RGBA16F : gl.RGBA8) : target?.srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8
    if (glassy) state.behind = this.#behind(drawingInto, width, height, behindColor)
    gl.enable(gl.BLEND)
    // double-sided glass shows its far side through its near one, as three.js does: its back faces
    // drawn first, bending the solids, and taken into the picture behind again for its front faces
    const twoSided = glassy ? frame.transparent.filter((item) => refracts(item) && item.material.doubleSided) : []
    if (twoSided.length) {
      this.#beginDraws()
      for (const item of twoSided) this.#draw(item, frame, true, state, 'back')
      this.#endDraws()
      state.behind = this.#behind(drawingInto, width, height, behindColor)
    }
    // glass seen through glass: glass over anything see-through drawn since the picture behind was
    // taken - a drink behind its tumbler's wall, ice in the drink, smoke behind a window - has it
    // taken again first, so it bends that too. Only then: glass side by side shares one picture
    const vp = frame.camera.viewProjection
    /** @type {number[][]} */
    const since = []
    let layers = 1
    /**
     * The solid glass from here to the first that is in front of another of them: their back surfaces,
     * for bending twice. Answers where it stopped - the glass from there on needs its own found, which
     * is not the same as a new layer: layers run out (GLASS_LAYERS), and glass past the last still
     * bends twice by its own back, never by those of the pieces behind it.
     * @param {number} start
     */
    const backs = (start) => {
      state.glassBack = null
      if (!passes || !float) return Infinity
      const solid = []
      /** @type {number[][]} */
      const seen = []
      let end = start
      for (; end < frame.transparent.length; end++) {
        const item = frame.transparent[end]
        if (!refracts(item)) continue
        const rect = screenRect(item, vp)
        // one of these in front of another: each back surface found alone
        if (seen.some((s) => overlaps(s, rect))) break
        seen.push(rect)
        if (backGlass(item)) solid.push(item)
      }
      if (solid.length) state.glassBack = this.#glassBack(passes, solid, frame, drawingInto, width, height)
      return end
    }
    let backsEnd = glassy ? backs(0) : Infinity
    this.#beginDraws()
    for (let index = 0; index < frame.transparent.length; index++) {
      const item = frame.transparent[index]
      if (glassy) {
        const rect = screenRect(item, vp)
        if (refracts(item) && layers < GLASS_LAYERS && since.some((s) => overlaps(s, rect))) {
          this.#endDraws()
          state.behind = this.#behind(drawingInto, width, height, behindColor)
          gl.enable(gl.BLEND)
          backsEnd = backs(index)
          this.#beginDraws()
          since.length = 0
          layers++
        } else if (index >= backsEnd) {
          this.#endDraws()
          backsEnd = backs(index)
          gl.enable(gl.BLEND)
          this.#beginDraws()
        }
        since.push(rect)
      }
      // a solid piece of glass is see-through but shows one surface: its nearest, which its own depth
      // finds - drawn alone first, so whatever is drawn after it (ice in a drink) isn't hidden
      const solid = passes && ownDepthGlass(item)
      if (solid) {
        this.#endDraws()
        state.glassSelf = this.#glassSelf(passes, item, frame, drawingInto, width, height)
        this.#beginDraws()
      }
      this.#draw(item, frame, true, state, twoSided.includes(item) ? 'front' : null)
      state.glassSelf = null
    }
    this.#endDraws()
    // what is to be seen through cover, tinted over whatever hides it
    if (frame.silhouettes?.length) this.#silhouettes(frame.silhouettes, frame, state)
    // outlines over everything
    if (outline && passes) passes.outlineComposite(outline, state.linear)
    gl.depthMask(true)
    gl.disable(gl.BLEND)
    this.#gpu.programs.bound.bindVertexArray(null)
    if (!scene) return
    if (scene.draw !== scene.picture) blit(gl, scene.draw, scene.picture)
    let picture = /** @type {WebGLTexture} */ (scene.picture.texture)
    if (accumulate) {
      picture = this.#accumulate(picture, accumulate.index, width, height, state.linear)
      if (!accumulate.show) return
    }
    this.#post(picture, steps, output, width, height)
  }

  /**
   * The picture drawn so far, copied out of what is being drawn into (resolved, if that is
   * multisampled) into a texture with smaller, blurrier levels below it - what glass shows behind it.
   * Leaves `from` bound again.
   * @param {WebGLFramebuffer | null} from @param {number} width @param {number} height
   * @param {number} color the format drawn into - a multisampled picture resolves only into its own
   * @returns {WebGLTexture}
   */
  #behind(from, width, height, color) {
    const gl = this.gl
    const levels = Math.floor(Math.log2(Math.max(width, height))) + 1
    const behind = this.#gpu.targets.get('behind', { width, height, color, levels })
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, behind.framebuffer)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    const texture = /** @type {WebGLTexture} */ (behind.texture)
    // each level drawn from the one above (BEHIND_DOWN), into the target's own framebuffer. While a
    // level is drawn, the texture reads only the level above, so it doesn't read what it draws.
    // Its levels are set on unit 15, kept for making and uploading, so no draw's sampler is disturbed
    const range = (/** @type {number} */ base, /** @type {number} */ max) => {
      gl.activeTexture(gl.TEXTURE15)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, base)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, max)
      gl.bindTexture(gl.TEXTURE_2D, null)
    }
    const programs = this.#gpu.programs
    programs.fullscreenPasses(() => {
      const down = programs.ready('behind-down', [], BEHIND_DOWN)
      programs.bound.useProgram(down.program)
      gl.bindFramebuffer(gl.FRAMEBUFFER, behind.framebuffer)
      for (let level = 1; level < levels; level++) {
        const above = level - 1
        range(above, above)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, level)
        gl.viewport(0, 0, Math.max(1, width >> level), Math.max(1, height >> level))
        down.set('uSource', texture)
        down.set('uTexel', [1 / Math.max(1, width >> above), 1 / Math.max(1, height >> above)])
        programs.drawFullscreen()
      }
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      range(0, levels - 1)
    })
    gl.bindFramebuffer(gl.FRAMEBUFFER, from)
    gl.viewport(0, 0, width, height)
    return texture
  }

  /**
   * A piece of glass's own depth, nearest kept, into a target of its own - not the picture's, which
   * what is drawn after it still tests against. Offset as its surface will be drawn, so its nearest
   * surface passes and the rest of it (#draw, GLASS_SELF) doesn't. Leaves `into` bound again.
   * @param {Passes} passes @param {DrawItem} item @param {FrameDescription} frame
   * @param {WebGLFramebuffer | null} into @param {number} width @param {number} height
   * @returns {WebGLTexture}
   */
  #glassSelf(passes, item, frame, into, width, height) {
    const gl = this.gl
    const self = this.#gpu.targets.get('glass-self', { width, height, color: null, depth: 'texture' })
    gl.bindFramebuffer(gl.FRAMEBUFFER, self.framebuffer)
    gl.disable(gl.BLEND)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.depthMask(true)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    gl.enable(gl.POLYGON_OFFSET_FILL)
    gl.polygonOffset(1, 2)
    // culled and wound as the picture draws it (mirrored glass, a double-sided pane), not as the last
    // draw left things - or its back faces would be what it keeps
    passes.drawDepth([item], frame.camera.viewProjection, { culled: true })
    gl.disable(gl.POLYGON_OFFSET_FILL)
    gl.bindFramebuffer(gl.FRAMEBUFFER, into)
    gl.enable(gl.BLEND)
    return /** @type {WebGLTexture} */ (self.depthTexture)
  }

  /**
   * The back surfaces of solid glass - none in front of another - into a target of their own: each
   * pixel's nearest back face, its normal in the world and its distance from the camera, for the
   * glass to bend again where its light leaves (GLASS_BACK). Leaves `into` bound again.
   * @param {Passes} passes @param {DrawItem[]} items @param {FrameDescription} frame
   * @param {WebGLFramebuffer | null} into @param {number} width @param {number} height
   * @returns {WebGLTexture}
   */
  #glassBack(passes, items, frame, into, width, height) {
    const gl = this.gl
    const back = this.#gpu.targets.get('glass-back', { width, height, color: gl.RGBA16F, filter: 'nearest', depth: 'texture' })
    gl.bindFramebuffer(gl.FRAMEBUFFER, back.framebuffer)
    gl.disable(gl.BLEND)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.depthMask(true)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    passes.drawDepth(items, frame.camera.viewProjection, { back: frame.camera.position })
    gl.cullFace(gl.BACK)
    gl.bindFramebuffer(gl.FRAMEBUFFER, into)
    gl.enable(gl.BLEND)
    return /** @type {WebGLTexture} */ (back.texture)
  }

  /** @internal The widest or tallest picture the GPU can draw, in pixels. @returns {number} */
  get largestPicture() {
    return this.#gpu.targets.largest
  }

  /** Can refine samples be averaged here - can float targets be drawn to? */
  get canRefine() {
    return !this.#gpu.lost && this.#gpu.targets.float
  }

  /** Samples a picture drawn off the canvas takes - as the canvas: none when it isn't antialiased. */
  get #samples() {
    return this.gl.getContextAttributes()?.antialias ? this.#gpu.targets.samples : 0
  }

  /**
   * Blend a refine sample into the running average, in the blend unit: weighted 1 / (index + 1)
   * against what the average holds - the first replacing it. Returns the average.
   * @param {WebGLTexture} picture @param {number} index @param {number} width @param {number} height
   * @param {boolean} linear the sample is in linear light already (otherwise sRGB)
   * @returns {WebGLTexture}
   */
  #accumulate(picture, index, width, height, linear) {
    const gl = this.gl
    const average = this.#gpu.targets.get(this.#refineTarget, { width, height, color: gl.RGBA16F })
    this.#pass('accumulate', linear ? ['LINEAR_INPUT'] : [], ACCUMULATE, picture, average.framebuffer, width, height, () => {
      gl.enable(gl.BLEND)
      gl.blendColor(0, 0, 0, 1 / (index + 1))
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA)
    })
    return /** @type {WebGLTexture} */ (average.texture)
  }

  /**
   * The scene's own picture, for a post chain to read: drawn multisampled (as the canvas would be)
   * and resolved into a texture, or - with no multisampling - drawn into the texture itself. Depth
   * and stencil (for section planes' caps) go with what is drawn into.
   * @param {number} width @param {number} height @param {boolean} linear float, for linear light
   * @returns {{ draw: Target, picture: Target }}
   */
  #sceneTargets(width, height, linear) {
    const gl = this.gl, pool = this.#gpu.targets
    const color = linear ? gl.RGBA16F : gl.RGBA8
    const samples = this.#samples
    const picture = pool.get('scene', { width, height, color, depth: samples ? null : 'stencil' })
    const draw = samples ? pool.get('scene-multisampled', { width, height, color, depth: 'stencil', samples }) : picture
    return { draw, picture }
  }

  /**
   * Run the post chain over the picture: each step reads the last one's picture and draws into a
   * target of its own - float while still in linear light - and the last into `output`.
   * @param {WebGLTexture} picture @param {PostStep[]} steps
   * @param {WebGLFramebuffer | null} output @param {number} width @param {number} height
   */
  #post(picture, steps, output, width, height) {
    const gl = this.gl, pool = this.#gpu.targets
    steps.forEach((step, i) => {
      if (i === steps.length - 1) return step.run(picture, output)
      // two pictures between steps, taken in turn
      const between = pool.get(`post-${i % 2}`, { width, height, color: step.linear ? gl.RGBA16F : gl.RGBA8 })
      step.run(picture, between.framebuffer)
      picture = /** @type {WebGLTexture} */ (between.texture)
    })
  }

  /**
   * The step out of linear light: the picture encoded as sRGB, into `output`.
   * @param {WebGLTexture} picture @param {WebGLFramebuffer | null} output @param {number} width @param {number} height
   */
  #encode(picture, output, width, height) {
    this.#pass('encode', [], ENCODE, picture, output, width, height)
  }

  /**
   * One full-screen pass reading a picture (uSource) into `output`.
   * @param {string} name @param {string[]} defines @param {[string, string]} sources
   * @param {WebGLTexture} picture @param {WebGLFramebuffer | null} output @param {number} width @param {number} height
   * @param {() => void} [blend] turns blending on, for a pass blended into what `output` holds
   */
  #pass(name, defines, sources, picture, output, width, height, blend) {
    const gl = this.gl, programs = this.#gpu.programs
    programs.fullscreenPasses(() => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, output)
      gl.viewport(0, 0, width, height)
      blend?.()
      const program = programs.ready(name, defines, sources)
      this.#gpu.programs.bound.useProgram(program.program)
      program.set('uSource', picture)
      programs.drawFullscreen()
    })
  }

  /**
   * What is drawn at a pixel of a frame this renderer drew, found on the GPU: the drawable, which
   * instance, point or segment, and where. Undefined while the picking code loads or a shape's pick
   * program compiles (onReady fires when it has) or while the context is lost - pick on the CPU meanwhile.
   * @param {FrameDescription} frame
   * @param {number} x @param {number} y CSS pixels from the canvas's top left
   * @returns {GPUHit | null | undefined}
   */
  pick(frame, x, y) {
    const gpu = this.#gpu
    if (gpu.lost) return undefined
    const picker = gpu.loadPicker()
    if (!picker) return undefined
    gpu.resources.owner = this
    if (frame.stale) throw new Error(STALE)
    const r = this.pixelRatio, programs = gpu.programs, before = programs.pending
    const hit = picker.pick(frame, x * r, y * r, this.canvas.width, this.canvas.height, r)
    // something under the pointer's pick program is still compiling: no answer yet - the CPU picks
    // meanwhile, and onReady fires when it is done
    if (programs.pending > before) {
      gpu.whenCompiled()
      return undefined
    }
    return hit
  }

  /** @internal
   * pick() without waiting for the GPU: resolves once it has finished. Undefined while the picking
   * code loads; null while an earlier request is still out.
   * @param {FrameDescription} frame
   * @param {number} x @param {number} y CSS pixels from the canvas's top left
   * @returns {Promise<GPUHit | null> | null | undefined}
   */
  pickAsync(frame, x, y) {
    const gpu = this.#gpu
    if (gpu.lost) return undefined
    const picker = gpu.loadPicker()
    if (!picker) return undefined
    gpu.resources.owner = this
    if (frame.stale) throw new Error(STALE)
    const r = this.pixelRatio, programs = gpu.programs, before = programs.pending
    const request = picker.pickAsync(frame, x * r, y * r, this.canvas.width, this.canvas.height, r)
    // the answer names one of the frame's draw items, and comes back later: until it has, and whoever
    // asked has read it, no later frame may take those items over (frame.js RECORDS). Let go of in a
    // task after the answer lands - its readers' own .then()s have run by then, whatever they did
    if (request) {
      const release = holdFrame(frame)
      const later = () => setTimeout(release, 0)
      request.then(later, later)
    }
    // a shape's pick program is still compiling, so it was left out: no answer to trust - as pick()
    if (programs.pending > before) {
      gpu.whenCompiled()
      return undefined
    }
    return request
  }

  /**
   * Free the GPU resources this renderer made. With its own context that is everything (the
   * context is released); with the shared one, the copies of what `scene` draws that no other
   * renderer still uses - and everything, once the last renderer goes.
   * @param {Scene} [scene] what it drew
   */
  dispose(scene) {
    this.#gpu.release(this, scene)
  }

  /**
   * The frame's lights as the lit shaders take them: their uniforms, the defines that size their
   * arrays, and whether the built-in studio lights the scene. Each group's arrays are sized to the
   * lights in it - the programs are compiled for exactly that many - and each kind fills its slot
   * (LIGHT_PACKING); light from all round adds to its sums.
   * @param {FrameDescription} frame
   * @returns {{ lights: Record<string, any>, lightDefines: string[], studio: boolean, ltc: Ltc | null, more: WebGLTexture | null }}
   */
  #lightsOf(frame) {
    /** @type {Record<string, any>} */
    const lights = { uAmbient: [0, 0, 0], uHemisphereSky: [0, 0, 0], uHemisphereGround: [0, 0, 0], uPointShadowIndex: -1 }
    const defines = []
    // rect-area lights' tables load with the first one; until they arrive, those lights are left out
    const ltc = frame.lights.some((l) => l.group === 'rect') ? this.#gpu.loadLtc() : null
    const used = ltc ? frame.lights : frame.lights.filter((l) => l.group !== 'rect')
    for (const [group, arrays] of Object.entries(LIGHT_ARRAYS)) {
      const n = used.filter((l) => l.group === group).length
      for (const [name, [size, fill]] of Object.entries(arrays)) lights[name] = new Float32Array(n * size).fill(fill)
      defines.push(`NUM_${group.toUpperCase()} ${n}`)
    }
    const next = { directional: 0, punctual: 0, rect: 0 }
    // the many small lights (group 'ranged') go into a texture of their own, three texels each
    const small = used.filter((l) => l.group === 'ranged')
    for (const l of used) if (l.group !== 'ranged') LIGHT_PACKING[l.kind](l, lights, l.group ? next[l.group]++ : 0, frame)
    let more = null
    if (small.length) {
      const data = new Float32Array(small.length * 12)
      small.forEach((l, i) => {
        const p = /** @type {ArrayLike<number>} */ (l.position), at = i * 12, spot = l.kind === 'spot'
        const d = spot ? /** @type {ArrayLike<number>} */ (l.direction) : [0, 0, 0], angle = /** @type {number} */ (l.angle)
        data.set([p[0], p[1], p[2], /** @type {number} */ (l.range)], at)
        addColor(data, at + 4, l)
        // a point's cone is wider than any angle: smoothstep(-2, -1, cos) is always 1
        data[at + 7] = spot ? Math.cos(angle) : -2
        data.set([d[0], d[1], d[2], spot ? Math.cos(angle * (1 - (l.penumbra ?? 0))) : -1], at + 8)
      })
      more = this.#gpu.resources.lightTexture(data, small.length)
      lights.uMoreLightCount = small.length
      defines.push('MORE_LIGHTS')
    }
    return { lights, lightDefines: defines, studio: frame.environment === 'studio', ltc, more }
  }

  /**
   * The render state the scene's draws set is remembered from here (GLState) - after anything that set
   * it directly. @returns {GLState}
   */
  #beginDraws() {
    const gs = this.#glState ??= new GLState(this.gl)
    gs.reset()
    this.#lastProgram = this.#lastMaterial = null
    return gs
  }

  /** After a run of draws: polygon offset and cut-outs' smoothing off, alpha written, as everything else expects. */
  #endDraws() {
    const gs = this.#glState
    if (!gs) return
    gs.set(this.gl.POLYGON_OFFSET_FILL, false)
    gs.set(this.gl.SAMPLE_ALPHA_TO_COVERAGE, false)
    gs.alphaMask(true)
  }

  /**
   * A capture's splats, blended over what is drawn - waiting for their code the first time.
   * @param {DrawItem} item @param {FrameDescription} frame @param {FrameState} state @param {GLState} gs
   */
  #splats(item, frame, state, gs) {
    const drawer = this.#gpu.loadSplats()
    if (!drawer) {
      this.info.compiling++
      this.#waitingForParts++
      return
    }
    const node = /** @type {any} */ (item.node)
    const modelView = mat4.multiply(this.#modelView, frame.camera.view, item.worldMatrix)
    // the node as this renderer draws it: its own order, apart from a copy's or another view's
    let key = this.#splatKeys.get(node)
    if (!key) this.#splatKeys.set(node, key = {})
    const calls = drawer.draw(node.splats, {
      geometry: item.geometry, key, modelView, projection: frame.camera.projection, width: state.width, height: state.height,
      linear: !!state.linear, opacity: item.material.opacity * (1 - (item.dissolve ?? 0)), worldMatrix: item.worldMatrix, clip: item.clip?.plane ?? null,
    }, gs)
    this.info.drawCalls += calls
    this.#gpu.programs.bound.drawn.calls += calls
    this.#lastProgram = null
  }

  /**
   * @param {DrawItem} item @param {FrameDescription} frame @param {boolean} transparent @param {FrameState} state
   * @param {'back' | 'front' | null} [side] only its back or its front faces, whatever its material says
   */
  #draw(item, frame, transparent, state, side = null) {
    const gl = this.gl, gs = /** @type {GLState} */ (this.#glState)
    const { node, geometry, material, worldMatrix, instances } = item
    // Gaussian splats: drawn by their own code, loaded the first time a frame has them
    if (/** @type {any} */ (node).isSplats) {
      this.#splats(item, frame, state, gs)
      return
    }
    const kind = drawKind(node)
    const receives = kind === 'mesh' && node.receiveShadow && !material.unlit
    const shadows = receives ? state.shadows : NO_SHADOWS
    const clip = kind === 'mesh' ? item.clip : null
    const sprites = kind === 'points' && !!(/** @type {any} */ (node).drawsSprites)
    const fog = material.fog ? frame.fog : null
    // ambient occlusion dims the light from all round on lit solids; see-through things show what is
    // behind them, so the occlusion found there isn't theirs
    const ssao = kind === 'mesh' && !transparent && !material.unlit ? state.occlusion : null
    // glass, over the picture behind it: bent and tinted, and blurred where it is rough
    const behind = transparent && kind === 'mesh' && refracts(item) ? state.behind : null
    const self = behind ? state.glassSelf : null
    const back = behind && backGlass(item) ? state.glassBack : null
    // a reflection probe's picture, for what is lit and stands in its box
    const probe = item.probe && state.probes && kind === 'mesh' && !material.unlit ? state.probes.get(item.probe) ?? null : null

    // the program: the material's (its features, its hooks), the frame's (its lights, shadows, fog) and
    // the draw's own - placed by instances or not, cut, drawn as squares, receiving shadows, occluded,
    // over glass, posed. A frame's first draw of each kind works it out for the rest (selection.js)
    const memo = materialMemo(material, kind, state)
    if (memo.loading) {
      // its GLSL is loading: counted as a program compiling is, and drawn once the code is here
      this.info.compiling++
      this.#waitingForParts++
      return
    }
    const hook = memo.hook
    const t = TRAITS
    t.kind = kind
    t.item = item
    t.sprites = sprites
    t.receives = receives
    t.shadows = shadows
    t.fog = fog
    t.shadowTexels = !!frame.shadowTexels
    t.ssao = ssao
    t.behind = !!behind
    t.self = !!self
    t.back = !!back
    t.probe = !!probe
    t.smooth = state.smoothCuts && kind === 'mesh' && !transparent && material.alphaTest > 0
    const programs = this.#gpu.programs
    let chosen = chooseProgram(t, memo, state, programs)
    if (!this.#settled(chosen, kind, hook, state)) return
    // more textures than the device can sample in one draw - known only once compiled, which can be
    // frames after it was asked for: drawn with less, a step at a time (selection.js SHED), each said once
    while (chosen.program.tooManyTextures) {
      const less = shedProgram(chosen, t, memo, programs)
      if (!less) break
      chosen = less
      if (!this.#settled(chosen, kind, hook, state)) return
    }
    const program = chosen.program
    if (program.failed) {
      // nothing left to leave out, and no hooks to blame: phoria2's own mix, too much for the device
      if (!hook) throw new Error(`phoria2: ${program.failed}`)
      // a hook that doesn't compile, or samples too much: reported once; drawn without the hooks from
      // the next frame
      hookFailed(material, hook, program.failed)
      // counted as still compiling, so the View draws again - with the material's plain program
      this.info.compiling++
      return
    }
    gs.useProgram(program.program)

    // per-frame values, once per program per frame
    if (program.frame !== this.#gpu.frame) {
      program.frame = this.#gpu.frame
      program.set('uView', frame.camera.view)
      program.set('uProjection', frame.camera.projection)
      program.set('uViewProjection', frame.camera.viewProjection)
      program.set('uCameraPosition', frame.camera.position)
      program.set('uExposure', this.exposure)
      program.set('uToneMapping', TONE_MAPPING[this.toneMapping])
      program.set('uResolution', [state.width, state.height])
      program.set('uNear', frame.camera.near)
      program.set('uScale', frame.camera.projection[5] * state.height / 2)
      program.set('uSpectrum', frame.spectrum ?? 1)
      if (kind === 'mesh' && !material.unlit) {
        for (const [name, value] of Object.entries(state.lights)) program.set(name, value)
        const env = state.environment
        if (env) {
          program.set('uEnvMaxLod', env.maxLod)
          program.set('uEnvSH', env.sh)
          const turn = frame.environmentRotation ?? 0
          program.set('uEnvTurn', [Math.cos(turn), Math.sin(turn)])
        }
        // an image's light, or the built-in studio's, scaled by the scene's environmentIntensity
        if (env || state.studio) program.set('uEnvIntensity', frame.environmentIntensity)
        for (const shadow of shadows) for (const [name, value] of Object.entries(shadow.uniforms)) program.set(name, value)
      }
    }
    // the frame's own textures are set every draw, not once a frame: other programs drawn in
    // between bind their maps to the same texture units, and a shadow sampler left reading an
    // ordinary texture makes the draw fail. A unit already holding the texture isn't bound again
    // (programs.js bindTo)
    if (kind === 'mesh' && !material.unlit) {
      if (probe && item.probe) {
        // its picture and its box, for each draw: two probes' meshes may share a program
        const p = item.probe
        program.set('uEnvMap', probe.prefiltered)
        program.set('uEnvMaxLod', probe.maxLod)
        program.set('uEnvSH', probe.sh)
        program.set('uEnvIntensity', p.probe.intensity)
        program.set('uProbePosition', p.position)
        program.set('uProbeMin', p.min ?? PROBE_FAR_MIN)
        program.set('uProbeMax', p.max ?? PROBE_FAR_MAX)
      } else if (state.environment) program.set('uEnvMap', state.environment.prefiltered)
      if (state.more) program.set('uMoreLights', state.more)
      if (state.ltc) {
        program.set('uLtcMatrix', state.ltc.matrix)
        program.set('uLtcAmplitude', state.ltc.amplitude)
      }
      for (const shadow of shadows) {
        program.set(shadow.sampler, shadow.texture)
        if (shadow.glass) program.set(shadow.glass.sampler, shadow.glass.texture)
        if (shadow.textures) for (const [sampler, texture] of Object.entries(shadow.textures)) program.set(sampler, texture)
        if (shadow.soft) {
          program.set(shadow.soft.sampler, shadow.soft.value)
          program.set('uBlueNoise', shadow.soft.noise)
          program.set('uBlueNoiseShift', frame.noiseShift ?? NO_SHIFT)
          // SOFT_FOURS in the shader: sent, so that the search's loops stay loops (parts-shadows.js)
          program.set('uSoftFours', 8)
        }
      }
    }
    if (behind) program.set('uBehind', behind)
    if (self) program.set('uGlassSelf', self)
    if (back) program.set('uGlassBack', back)
    if (ssao) {
      program.set('uSsao', ssao.texture)
      program.set('uSsaoScale', ssao.scale)
      program.set('uSsaoViewZ', ssao.viewZ)
    }

    program.model(worldMatrix)
    setPlacementUniforms(program, item, this.#gpu.resources)
    const hl = frame.highlight
    if (hl && (hl.nodes ? hl.nodes.has(node) : hl.node === node)) {
      program.set('uHighlightIndex', hl.index ?? -1)
      program.set('uHighlight', [hl.color[0], hl.color[1], hl.color[2], hl.amount])
      program.highlighted = true
    } else if (program.highlighted) {
      // 'no highlight' is set once, not at every draw: a program keeps the uniform until a highlighted
      // draw changes it
      program.set('uHighlightIndex', -2)
      program.highlighted = false
    }
    if (hook) setHookUniforms(program, material, frame.time ?? 0, frame.camera.position, this.#glTexture)
    if (fog) {
      program.set('uFogColor', fog.color)
      if (state.fogLight) {
        program.set('uFogLight', state.fogLight.light)
        program.set('uFogRest', state.fogLight.rest)
      }
      program.set('uFogRange', [fog.near, fog.far])
      program.set('uFogDensity', fog.density)
    }
    if (clip) program.set('uClipPlane', clip.plane)
    if (item.dissolve) program.set('uDissolve', item.dissolve)
    // the material's own: each of its features' uniforms - its colour, its surface, its maps (each bound
    // to its sampler, with its repeat, rotation and offset)
    if (program !== this.#lastProgram || material !== this.#lastMaterial) {
      this.#sink.program = program
      setUniformsOf(memo.features, material, this.#sink)
      this.#lastProgram = program
      this.#lastMaterial = material
    }

    // render state - sent only where it differs from the last draw's
    gs.depthMask(!transparent && material.depthWrite)
    gs.set(gl.DEPTH_TEST, material.depthTest)
    // a solid cut-out's edge: the share of each pixel inside the cut covers that share of its samples.
    // Its alpha is read for that and not written - the picture's is 1 already, under it
    gs.set(gl.SAMPLE_ALPHA_TO_COVERAGE, t.smooth)
    gs.alphaMask(!t.smooth)
    if (transparent) {
      // blended, said each time: passes between see-through draws (glass taking the picture behind
      // it again, its own depth) leave blending off
      gs.set(gl.BLEND, true)
      // output is premultiplied, so 'normal' is ONE / ONE_MINUS_SRC_ALPHA; 'multiply' scales what is
      // behind by the colour, as much as the opacity says: dst * (colour * opacity + 1 - opacity)
      if (material.blending === 'additive') gs.blendFunc(gl.ONE, gl.ONE)
      else if (material.blending === 'multiply') gs.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA)
      else gs.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    }

    if (kind === 'lines') {
      // drawn as quads, so no culling - and no offset: a line lies over its surface
      gs.set(gl.CULL_FACE, false)
      gs.set(gl.POLYGON_OFFSET_FILL, false)
      program.set('uWidth', material.width * this.pixelRatio)
      const arrows = /** @type {any} */ (node).arrowBits ?? 0
      program.set('uArrows', arrows)
      program.set('uArrowSize', /** @type {any} */ (node).arrowPixels?.(material.width) * this.pixelRatio || 0)
      const buffers = this.#gpu.resources.lines(geometry)
      this.#gpu.programs.bound.bindVertexArray(buffers.vao)
      // a quad a segment, and two arrowheads where there are any
      gl.drawArraysInstanced(gl.TRIANGLES, 0, arrows ? 12 : 6, Math.min(buffers.count, Math.floor(geometry.drawnCount / 2)))
      this.info.drawCalls++
      this.#gpu.programs.bound.drawn.calls++
      return
    }

    if (kind === 'points') {
      gs.set(gl.CULL_FACE, false)
      gs.set(gl.POLYGON_OFFSET_FILL, false)
      program.set('uSize', material.sizeAttenuation ? material.size : material.size * this.pixelRatio)
      // round points are solid, but their edges are soft: blended over what is behind even in the
      // opaque pass, or the edge fades to black - a dark ring round every dot
      const round = !transparent && !material.map
      if (round) {
        gs.set(gl.BLEND, true)
        gs.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      }
      if (sprites) {
        // each point a square, any size and turned - drawn back to front when the points ask, for
        // smoke and other soft things that hide what is behind them
        program.set('uResolution', [state.width, state.height])
        const modelView = /** @type {any} */ (node).sort ? mat4.multiply(this.#modelView, frame.camera.view, worldMatrix) : null
        const buffers = this.#gpu.resources.sprites(geometry, modelView)
        this.#gpu.programs.bound.bindVertexArray(buffers.vao)
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, buffers.count)
      } else {
        const buffers = this.#gpu.resources.mesh(geometry, null, false)
        this.#gpu.programs.bound.bindVertexArray(buffers.vao)
        gl.drawArrays(gl.POINTS, 0, geometry.drawnVertices)
      }
      if (round) gs.set(gl.BLEND, false)
      this.info.drawCalls++
      this.#gpu.programs.bound.drawn.calls++
      return
    }

    // triangles
    if (!mat3.normalFromMat4(this.#normalMatrix, worldMatrix)) mat3.identity(this.#normalMatrix)
    program.normalMatrix(this.#normalMatrix)
    if (material.doubleSided && !side) {
      gs.set(gl.CULL_FACE, false)
    } else {
      gs.set(gl.CULL_FACE, true)
      gs.cullFace(side === 'back' ? gl.FRONT : gl.BACK)
    }
    // surfaces sit a hair behind their own depth, so a line lying on one - an edge, a seam, a
    // drawing's outline - shows whole rather than fighting it pixel by pixel (off again after the run
    // of draws - #endDraws)
    gs.set(gl.POLYGON_OFFSET_FILL, true)
    // a two-sided surface by a fixed amount only, not by its slope as well: where it turns away from
    // the eye its near and far sides meet edge-on at different slopes, and the steeper - often the
    // near one - would be put behind the other: specks of the far side, lit as an inside, along the rim
    gs.polygonOffset(material.doubleSided && !side ? 0 : 1, 2)
    // a mirroring transform (negative scale), the node's or an instance's own, reverses the winding -
    // which also says which side is the back, for double-sided materials
    this.info.triangles += this.#gpu.resources.drawWound(program, geometry, instances, worldMatrix, this.#setFront, material.anisotropy > 0 && !material.unlit)
    this.info.drawCalls++
  }

  /** Sets frontFace on the context itself, for passes that set render state directly. @param {number} winding */
  #rawFront = (winding) => this.gl.frontFace(winding)

  /** Sets frontFace through GLState, for drawWound. @param {number} winding */
  #setFront = (winding) => this.#glState?.frontFace(winding)

  /**
   * Fill a section plane's cut through its solids. Each pixel's faces behind the plane are counted
   * into the stencil - in through a front face, out through a back one - so where the count isn't
   * zero, the plane there is inside a solid. A square on the plane, lit like any surface, is then
   * drawn over just those pixels: at the plane's own depth, so faces lying in it can't fight it.
   * @param {FrameCap} cap @param {FrameDescription} frame @param {FrameState} state
   */
  #cap(cap, frame, state) {
    const gl = this.gl
    const programs = this.#gpu.programs
    // each solid's counting program: placed, moved by its hooks and cut out as the picture draws it
    const shapes = cap.items.map((item) => shapeDefines(item, true))
    const masks = shapes.map(({ defines, hook }) => programs.get('clip-mask', defines, CLIP_MASK, hook?.source))
    if (!masks.every((p) => programs.isReady(p))) {
      if (!state.wait) {
        this.info.compiling++
        return
      }
      shapes.forEach(({ defines, hook }) => programs.ready('clip-mask', defines, CLIP_MASK, hook?.source))
    }
    gl.enable(gl.STENCIL_TEST)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, 0, state.width, state.height)
    gl.clearStencil(0)
    gl.clear(gl.STENCIL_BUFFER_BIT)
    gl.disable(gl.SCISSOR_TEST)
    // count every face, hidden or not, without drawing a thing
    gl.colorMask(false, false, false, false)
    gl.depthMask(false)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.stencilFunc(gl.ALWAYS, 0, 0xff)
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.INCR_WRAP)
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.DECR_WRAP)
    cap.items.forEach((item, i) => {
      const program = masks[i], { hook, cutout } = shapes[i]
      if (program.failed) return
      this.#gpu.programs.bound.useProgram(program.program)
      program.set('uViewProjection', frame.camera.viewProjection)
      program.model(item.worldMatrix)
      setPlacementUniforms(program, item, this.#gpu.resources)
      setShapeUniforms(program, item, cutout, (t) => this.#gpu.resources.texture(t))
      program.set('uClipPlane', cap.plane)
      if (hook) setHookUniforms(program, item.material, frame.time ?? 0, frame.camera.position, (t) => this.#gpu.resources.texture(t))
      // front and back faces counted apart, so as the transforms wind them
      this.#gpu.resources.drawWound(program, item.geometry, item.instances, item.worldMatrix, this.#rawFront)
      this.info.drawCalls++
    })
    gl.colorMask(true, true, true, true)
    // then the plane, just where the count says
    gl.stencilFunc(gl.NOTEQUAL, 0, 0xff)
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP)
    // the counting set render state directly, so what GLState remembers starts again (#beginDraws)
    this.#beginDraws()
    this.#draw(this.#capItem(cap), frame, false, state)
    this.#endDraws()
    gl.disable(gl.STENCIL_TEST)
  }

  /**
   * Show subtrees through what is in front of them (Node.silhouette): each one's shape, as a flat
   * tint, over just the pixels where it is hidden. Their meshes are drawn twice into the finished
   * picture's depth, writing none: first all of them where they are in view, marking those pixels in
   * the stencil - nudged towards the camera, so a surface meets its own depth - then each where
   * something is nearer, tinting every pixel not marked, once. So a shape's far side, behind its own
   * near side, is left alone - and so is any of them that is in view, whichever is behind it.
   * @param {import('../frame.js').FrameSilhouette[]} silhouettes @param {FrameDescription} frame @param {FrameState} state
   */
  #silhouettes(silhouettes, frame, state) {
    const gl = this.gl
    const programs = this.#gpu.programs
    const encoded = (/** @type {number} */ c) => (state.linear ? c : c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)
    const drawn = silhouettes.map(({ items, color, opacity }) => {
      const shapes = items.map((item) => shapeDefines(item, true))
      for (const shape of shapes) shape.defines.push('TINT')
      // the tint as it is written: premultiplied, in the picture's encoding
      const tint = [encoded(color[0]) * opacity, encoded(color[1]) * opacity, encoded(color[2]) * opacity, opacity]
      return { items, shapes, tint, masks: shapes.map(({ defines, hook }) => programs.get('silhouette', defines, CLIP_MASK, hook?.source)) }
    })
    if (!drawn.every(({ masks }) => masks.every((p) => programs.isReady(p)))) {
      if (!state.wait) {
        this.info.compiling++
        return
      }
      for (const { shapes } of drawn) shapes.forEach(({ defines, hook }) => programs.ready('silhouette', defines, CLIP_MASK, hook?.source))
    }
    const shapesOnly = () => {
      for (const { items, shapes, masks, tint } of drawn) {
        items.forEach((item, i) => {
          const program = masks[i], { hook, cutout } = shapes[i]
          if (program.failed) return
          this.#gpu.programs.bound.useProgram(program.program)
          program.set('uViewProjection', frame.camera.viewProjection)
          program.model(item.worldMatrix)
          setPlacementUniforms(program, item, this.#gpu.resources)
          setShapeUniforms(program, item, cutout, (t) => this.#gpu.resources.texture(t))
          program.set('uTint', tint)
          if (hook) setHookUniforms(program, item.material, frame.time ?? 0, frame.camera.position, (t) => this.#gpu.resources.texture(t))
          this.#gpu.resources.drawWound(program, item.geometry, item.instances, item.worldMatrix, this.#rawFront)
          this.info.drawCalls++
        })
      }
    }
    gl.enable(gl.STENCIL_TEST)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, 0, state.width, state.height)
    gl.clearStencil(0)
    gl.clear(gl.STENCIL_BUFFER_BIT)
    gl.disable(gl.SCISSOR_TEST)
    gl.depthMask(false)
    gl.enable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    // where any of them is in view: marked, nothing drawn
    gl.colorMask(false, false, false, false)
    gl.depthFunc(gl.LEQUAL)
    gl.enable(gl.POLYGON_OFFSET_FILL)
    gl.polygonOffset(-1, -4)
    gl.stencilFunc(gl.ALWAYS, 1, 0xff)
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE)
    shapesOnly()
    gl.disable(gl.POLYGON_OFFSET_FILL)
    // where something is in front, and none of them is in view: the tint, laid over once a pixel
    gl.colorMask(true, true, true, true)
    gl.depthFunc(gl.GREATER)
    gl.stencilFunc(gl.EQUAL, 0, 0xff)
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    shapesOnly()
    gl.depthFunc(gl.LEQUAL)
    gl.disable(gl.STENCIL_TEST)
    // render state was set directly, so what GLState remembers starts again
    this.#beginDraws()
    this.#endDraws()
  }

  /** A cap's square, laid on its plane over the cut and facing out of it. @param {FrameCap} cap @returns {DrawItem} */
  #capItem(cap) {
    const hex = cap.color.getHex()
    let material = this.#capMaterials.get(hex)
    if (!material) this.#capMaterials.set(hex, material = new Material({ color: cap.color.getStyle(), roughness: 0.6 }))
    // axes for the square: y along the plane's normal, x and z across it
    const [nx, ny, nz] = cap.plane
    const across = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    let ax = ny * across[2] - nz * across[1], ay = nz * across[0] - nx * across[2], az = nx * across[1] - ny * across[0]
    const l = Math.hypot(ax, ay, az)
    ax /= l
    ay /= l
    az /= l
    // x cross y gives z, so the square keeps facing +y - out of the cut
    const bx = ay * nz - az * ny, by = az * nx - ax * nz, bz = ax * ny - ay * nx
    const s = cap.radius * 1.05, c = cap.center
    const worldMatrix = /** @type {any} */ (new Float32Array([ax * s, ay * s, az * s, 0, nx, ny, nz, 0, bx * s, by * s, bz * s, 0, c[0], c[1], c[2], 1]))
    return { node: CAP_NODE, geometry: CAP_SQUARE, material, worldMatrix, instances: null, depth: 0, clip: null }
  }

  /**
   * Whether a draw's program has compiled - finishing it when it has. Still compiling, it is counted
   * and drawn once done, rather than holding up everything else; a frame that must be whole (toImage)
   * waits for it.
   * @param {{ program: import('./programs.js').Program, defines: string[] }} chosen @param {'mesh' | 'points' | 'lines'} kind
   * @param {import('./hooks.js').Hook | null} hook @param {FrameState} state
   */
  #settled(chosen, kind, hook, state) {
    const programs = this.#gpu.programs
    if (programs.isReady(chosen.program)) return true
    if (!state.wait) {
      this.info.compiling++
      return false
    }
    programs.ready(kind, chosen.defines, undefined, hook?.source)
    return true
  }
}

