// phoria2/models - load models from STL, 3MF, OBJ and PLY files, and glTF and Gaussian splats
// (phoria2/splat) through the same call.
// Each format's code is fetched the first time a file of that format loads, so a page that only
// shows STL parts never downloads the others.
import { checkOneOf, checkOptions, describe, fail, warnOnce } from '../validate.js'
import { MODEL_HINTS, MODEL_OPTIONS, OPTIONS_FOR, bytesOf, fetchBytes, folderOf, nameOf, settings } from './common.js'

/** @import { Model } from '../gltf/Model.js' */
/** @import { ModelOptions } from './common.js' */
/** @typedef {import('./common.js').ModelOptions} ModelOptionsType */

/** @typedef {'stl' | '3mf' | 'obj' | 'ply'} MeshFormat */

/** Each format's parser, loaded when first needed. */
const PARSERS = {
  stl: () => import('./stl.js'),
  ply: () => import('./ply.js'),
  obj: () => import('./obj.js'),
  '3mf': () => import('./threemf.js'),
}
const FORMATS = ['stl', '3mf', 'obj', 'ply', 'gltf', 'glb', 'splat', 'spz', 'sog']
/** Splat captures, read by phoria2/splat. */
const SPLATS = ['splat', 'spz', 'sog']
/** @param {string} format @returns {format is 'splat' | 'spz' | 'sog'} */
const isSplats = (format) => SPLATS.includes(format)
// formats people have that phoria2 doesn't read: what to do instead
const TO_GLTF = 'export it as glTF (.glb) - in Blender: File > Export > glTF 2.0'
const ELSEWHERE = {
  fbx: `FBX isn't read - ${TO_GLTF}, or convert it with FBX2glTF`,
  usd: `USD isn't read - ${TO_GLTF}`,
  usda: `USD isn't read - ${TO_GLTF}`,
  usdc: `USD isn't read - ${TO_GLTF}`,
  usdz: `USDZ isn't read - ${TO_GLTF}`,
  dae: `Collada isn't read - ${TO_GLTF}`,
  blend: `.blend files aren't read - ${TO_GLTF}`,
  '3ds': `3DS isn't read - ${TO_GLTF}`,
  abc: `Alembic isn't read - ${TO_GLTF}`,
  step: "STEP isn't read - export the part as STL or 3MF from the CAD package",
  stp: "STEP isn't read - export the part as STL or 3MF from the CAD package",
  iges: "IGES isn't read - export the part as STL or 3MF from the CAD package",
  igs: "IGES isn't read - export the part as STL or 3MF from the CAD package",
  ifc: `IFC isn't read - ${TO_GLTF}`,
}

/**
 * Load a model of any format phoria2 reads - STL, 3MF, OBJ, PLY, glTF (.glb / .gltf), or a Gaussian
 * splat capture (.splat, .spz, .sog, or a .ply as splat training writes it - drawn by phoria2/splat) - picked
 * from the url's extension, or `format`. Resolves to a Model (a Group) to add to the scene, frame, and
 * find parts in. Z-up files (STL, 3MF) are turned the scene's way up; units are the file's - most
 * are millimetres - and `scale` converts them.
 *
 *     const part = await loadModel('bracket.stl', { scale: 0.001 })   // millimetres to metres
 *     view.scene.add(part)
 *     view.frame(part)
 *
 * @param {string} url
 * @param {ModelOptions} [options]
 * @returns {Promise<Model>}
 */
export async function loadModel(url, options = {}) {
  if (typeof url !== 'string' || !url) fail('loadModel', `takes the model's url, got ${describe(url)}`)
  checkOptions('loadModel', options, MODEL_OPTIONS, MODEL_HINTS)
  const format = formatOf(url, options.format)
  if (format === 'gltf') return gltf(url, options)
  if (isSplats(format)) return splats(format, null, options, url)
  return load(format, url, options)
}

/**
 * A Model from a file's bytes (or an OBJ's text) already in hand - a file the user dropped, say. Says
 * which format it is with `format`.
 *
 *     const model = await parseModel(await file.arrayBuffer(), { format: 'stl' })
 *
 * @param {ArrayBuffer | ArrayBufferView | string} data
 * @param {ModelOptions & { format: 'stl' | '3mf' | 'obj' | 'ply' | 'splat' | 'spz' | 'sog' }} options
 * @returns {Promise<Model>}
 */
export async function parseModel(data, options) {
  if (!options?.format) fail('parseModel', "needs to know the file's format: { format: 'stl' | '3mf' | 'obj' | 'ply' | 'splat' | 'spz' | 'sog' }")
  const format = checkOneOf('parseModel', 'format', options.format, ['stl', '3mf', 'obj', 'ply', 'splat', 'spz', 'sog'])
  if (isSplats(format)) return splats(format, bytesOf('parseModel', data), options, null)
  return parse(/** @type {MeshFormat} */ (format), data, options)
}

/** Load an STL file - binary or ASCII. Z-up unless told otherwise. @param {string} url @param {ModelOptions} [options] @returns {Promise<Model>} */
export const loadSTL = (url, options) => load('stl', url, options)
/** A Model from an STL file's bytes. @param {ArrayBuffer | ArrayBufferView | string} data @param {ModelOptions} [options] @returns {Promise<Model>} */
export const parseSTL = (data, options) => parse('stl', data, options)
/** Load a 3MF file - a 3D printing package: its objects, colours and units. Z-up unless told otherwise. @param {string} url @param {ModelOptions} [options] @returns {Promise<Model>} */
export const load3MF = (url, options) => load('3mf', url, options)
/** A Model from a 3MF file's bytes. @param {ArrayBuffer | ArrayBufferView} data @param {ModelOptions} [options] @returns {Promise<Model>} */
export const parse3MF = (data, options) => parse('3mf', data, options)
/** Load an OBJ file, with the materials and textures its .mtl names. @param {string} url @param {ModelOptions} [options] @returns {Promise<Model>} */
export const loadOBJ = (url, options) => load('obj', url, options)
/** A Model from an OBJ file's text or bytes; its .mtl loads from baseUrl. @param {ArrayBuffer | ArrayBufferView | string} data @param {ModelOptions} [options] @returns {Promise<Model>} */
export const parseOBJ = (data, options) => parse('obj', data, options)
/** Load a PLY file - a mesh, or a point cloud when it has no faces. @param {string} url @param {ModelOptions} [options] @returns {Promise<Model>} */
export const loadPLY = (url, options) => load('ply', url, options)
/** A Model from a PLY file's bytes. @param {ArrayBuffer | ArrayBufferView | string} data @param {ModelOptions} [options] @returns {Promise<Model>} */
export const parsePLY = (data, options) => parse('ply', data, options)

/**
 * Fetch a file and parse it as a format - a splat PLY handed to phoria2/splat.
 * @param {MeshFormat} format @param {string} url @param {ModelOptions} [options]
 */
async function load(format, url, options = {}) {
  const s = settings(format, { ...options, baseUrl: options.baseUrl ?? folderOf(url) })
  const [bytes, parser] = await Promise.all([fetchBytes(s.owner, url), PARSERS[format]()])
  if (format === 'ply' && await splatPLY(bytes, s.owner)) return splats('ply', bytes, options, url)
  return parser.parse(bytes, s, nameOf(url))
}

/**
 * Parse bytes as a format - a splat PLY handed to phoria2/splat.
 * @param {MeshFormat} format @param {ArrayBuffer | ArrayBufferView | string} data @param {ModelOptions} [options]
 */
async function parse(format, data, options = {}) {
  const s = settings(format, options)
  const parser = await PARSERS[format]()
  const bytes = bytesOf(s.owner, data)
  if (format === 'ply' && await splatPLY(bytes, s.owner)) return splats('ply', bytes, options, null)
  return parser.parse(bytes, s, 'model')
}

/**
 * Is a PLY a Gaussian splat capture? Asked of its header's text first, so a plain PLY never loads the
 * splat code. @param {Uint8Array} bytes @param {string} owner
 */
async function splatPLY(bytes, owner) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)))
  const end = head.indexOf('end_header')
  // a training .ply's colour - or SuperSplat's packed splats, handed over to say they aren't read yet
  if (end < 0 || !/f_dc_0|packed_position/.test(head.slice(0, end))) return false
  const { isSplatPLY } = await import('../splat/plysplat.js')
  return isSplatPLY(bytes, owner)
}

/**
 * A splat capture as a Model holding its Splats node, read by phoria2/splat. `up` and `scale` are
 * the capture's; the other options are for meshes (said once, then left out). Its default way up is
 * the format's own - a .ply, .splat or .sog from training is y down, an .spz y up.
 * @param {'splat' | 'spz' | 'sog' | 'ply'} format @param {Uint8Array | null} bytes the file, where it is in
 *   hand - else fetched from its url, as phoria2/splat does (an unbundled SOG's images from beside it)
 * @param {ModelOptions} options @param {string | null} url
 * @returns {Promise<Model>}
 */
async function splats(format, bytes, options, url) {
  const [{ Splats, sourceOf }, { decode, fetchSplats, nameOfUrl, splatSettings }, { modelNamed }] = await Promise.all([import('../splat/Splats.js'), import('../splat/decode.js'), import('./common.js')])
  const own = { format, ...(options.up !== undefined ? { up: options.up } : {}), ...(options.scale !== undefined ? { scale: options.scale } : {}) }
  const s = splatSettings('loadModel', own)
  const data = bytes ? await decode(bytes, format, s, 'loadModel') : await fetchSplats(/** @type {string} */ (url), s, 'loadModel')
  if (url) sourceOf(data, url, own)
  const name = url ? nameOfUrl(url) : 'model'
  const model = modelNamed(name)
  model.add(new Splats({ splats: data, name }))
  const ignored = Object.keys(options).filter((k) => !['format', 'up', 'scale', 'baseUrl'].includes(k) && options[/** @type {keyof ModelOptions} */ (k)] !== undefined)
  if (ignored.length) {
    warnOnce(model, `loadModel: ${ignored.map((k) => `'${k}'`).join(', ')} ${ignored.length > 1 ? "don't" : "doesn't"} apply to Gaussian splats, which have their own colours and no normals`)
  }
  return model
}

/**
 * A glTF file, through phoria2/gltf. It is Y-up in metres by its spec, so up and scale don't apply
 * (said once, then left out) - turn or scale the model node itself if it needs it.
 * @param {string} url @param {ModelOptions} options
 */
async function gltf(url, options) {
  const { loadGLTF } = await import('../gltf/index.js')
  /** @type {import('../gltf/load.js').GLTFOptions} */
  const own = {}
  for (const key of OPTIONS_FOR.gltf) if (key !== 'format' && options[/** @type {keyof ModelOptions} */ (key)] !== undefined) /** @type {any} */ (own)[key] = options[/** @type {keyof ModelOptions} */ (key)]
  const ignored = Object.keys(options).filter((k) => !OPTIONS_FOR.gltf.includes(k) && options[/** @type {keyof ModelOptions} */ (k)] !== undefined)
  const model = await loadGLTF(url, own)
  if (ignored.length) {
    warnOnce(model, `loadModel: ${ignored.map((k) => `'${k}'`).join(', ')} ${ignored.length > 1 ? "don't" : "doesn't"} apply to glTF files, which are Y-up in metres with their own materials and normals - set the model's own scale or rotation instead`)
  }
  return model
}

/**
 * The format of a url's file: as given, or from its extension.
 * @param {string} url @param {unknown} given @returns {MeshFormat | 'gltf' | 'splat' | 'spz' | 'sog'}
 */
function formatOf(url, given) {
  if (given !== undefined) {
    const f = checkOneOf('loadModel', 'format', given, FORMATS)
    return f === 'glb' ? 'gltf' : /** @type {MeshFormat | 'gltf' | 'splat' | 'spz' | 'sog'} */ (f)
  }
  const path = url.split(/[?#]/)[0]
  // an unbundled SOG capture is its meta.json, its images beside it
  if (/(?:^|\/)meta\.json$/i.test(path)) return 'sog'
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
  if (!ext || url.startsWith('blob:') || url.startsWith('data:')) {
    return fail('loadModel', `can't tell the format of '${url.length > 80 ? `${url.slice(0, 77)}...` : url}' from its name - say which with { format: 'stl' | '3mf' | 'obj' | 'ply' | 'gltf' | 'splat' | 'spz' | 'sog' }`)
  }
  if (ext === 'glb' || ext === 'gltf') return 'gltf'
  if (ext in PARSERS || SPLATS.includes(ext)) return /** @type {MeshFormat | 'splat' | 'spz' | 'sog'} */ (ext)
  const elsewhere = /** @type {Record<string, string>} */ (ELSEWHERE)[ext]
  return fail('loadModel', elsewhere ? `'${url}': ${elsewhere}` : `'.${ext}' isn't a format it reads - it reads STL, 3MF, OBJ, PLY, glTF (.glb, .gltf) and Gaussian splats (.splat, .spz, .sog); { format } says which a file is if its name doesn't`)
}
