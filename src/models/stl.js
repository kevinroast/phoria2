// STL: triangles and nothing else - from every CAD package and 3D printer. Binary or ASCII, told
// apart by the file's size, as many binary files start 'solid' too. Some binary files colour their
// triangles in the two spare bytes each has (VisCAM / SolidView, and Materialise Magics with a
// COLOR= header): kept as vertex colours. No normals worth having - welded, with crease normals.
import { Mesh } from '../scene/drawables.js'
import { Material } from '../material/Material.js'
import { fail, warnOnce } from '../validate.js'
import { creaseGeometry } from './crease.js'
import { modelNamed, toScene } from './common.js'
import { Growing, Scan } from './scan.js'

/** @import { Settings } from './common.js' */
/** @import { Model } from '../gltf/Model.js' */

/**
 * A Model from an STL file's bytes: one mesh, or one per solid of an ASCII file.
 * @param {Uint8Array} bytes @param {Settings} s @param {string} name
 * @returns {Model}
 */
export function parse(bytes, s, name) {
  const model = modelNamed(name)
  const solids = isBinary(bytes, s.owner) ? [binary(bytes, s, model)] : ascii(bytes, s)
  if (!solids.some((solid) => solid.positions.length)) warnOnce(model, `${s.owner}: '${name}' has no triangles`)
  for (const solid of solids) {
    toScene(solid.positions, null, s)
    const geometry = creaseGeometry(solid.positions, s.crease, solid.colors ? { colors: solid.colors } : {})
    const material = solid.colors && !s.materialGiven
      ? new Material({ color: '#ffffff', roughness: 0.55, vertexColors: true })
      : s.material()
    model.add(new Mesh({ name: solid.name || name, geometry, material }))
  }
  return model
}

/**
 * Binary or ASCII: binary when the count in its header fits its size exactly - many binary files'
 * headers start 'solid' as ASCII ones do. A file a little longer than its count (some exporters pad)
 * is binary unless it reads as ASCII.
 * @param {Uint8Array} bytes @param {string} owner
 */
function isBinary(bytes, owner) {
  if (bytes.length >= 84) {
    const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true)
    const size = 84 + count * 50
    if (size === bytes.length) return true
    if (!looksAscii(bytes)) {
      if (size > bytes.length) {
        fail(owner, `the file says it has ${count} triangles but has room for ${Math.floor((bytes.length - 84) / 50)} - is it cut short?`)
      }
      return true
    }
    return false
  }
  if (looksAscii(bytes)) return false
  return fail(owner, `this isn't an STL file - too short for binary, and it doesn't start 'solid'`)
}

/** Starts 'solid' and has a 'facet' (or nothing) soon after: ASCII. @param {Uint8Array} bytes */
function looksAscii(bytes) {
  const head = new TextDecoder().decode(bytes.subarray(0, 1024))
  return /^\s*solid\b/.test(head) && (/\bfacet\b/.test(head) || /\bendsolid\b/.test(head) || bytes.length < 1024)
}

/**
 * @typedef {{ name: string, positions: Float32Array, colors: Float32Array | null }} Solid
 */

/**
 * A binary file's triangles, with their colours where it has them.
 * @param {Uint8Array} bytes @param {Settings} s @param {Model} model @returns {Solid}
 */
function binary(bytes, s, model) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = view.getUint32(80, true)
  const positions = new Float32Array(count * 9)
  const attributes = new Uint16Array(count)
  for (let t = 0, o = 84; t < count; t++, o += 50) {
    // the facet normal (12 bytes) is skipped: often zero or wrong, and worked out again anyway
    for (let k = 0; k < 9; k++) positions[t * 9 + k] = view.getFloat32(o + 12 + k * 4, true)
    attributes[t] = view.getUint16(o + 48, true)
  }
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, 80))
  const colors = colorsOf(attributes, header, bytes, s, model)
  return { name: header.match(/^solid\s+(\S[^\0]*?)\s*$/)?.[1] ?? '', positions, colors }
}

/**
 * Per-corner colours from the triangles' spare bytes: Materialise Magics (a COLOR= in the header gives
 * the default; bit 15 clear means the triangle has its own, red in the low bits) or VisCAM / SolidView
 * (bit 15 set means it has one, blue in the low bits). Null when the file has none - and when the
 * bytes don't look like colours (set on some triangles without the flag).
 * @param {Uint16Array} attributes @param {string} header @param {Uint8Array} bytes @param {Settings} s @param {Model} model
 * @returns {Float32Array | null}
 */
function colorsOf(attributes, header, bytes, s, model) {
  const count = attributes.length
  const magics = header.indexOf('COLOR=')
  let flagged = 0, stray = 0
  for (let t = 0; t < count; t++) {
    const a = attributes[t]
    if (a & 0x8000) flagged++
    else if (a) stray++
  }
  if (magics < 0 && (!flagged || stray)) {
    if (stray && flagged) warnOnce(model, `${s.owner}: the triangles' spare bytes don't read as colours - left plain`)
    return null
  }
  const colors = new Float32Array(count * 9)
  const base = magics >= 0 ? [...bytes.subarray(magics + 6, magics + 9)].map((b) => b / 255) : [1, 1, 1]
  for (let t = 0; t < count; t++) {
    const a = attributes[t]
    let r, g, b
    if (magics >= 0 ? a & 0x8000 : !(a & 0x8000)) {
      ;[r, g, b] = base
    } else {
      const low = (a & 31) / 31, mid = ((a >> 5) & 31) / 31, high = ((a >> 10) & 31) / 31
      if (magics >= 0) [r, g, b] = [low, mid, high]
      else [r, g, b] = [high, mid, low]
    }
    for (let k = 0; k < 3; k++) {
      colors[t * 9 + k * 3] = r
      colors[t * 9 + k * 3 + 1] = g
      colors[t * 9 + k * 3 + 2] = b
    }
  }
  return colors
}

/**
 * An ASCII file's solids, each with its name and triangles.
 * @param {Uint8Array} bytes @param {Settings} s @returns {Solid[]}
 */
function ascii(bytes, s) {
  const scan = new Scan(bytes), end = bytes.length
  /** @type {Solid[]} */
  const solids = []
  let values = new Growing(Float32Array)
  let name = ''
  const close = () => {
    if (values.length % 9) fail(s.owner, `solid '${name}' ends part way through a triangle - is the file cut short?`)
    solids.push({ name, positions: values.done(), colors: null })
    values = new Growing(Float32Array)
  }
  /** a letter, digit or underscore: what a keyword can't run straight on into @param {number} c */
  const wordy = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
  /** where the line that `from` is on ends @param {number} from */
  const lineEnd = (from) => {
    while (from < end && bytes[from] !== 10 && bytes[from] !== 13) from++
    return from
  }
  let open = false
  // A word at a time, from the bytes: 'vertex' and the three numbers after it; 'solid' and 'endsolid',
  // with the rest of their line (a name); all else - facet, normal, outer loop - passed over.
  while (scan.skip()) {
    const from = scan.at, c = bytes[from]
    if (c === 118 && scan.starts('vertex')) {
      scan.at = from + 6
      const data = values.room(3), o = values.length
      let k = 0
      for (; k < 3 && scan.skip(); k++) {
        const v = scan.number()
        if (!Number.isFinite(v)) {
          // said with the three words after it, as far as there are three
          scan.at = wordEnd(bytes, scan.at, end)
          for (k++; k < 3 && scan.skip(); k++) scan.at = wordEnd(bytes, scan.at, end)
          if (k === 3) fail(s.owner, `a vertex isn't three numbers: '${scan.text(from, scan.at)}'`)
          break
        }
        data[o + k] = v
      }
      if (k === 3) values.length = o + 3
    } else if (c === 115 && scan.starts('solid') && !wordy(bytes[from + 5] ?? 0)) {
      if (open) close()
      open = true
      scan.at = lineEnd(from + 5)
      name = scan.text(from + 5, scan.at).trim()
    } else if (c === 101 && scan.starts('endsolid') && !wordy(bytes[from + 8] ?? 0)) {
      if (open) close()
      open = false
      scan.at = lineEnd(from + 8)
    } else scan.at = wordEnd(bytes, from, end)
  }
  if (open || values.length) close()
  return solids
}

/** Where the word at `from` ends: the next space, tab or line end. @param {Uint8Array} bytes @param {number} from @param {number} end */
function wordEnd(bytes, from, end) {
  while (from < end && bytes[from] > 32) from++
  return from
}
