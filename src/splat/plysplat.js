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
    const len = Math.hypot(qx, qy, qz, w) || 1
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
