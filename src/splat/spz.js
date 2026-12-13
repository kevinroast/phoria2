// SPZ - Niantic's compressed splats (github.com/nianticlabs/spz, MIT), about a tenth of a .ply. Each
// attribute in a block of its own, quantised: centres as 24-bit fixed point (16-bit floats in v1),
// opacity and colour as bytes, radii as bytes of their logs, the turn as three bytes (v1-v2) or the
// smallest three of four in 32 bits (v3 on), harmonics as bytes. v1-v3 are one gzip; v4 an "NGSP" header
// and a zstd stream a block. Right, up, back - the scene's own axes.
import { fail } from '../validate.js'
import { SH_C0, shCoefficients, splatData } from './data.js'

/** @import { SplatData } from './data.js' */

const MAGIC = 0x5053474e
const COLOR_SCALE = 0.15
const FLAG_ANTIALIASED = 1

/**
 * @param {Uint8Array} bytes @param {string} owner @param {number} maxDegree the most harmonic bands to keep
 * @returns {Promise<SplatData>}
 */
export async function read(bytes, owner, maxDegree) {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    let inflated
    try {
      inflated = new Uint8Array(await new Response(new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (bytes)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
    } catch (e) {
      return fail(owner, `the .spz file couldn't be unzipped - is it cut short? (${/** @type {Error} */ (e).message})`)
    }
    return legacy(inflated, owner, maxDegree)
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 32 || view.getUint32(0, true) !== MAGIC) fail(owner, "this isn't an .spz file - it is neither gzip nor starts 'NGSP'")
  const version = view.getUint32(4, true)
  if (version !== 4) fail(owner, `an uncompressed .spz header says version ${version} - only version 4 is written that way`)
  const count = view.getUint32(8, true), degree = bytes[12], bits = bytes[13], flags = bytes[14], streams = bytes[15]
  const toc = view.getUint32(16, true)
  if (degree > 4) fail(owner, `its harmonics are degree ${degree} - SPZ goes up to 4`)
  if (streams < 5 || toc + streams * 16 > bytes.length) fail(owner, 'its table of streams runs past the end - is it cut short?')
  const { decompress } = await import('./zstd.js')
  /** @type {Uint8Array[]} */
  const blocks = []
  let at = toc + streams * 16
  for (let i = 0; i < streams; i++) {
    const size = Number(view.getBigUint64(toc + i * 16, true))
    if (at + size > bytes.length) fail(owner, 'a stream runs past the end of the file - is it cut short?')
    try {
      blocks.push(decompress(bytes.subarray(at, at + size)))
    } catch (e) {
      fail(owner, `a stream couldn't be unpacked (${/** @type {Error} */ (e).message})`)
    }
    at += size
  }
  return unpack({ count, degree, bits, flags, version, rotationBytes: 4, float16: false }, blocks, owner, maxDegree)
}

/** v1-v3: a 16-byte header and the blocks one after another. @param {Uint8Array} bytes @param {string} owner @param {number} maxDegree */
function legacy(bytes, owner, maxDegree) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 16 || view.getUint32(0, true) !== MAGIC) fail(owner, "the unzipped .spz doesn't start 'NGSP'")
  const version = view.getUint32(4, true)
  if (version < 1 || version > 3) fail(owner, `.spz version ${version} isn't one it knows - it reads 1 to 4`)
  const count = view.getUint32(8, true), degree = bytes[12], bits = bytes[13], flags = bytes[14]
  if (degree > 4) fail(owner, `its harmonics are degree ${degree} - SPZ goes up to 4`)
  const h = { count, degree, bits, flags, version, rotationBytes: version >= 3 ? 4 : 3, float16: version === 1 }
  const sizes = blockSizes(h)
  /** @type {Uint8Array[]} */
  const blocks = []
  let at = 16
  for (const size of sizes) {
    if (at + size > bytes.length) fail(owner, `it says it has ${count.toLocaleString('en')} splats but is too short for them - is it cut short?`)
    blocks.push(bytes.subarray(at, at + size))
    at += size
  }
  return unpack(h, blocks, owner, maxDegree)
}

/**
 * @typedef {object} Header
 * @property {number} count @property {number} degree @property {number} bits fractional bits of the centres
 * @property {number} flags @property {number} version @property {number} rotationBytes @property {boolean} float16
 */

/** Each block's length: centres, opacities, colours, radii, turns, harmonics. @param {Header} h */
function blockSizes(h) {
  const n = h.count
  return [n * (h.float16 ? 6 : 9), n, n * 3, n * 3, n * h.rotationBytes, ...(h.degree ? [n * [0, 3, 8, 15, 24][h.degree] * 3] : [])]
}

/** @param {Header} h @param {Uint8Array[]} blocks @param {string} owner @param {number} maxDegree @returns {SplatData} */
export function unpack(h, blocks, owner, maxDegree) {
  const sizes = blockSizes(h)
  for (let i = 0; i < sizes.length; i++) {
    if (!blocks[i] || blocks[i].length !== sizes[i]) fail(owner, `a block is ${blocks[i]?.length ?? 0} bytes where ${h.count.toLocaleString('en')} splats need ${sizes[i]} - is it cut short?`)
  }
  const [pos, alpha, color, scale, rot, shBlock] = blocks
  const { count } = h
  const degree = Math.min(maxDegree, h.degree, 3)
  const d = splatData(count, degree)
  d.antialiased = !!(h.flags & FLAG_ANTIALIASED)
  const { positions, colors, scales, opacities, rotations: q } = d
  const fixed = 1 / (1 << h.bits)
  if (h.float16) {
    const half = new Uint16Array(pos.buffer.slice(pos.byteOffset, pos.byteOffset + pos.byteLength))
    for (let i = 0; i < count * 3; i++) positions[i] = halfToFloat(half[i])
  } else {
    // 24 bits, the top one the sign
    for (let i = 0, o = 0; i < count * 3; i++, o += 3) positions[i] = (((pos[o] | (pos[o + 1] << 8) | (pos[o + 2] << 16)) << 8) >> 8) * fixed
  }
  // a byte's colour and radius, worked out once for each of the 256
  const colourOf = Float64Array.from({ length: 256 }, (_, b) => 0.5 + SH_C0 * ((b / 255 - 0.5) / COLOR_SCALE))
  const radiusOf = Float64Array.from({ length: 256 }, (_, b) => Math.exp(b / 16 - 10))
  for (let i = 0; i < count * 3; i++) {
    colors[i] = colourOf[color[i]]
    scales[i] = radiusOf[scale[i]]
  }
  // and a turn's 9 bits (v3 on)
  const part = h.rotationBytes === 3 ? null : Float64Array.from({ length: 512 }, (_, mag) => (Math.SQRT1_2 * mag) / 511)
  for (let i = 0; i < count; i++) {
    opacities[i] = alpha[i] / 255
    if (part === null) {
      const x = rot[i * 3] / 127.5 - 1, y = rot[i * 3 + 1] / 127.5 - 1, z = rot[i * 3 + 2] / 127.5 - 1
      q[i * 4] = x
      q[i * 4 + 1] = y
      q[i * 4 + 2] = z
      q[i * 4 + 3] = Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z))
    } else {
      // the largest component's index in the top two bits, then the other three - last first from
      // the bottom - each 9 bits of size and a sign
      let comp = (rot[i * 4] | (rot[i * 4 + 1] << 8) | (rot[i * 4 + 2] << 16) | (rot[i * 4 + 3] << 24)) >>> 0
      const largest = comp >>> 30
      let sum = 0
      for (let c = 3; c >= 0; c--) {
        if (c === largest) continue
        const v = part[comp & 0x1ff], negative = (comp >>> 9) & 1
        comp >>>= 10
        q[i * 4 + c] = negative ? -v : v
        sum += v * v
      }
      q[i * 4 + largest] = Math.sqrt(Math.max(0, 1 - sum))
    }
  }
  if (d.sh && shBlock) {
    const k = shCoefficients(degree), fileK = [0, 3, 8, 15, 24][h.degree]
    // kept as the bytes they are - the first k of each splat's
    if (k === fileK) d.sh.set(shBlock)
    else {
      // a byte at a time: quicker than a view made of each splat's, for runs this short
      const sh = d.sh, run = k * 3, fileRun = fileK * 3
      for (let i = 0, to = 0, from = 0; i < count; i++, from += fileRun) for (let b = 0; b < run; b++) sh[to++] = shBlock[from + b]
    }
  }
  return d
}

/** An IEEE half float's value. @param {number} h */
function halfToFloat(h) {
  const sign = h & 0x8000 ? -1 : 1, exp = (h >> 10) & 0x1f, frac = h & 0x3ff
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024)
  if (exp === 31) return frac ? NaN : sign * Infinity
  return sign * 2 ** (exp - 15) * (1 + frac / 1024)
}
