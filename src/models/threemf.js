// 3MF: the 3D printing package - a ZIP of XML parts. The model part lists resources (objects as
// meshes, or as components of other objects; materials, colours and textures) and a build of
// items to print, each placed by a transform. The Production extension spreads objects over more
// model parts (slicers' projects do); the Materials extension adds colour groups and textures.
// Units are the file's own, said by the model (millimetres unless it says otherwise).
import { Group } from '../scene/Node.js'
import { Mesh } from '../scene/drawables.js'
import { Material } from '../material/Material.js'
import { Texture } from '../material/Texture.js'
import * as quat from '../math/quat.js'
import { fail, warnOnce } from '../validate.js'
import { creaseGeometry } from './crease.js'
import { Growing, Scan } from './scan.js'
import { modelNamed, sceneMatrix, toScene } from './common.js'
import { entries, partName, read } from './zip.js'

/** @import { Settings } from './common.js' */
/** @import { Model } from '../gltf/Model.js' */
/** @import { Node } from '../scene/Node.js' */
/** @import { Entry } from './zip.js' */

const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel'
const NS = {
  production: 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06',
  beams: 'http://schemas.microsoft.com/3dmanufacturing/beamlattice/2017/02',
  slices: 'http://schemas.microsoft.com/3dmanufacturing/slice/2015/07',
  secure: 'http://schemas.microsoft.com/3dmanufacturing/securecontent/2019/04',
}
const UNITS = ['micron', 'millimeter', 'centimeter', 'inch', 'foot', 'meter']
const TILE = { wrap: 'repeat', mirror: 'mirror', clamp: 'clamp', none: 'clamp' }

/**
 * @typedef {object} Component
 * @property {number} objectid
 * @property {number[] | null} transform 12 numbers, as 3MF writes them
 * @property {string | null} path the model part it's in, when not this one (Production)
 */

/**
 * @typedef {object} ObjectResource
 * @property {'object'} kind
 * @property {number} id
 * @property {string} name
 * @property {string} type 'model', 'support', 'solidsupport', 'surface' or 'other'
 * @property {number} pid its triangles' default property group, -1 for none
 * @property {number} pindex its default property in that group
 * @property {{ vertices: Growing<Float64Array>, triangles: Growing<Float64Array> } | null} mesh triangles as v1 v2 v3 pid p1 p2 p3, -1 for none
 * @property {Component[]} components
 */

/**
 * @typedef {{ kind: 'object' } & ObjectResource
 *   | { kind: 'base', items: { name: string, color: number[] }[] }
 *   | { kind: 'color', items: number[][] }
 *   | { kind: 'texture', path: string, type: string, tileU: string, tileV: string, filter: string }
 *   | { kind: 'texgroup', texid: number, items: number[][] }
 *   | { kind: 'other', element: string }} Resource
 */

/**
 * @typedef {object} Part
 * @property {string} path its name in the package
 * @property {string} unit
 * @property {Map<number, Resource>} resources
 * @property {Component[]} build
 */

/**
 * A Model from a 3MF file's bytes: a node per build item, placed as the file places it.
 * @param {Uint8Array} bytes @param {Settings} s @param {string} name
 * @returns {Promise<Model>}
 */
export async function parse(bytes, s, name) {
  const zip = entries(bytes, s.owner)
  const model = modelNamed(name)
  const text = async (/** @type {string} */ path) => {
    const entry = zip.get(partName(path))
    if (!entry) return null
    return read(bytes, entry, s.owner)
  }
  const decoder = new TextDecoder()
  // the model part: from the package's relationships, or where it usually is
  const rels = await text('_rels/.rels')
  let root = '3D/3dmodel.model'
  if (rels) {
    for (const [, attrs] of tags(decoder.decode(rels))) {
      const a = attributes(attrs)
      if (a.Type === MODEL_REL && a.Target) root = a.Target
    }
  }
  /** @type {Map<string, Promise<Part>>} */
  const parts = new Map()
  const partAt = (/** @type {string} */ path) => {
    const key = partName(path)
    let p = parts.get(key)
    if (!p) {
      p = text(path).then((xml) => {
        if (xml === null) return fail(s.owner, `the package has no model part '${path}'`)
        return readPart(decoder.decode(xml), xml, path, s, model)
      })
      parts.set(key, p)
    }
    return p
  }
  const main = await partAt(root)
  model.units = main.unit

  const build = new Builder(s, model, partAt, zip, bytes)
  for (const item of main.build) {
    const node = await build.instance(item.path ?? main.path, item.objectid)
    if (!node) continue
    if (item.transform) place(node, item.transform, s)
    model.add(node)
  }
  if (!model.children.length) warnOnce(model, `${s.owner}: '${name}' has nothing to build`)
  await build.textures()
  return model
}

/**
 * A model part's resources and build, read from its XML.
 * @param {string} xml @param {Uint8Array} bytes the same, before it was text
 * @param {string} path @param {Settings} s @param {Model} model
 * @returns {Part}
 */
function readPart(xml, bytes, path, s, model) {
  /** @type {Part} */
  const part = { path, unit: 'millimeter', resources: new Map(), build: [] }
  /** @type {Record<string, string>} prefixes to namespaces */
  let prefixes = {}
  let production = 'p'
  /** @type {ObjectResource | null} */ let object = null
  /** @type {any} */ let group = null
  // A mesh's vertices and triangles are nearly all of the file, each written the one plain way: those
  // are read straight from the bytes (quickVertices, quickTriangles), and the tag reader carries on
  // from wherever they stop. That needs a place in the text to be the same place in the bytes: so
  // only for XML that is all plain letters (but for a byte-order mark) and has no comments to take out.
  const lead = bytes.length - xml.length
  const scan = (lead === 0 || (lead === 3 && bytes[0] === 0xef)) && !xml.includes('<!--') ? new Scan(bytes, 0, bytes.length, 34) : null
  const every = tagsOf(xml)
  for (let m; (m = every.exec(every.text));) {
    const tag = m[2], attrs = m[3], closing = m[1] === '/', selfClosing = m[4] === '/'
    const local = tag.slice(tag.indexOf(':') + 1)
    if (closing) {
      if (local === 'object') object = null
      else if (group && local === group.element) group = null
      continue
    }
    switch (local) {
      case 'model': {
        const a = attributes(attrs)
        prefixes = Object.fromEntries(Object.entries(a).filter(([k]) => k.startsWith('xmlns:')).map(([k, v]) => [k.slice(6), v]))
        production = Object.keys(prefixes).find((k) => prefixes[k] === NS.production) ?? 'p'
        if (a.unit) {
          if (!UNITS.includes(a.unit)) warnOnce(model, `${s.owner}: units '${a.unit}' aren't 3MF's - taken as millimetres`)
          else part.unit = a.unit
        }
        for (const prefix of (a.requiredextensions ?? '').split(/\s+/).filter(Boolean)) {
          const ns = prefixes[prefix]
          if (ns === NS.secure) fail(s.owner, "the file's content is encrypted (3MF Secure Content), which can't be read")
          if (ns === NS.beams) warnOnce(model, `${s.owner}: the file needs beam lattices, which aren't drawn - its meshes are`)
          if (ns === NS.slices) warnOnce(model, `${s.owner}: the file needs slice stacks, which aren't drawn - its meshes are`)
        }
        break
      }
      case 'object': {
        const a = attributes(attrs)
        object = {
          kind: 'object', id: +a.id, name: a.name ?? `object ${a.id}`, type: a.type ?? 'model',
          pid: a.pid !== undefined ? +a.pid : -1, pindex: a.pindex !== undefined ? +a.pindex : 0, mesh: null, components: [],
        }
        part.resources.set(object.id, object)
        if (selfClosing) object = null
        break
      }
      case 'mesh': if (object) object.mesh = { vertices: new Growing(Float64Array), triangles: new Growing(Float64Array) }; break
      case 'vertices':
        if (scan && object?.mesh && !selfClosing) every.lastIndex = quickVertices(scan, every.lastIndex + lead, object.mesh.vertices) - lead
        break
      case 'triangles':
        if (scan && object?.mesh && !selfClosing) every.lastIndex = quickTriangles(scan, every.lastIndex + lead, object.mesh.triangles) - lead
        break
      case 'vertex': {
        const a = attributes(attrs)
        object?.mesh?.vertices.push3(+a.x, +a.y, +a.z)
        // one written another way, among the plain: back to reading those from the bytes
        if (scan && object?.mesh) every.lastIndex = quickVertices(scan, every.lastIndex + lead, object.mesh.vertices) - lead
        break
      }
      case 'triangle': {
        const a = attributes(attrs), at = (/** @type {string} */ k) => (a[k] !== undefined ? +a[k] : -1)
        if (object?.mesh) {
          const to = object.mesh.triangles, data = to.room(7), o = to.length
          data[o] = +a.v1
          data[o + 1] = +a.v2
          data[o + 2] = +a.v3
          data[o + 3] = at('pid')
          data[o + 4] = at('p1')
          data[o + 5] = at('p2')
          data[o + 6] = at('p3')
          to.length = o + 7
          if (scan) every.lastIndex = quickTriangles(scan, every.lastIndex + lead, to) - lead
        }
        break
      }
      case 'component': {
        const a = attributes(attrs)
        object?.components.push({ objectid: +a.objectid, transform: matrix(a.transform), path: a[`${production}:path`] ?? null })
        break
      }
      case 'item': {
        const a = attributes(attrs)
        part.build.push({ objectid: +a.objectid, transform: matrix(a.transform), path: a[`${production}:path`] ?? null })
        break
      }
      case 'basematerials': {
        const a = attributes(attrs)
        group = { element: local, resource: { kind: 'base', items: [] } }
        part.resources.set(+a.id, group.resource)
        break
      }
      case 'base': {
        const a = attributes(attrs)
        if (group?.resource.kind === 'base') group.resource.items.push({ name: a.name ?? '', color: colour(a.displaycolor) })
        break
      }
      case 'colorgroup': {
        const a = attributes(attrs)
        group = { element: local, resource: { kind: 'color', items: [] } }
        part.resources.set(+a.id, group.resource)
        break
      }
      case 'color': {
        const a = attributes(attrs)
        if (group?.resource.kind === 'color') group.resource.items.push(colour(a.color))
        break
      }
      case 'texture2d': {
        const a = attributes(attrs)
        part.resources.set(+a.id, { kind: 'texture', path: a.path ?? '', type: a.contenttype ?? 'image/png', tileU: a.tilestyleu ?? 'wrap', tileV: a.tilestylev ?? 'wrap', filter: a.filter ?? 'auto' })
        break
      }
      case 'texture2dgroup': {
        const a = attributes(attrs)
        group = { element: local, resource: { kind: 'texgroup', texid: +a.texid, items: [] } }
        part.resources.set(+a.id, group.resource)
        break
      }
      case 'tex2coord': {
        const a = attributes(attrs)
        if (group?.resource.kind === 'texgroup') group.resource.items.push([+a.u, +a.v])
        break
      }
      case 'compositematerials': case 'multiproperties': case 'pbmetallicdisplayproperties': case 'pbspeculardisplayproperties':
      case 'translucentdisplayproperties': case 'pbmetallictexturedisplayproperties': case 'pbspeculartexturedisplayproperties': {
        const a = attributes(attrs)
        if (a.id !== undefined) part.resources.set(+a.id, { kind: 'other', element: local })
        break
      }
      case 'beamlattice': warnOnce(model, `${s.owner}: beam lattices aren't drawn - the rest of the mesh is`); break
      case 'slicestack': warnOnce(model, `${s.owner}: slice stacks aren't drawn`); break
      default: break
    }
    if (selfClosing && group && local === group.element) group = null
  }
  return part
}

/** Builds the nodes for objects, once each, and the materials and textures they use. */
class Builder {
  /** @type {Map<string, Node | null>} */ #built = new Map()
  /** @type {Map<string, Material>} */ #materials = new Map()
  /** @type {Map<string, Promise<Texture | null>>} */ #textures = new Map()
  /** @type {string[]} */ #urls = []

  /**
   * @param {Settings} s @param {Model} model @param {(path: string) => Promise<Part>} partAt
   * @param {Map<string, Entry>} zip @param {Uint8Array} bytes
   */
  constructor(s, model, partAt, zip, bytes) {
    this.s = s
    this.model = model
    this.partAt = partAt
    this.zip = zip
    this.bytes = bytes
  }

  /**
   * An object's node - a copy, after the first, sharing its geometry and materials. Null for an object
   * left out (a support, unless asked for) or one that isn't there.
   * @param {string} path @param {number} id @returns {Promise<Node | null>}
   */
  async instance(path, id) {
    const key = `${partName(path)}#${id}`
    if (!this.#built.has(key)) {
      if (this.#building.has(key)) fail(this.s.owner, `object ${id} is made of itself (a component of its own components) - the file is damaged`)
      this.#building.add(key)
      this.#built.set(key, await this.#object(path, id))
      this.#building.delete(key)
    }
    const node = this.#built.get(key)
    if (!node) return null
    return node.parent || this.#used.has(node) ? node.clone() : (this.#used.add(node), node)
  }

  /** @type {Set<Node>} */ #used = new Set()
  /** Objects part way through being built: one found again inside itself is a file that never ends. @type {Set<string>} */ #building = new Set()

  /** @param {string} path @param {number} id @returns {Promise<Node | null>} */
  async #object(path, id) {
    const part = await this.partAt(path)
    const o = part.resources.get(id)
    if (!o || o.kind !== 'object') {
      warnOnce(this.model, `${this.s.owner}: the build names object ${id}${path ? ` in '${path}'` : ''}, which isn't there`)
      return null
    }
    if ((o.type === 'support' || o.type === 'solidsupport') && !this.s.supports) return null
    if (o.type === 'other') return null
    if (o.mesh) return this.#mesh(o, part)
    const group = new Group({ name: o.name })
    for (const c of o.components) {
      const child = await this.instance(c.path ?? part.path, c.objectid)
      if (!child) continue
      if (c.transform) place(child, c.transform, this.s)
      group.add(child)
    }
    return group
  }

  /**
   * A mesh object as nodes: its triangles split by the material they take - a mesh each, in a group
   * when there are several.
   * @param {ObjectResource} o @param {Part} part @returns {Promise<Node>}
   */
  async #mesh(o, part) {
    const mesh = /** @type {NonNullable<ObjectResource['mesh']>} */ (o.mesh)
    const vertices = mesh.vertices.filled(), triangles = mesh.triangles.filled()
    /** @typedef {{ positions: Growing<Float32Array>, colors: Growing<Float32Array> | null, uvs: Growing<Float32Array> | null, material: () => Promise<Material> }} Piece */
    /** @type {Map<string, Piece>} */
    const pieces = new Map()
    /** @type {Piece | null} */ let piece = null
    /** @type {Resource | undefined} */ let res
    let lastPid = NaN, lastP1 = NaN
    for (let t = 0; t < triangles.length; t += 7) {
      const pid = triangles[t + 3] >= 0 ? triangles[t + 3] : o.pid
      const p1 = triangles[t + 4] >= 0 ? triangles[t + 4] : o.pindex
      // the piece it goes in: looked up afresh only where the property changes from the last triangle's
      if (!piece || pid !== lastPid || p1 !== lastP1) {
        lastPid = pid
        lastP1 = p1
        res = pid >= 0 ? part.resources.get(pid) : undefined
        let key = 'none'
        if (res?.kind === 'base') key = `base ${pid} ${p1}`
        else if (res?.kind === 'color') key = `color ${pid}`
        else if (res?.kind === 'texgroup') key = `tex ${pid}`
        else if (res) warnOnce(this.model, `${this.s.owner}: '${res.kind === 'other' ? res.element : res.kind}' properties aren't read - drawn plain`)
        piece = pieces.get(key) ?? null
        if (!piece) {
          const from = res
          piece = {
            positions: new Growing(Float32Array), colors: res?.kind === 'color' ? new Growing(Float32Array) : null, uvs: res?.kind === 'texgroup' ? new Growing(Float32Array) : null,
            material: () => this.#material(key, from, p1, part),
          }
          pieces.set(key, piece)
        }
      }
      const positions = piece.positions.room(9), at = piece.positions.length
      for (let k = 0; k < 3; k++) {
        const v = triangles[t + k] * 3
        positions[at + k * 3] = vertices[v]
        positions[at + k * 3 + 1] = vertices[v + 1]
        positions[at + k * 3 + 2] = vertices[v + 2]
        if (!piece.colors && !piece.uvs) continue
        // the corner's own property, where the triangle gives one each; else its first
        const prop = k > 0 && triangles[t + 4 + k] >= 0 ? triangles[t + 4 + k] : p1
        if (piece.colors && res?.kind === 'color') {
          const c = res.items[prop] ?? [1, 1, 1, 1]
          piece.colors.push3(c[0], c[1], c[2])
        }
        if (piece.uvs && res?.kind === 'texgroup') {
          const uv = res.items[prop] ?? [0, 0]
          // 3MF's v runs up the image, phoria2's down
          const uvs = piece.uvs.room(2), u = piece.uvs.length
          uvs[u] = uv[0]
          uvs[u + 1] = 1 - uv[1]
          piece.uvs.length = u + 2
        }
      }
      piece.positions.length = at + 9
    }
    /** @type {Mesh[]} */
    const meshes = []
    for (const piece of pieces.values()) {
      const positions = piece.positions.done()
      toScene(positions, null, this.s)
      const geometry = creaseGeometry(positions, this.s.crease, {
        colors: piece.colors?.done(), uvs: piece.uvs?.done(),
      })
      const material = this.s.materialGiven ? this.s.material() : await piece.material()
      meshes.push(new Mesh({ name: o.name, geometry, material }))
    }
    if (meshes.length === 1) return meshes[0]
    const group = new Group({ name: o.name })
    for (const m of meshes) {
      if (m.material.name) m.name = m.material.name
      group.add(m)
    }
    return group
  }

  /**
   * The material for triangles of one property: a base material's colour, a colour group's vertex
   * colours, a texture group's map - or plain.
   * @param {string} key @param {Resource | undefined} res @param {number} index @param {Part} part @returns {Promise<Material>}
   */
  async #material(key, res, index, part) {
    const id = `${partName(part.path)} ${key}`
    let m = this.#materials.get(id)
    if (m) return m
    if (res?.kind === 'base') {
      const base = res.items[index] ?? { name: '', color: [0.83, 0.84, 0.85, 1] }
      const [r, g, b, a] = base.color
      m = new Material({ name: base.name, color: [r, g, b], roughness: 0.55, ...(a < 1 ? { opacity: a, transparent: true } : {}) })
    } else if (res?.kind === 'color') {
      m = new Material({ color: '#ffffff', roughness: 0.55, vertexColors: true })
    } else if (res?.kind === 'texgroup') {
      m = new Material({ color: '#ffffff', roughness: 0.55, map: (await this.#texture(res.texid, part)) ?? undefined })
    } else {
      m = this.s.material()
    }
    this.#materials.set(id, m)
    return m
  }

  /** A texture2d resource's Texture, its image from the package. @param {number} id @param {Part} part @returns {Promise<Texture | null>} */
  async #texture(id, part) {
    const res = part.resources.get(id)
    if (res?.kind !== 'texture') {
      warnOnce(this.model, `${this.s.owner}: a texture group names texture ${id}, which isn't there`)
      return null
    }
    const key = partName(res.path)
    const known = this.#textures.get(key)
    if (known) return known
    const entry = this.zip.get(key)
    if (!entry) {
      warnOnce(this.model, `${this.s.owner}: the package has no texture '${res.path}'`)
      return null
    }
    // the image from the package, as an object url, let go once the textures have loaded
    const made = read(this.bytes, entry, this.s.owner).then((data) => {
      const url = URL.createObjectURL(new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (data)], { type: res.type }))
      this.#urls.push(url)
      const tile = (/** @type {string} */ t) => /** @type {'repeat' | 'mirror' | 'clamp'} */ (/** @type {Record<string, string>} */ (TILE)[t] ?? 'repeat')
      return new Texture({ url, wrap: [tile(res.tileU), tile(res.tileV)], filter: res.filter === 'nearest' ? 'nearest' : 'linear' })
    })
    this.#textures.set(key, made)
    return made
  }

  /** Resolves once the textures have loaded (when asked to wait), their object urls let go after. */
  async textures() {
    const all = await Promise.all(this.#textures.values())
    const done = Promise.all(all.map((t) => t?.ready.catch((e) => warnOnce(this.model, `${this.s.owner}: ${e.message}`))))
      .then(() => { for (const url of this.#urls) URL.revokeObjectURL(url) })
    if (this.s.waitForTextures) await done
  }
}

/**
 * Place a node by a 3MF transform, in the scene's space: as a turn, scale and position where it is
 * one, else as its matrix.
 * @param {Node} node @param {number[]} m12 @param {Settings} s
 */
function place(node, m12, s) {
  const m = sceneMatrix([m12[0], m12[1], m12[2], 0, m12[3], m12[4], m12[5], 0, m12[6], m12[7], m12[8], 0, m12[9], m12[10], m12[11], 1], s)
  const cols = [0, 1, 2].map((c) => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]])
  const scale = cols.map((c) => Math.hypot(c[0], c[1], c[2]))
  const det = cols[0][0] * (cols[1][1] * cols[2][2] - cols[1][2] * cols[2][1]) - cols[1][0] * (cols[0][1] * cols[2][2] - cols[0][2] * cols[2][1]) + cols[2][0] * (cols[0][1] * cols[1][2] - cols[0][2] * cols[1][1])
  if (det < 0) scale[0] = -scale[0]
  const unit = cols.map((c, k) => c.map((x) => x / (scale[k] || 1)))
  const dot = (/** @type {number[]} */ a, /** @type {number[]} */ b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  // sheared: kept as a matrix the node won't make again
  if (Math.abs(dot(unit[0], unit[1])) > 1e-4 || Math.abs(dot(unit[0], unit[2])) > 1e-4 || Math.abs(dot(unit[1], unit[2])) > 1e-4) {
    node.matrix.set(m)
    node.matrixAutoUpdate = false
    return
  }
  node.position.set(m[12], m[13], m[14])
  node.scale.set(scale[0], scale[1], scale[2])
  const q = quat.fromMat3(new Float32Array(4), new Float32Array([...unit[0], ...unit[1], ...unit[2]]))
  node.quaternion.copy(quat.normalize(q, q))
}

/** A transform attribute's 12 numbers, or null. @param {string | undefined} text */
function matrix(text) {
  if (!text) return null
  const m = text.trim().split(/\s+/).map(Number)
  return m.length === 12 && m.every(Number.isFinite) ? m : null
}

/** A 3MF colour - #RRGGBB or #RRGGBBAA, sRGB - as [r, g, b, a] 0-1. @param {string | undefined} text */
function colour(text) {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(text?.trim() ?? '')
  if (!hex) return [1, 1, 1, 1]
  const n = parseInt(hex[1], 16)
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, hex[2] ? parseInt(hex[2], 16) / 255 : 1]
}

/**
 * The tags of an XML text, in order: [name, attribute text, closing, self-closing]. Enough for 3MF:
 * comments (and any tags written inside them), processing instructions and text between tags are
 * passed over.
 * @param {string} xml @returns {Generator<[string, string, boolean, boolean]>}
 */
function* tags(xml) {
  const every = tagsOf(xml)
  for (let m; (m = every.exec(every.text));) yield [m[2], m[3], m[1] === '/', m[4] === '/']
}

/**
 * A pattern that finds each tag of an XML text in turn - (1) '/' for a closing tag, (2) its name,
 * (3) its attributes' text, (4) '/' for a self-closing one - with the text to run it on: the XML
 * without its comments.
 * @param {string} xml @returns {RegExp & { text: string }}
 */
function tagsOf(xml) {
  const text = xml.includes('<!--') ? xml.replace(/<!--[\s\S]*?-->/g, '') : xml
  return Object.assign(/<(\/?)([A-Za-z_][\w.:-]*)([^>]*?)(\/?)>/g, { text })
}

/**
 * A number attribute written the plain way - spaces, its name, =, the number in double quotes - read
 * from where the scan is. @param {Scan} scan @param {string} opening the name with =" after it
 * @returns {number} NaN where that isn't what is written there (the scan is then anywhere)
 */
function numberAttribute(scan, opening) {
  if (!scan.skip() || !scan.starts(opening)) return NaN
  scan.at += opening.length
  const value = scan.number()
  return scan.bytes[scan.at++] === 34 ? value : NaN
}

/** The end of an empty element, '/>', at the scan - and on past it. @param {Scan} scan */
const closes = (scan) => scan.skip() && scan.starts('/>') && ((scan.at += 2), true)

/**
 * As many `<vertex x=".." y=".." z=".."/>` as are written just so from `at` in the bytes, added to
 * `out`. @param {Scan} scan @param {number} at @param {Growing<Float64Array>} out
 * @returns {number} where they stop: the first thing written any other way, for the tag reader
 */
function quickVertices(scan, at, out) {
  for (;;) {
    scan.at = at
    if (!scan.skip() || !scan.starts('<vertex') || scan.bytes[scan.at + 7] > 32) return at
    scan.at += 7
    const x = numberAttribute(scan, 'x="'), y = numberAttribute(scan, 'y="'), z = numberAttribute(scan, 'z="')
    // (NaN + anything is NaN: one test for the three)
    if (x + y + z !== x + y + z || !closes(scan)) return at
    out.push3(x, y, z)
    at = scan.at
  }
}

/**
 * As many `<triangle v1=".." v2=".." v3=".."/>` - with pid, p1, p2 and p3 after, any of them, in that
 * order - as are written just so, added to `out` seven numbers each, -1 for a property not given.
 * @param {Scan} scan @param {number} at @param {Growing<Float64Array>} out
 * @returns {number} where they stop, as quickVertices has it
 */
function quickTriangles(scan, at, out) {
  for (;;) {
    scan.at = at
    if (!scan.skip() || !scan.starts('<triangle') || scan.bytes[scan.at + 9] > 32) return at
    scan.at += 9
    const v1 = numberAttribute(scan, 'v1="'), v2 = numberAttribute(scan, 'v2="'), v3 = numberAttribute(scan, 'v3="')
    if (v1 + v2 + v3 !== v1 + v2 + v3) return at
    const data = out.room(7), o = out.length
    for (let k = 0; k < 4; k++) {
      const before = scan.at, value = numberAttribute(scan, PROPERTY[k])
      if (value === value) data[o + 3 + k] = value
      else {
        // not given: back to before the look for it
        data[o + 3 + k] = -1
        scan.at = before
      }
    }
    if (!closes(scan)) return at
    data[o] = v1
    data[o + 1] = v2
    data[o + 2] = v3
    out.length = o + 7
    at = scan.at
  }
}
const PROPERTY = ['pid="', 'p1="', 'p2="', 'p3="']

/** A tag's attributes by name. @param {string} text @returns {Record<string, string>} */
function attributes(text) {
  /** @type {Record<string, string>} */
  const out = {}
  const re = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  for (let m; (m = re.exec(text));) out[m[1]] = unescape(m[2] ?? m[3])
  return out
}

/** XML's five entities. @param {string} s */
const unescape = (s) => (s.includes('&') ? s.replace(/&(lt|gt|amp|quot|apos);/g, (_, e) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[/** @type {'lt'} */ (e)]) : s)
