// phoria2/models - load models from STL, 3MF, OBJ and PLY files, and glTF through the same call.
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
const FORMATS = ['stl', '3mf', 'obj', 'ply', 'gltf', 'glb']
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
  splat: "Gaussian splats aren't read yet",
  spz: "Gaussian splats aren't read yet",
}

/**
 * Load a model of any format phoria2 reads - STL, 3MF, OBJ, PLY, or glTF (.glb / .gltf) - picked from
 * the url's extension, or `format`. Resolves to a Model (a Group) to add to the scene, frame, and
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
  return load(format, url, options)
}

/**
 * A Model from a file's bytes (or an OBJ's text) already in hand - a file the user dropped, say. Says
 * which format it is with `format`.
 *
 *     const model = await parseModel(await file.arrayBuffer(), { format: 'stl' })
 *
 * @param {ArrayBuffer | ArrayBufferView | string} data
 * @param {ModelOptions & { format: 'stl' | '3mf' | 'obj' | 'ply' }} options
 * @returns {Promise<Model>}
 */
export async function parseModel(data, options) {
  if (!options?.format) fail('parseModel', "needs to know the file's format: { format: 'stl' | '3mf' | 'obj' | 'ply' }")
  const format = /** @type {MeshFormat} */ (checkOneOf('parseModel', 'format', options.format, ['stl', '3mf', 'obj', 'ply']))
  return parse(format, data, options)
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
 * Fetch a file and parse it as a format.
 * @param {MeshFormat} format @param {string} url @param {ModelOptions} [options]
 */
async function load(format, url, options = {}) {
  const s = settings(format, { ...options, baseUrl: options.baseUrl ?? folderOf(url) })
  const [bytes, parser] = await Promise.all([fetchBytes(s.owner, url), PARSERS[format]()])
  return parser.parse(bytes, s, nameOf(url))
}

/**
 * Parse bytes as a format.
 * @param {MeshFormat} format @param {ArrayBuffer | ArrayBufferView | string} data @param {ModelOptions} [options]
 */
async function parse(format, data, options = {}) {
  const s = settings(format, options)
  const parser = await PARSERS[format]()
  return parser.parse(bytesOf(s.owner, data), s, 'model')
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
 * @param {string} url @param {unknown} given @returns {MeshFormat | 'gltf'}
 */
function formatOf(url, given) {
  if (given !== undefined) {
    const f = checkOneOf('loadModel', 'format', given, FORMATS)
    return f === 'glb' ? 'gltf' : /** @type {MeshFormat | 'gltf'} */ (f)
  }
  const path = url.split(/[?#]/)[0]
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
  if (!ext || url.startsWith('blob:') || url.startsWith('data:')) {
    return fail('loadModel', `can't tell the format of '${url.length > 80 ? `${url.slice(0, 77)}...` : url}' from its name - say which with { format: 'stl' | '3mf' | 'obj' | 'ply' | 'gltf' }`)
  }
  if (ext === 'glb' || ext === 'gltf') return 'gltf'
  if (ext in PARSERS) return /** @type {MeshFormat} */ (ext)
  const elsewhere = /** @type {Record<string, string>} */ (ELSEWHERE)[ext]
  return fail('loadModel', elsewhere ? `'${url}': ${elsewhere}` : `'.${ext}' isn't a format it reads - it reads STL, 3MF, OBJ, PLY and glTF (.glb, .gltf); { format } says which a file is if its name doesn't`)
}
