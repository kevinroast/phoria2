// OBJ: still everywhere - text, a line a statement. Positions (with colours where a tool adds
// them), uvs and normals; faces of any number of corners, lines and points; objects and groups
// as parts; usemtl switching materials from the .mtl files mtllib names - colours, roughness,
// opacity, glow and their maps, with the PBR extension's roughness and metalness where given.
import { Group } from '../scene/Node.js'
import { Lines, Mesh, Points } from '../scene/drawables.js'
import { Geometry } from '../geometry/Geometry.js'
import { triangulate } from '../geometry/triangulate.js'
import { Material } from '../material/Material.js'
import { Texture } from '../material/Texture.js'
import { warnOnce } from '../validate.js'
import { creaseGeometry } from './crease.js'
import { modelNamed, toScene } from './common.js'
import { Scan } from './scan.js'

/** @import { Settings } from './common.js' */
/** @import { Model } from '../gltf/Model.js' */
/** @import { MaterialOptions } from '../material/Material.js' */
/** @import { Node } from '../scene/Node.js' */

/**
 * The faces, lines and points of one object drawn in one material.
 * @typedef {{ object: string, material: string, corners: number[], lines: number[], points: number[] }} Part
 */

/**
 * A Model from an OBJ file's bytes: a part per object (or group) and material, its materials from
 * the .mtl files it names - fetched from `baseUrl`.
 * @param {Uint8Array} bytes @param {Settings} s @param {string} name
 * @returns {Promise<Model>}
 */
export async function parse(bytes, s, name) {
  const model = modelNamed(name)
  /** @type {number[]} */ const v = [], vt = [], vn = []
  /** @type {number[] | null} */ let colours = null
  /** @type {Map<string, Part>} */ const parts = new Map()
  /** @type {string[]} */ const libraries = []
  let object = name, material = ''
  /** @type {Part | null} */ let part = null
  const current = () => {
    if (part && part.object === object && part.material === material) return part
    const key = `${object}\u0000${material}`
    part = parts.get(key) ?? null
    if (!part) parts.set(key, part = { object, material, corners: [], lines: [], points: [] })
    return part
  }
  /** a corner's 'v/vt/vn' as indices from 0, -1 for one it doesn't give @param {string} word */
  const corner = (word, /** @type {number[]} */ out) => {
    const [a, b, c] = word.split('/')
    out.push(index(a, v.length / 3), b ? index(b, vt.length / 2) : -1, c ? index(c, vn.length / 3) : -1)
  }


  // The file is nearly all 'v', 'vt', 'vn' and 'f' lines of plain numbers. Those are read from the bytes
  // as they are; any other statement - and any of those with a comment, a continuation or anything
  // else out of the ordinary on it - is made a string of and read by statement(), as every line once was.
  const scan = new Scan(bytes), end = bytes.length
  /** @type {number[]} */ const read = [], poly = [], counts = [0, 0, 0]
  /** where the line that `from` is on ends @param {number} from */
  const lineEnd = (from) => {
    while (from < end && bytes[from] !== 10) from++
    return from
  }
  /** the line's text, without the line end @param {number} from @param {number} to */
  const lineText = (from, to) => scan.text(from, to > from && bytes[to - 1] === 13 ? to - 1 : to)

  /**
   * A statement read as text. @param {number} from its line's start @returns {number} the next line's
   */
  const statement = (from) => {
    let to = lineEnd(from)
    let line = lineText(from, to)
    // a statement carried on to the next line
    while (line.endsWith('\\') && to + 1 < end) {
      const next = to + 1
      to = lineEnd(next)
      line = line.slice(0, -1) + ' ' + lineText(next, to)
    }
    const hash = line.indexOf('#')
    if (hash >= 0) line = line.slice(0, hash)
    const w = line.trim().split(/\s+/)
    switch (w[0]) {
      case 'v':
        v.push(+w[1], +w[2], +w[3])
        // a colour after the position, from tools that add one (MeshLab, ZBrush)
        if (w.length >= 7) {
          colours ??= new Array(v.length - 3).fill(1)
          const top = +w[4] > 1 || +w[5] > 1 || +w[6] > 1 ? 255 : 1
          colours.push(+w[4] / top, +w[5] / top, +w[6] / top)
        } else colours?.push(1, 1, 1)
        break
      case 'vt': vt.push(+w[1], w.length > 2 ? +w[2] : 0); break
      case 'vn': vn.push(+w[1], +w[2], +w[3]); break
      case 'f': {
        /** @type {number[]} */ const poly = []
        for (let k = 1; k < w.length; k++) corner(w[k], poly)
        if (poly.length >= 9) fill(current().corners, poly, v)
        break
      }
      case 'l': {
        /** @type {number[]} */ const chain = []
        for (let k = 1; k < w.length; k++) chain.push(index(w[k].split('/')[0], v.length / 3))
        const target = current().lines
        for (let k = 1; k < chain.length; k++) target.push(chain[k - 1], chain[k])
        break
      }
      case 'p': for (let k = 1; k < w.length; k++) current().points.push(index(w[k].split('/')[0], v.length / 3)); break
      case 'o': object = w.slice(1).join(' ') || name; break
      case 'g': object = w.slice(1).join(' ') || name; break
      case 'usemtl': material = w.slice(1).join(' '); break
      case 'mtllib': libraries.push(line.trim().slice(7).trim()); break
      default: break
    }
    return to + 1
  }

  /**
   * The numbers on the rest of a line, into `read`. @param {number} i where they start
   * @returns {number} the next line's start, or -1 where the line has something else on it
   */
  const numbers = (i) => {
    read.length = 0
    for (;;) {
      while (i < end && (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 13)) i++
      if (i >= end) return end
      if (bytes[i] === 10) return i + 1
      scan.at = i
      const value = scan.number()
      if (value !== value) return -1
      read.push(value)
      i = scan.at
    }
  }

  /**
   * A face's corners - v, v/vt, v//vn or v/vt/vn, each index a whole number - made triangles of.
   * @param {number} i where they start @returns {number} the next line's start, or -1 as numbers() has it
   */
  const face = (i) => {
    poly.length = 0
    counts[0] = v.length / 3
    counts[1] = vt.length / 2
    counts[2] = vn.length / 3
    let next = end
    for (;;) {
      while (i < end && (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 13)) i++
      if (i >= end) break
      if (bytes[i] === 10) {
        next = i + 1
        break
      }
      for (let part = 0; part < 3; part++) {
        // an index: from 1, or negative from the end - from 0; none given is -1
        const negative = bytes[i] === 45
        if (negative) i++
        let n = 0, digits = 0
        for (let c = bytes[i]; i < end && c >= 48 && c <= 57; c = bytes[++i]) {
          n = n * 10 + (c - 48)
          digits++
        }
        if (digits) poly.push(negative ? counts[part] - n : n - 1)
        else if (negative || part === 0) return -1
        else poly.push(-1)
        if (part < 2 && bytes[i] === 47 && i < end) i++
        else {
          for (part++; part < 3; part++) poly.push(-1)
        }
      }
      // the corner must end there
      if (i < end && bytes[i] > 32) return -1
    }
    if (poly.length >= 9) fill(current().corners, poly, v)
    return next
  }

  for (let at = 0; at < end;) {
    let i = at
    while (i < end && (bytes[i] === 32 || bytes[i] === 9)) i++
    const c = bytes[i], c1 = bytes[i + 1], c2 = bytes[i + 2]
    let next = -1
    if (c === 118 && (c1 === 32 || c1 === 9)) {
      next = numbers(i + 1)
      if (next >= 0 && read.length >= 3) {
        v.push(read[0], read[1], read[2])
        // a colour after the position, from tools that add one (MeshLab, ZBrush)
        if (read.length >= 6) {
          colours ??= new Array(v.length - 3).fill(1)
          const top = read[3] > 1 || read[4] > 1 || read[5] > 1 ? 255 : 1
          colours.push(read[3] / top, read[4] / top, read[5] / top)
        } else colours?.push(1, 1, 1)
      } else next = -1
    } else if (c === 118 && c1 === 116 && (c2 === 32 || c2 === 9)) {
      next = numbers(i + 2)
      if (next >= 0 && read.length >= 1) vt.push(read[0], read.length > 1 ? read[1] : 0)
      else next = -1
    } else if (c === 118 && c1 === 110 && (c2 === 32 || c2 === 9)) {
      next = numbers(i + 2)
      if (next >= 0 && read.length >= 3) vn.push(read[0], read[1], read[2])
      else next = -1
    } else if (c === 102 && (c1 === 32 || c1 === 9)) next = face(i + 1)
    at = next < 0 ? statement(at) : next
  }

  const positions = Float32Array.from(v), normals = Float32Array.from(vn)
  toScene(positions, normals, s)
  const uvs = Float32Array.from(vt)
  const vertexColours = colours ? Float32Array.from(colours) : null
  const materials = await libraryMaterials(libraries, s, model)

  /** @type {Map<string, Node[]>} */
  const byObject = new Map()
  /** @type {Map<string, Material>} */
  const made = new Map()
  const materialFor = (/** @type {string} */ m) => {
    let out = made.get(m)
    if (!out) {
      const def = materials.get(m)
      if (m && !def && !s.materialGiven) warnOnce(model, `${s.owner}: no material '${m}' in ${libraries.length ? libraries.map((l) => `'${l}'`).join(', ') : 'the file (it names no .mtl)'} - drawn plain`)
      out = def && !s.materialGiven ? new Material({ ...def, vertexColors: !!vertexColours }) : vertexColours && !s.materialGiven
        ? new Material({ color: '#ffffff', roughness: 0.55, vertexColors: true })
        : s.material()
      made.set(m, out)
    }
    return out
  }
  for (const p of parts.values()) {
    /** @type {Node[]} */
    const drawn = byObject.get(p.object) ?? []
    if (p.corners.length) {
      drawn.push(new Mesh({ name: p.object, geometry: meshGeometry(p.corners, positions, uvs, normals, vertexColours, s), material: materialFor(p.material) }))
    }
    if (p.lines.length) {
      drawn.push(new Lines({ name: p.object, geometry: new Geometry({ positions: gather(positions, p.lines, 3), colors: vertexColours ? gather(vertexColours, p.lines, 3) : undefined }), material: lineMaterial(materials.get(p.material), !!vertexColours) }))
    }
    if (p.points.length) {
      drawn.push(new Points({ name: p.object, geometry: new Geometry({ positions: gather(positions, p.points, 3), colors: vertexColours ? gather(vertexColours, p.points, 3) : undefined }), material: lineMaterial(materials.get(p.material), !!vertexColours, true) }))
    }
    byObject.set(p.object, drawn)
  }
  for (const [objectName, drawn] of byObject) {
    if (drawn.length === 1) model.add(drawn[0])
    else if (drawn.length) {
      // an object in several materials: a group of its parts, each named for its material
      const group = new Group({ name: objectName })
      for (const node of drawn) {
        const m = /** @type {any} */ (node).material
        if (m?.name) node.name = m.name
        group.add(node)
      }
      model.add(group)
    }
  }
  if (!model.children.length) warnOnce(model, `${s.owner}: '${name}' has no faces, lines or points`)
  if (s.waitForTextures) {
    const textures = new Set()
    for (const m of made.values()) for (const [, t] of m.allTextures) textures.add(t)
    await Promise.all([...textures].map((t) => t.ready.catch((/** @type {Error} */ e) => warnOnce(model, `${s.owner}: ${e.message}`))))
  }
  return model
}

/** An OBJ index - from 1, or negative from the end - from 0. @param {string} word @param {number} count */
function index(word, count) {
  const i = parseInt(word, 10)
  return i < 0 ? count + i : i - 1
}

/**
 * A polygon's corners as triangles: a fan when it's convex (the usual case), else triangulated in the
 * plane it lies in.
 * @param {number[]} out @param {number[]} poly v, vt, vn per corner @param {number[]} v positions
 */
function fill(out, poly, v) {
  const n = poly.length / 3
  /** @param {number} k */
  const push = (k) => out.push(poly[k * 3], poly[k * 3 + 1], poly[k * 3 + 2])
  if (n === 3 || (n === 4 && convex(poly, v)) || (n > 4 && convex(poly, v))) {
    for (let k = 2; k < n; k++) {
      push(0)
      push(k - 1)
      push(k)
    }
    return
  }
  // projected onto the plane it is most nearly in, by its Newell normal
  const [nx, ny, nz] = newell(poly, v)
  const drop = Math.abs(nx) > Math.abs(ny) ? (Math.abs(nx) > Math.abs(nz) ? 0 : 2) : Math.abs(ny) > Math.abs(nz) ? 1 : 2
  const a = drop === 0 ? 1 : 0, b = drop === 2 ? 1 : 2
  /** @type {[number, number][]} */
  const flat = []
  for (let k = 0; k < n; k++) flat.push([v[poly[k * 3] * 3 + a], v[poly[k * 3] * 3 + b]])
  const tris = triangulate(flat)
  // triangulate() winds counter-clockwise in its plane: turned back where the face runs the other way
  const sign = [nx, ny, nz][drop] * (drop === 1 ? -1 : 1) < 0
  for (let t = 0; t < tris.length; t += 3) {
    push(tris[t])
    if (sign) {
      push(tris[t + 2])
      push(tris[t + 1])
    } else {
      push(tris[t + 1])
      push(tris[t + 2])
    }
  }
}

/** A polygon's Newell normal - its winding's normal, however bent it is. @param {number[]} poly @param {number[]} v */
function newell(poly, v) {
  const n = poly.length / 3
  let x = 0, y = 0, z = 0
  for (let k = 0; k < n; k++) {
    const p = poly[k * 3] * 3, q = poly[((k + 1) % n) * 3] * 3
    x += (v[p + 1] - v[q + 1]) * (v[p + 2] + v[q + 2])
    y += (v[p + 2] - v[q + 2]) * (v[p] + v[q])
    z += (v[p] - v[q]) * (v[p + 1] + v[q + 1])
  }
  return [x, y, z]
}

/** Every corner turns the same way about the polygon's normal. @param {number[]} poly @param {number[]} v */
function convex(poly, v) {
  const n = poly.length / 3
  const [nx, ny, nz] = newell(poly, v)
  for (let k = 0; k < n; k++) {
    const a = poly[k * 3] * 3, b = poly[((k + 1) % n) * 3] * 3, c = poly[((k + 2) % n) * 3] * 3
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2]
    const wx = v[c] - v[b], wy = v[c + 1] - v[b + 1], wz = v[c + 2] - v[b + 2]
    if ((uy * wz - uz * wy) * nx + (uz * wx - ux * wz) * ny + (ux * wy - uy * wx) * nz < 0) return false
  }
  return true
}

/**
 * A part's triangles as a Geometry: with the file's normals, its corners shared where they are the
 * same v/vt/vn; without them (or with some missing), corner by corner into crease normals.
 * @param {number[]} corners v, vt, vn per corner @param {Float32Array} positions @param {Float32Array} uvs
 * @param {Float32Array} normals @param {Float32Array | null} colours @param {Settings} s
 */
function meshGeometry(corners, positions, uvs, normals, colours, s) {
  const count = corners.length / 3
  let hasNormals = true, hasUvs = false
  for (let c = 0; c < count; c++) {
    if (corners[c * 3 + 2] < 0) hasNormals = false
    if (corners[c * 3 + 1] >= 0) hasUvs = true
  }
  /** the corner's uv, v turned to run down the image as phoria2's do @param {number} c @param {Float32Array} out @param {number} at */
  const uvInto = (c, out, at) => {
    const t = corners[c * 3 + 1]
    out[at] = t >= 0 ? uvs[t * 2] : 0
    out[at + 1] = t >= 0 ? 1 - uvs[t * 2 + 1] : 0
  }
  if (!hasNormals) {
    const soup = gather(positions, corners, 3, 3)
    const cornerUvs = hasUvs ? new Float32Array(count * 2) : null
    if (cornerUvs) for (let c = 0; c < count; c++) uvInto(c, cornerUvs, c * 2)
    return creaseGeometry(soup, s.crease, { colors: colours ? gather(colours, corners, 3, 3) : undefined, uvs: cornerUvs ?? undefined })
  }
  // Corners with the same v/vt/vn share a vertex. Found by hashing the three numbers (open addressing,
  // a table at most half full), each new one remembered by the corner that first had it.
  let size = 1024
  while (size < count * 2) size <<= 1
  const mask = size - 1, slots = new Int32Array(size).fill(-1)
  const first = new Uint32Array(count), indices = new Uint32Array(count)
  let unique = 0
  for (let c = 0; c < count; c++) {
    const a = corners[c * 3], b = corners[c * 3 + 1], d = corners[c * 3 + 2]
    let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(d, 83492791)) & mask
    for (;;) {
      const id = slots[h]
      if (id < 0) {
        slots[h] = unique
        first[unique] = c
        indices[c] = unique++
        break
      }
      const o = first[id] * 3
      if (corners[o] === a && corners[o + 1] === b && corners[o + 2] === d) {
        indices[c] = id
        break
      }
      h = (h + 1) & mask
    }
  }
  const p = new Float32Array(unique * 3), n = new Float32Array(unique * 3)
  const t = hasUvs ? new Float32Array(unique * 2) : null, col = colours ? new Float32Array(unique * 3) : null
  for (let i = 0, o = 0; i < unique; i++, o += 3) {
    const c = first[i], a = corners[c * 3] * 3, b = corners[c * 3 + 2] * 3
    p[o] = positions[a]
    p[o + 1] = positions[a + 1]
    p[o + 2] = positions[a + 2]
    n[o] = normals[b]
    n[o + 1] = normals[b + 1]
    n[o + 2] = normals[b + 2]
    if (col && colours) {
      col[o] = colours[a]
      col[o + 1] = colours[a + 1]
      col[o + 2] = colours[a + 2]
    }
    if (t) uvInto(c, t, i * 2)
  }
  return new Geometry({ positions: p, normals: n, uvs: t ?? undefined, colors: col ?? undefined, indices })
}

/**
 * Values picked out by index: `size` numbers each, from the index found every `stride` numbers.
 * @param {Float32Array} from @param {number[]} indices @param {number} size @param {number} [stride]
 */
function gather(from, indices, size, stride = 1) {
  const count = indices.length / stride
  const out = new Float32Array(count * size)
  for (let c = 0; c < count; c++) {
    const i = indices[c * stride]
    for (let k = 0; k < size; k++) out[c * size + k] = from[i * size + k]
  }
  return out
}

/** Lines and points in their material's colour. @param {MaterialOptions | undefined} def @param {boolean} vertexColors @param {boolean} [points] */
function lineMaterial(def, vertexColors, points = false) {
  return new Material({ color: def?.color ?? (vertexColors ? '#ffffff' : '#d4d6da'), vertexColors, ...(points ? { size: 3, sizeAttenuation: false } : {}) })
}

/**
 * The materials the .mtl files define, as Material options by name. A file that can't be fetched is
 * said once, and its materials drawn plain.
 * @param {string[]} libraries @param {Settings} s @param {Model} model
 * @returns {Promise<Map<string, MaterialOptions>>}
 */
async function libraryMaterials(libraries, s, model) {
  /** @type {Map<string, MaterialOptions>} */
  const out = new Map()
  /** @type {Map<string, Texture>} */
  const textures = new Map()
  for (const lib of libraries) {
    // baseUrl itself may be relative - to the page
    const base = new URL(s.baseUrl || '.', globalThis.location?.href || 'file:///')
    let url, text
    try {
      url = new URL(lib, base).href
      const response = await fetch(url)
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
      text = await response.text()
    } catch (e) {
      warnOnce(model, `${s.owner}: couldn't fetch its materials '${lib}' (${/** @type {Error} */ (e).message}) - drawn plain`)
      continue
    }
    const folder = url.slice(0, url.lastIndexOf('/') + 1)
    for (const [name, def] of parseMTL(text, folder, textures, s, model)) out.set(name, def)
  }
  return out
}

/** Data maps' slots - read as numbers, not colours. */
const DATA = new Set(['normalMap', 'bumpMap', 'roughnessMap', 'metalnessMap'])

/**
 * An .mtl file's materials, as Material options by name.
 * @param {string} text @param {string} folder where its maps load from @param {Map<string, Texture>} textures shared by file and options
 * @param {Settings} s @param {Model} model
 * @returns {Map<string, MaterialOptions>}
 */
export function parseMTL(text, folder, textures, s, model) {
  /** @type {Map<string, MaterialOptions>} */
  const out = new Map()
  /** @type {Record<string, any> | null} */
  let m = null
  /** @type {{ d?: number, Tr?: number, Ns?: number, Pr?: number, alpha?: string, map?: string }} */
  let raw = {}
  const finish = () => {
    if (!m) return
    const opacity = raw.d ?? (raw.Tr !== undefined ? 1 - raw.Tr : 1)
    if (opacity < 1) {
      m.opacity = Math.min(Math.max(opacity, 0), 1)
      m.transparent = true
    }
    // roughness: the PBR extension's, else from the shininess as Blender writes it - Ns = (1 - r)^2 x 1000
    if (raw.Pr !== undefined) m.roughness = clamp01(raw.Pr)
    else if (raw.Ns !== undefined) m.roughness = clamp01(1 - Math.sqrt(clamp01(raw.Ns / 1000)))
    // an alpha map that is the colour map's own alpha: cut out as the colour map's alpha is
    if (raw.alpha && raw.alpha === raw.map) m.transparent = true
    else if (raw.alpha) warnOnce(model, `${s.owner}: material '${m.name}' has an alpha map of its own ('${raw.alpha}'), which isn't used - put the alpha in its colour map's`)
    out.set(m.name, /** @type {MaterialOptions} */ (m))
  }
  for (let line of text.split(/\r?\n/)) {
    const hash = line.indexOf('#')
    if (hash >= 0) line = line.slice(0, hash)
    line = line.trim()
    if (!line) continue
    const key = line.split(/\s+/, 1)[0]
    const rest = line.slice(key.length).trim()
    const nums = rest.split(/\s+/).map(Number)
    if (key === 'newmtl') {
      finish()
      m = { name: rest }
      raw = {}
      continue
    }
    if (!m) continue
    switch (key) {
      case 'Kd': m.color = rgb(nums); break
      case 'Ke': if (nums.some((x) => x > 0)) m.emissive = rgb(nums); break
      case 'd': raw.d = nums[0]; break
      case 'Tr': raw.Tr = nums[0]; break
      case 'Ns': raw.Ns = nums[0]; break
      case 'Pr': raw.Pr = nums[0]; break
      case 'Pm': m.metalness = clamp01(nums[0]); break
      case 'map_Kd': raw.map = mapFile(rest); m.map = texture(rest, 'map'); break
      case 'map_d': raw.alpha = mapFile(rest); break
      case 'map_Ke': m.emissiveMap = texture(rest, 'emissiveMap'); if (!m.emissive) m.emissive = '#ffffff'; break
      case 'map_Pr': m.roughnessMap = texture(rest, 'roughnessMap'); if (raw.Pr === undefined) raw.Pr = 1; break
      case 'map_Pm': m.metalnessMap = texture(rest, 'metalnessMap'); if (m.metalness === undefined) m.metalness = 1; break
      case 'norm': m.normalMap = texture(rest, 'normalMap'); break
      case 'map_Bump': case 'map_bump': case 'bump': {
        // Blender writes its normal maps here; height maps come here too. Told apart by name
        const slot = /normal|nrm|_n\.|-n\./i.test(mapFile(rest)) ? 'normalMap' : 'bumpMap'
        m[slot] = texture(rest, slot)
        const bm = /-bm\s+(\S+)/.exec(rest)
        if (bm) m[slot === 'normalMap' ? 'normalScale' : 'bumpScale'] = Math.max(0, Number(bm[1]) || 0)
        break
      }
      default: break
    }
  }
  finish()
  return out

  /** A map statement's texture, shared with others of the same file and options. @param {string} statement @param {string} slot */
  function texture(statement, slot) {
    const file = mapFile(statement)
    const options = mapOptions(statement)
    const key = `${slot === 'map' || slot === 'emissiveMap' ? 'srgb' : 'linear'}|${file}|${JSON.stringify(options)}`
    let t = textures.get(key)
    if (!t) {
      t = new Texture({ url: new URL(file.replace(/\\/g, '/'), folder).href, colorSpace: DATA.has(slot) ? 'linear' : 'srgb', ...options })
      textures.set(key, t)
    }
    return t
  }
}

/** A map statement's file: what follows its options. @param {string} statement */
function mapFile(statement) {
  const w = statement.split(/\s+/)
  const ARGS = { '-s': 3, '-o': 3, '-t': 3, '-bm': 1, '-blendu': 1, '-blendv': 1, '-boost': 1, '-mm': 2, '-texres': 1, '-clamp': 1, '-cc': 1, '-imfchan': 1, '-type': 1 }
  let i = 0
  while (i < w.length && w[i].startsWith('-') && w[i] in ARGS) {
    const n = /** @type {Record<string, number>} */ (ARGS)[w[i]]
    i++
    // -s and -o take up to three numbers
    let k = 0
    while (k < n && i < w.length && (n === 1 || /^-?[\d.]+(e-?\d+)?$/i.test(w[i]))) {
      i++
      k++
    }
  }
  return w.slice(i).join(' ')
}

/** A map statement's options as a Texture's: -s repeat, -o offset, -clamp. @param {string} statement */
function mapOptions(statement) {
  /** @type {{ repeat?: number[], offset?: number[], wrap?: 'clamp' }} */
  const o = {}
  const s = /-s\s+(-?[\d.]+)(?:\s+(-?[\d.]+))?/.exec(statement)
  const off = /-o\s+(-?[\d.]+)(?:\s+(-?[\d.]+))?/.exec(statement)
  const su = s ? Number(s[1]) : 1, sv = s ? Number(s[2] ?? s[1]) : 1
  if (s) o.repeat = [su, sv]
  // OBJ's v runs up the image and phoria2's down: a v offset is measured from the other edge
  if (off || s) o.offset = [off ? Number(off[1]) : 0, 1 - sv - (off ? Number(off[2] ?? 0) : 0)]
  if (/-clamp\s+on/.test(statement)) o.wrap = 'clamp'
  return o
}

/** @param {number} x */
const clamp01 = (x) => Math.min(Math.max(Number.isFinite(x) ? x : 0, 0), 1)
/** An .mtl colour - three numbers, 0-1 (one is grey). @param {number[]} n @returns {number[]} */
const rgb = (n) => [clamp01(n[0]), clamp01(n[1] ?? n[0]), clamp01(n[2] ?? n[0])]
