// A splat .ply - what Gaussian splatting training writes: a vertex a splat, its properties x, y, z,
// f_dc_0-2 (the first harmonic), f_rest_* (the rest, all of red's, then green's, then blue's), opacity
// (before its sigmoid), scale_0-2 (logs) and rot_0-3 (w first). Binary, either byte order. y down and
// z forward, as COLMAP has it.
import { fail } from '../validate.js'
import { header } from '../models/plyheader.js'
import { SH_C0, shByte, shCoefficients, sigmoid, splatData } from './data.js'

/** @import { SplatData } from './data.js' */

const GET = {
  int8: 'getInt8', uint8: 'getUint8', int16: 'getInt16', uint16: 'getUint16', int32: 'getInt32', uint32: 'getUint32', float32: 'getFloat32', float64: 'getFloat64',
}
const SIZE = { int8: 1, uint8: 1, int16: 2, uint16: 2, int32: 4, uint32: 4, float32: 4, float64: 8 }
/** Does this machine keep its numbers as the files do - low byte first? (Every browser's does.) */
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1
/** Splats copied at a time, where the file's floats don't start on a 4-byte boundary. */
const CHUNK = 16384

/**
 * Is this PLY a splat file? Its vertices have all a splat needs - a colour, an opacity, a size and a
 * turn (one with only the colours stays a point cloud).
 * @param {Uint8Array} bytes @param {string} owner
 */
export function isSplatPLY(bytes, owner) {
  const vertex = header(bytes, owner).elements.find((e) => e.name === 'vertex')
  const names = new Set(vertex?.properties.map((p) => p.name))
  // (SuperSplat's compressed splats too: read() says they aren't read yet, rather than the mesh reader
  // saying there are no points)
  return ['f_dc_0', 'opacity', 'scale_0', 'rot_0'].every((n) => names.has(n)) || names.has('packed_position')
}

/**
 * @param {Uint8Array} bytes @param {string} owner @param {number} maxDegree the most harmonic bands to keep
 * @returns {SplatData}
 */
export function read(bytes, owner, maxDegree) {
  const { format, elements, bodyStart } = header(bytes, owner)
  if (format === 'ascii') fail(owner, "an ASCII splat .ply isn't read - splat files are binary; re-save it as binary_little_endian")
  const little = format === 'binary_little_endian'
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // the vertices' place in the file: after any elements before them (each of fixed size)
  let at = bodyStart
  /** @type {import('../models/plyheader.js').Element | null} */
  let vertex = null
  for (const e of elements) {
    if (e.properties.some((p) => p.count)) {
      if (e.name === 'vertex') fail(owner, 'its vertices have a list property - not a splat file')
      if (!vertex) fail(owner, `an element with lists ('${e.name}') comes before the splats`)
    }
    if (e.name === 'vertex') {
      vertex = e
      break
    }
    at += e.count * e.properties.reduce((s, p) => s + SIZE[/** @type {keyof typeof SIZE} */ (p.type)], 0)
  }
  if (!vertex) return fail(owner, 'the file has no vertices')
  if (vertex.properties.some((p) => p.name === 'packed_position')) {
    fail(owner, "this is a compressed splat .ply (SuperSplat's) - not read yet; export it as a plain .ply, .spz or .sog")
  }
  // each property's offset in a vertex
  /** @type {Record<string, { offset: number, get: string }>} */
  const props = {}
  let stride = 0
  for (const p of vertex.properties) {
    props[p.name] = { offset: stride, get: GET[/** @type {keyof typeof GET} */ (p.type)] }
    stride += SIZE[/** @type {keyof typeof SIZE} */ (p.type)]
  }
  for (const need of ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']) {
    if (!props[need]) fail(owner, `its vertices have no '${need}' - a splat .ply has x y z, f_dc_0-2, opacity, scale_0-2 and rot_0-3`)
  }
  const count = vertex.count
  if (at + count * stride > bytes.length) {
    fail(owner, `the file says it has ${count.toLocaleString('en')} splats but has room for ${Math.max(0, Math.floor((bytes.length - at) / stride)).toLocaleString('en')} - is it cut short?`)
  }
  // the harmonics it has: f_rest_ counts 3 x their coefficients
  let rest = 0
  while (props[`f_rest_${rest}`]) rest++
  const fileDegree = [0, 3, 8, 15].indexOf(rest / 3)
  const degree = Math.max(0, Math.min(maxDegree, fileDegree))
  const d = splatData(count, degree)
  const k = shCoefficients(degree), fileK = rest / 3
  // every value a little-endian float, as training writes them: read straight from the file's floats
  if (little && LITTLE_ENDIAN && vertex.properties.every((p) => p.type === 'float32')) return floats(d, bytes, at, stride / 4, props, k, fileK)
  // anything else, a value at a time
  /** @param {string} name */
  const reader = (name) => {
    const { offset, get } = props[name]
    const fn = /** @type {(o: number, little: boolean) => number} */ (/** @type {any} */ (view)[get]).bind(view)
    return (/** @type {number} */ i) => fn(at + i * stride + offset, little)
  }
  const [x, y, z, r, g, b, op, s0, s1, s2, q0, q1, q2, q3] = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'].map(reader)
  const restOf = Array.from({ length: degree ? fileK * 3 : 0 }, (_, c) => reader(`f_rest_${c}`))
  for (let i = 0; i < count; i++) {
    d.positions[i * 3] = x(i)
    d.positions[i * 3 + 1] = y(i)
    d.positions[i * 3 + 2] = z(i)
    d.colors[i * 3] = 0.5 + SH_C0 * r(i)
    d.colors[i * 3 + 1] = 0.5 + SH_C0 * g(i)
    d.colors[i * 3 + 2] = 0.5 + SH_C0 * b(i)
    d.opacities[i] = sigmoid(op(i))
    d.scales[i * 3] = Math.exp(s0(i))
    d.scales[i * 3 + 1] = Math.exp(s1(i))
    d.scales[i * 3 + 2] = Math.exp(s2(i))
    const w = q0(i), qx = q1(i), qy = q2(i), qz = q3(i)
    const len = Math.sqrt(qx * qx + qy * qy + qz * qz + w * w) || 1
    d.rotations[i * 4] = qx / len
    d.rotations[i * 4 + 1] = qy / len
    d.rotations[i * 4 + 2] = qz / len
    d.rotations[i * 4 + 3] = w / len
    if (d.sh) {
      // the file's channel by channel, kept a coefficient's r, g, b together
      for (let c = 0; c < k; c++) for (let ch = 0; ch < 3; ch++) d.sh[(i * k + c) * 3 + ch] = shByte(restOf[ch * fileK + c](i))
    }
  }
  return d
}

/**
 * A file whose every vertex property is a little-endian float - all that training writes - read as
 * floats: a view of the file where its splats start on a 4-byte boundary, else a chunk copied at a time.
 * @param {SplatData} d @param {Uint8Array} bytes @param {number} at where the splats start
 * @param {number} per floats a splat @param {Record<string, { offset: number }>} props
 * @param {number} k harmonic coefficients kept @param {number} fileK and in the file
 * @returns {SplatData}
 */
function floats(d, bytes, at, per, props, k, fileK) {
  const { count, positions, colors, opacities, scales, rotations, sh } = d
  const index = (/** @type {string} */ name) => props[name].offset / 4
  const x = index('x'), y = index('y'), z = index('z'), r = index('f_dc_0'), g = index('f_dc_1'), b = index('f_dc_2')
  const op = index('opacity'), s0 = index('scale_0'), s1 = index('scale_1'), s2 = index('scale_2')
  const q0 = index('rot_0'), q1 = index('rot_1'), q2 = index('rot_2'), q3 = index('rot_3')
  // each kept coefficient's r, g and b: the file has all of red's, then green's, then blue's
  const rest = new Int32Array(sh ? k * 3 : 0)
  for (let c = 0; c < k; c++) for (let ch = 0; ch < 3; ch++) rest[c * 3 + ch] = index(`f_rest_${ch * fileK + c}`)
  const kept = rest.length
  /** @param {Float32Array} f @param {number} from the first splat in f @param {number} n */
  const fill = (f, from, n) => {
    for (let j = 0, o = 0; j < n; j++, o += per) {
      const i = from + j, i3 = i * 3, i4 = i * 4
      positions[i3] = f[o + x]
      positions[i3 + 1] = f[o + y]
      positions[i3 + 2] = f[o + z]
      colors[i3] = 0.5 + SH_C0 * f[o + r]
      colors[i3 + 1] = 0.5 + SH_C0 * f[o + g]
      colors[i3 + 2] = 0.5 + SH_C0 * f[o + b]
      opacities[i] = 1 / (1 + Math.exp(-f[o + op]))
      scales[i3] = Math.exp(f[o + s0])
      scales[i3 + 1] = Math.exp(f[o + s1])
      scales[i3 + 2] = Math.exp(f[o + s2])
      const w = f[o + q0], qx = f[o + q1], qy = f[o + q2], qz = f[o + q3]
      const len = Math.sqrt(qx * qx + qy * qy + qz * qz + w * w) || 1
      rotations[i4] = qx / len
      rotations[i4 + 1] = qy / len
      rotations[i4 + 2] = qz / len
      rotations[i4 + 3] = w / len
      if (sh) {
        const base = i * kept
        for (let c = 0; c < kept; c++) {
          // shByte(), in place
          const v = Math.round(f[o + rest[c]] * 128) + 128
          sh[base + c] = v < 0 ? 0 : v > 255 ? 255 : v
        }
      }
    }
  }
  const start = bytes.byteOffset + at
  if (start % 4 === 0) {
    fill(new Float32Array(bytes.buffer, start, count * per), 0, count)
  } else {
    const scratch = new Float32Array(Math.min(CHUNK, count) * per), raw = new Uint8Array(scratch.buffer)
    for (let from = 0; from < count; from += CHUNK) {
      const n = Math.min(CHUNK, count - from)
      raw.set(bytes.subarray(at + from * per * 4, at + (from + n) * per * 4))
      fill(scratch, from, n)
    }
  }
  return d
}
