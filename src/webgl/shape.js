// The passes that draw only a mesh's shape - shadow maps, the depth prepass, GPU picking, outline
// masks - draw it as the picture does: instanced, cut by its clip, with a cut-out's holes, moved by
// its shader hooks. One place says how, so a new kind of shape reaches every pass at once.
import { hookFor, passDefines } from './hooks.js'
import * as mat3 from '../math/mat3.js'
import { morphStride, uvMatrix } from './resources.js'
import { featureDefines, glassFilterParts, secondUvDefines } from '../material/features.js'

/** @import { DrawItem } from '../frame.js' */
/** @import { Hook } from './hooks.js' */
/** @import { Texture } from '../material/Texture.js' */

/**
 * The skin a drawable is posed by on the GPU - its node's, where its geometry has the joints - or null.
 * @param {any} node @param {import('../geometry/Geometry.js').Geometry} geometry
 * @returns {import('../scene/deform.js').Skin | null}
 */
export const skinOf = (node, geometry) => (node.skin && geometry.deform?.joints ? node.skin : null)

/**
 * How many blend shapes a drawable mixes on the GPU - where its node has weights and its geometry the
 * targets - or 0.
 * @param {any} node @param {import('../geometry/Geometry.js').Geometry} geometry
 * @returns {number}
 */
export const morphCount = (node, geometry) => (node.morphWeights ? geometry.deform?.targets.length ?? 0 : 0)

/**
 * How an item is placed and cut, in every pass that draws it - the picture's own included: its
 * instances, the clip that cuts it, and whether it is dissolving.
 * @param {DrawItem} item
 * @returns {string[]}
 */
export function placementDefines(item) {
  const defines = item.instances ? ['INSTANCED'] : []
  if (item.clip) defines.push('CLIP')
  if (item.dissolve) defines.push('DISSOLVE')
  // a skinned or morphed mesh, posed on the GPU - in every pass, so its shadow and pick follow it
  if (skinOf(item.node, item.geometry)) defines.push('SKINNED')
  const targets = morphCount(item.node, item.geometry)
  if (targets) defines.push(`MORPH ${targets}`, `MORPH_STRIDE ${morphStride(item.geometry)}`)
  return defines
}

/**
 * The uniforms placementDefines' skin and blend shapes read: the joints' matrices, the morph
 * targets and their weights. Every pass that sets a mesh's uModel calls this beside it.
 * @param {{ set: (name: string, value: any) => void }} program
 * @param {DrawItem} item @param {import('./resources.js').Resources} resources
 */
export function setPlacementUniforms(program, item, resources) {
  const node = /** @type {any} */ (item.node), skin = skinOf(node, item.geometry)
  if (skin) {
    skin.update(item.worldMatrix)
    program.set('uJoints', resources.jointTexture(skin))
  }
  if (morphCount(node, item.geometry)) {
    program.set('uMorphs', resources.morphTexture(item.geometry))
    program.set('uMorphWeights', node.morphWeights)
    program.set('uMorphVertices', item.geometry.vertexCount)
  }
}

/**
 * How a point set's points are shaped - the same in every pass that draws them, the picture's and the
 * pick's: sized by distance and round unless a map draws them, as the feature table says
 * (SIZE_ATTENUATION, MAP), and drawn as camera-facing squares (SPRITES) where the node asks.
 * @param {DrawItem} item
 * @returns {string[]}
 */
export function pointsDefines(item) {
  /** @type {string[]} */
  const d = featureDefines(item.material, 'points', item.geometry).filter((x) => x === 'SIZE_ATTENUATION' || x === 'MAP')
  if (/** @type {any} */ (item.node).drawsSprites) d.push('SPRITES')
  return d
}

/**
 * What of an item, beyond its material, shapeDefines reads - as a small number, so a pass can keep
 * one choice of program a material and number: instanced, clipped, dissolving, and a second UV set (where a
 * cut-out's map may be read from). -1 for a skinned or morphed item, whose defines also count its
 * joints and targets: worked out each time. Anything shapeDefines comes to read from the item must
 * be in this number too.
 * @param {DrawItem} item
 * @returns {number}
 */
export function shapePlacement(item) {
  const { node, geometry } = item
  if (skinOf(node, geometry) || morphCount(node, geometry)) return -1
  return (item.instances ? 1 : 0) | (item.clip ? 2 : 0) | (geometry.uvs2 ? 4 : 0) | (geometry.colors ? 8 : 0) | (item.dissolve ? 16 : 0)
}

/**
 * The defines for drawing an item's shape, its hooks, and whether it is a cut-out. What it reads of
 * the item beyond its material is shapePlacement's.
 * @param {DrawItem} item
 * @param {boolean} fragmentHook the pass runs the fragment hook too, for the holes it cuts
 * @returns {{ defines: string[], hook: Hook | null, cutout: boolean }}
 */
export function shapeDefines(item, fragmentHook) {
  const { material, geometry } = item
  const defines = placementDefines(item)
  // a cut-out's holes: the map's alpha against the material's threshold, the map read as the
  // picture reads it - projected, for a triplanar one; from the second UV set, if it is on that
  const cutout = material.alphaTest > 0
  if (cutout) {
    defines.push('ALPHA_TEST')
    if (material.map) {
      defines.push('MAP')
      if (material.triplanar > 0) defines.push('TRIPLANAR')
      defines.push(...secondUvDefines(material, geometry, ['map']))
    }
  }
  const hook = hookFor(material)
  if (hook) {
    const hookDefines = passDefines(hook, fragmentHook)
    defines.push(...hookDefines)
    // a fragment hook's base has the vertices' colours, as the picture's has
    if (hookDefines.includes('HOOK_FRAGMENT') && material.vertexColors && geometry.colors) defines.push('VERTEX_COLORS')
  }
  return { defines, hook, cutout }
}

/** A normal matrix worked out for a draw, and given straight to the program. */
const NORMAL_MATRIX = new Float32Array(9)

/**
 * The uniforms those defines read: the clip's plane, how far it has dissolved, a cut-out's opacity, threshold and map - and,
 * for a fragment hook, the normal matrix, colour and opacity, so its normal and base are the
 * picture's (what it discards by them cut away from shadows, outlines and picking alike).
 * @param {{ set: (name: string, value: any) => void, normalMatrix?: (m: ArrayLike<number>) => void }} program
 * @param {DrawItem} item @param {boolean} cutout
 * @param {(t: Texture) => WebGLTexture} texture the GL texture for a map
 */
export function setShapeUniforms(program, item, cutout, texture) {
  if (item.clip) program.set('uClipPlane', item.clip.plane)
  if (item.dissolve) program.set('uDissolve', item.dissolve)
  if (item.material.shader?.fragment && program.normalMatrix) {
    if (!mat3.normalFromMat4(NORMAL_MATRIX, item.worldMatrix)) mat3.identity(NORMAL_MATRIX)
    program.normalMatrix(NORMAL_MATRIX)
    // and its base colour and opacity (HOOK_BASE) - a cut-out sets the opacity below, as well
    program.set('uColor', item.material.color)
    program.set('uOpacity', item.material.opacity)
  }
  if (!cutout) return
  const material = item.material
  program.set('uOpacity', material.opacity)
  program.set('uAlphaTest', material.alphaTest)
  const map = material.map
  if (!map) return
  program.set('uMapUv', uvMatrix(map))
  program.set('uMap', texture(map))
  if (material.triplanar > 0) program.set('uTriplanar', material.triplanar)
}

/**
 * Glass's maps in the passes that see glass from a light - its coloured shadow and caustics: its
 * thickness map, and its colour map (stained glass colours the light through it), read as the
 * picture reads them - the defines, added to shapeDefines' own.
 * @param {DrawItem} item @param {string[]} defines
 */
export function glassMapDefines(item, defines) {
  const { material, geometry } = item
  if (!material.thicknessMap && !material.map) return
  if (material.thicknessMap) addDefine(defines, 'THICKNESS_MAP')
  if (material.map) addDefine(defines, 'GLASS_MAP')
  if (material.triplanar > 0) addDefine(defines, 'TRIPLANAR')
  const slots = /** @type {('thicknessMap' | 'map')[]} */ ([material.thicknessMap && 'thicknessMap', material.map && 'map'].filter(Boolean))
  for (const d of secondUvDefines(material, geometry, slots)) addDefine(defines, d)
}

/** A define, unless the list has it. @param {string[]} defines @param {string} d */
function addDefine(defines, d) {
  if (!defines.includes(d)) defines.push(d)
}

/**
 * What of the light a glass caster lets through, in parts (glassFilterParts), for the passes that
 * work it out at each pixel - its coloured shadow, and caustics.
 * @param {{ set: (name: string, value: any) => void }} program @param {DrawItem} item
 */
export function setGlassUniforms(program, item) {
  const { through, body } = glassFilterParts(item.material, item.worldMatrix)
  program.set('uGlassThrough', through)
  program.set('uGlassBody', body)
}

/**
 * The uniforms glassMapDefines' code reads: the maps, where each is read.
 * @param {{ set: (name: string, value: any) => void }} program
 * @param {DrawItem} item @param {(t: Texture) => WebGLTexture} texture the GL texture for a map
 */
export function setGlassMapUniforms(program, item, texture) {
  const material = item.material, thickness = material.thicknessMap, map = material.map
  if (thickness) {
    program.set('uThicknessMap', texture(thickness))
    program.set('uThicknessMapUv', uvMatrix(thickness))
  }
  if (map) {
    program.set('uMap', texture(map))
    program.set('uMapUv', uvMatrix(map))
  }
  if ((thickness || map) && material.triplanar > 0) program.set('uTriplanar', material.triplanar)
}
