// The lossless WebP decoder (src/splat/webp.js): libwebp's own files read back exactly.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodeWebP } from '../src/splat/webp.js'
import { webp } from './files.js'
import { PICTURES, pixels } from './webp-pictures.js'

const fixture = (/** @type {string} */ name) => new Uint8Array(readFileSync(new URL(`./fixtures/webp/${name}.webp`, import.meta.url)))

describe('lossless WebP', () => {
  for (const [name, picture] of Object.entries(PICTURES)) {
    it(`reads libwebp's ${name} picture exactly`, () => {
      const { width, height, data } = decodeWebP(fixture(name), 'test')
      expect([width, height]).toEqual([picture.width, picture.height])
      expect(data).toEqual(pixels(picture))
    })
  }

  it('reads every byte value in every channel, colour under zero alpha too', () => {
    const rgba = Uint8Array.from({ length: 256 * 4 }, (_, i) => (i * 37 + (i >> 2)) & 255)
    expect(decodeWebP(webp(16, 16, rgba), 'test').data).toEqual(rgba)
  })

  it('says what is wrong with a file it can’t read', () => {
    expect(() => decodeWebP(new Uint8Array(40), 'test')).toThrow("test: an image isn't a WebP file")
    const lossy = webp(1, 1, [1, 2, 3, 4])
    lossy.set([86, 80, 56, 32], 12) // 'VP8 '
    expect(() => decodeWebP(lossy, 'test')).toThrow(/lossy WebP, which can't hold data exactly/)
    const good = fixture('smooth')
    expect(() => decodeWebP(good.subarray(0, good.length - 200), 'test')).toThrow(/damaged/)
  })
})
