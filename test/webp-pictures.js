// The pictures test/fixtures/webp holds, encoded losslessly by libwebp (scripts/webp-fixtures.mjs) -
// chosen so its encoder reaches for each part of the format: smooth gradients for the predictor and
// colour transforms, few colours for a palette (packed 8, 4 and 2 to a byte, and not), repeats for
// copies, tiles and a noisy photo-like gradient for the colour cache and several groups of codes,
// colour under zero alpha kept exactly, and noise for codes of every length.

/** @typedef {{ width: number, height: number, effort: number, pixel: (x: number, y: number, random: () => number) => number[] }} Picture */

/** @type {Record<string, Picture>} */
export const PICTURES = {
  noise: { width: 37, height: 23, effort: 6, pixel: (x, y, random) => [random() * 256, random() * 256, random() * 256, random() * 256] },
  smooth: { width: 64, height: 48, effort: 6, pixel: (x, y) => [128 + 100 * Math.sin(x / 7), 128 + 100 * Math.cos(y / 5), 128 + 60 * Math.sin((x + y) / 9), 200 + 55 * Math.sin(x / 3)] },
  'zero-alpha': { width: 41, height: 29, effort: 4, pixel: (x, y) => [x * 7, y * 3, 99, (x + y) % 3 ? 0 : 255] },
  'two-colours': { width: 50, height: 9, effort: 6, pixel: (x, y) => ((x ^ y) & 4 ? [255, 0, 0, 255] : [0, 0, 255, 255]) },
  'four-colours': { width: 33, height: 17, effort: 6, pixel: (x, y) => [[10, 20, 30, 255], [200, 0, 0, 255], [0, 200, 0, 128], [9, 9, 9, 0]][(x * 3 + y) % 4] },
  'twelve-colours': { width: 29, height: 11, effort: 6, pixel: (x, y) => [((x + y) % 12) * 20, 50, 100, 255] },
  'many-colours': { width: 64, height: 32, effort: 6, pixel: (x, y, random) => colour(Math.floor(random() * 100)) },
  tiles: { width: 64, height: 64, effort: 4, pixel: (x, y) => colour(((x >> 2) * 7 + (y >> 2) * 13) % 400) },
  photo: { width: 64, height: 64, effort: 4, pixel: (x, y, random) => [128 + 100 * Math.sin(x / 7) + random() * 20, 128 + 100 * Math.cos(y / 5), 128 + 60 * Math.sin((x * y) / 90), 255] },
  repeats: { width: 120, height: 40, effort: 6, pixel: (x, y) => [(x % 5) * 50, (y % 3) * 80, 7, 255] },
  wide: { width: 1000, height: 3, effort: 0, pixel: (x, y) => [x * 3, y * 5, (x + y) * 2, 255] },
}

/** One of a fixed set of scattered colours. @param {number} i */
function colour(i) {
  return [(i * 97) % 256, (i * 57 + 31) % 256, (i * 13 + 7) % 256, 255]
}

/** A picture's RGBA bytes. @param {Picture} p @returns {Uint8Array} */
export function pixels(p) {
  let seed = 1
  const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) / 16777216
  const out = new Uint8Array(p.width * p.height * 4)
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) out.set(p.pixel(x, y, random).map((v) => Math.max(0, Math.min(255, Math.round(v)))), (y * p.width + x) * 4)
  }
  return out
}
