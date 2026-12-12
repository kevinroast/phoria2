// Writes test/fixtures/webp: the pictures in test/webp-pictures.js as lossless WebP, by libwebp
// (through sharp, which the glTF tools bring), for the WebP decoder's tests to read back exactly.
// usage: node scripts/webp-fixtures.mjs
import { writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { PICTURES, pixels } from '../test/webp-pictures.js'

for (const [name, p] of Object.entries(PICTURES)) {
  const file = await sharp(Buffer.from(pixels(p)), { raw: { width: p.width, height: p.height, channels: 4 } })
    .webp({ lossless: true, effort: p.effort, exact: true })
    .toBuffer()
  writeFileSync(new URL(`../test/fixtures/webp/${name}.webp`, import.meta.url), file)
  console.log(`${name}.webp`, file.length, 'bytes')
}
