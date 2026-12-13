// PLY: from scanners, photogrammetry and MeshLab - a header that says what each element holds, then
// the elements, as text or binary of either byte order. Vertices with positions and any normals,
// colours and uvs; faces as lists of corners. A file with no faces is a point cloud, drawn as Points.
import { Mesh, Points } from '../scene/drawables.js'
import { Geometry } from '../geometry/Geometry.js'
import { Material } from '../material/Material.js'
import { Texture } from '../material/Texture.js'
import { fail, warnOnce } from '../validate.js'
import { creaseGeometry } from './crease.js'
import { Scan } from './scan.js'
import { modelNamed, toScene } from './common.js'
import { header } from './plyheader.js'

/** @import { Settings } from './common.js' */
/** @import { Model } from '../gltf/Model.js' */
/** @import { Element } from './plyheader.js' */

const SIZES = { int8: 1, uint8: 1, int16: 2, uint16: 2, int32: 4, uint32: 4, float32: 4, float64: 8 }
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
  const corners = face ? /** @type {Lists | undefined} */ (face.get('vertex_indices') ?? face.get('vertex_index')) : null
  if (!corners || !corners.length) {
    model.add(pointCloud(v, s, name))
    return model
  }
  // a face that names a vertex the file doesn't have: said here, not found as a hole in the mesh
  for (let i = 0, end = corners.starts[corners.length]; i < end; i++) {
    const n = corners.values[i]
    if (!(n >= 0 && n < v.count)) fail(s.owner, `a face names vertex ${n}, but the file has ${v.count.toLocaleString('en')} (0 to ${v.count - 1}) - is it damaged?`)
  }
  const texcoords = /** @type {Lists | undefined} */ (face?.get('texcoord')) ?? null
  const map = textureFile ? new Texture({ url: s.baseUrl + textureFile }) : null
  let geometry
  if (texcoords || !v.normals) {
    // corner by corner: per-face uvs, or crease normals for a mesh that came without any
    const soup = triangulateCorners(corners, texcoords, v)
    geometry = v.normals && soup.normals
      ? new Geometry({ positions: soup.positions, normals: soup.normals, colors: soup.colors ?? undefined, uvs: soup.uvs ?? undefined })
      : creaseGeometry(soup.positions, s.crease, { colors: soup.colors ?? undefined, uvs: soup.uvs ?? undefined })
  } else {
    // each face a fan of triangles from its first corner
    const { starts, values } = corners
    const indices = new Uint32Array(trianglesOf(corners) * 3)
    let at = 0
    for (let f = 0; f < corners.length; f++) {
      for (let first = starts[f], k = first + 2; k < starts[f + 1]; k++) {
        indices[at++] = values[first]
        indices[at++] = values[k - 1]
        indices[at++] = values[k]
      }
    }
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
 * Each element's properties, by name: numbers in a Float64Array a property, lists in a Lists.
 * @typedef {Map<string, Map<string, Float64Array | Lists>>} Data
 */

/**
 * A list property's values for every element, end to end: element i's are values[starts[i]] up to
 * values[starts[i + 1]]. One array for a million faces' corners, where an array a face is a million
 * things for the garbage collector to look after.
 */
class Lists {
  /** @param {number} count how many elements there will be */
  constructor(count) {
    this.starts = new Uint32Array(count + 1)
    // three a list to begin with - triangles - grown when a file has more
    this.values = new Float64Array(Math.max(16, count * 3))
    /** Elements added so far. */
    this.length = 0
  }

  /** Room for the next element's n values: where they start. @param {number} n */
  add(n) {
    const at = this.starts[this.length], end = at + n
    if (end > this.values.length) {
      const grown = new Float64Array(Math.max(end, this.values.length * 2))
      grown.set(this.values)
      this.values = grown
    }
    this.starts[++this.length] = end
    return at
  }
}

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
    /** @type {Map<string, Float64Array | Lists>} */
    const columns = new Map()
    const props = e.properties.map((p) => {
      const column = p.count ? new Lists(e.count) : new Float64Array(e.count)
      columns.set(p.name, column)
      return { column, read: reader(p.type), size: SIZE_OF[p.type], readCount: p.count ? reader(p.count) : null, countSize: p.count ? SIZE_OF[p.count] : 0 }
    })
    for (let i = 0; i < e.count; i++) {
      for (const p of props) {
        if (o + Math.max(p.size, p.countSize) > bytes.length) fail(owner, `the file ends part way through its '${e.name}' elements (${i} of ${e.count}) - is it cut short?`)
        if (p.readCount) {
          const n = p.readCount(o)
          o += p.countSize
          if (n < 0 || o + n * p.size > bytes.length) fail(owner, `the file ends part way through its '${e.name}' elements (${i} of ${e.count}) - is it cut short?`)
          const lists = /** @type {Lists} */ (p.column), to = lists.add(n), values = lists.values
          for (let k = 0; k < n; k++, o += p.size) values[to + k] = p.read(o)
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
  // numbers with spaces and line ends between them, read from the bytes as they are
  const scan = new Scan(bytes, at)
  const next = () => {
    if (!scan.skip()) fail(owner, 'the file ends before its elements do - is it cut short?')
    const from = scan.at, v = scan.number()
    if (Number.isNaN(v)) fail(owner, `'${scan.word(from)}' isn't a number`)
    return v
  }
  /** @type {Data} */
  const data = new Map()
  for (const e of elements) {
    /** @type {Map<string, Float64Array | Lists>} */
    const columns = new Map()
    const props = e.properties.map((p) => {
      const column = p.count ? new Lists(e.count) : new Float64Array(e.count)
      columns.set(p.name, column)
      return { column, list: !!p.count }
    })
    for (let i = 0; i < e.count; i++) {
      for (const p of props) {
        if (p.list) {
          const n = next()
          // each of them is a character and a space at the least
          if (!(n >= 0) || n > (scan.end - scan.at + 1) / 2) fail(owner, 'the file ends before its elements do - is it cut short?')
          const lists = /** @type {Lists} */ (p.column), to = lists.add(n), values = lists.values
          for (let k = 0; k < n; k++) values[to + k] = next()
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
 * @param {Lists} faces @param {Lists | null} texcoords @param {Vertices} v
 */
function triangulateCorners(faces, texcoords, v) {
  const triangles = trianglesOf(faces)
  const positions = new Float32Array(triangles * 9)
  const normals = v.normals ? new Float32Array(triangles * 9) : null
  const colors = v.colors ? new Float32Array(triangles * 9) : null
  const uvs = texcoords || v.uvs ? new Float32Array(triangles * 6) : null
  const from = v.positions, fromNormals = v.normals, fromColors = v.colors, fromUvs = v.uvs
  const { starts, values } = faces
  let c = 0
  for (let fi = 0; fi < faces.length; fi++) {
    const first = starts[fi], size = starts[fi + 1] - first
    // the face's own uvs, two a corner, where it has them for every corner
    const tc = texcoords && texcoords.starts[fi + 1] - texcoords.starts[fi] >= size * 2 ? texcoords.starts[fi] : -1
    for (let k = 2; k < size; k++) {
      // a fan's triangle: its first corner, then two neighbours - copied a number at a time, which is
      // several times quicker than through a view made of each corner
      for (let n = 0; n < 3; n++, c++) {
        const corner = n === 0 ? 0 : k - 2 + n, vertex = values[first + corner], i = vertex * 3, o = c * 3
        positions[o] = from[i]
        positions[o + 1] = from[i + 1]
        positions[o + 2] = from[i + 2]
        if (normals && fromNormals) {
          normals[o] = fromNormals[i]
          normals[o + 1] = fromNormals[i + 1]
          normals[o + 2] = fromNormals[i + 2]
        }
        if (colors && fromColors) {
          colors[o] = fromColors[i]
          colors[o + 1] = fromColors[i + 1]
          colors[o + 2] = fromColors[i + 2]
        }
        if (uvs) {
          if (texcoords && tc >= 0) {
            uvs[c * 2] = texcoords.values[tc + corner * 2]
            uvs[c * 2 + 1] = 1 - texcoords.values[tc + corner * 2 + 1]
          } else if (fromUvs) {
            uvs[c * 2] = fromUvs[vertex * 2]
            uvs[c * 2 + 1] = fromUvs[vertex * 2 + 1]
          }
        }
      }
    }
  }
  return { positions, normals, colors, uvs }
}

/** How many triangles its faces make, each a fan from its first corner. @param {Lists} faces */
function trianglesOf(faces) {
  let triangles = 0
  for (let f = 0; f < faces.length; f++) triangles += Math.max(faces.starts[f + 1] - faces.starts[f] - 2, 0)
  return triangles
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

