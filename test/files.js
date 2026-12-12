// Files built for tests: ZIP archives (3MF, SOG) and lossless WebP images (SOG).

/**
 * A ZIP archive of these files: { name: text or bytes }, each stored - or deflated, for names in
 * `deflate` (by CompressionStream, as a real archiver would). CRCs left 0: the reader doesn't check them.
 */
export async function zip(files, deflate = []) {
  const enc = new TextEncoder()
  const local = [], central = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === 'string' ? enc.encode(content) : content
    const data = deflate.includes(name)
      ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
      : raw
    const n = enc.encode(name)
    const head = new DataView(new ArrayBuffer(30))
    head.setUint32(0, 0x04034b50, true)
    head.setUint16(8, deflate.includes(name) ? 8 : 0, true)
    head.setUint32(18, data.length, true)
    head.setUint32(22, raw.length, true)
    head.setUint16(26, n.length, true)
    const dir = new DataView(new ArrayBuffer(46))
    dir.setUint32(0, 0x02014b50, true)
    dir.setUint16(10, deflate.includes(name) ? 8 : 0, true)
    dir.setUint32(20, data.length, true)
    dir.setUint32(24, raw.length, true)
    dir.setUint16(28, n.length, true)
    dir.setUint32(42, offset, true)
    local.push(new Uint8Array(head.buffer), n, data)
    central.push(new Uint8Array(dir.buffer), n)
    offset += 30 + n.length + data.length
  }
  const size = central.reduce((s, p) => s + p.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, Object.keys(files).length, true)
  end.setUint16(10, Object.keys(files).length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  const parts = [...local, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

const CODE_LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]

/**
 * A lossless WebP of these RGBA pixels, as plainly as the format allows: no transforms, no cache, every
 * channel an 8-bit code (each symbol its own value), no copies - so any pixels survive exactly.
 * @param {number} width @param {number} height @param {ArrayLike<number>} rgba
 * @returns {Uint8Array}
 */
export function webp(width, height, rgba) {
  /** @type {number[]} */
  const bytes = [0x2f]
  let acc = 0, n = 0
  const put = (/** @type {number} */ v, /** @type {number} */ k) => {
    for (let i = 0; i < k; i++) {
      acc |= ((v >> i) & 1) << n
      if (++n === 8) bytes.push(acc), (acc = 0), (n = 0)
    }
  }
  put(width - 1, 14), put(height - 1, 14), put(1, 1), put(0, 3)
  put(0, 1), put(0, 1), put(0, 1) // no transforms, colour cache or groups of codes
  // an 8-bit code: the code-length code has only symbol 8 (so each length takes no bits), and the
  // green alphabet (280) stops after 256 symbols
  const eightBits = (/** @type {boolean} */ green) => {
    put(0, 1), put(12 - 4, 4)
    for (let i = 0; i < 12; i++) put(CODE_LENGTH_ORDER[i] === 8 ? 1 : 0, 3)
    if (green) put(1, 1), put(3, 3), put(254, 8)
    else put(0, 1)
  }
  eightBits(true), eightBits(false), eightBits(false), eightBits(false)
  put(1, 1), put(0, 1), put(0, 1), put(0, 1) // distances: a simple code of one symbol
  const symbol = (/** @type {number} */ s) => {
    for (let i = 7; i >= 0; i--) put((s >> i) & 1, 1)
  }
  for (let i = 0; i < width * height; i++) symbol(rgba[i * 4 + 1]), symbol(rgba[i * 4]), symbol(rgba[i * 4 + 2]), symbol(rgba[i * 4 + 3])
  if (n) bytes.push(acc)
  const size = bytes.length, padded = size + (size & 1)
  const out = new Uint8Array(20 + padded)
  const view = new DataView(out.buffer)
  out.set([82, 73, 70, 70], 0), view.setUint32(4, 12 + padded, true), out.set([87, 69, 66, 80, 86, 80, 56, 76], 8)
  view.setUint32(16, size, true)
  out.set(bytes, 20)
  return out
}
