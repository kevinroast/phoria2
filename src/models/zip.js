// Reading a ZIP archive - a 3MF package is one, and so is a bundled SOG splat capture. The central
// directory at its end lists each entry; an entry is stored or deflated, and deflated ones are inflated
// by the browser's own DecompressionStream (Node 18+ has it too). ZIP64 archives - over 4 GB, or 65,535
// entries - aren't read.
import { fail } from '../validate.js'

/**
 * @typedef {object} Entry
 * @property {string} name as stored
 * @property {number} method 0 stored, 8 deflated
 * @property {number} offset its local header
 * @property {number} size compressed
 */

/**
 * An archive's entries, by name - lower case, without a leading '/', as OPC part names compare.
 * @param {Uint8Array} bytes @param {string} owner @param {string} [what] the kind of file it should be
 * @returns {Map<string, Entry>}
 */
export function entries(bytes, owner, what = 'a 3MF file') {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // the end of central directory record: within the last 64 KB (its comment can be that long)
  let end = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) fail(owner, `this isn't ${what} - it isn't a ZIP archive`)
  const count = view.getUint16(end + 10, true), at = view.getUint32(end + 16, true)
  if (count === 0xffff || at === 0xffffffff) fail(owner, "the file is a ZIP64 archive (over 4 GB or 65,535 parts), which isn't read")
  /** @type {Map<string, Entry>} */
  const out = new Map()
  const decoder = new TextDecoder()
  let o = at
  for (let i = 0; i < count; i++) {
    if (o + 46 > bytes.length || view.getUint32(o, true) !== 0x02014b50) fail(owner, "the archive's directory is damaged - is the file cut short?")
    const method = view.getUint16(o + 10, true), size = view.getUint32(o + 20, true)
    const nameLength = view.getUint16(o + 28, true), extra = view.getUint16(o + 30, true), comment = view.getUint16(o + 32, true)
    const offset = view.getUint32(o + 42, true)
    const name = decoder.decode(bytes.subarray(o + 46, o + 46 + nameLength))
    out.set(partName(name), { name, method, offset, size })
    o += 46 + nameLength + extra + comment
  }
  return out
}

/** A part name as OPC compares them: lower case, no leading '/', '\' as '/'. @param {string} name */
export const partName = (name) => name.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()

/**
 * An entry's bytes, inflated if they were deflated.
 * @param {Uint8Array} bytes @param {Entry} entry @param {string} owner
 * @returns {Promise<Uint8Array>}
 */
export async function read(bytes, entry, owner) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const o = entry.offset
  if (o + 30 > bytes.length || view.getUint32(o, true) !== 0x04034b50) fail(owner, `the archive's '${entry.name}' is damaged`)
  const start = o + 30 + view.getUint16(o + 26, true) + view.getUint16(o + 28, true)
  const data = bytes.subarray(start, start + entry.size)
  if (data.length < entry.size) fail(owner, `the archive ends part way through '${entry.name}' - is the file cut short?`)
  if (entry.method === 0) return data
  if (entry.method !== 8) fail(owner, `'${entry.name}' is compressed in a way it can't read (method ${entry.method})`)
  if (typeof DecompressionStream === 'undefined') fail(owner, "this browser can't inflate ZIP archives (no DecompressionStream)")
  const stream = new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (data)]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
