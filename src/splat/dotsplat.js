// .splat - antimatter15's format, and the web's first: 32 bytes a splat, no header. A centre and the
// radii as floats, the colour and opacity as bytes (the colour already its first harmonic's), the turn
// as four bytes w, x, y, z. No view-dependent colour. Written from the training's .ply as it was, so y
// down and z forward.
import { fail } from '../validate.js'
import { splatData } from './data.js'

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
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < count; i++) {
    const o = i * ROW
    for (let k = 0; k < 3; k++) {
      d.positions[i * 3 + k] = view.getFloat32(o + k * 4, true)
      d.scales[i * 3 + k] = view.getFloat32(o + 12 + k * 4, true)
      d.colors[i * 3 + k] = bytes[o + 24 + k] / 255
    }
    d.opacities[i] = bytes[o + 27] / 255
    // w, x, y, z as (q x 128 + 128): kept as x, y, z, w, made whole again
    const w = (bytes[o + 28] - 128) / 128, x = (bytes[o + 29] - 128) / 128, y = (bytes[o + 30] - 128) / 128, z = (bytes[o + 31] - 128) / 128
    const len = Math.hypot(x, y, z, w) || 1
    d.rotations[i * 4] = x / len
    d.rotations[i * 4 + 1] = y / len
    d.rotations[i * 4 + 2] = z / len
    d.rotations[i * 4 + 3] = w / len
  }
  return d
}
