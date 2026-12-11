// A splat file's bytes to SplatData: its format from the name or the bytes themselves, each format's
// reader loaded when first needed, then turned the scene's way up and scaled.
import { checkOneOf, checkOptions, checkRange, describe, fail, warnOnce } from '../validate.js'
import { orient } from './data.js'

/** @import { SplatData } from './data.js' */

/** @typedef {'splat' | 'ply' | 'spz'} SplatFormat */

/**
 * @typedef {object} SplatOptions
 * @property {SplatFormat} [format] the file's format, where its url doesn't say (otherwise read from the
 *   url, or from the bytes)
 * @property {'y' | '-y' | 'z'} [up] which way up the file is: 'y' as the scene is (SPZ's own axes); '-y'
 *   y down and z forward, as Gaussian splat training writes .ply and .splat files (their default); 'z' Z up
 * @property {number} [scale] multiplies every position and size (default 1)
 * @property {number} [shDegree] the most bands of view-dependent colour to keep, 0-3: the shine that
 *   moves over a surface as it is turned, where the file has it (.ply and .spz can; .splat can't). 0
 *   keeps only the colour seen straight on; 1 adds a soft change with direction, 2 and 3 sharper
 *   highlights - at 45 bytes a splat more for all 3, in memory and on the GPU (default 3: all a file has)
 */

export const SPLAT_OPTIONS = ['format', 'up', 'scale', 'shDegree']
const HINTS = {
  upAxis: "use up: 'y', '-y' or 'z'",
  sh: "use 'shDegree' (0-3)",
  maxShDegree: "use 'shDegree' (0-3)",
  normals: "splats have no normals - they aren't lit",
  material: 'splats carry their own colours and opacities',
}
/** @type {Record<SplatFormat, 'y' | '-y' | 'z'>} */
const UP = { splat: '-y', ply: '-y', spz: 'y' }

/** The format, from a url's extension. @param {string} url @returns {SplatFormat | null} */
export function formatOfUrl(url) {
  const ext = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase()
  return ext === 'splat' || ext === 'ply' || ext === 'spz' ? ext : null
}

/** The format, from the bytes. @param {Uint8Array} b @returns {SplatFormat} */
export function sniff(b) {
  if (b[0] === 0x70 && b[1] === 0x6c && b[2] === 0x79) return 'ply'
  if ((b[0] === 0x1f && b[1] === 0x8b) || (b[0] === 0x4e && b[1] === 0x47 && b[2] === 0x53 && b[3] === 0x50)) return 'spz'
  return 'splat'
}

/**
 * The options, checked.
 * @param {string} owner @param {SplatOptions} options
 */
export function splatSettings(owner, options = {}) {
  checkOptions(owner, options, SPLAT_OPTIONS, HINTS)
  if (options.format !== undefined) checkOneOf(owner, 'format', options.format, ['splat', 'ply', 'spz'])
  if (options.up !== undefined) checkOneOf(owner, 'up', options.up, ['y', '-y', 'z'])
  const scale = options.scale === undefined ? 1 : checkRange(owner, 'scale', options.scale, 0, Infinity, { above: true })
  let shDegree = 3
  if (options.shDegree !== undefined) {
    if (!Number.isInteger(options.shDegree)) fail(owner, `'shDegree' is a whole number 0-3, got ${describe(options.shDegree)}`)
    shDegree = checkRange(owner, 'shDegree', options.shDegree, 0, 3)
  }
  return { format: options.format ?? null, up: /** @type {'y' | '-y' | 'z' | null} */ (options.up ?? null), scale, shDegree }
}

/**
 * A splat file's bytes as SplatData.
 * @param {Uint8Array} bytes @param {SplatFormat} format @param {ReturnType<typeof splatSettings>} s
 * @param {string} owner @param {object} [warnAbout] what warnings are said once for
 * @returns {Promise<SplatData>}
 */
export async function decode(bytes, format, s, owner, warnAbout = {}) {
  let d
  if (format === 'splat') d = (await import('./dotsplat.js')).read(bytes, owner)
  else if (format === 'ply') d = (await import('./plysplat.js')).read(bytes, owner, s.shDegree)
  else d = await (await import('./spz.js')).read(bytes, owner, s.shDegree)
  const up = s.up ?? UP[format]
  if (orient(d, up, s.scale)) warnOnce(warnAbout, `${owner}: its view-dependent colour isn't kept with up: 'z' yet - it shows the colour seen straight on (shDegree: 0 says that's wanted)`)
  return d
}

/**
 * Fetch a splat file and read it: its format as given, from its url, or from its first bytes.
 * @param {string} url @param {ReturnType<typeof splatSettings>} s @param {string} owner
 * @param {object} [warnAbout] what warnings are said once for
 * @returns {Promise<SplatData>}
 */
export async function fetchSplats(url, s, owner, warnAbout = {}) {
  if (typeof url !== 'string' || !url) fail(owner, `needs the url of a splat file, got ${typeof url === 'string' ? 'an empty string' : describe(url)}`)
  let response
  try {
    response = await fetch(url)
  } catch (e) {
    return fail(owner, `couldn't fetch '${url}' (${/** @type {Error} */ (e).message})`)
  }
  if (!response.ok) fail(owner, `couldn't fetch '${url}' - ${response.status} ${response.statusText}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const format = s.format ?? formatOfUrl(url) ?? sniff(bytes)
  return decode(bytes, format, s, owner, warnAbout)
}

/** A node's name from its url: the file's name without its extension. @param {string} url */
export function nameOfUrl(url) {
  const file = url.split(/[?#]/)[0].split('/').pop() ?? ''
  try {
    return decodeURIComponent(file.replace(/\.[^.]*$/, '')) || 'splats'
  } catch {
    return file || 'splats'
  }
}
