// SOG - PlayCanvas's packed splats (developer.playcanvas.com, "The SOG format"), what SuperSplat
// publishes: a meta.json and lossless WebP images, a pixel a splat in each - centres as 16 bits an
// axis across two images, radii and colours as indices into 256-entry tables, the turn in a pixel,
// opacity in the colour's alpha, and the higher harmonics as an index into a palette image. Bundled,
// it is a ZIP of them (.sog); unbundled, a meta.json with the images beside it. Versions 2 and 3; the
// axes are a training .ply's, y down.
import { fail } from '../validate.js'
import { entries, partName, read as readEntry } from '../models/zip.js'
import { SH_C0, shByte, shCoefficients, splatData } from './data.js'
import { decodeWebP } from './webp.js'

/** @import { SplatData } from './data.js' */

/** Higher harmonic coefficients a channel has for 1-4 bands. */
const COEFFICIENTS = [0, 3, 8, 15, 24]

/**
 * @param {Uint8Array} bytes a .sog (ZIP), or an unbundled capture's meta.json
 * @param {string} owner @param {number} maxDegree the most harmonic bands to keep
 * @param {((name: string) => Promise<Uint8Array>) | null} beside an unbundled capture's images, by name
 * @returns {Promise<SplatData>}
 */
export async function read(bytes, owner, maxDegree, beside) {
  /** @type {(name: string) => Promise<Uint8Array>} */
  let file
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const zip = entries(bytes, owner, 'a .sog file')
    file = (name) => {
      const entry = zip.get(partName(name))
      return entry ? readEntry(bytes, entry, owner) : fail(owner, `the .sog has no '${name}' in it`)
    }
  } else if (beside) {
    file = beside
  } else {
    return fail(owner, "this is an unbundled SOG's meta.json - its images are files beside it, so it loads from its url, not from its bytes")
  }
  const meta = json(bytes[0] === 0x50 ? await file('meta.json') : bytes, owner)
  const v3 = meta.version === 3
  if (meta.version !== 2 && !v3) {
    fail(owner, meta.version === undefined ? 'its meta.json has no version - an early SOG; re-save it with SuperSplat or splat-transform' : `it is SOG version ${meta.version} - versions 2 and 3 are read`)
  }
  if (meta.model === '2dgs') fail(owner, "it is a 2D Gaussian (2DGS) capture, which isn't drawn")
  const count = meta.count
  if (!Number.isInteger(count) || count < 1) fail(owner, `its meta.json gives ${count} splats`)
  // what the images are read by: each part's files, and the tables their bytes look up
  const part = (/** @type {string} */ name, /** @type {number} */ files, /** @type {boolean} */ table) => {
    const p = meta[name]
    const whole = p && Array.isArray(p.files) && p.files.length >= files && p.files.every((/** @type {unknown} */ f) => typeof f === 'string') && (!table || (Array.isArray(p.codebook) && p.codebook.length >= 256))
    if (!whole) fail(owner, `its meta.json's '${name}' is missing, or lacks its ${files > 1 ? `${files} files` : 'file'}${table ? ' or its table of 256 values' : ''} - the SOG is damaged`)
  }
  part('means', 2, false)
  part('scales', 1, true)
  part('quats', 1, false)
  part('sh0', 1, true)
  if (meta.shN) part('shN', 2, true)
  if (![meta.means.mins, meta.means.maxs].every((r) => Array.isArray(r) && r.length >= 3 && r.every(Number.isFinite))) fail(owner, "its meta.json's 'means' has no range (mins and maxs) - the SOG is damaged")

  /** An image's RGBA bytes, checked to have a pixel a splat. @param {{ files: string[] }} part @param {number} i */
  const image = async (part, i = 0) => {
    const { width, height, data } = decodeWebP(await file(part.files[i]), owner)
    if (width * height < count) fail(owner, `'${part.files[i]}' is ${width} x ${height} - too small for ${count.toLocaleString('en')} splats`)
    return data
  }
  const wantSH = Boolean(meta.shN) && maxDegree > 0
  const [low, high, scales, quats, sh0, palette, labels] = await Promise.all([
    image(meta.means, 0),
    image(meta.means, 1),
    image(meta.scales),
    image(meta.quats),
    image(meta.sh0),
    wantSH ? file(meta.shN.files[0]).then((b) => decodeWebP(b, owner)) : null,
    wantSH ? image(meta.shN, 1) : null,
  ])
  // the bands it has, from the palette's width: 64 entries a row, each its coefficients side by side
  const bands = palette ? COEFFICIENTS.indexOf(palette.width / 64) : 0
  if (bands < 1 && palette) fail(owner, `its harmonics palette is ${palette.width} wide - not 64 entries of 3, 8, 15 or 24 coefficients`)
  const degree = Math.min(maxDegree, 3, bands)

  const d = splatData(count, degree)
  d.antialiased = meta.model === 'antialiased'
  const { mins, maxs } = meta.means, scaleBook = meta.scales.codebook, colourBook = meta.sh0.codebook
  for (let i = 0, o = 0; i < count; i++, o += 4) {
    for (let a = 0; a < 3; a++) {
      // 16 bits across the two images, along the range, then out of its log
      const n = mins[a] + ((maxs[a] - mins[a]) * ((high[o + a] << 8) | low[o + a])) / 65535
      d.positions[i * 3 + a] = Math.sign(n) * (Math.exp(Math.abs(n)) - 1)
      d.scales[i * 3 + a] = Math.exp(scaleBook[scales[o + a]])
      d.colors[i * 3 + a] = 0.5 + colourBook[sh0[o + a]] * SH_C0
    }
    const alpha = sh0[o + 3]
    d.opacities[i] = v3 ? Math.min(1, (alpha / 204) ** 2) : alpha / 255
    turn(d.rotations, i * 4, quats, o, v3, owner)
  }
  if (degree) harmonics(d, meta.shN.codebook, /** @type {{ width: number, data: Uint8Array }} */ (palette), /** @type {Uint8Array} */ (labels), bands, v3, owner)
  return d
}

/** @param {Uint8Array} bytes @param {string} owner */
function json(bytes, owner) {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch (e) {
    return fail(owner, `its meta.json isn't JSON (${/** @type {Error} */ (e).message})`)
  }
}

/**
 * A splat's turn as x, y, z, w. v3: three bytes, a rotation vector whose length is the turn over a
 * half turn. v2: the three smallest of w, x, y, z, and which was left out in the fourth byte.
 * @param {Float32Array} out @param {number} at @param {Uint8Array} q @param {number} o @param {boolean} v3 @param {string} owner
 */
function turn(out, at, q, o, v3, owner) {
  let w, x, y, z
  if (v3) {
    const px = (q[o] - 128) / 127, py = (q[o + 1] - 128) / 127, pz = (q[o + 2] - 128) / 127
    const r = Math.hypot(px, py, pz), half = (Math.PI / 2) * r, k = r > 0 ? Math.sin(half) / r : 0
    ;[w, x, y, z] = [Math.cos(half), px * k, py * k, pz * k]
  } else {
    const a = (q[o] / 255 - 0.5) * Math.SQRT2, b = (q[o + 1] / 255 - 0.5) * Math.SQRT2, c = (q[o + 2] / 255 - 0.5) * Math.SQRT2
    const left = Math.sqrt(Math.max(0, 1 - a * a - b * b - c * c)), mode = q[o + 3] - 252
    if (mode === 0) [w, x, y, z] = [left, a, b, c]
    else if (mode === 1) [w, x, y, z] = [a, left, b, c]
    else if (mode === 2) [w, x, y, z] = [a, b, left, c]
    else if (mode === 3) [w, x, y, z] = [a, b, c, left]
    else return fail(owner, `a splat's turn is marked ${q[o + 3]} - the SOG is damaged`)
  }
  out[at] = x
  out[at + 1] = y
  out[at + 2] = z
  out[at + 3] = w
}

/**
 * The higher harmonics, each splat's from the palette entry its label picks: the palette's rows hold
 * 64 entries, each its coefficients side by side, a pixel a coefficient (r, g, b each an index into the
 * shared table). Kept as bytes, as SplatData has them; a fourth band (v3) is left off.
 * @param {SplatData} d @param {number[]} codebook @param {{ width: number, data: Uint8Array }} palette
 * @param {Uint8Array} labels @param {number} bands @param {boolean} v3 @param {string} owner
 */
function harmonics(d, codebook, palette, labels, bands, v3, owner) {
  const own = COEFFICIENTS[bands], keep = shCoefficients(d.shDegree), sh = /** @type {Uint8Array} */ (d.sh)
  const asByte = Uint8Array.from(codebook, shByte)
  const entries = (64 * palette.data.length) / 4 / palette.width
  for (let i = 0, o = 0; i < d.count; i++, o += 4) {
    const n = labels[o] | (labels[o + 1] << 8) | (v3 ? labels[o + 2] << 16 : 0)
    if (n >= entries) fail(owner, `a splat's harmonics are palette entry ${n}, past the palette's end - the SOG is damaged`)
    const row = (Math.floor(n / 64) * palette.width + (n % 64) * own) * 4
    for (let c = 0; c < keep; c++) {
      const p = row + c * 4, s = (i * keep + c) * 3
      sh[s] = asByte[palette.data[p]]
      sh[s + 1] = asByte[palette.data[p + 1]]
      sh[s + 2] = asByte[palette.data[p + 2]]
    }
  }
}
