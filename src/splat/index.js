// phoria2/splat - Gaussian splat captures: .ply (as training writes it), .splat, .spz and .sog files,
// loaded as a Splats node to add to a scene beside anything else. Each format's reader loads when a
// file first needs it. Importing it lets create() and a scene's JSON build { type: 'splats', src }.
import { fail } from '../validate.js'
import { Splats, sourceOf } from './Splats.js'
import { decode, fetchSplats, nameOfUrl, sniff, splatSettings } from './decode.js'

/** @import { SplatOptions, SplatFormat } from './decode.js' */
/** @import { SplatData } from './data.js' */

export { Splats }

/**
 * Load a splat capture - .ply, .splat, .spz or .sog, or an unbundled SOG's meta.json (its images
 * fetched from beside it) - from the url's extension or `format` (or, failing both, from the file's
 * first bytes). Resolves to a Splats node.
 *
 *     const shoe = await loadSplats('captures/shoe.spz')
 *     view.scene.add(shoe)
 *     view.frame(shoe)
 *
 * @param {string} url
 * @param {SplatOptions} [options]
 * @returns {Promise<Splats>}
 */
export async function loadSplats(url, options = {}) {
  const owner = 'loadSplats'
  const s = splatSettings(owner, options)
  const data = await fetchSplats(url, s, owner)
  sourceOf(data, url, options)
  return new Splats({ splats: data, name: nameOfUrl(url) })
}

/**
 * A splat capture from bytes in hand - a dropped file. Its format from `format`, or from its first
 * bytes (a .ply, an .spz and a .sog say what they are; anything else is taken as .splat).
 * @param {ArrayBuffer | ArrayBufferView} data
 * @param {SplatOptions} [options]
 * @returns {Promise<Splats>}
 */
export async function parseSplats(data, options = {}) {
  const owner = 'parseSplats'
  const s = splatSettings(owner, options)
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null
  if (!bytes) return fail(owner, `needs the file's bytes - an ArrayBuffer or a Uint8Array - got ${data === null ? 'null' : typeof data}`)
  const format = /** @type {SplatFormat} */ (s.format ?? sniff(bytes))
  return new Splats({ splats: await decode(bytes, format, s, owner), name: 'splats' })
}
