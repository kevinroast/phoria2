// Which program a draw uses. It follows from the material (its features, hooks, fog, the maps it reads
// from a second UV set or through a shared sampler), the frame (lights, shadows, fog, occlusion,
// linear output) and the draw itself (instanced, cut, posed, drawn over glass...). Working out the
// defines for every draw is too slow, so a draw is told apart by a number - its signature - and the
// frame's first draw with each signature works them out for the rest. So the signature must tell
// apart everything the defines do: drawSignature and drawDefines are written side by side here, and
// with `checking.on` (the tests) every draw works its defines out again and compares.
import { EXTENSION_MAP_DEFINES, definesOf, featuresOf, featuresOfMask, secondUvDefines, sharedSamplers } from '../material/features.js'
import { SLOT_OF_DEFINE } from '../material/maps.js'
import { warnOnce } from '../validate.js'
import { hookFor, hooksLoading } from './hooks.js'
import { hasParts } from './parts.js'
import { morphCount, placementDefines, skinOf } from './shape.js'

/** @import { DrawItem } from '../frame.js' */
/** @import { Material } from '../material/Material.js' */
/** @import { MaterialFeatures } from '../material/features.js' */
/** @import { Hook } from './hooks.js' */
/** @import { Program, Programs } from './programs.js' */
/** @import { ShadowMap } from './passes.js' */
/** @import { Occlusion } from './effects.js' */
/** @import { FrameState } from './WebGLRenderer.js' */

/**
 * A program chosen for a signature: the defines it was asked for, those it was made with - fewer,
 * once `shed` steps of SHED have left things out - and the program.
 * @typedef {{ asked: string[], defines: string[], program: Program, shed?: number }} Chosen
 */

/**
 * What a material's draws share within a frame: its features for the kind of drawable, its shader
 * hooks, the map slots it reads, and its programs by the draw's signature. `own` is the material's
 * part of a draw's signature.
 * @typedef {{ features: MaterialFeatures, hook: Hook | null, slots: string[], own: number, programs: Map<number, Chosen>, loading: boolean }} DrawMemo
 */

/**
 * What decides a draw's program beyond its material - worked out by the renderer for each draw.
 * @typedef {object} DrawTraits
 * @property {'mesh' | 'points' | 'lines'} kind
 * @property {DrawItem} item
 * @property {boolean} sprites points drawn as squares
 * @property {boolean} receives a lit mesh receiving the frame's shadows
 * @property {ShadowMap[]} shadows those shadows (none when it doesn't receive them)
 * @property {{ linear: boolean } | null} fog the frame's fog, when the material takes it
 * @property {boolean} shadowTexels the debug view of shadow texels
 * @property {Occlusion | null} ssao ambient occlusion, on a lit opaque mesh
 * @property {boolean} behind glass, drawn over the picture behind it
 * @property {boolean} self one-sided glass, by its own nearest depth
 */

/** Compare each draw's defines with those its signature found - for the tests. */
export const checking = { on: false }

// each set of shader hooks a number
/** @type {WeakMap<object, number>} */
const hookIds = new WeakMap()
let hooksSeen = 0
/** @param {object} hook */
const hookId = (hook) => {
  let id = hookIds.get(hook)
  if (id === undefined) hookIds.set(hook, id = ++hooksSeen)
  return id
}

// The signature is one number: the draw's own 9 flag bits, then the material's part from bit 9, then a
// skinned or morphed mesh's part from bit 40. Both parts are small numbers handed out in turn, so the
// whole stays exact - a number is an exact integer only to 2^53; past it the low bits (instanced,
// clipped) would be lost, one draw taking another's program. Room for 2^31 material parts and 2^13
// deform parts.
const SIGNATURE_DEFORM = 2 ** 40
/** Each material part of a signature, by what it is made of. @type {Map<string, number>} */
const OWN_NUMBERS = new Map()
/** Each deform part, by its make-up. 0 is none. @type {Map<number, number>} */
const DEFORM_NUMBERS = new Map([[0, 0]])
/** @template K @param {Map<K, number>} numbers @param {K} key */
const numberFor = (numbers, key) => {
  let n = numbers.get(key)
  if (n === undefined) numbers.set(key, n = numbers.size)
  return n
}

/**
 * A skinned or morphed mesh's part of its signature - skinned or not, how many blend shapes and
 * whether they move normals, as placementDefines makes its defines - as a small number. Called for
 * every draw, so it makes no objects.
 * @param {DrawItem} item @returns {number}
 */
function deformPart(item) {
  const { node, geometry } = item
  const skinned = skinOf(node, geometry) ? 1 : 0, targets = morphCount(node, geometry)
  if (!skinned && !targets) return 0
  const normals = targets && /** @type {NonNullable<typeof geometry.deform>} */ (geometry.deform).targets.some((t) => t.normals) ? 2 : 0
  return numberFor(DEFORM_NUMBERS, skinned + normals + targets * 4)
}

/**
 * A material's features, hooks and programs for a kind of drawable, this frame: worked out by its
 * first draw, read by the rest.
 * @param {Material} material @param {'mesh' | 'points' | 'lines'} kind @param {FrameState} state
 * @returns {DrawMemo}
 */
export function materialMemo(material, kind, state) {
  let kinds = state.memo.get(material)
  if (!kinds) state.memo.set(material, kinds = new Map())
  const memo = kinds.get(kind)
  return memo ?? makeMemo(material, kind, state, kinds)
}

/**
 * materialMemo's work, the first time a frame draws a material as a kind - apart from it, so its
 * closures don't cost every later draw a context object.
 * @param {Material} material @param {'mesh' | 'points' | 'lines'} kind @param {FrameState} state @param {Map<string, DrawMemo>} kinds
 * @returns {DrawMemo}
 */
function makeMemo(material, kind, state, kinds) {
  // the features collect found for the sort, when it did (opaque things); else found now
  const mask = state.masks?.[kind].get(material)
  const features = mask === undefined ? featuresOf(material, kind) : featuresOfMask(mask, kind), hook = hookFor(material)
  // the maps it reads: its features' - not every map it has, a lit map on an unlit material or a coat's
  // map without a coat reading nothing
  const slots = /** @type {string[]} */ (features.all.map((f) => f.slot).filter(Boolean))
  // what else of the material decides its program: its fog, the maps it reads from a second UV set,
  // its hooks, and the maps that share one texture unit - alike in those and in features, materials
  // share their programs
  const second = slots.filter((slot) => /** @type {any} */ (material)[slot]?.uvSet === 1).join()
  const shared = kind === 'mesh' ? sharedSamplers(material, features).join() : ''
  const own = numberFor(OWN_NUMBERS, `${material.fog ? 1 : 0}|${second}|${hook ? hookId(hook) : 0}|${shared}`) * 512
  let programs = state.programs.get(features.key)
  if (!programs) state.programs.set(features.key, programs = new Map())
  // GLSL of its features or its hooks still loading (parts.js): left out until it arrives
  const loading = (features.part !== null && !hasParts(features.part)) || hooksLoading(material)
  const memo = { features, hook, slots, own, programs, loading }
  kinds.set(kind, memo)
  return memo
}

/**
 * A draw's signature: alike for draws whose defines are alike (drawDefines), with the same memo's
 * programs.
 * @param {DrawTraits} t @param {DrawMemo} memo @returns {number}
 */
export function drawSignature(t, memo) {
  const { item } = t, geometry = item.geometry
  return ((item.instances ? 1 : 0) | (item.clip ? 2 : 0) | (t.sprites ? 4 : 0) | (t.receives ? 8 : 0) | (t.ssao ? 16 : 0) | (t.behind ? 32 : 0)
    | (geometry.colors !== null ? 64 : 0) | (geometry.uvs2 ? 128 : 0) | (t.self ? 256 : 0)) + memo.own + deformPart(item) * SIGNATURE_DEFORM
}

/**
 * A draw's defines: placed and cut as every pass draws it, the material's features and the frame's
 * lights, then its shadows, fog, occlusion, glass and hooks.
 * @param {DrawTraits} t @param {DrawMemo} memo @param {FrameState} state @returns {string[]}
 */
export function drawDefines(t, memo, state) {
  const { kind, item } = t, { material, geometry } = item
  const d = placementDefines(item)
  // drawn in linear light, for a chain that encodes the picture at its end
  if (state.linear) d.push('LINEAR_OUTPUT')
  d.push(...definesOf(memo.features, material, geometry))
  if (kind === 'mesh') {
    if (!material.unlit) {
      d.push(...state.lightDefines)
      if (state.environment) d.push('ENV_MAP')
      else if (state.studio) d.push('STUDIO')
    }
    // a map set to the second UV set reads it - where the geometry has one
    d.push(...secondUvDefines(material, geometry, memo.slots))
    // maps of the same texture read through one sampler
    d.push(...sharedSamplers(material, memo.features))
  }
  if (t.sprites) d.push('SPRITES')
  for (const shadow of t.shadows) {
    d.push(shadow.define)
    if (shadow.soft) d.push(shadow.soft.define)
    // glass in the light's way colours it
    if (shadow.glass) d.push(shadow.glass.define)
  }
  if (t.shadows.length && t.shadowTexels) d.push('DEBUG_SHADOW_TEXELS')
  if (t.fog) {
    d.push('FOG')
    if (t.fog.linear) d.push('FOG_LINEAR')
    if (material.blending === 'additive') d.push('FOG_ADD')
    else if (material.blending === 'multiply') d.push('FOG_MULTIPLY')
  }
  if (t.ssao) d.push('SSAO', ...(t.ssao.depth ? ['SSAO_DEPTH'] : []))
  if (t.behind) d.push('REFRACTION')
  if (t.self) d.push('GLASS_SELF')
  // a material's own GLSL, spliced into this program
  if (memo.hook) d.push(...memo.hook.defines)
  return d
}

/**
 * The program for a draw - the one its signature found this frame, else made from its defines. With
 * `checking.on`, the defines are worked out again and must be those the signature found.
 * @param {DrawTraits} t @param {DrawMemo} memo @param {FrameState} state @param {Programs} programs
 * @returns {Chosen}
 */
export function chooseProgram(t, memo, state, programs) {
  const signature = drawSignature(t, memo)
  let chosen = memo.programs.get(signature)
  if (chosen && !checking.on) return chosen
  const defines = drawDefines(t, memo, state)
  if (chosen) {
    if (chosen.asked.join() !== defines.join()) {
      throw new Error(`phoria2: signature ${signature} found a program for [${chosen.asked}], not this draw's [${defines}]`)
    }
    return chosen
  }
  chosen = { asked: defines, defines, program: programs.get(t.kind, defines, undefined, memo.hook?.source) }
  memo.programs.set(signature, chosen)
  return chosen
}

/** A define's name, without its value or a shared sampler's _FROM. @param {string} d */
const defineName = (d) => d.split(' ')[0].replace(/_FROM$/, '')
/**
 * What a lit mesh is drawn without, in turn, on a device without the texture units for all of it -
 * the least missed first: the extensions' maps (their effects kept, at their factors), the caustics
 * on it, glass's colour in its shadows, its shadows' softness, ambient occlusion. A draw has 16 units,
 * and a heavily mapped material in a frame with every kind of shadow, glass and caustics can want more.
 * @type {{ drops: (define: string) => boolean, what: (dropped: string[]) => string }[]}
 */
const SHED = [
  {
    drops: (d) => EXTENSION_MAP_DEFINES.has(defineName(d)),
    what: (dropped) => dropped.filter((d) => EXTENSION_MAP_DEFINES.has(d)).map((d) => SLOT_OF_DEFINE[d]).join(', '),
  },
  { drops: (d) => d === 'CAUSTICS', what: () => 'caustics' },
  { drops: (d) => d === 'SHADOW_GLASS' || d === 'SPOT_SHADOWS_GLASS', what: () => "glass's colour in its shadows" },
  { drops: (d) => d === 'SHADOW_SOFT' || d === 'SPOT_SHADOWS_SOFT' || d === 'POINT_SHADOW_SOFT', what: () => 'soft shadows' },
  { drops: (d) => d === 'SSAO' || d === 'SSAO_DEPTH', what: () => 'ambient occlusion' },
]

/**
 * A draw's program with less in it, for a device without the texture units for all of it: the next
 * step of SHED that leaves something out - said once for the material - kept for the signature, or
 * null when no step does.
 * @param {Chosen} chosen @param {DrawTraits} t @param {DrawMemo} memo @param {Programs} programs
 * @returns {Chosen | null}
 */
export function shedProgram(chosen, t, memo, programs) {
  const material = t.item.material
  for (let step = chosen.shed ?? 0; step < SHED.length; step++) {
    const { drops, what } = SHED[step]
    const dropped = chosen.defines.filter(drops)
    if (!dropped.length) continue
    warnOnce(material, `material '${material.name}' samples more textures than this device can in one draw - drawn without ${what(dropped)}`)
    const defines = chosen.defines.filter((d) => !drops(d))
    const less = { asked: chosen.asked, defines, program: programs.get(t.kind, defines, undefined, memo.hook?.source), shed: step + 1 }
    memo.programs.set(drawSignature(t, memo), less)
    return less
  }
  return null
}
