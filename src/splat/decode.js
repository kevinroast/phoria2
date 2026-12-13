// A splat file's bytes to SplatData: its format from the name or the bytes themselves, each format's
// reader loaded when first needed, then turned the scene's way up and scaled.
import { checkOneOf, checkOptions, checkRange, describe, fail, warnOnce } from '../validate.js'
import { orient, splatData } from './data.js'

/** @import { SplatData } from './data.js' */

/** @typedef {'splat' | 'ply' | 'spz' | 'sog'} SplatFormat */

/**
 * @typedef {object} SplatOptions
 * @property {SplatFormat} [format] the file's format, where its url doesn't say (otherwise read from the
 *   url, or from the bytes)
 * @property {'y' | '-y' | 'z'} [up] which way up the file is: 'y' as the scene is (SPZ's own axes); '-y'
 *   y down and z forward, as Gaussian splat training writes .ply and .splat files (their default); 'z' Z up
 * @property {number} [scale] multiplies every position and size (default 1)
 * @property {number} [shDegree] the most bands of view-dependent colour to keep, 0-3: the shine that
 *   moves over a surface as it is turned, where the file has it (.ply, .spz and .sog can; .splat can't). 0
 *   keeps only the colour seen straight on; 1 adds a soft change with direction, 2 and 3 sharper
 *   highlights - at 45 bytes a splat more for all 3, in memory and on the GPU (default 3: all a file has)
 * @property {number} [maxSplats] the most splats to keep: a capture with more loses those that show
 *   least - the faintest and smallest - so it is quicker to sort and draw, and lighter in memory, for
 *   the detail they added (default: every one). Kept in the order the file has them
 */

export const SPLAT_OPTIONS = ['format', 'up', 'scale', 'shDegree', 'maxSplats']
const HINTS = {
  upAxis: "use up: 'y', '-y' or 'z'",
  sh: "use 'shDegree' (0-3)",
  maxShDegree: "use 'shDegree' (0-3)",
  normals: "splats have no normals - they aren't lit",
  material: 'splats carry their own colours and opacities',
}
/** @type {Record<SplatFormat, 'y' | '-y' | 'z'>} */
const UP = { splat: '-y', ply: '-y', spz: 'y', sog: '-y' }

/** The format, from a url's extension - or an unbundled SOG's meta.json. @param {string} url @returns {SplatFormat | null} */
export function formatOfUrl(url) {
  if (/(?:^|\/)meta\.json(?:[?#]|$)/i.test(url)) return 'sog'
  const ext = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase()
  return ext === 'splat' || ext === 'ply' || ext === 'spz' || ext === 'sog' ? ext : null
}

/** The format, from the bytes. @param {Uint8Array} b @returns {SplatFormat} */
export function sniff(b) {
  if (b[0] === 0x70 && b[1] === 0x6c && b[2] === 0x79) return 'ply'
  if ((b[0] === 0x1f && b[1] === 0x8b) || (b[0] === 0x4e && b[1] === 0x47 && b[2] === 0x53 && b[3] === 0x50)) return 'spz'
  // a ZIP, or JSON: a SOG bundled, or its meta.json
  if ((b[0] === 0x50 && b[1] === 0x4b) || b[0] === 0x7b) return 'sog'
  return 'splat'
}

/**
 * The options, checked.
 * @param {string} owner @param {SplatOptions} options
 */
export function splatSettings(owner, options = {}) {
  checkOptions(owner, options, SPLAT_OPTIONS, HINTS)
  if (options.format !== undefined) checkOneOf(owner, 'format', options.format, ['splat', 'ply', 'spz', 'sog'])
  if (options.up !== undefined) checkOneOf(owner, 'up', options.up, ['y', '-y', 'z'])
  const scale = options.scale === undefined ? 1 : checkRange(owner, 'scale', options.scale, 0, Infinity, { above: true })
  let shDegree = 3
  if (options.shDegree !== undefined) {
    if (!Number.isInteger(options.shDegree)) fail(owner, `'shDegree' is a whole number 0-3, got ${describe(options.shDegree)}`)
    shDegree = checkRange(owner, 'shDegree', options.shDegree, 0, 3)
  }
  let maxSplats = Infinity
  if (options.maxSplats !== undefined) {
    if (!Number.isInteger(options.maxSplats) || options.maxSplats < 1) fail(owner, `'maxSplats' is a whole number of splats, 1 or more, got ${describe(options.maxSplats)}`)
    maxSplats = options.maxSplats
  }
  return { format: options.format ?? null, up: /** @type {'y' | '-y' | 'z' | null} */ (options.up ?? null), scale, shDegree, maxSplats }
}

/**
 * A splat file's bytes as SplatData.
 * @param {Uint8Array} bytes @param {SplatFormat} format @param {ReturnType<typeof splatSettings>} s
 * @param {string} owner @param {object} [warnAbout] what warnings are said once for
 * @param {((name: string) => Promise<Uint8Array>) | null} [beside] files beside it, by name - an
 *   unbundled SOG's images
 * @returns {Promise<SplatData>}
 */
export async function decode(bytes, format, s, owner, warnAbout = {}, beside = null) {
  let d
  if (format === 'splat') d = (await import('./dotsplat.js')).read(bytes, owner)
  else if (format === 'ply') d = (await import('./plysplat.js')).read(bytes, owner, s.shDegree)
  else if (format === 'spz') d = await (await import('./spz.js')).read(bytes, owner, s.shDegree)
  else d = await (await import('./sog.js')).read(bytes, owner, s.shDegree, beside)
  d = finite(d, owner, warnAbout)
  if (d.count > s.maxSplats) d = keepMost(d, s.maxSplats)
  const up = s.up ?? UP[format]
  if (orient(d, up, s.scale)) warnOnce(warnAbout, `${owner}: its view-dependent colour isn't kept with up: 'z' yet - it shows the colour seen straight on (shDegree: 0 says that's wanted)`)
  return d
}

/**
 * The n splats of a capture that show most, in the order they came: each scored by its opacity times its
 * largest cross-section (its two largest radii multiplied) - how much colour it lays down, seen at its
 * broadest. Faint and small splats go first; the big, solid ones that make its shape stay.
 * @param {SplatData} d @param {number} n fewer than it has
 * @returns {SplatData}
 */
export function keepMost(d, n) {
  const { count, scales: s } = d
  const score = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const a = s[i * 3], b = s[i * 3 + 1], c = s[i * 3 + 2]
    // the two largest of three: the product of all over the smallest
    const least = Math.min(a, b, c)
    score[i] = d.opacities[i] * (least > 0 ? (a * b * c) / least : Math.max(a * b, b * c, a * c))
  }
  // the nth best: those above it all kept, then as many level with it as still fit
  const cut = nth(score.slice(), count - n)
  let level = n
  for (let i = 0; i < count; i++) if (score[i] > cut) level--
  const kept = new Uint32Array(n)
  for (let i = 0, j = 0; i < count && j < n; i++) {
    if (score[i] < cut || (score[i] === cut && level-- <= 0)) continue
    kept[j++] = i
  }
  return subset(d, kept)
}

/**
 * The value that would be at place k were the numbers sorted - found by partitioning round a pivot
 * until k is settled, which leaves the rest unsorted and is several times quicker than sorting them.
 * @param {Float32Array} a reordered @param {number} k
 */
function nth(a, k) {
  let lo = 0, hi = a.length - 1
  while (lo < hi) {
    // the middle of the first, middle and last as the pivot
    const x = a[lo], y = a[hi], m = a[(lo + hi) >>> 1]
    const p = x < y ? (m < x ? x : m > y ? y : m) : (m < y ? y : m > x ? x : m)
    let i = lo, j = hi
    while (i <= j) {
      while (a[i] < p) i++
      while (a[j] > p) j--
      if (i <= j) {
        const t = a[i]
        a[i++] = a[j]
        a[j--] = t
      }
    }
    if (k <= j) hi = j
    else if (k >= i) lo = i
    else break
  }
  return a[k]
}

/**
 * A capture without the splats that can't be drawn: any whose centre, radii, turn, opacity or colour
 * isn't a number - training leaves a few in some files - said once.
 * @param {SplatData} d @param {string} owner @param {object} warnAbout
 * @returns {SplatData}
 */
function finite(d, owner, warnAbout) {
  const { count, positions: p, scales: s, rotations: q, colors: c, opacities: o } = d
  // a sum is a number only when all of it is. A sum of everything first: nearly every capture is
  // all numbers, and then there is no list to make
  const whole = (/** @type {number} */ i) => {
    const a = i * 3, b = i * 4
    return Number.isFinite(p[a] + p[a + 1] + p[a + 2] + s[a] + s[a + 1] + s[a + 2] + q[b] + q[b + 1] + q[b + 2] + q[b + 3] + o[i] + c[a] + c[a + 1] + c[a + 2])
  }
  let first = 0
  while (first < count && whole(first)) first++
  if (first === count) return d
  const kept = new Uint32Array(count)
  let n = 0
  for (let i = 0; i < count; i++) if (whole(i)) kept[n++] = i
  if (!n) fail(owner, `none of its ${count.toLocaleString('en')} splats has numbers for its centre, size and colour - is it another format?`)
  warnOnce(warnAbout, `${owner}: ${(count - n).toLocaleString('en')} of its ${count.toLocaleString('en')} splats aren't numbers (NaN or infinite) - left out`)
  return subset(d, kept.subarray(0, n))
}

/** These splats of a capture, in this order. @param {SplatData} d @param {Uint32Array} which @returns {SplatData} */
function subset(d, which) {
  const out = splatData(which.length, d.sh ? d.shDegree : 0)
  out.antialiased = d.antialiased
  const { positions: p, scales: s, rotations: q, opacities: o, colors: c, sh } = d
  const { positions: P, scales: S, rotations: Q, opacities: O, colors: C, sh: SH } = out
  const k = sh ? sh.length / d.count : 0
  for (let j = 0, j3 = 0, j4 = 0; j < which.length; j++, j3 += 3, j4 += 4) {
    const i = which[j], i3 = i * 3, i4 = i * 4
    P[j3] = p[i3]
    P[j3 + 1] = p[i3 + 1]
    P[j3 + 2] = p[i3 + 2]
    S[j3] = s[i3]
    S[j3 + 1] = s[i3 + 1]
    S[j3 + 2] = s[i3 + 2]
    Q[j4] = q[i4]
    Q[j4 + 1] = q[i4 + 1]
    Q[j4 + 2] = q[i4 + 2]
    Q[j4 + 3] = q[i4 + 3]
    O[j] = o[i]
    C[j3] = c[i3]
    C[j3 + 1] = c[i3 + 1]
    C[j3 + 2] = c[i3 + 2]
    if (sh && SH) {
      // a short run a byte at a time; a long one is quicker through a view
      if (k < 24) for (let b = 0, from = i * k, to = j * k; b < k; b++) SH[to + b] = sh[from + b]
      else SH.set(sh.subarray(i * k, (i + 1) * k), j * k)
    }
  }
  return out
}

/**
 * Fetch a splat file and read it: its format as given, from its url, or from its first bytes.
 * @param {string} url @param {ReturnType<typeof splatSettings>} s @param {string} owner
 * @param {object} [warnAbout] what warnings are said once for
 * @returns {Promise<SplatData>}
 */
export async function fetchSplats(url, s, owner, warnAbout = {}) {
  if (typeof url !== 'string' || !url) fail(owner, `needs the url of a splat file, got ${typeof url === 'string' ? 'an empty string' : describe(url)}`)
  const bytes = await fetchBytes(url, owner)
  const format = s.format ?? formatOfUrl(url) ?? sniff(bytes)
  return decode(bytes, format, s, owner, warnAbout, (name) => fetchBytes(new URL(name, new URL(url, globalThis.location?.href)).href, owner))
}

/** A file's bytes. @param {string} url @param {string} owner */
async function fetchBytes(url, owner) {
  let response
  try {
    response = await fetch(url)
  } catch (e) {
    return fail(owner, `couldn't fetch '${url}' (${/** @type {Error} */ (e).message})`)
  }
  if (!response.ok) fail(owner, `couldn't fetch '${url}' - ${response.status} ${response.statusText}`)
  return new Uint8Array(await response.arrayBuffer())
}

/** A node's name from its url: the file's name without its extension (an unbundled SOG's, its folder's). @param {string} url */
export function nameOfUrl(url) {
  const parts = url.split(/[?#]/)[0].split('/')
  let file = parts.pop() ?? ''
  if (/^meta\.json$/i.test(file) && parts.length) file = parts.pop() ?? file
  file = file.replace(/\.[^.]*$/, '')
  try {
    return decodeURIComponent(file) || 'splats'
  } catch {
    // a '%' that isn't an escape: the name as it is
    return file || 'splats'
  }
}
