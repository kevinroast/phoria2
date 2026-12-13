// A Gaussian splat capture as plain arrays - what every format is read into, and what Splats draws.
// Each splat is a soft ellipsoid: a centre, a size along each of its axes and a turn (together its
// shape), an opacity, and a colour - plus, where kept, the spherical harmonics that shift the colour
// with the direction it is seen from.

/**
 * @typedef {object} SplatData
 * @property {number} count
 * @property {Float32Array} positions centres, 3 a splat
 * @property {Float32Array} scales the ellipsoid's radii along its own axes (one standard deviation), 3 a splat
 * @property {Float32Array} rotations its turn, a unit quaternion x, y, z, w a splat
 * @property {Float32Array} opacities 0-1
 * @property {Float32Array} colors the colour seen straight on - 0.5 + C0 x its first harmonic - sRGB as
 *   trained, which can stray a little outside 0-1, 3 a splat
 * @property {Uint8Array | null} sh the higher harmonics, when kept: (degree + 1)² - 1 coefficients a
 *   splat, each r, g, b - a byte each, as SPZ stores them: the coefficient is (byte - 128) / 128 (see
 *   {@link shByte}). A quarter of the memory floats take, with no difference to see
 * @property {number} shDegree 0-3: how many bands of them are kept
 * @property {boolean} antialiased trained with the mip-splatting filter (SPZ says so)
 */

/** The first harmonic's constant: a colour is 0.5 + SH_C0 x its coefficient. */
export const SH_C0 = 0.28209479177387814

/** Coefficients a splat has, each r, g, b, beyond the first band, for a degree. @param {number} degree */
export const shCoefficients = (degree) => (degree + 1) ** 2 - 1

/** A higher harmonic's coefficient as the byte it is kept as: 128 + 128 x it, held to 0-255. @param {number} v */
export const shByte = (v) => Math.max(0, Math.min(255, Math.round(v * 128) + 128))

/**
 * Arrays for this many splats.
 * @param {number} count @param {number} shDegree @returns {SplatData}
 */
export function splatData(count, shDegree = 0) {
  return {
    count,
    positions: new Float32Array(count * 3),
    scales: new Float32Array(count * 3),
    rotations: new Float32Array(count * 4),
    opacities: new Float32Array(count),
    colors: new Float32Array(count * 3),
    sh: shDegree > 0 ? new Uint8Array(count * shCoefficients(shDegree) * 3) : null,
    shDegree,
    antialiased: false,
  }
}

export const sigmoid = (/** @type {number} */ x) => 1 / (1 + Math.exp(-x))

// Which of x, y and z each higher harmonic is odd in, in the order the formats store them (degree 1:
// y, z, x; degree 2: xy, yz, 3z²-1, xz, x²-y²; degree 3 ...) - a bit each, 1 x, 2 y, 4 z. Turning a capture
// half round an axis negates the two others, and so each coefficient odd in an odd number of them.
const SH_ODD = [2, 4, 1, 3, 6, 0, 5, 0, 2, 7, 2, 4, 1, 4, 1]

/** Does this machine keep a number's low byte first? (Every browser's does.) */
export const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

/**
 * Turn a capture its file's way up to the scene's (Y up), and scale it - in place.
 * 'y': as it is (SPZ, glTF). '-y': y down and z forward, as COLMAP and so the training's .ply and .splat
 * files have it - turned half round x. 'z': Z up - turned a quarter round x.
 * @param {SplatData} d @param {'y' | '-y' | 'z'} up @param {number} scale
 * @returns {boolean} whether higher harmonics were let go (a quarter turn would need them rotated)
 */
export function orient(d, up, scale) {
  const { count, positions: p, rotations: q, scales: s } = d
  let dropped = false
  if (up === '-y') {
    // (x, y, z) -> (x, -y, -z); a rotation's axis likewise, so its quaternion's y and z negate
    for (let i = 0; i < count; i++) {
      p[i * 3 + 1] = -p[i * 3 + 1]
      p[i * 3 + 2] = -p[i * 3 + 2]
      q[i * 4 + 1] = -q[i * 4 + 1]
      q[i * 4 + 2] = -q[i * 4 + 2]
    }
    if (d.sh) {
      // the coefficients odd in just one of y and z change sign: where their bytes are in a splat's
      // run, and each byte negated - 128 - (b - 128), which 0 has no byte for - looked up
      const k = shCoefficients(d.shDegree), run = k * 3, sh = d.sh
      const list = []
      for (let c = 0; c < k; c++) if (((SH_ODD[c] >> 1) & 1) ^ ((SH_ODD[c] >> 2) & 1)) list.push(c * 3, c * 3 + 1, c * 3 + 2)
      const flipped = Uint8Array.from(list), flips = flipped.length
      const negated = Uint8Array.from({ length: 256 }, (_, b) => Math.min(255, 256 - b))
      for (let i = 0, base = 0; i < count; i++, base += run) {
        for (let f = 0; f < flips; f++) {
          const o = base + flipped[f]
          sh[o] = negated[sh[o]]
        }
      }
    }
  } else if (up === 'z') {
    // (x, y, z) -> (x, z, -y): a quarter turn about x, r = (-sin 45°, 0, 0, cos 45°), put before each
    // splat's own turn (r ⊗ q)
    const h = Math.SQRT1_2
    for (let i = 0; i < count; i++) {
      const y = p[i * 3 + 1]
      p[i * 3 + 1] = p[i * 3 + 2]
      p[i * 3 + 2] = -y
      const x = q[i * 4], qy = q[i * 4 + 1], z = q[i * 4 + 2], w = q[i * 4 + 3]
      q[i * 4] = h * x - h * w
      q[i * 4 + 1] = h * qy + h * z
      q[i * 4 + 2] = h * z - h * qy
      q[i * 4 + 3] = h * w + h * x
    }
    if (d.sh) {
      d.sh = null
      d.shDegree = 0
      dropped = true
    }
  }
  if (scale !== 1) {
    for (let i = 0; i < count * 3; i++) {
      p[i] *= scale
      s[i] *= scale
    }
  }
  return dropped
}
