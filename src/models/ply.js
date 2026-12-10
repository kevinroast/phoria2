// PLY: from scanners, photogrammetry and MeshLab - a header that says what each element holds, then
// the elements, as text or binary of either byte order. Vertices with positions and any normals,
// colours and uvs; faces as lists of corners. A file with no faces is a point cloud, drawn as Points.
import { Mesh, Points } from '../scene/drawables.js'
import { Geometry } from '../geometry/Geometry.js'
import { Material } from '../material/Material.js'
import { Texture } from '../material/Texture.js'
import { fail, warnOnce } from '../validate.js'
import { creaseGeometry } from './crease.js'
import { modelNamed, toScene } from './common.js'

/** @import { Settings } from './common.js' */
/** @import { Model } from '../gltf/Model.js' */

/**
 * @typedef {object} Property
 * @property {string} name
 * @property {string} type its numbers' type - for a list, its items'
 * @property {string | null} count a list's count type, or null for a single number
 */

/**
 * @typedef {object} Element
 * @property {string} name
 * @property {number} count
 * @property {Property[]} properties
 */

const SIZES = { int8: 1, uint8: 1, int16: 2, uint16: 2, int32: 4, uint32: 4, float32: 4, float64: 8 }
const TYPES = { char: 'int8', uchar: 'uint8', short: 'int16', ushort: 'uint16', int: 'int32', uint: 'uint32', float: 'float32', double: 'float64',
  int8: 'int8', uint8: 'uint8', int16: 'int16', uint16: 'uint16', int32: 'int32', uint32: 'uint32', float32: 'float32', float64: 'float64' }
/** @type {Record<string, string>} */
const TYPE_OF = TYPES
/** @type {Record<string, number>} */
const SIZE_OF = SIZES
// integer colours are out of their type's top
const TOP = { int8: 127, uint8: 255, int16: 32767, uint16: 65535, int32: 2147483647, uint32: 4294967295 }
// a Gaussian splat's base colour: its first spherical harmonic band
const SH_C0 = 0.28209479177387814
// the type each property was read as, by its element's columns - for scaling integer colours
/** @type {WeakMap<Map<string, any>, Map<string, string>>} */
const PROPERTY_TYPES = new WeakMap()

/**
 * A Model from a PLY file's bytes: a mesh, or Points when it has no faces.
 * @param {Uint8Array} bytes @param {Settings} s @param {string} name
 * @returns {Promise<Model>}
 */
export async function parse(bytes, s, name) {
  const { format, elements, textureFile, bodyStart } = header(bytes, s.owner)
  const data = format === 'ascii' ? readAscii(bytes, bodyStart, elements, s.owner) : readBinary(bytes, bodyStart, elements, format === 'binary_little_endian', s.owner)
  const vertex = data.get('vertex')
  if (!vertex) fail(s.owner, `'${name}' has no vertex element`)
  const model = modelNamed(name)
  const v = vertexArrays(/** @type {Map<string, any>} */ (vertex), s, model)
  const face = data.get('face')
  const corners = face ? (face.get('vertex_indices') ?? face.get('vertex_index')) : null
  if (!corners || !corners.length) {
    model.add(pointCloud(v, s, name))
    return model
  }
  const texcoords = face?.get('texcoord') ?? null
  const map = textureFile ? new Texture({ url: s.baseUrl + textureFile }) : null
  let geometry
  if (texcoords || !v.normals) {
    // corner by corner: per-face uvs, or crease normals for a mesh that came without any
    const soup = triangulateCorners(/** @type {number[][]} */ (corners), /** @type {number[][] | null} */ (texcoords), v)
    geometry = v.normals && soup.normals
      ? new Geometry({ positions: soup.positions, normals: soup.normals, colors: soup.colors ?? undefined, uvs: soup.uvs ?? undefined })
      : creaseGeometry(soup.positions, s.crease, { colors: soup.colors ?? undefined, uvs: soup.uvs ?? undefined })
  } else {
    const indices = []
    for (const poly of /** @type {number[][]} */ (corners)) for (let k = 2; k < poly.length; k++) indices.push(poly[0], poly[k - 1], poly[k])
    geometry = new Geometry({ positions: v.positions, normals: v.normals ?? undefined, colors: v.colors ?? undefined, uvs: v.uvs ?? undefined, indices })
  }
  const material = s.materialGiven ? s.material() : new Material({
    color: v.colors || map ? '#ffffff' : '#d4d6da', roughness: 0.55, vertexColors: !!v.colors, map: map ?? undefined,
  })
  model.add(new Mesh({ name, geometry, material }))
  if (map && s.waitForTextures) await map.ready.catch((e) => warnOnce(model, `${s.owner}: ${e.message}`))
  return model
}

/**
 * The header: format, elements with their properties, and a texture's file from a comment.
 * @param {Uint8Array} bytes @param {string} owner
 */
export function header(bytes, owner) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)))
  if (!/^ply\r?\n/.test(head)) fail(owner, "this isn't a PLY file - it doesn't start 'ply'")
  const end = /end_header[ \t]*\r?\n/.exec(head)
  if (!end) fail(owner, "the header has no 'end_header'")
  const lines = head.slice(0, /** @type {RegExpExecArray} */ (end).index).split(/\r?\n/)
  let format = ''
  let textureFile = null
  /** @type {Element[]} */
  const elements = []
  for (const line of lines) {
    const w = line.trim().split(/\s+/)
    if (w[0] === 'format') format = w[1]
    else if (w[0] === 'comment' && /^texturefile$/i.test(w[1] ?? '')) textureFile = w.slice(2).join(' ')
    else if (w[0] === 'element') elements.push({ name: w[1], count: Number(w[2]), properties: [] })
    else if (w[0] === 'property') {
      const element = elements.at(-1)
      if (!element) fail(owner, `a property comes before any element: '${line}'`)
      const list = w[1] === 'list'
      const type = TYPE_OF[list ? w[3] : w[1]]
      const count = list ? TYPE_OF[w[2]] : null
      if (!type || (list && !count)) fail(owner, `a property of a type it doesn't know: '${line}'`)
      ;/** @type {Element} */ (element).properties.push({ name: list ? w[4] : w[2], type, count })
    }
  }
  if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(format)) fail(owner, `a format it doesn't know: '${format || '(none)'}'`)
  const bodyStart = new TextEncoder().encode(head.slice(0, /** @type {RegExpExecArray} */ (end).index + /** @type {RegExpExecArray} */ (end)[0].length)).length
  return { format, elements, textureFile, bodyStart }
}

/**
 * Each element's properties, by name: numbers in a Float64Array a property, lists as arrays.
 * @typedef {Map<string, Map<string, Float64Array | number[][]>>} Data
 */

/**
 * Binary elements, in either byte order.
 * @param {Uint8Array} bytes @param {number} at @param {Element[]} elements @param {boolean} little @param {string} owner
 * @returns {Data}
 */
function readBinary(bytes, at, elements, little, owner) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  /** @param {string} type */
  const reader = (type) => {
    switch (type) {
      case 'int8': return (/** @type {number} */ o) => view.getInt8(o)
      case 'uint8': return (/** @type {number} */ o) => view.getUint8(o)
      case 'int16': return (/** @type {number} */ o) => view.getInt16(o, little)
      case 'uint16': return (/** @type {number} */ o) => view.getUint16(o, little)
      case 'int32': return (/** @type {number} */ o) => view.getInt32(o, little)
      case 'uint32': return (/** @type {number} */ o) => view.getUint32(o, little)
      case 'float32': return (/** @type {number} */ o) => view.getFloat32(o, little)
      default: return (/** @type {number} */ o) => view.getFloat64(o, little)
    }
  }
  /** @type {Data} */
  const data = new Map()
  let o = at
  for (const e of elements) {
    /** @type {Map<string, Float64Array | number[][]>} */
    const columns = new Map()
    const props = e.properties.map((p) => {
      const column = p.count ? /** @type {number[][]} */ ([]) : new Float64Array(e.count)
      columns.set(p.name, column)
      return { column, read: reader(p.type), size: SIZE_OF[p.type], readCount: p.count ? reader(p.count) : null, countSize: p.count ? SIZE_OF[p.count] : 0 }
    })
    for (let i = 0; i < e.count; i++) {
      for (const p of props) {
        if (o + Math.max(p.size, p.countSize) > bytes.length) fail(owner, `the file ends part way through its '${e.name}' elements (${i} of ${e.count}) - is it cut short?`)
        if (p.readCount) {
          const n = p.readCount(o)
          o += p.countSize
          const list = new Array(n)
          for (let k = 0; k < n; k++, o += p.size) list[k] = p.read(o)
          ;/** @type {number[][]} */ (p.column).push(list)
        } else {
          /** @type {Float64Array} */ (p.column)[i] = p.read(o)
          o += p.size
        }
      }
    }
    PROPERTY_TYPES.set(columns, new Map(e.properties.map((p) => [p.name, p.type])))
    data.set(e.name, columns)
  }
  return data
}

/**
 * Text elements: numbers separated by spaces, an element a line.
 * @param {Uint8Array} bytes @param {number} at @param {Element[]} elements @param {string} owner
 * @returns {Data}
 */
function readAscii(bytes, at, elements, owner) {
  const words = new TextDecoder().decode(bytes.subarray(at)).split(/\s+/).filter(Boolean)
  let w = 0
  const next = () => {
    if (w >= words.length) fail(owner, 'the file ends before its elements do - is it cut short?')
    const v = Number(words[w++])
    if (Number.isNaN(v)) fail(owner, `'${words[w - 1]}' isn't a number`)
    return v
  }
  /** @type {Data} */
  const data = new Map()
  for (const e of elements) {
    /** @type {Map<string, Float64Array | number[][]>} */
    const columns = new Map()
    const props = e.properties.map((p) => {
      const column = p.count ? /** @type {number[][]} */ ([]) : new Float64Array(e.count)
      columns.set(p.name, column)
      return { column, list: !!p.count }
    })
    for (let i = 0; i < e.count; i++) {
      for (const p of props) {
        if (p.list) {
          const n = next(), list = new Array(n)
          for (let k = 0; k < n; k++) list[k] = next()
          ;/** @type {number[][]} */ (p.column).push(list)
        } else /** @type {Float64Array} */ (p.column)[i] = next()
      }
    }
    PROPERTY_TYPES.set(columns, new Map(e.properties.map((p) => [p.name, p.type])))
    data.set(e.name, columns)
  }
  return data
}

/**
 * @typedef {{ positions: Float32Array, normals: Float32Array | null, colors: Float32Array | null, uvs: Float32Array | null, count: number }} Vertices
 */

/**
 * The vertices' arrays: positions in the scene's space, normals turned with them, colours 0-1, uvs
 * with v turned to run down the image, as phoria2's do.
 * @param {Map<string, any>} vertex @param {Settings} s @param {Model} model @returns {Vertices}
 */
function vertexArrays(vertex, s, model) {
  /** @param {...string} names */
  const column = (...names) => {
    for (const n of names) if (vertex.has(n)) return /** @type {Float64Array} */ (vertex.get(n))
    return null
  }
  const x = column('x'), y = column('y'), z = column('z')
  if (!x || !y || !z) fail(s.owner, 'its vertices have no x, y and z')
  const count = /** @type {Float64Array} */ (x).length
  const interleave = (/** @type {(Float64Array | null)[]} */ cols, /** @type {(v: number) => number} */ f = (v) => v) => {
    const out = new Float32Array(count * cols.length)
    cols.forEach((c, k) => { for (let i = 0; i < count; i++) out[i * cols.length + k] = f(/** @type {Float64Array} */ (c)[i]) })
    return out
  }
  const positions = interleave([x, y, z])
  const nx = column('nx'), ny = column('ny'), nz = column('nz')
  const normals = nx && ny && nz ? interleave([nx, ny, nz]) : null
  toScene(positions, normals, s)

  const u = column('s', 'u', 'texture_u', 'texture_s'), v = column('t', 'v', 'texture_v', 'texture_t')
  let uvs = null
  if (u && v) {
    uvs = new Float32Array(count * 2)
    for (let i = 0; i < count; i++) {
      uvs[i * 2] = u[i]
      uvs[i * 2 + 1] = 1 - v[i]
    }
  }

  let colors = null
  const r = column('red', 'diffuse_red', 'r'), g = column('green', 'diffuse_green', 'g'), b = column('blue', 'diffuse_blue', 'b')
  if (r && g && b) {
    const name = vertex.has('red') ? 'red' : vertex.has('diffuse_red') ? 'diffuse_red' : 'r'
    const type = PROPERTY_TYPES.get(vertex)?.get(name)
    const top = (type && /** @type {Record<string, number>} */ (TOP)[type]) || 1
    colors = interleave([r, g, b], (c) => Math.min(Math.max(c / top, 0), 1))
  } else {
    const d0 = column('f_dc_0'), d1 = column('f_dc_1'), d2 = column('f_dc_2')
    if (d0 && d1 && d2) {
      // a Gaussian splat file: shown as points in each splat's base colour
      warnOnce(model, `${s.owner}: this has Gaussian splat colours but not the opacity, size and turn a splat needs - shown as points in their base colours`)
      colors = interleave([d0, d1, d2], (c) => Math.min(Math.max(0.5 + SH_C0 * c, 0), 1))
    }
  }
  return { positions, normals, colors, uvs, count }
}

/**
 * Faces corner by corner, as fans: positions, and any normals, colours and uvs - per-face texcoords
 * where the file has them, else the vertices'.
 * @param {number[][]} faces @param {number[][] | null} texcoords @param {Vertices} v
 */
function triangulateCorners(faces, texcoords, v) {
  let triangles = 0
  for (const f of faces) triangles += Math.max(f.length - 2, 0)
  const positions = new Float32Array(triangles * 9)
  const normals = v.normals ? new Float32Array(triangles * 9) : null
  const colors = v.colors ? new Float32Array(triangles * 9) : null
  const uvs = texcoords || v.uvs ? new Float32Array(triangles * 6) : null
  let c = 0
  faces.forEach((f, fi) => {
    const tc = texcoords?.[fi]
    for (let k = 2; k < f.length; k++) {
      for (const corner of [0, k - 1, k]) {
        const i = f[corner]
        positions.set(v.positions.subarray(i * 3, i * 3 + 3), c * 3)
        if (normals && v.normals) normals.set(v.normals.subarray(i * 3, i * 3 + 3), c * 3)
        if (colors && v.colors) colors.set(v.colors.subarray(i * 3, i * 3 + 3), c * 3)
        if (uvs) {
          if (tc) {
            uvs[c * 2] = tc[corner * 2]
            uvs[c * 2 + 1] = 1 - tc[corner * 2 + 1]
          } else if (v.uvs) uvs.set(v.uvs.subarray(i * 2, i * 2 + 2), c * 2)
        }
        c++
      }
    }
  })
  return { positions, normals, colors, uvs }
}

/**
 * A point cloud's Points: coloured where the file says, sized from how far apart its points are on
 * average across its bounds.
 * @param {Vertices} v @param {Settings} s @param {string} name
 */
function pointCloud(v, s, name) {
  const geometry = new Geometry({ positions: v.positions, colors: v.colors ?? undefined })
  const box = geometry.bounds
  const size = Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) || 1
  const material = s.materialGiven ? s.material() : new Material({
    color: v.colors ? '#ffffff' : '#d4d6da', vertexColors: !!v.colors, size: (size / Math.sqrt(Math.max(v.count, 1))) * 1.5, sizeAttenuation: true,
  })
  return new Points({ name, geometry, material })
}

