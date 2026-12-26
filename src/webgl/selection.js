// Which program a draw uses. It follows from the material (its features, hooks, fog, the maps it reads
// from a second UV set or through a shared sampler), the frame (lights, shadows, fog, occlusion,
// linear output) and the draw itself (instanced, cut, posed, drawn over glass...). Working out the
// defines for every draw is too slow, so a draw is told apart by a number - its signature - and the
// frame's first draw with each signature works them out for the rest. So the signature must tell
// apart everything the defines do: drawSignature and drawDefines are written side by side here, and
// with `checking.on` (the tests) every draw works its defines out again and compares.
import { EXTENSION_MAP_DEFINES, definesOf, featuresOfMask, frameMask, secondUvDefines, sharedSamplers } from '../material/features.js'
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
 * What a material's draws share: its features for the kind of drawable, its shader hooks, the map
 * slots it reads and `own`, the material's part of a draw's signature - kept from frame to frame
 * while what they follow from stays the same (`mask`, `fog`, the hook, and each slot's texture and
 * UV set: `maps`, `uvSets`). And the frame's: its programs by the draw's signature, and whether its
 * GLSL is still loading - set by the first draw of each drawing (`serial`).
 * @typedef {{ features: MaterialFeatures, hook: Hook | null, slots: string[], own: number, programs: Map<number, Chosen>, loading: boolean,
 *   serial: number, mask: number, fog: boolean, maps: (object | null)[], uvSets: number[] }} DrawMemo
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
 * @property {boolean} back solid glass that bends again where the light leaves it: its back surface drawn first
 * @property {boolean} probe lit by a reflection probe's picture, not the scene's environment
 * @property {boolean} smooth a solid cut-out whose edge is smoothed by the samples it covers (the frame's smoothCuts)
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

// The signature is one number: the draw's own 10 flag bits, then the material's part from bit 10, then a
// skinned or morphed mesh's part from bit 40. Both parts are small numbers handed out in turn, so the
// whole stays exact - a number is an exact integer only to 2^53; past it the low bits (instanced,
// clipped) would be lost, one draw taking another's program. Room for 2^28 material parts and 2^13
// deform parts.
const SIGNATURE_DEFORM = 2 ** 40
// above a material's own part (a count times 1024), below the deforming's
const SIGNATURE_SMOOTH = 2 ** 39
const SIGNATURE_BACK = 2 ** 38
const SIGNATURE_PROBE = 2 ** 37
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

// Each material's memo for each kind it is drawn as, kept from frame to frame: a scene of a material
// a mesh would otherwise work each one out - a table, a record, lists and strings - at every frame
/** @type {WeakMap<Material, { mesh: DrawMemo | null, points: DrawMemo | null, lines: DrawMemo | null }>} */
const MEMOS = new WeakMap()
/** @type {Map<number, Chosen>} */
const NO_PROGRAMS = new Map()

/**
 * A material's features, hooks and programs for a kind of drawable: checked by its first draw of
 * each drawing, read by the rest.
 * @param {Material} material @param {'mesh' | 'points' | 'lines'} kind @param {FrameState} state
 * @returns {DrawMemo}
 */
export function materialMemo(material, kind, state) {
  const kept = MEMOS.get(material), memo = kept ? kept[kind] : null
  return memo && memo.serial === state.serial ? memo : memoFor(material, kind, state, kept)
}

/**
 * materialMemo's work, at a material's first draw of a drawing - apart from it, so nothing here
 * costs every later draw. The memo kept is checked against the material as it is now, and made
 * again if what it follows from has changed; then given this drawing's programs.
 * @param {Material} material @param {'mesh' | 'points' | 'lines'} kind @param {FrameState} state
 * @param {{ mesh: DrawMemo | null, points: DrawMemo | null, lines: DrawMemo | null } | undefined} kept
 * @returns {DrawMemo}
 */
function memoFor(material, kind, state, kept) {
  if (!kept) MEMOS.set(material, kept = { mesh: null, points: null, lines: null })
  // the features the frame's sort found, when it did (opaque things); else found now
  const mask = frameMask(material, kind, state.stamp), hook = hookFor(material)
  let memo = kept[kind]
  if (!memo || memo.mask !== mask || memo.fog !== !!material.fog || memo.hook !== hook || !sameMaps(memo, material)) memo = kept[kind] = makeMemo(material, kind, mask, hook)
  const features = memo.features
  let programs = state.programs.get(features.key)
  if (!programs) state.programs.set(features.key, programs = new Map())
  memo.programs = programs
  // GLSL of its features or its hooks still loading (parts.js): left out until it arrives
  memo.loading = (features.part !== null && !hasParts(features.part)) || hooksLoading(material)
  memo.serial = state.serial
  return memo
}

/** Are a memo's slots holding the textures, on the UV sets, it was made for? @param {DrawMemo} memo @param {Material} material */
function sameMaps(memo, material) {
  const slots = memo.slots
  for (let i = 0; i < slots.length; i++) {
    const texture = /** @type {any} */ (material)[slots[i]]
    if (texture !== memo.maps[i] || (texture ? texture.uvSet : 0) !== memo.uvSets[i]) return false
  }
  return true
}

/**
 * A material's memo, from what it is now: what its program follows from besides the draw and the
 * frame. Its programs and serial are the drawing's, set by memoFor.
 * @param {Material} material @param {'mesh' | 'points' | 'lines'} kind @param {number} mask its features (featureMask)
 * @param {Hook | null} hook
 * @returns {DrawMemo}
 */
function makeMemo(material, kind, mask, hook) {
  const features = featuresOfMask(mask, kind)
  // the maps it reads: its features' - not every map it has, a lit map on an unlit material or a coat's
  // map without a coat reading nothing
  const slots = /** @type {string[]} */ (features.all.map((f) => f.slot).filter(Boolean))
  const maps = slots.map((slot) => /** @type {any} */ (material)[slot] ?? null)
  const uvSets = maps.map((texture) => (texture ? texture.uvSet : 0))
  // what else of the material decides its program: its fog, the maps it reads from a second UV set,
  // its hooks, and the maps that share one texture unit - alike in those and in features, materials
  // share their programs
  const second = slots.filter((slot) => /** @type {any} */ (material)[slot]?.uvSet === 1).join()
  const shared = kind === 'mesh' ? sharedSamplers(material, features).join() : ''
  const fog = !!material.fog
  const own = numberFor(OWN_NUMBERS, `${fog ? 1 : 0}|${second}|${hook ? hookId(hook) : 0}|${shared}`) * 1024
  return { features, hook, slots, own, programs: NO_PROGRAMS, loading: false, serial: -1, mask, fog, maps, uvSets }
}

/**
 * A draw's signature: alike for draws whose defines are alike (drawDefines), with the same memo's
 * programs.
 * @param {DrawTraits} t @param {DrawMemo} memo @returns {number}
 */
export function drawSignature(t, memo) {
  const { item } = t, geometry = item.geometry
  return ((item.instances ? 1 : 0) | (item.clip ? 2 : 0) | (t.sprites ? 4 : 0) | (t.receives ? 8 : 0) | (t.ssao ? 16 : 0) | (t.behind ? 32 : 0)
    | (geometry.colors !== null ? 64 : 0) | (geometry.uvs2 ? 128 : 0) | (t.self ? 256 : 0) | (item.dissolve ? 512 : 0)) + memo.own + (t.smooth ? SIGNATURE_SMOOTH : 0) + (t.back ? SIGNATURE_BACK : 0) + (t.probe ? SIGNATURE_PROBE : 0) + deformPart(item) * SIGNATURE_DEFORM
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
      // a reflection probe's picture in place of the scene's environment, whatever that is
      if (t.probe) d.push('ENV_MAP', 'ENV_PROBE')
      else if (state.environment) d.push('ENV_MAP')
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
  if (t.back) d.push('GLASS_BACK')
  if (t.smooth) d.push('ALPHA_TO_COVERAGE')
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
