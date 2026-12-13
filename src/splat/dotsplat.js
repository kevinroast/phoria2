// .splat - antimatter15's format, and the web's first: 32 bytes a splat, no header. A centre and the
// radii as floats, the colour and opacity as bytes (the colour already its first harmonic's), the turn
// as four bytes w, x, y, z. No view-dependent colour. Written from the training's .ply as it was, so y
// down and z forward.
import { fail } from '../validate.js'
import { LITTLE_ENDIAN, splatData } from './data.js'

/** @import { SplatData } from './data.js' */

const ROW = 32

/**
 * @param {Uint8Array} bytes @param {string} owner
 * @returns {SplatData}
 */
export function read(bytes, owner) {
  if (bytes.length % ROW) fail(owner, `a .splat file is 32 bytes a splat - this one is ${bytes.length} bytes, ${bytes.length % ROW} over a whole number of them: is it cut short, or another format?`)
  const count = bytes.length / ROW
  if (!count) fail(owner, 'the .splat file is empty')
  const d = splatData(count)
  const { positions, scales, colors, opacities, rotations } = d
  // a splat's first six numbers are floats, eight to a row: read through one view of the file where
  // its bytes are in this machine's order and start on a 4-byte boundary, else a value at a time
  const floats = LITTLE_ENDIAN && bytes.byteOffset % 4 === 0 ? new Float32Array(bytes.buffer, bytes.byteOffset, count * 8) : null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0, o = 0, i3 = 0, i4 = 0; i < count; i++, o += ROW, i3 += 3, i4 += 4) {
    if (floats) {
      const f = i * 8
      positions[i3] = floats[f]
      positions[i3 + 1] = floats[f + 1]
      positions[i3 + 2] = floats[f + 2]
      scales[i3] = floats[f + 3]
      scales[i3 + 1] = floats[f + 4]
      scales[i3 + 2] = floats[f + 5]
    } else {
      for (let k = 0; k < 3; k++) {
        positions[i3 + k] = view.getFloat32(o + k * 4, true)
        scales[i3 + k] = view.getFloat32(o + 12 + k * 4, true)
      }
    }
    colors[i3] = bytes[o + 24] / 255
    colors[i3 + 1] = bytes[o + 25] / 255
    colors[i3 + 2] = bytes[o + 26] / 255
    opacities[i] = bytes[o + 27] / 255
    // w, x, y, z as (q x 128 + 128): kept as x, y, z, w, made whole again
    const w = (bytes[o + 28] - 128) / 128, x = (bytes[o + 29] - 128) / 128, y = (bytes[o + 30] - 128) / 128, z = (bytes[o + 31] - 128) / 128
    const len = Math.sqrt(x * x + y * y + z * z + w * w) || 1
    rotations[i4] = x / len
    rotations[i4 + 1] = y / len
    rotations[i4 + 2] = z / len
    rotations[i4 + 3] = w / len
  }
  return d
}
