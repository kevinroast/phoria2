// GPU copies of geometry, instance data and textures, created on first use and kept in step with the
// CPU objects through their `version` counters. Everything is keyed by object in WeakMaps, so a
// dropped geometry's entry goes with it; dispose() frees the GL objects straight away.
import { ATTRIBUTES } from './shaders.js'
import { boundOf } from './glstate.js'
import { isVideo, wrapsOf } from '../material/Texture.js'
import { freeTarget, makeTarget } from './targets.js'
import { isInstanced } from '../scene/kinds.js'
import { warnOnce } from '../validate.js'
import * as mat4 from '../math/mat4.js'

/** @import { Geometry } from '../geometry/Geometry.js' */
/** @import { Texture, DataImage, CompressedImage, TextureImage } from '../material/Texture.js' */
/** A texture's GPU copy: the version it holds, and the storage it was made with. @typedef {{ texture: WebGLTexture, version: number, width: number, height: number, internal: number }} TextureEntry */
/** @import { Scene } from '../scene/Scene.js' */
/** @import { RenderTexture } from '../material/RenderTexture.js' */
/** @import { Target } from './targets.js' */
/**
 * A render texture's targets: the texture materials sample, and what its frames are drawn into (the
 * same target, or a multisampled one resolved into it).
 * @typedef {{ width: number, height: number, samples: number, levels: number, picture: Target, draw: Target }} RenderTargets
 */

// uploads bind textures here, out of the way of the units programs sample from
const UPLOAD_UNIT = 15
// past this many changed regions since the last upload, those in each cell of a GRID x GRID split of
// the image go as one rectangle round them - nearby changes together, far ones still apart
const MOST_REGIONS = 16, GRID = 4
// GPU-compressed formats (ktx2.js transcodes to them): the extensions that draw each, and its
// internal format plain and in sRGB - S3TC's sRGB forms are an extension of their own
const COMPRESSED = {
  astc: { extensions: ['WEBGL_compressed_texture_astc'], linear: 0x93b0, srgb: 0x93d0 },
  bc7: { extensions: ['EXT_texture_compression_bptc'], linear: 0x8e8c, srgb: 0x8e8d },
  bc3: { extensions: ['WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb'], linear: 0x83f3, srgb: 0x8c4f },
  bc1: { extensions: ['WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb'], linear: 0x83f0, srgb: 0x8c4c },
  etc2: { extensions: ['WEBGL_compressed_texture_etc'], linear: 0x9278, srgb: 0x9279 },
  'etc2-rgb': { extensions: ['WEBGL_compressed_texture_etc'], linear: 0x9274, srgb: 0x9275 },
}

/**
 * @typedef {object} MeshBuffers
 * @property {WebGLVertexArrayObject} vao
 * @property {WebGLBuffer[]} buffers
 * @property {number} count indices or vertices to draw
 * @property {number} indexType gl.UNSIGNED_SHORT / gl.UNSIGNED_INT, or 0 when not indexed
 * @property {Geometry} geometry the geometry they were made from - an instanced mesh can be given another
 * @property {number} version geometry version they were made from
 * @property {number} instanceVersion instance data version (instanced meshes)
 * @property {number} [matrixVersion] and its transforms' and its colours', each buffer sent again for its own
 * @property {number} [colorVersion]
 * @property {number} [instancesSent] instances both buffers hold as of those versions: all the node
 *   has room for when made, those it draws at each refill - drawing more needs them sent
 * @property {WebGLBuffer | null} [matrixBuffer] per-instance matrices, refilled when only they change
 * @property {WebGLBuffer | null} [colorBuffer] per-instance colours, likewise
 * @property {Record<string, WebGLBuffer>} [attributes] the geometry's buffers by attribute
 * @property {string} [layout] the data's shape when made; while it holds, changes refill in place
 * @property {Record<string, number>} [filled] vertices of each attribute sent so far - all of them when
 *   made; of a geometry drawn without an index, refills send only those drawn
 * @property {number} [filledTo] the fewest of those: drawing more needs a refill (of Lines, the segments sent)
 * @property {LineSegments} [segments] Lines: the arrays its buffers were filled from, kept to be filled again
 */

/**
 * A Lines' segments as its buffers hold them, an instance each: both ends, both ends' colours, and
 * its place in its chain - how far along it starts, whether it starts one, whether it ends one.
 * `sent`: the segments whose colours the buffer holds as the array has them.
 * @typedef {{ ends: Float32Array, colors: Float32Array, info: Float32Array, colored: boolean, sent: number }} LineSegments
 */

/**
 * Write a Lines geometry's first n segments into their arrays. Chains are runs of segments each
 * starting where the one before ended - a polyline: dashes run on along a chain, and arrowheads go
 * at its ends.
 * @param {Geometry} geometry @param {LineSegments} into @param {number} n
 * @returns {number} of the colours: 0 when none changed (a line that only moves keeps them), 1 when
 *   some of the first n did, 2 when all of them did
 */
function writeSegments(geometry, into, n) {
  const p = geometry.positions, c = geometry.colors, idx = geometry.indices
  const { ends, colors, info } = into
  let changed = false
  for (let s = 0, o = 0, i = 0; s < n; s++, o += 6, i += 3) {
    const a = (idx ? idx[s * 2] : s * 2) * 3, b = (idx ? idx[s * 2 + 1] : s * 2 + 1) * 3
    ends[o] = p[a]
    ends[o + 1] = p[a + 1]
    ends[o + 2] = p[a + 2]
    ends[o + 3] = p[b]
    ends[o + 4] = p[b + 1]
    ends[o + 5] = p[b + 2]
    if (c) {
      const r0 = c[a], g0 = c[a + 1], b0 = c[a + 2], r1 = c[b], g1 = c[b + 1], b1 = c[b + 2]
      if (colors[o] !== r0 || colors[o + 1] !== g0 || colors[o + 2] !== b0 || colors[o + 3] !== r1 || colors[o + 4] !== g1 || colors[o + 5] !== b1) {
        changed = true
        colors[o] = r0
        colors[o + 1] = g0
        colors[o + 2] = b0
        colors[o + 3] = r1
        colors[o + 4] = g1
        colors[o + 5] = b1
      }
    }
    // every value is written: the arrays may hold another frame's
    if (s > 0 && ends[o - 3] === ends[o] && ends[o - 2] === ends[o + 1] && ends[o - 1] === ends[o + 2]) {
      const dx = ends[o - 3] - ends[o - 6], dy = ends[o - 2] - ends[o - 5], dz = ends[o - 1] - ends[o - 4]
      info[i] = info[i - 3] + Math.sqrt(dx * dx + dy * dy + dz * dz)
      info[i + 1] = 0
      info[i - 1] = 0
    } else {
      info[i] = 0
      info[i + 1] = 1
    }
    info[i + 2] = 1
  }
  const all = !c && into.colored
  if (all) colors.fill(1)
  into.colored = !!c
  return all ? 2 : changed ? 1 : 0
}

/**
 * Whether a geometry's buffers hold every vertex it draws now - one drawn without an index (a
 * particle emitter filling up) may have had only its first few sent.
 * @param {MeshBuffers} entry @param {Geometry} geometry
 */
const sentEnough = (entry, geometry) => !!geometry.indices || (entry.filledTo ?? Infinity) >= geometry.drawnVertices

/**
 * An instanced mesh as its buffers read it: its two arrays, how many of them it draws, and a version
 * of all of it, of its transforms and of its colours.
 * @typedef {{ instanceMatrices: Float32Array, instanceColors: Float32Array | null, version: number, matrixVersion: number, colorVersion: number, count: number, mirroring: 0 | 1 | 2 }} Instances
 */

/**
 * Whether an instanced mesh's buffers hold its instances as they are: nothing changed since, and no
 * more of them drawn than were sent (a refill sends the instances drawn, not all there is room for).
 * @param {MeshBuffers} entry @param {{ version: number, count: number }} instances
 */
const instancesSent = (entry, instances) => entry.instanceVersion === instances.version && (entry.instancesSent ?? Infinity) >= instances.count

/**
 * The sizes of everything uploaded - equal layouts can reuse the same buffers.
 * @param {Geometry} g
 * @param {{ instanceMatrices: Float32Array, instanceColors: Float32Array | null } | null} instances
 * @param {boolean} withNormals
 */
function layoutOf(g, instances, withNormals, withTangents) {
  return [g.positions.length, withNormals, g.uvs?.length, g.uvs2?.length, g.colors?.length, g.indices?.length,
    instances?.instanceMatrices.length, instances?.instanceColors?.length, withTangents, !!g.deform?.joints].join()
}

/**
 * Texels a vertex takes in a geometry's morph texture: its position's offset, and its normal's when
 * any target has normals.
 * @param {Geometry} geometry @returns {number}
 */
export function morphStride(geometry) {
  return geometry.deform?.targets.some((t) => t.normals) ? 2 : 1
}

/** Read exactly, texel by texel: float textures can't be filtered everywhere. @param {WebGL2RenderingContext} gl */
function floatParameters(gl) {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
}

/**
 * Per-vertex tangents along the UVs' u, with the way v runs in w (Lengyel's method): smooth where
 * the normals are. Without UVs, around the mesh's up axis.
 * @param {Geometry} g
 * @returns {Float32Array}
 */
export function tangentsOf(g) {
  const p = g.positions, n = g.normals, uv = g.uvs, count = p.length / 3
  const out = new Float32Array(count * 4)
  const t = new Float32Array(count * 3), b = new Float32Array(count * 3)
  if (uv) {
    const idx = g.indices, triangles = (idx ? idx.length : count) / 3
    for (let k = 0; k < triangles; k++) {
      const i0 = idx ? idx[k * 3] : k * 3, i1 = idx ? idx[k * 3 + 1] : k * 3 + 1, i2 = idx ? idx[k * 3 + 2] : k * 3 + 2
      const e1x = p[i1 * 3] - p[i0 * 3], e1y = p[i1 * 3 + 1] - p[i0 * 3 + 1], e1z = p[i1 * 3 + 2] - p[i0 * 3 + 2]
      const e2x = p[i2 * 3] - p[i0 * 3], e2y = p[i2 * 3 + 1] - p[i0 * 3 + 1], e2z = p[i2 * 3 + 2] - p[i0 * 3 + 2]
      const du1 = uv[i1 * 2] - uv[i0 * 2], dv1 = uv[i1 * 2 + 1] - uv[i0 * 2 + 1]
      const du2 = uv[i2 * 2] - uv[i0 * 2], dv2 = uv[i2 * 2 + 1] - uv[i0 * 2 + 1]
      const det = du1 * dv2 - du2 * dv1
      if (Math.abs(det) < 1e-12) continue
      const r = 1 / det
      const tx = (e1x * dv2 - e2x * dv1) * r, ty = (e1y * dv2 - e2y * dv1) * r, tz = (e1z * dv2 - e2z * dv1) * r
      const bx = (e2x * du1 - e1x * du2) * r, by = (e2y * du1 - e1y * du2) * r, bz = (e2z * du1 - e1z * du2) * r
      for (const i of [i0, i1, i2]) {
        t[i * 3] += tx; t[i * 3 + 1] += ty; t[i * 3 + 2] += tz
        b[i * 3] += bx; b[i * 3 + 1] += by; b[i * 3 + 2] += bz
      }
    }
  }
  for (let i = 0; i < count; i++) {
    const nx = n[i * 3], ny = n[i * 3 + 1], nz = n[i * 3 + 2]
    let tx = t[i * 3], ty = t[i * 3 + 1], tz = t[i * 3 + 2]
    // onto the surface, square to the normal
    const d = nx * tx + ny * ty + nz * tz
    tx -= nx * d; ty -= ny * d; tz -= nz * d
    let len = Math.hypot(tx, ty, tz)
    if (len < 1e-9) {
      // no UVs here: around the up axis, or the x axis for a surface facing up or down
      if (Math.abs(ny) < 0.999) { tx = nz; ty = 0; tz = -nx } else { tx = 1; ty = 0; tz = 0 }
      const e = nx * tx + ny * ty + nz * tz
      tx -= nx * e; ty -= ny * e; tz -= nz * e
      len = Math.hypot(tx, ty, tz) || 1
    }
    out[i * 4] = tx / len; out[i * 4 + 1] = ty / len; out[i * 4 + 2] = tz / len
    // which way v runs against n x t: mirrored UVs turn the other way
    const cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx
    out[i * 4 + 3] = cx * b[i * 3] + cy * b[i * 3 + 1] + cz * b[i * 3 + 2] < 0 ? -1 : 1
  }
  return out
}

const UV_MATRIX = new Float32Array(9)

/**
 * A map's UV transform as a 3x3 (column-major): repeat, then rotation about its centre, then offset -
 * glTF's KHR_texture_transform order, turning the way three.js and glTF viewers do. Written into one
 * shared array, so set it as a uniform straight away.
 * @param {{ repeat: number[], offset: number[], rotation: number, center: number[] }} t
 * @returns {Float32Array}
 */
export function uvMatrix(t) {
  const c = Math.cos(t.rotation), s = Math.sin(t.rotation)
  const [sx, sy] = t.repeat, [cx, cy] = t.center
  const m = UV_MATRIX
  m[0] = c * sx; m[1] = -s * sx; m[2] = 0
  m[3] = s * sy; m[4] = c * sy; m[5] = 0
  m[6] = cx - c * cx - s * cy + t.offset[0]; m[7] = cy + s * cx - c * cy + t.offset[1]; m[8] = 1
  // a render texture's first row is its picture's bottom: v turned over, so it reads as an image does
  if (/** @type {any} */ (t).isRenderTexture) {
    m[1] = -m[1]
    m[4] = -m[4]
    m[7] = 1 - m[7]
  }
  return m
}

// a quad as a triangle strip of [along, across] corners, shared by every Lines draw
const LINE_CORNERS = new Float32Array([0, -1, 0, 1, 1, -1, 1, 1])
// a point drawn as a square: position, colour, size, opacity, angle and index, as [location, floats,
// offset in floats]
const SPRITE_LAYOUT = [[ATTRIBUTES.position, 3, 0], [ATTRIBUTES.color, 3, 3], [ATTRIBUTES.pointSize, 1, 6],
  [ATTRIBUTES.pointOpacity, 1, 7], [ATTRIBUTES.pointAngle, 1, 8], [ATTRIBUTES.pointIndex, 1, 9]]
const SPRITE_STRIDE = 10

export class Resources {
  /** @type {WebGL2RenderingContext} */ gl
  // one cache per way of drawing, since one geometry can be drawn as triangles, points and lines
  /** How many times the context has been lost and everything forgotten (reset). */ #lost = 0
  /** @type {WeakMap<object, MeshBuffers>} */ #triangles = new WeakMap()
  /** @type {WeakMap<object, MeshBuffers>} */ #points = new WeakMap()
  /** @type {WeakMap<object, MeshBuffers>} */ #lines = new WeakMap()
  /** Points drawn as squares: an instance a point. @type {WeakMap<object, MeshBuffers & { capacity: number, sorted: boolean, data: Float32Array, view: Float64Array, scratch: SortScratch | null }>} */ #sprites = new WeakMap()
  /** The GPU copy of each texture. @type {WeakMap<Texture, TextureEntry>} */ #textures = new WeakMap()
  /** Each render texture's targets. @type {WeakMap<RenderTexture, RenderTargets>} */ #renderTargets = new WeakMap()
  /** Each skin's joint matrices on the GPU, and the version sent. @type {WeakMap<object, { texture: WebGLTexture, version: number, rows: number }>} */ #joints = new WeakMap()
  /** Each geometry's morph targets on the GPU. @type {WeakMap<object, WebGLTexture>} */ #morphs = new WeakMap()
  /** The many small lights' texture, and how many rows it was made with. @type {{ texture: WebGLTexture, rows: number } | null} */ #lights = null
  /** @type {WebGLTexture | null} */ #white = null
  /** @type {WebGLBuffer | null} */ #corners = null
  /** Counts for renderer.info. */
  counts = { geometries: 0, textures: 0 }
  /** The renderer drawing right now - what it touches is marked as used by it. @type {object | null} */
  owner = null
  // which renderers have drawn each geometry, instanced mesh and texture (a shared context frees
  // one only when no renderer still draws it)
  /** @type {WeakMap<object, Set<object>>} */ #usedBy = new WeakMap()

  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl
    /** The context's bound vertex array: binds go through it, so a run of one shape binds it once. */
    this.bound = boundOf(gl)
  }

  /** @type {{ ext: any, max: number } | null | undefined} */
  #aniso

  /** The anisotropic filtering extension and its limit, or null where there is none. */
  #anisotropic() {
    if (this.#aniso !== undefined) return this.#aniso
    const ext = this.gl.getExtension('EXT_texture_filter_anisotropic')
    this.#aniso = ext ? { ext, max: this.gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1 } : null
    return this.#aniso
  }

  /**
   * Vertex array for a mesh or points: the geometry's attributes, plus per-instance matrices and
   * colours when `instances` is given. Instanced meshes get their own vertex array, keyed by the node.
   * @param {Geometry} geometry
   * @param {Instances | null} instances
   * @param {boolean} withNormals
   * @param {boolean} [withTangents] add tangents, for brushed metal - kept once added
   * @returns {MeshBuffers}
   */
  mesh(geometry, instances, withNormals, withTangents = false) {
    // what nearly every call finds: the buffers as they were. Kept apart from the rest, whose closures
    // would cost this path a context object at every call
    const key = instances ?? geometry
    const entry = (withNormals ? this.#triangles : this.#points).get(key)
    if (entry && entry.geometry === geometry && entry.version === geometry.version && (!instances || instancesSent(entry, instances)) &&
      (entry.attributes?.tangent ? withNormals : !(withNormals && withTangents)) && sentEnough(entry, geometry)) {
      this.#mark(key)
      return entry
    }
    return this.#meshChanged(geometry, instances, withNormals, withTangents)
  }

  /** mesh(), when the buffers are to be made, refilled or made again. @param {Geometry} geometry @param {any} instances @param {boolean} withNormals @param {boolean} withTangents @returns {MeshBuffers} */
  #meshChanged(geometry, instances, withNormals, withTangents) {
    const key = instances ?? geometry
    this.#mark(key)
    const cache = withNormals ? this.#triangles : this.#points
    let entry = cache.get(key)
    // instanced buffers are kept by the node, so check it still has the same geometry
    const same = entry?.geometry === geometry
    withTangents = withNormals && (withTangents || (same && !!entry?.attributes?.tangent))
    if (entry && same && entry.version === geometry.version && (!instances || instancesSent(entry, instances)) &&
      withTangents === !!entry.attributes?.tangent && sentEnough(entry, geometry)) return entry
    const layout = layoutOf(geometry, instances, withNormals, withTangents)
    if (entry && same && entry.layout === layout) {
      // the data changed but kept its shape (moving vertices, particles, instances): refill in place
      const changed = entry.version !== geometry.version
      if (changed || !sentEnough(entry, geometry)) {
        const a = /** @type {Record<string, WebGLBuffer>} */ (entry.attributes)
        const filled = /** @type {Record<string, number>} */ (entry.filled)
        // Just what changed: the arrays the changer named, when this is the very next version (a
        // particle step names its positions, not its unchanging colours) - and, drawn without an
        // index, just the vertices drawn: a part-full emitter sends its live particles, not its all.
        // An array sent short of what is drawn now is sent again, changed or not.
        const only = entry.version === geometry.version - 1 ? geometry.changedOnly : null
        const n = geometry.indices ? geometry.vertexCount : geometry.drawnVertices
        const fill = (/** @type {string} */ name, /** @type {string} */ array, /** @type {number} */ size) => {
          const data = /** @type {Float32Array | null} */ (/** @type {any} */ (geometry)[array])
          if (!data || (filled[name] >= n && (!changed || (only && !only.includes(array))))) return
          this.#refill(a[name], data, n * size)
          filled[name] = n
        }
        fill('position', 'positions', 3)
        if (withNormals) fill('normal', 'normals', 3)
        if (geometry.uvs) fill('uv', 'uvs', 2)
        if (geometry.uvs2) fill('uv2', 'uvs2', 2)
        if (geometry.colors) fill('color', 'colors', 3)
        entry.filledTo = Math.min(...Object.values(filled))
        if (withTangents && changed) this.#refill(a.tangent, tangentsOf(geometry))
        if (geometry.indices && changed) {
          // the element binding belongs to the vertex array, so bind that first
          this.bound.bindVertexArray(entry.vao)
          this.gl.bufferSubData(this.gl.ELEMENT_ARRAY_BUFFER, 0, geometry.indices)
          this.bound.bindVertexArray(null)
        }
        entry.version = geometry.version
      }
      if (instances && !instancesSent(entry, instances)) {
        // Each buffer for its own change - a colour set (a hover, a selection) sends no transforms,
        // 64 bytes an instance to its 12 - and the instances drawn, not all there is room for: a
        // chart's marks keep room to grow into. More drawn than were sent: both, to there.
        const n = instances.count, short = (entry.instancesSent ?? Infinity) < n
        if (short || entry.matrixVersion !== instances.matrixVersion) this.#refill(entry.matrixBuffer, instances.instanceMatrices, n * 16)
        if (instances.instanceColors && (short || entry.colorVersion !== instances.colorVersion)) this.#refill(entry.colorBuffer, instances.instanceColors, n * 3)
        entry.instanceVersion = instances.version
        entry.matrixVersion = instances.matrixVersion
        entry.colorVersion = instances.colorVersion
        // the buffer not sent holds more than this, as it was: of no use beyond what the other holds
        entry.instancesSent = n
      }
      return entry
    }
    if (entry) {
      this.#free(entry)
      // given another geometry: the old one is no longer held here, and the new one is watched
      if (!same) {
        this.counts.geometries--
        this.#watch(geometry, key, cache)
      }
    } else this.#watch(geometry, key, cache)

    const gl = this.gl
    const vao = /** @type {WebGLVertexArrayObject} */ (gl.createVertexArray())
    this.bound.bindVertexArray(vao)
    /** @type {WebGLBuffer[]} */
    const buffers = []
    const attribute = (location, data, size, divisor = 0) => {
      const buffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
      gl.enableVertexAttribArray(location)
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0)
      if (divisor) gl.vertexAttribDivisor(location, divisor)
      buffers.push(buffer)
      return buffer
    }
    /** @type {Record<string, WebGLBuffer>} */
    const attributes = {}
    attributes.position = attribute(ATTRIBUTES.position, geometry.positions, 3)
    if (withNormals) attributes.normal = attribute(ATTRIBUTES.normal, geometry.normals, 3)
    if (geometry.uvs) attributes.uv = attribute(ATTRIBUTES.uv, geometry.uvs, 2)
    else gl.vertexAttrib2f(ATTRIBUTES.uv, 0, 0)
    if (geometry.uvs2) attributes.uv2 = attribute(ATTRIBUTES.uv2, geometry.uvs2, 2)
    if (geometry.colors) attributes.color = attribute(ATTRIBUTES.color, geometry.colors, 3)
    else gl.vertexAttrib3f(ATTRIBUTES.color, 1, 1, 1)
    if (withTangents) attributes.tangent = attribute(ATTRIBUTES.tangent, tangentsOf(geometry), 4)
    // a skin's joints and weights, for triangles - points use these locations for their own arrays
    const skin = withNormals ? geometry.deform : null
    if (skin?.joints && skin.weights) {
      attributes.joints = attribute(ATTRIBUTES.joints, skin.joints, 4)
      attributes.weights = attribute(ATTRIBUTES.weights, skin.weights, 4)
    }

    let matrixBuffer = null, colorBuffer = null
    if (instances) {
      matrixBuffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
      gl.bindBuffer(gl.ARRAY_BUFFER, matrixBuffer)
      gl.bufferData(gl.ARRAY_BUFFER, instances.instanceMatrices, gl.STATIC_DRAW)
      for (let i = 0; i < 4; i++) {
        const location = ATTRIBUTES.instanceMatrix + i
        gl.enableVertexAttribArray(location)
        gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 64, i * 16)
        gl.vertexAttribDivisor(location, 1)
      }
      buffers.push(matrixBuffer)
      if (instances.instanceColors) colorBuffer = attribute(ATTRIBUTES.instanceColor, instances.instanceColors, 3, 1)
      else gl.vertexAttrib3f(ATTRIBUTES.instanceColor, 1, 1, 1)
    }

    let indexType = 0
    if (geometry.indices) {
      const buffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.STATIC_DRAW)
      buffers.push(buffer)
      indexType = geometry.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT
    }
    this.bound.bindVertexArray(null)

    // every array sent whole
    const filled = Object.fromEntries(Object.keys(attributes).filter((k) => k !== 'tangent' && k !== 'joints' && k !== 'weights').map((k) => [k, geometry.vertexCount]))
    entry = { vao, buffers, count: geometry.elementCount, indexType, geometry, version: geometry.version,
      instanceVersion: instances?.version ?? 0, matrixVersion: instances?.matrixVersion ?? 0, colorVersion: instances?.colorVersion ?? 0,
      instancesSent: instances ? instances.instanceMatrices.length / 16 : 0, matrixBuffer, colorBuffer, attributes, layout, filled, filledTo: geometry.vertexCount }
    cache.set(key, entry)
    return entry
  }

  /**
   * drawTriangles(), with front faces as the transforms wind them: a mirroring transform (negative
   * scale) - the node's, or an instance's own - turns the winding round. A mesh with some instances
   * mirrored and some not is drawn in two goes, each side with its own winding, the other side's
   * instances put out of sight by the vertex shader (uMirrorSide).
   * @param {{ set(name: string, value: any): void }} program the program in use
   * @param {Geometry} geometry @param {Instances | null} instances @param {Float32Array} worldMatrix
   * @param {(winding: number) => void} setFront how the caller sets frontFace (GLState or the context)
   * @param {boolean} [withTangents]
   * @returns {number} triangles drawn
   */
  drawWound(program, geometry, instances, worldMatrix, setFront, withTangents = false) {
    const gl = this.gl
    const flip = mat4.determinant(worldMatrix) < 0
    const mirroring = instances ? instances.mirroring : 0
    if (mirroring !== 2) {
      setFront(flip !== (mirroring === 1) ? gl.CW : gl.CCW)
      return this.drawTriangles(geometry, instances, withTangents)
    }
    program.set('uMirrorSide', 1)
    setFront(flip ? gl.CW : gl.CCW)
    const triangles = this.drawTriangles(geometry, instances, withTangents)
    program.set('uMirrorSide', -1)
    setFront(flip ? gl.CCW : gl.CW)
    this.drawTriangles(geometry, instances, withTangents)
    program.set('uMirrorSide', 0)
    return triangles
  }

  /**
   * Draw a mesh's triangles - instanced or not, indexed or not - with the program in use, as far as
   * its drawn count goes. Every pass that draws meshes draws them this way.
   * @param {Geometry} geometry @param {Instances | null} instances
   * @param {boolean} [withTangents] for brushed metal
   * @returns {number} triangles drawn
   */
  drawTriangles(geometry, instances, withTangents = false) {
    const gl = this.gl
    const buffers = this.mesh(geometry, instances, true, withTangents)
    this.bound.bindVertexArray(buffers.vao)
    const elements = geometry.drawnCount - geometry.drawnCount % 3
    const count = instances ? instances.count : 1
    if (buffers.indexType) {
      if (instances) gl.drawElementsInstanced(gl.TRIANGLES, elements, buffers.indexType, 0, count)
      else gl.drawElements(gl.TRIANGLES, elements, buffers.indexType, 0)
    } else if (instances) gl.drawArraysInstanced(gl.TRIANGLES, 0, elements, count)
    else gl.drawArrays(gl.TRIANGLES, 0, elements)
    this.bound.drawn.calls++
    this.bound.drawn.triangles += elements / 3 * count
    return elements / 3 * count
  }

  /**
   * Send an array into its buffer again, from the start - all of it, or its first `length` values.
   * @param {WebGLBuffer | null | undefined} buffer @param {Float32Array} data @param {number} [length]
   */
  #refill(buffer, data, length) {
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, /** @type {WebGLBuffer} */ (buffer))
    if (length === undefined || length >= data.length) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data)
    else if (length > 0) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, length)
  }

  /**
   * Vertex array for Lines: one instance per segment with its two endpoints (and colours) and where
   * it is along its chain, expanded to a screen-space quad - and arrowheads - in the vertex shader.
   * @param {Geometry} geometry
   * @returns {MeshBuffers}
   */
  lines(geometry) {
    this.#mark(geometry)
    const entry = this.#lines.get(geometry)
    // as they were, nearly every call: kept apart from the making, whose closure would cost this a
    // context object each time
    return entry && entry.version === geometry.version && (entry.filledTo ?? Infinity) >= (geometry.drawnCount >> 1) ? entry : this.#makeLines(geometry, entry)
  }

  /** lines(), when the segments are new or changed. @param {Geometry} geometry @param {MeshBuffers | undefined} entry @returns {MeshBuffers} */
  #makeLines(geometry, entry) {
    const gl = this.gl
    const segments = geometry.elementCount / 2
    const kept = entry?.segments
    if (entry && kept && entry.count === segments) {
      // as many segments as before - a line written in place, as a chart's is each frame of a tween:
      // the same buffers and arrays, filled again with the segments drawn, and one more (whether the
      // last of them runs on into it)
      const n = Math.min(segments, (geometry.drawnCount >> 1) + 1)
      const colors = writeSegments(geometry, kept, n)
      this.#refill(entry.buffers[0], kept.ends, n * 6)
      // colours as the buffer has them - a line that only moves, each frame of a tween: not sent
      if (colors === 2) {
        this.#refill(entry.buffers[1], kept.colors)
        kept.sent = segments
      } else if (colors === 1 || n > kept.sent) {
        this.#refill(entry.buffers[1], kept.colors, n * 6)
        kept.sent = Math.max(kept.sent, n)
      }
      this.#refill(entry.buffers[2], kept.info, n * 3)
      entry.version = geometry.version
      entry.filledTo = n
      return entry
    }
    if (entry) this.#free(entry)
    else this.#watch(geometry, geometry, this.#lines)

    const ends = new Float32Array(segments * 6)
    const colors = new Float32Array(segments * 6)
    const info = new Float32Array(segments * 3)
    /** @type {LineSegments} */
    const made = { ends, colors, info, colored: true, sent: segments }
    writeSegments(geometry, made, segments)

    const vao = /** @type {WebGLVertexArrayObject} */ (gl.createVertexArray())
    this.bound.bindVertexArray(vao)
    /** @type {WebGLBuffer[]} */
    const buffers = []
    const interleavedPair = (data, first, second) => {
      const buffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
      for (const [location, offset] of [[first, 0], [second, 12]]) {
        gl.enableVertexAttribArray(location)
        gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 24, offset)
        gl.vertexAttribDivisor(location, 1)
      }
      buffers.push(buffer)
    }
    interleavedPair(ends, ATTRIBUTES.segmentStart, ATTRIBUTES.segmentEnd)
    interleavedPair(colors, ATTRIBUTES.segmentColorStart, ATTRIBUTES.segmentColorEnd)
    const chains = /** @type {WebGLBuffer} */ (gl.createBuffer())
    gl.bindBuffer(gl.ARRAY_BUFFER, chains)
    gl.bufferData(gl.ARRAY_BUFFER, info, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(ATTRIBUTES.segmentInfo)
    gl.vertexAttribPointer(ATTRIBUTES.segmentInfo, 3, gl.FLOAT, false, 0, 0)
    gl.vertexAttribDivisor(ATTRIBUTES.segmentInfo, 1)
    buffers.push(chains)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#cornerBuffer())
    gl.enableVertexAttribArray(ATTRIBUTES.corner)
    gl.vertexAttribPointer(ATTRIBUTES.corner, 2, gl.FLOAT, false, 0, 0)
    this.bound.bindVertexArray(null)

    entry = { vao, buffers, count: segments, indexType: 0, geometry, version: geometry.version, instanceVersion: 0, filledTo: segments, segments: made }
    this.#lines.set(geometry, entry)
    return entry
  }

  /** What frees a texture's GL texture when it is disposed of. @param {Texture} texture */
  #freer(texture) {
    return () => this.#freeTexture(texture)
  }

  /**
   * The GL texture for a Texture - a 1x1 white placeholder until its image has loaded.
   * @param {Texture} texture
   * @returns {WebGLTexture}
   */
  texture(texture) {
    // a render texture is drawn on the GPU: what it was last drawn as (white before its first frame)
    if (/** @type {any} */ (texture).isRenderTexture) {
      this.#mark(texture)
      return this.#renderTargets.get(/** @type {RenderTexture} */ (texture))?.picture.texture ?? this.#whiteTexture()
    }
    if (!texture.image) return this.#whiteTexture()
    this.#mark(texture)
    const gl = this.gl
    let entry = this.#textures.get(texture)
    if (entry && entry.version === texture.version) return entry.texture
    // a video with no frame yet: what it showed before, or white - and try again next frame
    if (isVideo(texture.image) && /** @type {HTMLVideoElement} */ (texture.image).readyState < 2) return entry?.texture ?? this.#whiteTexture()
    if (!entry) {
      entry = { texture: /** @type {WebGLTexture} */ (gl.createTexture()), version: -1, width: 0, height: 0, internal: 0 }
      this.#textures.set(texture, entry)
      this.counts.textures++
      texture.onDispose(this.#freer(texture))
    }
    gl.activeTexture(gl.TEXTURE0 + UPLOAD_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, entry.texture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, texture.flipY)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    const image = texture.image
    const compressed = 'compressed' in image ? /** @type {CompressedImage} */ (image) : null
    if (compressed) {
      if (!this.#uploadCompressed(texture, entry, compressed)) return this.#whiteTexture()
    } else {
      this.#uploadPixels(texture, entry, image)
    }
    setWrap(gl, texture)
    const nearest = texture.filter === 'nearest'
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR)
    if (texture.mipmaps && (!compressed || compressed.levels.length > 1)) {
      if (!compressed) gl.generateMipmap(gl.TEXTURE_2D)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearest ? gl.NEAREST_MIPMAP_NEAREST : gl.LINEAR_MIPMAP_LINEAR)
      // anisotropic filtering keeps it sharp at glancing angles, up to the GPU's limit
      const aniso = this.#anisotropic()
      if (aniso && !nearest) gl.texParameterf(gl.TEXTURE_2D, aniso.ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(texture.anisotropy, aniso.max))
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearest ? gl.NEAREST : gl.LINEAR)
    }
    entry.version = texture.version
    return entry.texture
  }

  /**
   * A texture's pixels into its GL texture (bound): new storage when it is new or changed size or
   * kind, otherwise refilled - only the parts that changed, where the updates said.
   * @param {Texture} texture @param {TextureEntry} entry @param {TextureImage} image
   */
  #uploadPixels(texture, entry, image) {
    const gl = this.gl
    const data = 'data' in image ? /** @type {DataImage} */ (image) : null
    // raw pixels: bytes as usual, floats (HDR) as half floats, which filter everywhere; sRGB textures
    // are stored as sRGB so sampling returns linear values, filtered correctly
    const float = !!data && data.data instanceof Float32Array
    const internal = float ? gl.RGBA16F : texture.colorSpace === 'srgb' ? gl.SRGB8_ALPHA8 : gl.RGBA8
    const type = float ? gl.FLOAT : gl.UNSIGNED_BYTE
    const [width, height] = sizeOf(image)
    if (entry.version < 0 || entry.width !== width || entry.height !== height || entry.internal !== internal) {
      // new storage: the first upload, or the image changed size or kind. The mip level limit goes back
      // to its default, in case a compressed image (limited to its own levels) held this texture
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 1000)
      if (data) gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, gl.RGBA, type, data.data)
      else gl.texImage2D(gl.TEXTURE_2D, 0, internal, gl.RGBA, type, /** @type {TexImageSource} */ (image))
      Object.assign(entry, { width, height, internal })
    } else {
      // the same storage, refilled: just the parts that changed, when the updates since said - a
      // canvas drawn on a little at a time - or the whole image (a video's next frame). A flipped
      // image's rows run the other way, so it goes whole
      let regions = texture.flipY ? null : texture.changedSince(entry.version)
      if (regions && regions.length > MOST_REGIONS) regions = byCell(regions, width, height)
      for (const r of regions ?? [{ x: 0, y: 0, width, height }]) {
        // inside the image: a region over its edge is cut there, one off it sends nothing
        const x = Math.max(0, r.x), y = Math.max(0, r.y)
        const w = Math.min(width, r.x + r.width) - x, h = Math.min(height, r.y + r.height) - y
        if (!(w > 0 && h > 0)) continue
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x)
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y)
        if (data) gl.pixelStorei(gl.UNPACK_ROW_LENGTH, width)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, type, /** @type {any} */ (data ? data.data : image))
      }
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0)
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
    }
  }

  /**
   * A GPU-compressed image (a transcoded KTX2) into its GL texture (bound): each of its mip levels as
   * it is, in the format's sRGB form for a colour map. False where this context can't draw the
   * format - a context other than the one the transcode was chosen for.
   * @param {Texture} texture @param {TextureEntry} entry @param {CompressedImage} image
   * @returns {boolean}
   */
  #uploadCompressed(texture, entry, image) {
    const gl = this.gl
    const kind = COMPRESSED[image.compressed]
    const supported = kind.extensions.every((name) => gl.getExtension(name))
    if (!supported) {
      warnOnce(texture, `a compressed texture (${image.compressed}) this GPU can't draw - drawn white`)
      return false
    }
    const internal = texture.colorSpace === 'srgb' ? kind.srgb : kind.linear
    image.levels.forEach((level, i) => {
      gl.compressedTexImage2D(gl.TEXTURE_2D, i, internal, Math.max(1, image.width >> i), Math.max(1, image.height >> i), 0, level)
    })
    // only the levels it has: a file with fewer than a full chain is still complete
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, image.levels.length - 1)
    Object.assign(entry, { width: image.width, height: image.height, internal })
    return true
  }

  /**
   * A renderer is done with a scene: free the GPU copies of its geometry and textures that no
   * other renderer still draws.
   * @param {object} owner @param {Scene} scene
   */
  release(owner, scene) {
    /** @type {Set<object>} */
    const keys = new Set()
    const env = /** @type {any} */ (scene).environment, bg = /** @type {any} */ (scene).background
    if (env && typeof env === 'object') keys.add(env)
    if (bg && 'version' in bg) keys.add(bg)
    scene.traverse((n) => {
      const d = /** @type {any} */ (n)
      if (!d.isDrawable) return
      keys.add(d.geometry)
      if (isInstanced(d)) keys.add(d)
      for (const [, t] of d.material.allTextures) keys.add(t)
    })
    for (const key of keys) {
      const users = this.#usedBy.get(key)
      if (!users?.delete(owner) || users.size) continue
      this.#usedBy.delete(key)
      for (const cache of [this.#triangles, this.#points, this.#lines, this.#sprites]) {
        const entry = cache.get(key)
        if (!entry) continue
        this.#free(entry)
        cache.delete(key)
        this.counts.geometries--
      }
      this.#freeTexture(/** @type {Texture} */ (key))
    }
  }

  /** @param {object} key */
  #mark(key) {
    if (!this.owner) return
    let users = this.#usedBy.get(key)
    if (!users) this.#usedBy.set(key, users = new Set())
    users.add(this.owner)
  }

  /**
   * Vertex array for points drawn as squares: one instance a point - its position, colour, size,
   * opacity, angle and index - over the corner strip lines use. Given a model-view matrix, the points
   * go back to front (furthest first) - sorted again when the points or the matrix's depth row (all
   * the order depends on) changed; without one, in their own order; with undefined, in whatever order
   * they were last sent (picking, which reads each point's index and doesn't mind).
   * @param {Geometry} geometry @param {ArrayLike<number> | null} [modelView]
   * @returns {MeshBuffers}
   */
  sprites(geometry, modelView) {
    this.#mark(geometry)
    const gl = this.gl
    let entry = this.#sprites.get(geometry)
    const sorting = !!modelView
    // as they were: the same version, and as many drawn (drawCount can change without a new version)
    const same = entry && entry.version === geometry.version && entry.count === geometry.drawnVertices
    if (same && !sorting && (modelView === undefined || !entry.sorted)) return entry
    // sorted already, and nothing the order depends on has changed - a redraw with the camera still
    if (same && sorting && entry.sorted && sameDepthRow(entry.view, /** @type {ArrayLike<number>} */ (modelView))) return entry
    const n = geometry.drawnVertices, count = geometry.vertexCount
    if (!entry || entry.capacity < count) {
      if (entry) this.#free(entry)
      else this.#watch(geometry, geometry, this.#sprites)
      const vao = /** @type {WebGLVertexArrayObject} */ (gl.createVertexArray())
      this.bound.bindVertexArray(vao)
      const buffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, count * SPRITE_STRIDE * 4, gl.DYNAMIC_DRAW)
      for (const [location, size, offset] of SPRITE_LAYOUT) {
        gl.enableVertexAttribArray(location)
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, SPRITE_STRIDE * 4, offset * 4)
        gl.vertexAttribDivisor(location, 1)
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.#cornerBuffer())
      gl.enableVertexAttribArray(ATTRIBUTES.corner)
      gl.vertexAttribPointer(ATTRIBUTES.corner, 2, gl.FLOAT, false, 0, 0)
      this.bound.bindVertexArray(null)
      entry = { vao, buffers: [buffer], count: 0, indexType: 0, geometry, version: -1, instanceVersion: 0, capacity: count, sorted: false, data: new Float32Array(count * SPRITE_STRIDE), view: new Float64Array(4), scratch: null }
      this.#sprites.set(geometry, entry)
    }
    let order = null
    if (sorting) {
      const m = /** @type {ArrayLike<number>} */ (modelView)
      order = backToFront(geometry.positions, n, m, entry.scratch ??= sortScratch(entry.capacity))
      entry.view.set([m[2], m[6], m[10], m[14]])
    }
    const p = geometry.positions, c = geometry.colors, sizes = geometry.sizes, opacities = geometry.opacities, angles = geometry.angles
    const data = entry.data
    for (let j = 0; j < n; j++) {
      const i = order ? order[j] : j, o = j * SPRITE_STRIDE
      data[o] = p[i * 3]
      data[o + 1] = p[i * 3 + 1]
      data[o + 2] = p[i * 3 + 2]
      data[o + 3] = c ? c[i * 3] : 1
      data[o + 4] = c ? c[i * 3 + 1] : 1
      data[o + 5] = c ? c[i * 3 + 2] : 1
      data[o + 6] = sizes ? sizes[i] : 1
      data[o + 7] = opacities ? opacities[i] : 1
      data[o + 8] = angles ? angles[i] : 0
      data[o + 9] = i
    }
    // (none drawn: length 0 would send the whole array)
    if (n > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffers[0])
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * SPRITE_STRIDE)
    }
    Object.assign(entry, { count: n, version: geometry.version, sorted: sorting })
    return entry
  }

  /**
   * A render texture's targets at its size, made again when that changes: the texture materials
   * sample - sRGB, so it is drawn in linear light and read back as linear, with mip levels for
   * reading it smaller - and, multisampled, the buffer its frames are drawn into and resolved from.
   * @param {RenderTexture} rt @param {number} samples
   * @returns {RenderTargets}
   */
  renderTexture(rt, samples) {
    this.#mark(rt)
    const gl = this.gl
    const levels = rt.mipmaps ? Math.floor(Math.log2(Math.max(rt.width, rt.height))) + 1 : 1
    let entry = this.#renderTargets.get(rt)
    if (entry && (entry.width !== rt.width || entry.height !== rt.height || entry.samples !== samples || entry.levels !== levels)) {
      this.#freeRenderTexture(rt)
      entry = undefined
    }
    if (entry) return entry
    const { width, height } = rt
    const picture = makeTarget(gl, { width, height, color: gl.SRGB8_ALPHA8, depth: samples ? null : 'stencil', levels, filter: rt.filter })
    const draw = samples ? makeTarget(gl, { width, height, color: gl.SRGB8_ALPHA8, depth: 'stencil', samples }) : picture
    // its wrapping and its anisotropic filtering (sharp at glancing angles), set as an image's are
    gl.activeTexture(gl.TEXTURE0 + UPLOAD_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, picture.texture)
    setWrap(gl, rt)
    const aniso = this.#anisotropic()
    if (aniso && levels > 1 && rt.filter !== 'nearest') gl.texParameterf(gl.TEXTURE_2D, aniso.ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(rt.anisotropy, aniso.max))
    entry = { width, height, samples, levels, picture, draw }
    this.#renderTargets.set(rt, entry)
    this.counts.textures++
    rt.onDispose(() => this.#freeRenderTexture(rt))
    return entry
  }

  /** @param {RenderTexture} rt */
  #freeRenderTexture(rt) {
    const entry = this.#renderTargets.get(rt)
    if (!entry) return
    freeTarget(this.gl, entry.picture)
    if (entry.draw !== entry.picture) freeTarget(this.gl, entry.draw)
    this.#renderTargets.delete(rt)
    this.counts.textures--
  }

  #freeTexture(texture) {
    if (/** @type {any} */ (texture).isRenderTexture) return this.#freeRenderTexture(/** @type {RenderTexture} */ (texture))
    const entry = this.#textures.get(texture)
    if (!entry) return
    this.gl.deleteTexture(entry.texture)
    this.#textures.delete(texture)
    this.counts.textures--
  }

  /** Forget everything - after a lost context, when every GL object is already gone. */
  reset() {
    this.#lost++
    this.#triangles = new WeakMap()
    this.#points = new WeakMap()
    this.#lines = new WeakMap()
    this.#sprites = new WeakMap()
    this.#textures = new WeakMap()
    this.#renderTargets = new WeakMap()
    this.#joints = new WeakMap()
    this.#morphs = new WeakMap()
    this.#lights = null
    this.#usedBy = new WeakMap()
    this.#white = null
    this.#corners = null
    // extensions go with a lost context; the next texture asks for this one again
    this.#aniso = undefined
    this.counts = { geometries: 0, textures: 0 }
  }

  // free GL objects for a geometry when it is disposed
  /** @param {Geometry} geometry @param {object} key @param {WeakMap<object, MeshBuffers>} cache */
  #watch(geometry, key, cache) {
    this.counts.geometries++
    const made = this.#lost
    geometry.onDispose(() => {
      // made on a context lost since: its objects went with it, its cache and count with reset()
      if (made !== this.#lost) return
      const entry = cache.get(key)
      // gone, or the node has another geometry now
      if (!entry || entry.geometry !== geometry) return
      this.#free(entry)
      cache.delete(key)
      this.counts.geometries--
    })
  }

  /** @param {MeshBuffers} entry */
  #free(entry) {
    const gl = this.gl
    this.bound.forget(entry.vao)
    gl.deleteVertexArray(entry.vao)
    for (const b of entry.buffers) gl.deleteBuffer(b)
  }

  /**
   * A skin's joint matrices as a float texture - a row of four texels (a matrix's columns) a joint -
   * sent again only when the pose has changed.
   * @param {import('../scene/deform.js').Skin} skin
   * @returns {WebGLTexture}
   */
  jointTexture(skin) {
    const gl = this.gl, rows = skin.joints.length
    let entry = this.#joints.get(skin)
    if (entry && entry.version === skin.version && entry.rows === rows) return entry.texture
    if (!entry) {
      entry = { texture: /** @type {WebGLTexture} */ (gl.createTexture()), version: -1, rows: 0 }
      this.#joints.set(skin, entry)
    }
    gl.activeTexture(gl.TEXTURE0 + UPLOAD_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, entry.texture)
    if (entry.rows !== rows) {
      floatParameters(gl)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, rows, 0, gl.RGBA, gl.FLOAT, skin.matrices)
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, rows, gl.RGBA, gl.FLOAT, skin.matrices)
    entry.version = skin.version
    entry.rows = rows
    return entry.texture
  }

  /**
   * The many small lights (frame.js 'ranged') as a float texture, three texels a light and a row
   * each - sent again each frame they are drawn, as they move with what carries them.
   * @param {Float32Array} data 12 numbers a light @param {number} rows how many lights
   * @returns {WebGLTexture}
   */
  lightTexture(data, rows) {
    const gl = this.gl
    const entry = this.#lights ??= { texture: /** @type {WebGLTexture} */ (gl.createTexture()), rows: 0 }
    gl.activeTexture(gl.TEXTURE0 + UPLOAD_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, entry.texture)
    if (entry.rows !== rows) {
      floatParameters(gl)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 3, rows, 0, gl.RGBA, gl.FLOAT, data)
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 3, rows, gl.RGBA, gl.FLOAT, data)
    entry.rows = rows
    return entry.texture
  }

  /**
   * A geometry's morph targets as a float texture: target after target, vertex after vertex, the
   * position's offset then (when the targets have them) the normal's - rows as wide as the GPU
   * allows. Sent once; freed with the geometry.
   * @param {Geometry} geometry
   * @returns {WebGLTexture}
   */
  morphTexture(geometry) {
    return this.#morphs.get(geometry) ?? this.#makeMorphTexture(geometry)
  }

  /** morphTexture(), the first time. @param {Geometry} geometry @returns {WebGLTexture} */
  #makeMorphTexture(geometry) {
    const gl = this.gl
    const targets = /** @type {import('../scene/deform.js').Deform} */ (geometry.deform).targets
    const stride = morphStride(geometry), n = geometry.vertexCount
    const texels = targets.length * n * stride
    const width = Math.max(1, Math.min(texels, 4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096)), height = Math.ceil(texels / width)
    const data = new Float32Array(width * height * 4)
    targets.forEach((t, ti) => {
      for (let v = 0; v < n; v++) {
        const at = ((ti * n + v) * stride) * 4
        data[at] = t.positions[v * 3]
        data[at + 1] = t.positions[v * 3 + 1]
        data[at + 2] = t.positions[v * 3 + 2]
        if (stride > 1 && t.normals) {
          data[at + 4] = t.normals[v * 3]
          data[at + 5] = t.normals[v * 3 + 1]
          data[at + 6] = t.normals[v * 3 + 2]
        }
      }
    })
    const texture = /** @type {WebGLTexture} */ (gl.createTexture())
    gl.activeTexture(gl.TEXTURE0 + UPLOAD_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    floatParameters(gl)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data)
    this.#morphs.set(geometry, texture)
    geometry.onDispose(() => {
      if (this.#morphs.get(geometry) !== texture) return
      gl.deleteTexture(texture)
      this.#morphs.delete(geometry)
    })
    return texture
  }

  #whiteTexture() {
    if (this.#white) return this.#white
    const gl = this.gl
    this.#white = /** @type {WebGLTexture} */ (gl.createTexture())
    gl.activeTexture(gl.TEXTURE0 + UPLOAD_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, this.#white)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]))
    return this.#white
  }

  #cornerBuffer() {
    if (this.#corners) return this.#corners
    const gl = this.gl
    this.#corners = /** @type {WebGLBuffer} */ (gl.createBuffer())
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#corners)
    gl.bufferData(gl.ARRAY_BUFFER, LINE_CORNERS, gl.STATIC_DRAW)
    return this.#corners
  }
}

/**
 * An image's size in pixels - a video's frames, an <img>'s own pixels rather than its size on the page.
 * @param {any} image @returns {[number, number]}
 */
function sizeOf(image) {
  if (isVideo(image)) return [image.videoWidth, image.videoHeight]
  if ('naturalWidth' in image) return [image.naturalWidth, image.naturalHeight]
  return [image.width, image.height]
}

/**
 * Many regions as a few: those whose middles fall in the same cell of a GRID x GRID split of the
 * image, as one rectangle round them.
 * @param {import('../material/Texture.js').TextureRegion[]} regions @param {number} width @param {number} height
 */
function byCell(regions, width, height) {
  /** @type {Map<number, number[]>} x0, y0, x1, y1 round each cell's regions */
  const cells = new Map()
  for (const r of regions) {
    const cx = Math.min(GRID - 1, Math.max(0, Math.floor((r.x + r.width / 2) / width * GRID)))
    const cy = Math.min(GRID - 1, Math.max(0, Math.floor((r.y + r.height / 2) / height * GRID)))
    const key = cy * GRID + cx, box = cells.get(key)
    if (!box) cells.set(key, [r.x, r.y, r.x + r.width, r.y + r.height])
    else {
      box[0] = Math.min(box[0], r.x)
      box[1] = Math.min(box[1], r.y)
      box[2] = Math.max(box[2], r.x + r.width)
      box[3] = Math.max(box[3], r.y + r.height)
    }
  }
  return [...cells.values()].map(([x0, y0, x1, y1]) => ({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }))
}

/** @typedef {{ depth: Float32Array, keys: Uint16Array, order: Uint32Array, spare: Uint32Array, counts: Uint32Array }} SortScratch */

/** Room to sort this many points, kept with them so a sort allocates nothing. @param {number} capacity @returns {SortScratch} */
function sortScratch(capacity) {
  return { depth: new Float32Array(capacity), keys: new Uint16Array(capacity), order: new Uint32Array(capacity), spare: new Uint32Array(capacity), counts: new Uint32Array(256) }
}

/** Whether the depth row last sorted by - a model-view matrix's z row, all the order depends on - is this one's. @param {Float64Array} row @param {ArrayLike<number>} m */
function sameDepthRow(row, m) {
  return row[0] === m[2] && row[1] === m[6] && row[2] === m[10] && row[3] === m[14]
}

/**
 * The first n points' order furthest from the camera first: by their depth in view, given the
 * model-view matrix. A radix sort on depth in 65,536 steps across the points' range - two passes of
 * a byte, linear in n, where a comparison sort is 20 times slower at 100k points. Points within a
 * step of each other keep their own order.
 * @param {Float32Array} p @param {number} n @param {ArrayLike<number>} m @param {SortScratch} scratch
 * @returns {Uint32Array}
 */
function backToFront(p, n, m, { depth, keys, order, spare, counts }) {
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < n; i++) {
    // view space z: more negative is further away
    const z = m[2] * p[i * 3] + m[6] * p[i * 3 + 1] + m[10] * p[i * 3 + 2] + m[14]
    depth[i] = z
    if (z < lo) lo = z
    if (z > hi) hi = z
  }
  const scale = hi > lo ? 65535 / (hi - lo) : 0
  for (let i = 0; i < n; i++) keys[i] = (depth[i] - lo) * scale
  // the low byte first, into spare; then the high byte, into order - each pass keeps the last's order
  counts.fill(0)
  for (let i = 0; i < n; i++) counts[keys[i] & 255]++
  for (let b = 0, at = 0; b < 256; b++) {
    const c = counts[b]
    counts[b] = at
    at += c
  }
  for (let i = 0; i < n; i++) spare[counts[keys[i] & 255]++] = i
  counts.fill(0)
  for (let i = 0; i < n; i++) counts[keys[i] >> 8]++
  for (let b = 0, at = 0; b < 256; b++) {
    const c = counts[b]
    counts[b] = at
    at += c
  }
  for (let j = 0; j < n; j++) {
    const i = spare[j]
    order[counts[keys[i] >> 8]++] = i
  }
  return order
}

/**
 * The bound texture's wrapping, each direction its own (glTF's samplers, a Texture's [u, v]).
 * @param {WebGL2RenderingContext} gl @param {{ wrap: import('../material/Texture.js').Wrap | [import('../material/Texture.js').Wrap, import('../material/Texture.js').Wrap] }} texture
 */
function setWrap(gl, texture) {
  const modes = { repeat: gl.REPEAT, clamp: gl.CLAMP_TO_EDGE, mirror: gl.MIRRORED_REPEAT }
  const [s, t] = wrapsOf(texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, modes[s])
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, modes[t])
}
