// glTF 2.0 (.gltf and .glb) to phoria2 nodes: meshes, the metallic-roughness material and its maps,
// textures, the node hierarchy, cameras, KHR_lights_punctual, material variants, skins, morph targets and
// animations of nodes and morph weights. glTF's
// conventions are phoria2's (+Y up, metres, counter-clockwise front faces, linear colour), so
// little needs converting.
import * as quat from '../math/quat.js'
import * as mat4 from '../math/mat4.js'
import { Group } from '../scene/Node.js'
import { Drawable, InstancedMesh, Mesh, Points, Lines } from '../scene/drawables.js'
import { PerspectiveCamera, OrthographicCamera } from '../scene/cameras.js'
import { DirectionalLight, PointLight, SpotLight } from '../scene/lights.js'
import { Geometry } from '../geometry/Geometry.js'
import { toSRGB } from '../value/Color.js'
import { Material } from '../material/Material.js'
import { Texture } from '../material/Texture.js'
import { PhoriaError, checkNumber, checkOptions, describe, warnOnce } from '../validate.js'
import { useDecoders } from '../decoders.js'
import { Animation, copyAnimations, mix, restPose } from './Animation.js'
import { Skin } from '../scene/deform.js'

/** @import { Node } from '../scene/Node.js' */
/** @import { Camera } from '../scene/cameras.js' */
/** @import { Track } from './Animation.js' */
/** @import { DecoderPaths } from '../decoders.js' */

/**
 * @typedef {object} GLTFOptions
 * @property {string} [baseUrl] where relative uris resolve from (default: the file's own url)
 * @property {boolean} [waitForTextures] resolve once every texture has loaded, so the first frame
 *   is complete (default true)
 * @property {DecoderPaths} [decoders] where the Draco and Basis (KTX2) decoders load from, for this and
 *   every later file - as useDecoders() (default: a public CDN, fetched the first time a file needs one)
 */

const SUPPORTED = new Set(['KHR_materials_emissive_strength', 'KHR_texture_transform', 'KHR_lights_punctual',
  'KHR_materials_unlit', 'KHR_mesh_quantization', 'KHR_materials_transmission', 'KHR_materials_clearcoat', 'KHR_materials_sheen',
  'KHR_materials_ior', 'KHR_materials_specular', 'KHR_materials_anisotropy', 'KHR_materials_diffuse_transmission',
  'KHR_materials_variants', 'KHR_materials_iridescence', 'KHR_materials_volume', 'KHR_materials_dispersion',
  // compressed geometry and textures: decoded as the model loads
  'KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression', 'KHR_texture_basisu',
  'EXT_texture_webp', 'EXT_texture_avif',
  // a mesh drawn many times, each with a place of its own: one instanced draw
  'EXT_mesh_gpu_instancing'])

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }
const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }
// normalized integers map to 0-1 (unsigned) or -1-1 (signed)
const NORMALIZE = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535, 5125: 1 }
const WRAP = { 33071: 'clamp', 33648: 'mirror', 10497: 'repeat' }

/**
 * The parts a model's material variants change: each drawable, the material it was made with, and
 * its material in each variant that names it (by the variant's index).
 * @typedef {{ node: Drawable, base: Material, materials: Map<number, Material> }} VariantPart
 */
/** @type {WeakMap<Model, VariantPart[]>} */
const VARIANT_PARTS = new WeakMap()
/** A model's rest pose: each animated property as loaded, for mixing (Animation.js restPose). @type {WeakMap<Model, Map<object, Float32Array>>} */
const REST_POSES = new WeakMap()

/**
 * A buffer or buffer view's meshopt compression, by either extension's name.
 * @param {Record<string, any>} def @returns {Record<string, any> | undefined}
 */
const meshopt = (def) => def.extensions?.EXT_meshopt_compression ?? def.extensions?.KHR_meshopt_compression

/**
 * Decoded values as an accessor reads them: floats, normalized integers scaled to 0-1 or -1-1.
 * @param {ArrayLike<number>} values @param {Record<string, any>} accessor @returns {Float32Array}
 */
function toFloats(values, accessor) {
  const out = Float32Array.from(values)
  if (accessor.normalized) {
    const scale = 1 / NORMALIZE[accessor.componentType]
    const signed = accessor.componentType === 5120 || accessor.componentType === 5122
    for (let i = 0; i < out.length; i++) out[i] = signed ? Math.max(out[i] * scale, -1) : out[i] * scale
  }
  return out
}

/** A loaded glTF scene: a Group, plus the file's animations, cameras and material variants. */
export class Model extends Group {
  static type = 'model'
  /** @type {Animation[]} */ animations = []
  /** @type {Camera[]} */ cameras = []
  /**
   * The names of the file's material variants (KHR_materials_variants) - its colourways, a
   * configurator's choices: ['Red leather', 'Blue suede']. Empty when it has none.
   * @type {string[]}
   */
  variants = []
  /** @type {string | null} */ #variant = null

  /**
   * The material variant shown, by name - null (the default) for the materials the model was made
   * with. Setting it swaps the materials of every part the variant names, at once; their textures
   * loaded with the model.
   *
   *     model.variants          // ['Midnight', 'Beach', 'Street']
   *     model.variant = 'Beach'
   *
   * @returns {string | null}
   */
  get variant() {
    return this.#variant
  }

  set variant(name) {
    const index = name === null || name === undefined ? -1 : this.variants.indexOf(name)
    if (index < 0 && name !== null && name !== undefined) {
      const names = this.variants.map((v) => `'${v}'`).join(', ')
      warnOnce(this, `no material variant ${describe(name)} - this model has ${names || 'none'}`)
      return
    }
    for (const part of VARIANT_PARTS.get(this) ?? []) part.node.material = part.materials.get(index) ?? part.base
    this.#variant = index < 0 ? null : /** @type {string} */ (name)
  }

  /**
   * Every mesh, point set and line set in the model - to change them together:
   * `for (const m of model.meshes) m.castShadow = true`.
   * @returns {Drawable[]}
   */
  get meshes() {
    return /** @type {Drawable[]} */ (this.findAll((n) => n instanceof Drawable))
  }

  /**
   * Play an animation by name or index (the first when not given). On its own it starts that clip
   * and leaves any others playing - clips that move different parts run together. With
   * `{ fade }` it switches to it: the clips playing ease out over that many seconds as this one eases
   * in, then stop - a character going from a walk to a run without a jump. `{ fade: 0 }` cuts at once.
   *
   *     model.play('Walk')
   *     model.play('Run', { fade: 0.3 })
   *
   * @param {string | number} [which]
   * @param {{ fade?: number }} [options]
   * @returns {Animation | null}
   */
  play(which = 0, options) {
    const a = typeof which === 'number' ? this.animations[which] : this.animations.find((x) => x.name === which)
    if (!a) {
      const names = this.animations.map((x) => `'${x.name}'`).join(', ')
      warnOnce(this, `no animation ${typeof which === 'number' ? which : `'${which}'`} - this model has ${names || 'none'}`)
      return null
    }
    if (options === undefined) return a.play()
    checkOptions('Model.play', options, ['fade'], { crossFade: "use 'fade'", duration: "use 'fade'", blend: "use 'fade'" })
    const fade = options.fade === undefined ? 0 : Math.max(0, checkNumber('Model.play', 'fade', options.fade))
    for (const other of this.animations) if (other !== a && other.playing) other.fadeTo(0, fade, true)
    // from nothing when it wasn't playing; from where it is when it was fading out
    if (!a.playing) a.weight = fade > 0 ? 0 : 1
    a.fadeTo(1, fade)
    return a.play()
  }

  /**
   * A copy, with its own animations, skins, blend shapes and variants, each moving the copy's parts -
   * two of a character, each playing its own clip. Geometry, materials and textures are shared, as
   * a clone's are. Without `deep`, the group alone: none of those.
   * @param {{ deep?: boolean }} [options]
   * @returns {this}
   */
  clone({ deep = true } = {}) {
    const copy = super.clone({ deep })
    if (!deep) return copy
    // each node and its copy: clone() copies the children in order
    /** @type {Map<Node, Node>} */
    const nodes = new Map()
    /** @param {Node} a @param {Node} b */
    const pair = (a, b) => {
      nodes.set(a, b)
      a.children.forEach((child, i) => pair(child, b.children[i]))
    }
    pair(this, copy)
    const nodeOf = (/** @type {Node} */ n) => nodes.get(n) ?? n
    // the blend shapes' weights, one array per glTF mesh shared by its parts - and so its copy
    /** @type {Map<Float32Array, Float32Array>} */
    const weights = new Map()
    const weightsOf = (/** @type {Float32Array} */ w) => {
      let c = weights.get(w)
      if (!c) weights.set(w, c = Float32Array.from(w))
      return c
    }
    // the skins: one each, on the copy's joints
    /** @type {Map<Skin, Skin>} */
    const skins = new Map()
    for (const [node, twin] of nodes) {
      const from = /** @type {any} */ (node), to = /** @type {any} */ (twin)
      if (from.skin) {
        let skin = skins.get(from.skin)
        if (!skin) skins.set(from.skin, skin = new Skin(from.skin.joints.map(nodeOf), from.skin.inverseBind))
        to.skin = skin
      }
      if (from.morphWeights) {
        to.morphWeights = weightsOf(from.morphWeights)
        to.morphNames = from.morphNames
      }
    }
    copy.cameras = /** @type {Camera[]} */ (this.cameras.map(nodeOf))
    copy.variants = [...this.variants]
    copy.#variant = this.#variant
    VARIANT_PARTS.set(copy, (VARIANT_PARTS.get(this) ?? []).map((p) => ({ ...p, node: /** @type {Drawable} */ (nodeOf(p.node)) })))
    const rest = REST_POSES.get(this)
    if (rest) {
      const moved = copyAnimations(this.animations, rest, nodeOf, weightsOf)
      copy.animations = moved.animations
      REST_POSES.set(copy, moved.rest)
    }
    return copy
  }

  /** @internal Its clips step and pose it, before its own update handlers run. @param {number} dt @param {number} t */
  runHandlers(dt, t) {
    const rest = REST_POSES.get(this)
    if (rest && this.animations.length) {
      for (const a of this.animations) a.step(dt)
      mix(this.animations, rest)
    }
    super.runHandlers(dt, t)
  }

  /** @internal @returns {boolean} */
  get hasHandlers() {
    return (this.animations.length > 0 && REST_POSES.has(this)) || super.hasHandlers
  }

  /**
   * A plain group of its parts, so create() can build it back without phoria2/gltf - with their
   * vertex data, but not the animations, or textures embedded in a .glb (they have no url).
   * @returns {Record<string, any>}
   */
  toJSON() {
    return { ...super.toJSON(), type: 'group' }
  }
}

/**
 * Load a .gltf or .glb file into a Model (a Group): add it to the scene, frame it, find its parts by
 * name. Resolves once its textures have loaded.
 *
 *     const model = await loadGLTF('chair.glb')
 *     view.scene.add(model)
 *     view.frame(model)
 *     model.find('Cushion').material.color.set('#2a6')
 *
 * @param {string} url
 * @param {GLTFOptions} [options]
 * @returns {Promise<Model>}
 */
export async function loadGLTF(url, options = {}) {
  const response = await fetch(url).catch((e) => { throw new PhoriaError(`loadGLTF: couldn't fetch '${url}' - ${e.message}`) })
  if (!response.ok) throw new PhoriaError(`loadGLTF: couldn't fetch '${url}' (${response.status} ${response.statusText})`)
  const base = options.baseUrl ?? new URL(url, globalThis.location?.href ?? 'file:///').href
  return parseGLTF(await response.arrayBuffer(), { ...options, baseUrl: base })
}

/**
 * Build a Model from a .glb file's bytes, a .gltf file's bytes or text, or its parsed JSON.
 * @param {ArrayBuffer | Uint8Array | string | Record<string, any>} data
 * @param {GLTFOptions} [options]
 * @returns {Promise<Model>}
 */
export async function parseGLTF(data, options = {}) {
  const { json, bin } = unpack(data)
  const version = String(json.asset?.version ?? '')
  if (!version.startsWith('2.')) throw new PhoriaError(`loadGLTF: glTF ${version || '(no version)'} isn't supported - only glTF 2.0`)
  for (const ext of json.extensionsRequired ?? []) {
    if (!SUPPORTED.has(ext)) throw new PhoriaError(`loadGLTF: the model requires '${ext}', which isn't supported`)
  }
  if (options.decoders) useDecoders(options.decoders)
  const model = new Model({ name: json.scenes?.[json.scene ?? 0]?.name ?? 'model' })
  for (const ext of json.extensionsUsed ?? []) {
    if (!SUPPORTED.has(ext)) warnOnce(model, `the model uses '${ext}', which isn't supported - it is ignored`)
  }
  const build = new Builder(json, bin, options.baseUrl ?? '', model)
  await build.buffers()
  await build.decompress()
  build.scene()
  // either way, embedded images' object urls are released once their textures settle
  const textures = build.textures()
  if (options.waitForTextures ?? true) await textures
  return model
}

/** @param {ArrayBuffer | Uint8Array | string | Record<string, any>} data */
function unpack(data) {
  if (typeof data === 'string') return { json: JSON.parse(data), bin: null }
  if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return { json: data, bin: null }
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // 'glTF' little-endian: a binary container of a JSON chunk and an optional binary chunk
  if (bytes.length >= 12 && view.getUint32(0, true) === 0x46546c67) {
    let json = null, bin = null
    for (let at = 12; at + 8 <= bytes.length;) {
      const length = view.getUint32(at, true), type = view.getUint32(at + 4, true)
      const chunk = bytes.subarray(at + 8, at + 8 + length)
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk))
      else if (type === 0x004e4942) bin = chunk
      at += 8 + length
    }
    if (!json) throw new PhoriaError('loadGLTF: the .glb file has no JSON chunk')
    return { json, bin }
  }
  return { json: JSON.parse(new TextDecoder().decode(bytes)), bin: null }
}

class Builder {
  /** @type {Uint8Array[]} */ #buffers = []
  /** @type {Map<string, Texture>} */ #textures = new Map()
  /** @type {Map<number, Material>} */ #materials = new Map()
  /** @type {Map<string, Geometry>} */ #geometries = new Map()
  /** @type {Node[]} */ #nodes = []
  /** @type {string[]} */ #objectUrls = []
  /** @type {VariantPart[]} */ #variantParts = []
  /** Each node's drawables (its mesh's primitives), by the node's index - what its skin and morph weights go on. @type {Map<number, Node[]>} */ #parts = new Map()
  /** meshopt-compressed buffer views, decoded: each one's bytes. @type {Map<number, Uint8Array>} */ #views = new Map()
  /** Draco-compressed primitives, decoded. @type {Map<object, { attributes: Record<string, ArrayLike<number>>, indices: Uint32Array }>} */ #draco = new Map()

  /** @param {Record<string, any>} json @param {Uint8Array | null} bin @param {string} base @param {Model} model */
  constructor(json, bin, base, model) {
    this.json = json
    this.bin = bin
    this.base = base
    this.model = model
  }

  /** @param {string} uri */
  #resolve(uri) {
    try {
      return new URL(uri, this.base || undefined).href
    } catch {
      return uri
    }
  }

  async buffers() {
    this.#buffers = await Promise.all((this.json.buffers ?? []).map(async (b, i) => {
      // a meshopt file's fallback buffer: no data, as every view of it is decoded from another
      if (b.uri === undefined && meshopt(b)?.fallback) return new Uint8Array(b.byteLength ?? 0)
      if (b.uri === undefined) {
        if (i !== 0 || !this.bin) throw new PhoriaError(`loadGLTF: buffer ${i} has no uri and there is no binary chunk`)
        return this.bin
      }
      const url = this.#resolve(b.uri)
      const response = await fetch(url).catch((e) => { throw new PhoriaError(`loadGLTF: couldn't fetch buffer '${b.uri}' - ${e.message}`) })
      if (!response.ok) throw new PhoriaError(`loadGLTF: couldn't fetch buffer '${b.uri}' (${response.status})`)
      return new Uint8Array(await response.arrayBuffer())
    }))
  }

  /**
   * Compressed geometry decoded, before anything reads it: meshopt's buffer views (its decoder comes
   * with phoria2/gltf) and Draco's primitives (its decoder fetched the first time - decoders.js).
   */
  async decompress() {
    const views = (this.json.bufferViews ?? []).map((bv, i) => /** @type {[number, any]} */ ([i, meshopt(bv)])).filter(([, e]) => e)
    if (views.length) {
      const { MeshoptDecoder } = await import('./meshopt-decoder.js')
      await MeshoptDecoder.ready
      for (const [i, e] of views) {
        const from = e.byteOffset ?? 0
        const source = this.#buffers[e.buffer].subarray(from, from + e.byteLength)
        const out = new Uint8Array(e.count * e.byteStride)
        MeshoptDecoder.decodeGltfBuffer(out, e.count, e.byteStride, source, e.mode, e.filter ?? 'NONE')
        this.#views.set(i, out)
      }
    }
    const primitives = (this.json.meshes ?? []).flatMap((/** @type {any} */ m) => m.primitives).filter((/** @type {any} */ p) => p.extensions?.KHR_draco_mesh_compression)
    if (primitives.length) {
      const { decodeDraco } = await import('./draco.js')
      // all at once: the workers share them out
      await Promise.all(primitives.map(async (/** @type {any} */ p) => {
        const ext = p.extensions.KHR_draco_mesh_compression
        /** @type {Record<string, { id: number, componentType: number }>} */
        const attributes = {}
        for (const [name, id] of Object.entries(ext.attributes ?? {})) {
          if (p.attributes[name] !== undefined) attributes[name] = { id: /** @type {number} */ (id), componentType: this.json.accessors[p.attributes[name]].componentType }
        }
        try {
          this.#draco.set(p, await decodeDraco(this.#viewBytes(ext.bufferView), attributes))
        } catch (e) {
          throw new PhoriaError(`loadGLTF: couldn't decode a Draco mesh - ${/** @type {Error} */ (e).message}`)
        }
      }))
    }
  }

  /** A buffer view's bytes, as stored. @param {number} index */
  #viewBytes(index) {
    const bv = this.json.bufferViews[index]
    const from = bv.byteOffset ?? 0
    return this.#buffers[bv.buffer].subarray(from, from + bv.byteLength)
  }

  /** Resolves when every texture has loaded (failures are warned about, not thrown). */
  async textures() {
    await Promise.all([...this.#textures.values()].map((t) => t.ready.catch((e) => warnOnce(this.model, e.message))))
    for (const url of this.#objectUrls) URL.revokeObjectURL(url)
  }

  scene() {
    const json = this.json
    this.#nodes = (json.nodes ?? []).map((_, i) => this.#node(i))
    // parent after every node exists, since children can come before their parents
    ;(json.nodes ?? []).forEach((n, i) => {
      for (const c of n.children ?? []) this.#nodes[i].add(this.#nodes[c])
    })
    const scene = json.scenes?.[json.scene ?? 0]
    const roots = scene ? scene.nodes ?? [] : this.#nodes.map((_, i) => i).filter((i) => !this.#nodes[i].parent)
    for (const i of roots) this.model.add(this.#nodes[i])
    // skins once every node is made: their joints can be anywhere in the file
    ;(json.nodes ?? []).forEach((n, i) => { if (n.skin !== undefined) this.#skin(n, i) })
    // material variants: their names, and the parts each one changes
    const variants = json.extensions?.KHR_materials_variants?.variants ?? []
    this.model.variants = variants.map((/** @type {any} */ v, /** @type {number} */ i) => String(v?.name ?? `variant ${i}`))
    VARIANT_PARTS.set(this.model, this.#variantParts)
    this.model.animations = (json.animations ?? []).map((a, i) => this.#animation(a, i))
    // the pose as loaded: what a mix gives the weight its clips leave over. The model steps its clips
    // itself each frame (Model.runHandlers) - not an update handler, which a clone would copy still
    // driving this model
    if (this.model.animations.length) REST_POSES.set(this.model, restPose(this.model.animations))
  }

  /** @param {number} index @returns {Node} */
  #node(index) {
    const n = this.json.nodes[index]
    const name = n.name ?? `node ${index}`
    const parts = n.mesh !== undefined ? this.#mesh(n.mesh, this.#instances(n, name)) : []
    if (n.mesh !== undefined) {
      this.#parts.set(index, parts)
      this.#morphs(n, parts)
    }
    // a node with one primitive is that drawable; with several, a group of them
    /** @type {Node} */
    const node = parts.length === 1 ? parts[0] : new Group()
    for (const part of parts.length > 1 ? parts : []) node.add(part)
    node.name = name
    if (n.matrix) decompose(node, n.matrix)
    else {
      if (n.translation) node.position.set(n.translation[0], n.translation[1], n.translation[2])
      if (n.rotation) node.quaternion.set(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3])
      if (n.scale) node.scale.set(n.scale[0], n.scale[1], n.scale[2])
    }
    if (n.camera !== undefined) {
      const camera = this.#camera(n.camera)
      node.add(camera)
      this.model.cameras.push(camera)
    }
    const light = n.extensions?.KHR_lights_punctual?.light
    if (light !== undefined) node.add(this.#light(light))
    if (n.extras && typeof n.extras === 'object') node.userData = { ...n.extras }
    return node
  }

  /**
   * A node's instances (EXT_mesh_gpu_instancing): each one's place in the node's own space, from its
   * translation, rotation and scale - as instance matrices - or null for a node drawn once.
   * @param {Record<string, any>} n @param {string} name @returns {Float32Array | null}
   */
  #instances(n, name) {
    const ext = n.extensions?.EXT_mesh_gpu_instancing
    if (!ext || n.mesh === undefined) return null
    const a = ext.attributes ?? {}
    const at = (/** @type {string} */ key) => (a[key] !== undefined ? /** @type {Float32Array} */ (this.#accessor(a[key])) : null)
    const t = at('TRANSLATION'), r = at('ROTATION'), s = at('SCALE')
    const count = this.json.accessors[a.TRANSLATION ?? a.ROTATION ?? a.SCALE]?.count ?? 0
    if (!count) {
      warnOnce(this.model, `'${name}' has EXT_mesh_gpu_instancing with no instances - drawn once`)
      return null
    }
    const out = new Float32Array(count * 16), m = new Float32Array(16)
    for (let i = 0; i < count; i++) {
      const q = r ? r.subarray(i * 4, i * 4 + 4) : [0, 0, 0, 1]
      mat4.fromRotationTranslationScale(m, q, t ? t.subarray(i * 3, i * 3 + 3) : [0, 0, 0], s ? s.subarray(i * 3, i * 3 + 3) : [1, 1, 1])
      out.set(m, i * 16)
    }
    return out
  }

  /**
   * A node's skin: its joints and their inverse bind matrices, on each of its mesh's parts. A skin of
   * its own per node, even where nodes share one in the file - its matrices are for the mesh drawn.
   * @param {Record<string, any>} n @param {number} index
   */
  #skin(n, index) {
    const def = this.json.skins?.[n.skin]
    const parts = this.#parts.get(index) ?? []
    const name = n.name ?? `node ${index}`
    if (!def || !parts.length) return
    const joints = (def.joints ?? []).map((/** @type {number} */ j) => this.#nodes[j]).filter(Boolean)
    if (!joints.length) return
    const inverseBind = def.inverseBindMatrices !== undefined ? /** @type {Float32Array} */ (this.#accessor(def.inverseBindMatrices)) : null
    const skin = new Skin(joints, inverseBind)
    for (const part of parts) {
      const mesh = /** @type {any} */ (part)
      if (mesh instanceof InstancedMesh) {
        warnOnce(this.model, `skinned instances aren't supported - '${name}' is drawn in its bind pose`)
        continue
      }
      if (mesh.drawMode !== 'triangles' || !mesh.geometry.deform?.joints) continue
      mesh.skin = skin
    }
  }

  /**
   * A mesh's blend shapes: the weights its parts share - the node's, or the mesh's own defaults -
   * and their names (from the mesh's extras.targetNames, as exporters write them).
   * @param {Record<string, any>} n @param {Node[]} parts
   */
  #morphs(n, parts) {
    const m = this.json.meshes[n.mesh]
    const count = Math.max(0, ...m.primitives.map((/** @type {any} */ p) => p.targets?.length ?? 0))
    if (!count) return
    const weights = new Float32Array(count)
    const given = n.weights ?? m.weights
    if (Array.isArray(given)) weights.set(given.slice(0, count).map(Number))
    const names = Array.from({ length: count }, (_, i) => String(m.extras?.targetNames?.[i] ?? `target ${i}`))
    for (const part of parts) {
      const mesh = /** @type {any} */ (part)
      if (mesh.drawMode !== 'triangles' || !mesh.geometry.deform?.targets.length) continue
      mesh.morphWeights = weights
      mesh.morphNames = names
    }
  }

  /**
   * A mesh's primitives as drawables - each instanced, when the node draws it many times.
   * @param {number} index @param {Float32Array | null} [instances] instance matrices
   * @returns {Node[]}
   */
  #mesh(index, instances = null) {
    const m = this.json.meshes[index]
    return m.primitives.map((p, i) => {
      const geometry = this.#geometry(p)
      const material = p.material !== undefined ? this.#material(p.material) : this.#defaultMaterial()
      const mode = p.mode ?? 4
      /** @type {Node} */
      let node
      if (instances && mode <= 3) warnOnce(this.model, `instanced points and lines aren't supported - '${m.name ?? `mesh ${index}`}' is drawn once`)
      if (mode === 0) node = new Points({ geometry, material: pointMaterial(material) })
      else if (mode === 1 || mode === 2 || mode === 3) node = new Lines({ geometry: lineList(geometry, mode), material: pointMaterial(material) })
      else if (instances) {
        node = new InstancedMesh({ geometry: mode === 4 ? geometry : triangleList(geometry, mode), material, count: instances.length / 16, instanceMatrices: instances })
      } else node = new Mesh({ geometry: mode === 4 ? geometry : triangleList(geometry, mode), material })
      node.name = m.primitives.length > 1 ? `${m.name ?? `mesh ${index}`} ${i}` : m.name ?? `mesh ${index}`
      // its material in each variant that changes it - made now, so their textures load with the model
      const mappings = p.extensions?.KHR_materials_variants?.mappings
      if (Array.isArray(mappings) && mappings.length) {
        const drawable = /** @type {Drawable} */ (node)
        /** @type {Map<number, Material>} */
        const materials = new Map()
        for (const mapping of mappings) {
          const made = this.#material(mapping.material)
          for (const v of mapping.variants ?? []) materials.set(v, mode <= 3 ? pointMaterial(made) : made)
        }
        this.#variantParts.push({ node: drawable, base: /** @type {Material} */ (drawable.material), materials })
      }
      return node
    })
  }

  /** @param {Record<string, any>} p */
  #geometry(p) {
    // primitives often share accessors; share their geometry too
    const draco = this.#draco.get(p)
    const key = JSON.stringify([p.attributes, p.indices, p.extensions?.KHR_draco_mesh_compression?.bufferView, p.targets])
    const cached = this.#geometries.get(key)
    if (cached) return cached
    const a = p.attributes
    if (a.POSITION === undefined) throw new PhoriaError('loadGLTF: a mesh primitive has no POSITION')
    // an attribute's floats: Draco's decoded values where it has them, else the accessor's
    const read = (/** @type {string} */ name) => {
      const decoded = draco?.attributes[name]
      return decoded ? toFloats(decoded, this.json.accessors[a[name]]) : /** @type {Float32Array} */ (this.#accessor(a[name]))
    }
    /** @type {import('../geometry/Geometry.js').GeometryOptions} */
    const options = { positions: read('POSITION') }
    if (a.NORMAL !== undefined) options.normals = read('NORMAL')
    if (a.TEXCOORD_0 !== undefined) options.uvs = read('TEXCOORD_0')
    if (a.TEXCOORD_1 !== undefined) options.uvs2 = read('TEXCOORD_1')
    if (a.COLOR_0 !== undefined) options.colors = srgbColors(read('COLOR_0'), COMPONENTS[this.json.accessors[a.COLOR_0].type])
    if (draco) options.indices = draco.indices
    else if (p.indices !== undefined) options.indices = this.#accessor(p.indices, true)
    const geometry = new Geometry(options)
    geometry.deform = this.#deform(p, read, geometry.vertexCount)
    this.#geometries.set(key, geometry)
    return geometry
  }

  /**
   * A primitive's skinning - the four joints each vertex follows (JOINTS_0) and how much (WEIGHTS_0,
   * made to add up to 1) - and its morph targets' offsets; null when it has neither.
   * @param {Record<string, any>} p @param {(name: string) => Float32Array} read @param {number} count vertices
   * @returns {import('../scene/deform.js').Deform | null}
   */
  #deform(p, read, count) {
    const a = p.attributes
    let joints = null, weights = null
    if (a.JOINTS_0 !== undefined && a.WEIGHTS_0 !== undefined) {
      joints = read('JOINTS_0')
      weights = read('WEIGHTS_0')
      if (a.JOINTS_1 !== undefined) warnOnce(this.model, 'a vertex follows more than four joints (JOINTS_1) - only its first four are used')
      // exporters round, and some leave a vertex's weights short of 1
      for (let v = 0; v < count; v++) {
        const sum = weights[v * 4] + weights[v * 4 + 1] + weights[v * 4 + 2] + weights[v * 4 + 3]
        if (sum > 0 && Math.abs(sum - 1) > 1e-6) for (let k = 0; k < 4; k++) weights[v * 4 + k] /= sum
      }
    }
    const targets = (p.targets ?? []).map((/** @type {Record<string, number>} */ t) => {
      const positions = t.POSITION !== undefined ? /** @type {Float32Array} */ (this.#accessor(t.POSITION)) : new Float32Array(count * 3)
      const normals = t.NORMAL !== undefined ? /** @type {Float32Array} */ (this.#accessor(t.NORMAL)) : null
      let reach = 0
      for (let i = 0; i < positions.length; i += 3) reach = Math.max(reach, Math.hypot(positions[i], positions[i + 1], positions[i + 2]))
      return { positions, normals, reach }
    })
    if (!joints && !targets.length) return null
    return { joints, weights, targets }
  }

  /**
   * An accessor's numbers, as floats (normalized integers scaled), or as integers for indices.
   * @param {number} index @param {boolean} [integers]
   * @returns {Float32Array | Uint32Array}
   */
  #accessor(index, integers = false) {
    const acc = this.json.accessors[index]
    const size = COMPONENTS[acc.type]
    const count = acc.count * size
    const out = integers ? new Uint32Array(count) : new Float32Array(count)
    const scale = acc.normalized && !integers ? 1 / NORMALIZE[acc.componentType] : 1
    if (acc.bufferView !== undefined) this.#read(acc.bufferView, acc.byteOffset ?? 0, acc.componentType, size, acc.count, out, scale)
    if (acc.sparse) {
      // a few elements replaced: indices of the elements, then their values
      const s = acc.sparse
      const at = new Uint32Array(s.count)
      this.#read(s.indices.bufferView, s.indices.byteOffset ?? 0, s.indices.componentType, 1, s.count, at, 1)
      const values = integers ? new Uint32Array(s.count * size) : new Float32Array(s.count * size)
      this.#read(s.values.bufferView, s.values.byteOffset ?? 0, acc.componentType, size, s.count, values, scale)
      for (let i = 0; i < s.count; i++) out.set(values.subarray(i * size, i * size + size), at[i] * size)
    }
    if (acc.normalized && !integers && (acc.componentType === 5120 || acc.componentType === 5122)) {
      for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], -1)
    }
    return out
  }

  /**
   * Copy elements out of a buffer view, honouring its stride.
   * @param {number} viewIndex @param {number} offset @param {number} type component type
   * @param {number} size components per element @param {number} count elements
   * @param {Float32Array | Uint32Array} out @param {number} scale
   */
  #read(viewIndex, offset, type, size, count, out, scale) {
    const bv = this.json.bufferViews[viewIndex]
    // a meshopt view decoded is a buffer of its own, from its start
    const decoded = this.#views.get(viewIndex)
    const buffer = decoded ?? this.#buffers[bv.buffer]
    const Type = ARRAYS[type]
    if (!Type) throw new PhoriaError(`loadGLTF: unknown component type ${type}`)
    const bytes = Type.BYTES_PER_ELEMENT
    const stride = bv.byteStride || size * bytes
    const start = buffer.byteOffset + (decoded ? 0 : bv.byteOffset ?? 0) + offset
    const view = new DataView(buffer.buffer)
    const get = {
      5120: (/** @type {number} */ o) => view.getInt8(o),
      5121: (/** @type {number} */ o) => view.getUint8(o),
      5122: (/** @type {number} */ o) => view.getInt16(o, true),
      5123: (/** @type {number} */ o) => view.getUint16(o, true),
      5125: (/** @type {number} */ o) => view.getUint32(o, true),
      5126: (/** @type {number} */ o) => view.getFloat32(o, true),
    }[type]
    // the common case - tightly packed and aligned floats - is one copy
    if (type === 5126 && stride === size * 4 && start % 4 === 0 && scale === 1 && out instanceof Float32Array) {
      out.set(new Float32Array(buffer.buffer, start, count * size))
      return
    }
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < size; c++) out[i * size + c] = get(start + i * stride + c * bytes) * scale
    }
  }

  /** @param {number} index @returns {Material} */
  #material(index) {
    const cached = this.#materials.get(index)
    if (cached) return cached
    const m = this.json.materials[index]
    const pbr = m.pbrMetallicRoughness ?? {}
    const material = new Material({ name: m.name ?? `material ${index}` })
    const base = pbr.baseColorFactor ?? [1, 1, 1, 1]
    material.color.setLinear(base[0], base[1], base[2])
    material.metalness = pbr.metallicFactor ?? 1
    material.roughness = pbr.roughnessFactor ?? 1
    if (pbr.baseColorTexture) material.map = this.#texture(pbr.baseColorTexture, 'srgb')
    if (pbr.metallicRoughnessTexture) {
      // one texture: roughness in green, metalness in blue - exactly what the two slots read
      material.roughnessMap = material.metalnessMap = this.#texture(pbr.metallicRoughnessTexture, 'linear')
    }
    if (m.normalTexture) {
      material.normalMap = this.#texture(m.normalTexture, 'linear')
      material.normalScale = m.normalTexture.scale ?? 1
    }
    if (m.occlusionTexture) {
      material.aoMap = this.#texture(m.occlusionTexture, 'linear')
      material.aoMapIntensity = Math.min(Math.max(m.occlusionTexture.strength ?? 1, 0), 1)
    }
    if (m.emissiveFactor) material.emissive.setLinear(m.emissiveFactor[0], m.emissiveFactor[1], m.emissiveFactor[2])
    if (m.emissiveTexture) {
      material.emissiveMap = this.#texture(m.emissiveTexture, 'srgb')
      if (!m.emissiveFactor) material.emissive.setLinear(1, 1, 1)
    }
    material.emissiveIntensity = m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1
    if (m.extensions?.KHR_materials_unlit) material.unlit = true
    // glass and its body, clear coat, cloth, reflectance, brushed metal and translucency: their
    // factors, and their textures - each into the slot that reads the same channel, colours as sRGB
    const clamp = (/** @type {number} */ v) => Math.min(Math.max(v, 0), 1)
    const x = m.extensions ?? {}
    /** An extension's texture, when it has one. @param {Record<string, any> | undefined} info @param {'srgb' | 'linear'} space */
    const map = (info, space) => (info ? this.#texture(info, space) : null)
    const transmission = x.KHR_materials_transmission, coat = x.KHR_materials_clearcoat, sheen = x.KHR_materials_sheen
    if (transmission) {
      material.transmission = clamp(transmission.transmissionFactor ?? 0)
      material.transmissionMap = map(transmission.transmissionTexture, 'linear')
    }
    const volume = x.KHR_materials_volume
    if (volume) {
      // its thickness in the mesh's own units, as phoria2's is, scaled across it by its map's green
      material.thickness = Math.max(0, volume.thicknessFactor ?? 0)
      if (volume.thicknessTexture) material.thicknessMap = this.#texture(volume.thicknessTexture, 'linear')
      const c = volume.attenuationColor ?? [1, 1, 1]
      material.attenuationColor.setLinear(c[0], c[1], c[2])
      if (volume.attenuationDistance > 0) material.attenuationDistance = volume.attenuationDistance
    }
    // its colours split, by the same measure phoria2 takes (20 over the Abbe number)
    if (x.KHR_materials_dispersion) material.dispersion = Math.max(0, x.KHR_materials_dispersion.dispersion ?? 0)
    if (coat) {
      material.clearcoat = clamp(coat.clearcoatFactor ?? 0)
      material.clearcoatRoughness = clamp(coat.clearcoatRoughnessFactor ?? 0)
      material.clearcoatMap = map(coat.clearcoatTexture, 'linear')
      material.clearcoatRoughnessMap = map(coat.clearcoatRoughnessTexture, 'linear')
      material.clearcoatNormalMap = map(coat.clearcoatNormalTexture, 'linear')
      if (coat.clearcoatNormalTexture) material.clearcoatNormalScale = coat.clearcoatNormalTexture.scale ?? 1
    }
    if (sheen) {
      const c = sheen.sheenColorFactor ?? [0, 0, 0]
      // glTF's sheen is its colour alone: black is none
      if (Math.max(c[0], c[1], c[2]) > 0) {
        material.sheen = 1
        material.sheenColor.setLinear(c[0], c[1], c[2])
      }
      material.sheenRoughness = clamp(sheen.sheenRoughnessFactor ?? 0)
      material.sheenColorMap = map(sheen.sheenColorTexture, 'srgb')
      material.sheenRoughnessMap = map(sheen.sheenRoughnessTexture, 'linear')
    }
    if (x.KHR_materials_ior?.ior >= 1) material.ior = x.KHR_materials_ior.ior
    const specular = x.KHR_materials_specular
    if (specular) {
      material.specularIntensity = clamp(specular.specularFactor ?? 1)
      const c = specular.specularColorFactor ?? [1, 1, 1]
      material.specularColor.setLinear(c[0], c[1], c[2])
      material.specularIntensityMap = map(specular.specularTexture, 'linear')
      material.specularColorMap = map(specular.specularColorTexture, 'srgb')
    }
    const brushed = x.KHR_materials_anisotropy
    if (brushed) {
      material.anisotropy = clamp(brushed.anisotropyStrength ?? 0)
      material.anisotropyRotation = brushed.anisotropyRotation ?? 0
      material.anisotropyMap = map(brushed.anisotropyTexture, 'linear')
    }
    const film = x.KHR_materials_iridescence
    if (film) {
      material.iridescence = clamp(film.iridescenceFactor ?? 0)
      if (film.iridescenceIor >= 1) material.iridescenceIor = film.iridescenceIor
      material.iridescenceThicknessMin = Math.max(0, film.iridescenceThicknessMinimum ?? 100)
      material.iridescenceThickness = Math.max(0, film.iridescenceThicknessMaximum ?? 400)
      // the film's thickness, which makes its bands
      if (film.iridescenceThicknessTexture) material.iridescenceThicknessMap = this.#texture(film.iridescenceThicknessTexture, 'linear')
      material.iridescenceMap = map(film.iridescenceTexture, 'linear')
    }
    const translucent = x.KHR_materials_diffuse_transmission
    if (translucent) {
      material.translucency = clamp(translucent.diffuseTransmissionFactor ?? 0)
      const c = translucent.diffuseTransmissionColorFactor ?? [1, 1, 1]
      material.translucencyColor.setLinear(c[0], c[1], c[2])
      material.translucencyMap = map(translucent.diffuseTransmissionTexture, 'linear')
      material.translucencyColorMap = map(translucent.diffuseTransmissionColorTexture, 'srgb')
    }
    if (m.alphaMode === 'BLEND') {
      material.opacity = base[3]
      material.transparent = true
      material.depthWrite = false
    } else if (m.alphaMode === 'MASK') {
      material.alphaTest = m.alphaCutoff ?? 0.5
    }
    material.doubleSided = !!m.doubleSided
    this.#materials.set(index, material)
    return material
  }

  // glTF's default for primitives without a material
  #defaultMaterial() {
    let material = this.#materials.get(-1)
    if (!material) this.#materials.set(-1, material = new Material({ name: 'default', metalness: 1, roughness: 1 }))
    return material
  }

  /**
   * @param {Record<string, any>} info a textureInfo: index, texCoord, extensions
   * @param {'srgb' | 'linear'} colorSpace what the slot holds
   * @returns {Texture}
   */
  #texture(info, colorSpace) {
    const transform = info.extensions?.KHR_texture_transform
    let texCoord = transform?.texCoord ?? info.texCoord ?? 0
    if (texCoord > 1) {
      warnOnce(this.model, `textures on a third UV set or later (TEXCOORD_${texCoord}) are drawn with the first`)
      texCoord = 0
    }
    const key = JSON.stringify([info.index, colorSpace, transform?.offset, transform?.scale, transform?.rotation, texCoord])
    const cached = this.#textures.get(key)
    if (cached) return cached

    const t = this.json.textures[info.index]
    const sampler = this.json.samplers?.[t.sampler] ?? {}
    // a compressed image - KTX2, WebP or AVIF - where the file has one, else its PNG or JPEG
    const x = t.extensions ?? {}
    const source = x.KHR_texture_basisu?.source ?? x.EXT_texture_webp?.source ?? x.EXT_texture_avif?.source ?? t.source
    const image = this.json.images?.[source]
    if (source === undefined || !image) throw new PhoriaError(`loadGLTF: texture ${info.index} has no image`)
    let url
    if (image.bufferView !== undefined) {
      const bytes = this.#viewBytes(image.bufferView)
      url = URL.createObjectURL(new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (bytes)], { type: image.mimeType ?? 'image/png' }))
      this.#objectUrls.push(url)
    } else {
      url = this.#resolve(image.uri)
    }
    // a KTX2 image is transcoded as it loads: Texture knows one by its .ktx2 name, which an embedded
    // one's address hasn't - so it gets one as a fragment, which fetching leaves off
    const KTX2 = /\.ktx2($|[?#])/i
    if ((image.mimeType === 'image/ktx2' || KTX2.test(image.uri ?? '')) && !KTX2.test(url)) url += '#.ktx2'
    const texture = new Texture({
      url,
      colorSpace,
      wrap: WRAP[sampler.wrapS ?? 10497] ?? 'repeat',
      filter: sampler.magFilter === 9728 ? 'nearest' : 'linear',
      // glTF UVs start at the image's top left, as phoria2's do
      flipY: false,
      repeat: transform?.scale ?? [1, 1],
      offset: transform?.offset ?? [0, 0],
      rotation: transform?.rotation ?? 0,
      uvSet: texCoord,
    })
    this.#textures.set(key, texture)
    return texture
  }

  /** @param {number} index @returns {Camera} */
  #camera(index) {
    const c = this.json.cameras[index]
    const name = c.name ?? `camera ${index}`
    if (c.type === 'orthographic') {
      const o = c.orthographic
      return new OrthographicCamera({ name, height: o.ymag * 2, near: o.znear, far: o.zfar })
    }
    const p = c.perspective
    return new PerspectiveCamera({ name, fov: (p.yfov * 180) / Math.PI, near: p.znear, far: p.zfar ?? 1e6 })
  }

  /** @param {number} index */
  #light(index) {
    const l = this.json.extensions?.KHR_lights_punctual?.lights?.[index]
    if (!l) throw new PhoriaError(`loadGLTF: KHR_lights_punctual light ${index} doesn't exist`)
    const c = l.color ?? [1, 1, 1]
    // glTF lights shine down their node's -Z; intensities are lux and candela, divided by PI for
    // phoria2's lights (where 1 lights a white surface to white)
    const options = { name: l.name, intensity: (l.intensity ?? 1) / Math.PI }
    let light
    if (l.type === 'directional') light = new DirectionalLight({ ...options, direction: [0, 0, -1] })
    else if (l.type === 'spot') {
      const outer = l.spot?.outerConeAngle ?? Math.PI / 4, inner = l.spot?.innerConeAngle ?? 0
      light = new SpotLight({ ...options, direction: [0, 0, -1], range: l.range ?? 0, angle: outer, penumbra: outer > 0 ? 1 - inner / outer : 0 })
    } else light = new PointLight({ ...options, range: l.range ?? 0 })
    light.color.setLinear(c[0], c[1], c[2])
    return light
  }

  /** @param {Record<string, any>} a @param {number} index @returns {Animation} */
  #animation(a, index) {
    /** @type {Track[]} */
    const tracks = []
    for (const ch of a.channels) {
      const path = /** @type {Track['path'] | undefined} */ ({ translation: 'position', rotation: 'quaternion', scale: 'scale', weights: 'weights' }[ch.target.path])
      if (!path) {
        warnOnce(this.model, `'${ch.target.path}' animations aren't supported - only translation, rotation, scale and weights`)
        continue
      }
      const node = this.#nodes[ch.target.node]
      if (!node) continue
      // morph weights: the array the node's parts share
      const weights = path === 'weights' ? /** @type {any} */ (this.#parts.get(ch.target.node)?.find((m) => /** @type {any} */ (m).morphWeights))?.morphWeights ?? null : null
      if (path === 'weights' && !weights) continue
      const s = a.samplers[ch.sampler]
      tracks.push({
        node, path, weights,
        times: /** @type {Float32Array} */ (this.#accessor(s.input)),
        values: /** @type {Float32Array} */ (this.#accessor(s.output)),
        interpolation: s.interpolation ?? 'LINEAR',
      })
    }
    return new Animation(a.name ?? `animation ${index}`, tracks)
  }
}

/** Set a node's position, rotation and scale from a column-major matrix. @param {Node} node @param {number[]} m */
function decompose(node, m) {
  let sx = Math.hypot(m[0], m[1], m[2])
  const sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10])
  // a mirroring matrix: put the flip in x
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5])
  if (det < 0) sx = -sx
  const r = [m[0] / sx, m[1] / sx, m[2] / sx, m[4] / sy, m[5] / sy, m[6] / sy, m[8] / sz, m[9] / sz, m[10] / sz]
  const q = quat.normalize([0, 0, 0, 1], quat.fromMat3([0, 0, 0, 1], r))
  node.position.set(m[12], m[13], m[14])
  node.quaternion.set(q[0], q[1], q[2], q[3])
  node.scale.set(sx, sy, sz)
}

/** glTF vertex colours are linear RGB(A); phoria2's are sRGB RGB. @param {Float32Array} c @param {number} size */
function srgbColors(c, size) {
  const n = c.length / size
  const out = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const v = Math.min(Math.max(c[i * size + k], 0), 1)
      out[i * 3 + k] = toSRGB(v)
    }
  }
  return out
}

/** Points and Lines take their colour and size from a lit material's basics. @param {Material} m */
function pointMaterial(m) {
  return new Material({ name: m.name, color: m.color.getStyle(), opacity: m.opacity, map: m.map, vertexColors: true, size: 2, sizeAttenuation: false })
}

/** Triangle strips and fans as a plain triangle list. @param {Geometry} g @param {number} mode */
function triangleList(g, mode) {
  const index = g.indices ?? Uint32Array.from({ length: g.vertexCount }, (_, i) => i)
  const out = []
  for (let i = 2; i < index.length; i++) {
    if (mode === 6) out.push(index[0], index[i - 1], index[i])
    // strips alternate winding, so every other triangle swaps two corners
    else if (i % 2 === 0) out.push(index[i - 2], index[i - 1], index[i])
    else out.push(index[i - 1], index[i - 2], index[i])
  }
  return withIndices(g, out, true)
}

/** Line strips and loops as segment pairs. @param {Geometry} g @param {number} mode */
function lineList(g, mode) {
  if (mode === 1) return g
  const index = g.indices ?? Uint32Array.from({ length: g.vertexCount }, (_, i) => i)
  const out = []
  for (let i = 1; i < index.length; i++) out.push(index[i - 1], index[i])
  if (mode === 2 && index.length > 2) out.push(index[index.length - 1], index[0])
  return withIndices(g, out, false)
}

/** @param {Geometry} g @param {number[]} indices @param {boolean} triangles keep normals (lines have none) */
function withIndices(g, indices, triangles) {
  // only normals the file gave - reading g.normals would work them out from the strip's own indices,
  // taken as a triangle list; the new geometry works them out from its real triangles instead
  const out = new Geometry({ positions: g.positions, normals: triangles && g.hasNormals ? g.normals : undefined, uvs: g.uvs ?? undefined, uvs2: g.uvs2 ?? undefined,
    colors: g.colors ?? undefined, indices })
  // the same vertices, so the same skin and blend shapes
  out.deform = g.deform
  return out
}
