// A PLY file's header: its format, and what each element holds - read the same for a mesh or point
// cloud (ply.js) and for a Gaussian splat capture (splat/plysplat.js), which is why it is on its own.
import { fail } from '../validate.js'

/**
 * @typedef {object} Property
 * @property {string} name
 * @property {string} type its numbers' type - for a list, its items'
 * @property {string | null} count a list's count type, or null for a single number
 */

/**
 * @typedef {object} Element
 * @property {string} name
 * @property {number} count
 * @property {Property[]} properties
 */

const TYPES = { char: 'int8', uchar: 'uint8', short: 'int16', ushort: 'uint16', int: 'int32', uint: 'uint32', float: 'float32', double: 'float64',
  int8: 'int8', uint8: 'uint8', int16: 'int16', uint16: 'uint16', int32: 'int32', uint32: 'uint32', float32: 'float32', float64: 'float64' }
/** @type {Record<string, string>} */
const TYPE_OF = TYPES

/**
 * The header: format, elements with their properties, and a texture's file from a comment.
 * @param {Uint8Array} bytes @param {string} owner
 */
export function header(bytes, owner) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)))
  if (!/^ply\r?\n/.test(head)) fail(owner, "this isn't a PLY file - it doesn't start 'ply'")
  const end = /end_header[ \t]*\r?\n/.exec(head)
  if (!end) fail(owner, "the header has no 'end_header'")
  const lines = head.slice(0, /** @type {RegExpExecArray} */ (end).index).split(/\r?\n/)
  let format = ''
  let textureFile = null
  /** @type {Element[]} */
  const elements = []
  for (const line of lines) {
    const w = line.trim().split(/\s+/)
    if (w[0] === 'format') format = w[1]
    else if (w[0] === 'comment' && /^texturefile$/i.test(w[1] ?? '')) textureFile = w.slice(2).join(' ')
    else if (w[0] === 'element') {
      const count = Number(w[2])
      if (!Number.isInteger(count) || count < 0) fail(owner, `an element's count isn't a whole number: '${line.trim()}'`)
      elements.push({ name: w[1], count, properties: [] })
    }
    else if (w[0] === 'property') {
      const element = elements.at(-1)
      if (!element) fail(owner, `a property comes before any element: '${line}'`)
      const list = w[1] === 'list'
      const type = TYPE_OF[list ? w[3] : w[1]]
      const count = list ? TYPE_OF[w[2]] : null
      if (!type || (list && !count)) fail(owner, `a property of a type it doesn't know: '${line}'`)
      ;/** @type {Element} */ (element).properties.push({ name: list ? w[4] : w[2], type, count })
    }
  }
  if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(format)) fail(owner, `a format it doesn't know: '${format || '(none)'}'`)
  // read a byte a character (latin1), so the header's length in characters is its length in bytes -
  // whatever a comment holds past ASCII
  const bodyStart = /** @type {RegExpExecArray} */ (end).index + /** @type {RegExpExecArray} */ (end)[0].length
  return { format, elements, textureFile, bodyStart }
}
