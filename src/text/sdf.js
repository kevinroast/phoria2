// Distance fields for text drawn on the GPU (GPU labels, Text): a glyph as the browser draws it - its
// coverage, 0-255 a pixel - turned into how far each pixel is from the glyph's edge. The shader cuts
// the edge at any size from that, sharp, and draws a halo further out. Exact Euclidean distances, by
// the two-pass transform of Felzenszwalb and Huttenlocher (rows, then columns), with a pixel the edge
// passes through counted as part way across it, by its coverage - so the edge sits where the
// antialiased drawing put it, not on the pixel grid. A browser's text isn't covered in proportion to
// its area - it is made bolder and crisper - which puts the edge up to half a pixel out and bumps it
// pixel by pixel, plain once text is drawn large; so the atlas draws glyphs twice as large, makes
// their field there and averages it down, which cuts that to a quarter.

const FAR = 1e20

/**
 * The distance field of a glyph's coverage: each pixel 0-255, 128 on the edge, higher inside, lower
 * outside, reaching 0 and 255 `spread` pixels out and in.
 * @param {ArrayLike<number>} coverage 0-255 a pixel, rows from the top - `scale` times the field's size
 *   each way when drawn larger
 * @param {number} width @param {number} height the field's size
 * @param {number} spread pixels from the edge to the ends of the range
 * @param {Uint8Array} [out] where to write it (width x height)
 * @param {number} [scale] how much larger the coverage is drawn (default 1): its field made at that
 *   size, each block of it averaged into a pixel
 * @returns {Uint8Array}
 */
export function distanceField(coverage, width, height, spread, out = new Uint8Array(width * height), scale = 1) {
  const s = Math.max(1, Math.round(scale))
  const d = signedDistances(coverage, width * s, height * s)
  const W = width * s
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) sum += d[(y * s + j) * W + x * s + i]
      const v = 0.5 - sum / (s * s * s) / (2 * spread)
      out[y * width + x] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255)
    }
  }
  return out
}

/**
 * How far each pixel is from the coverage's edge, in its pixels - positive outside.
 * @param {ArrayLike<number>} coverage @param {number} width @param {number} height
 * @returns {Float64Array}
 */
function signedDistances(coverage, width, height) {
  const n = width * height
  // squared distance to the nearest pixel inside (for those out) and outside (for those in); a pixel
  // the edge crosses starts part of a pixel from it, by its coverage
  const toInside = new Float64Array(n), toOutside = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const a = coverage[i] / 255
    if (a >= 1) {
      toInside[i] = 0
      toOutside[i] = FAR
    } else if (a <= 0) {
      toInside[i] = FAR
      toOutside[i] = 0
    } else {
      const d = 0.5 - a
      toInside[i] = d > 0 ? d * d : 0
      toOutside[i] = d < 0 ? d * d : 0
    }
  }
  const size = Math.max(width, height)
  const scratch = { d: new Float64Array(size), v: new Int32Array(size), z: new Float64Array(size + 1) }
  transform(toInside, width, height, scratch)
  transform(toOutside, width, height, scratch)
  for (let i = 0; i < n; i++) toInside[i] = Math.sqrt(toInside[i]) - Math.sqrt(toOutside[i])
  return toInside
}

/**
 * Squared distances, in place: each value becomes the least of (its own offset squared plus the value
 * there) over the grid - rows first, then columns.
 * @param {Float64Array} grid @param {number} width @param {number} height
 * @param {{ d: Float64Array, v: Int32Array, z: Float64Array }} scratch
 */
function transform(grid, width, height, scratch) {
  for (let y = 0; y < height; y++) line(grid, y * width, 1, width, scratch)
  for (let x = 0; x < width; x++) line(grid, x, width, height, scratch)
}

/**
 * One row or column: the lower envelope of the parabolas rooted at each sample.
 * @param {Float64Array} f @param {number} offset @param {number} stride @param {number} length
 * @param {{ d: Float64Array, v: Int32Array, z: Float64Array }} scratch
 */
function line(f, offset, stride, length, { d, v, z }) {
  let k = 0
  v[0] = 0
  z[0] = -FAR
  z[1] = FAR
  for (let q = 1; q < length; q++) {
    const fq = f[offset + q * stride]
    // drop the parabolas this one lies under from where they took over (the first's is -FAR: never)
    let r = v[k]
    let s = (fq - f[offset + r * stride] + q * q - r * r) / (2 * (q - r))
    while (s <= z[k]) {
      k--
      r = v[k]
      s = (fq - f[offset + r * stride] + q * q - r * r) / (2 * (q - r))
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = FAR
  }
  for (let q = 0, j = 0; q < length; q++) {
    while (z[j + 1] < q) j++
    const r = v[j]
    d[q] = (q - r) * (q - r) + f[offset + r * stride]
  }
  for (let q = 0; q < length; q++) f[offset + q * stride] = d[q]
}
