// What the model loaders share: fetching a file, the options they all take, turning a file's
// up axis and units into the scene's, and the Model they return.
import { Model } from '../gltf/Model.js'
import { Material } from '../material/Material.js'
import * as mat4 from '../math/mat4.js'
import { PhoriaError, checkOneOf, checkOptions, checkRange, describe, fail } from '../validate.js'

/** @import { MaterialOptions } from '../material/Material.js' */

/**
 * @typedef {object} ModelOptions
 * @property {'stl' | '3mf' | 'obj' | 'ply' | 'gltf' | 'glb' | 'splat' | 'spz' | 'sog'} [format] the file's
 *   format, for a url without its extension (an object url, an API's address); otherwise read from the url
 * @property {'y' | 'z' | '-y'} [up] which of the file's axes is up: 'z' turns a Z-up file the scene's way up.
 *   Default 'z' for STL and 3MF (the printing and CAD convention, and 3MF's by spec), 'y' for OBJ and PLY.
 *   '-y' - y down and z forward, as photogrammetry (COLMAP) and Gaussian splat training have it - is for
 *   PLY files and splat captures, whose default it is
 * @property {number} [scale] multiplies every position, to convert the file's units - most are
 *   millimetres: 0.001 for metres (default 1)
 * @property {Material | MaterialOptions} [material] draws every part in this, in place of the file's materials and
 *   colours - one material for a whole part list, a CAD preview (default: the file's, and a plain light grey
 *   where it has none)
 * @property {'flat' | 'smooth' | number} [normals] for files without normals: the angle in degrees under
 *   which neighbouring faces are smoothed together - curves and scans look smooth, a machined part's
 *   right-angled edges stay sharp - or 'smooth' everywhere, or 'flat' faces (default 60)
 * @property {string} [baseUrl] where files the model names (an OBJ's .mtl, its textures) load from
 *   (default: beside the model)
 * @property {boolean} [waitForTextures] resolve once the textures have loaded (default true)
 * @property {boolean} [supports] include the support structures a slicer added to a 3MF file (default false)
 * @property {import('../decoders.js').DecoderPaths} [decoders] glTF: where its Draco and Basis decoders load from
 */

/** Every option loadModel takes; each format takes those that apply to it (OPTIONS_FOR). */
export const MODEL_OPTIONS = ['format', 'up', 'scale', 'material', 'normals', 'baseUrl', 'waitForTextures', 'supports', 'decoders']
export const MODEL_HINTS = {
  upAxis: "use 'up': 'y' or 'z'",
  zUp: "use up: 'z'",
  yUp: "use up: 'y'",
  units: "use 'scale' - 0.001 turns millimetres into metres",
  unit: "use 'scale' - 0.001 turns millimetres into metres",
  creaseAngle: "use 'normals' - the angle in degrees under which faces are smoothed together",
  smooth: "use normals: 'smooth' (or 'flat', or a crease angle in degrees)",
  flat: "use normals: 'flat'",
  flatShading: "use normals: 'flat'",
  type: "use 'format'",
  extension: "use 'format'",
}
const BASE = ['format', 'up', 'scale', 'normals', 'baseUrl']
/** The options each format takes - the rest are errors, with what they're for. */
export const OPTIONS_FOR = {
  stl: [...BASE, 'material'],
  ply: [...BASE, 'material', 'waitForTextures'],
  obj: [...BASE, 'material', 'waitForTextures'],
  '3mf': [...BASE, 'material', 'waitForTextures', 'supports'],
  gltf: ['format', 'baseUrl', 'waitForTextures', 'decoders'],
}
/** The default way up, by format. */
const UP = { stl: 'z', '3mf': 'z', obj: 'y', ply: 'y' }
/** The name each format goes by in messages. */
export const OWNER = { stl: 'loadSTL', ply: 'loadPLY', obj: 'loadOBJ', '3mf': 'load3MF' }

/**
 * The options a loader works from, checked.
 * @typedef {object} Settings
 * @property {string} owner what messages are signed with
 * @property {'y' | 'z' | '-y'} up
 * @property {number} scale
 * @property {number} crease degrees: 0 flat, 180 smooth everywhere
 * @property {() => Material} material the material for parts without one - one, shared, made when first asked for
 * @property {boolean} materialGiven the options gave it - it is used as given, over a file's colours
 * @property {string} baseUrl
 * @property {boolean} waitForTextures
 * @property {boolean} supports
 */

/**
 * A format's options, checked, with their defaults.
 * @param {'stl' | 'ply' | 'obj' | '3mf'} format @param {ModelOptions} options
 * @returns {Settings}
 */
export function settings(format, options = {}) {
  const owner = OWNER[format]
  checkOptions(owner, options, OPTIONS_FOR[format], { ...MODEL_HINTS, ...hintsFor(format) })
  // y down is a scan's or a splat capture's way up: PLY files only
  const up = /** @type {'y' | 'z' | '-y'} */ (options.up === undefined ? UP[format] : checkOneOf(owner, 'up', options.up, format === 'ply' ? ['y', 'z', '-y'] : ['y', 'z']))
  const scale = options.scale === undefined ? 1 : checkRange(owner, 'scale', options.scale, 0, Infinity, { above: true })
  let crease = 60
  if (options.normals === 'flat') crease = 0
  else if (options.normals === 'smooth') crease = 180
  else if (options.normals !== undefined) {
    if (typeof options.normals !== 'number') fail(owner, `'normals' is 'flat', 'smooth' or a crease angle in degrees, got ${describe(options.normals)}`)
    crease = checkRange(owner, 'normals', options.normals, 0, 180)
  }
  /** @type {Material | null} */
  let material = null
  const given = options.material
  if (given !== undefined && (!given || typeof given !== 'object' || Array.isArray(given))) {
    fail(owner, `'material' is material options, { color: 'orange' }, or a Material, got ${describe(given)}`)
  }
  return {
    owner, up, scale, crease,
    materialGiven: given !== undefined,
    material: () => (material ??= given ? Material.fromInput(given) : new Material({ color: '#d4d6da', roughness: 0.55 })),
    baseUrl: options.baseUrl ?? '',
    waitForTextures: options.waitForTextures ?? true,
    supports: !!options.supports,
  }
}

/** Options that belong to other formats: said so, rather than "doesn't take". @param {string} format */
function hintsFor(format) {
  /** @type {Record<string, string>} */
  const hints = {}
  if (format !== '3mf') hints.supports = 'only 3MF files have supports'
  hints.decoders = "only glTF files use decoders - load them with loadModel() or phoria2/gltf"
  if (format === 'stl') hints.waitForTextures = 'STL files have no textures'
  return hints
}

/**
 * A file's bytes, fetched - with what went wrong, in the loader's words, if it can't be.
 * @param {string} owner @param {string} url @returns {Promise<Uint8Array>}
 */
export async function fetchBytes(owner, url) {
  const response = await fetch(url).catch((e) => { throw new PhoriaError(`${owner}: couldn't fetch '${url}' - ${e.message}`) })
  if (!response.ok) throw new PhoriaError(`${owner}: couldn't fetch '${url}' (${response.status} ${response.statusText})`)
  return new Uint8Array(await response.arrayBuffer())
}

/** Where a file's neighbours load from: the folder it is in. @param {string} url */
export function folderOf(url) {
  const href = new URL(url, globalThis.location?.href ?? 'file:///').href
  return href.slice(0, href.lastIndexOf('/') + 1)
}

/**
 * Bytes as a Uint8Array, from whatever a parse function was given.
 * @param {string} owner @param {ArrayBuffer | ArrayBufferView | string} data @returns {Uint8Array}
 */
export function bytesOf(owner, data) {
  if (typeof data === 'string') return new TextEncoder().encode(data)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return fail(owner, `takes the file's bytes (an ArrayBuffer or Uint8Array) or its text, got ${describe(data)}`)
}

/**
 * Positions and normals (3 numbers each) turned from the file's space into the scene's, in place:
 * Z-up turned to Y-up (x, y, z) -> (x, z, -y), y down turned half round x (x, y, z) -> (x, -y, -z), and
 * positions scaled.
 * @param {Float32Array} positions @param {Float32Array | null} normals @param {Settings} s
 */
export function toScene(positions, normals, s) {
  const k = s.scale
  if (s.up === 'z') {
    for (let i = 0; i < positions.length; i += 3) {
      const y = positions[i + 1]
      positions[i] *= k
      positions[i + 1] = positions[i + 2] * k
      positions[i + 2] = -y * k
    }
    if (normals) {
      for (let i = 0; i < normals.length; i += 3) {
        const y = normals[i + 1]
        normals[i + 1] = normals[i + 2]
        normals[i + 2] = -y
      }
    }
  } else if (s.up === '-y') {
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] *= k
      positions[i + 1] *= -k
      positions[i + 2] *= -k
    }
    if (normals) {
      for (let i = 0; i < normals.length; i += 3) {
        normals[i + 1] = -normals[i + 1]
        normals[i + 2] = -normals[i + 2]
      }
    }
  } else if (k !== 1) {
    for (let i = 0; i < positions.length; i++) positions[i] *= k
  }
}

/**
 * A transform in the file's space as the same transform in the scene's: C M C^-1, where C turns the
 * file's up axis and scales (toScene). Its turn and translation, as a node's.
 * @param {ArrayLike<number>} m column-major 4 x 4 @param {Settings} s @returns {Float32Array}
 */
export function sceneMatrix(m, s) {
  const c = mat4.create()
  if (s.up === 'z') c.set([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1])
  if (s.scale !== 1) mat4.scale(c, c, [s.scale, s.scale, s.scale])
  const inverse = mat4.invert(mat4.create(), c)
  const out = mat4.multiply(mat4.create(), c, /** @type {Float32Array} */ (Float32Array.from(m)))
  return mat4.multiply(out, out, /** @type {Float32Array} */ (inverse))
}

/** A Model for a file, named for it. @param {string} name */
export const modelNamed = (name) => new Model({ name: name || 'model' })

/** A file's name without its folder or extension, for the Model. @param {string} url */
export function nameOf(url) {
  const file = (url.split(/[?#]/)[0].split('/').pop() ?? '').replace(/\.[^.]*$/, '')
  try {
    return decodeURIComponent(file) || 'model'
  } catch {
    // a '%' that isn't an escape: the name as it is
    return file || 'model'
  }
}
