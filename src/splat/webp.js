// Lossless WebP (VP8L, RFC 9649) to RGBA bytes, exactly - for images that hold data rather than a
// picture, as a SOG capture's do, which a browser's own decoder may premultiply or colour-manage on
// the way. Lossy WebP isn't read: it can't hold data unchanged, and SOG doesn't use it.
//
// The pixels are prefix-coded (Huffman), with back-references to earlier pixels and a small cache of
// recent colours, then up to four transforms are undone: a predictor per block, a colour decorrelation
// per block, green added back to red and blue, and a palette.
import { fail } from '../validate.js'

// the 120 short distance codes, as (x, y) offsets from the pixel being decoded
// prettier-ignore
const DISTANCE_MAP = [
  0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3, -1, 3,
  3, 1, -3, 1, 2, 3, -2, 3, 3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1, 3, 3, -3, 3, 2, 4, -2, 4,
  4, 2, -4, 2, 0, 5, 3, 4, -3, 4, 4, 3, -4, 3, 5, 0, 1, 5, -1, 5, 5, 1, -5, 1, 2, 5, -2, 5, 5, 2, -5, 2,
  4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3, 0, 6, 6, 0, 1, 6, -1, 6, 6, 1, -6, 1, 2, 6, -2, 6, 6, 2, -6, 2,
  4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3, 0, 7, 7, 0, 1, 7, -1, 7, 5, 5, -5, 5, 7, 1, -7, 1,
  4, 6, -4, 6, 6, 4, -6, 4, 2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7, 7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5,
  8, 0, 4, 7, -4, 7, 7, 4, -7, 4, 8, 1, 8, 2, 6, 6, -6, 6, 8, 3, 5, 7, -5, 7, 7, 5, -7, 5, 8, 4, 6, 7,
  -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
]
const CODE_LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
const ROOT = 9 // bits looked up at once; longer codes go on to a second table
const ROOT_MASK = (1 << ROOT) - 1
const DAMAGED = 'the WebP image is damaged'
/** Does this machine keep a number's low byte first? (Every browser's does.) */
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

/**
 * A lossless WebP file's pixels.
 * @param {Uint8Array} bytes @param {string} owner
 * @returns {{ width: number, height: number, data: Uint8Array }} RGBA, a byte each, rows top down
 */
export function decodeWebP(bytes, owner) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (/** @type {number} */ at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])
  if (bytes.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') fail(owner, "an image isn't a WebP file")
  let at = 12
  while (at + 8 <= bytes.length && tag(at) !== 'VP8L') {
    if (tag(at) === 'VP8 ') fail(owner, "an image is lossy WebP, which can't hold data exactly - it needs saving as lossless")
    at += 8 + ((view.getUint32(at + 4, true) + 1) & ~1)
  }
  if (at + 13 > bytes.length || bytes[at + 8] !== 0x2f) fail(owner, `${DAMAGED} - it has no lossless image in it`)
  const head = view.getUint32(at + 9, true)
  if (head >>> 29 !== 0) fail(owner, `an image is a WebP lossless version ${head >>> 29}, which isn't known`)
  const width = (head & 0x3fff) + 1, height = ((head >>> 14) & 0x3fff) + 1
  const br = new Bits(bytes, at + 13, Math.min(bytes.length, at + 8 + view.getUint32(at + 4, true)), owner)
  const argb = image(br, width, height, true)
  if (br.overrun()) fail(owner, `${DAMAGED} - it is cut short`)
  if (LITTLE_ENDIAN) {
    // red and blue change places, in place: each pixel's own four bytes are then r, g, b, a
    for (let i = 0; i < argb.length; i++) {
      const p = argb[i]
      argb[i] = (p & 0xff00ff00) | ((p & 255) << 16) | ((p >>> 16) & 255)
    }
    return { width, height, data: new Uint8Array(argb.buffer, argb.byteOffset, width * height * 4) }
  }
  const data = new Uint8Array(width * height * 4)
  for (let i = 0, o = 0; i < argb.length; i++, o += 4) {
    const p = argb[i]
    data[o] = (p >>> 16) & 255
    data[o + 1] = (p >>> 8) & 255
    data[o + 2] = p & 255
    data[o + 3] = p >>> 24
  }
  return { width, height, data }
}

/** Reads bits from the lowest up, a byte at a time into a 32-bit window. */
class Bits {
  /** @param {Uint8Array} bytes @param {number} at @param {number} end @param {string} owner */
  constructor(bytes, at, end, owner) {
    this.bytes = bytes
    this.at = at
    this.end = end
    this.owner = owner
    this.v = 0
    this.n = 0
  }

  fill() {
    while (this.n <= 24) {
      const byte = this.at < this.end ? this.bytes[this.at] : 0
      this.at++
      this.v = (this.v | (byte << this.n)) >>> 0
      this.n += 8
    }
  }

  /** @param {number} k up to 24 */
  read(k) {
    if (this.n < k) this.fill()
    const r = this.v & ((1 << k) - 1)
    this.v >>>= k
    this.n -= k
    return r
  }

  /** Read past the end - the image is cut short. */
  overrun() {
    return this.at * 8 - this.n > this.end * 8
  }
}

/** @typedef {{ t: Int32Array | null, s: number }} Code a prefix code: a lookup table, or its one symbol */

/**
 * A prefix code from each symbol's code length: canonical codes, bit-reversed (they are read from the
 * lowest bit), in a table of ROOT bits, each entry (length << 16 | symbol), with second tables for codes
 * longer than ROOT. A code of one symbol takes no bits.
 * @param {Uint8Array} lengths @param {string} owner @returns {Code}
 */
function prefixCode(lengths, owner) {
  const counts = new Int32Array(16)
  let used = 0, only = 0
  for (let s = 0; s < lengths.length; s++) {
    if (lengths[s]) {
      counts[lengths[s]]++
      used++
      only = s
    }
  }
  if (used === 0) fail(owner, `${DAMAGED} - a prefix code has no symbols`)
  if (used === 1) return { t: null, s: only }
  let space = 0
  for (let l = 1; l < 16; l++) space += counts[l] << (15 - l)
  if (space !== 1 << 15) fail(owner, `${DAMAGED} - a prefix code is incomplete`)
  const next = new Int32Array(16)
  for (let l = 1, code = 0; l < 16; l++) {
    code = (code + counts[l - 1]) << 1
    next[l] = code
  }
  const reverse = (/** @type {number} */ c, /** @type {number} */ l) => {
    let r = 0
    for (let i = 0; i < l; i++, c >>= 1) r = (r << 1) | (c & 1)
    return r
  }
  // second tables: as many bits as the longest code under each first ROOT bits needs
  const codes = new Int32Array(lengths.length)
  const deeper = new Uint8Array(1 << ROOT)
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s]
    if (!l) continue
    codes[s] = reverse(next[l]++, l)
    if (l > ROOT) deeper[codes[s] & ((1 << ROOT) - 1)] = Math.max(deeper[codes[s] & ((1 << ROOT) - 1)], l - ROOT)
  }
  const offsets = new Int32Array(1 << ROOT)
  let size = 1 << ROOT
  for (let i = 0; i < 1 << ROOT; i++) {
    if (!deeper[i]) continue
    offsets[i] = size
    size += 1 << deeper[i]
  }
  const t = new Int32Array(size)
  for (let i = 0; i < 1 << ROOT; i++) if (deeper[i]) t[i] = 0x80000000 | (deeper[i] << 24) | offsets[i]
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s]
    if (!l) continue
    const entry = (l << 16) | s, c = codes[s]
    if (l <= ROOT) {
      for (let j = c; j < 1 << ROOT; j += 1 << l) t[j] = entry
    } else {
      const low = c & ((1 << ROOT) - 1), bits = deeper[low]
      for (let j = c >>> ROOT; j < 1 << bits; j += 1 << (l - ROOT)) t[offsets[low] + j] = entry
    }
  }
  return { t, s: 0 }
}

/** The next symbol of a code. @param {Bits} br @param {Code} code */
function symbol(br, code) {
  const t = code.t
  if (!t) return code.s
  if (br.n < 15) br.fill()
  let e = t[br.v & ((1 << ROOT) - 1)]
  if (e < 0) e = t[(e & 0xffffff) + ((br.v >>> ROOT) & ((1 << ((e >>> 24) & 0x7f)) - 1))]
  const l = e >>> 16
  br.v >>>= l
  br.n -= l
  return e & 0xffff
}

/** A prefix code as the stream gives it. @param {Bits} br @param {number} alphabet @returns {Code} */
function readCode(br, alphabet) {
  const lengths = new Uint8Array(alphabet)
  if (br.read(1)) {
    // simple: one or two symbols, given outright
    const two = br.read(1)
    const first = br.read(br.read(1) ? 8 : 1)
    const second = two ? br.read(8) : first
    if (first >= alphabet || second >= alphabet) fail(br.owner, `${DAMAGED} - a symbol is out of range`)
    lengths[first] = lengths[second] = 1
    return prefixCode(lengths, br.owner)
  }
  // normal: the code lengths, themselves prefix-coded
  const lengthLengths = new Uint8Array(19)
  const given = br.read(4) + 4
  for (let i = 0; i < given; i++) lengthLengths[CODE_LENGTH_ORDER[i]] = br.read(3)
  const lengthCode = prefixCode(lengthLengths, br.owner)
  let left = alphabet
  if (br.read(1)) {
    left = 2 + br.read(2 + 2 * br.read(3))
    if (left > alphabet) fail(br.owner, `${DAMAGED} - a prefix code has too many symbols`)
  }
  let previous = 8
  for (let s = 0; s < alphabet && left-- > 0; ) {
    const c = symbol(br, lengthCode)
    if (c < 16) {
      lengths[s++] = c
      if (c) previous = c
      continue
    }
    const repeat = c === 16 ? 3 + br.read(2) : c === 17 ? 3 + br.read(3) : 11 + br.read(7)
    if (s + repeat > alphabet) fail(br.owner, `${DAMAGED} - a code length repeats past the end`)
    lengths.fill(c === 16 ? previous : 0, s, s + repeat)
    s += repeat
  }
  return prefixCode(lengths, br.owner)
}

/** A length or distance from its prefix symbol and extra bits. @param {Bits} br @param {number} prefix */
function lz77(br, prefix) {
  if (prefix < 4) return prefix + 1
  const extra = (prefix - 2) >> 1
  return ((2 + (prefix & 1)) << extra) + br.read(extra) + 1
}

/**
 * An image's ARGB pixels: the main image (`top`) reads its transforms and may use more than one group
 * of prefix codes; the small images inside it (a transform's blocks, which group each block uses, a
 * palette) do neither.
 * @param {Bits} br @param {number} width @param {number} height @param {boolean} top
 * @returns {Uint32Array}
 */
function image(br, width, height, top) {
  /** @type {{ type: number, width: number, bits: number, data: Uint32Array }[]} */
  const transforms = []
  let w = width
  if (top) {
    while (br.read(1)) {
      const type = br.read(2)
      if (transforms.some((t) => t.type === type)) fail(br.owner, `${DAMAGED} - a transform is used twice`)
      if (type === 0 || type === 1) {
        // predictor or colour transform: a mode or multipliers per block of 2^bits pixels square
        const bits = br.read(3) + 2, blocks = Math.ceil(w / (1 << bits))
        transforms.push({ type, width: w, bits, data: image(br, blocks, Math.ceil(height / (1 << bits)), false) })
      } else if (type === 2) {
        transforms.push({ type, width: w, bits: 0, data: new Uint32Array(0) })
      } else {
        // palette: up to 256 colours, each the difference from the one before; a few colours pack
        // 2, 4 or 8 pixels to a byte, so the image read is narrower
        const size = br.read(8) + 1
        const palette = image(br, size, 1, false)
        for (let i = 1; i < size; i++) palette[i] = add(palette[i], palette[i - 1])
        const bits = size > 16 ? 0 : size > 4 ? 1 : size > 2 ? 2 : 3
        transforms.push({ type, width: w, bits, data: palette })
        w = Math.ceil(w / (1 << bits))
      }
    }
  }
  let cacheBits = 0
  if (br.read(1)) {
    cacheBits = br.read(4)
    if (cacheBits < 1 || cacheBits > 11) fail(br.owner, `${DAMAGED} - its colour cache is ${cacheBits} bits`)
  }
  // which group of prefix codes each block uses (the main image only)
  let groupBits = 0, groupWidth = 0
  /** @type {Uint32Array | null} */
  let groupOf = null
  let groupCount = 1
  if (top && br.read(1)) {
    groupBits = br.read(3) + 2
    groupWidth = Math.ceil(w / (1 << groupBits))
    groupOf = image(br, groupWidth, Math.ceil(height / (1 << groupBits)), false)
    for (let i = 0; i < groupOf.length; i++) {
      groupOf[i] = (groupOf[i] >>> 8) & 0xffff
      if (groupOf[i] >= groupCount) groupCount = groupOf[i] + 1
    }
  }
  const greenAlphabet = 256 + 24 + (cacheBits ? 1 << cacheBits : 0)
  /** @type {Code[][]} */
  const groups = []
  for (let g = 0; g < groupCount; g++) groups.push([readCode(br, greenAlphabet), readCode(br, 256), readCode(br, 256), readCode(br, 256), readCode(br, 40)])
  let pixels = pixelsOf(br, w, height, groups, groupOf, groupBits, groupWidth, cacheBits)
  // the transforms undone, last first
  for (let i = transforms.length - 1; i >= 0; i--) {
    const t = transforms[i]
    if (t.type === 0) unpredict(pixels, t.width, height, t.bits, t.data)
    else if (t.type === 1) uncorrelate(pixels, t.width, height, t.bits, t.data)
    else if (t.type === 2) addGreen(pixels)
    else pixels = unpalette(pixels, t.width, height, t.bits, t.data)
  }
  return pixels
}

/**
 * The prefix-coded pixels: a literal colour, a run copied from earlier pixels, or a colour from the cache.
 * @param {Bits} br @param {number} w @param {number} h @param {Code[][]} groups
 * @param {Uint32Array | null} groupOf @param {number} groupBits @param {number} groupWidth @param {number} cacheBits
 */
function pixelsOf(br, w, h, groups, groupOf, groupBits, groupWidth, cacheBits) {
  const total = w * h, out = new Uint32Array(total)
  const cache = cacheBits ? new Uint32Array(1 << cacheBits) : null, shift = 32 - cacheBits
  const mask = groupOf ? (1 << groupBits) - 1 : -1
  // The reader's window is kept in variables of this function while pixels are read - four symbols a
  // pixel, each a table lookup - and handed back to the reader for the few things it reads itself (a
  // copy's length and distance). `v` stays a 32-bit integer: bits are taken from it with >>>.
  const bytes = br.bytes, end = br.end
  let v = br.v | 0, n = br.n, at = br.at
  let group = groups[0]
  let green = group[0].t, red = group[1].t, blue = group[2].t, alpha = group[3].t
  // a block may have another group of codes: picked at each block's first pixel, and after a copy
  let pick = groupOf !== null
  for (let pos = 0, x = 0, y = 0; pos < total; ) {
    if (groupOf !== null && (pick || (x & mask) === 0)) {
      pick = false
      const next = groups[groupOf[(y >> groupBits) * groupWidth + (x >> groupBits)]]
      if (next !== group) {
        group = next
        green = group[0].t
        red = group[1].t
        blue = group[2].t
        alpha = group[3].t
      }
    }
    // each symbol as symbol() reads it: at least 15 bits in the window, the table's first ROOT bits
    // looked up, a longer code's the rest in its second table
    let g = group[0].s
    if (green !== null) {
      if (n < 15) do { v |= (at < end ? bytes[at] : 0) << n; at++; n += 8 } while (n <= 24)
      let e = green[v & ROOT_MASK]
      if (e < 0) e = green[(e & 0xffffff) + ((v >>> ROOT) & ((1 << ((e >>> 24) & 0x7f)) - 1))]
      v >>>= e >>> 16
      n -= e >>> 16
      g = e & 0xffff
    }
    if (g < 256) {
      let r = group[1].s, b = group[2].s, a = group[3].s
      if (red !== null) {
        if (n < 15) do { v |= (at < end ? bytes[at] : 0) << n; at++; n += 8 } while (n <= 24)
        let e = red[v & ROOT_MASK]
        if (e < 0) e = red[(e & 0xffffff) + ((v >>> ROOT) & ((1 << ((e >>> 24) & 0x7f)) - 1))]
        v >>>= e >>> 16
        n -= e >>> 16
        r = e & 0xffff
      }
      if (blue !== null) {
        if (n < 15) do { v |= (at < end ? bytes[at] : 0) << n; at++; n += 8 } while (n <= 24)
        let e = blue[v & ROOT_MASK]
        if (e < 0) e = blue[(e & 0xffffff) + ((v >>> ROOT) & ((1 << ((e >>> 24) & 0x7f)) - 1))]
        v >>>= e >>> 16
        n -= e >>> 16
        b = e & 0xffff
      }
      if (alpha !== null) {
        if (n < 15) do { v |= (at < end ? bytes[at] : 0) << n; at++; n += 8 } while (n <= 24)
        let e = alpha[v & ROOT_MASK]
        if (e < 0) e = alpha[(e & 0xffffff) + ((v >>> ROOT) & ((1 << ((e >>> 24) & 0x7f)) - 1))]
        v >>>= e >>> 16
        n -= e >>> 16
        a = e & 0xffff
      }
      const pixel = (a << 24) | (r << 16) | (g << 8) | b
      out[pos++] = pixel
      if (cache !== null) cache[Math.imul(0x1e35a7bd, pixel) >>> shift] = pixel
      if (++x === w) (x = 0), y++
    } else if (g < 280) {
      // a run copied from earlier pixels: its length and distance are the reader's to read
      br.v = v >>> 0
      br.n = n
      br.at = at
      const length = lz77(br, g - 256)
      const code = lz77(br, symbol(br, group[4]))
      v = br.v | 0
      n = br.n
      at = br.at
      let distance = code - 120
      if (code <= 120) distance = Math.max(1, DISTANCE_MAP[code * 2 - 2] + DISTANCE_MAP[code * 2 - 1] * w)
      if (distance > pos || pos + length > total) fail(br.owner, `${DAMAGED} - a copy reaches outside the image`)
      if (cache !== null) {
        for (let i = 0; i < length; i++, pos++) {
          const pixel = out[pos - distance]
          out[pos] = pixel
          cache[Math.imul(0x1e35a7bd, pixel) >>> shift] = pixel
        }
      } else {
        for (let i = 0; i < length; i++, pos++) out[pos] = out[pos - distance]
      }
      x += length
      while (x >= w) (x -= w), y++
      pick = groupOf !== null && pos < total
    } else {
      if (cache === null) return fail(br.owner, `${DAMAGED} - it uses a colour cache it doesn't have`)
      out[pos++] = cache[g - 280]
      if (++x === w) (x = 0), y++
    }
  }
  br.v = v >>> 0
  br.n = n
  br.at = at
  return out
}

/** Two pixels added a channel at a time, each wrapping at 256. @param {number} a @param {number} b */
const add = (a, b) => ((((a & 0xff00ff00) + (b & 0xff00ff00)) & 0xff00ff00) | (((a & 0x00ff00ff) + (b & 0x00ff00ff)) & 0x00ff00ff)) >>> 0
/** Two pixels averaged a channel at a time, rounding down. @param {number} a @param {number} b */
const average = (a, b) => ((((a ^ b) & 0xfefefefe) >>> 1) + (a & b)) >>> 0

/** Each channel of a pixel, by a function of the three's channels. @param {number} a @param {number} b @param {number} c @param {(a: number, b: number, c: number) => number} f */
function perChannel(a, b, c, f) {
  let out = 0
  for (let s = 0; s < 32; s += 8) out |= f((a >>> s) & 255, (b >>> s) & 255, (c >>> s) & 255) << s
  return out >>> 0
}
const clamp = (/** @type {number} */ v) => (v < 0 ? 0 : v > 255 ? 255 : v)

/** The left or top pixel, whichever the gradient from top-left says is nearer. @param {number} L @param {number} T @param {number} TL */
function select(L, T, TL) {
  let toL = 0, toT = 0
  for (let s = 0; s < 32; s += 8) {
    const l = (L >>> s) & 255, t = (T >>> s) & 255, tl = (TL >>> s) & 255
    toL += Math.abs(t - tl) // |(l + t - tl) - l|
    toT += Math.abs(l - tl)
  }
  return toL < toT ? L : T
}

/**
 * The predictor undone: each pixel was stored as its difference from a guess made from its left, top,
 * top-left and top-right neighbours, a mode for each block.
 * @param {Uint32Array} px @param {number} w @param {number} h @param {number} bits @param {Uint32Array} modes
 */
function unpredict(px, w, h, bits, modes) {
  const across = Math.ceil(w / (1 << bits))
  px[0] = add(px[0], 0xff000000)
  for (let x = 1; x < w; x++) px[x] = add(px[x], px[x - 1])
  for (let y = 1; y < h; y++) {
    const row = y * w, modeRow = (y >> bits) * across
    px[row] = add(px[row], px[row - w])
    for (let x = 1; x < w; x++) {
      const i = row + x
      const L = px[i - 1], T = px[i - w], TL = px[i - w - 1], TR = px[i - w + 1] // TR at the right edge: this row's first
      let guess
      switch ((modes[modeRow + (x >> bits)] >>> 8) & 15) {
        case 1: guess = L; break
        case 2: guess = T; break
        case 3: guess = TR; break
        case 4: guess = TL; break
        case 5: guess = average(average(L, TR), T); break
        case 6: guess = average(L, TL); break
        case 7: guess = average(L, T); break
        case 8: guess = average(TL, T); break
        case 9: guess = average(T, TR); break
        case 10: guess = average(average(L, TL), average(T, TR)); break
        case 11: guess = select(L, T, TL); break
        case 12: guess = perChannel(L, T, TL, (a, b, c) => clamp(a + b - c)); break
        case 13: guess = perChannel(average(L, T), TL, 0, (a, b) => clamp(a + ((a - b) / 2 | 0))); break
        default: guess = 0xff000000
      }
      px[i] = add(px[i], guess)
    }
  }
}

const int8 = (/** @type {number} */ v) => (v << 24) >> 24

/**
 * The colour transform undone: red and blue each had green (and blue, red) times a per-block factor
 * taken away.
 * @param {Uint32Array} px @param {number} w @param {number} h @param {number} bits @param {Uint32Array} factors
 */
function uncorrelate(px, w, h, bits, factors) {
  const across = Math.ceil(w / (1 << bits))
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const f = factors[(y >> bits) * across + (x >> bits)]
      const greenToRed = int8(f), greenToBlue = int8(f >>> 8), redToBlue = int8(f >>> 16)
      const p = px[i], green = int8(p >>> 8)
      const red = (((p >>> 16) & 255) + ((greenToRed * green) >> 5)) & 255
      const blue = ((p & 255) + ((greenToBlue * green) >> 5) + ((redToBlue * int8(red)) >> 5)) & 255
      px[i] = ((p & 0xff00ff00) | (red << 16) | blue) >>> 0
    }
  }
}

/** Green added back to red and blue. @param {Uint32Array} px */
function addGreen(px) {
  for (let i = 0; i < px.length; i++) {
    const p = px[i], g = (p >>> 8) & 255
    px[i] = ((p & 0xff00ff00) | ((((p >>> 16) + g) & 255) << 16) | ((p + g) & 255)) >>> 0
  }
}

/**
 * The palette undone: each pixel's green its colour's index, 2, 4 or 8 of them packed to a byte when
 * there are few colours. An index past the palette is transparent black.
 * @param {Uint32Array} packed @param {number} w the image's width, unpacked @param {number} h
 * @param {number} bits @param {Uint32Array} palette
 */
function unpalette(packed, w, h, bits, palette) {
  const out = new Uint32Array(w * h), across = Math.ceil(w / (1 << bits))
  const each = 8 >> bits, mask = (1 << each) - 1, per = (1 << bits) - 1
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const index = (packed[y * across + (x >> bits)] >>> (8 + each * (x & per))) & mask
      out[i] = index < palette.length ? palette[index] : 0
    }
  }
  return out
}
