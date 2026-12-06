// Laying out text drawn on the GPU: a string, a font and a size to glyphs placed in a block - lines
// broken at '\n' and wrapped at spaces to a width, each line aligned, the font's own kerning between
// letters. Spaces run together and none count at either end of a line, as HTML shows them. Pure arithmetic over the atlas's measurements, in whatever units the size is in (CSS
// pixels for a label, world units for a Text). Text needing shaping - Arabic, the Indic scripts -
// isn't laid out properly here: one glyph a code point, left to right.
import { RASTER } from './atlas.js'

/** @import { FontFace, Glyph, GlyphAtlas } from './atlas.js' */

/**
 * @typedef {object} TextStyle
 * @property {FontFace} font
 * @property {number} size the font size (an em), in the units the block is wanted in
 * @property {number} [lineHeight] a line's height, times the size (default 1.2)
 * @property {number} [maxWidth] wrap at spaces to fit this width (default: only at '\n')
 * @property {'left' | 'center' | 'right'} [align] each line within the block (default 'left')
 */

/**
 * A glyph placed in a block: its quad's top-left corner and size, y down from the block's top.
 * @typedef {{ glyph: Glyph, x: number, y: number, width: number, height: number }} PlacedGlyph
 */

/**
 * @typedef {object} TextBlock
 * @property {PlacedGlyph[]} glyphs those with something to draw
 * @property {number} width the widest line
 * @property {number} height every line's height
 * @property {number} lines
 */

/**
 * Lay out text in a block.
 * @param {GlyphAtlas} atlas @param {string} text @param {TextStyle} style
 * @returns {TextBlock}
 */
export function layoutText(atlas, text, { font, size, lineHeight = 1.2, maxWidth = Infinity, align = 'left' }) {
  const s = size / RASTER
  const wrap = maxWidth / s
  const space = atlas.glyph(' ', font).advance
  /** @type {{ chars: string[], width: number }[]} lines, in raster pixels */
  const lines = []
  for (const paragraph of text.split('\n')) {
    let line = { chars: /** @type {string[]} */ ([]), width: 0 }
    for (const word of paragraph.split(' ')) {
      // spaces run together: a run of them, or one at either end, makes no empty word
      if (!word) continue
      const chars = Array.from(word)
      const width = runWidth(atlas, chars, font)
      // a word that doesn't fit goes on a new line - unless it is the line's first: a word wider than
      // the block runs over
      if (line.chars.length && line.width + space + width > wrap) {
        lines.push(line)
        line = { chars: [], width: 0 }
      }
      if (line.chars.length) {
        line.chars.push(' ')
        line.width += space
      }
      for (const c of chars) line.chars.push(c)
      line.width += width
    }
    lines.push(line)
  }
  const widest = Math.max(0, ...lines.map((l) => l.width))
  const { ascent, descent } = atlas.metrics(font)
  // the line's height shared out above and below the font's own, as CSS does
  const box = lineHeight * size, baseline = (box - (ascent + descent) * s) / 2 + ascent * s
  /** @type {PlacedGlyph[]} */
  const glyphs = []
  lines.forEach((line, i) => {
    const start = align === 'center' ? (widest - line.width) / 2 : align === 'right' ? widest - line.width : 0
    const y = i * box + baseline
    let pen = start
    for (let k = 0; k < line.chars.length; k++) {
      const g = atlas.glyph(line.chars[k], font)
      if (g.page >= 0) glyphs.push({ glyph: g, x: (pen + g.left) * s, y: y - g.top * s, width: g.width * s, height: g.height * s })
      pen += g.advance + (k + 1 < line.chars.length ? atlas.kern(line.chars[k], line.chars[k + 1], font) : 0)
    }
  })
  return { glyphs, width: widest * s, height: lines.length * box, lines: lines.length }
}

/**
 * A run's width in raster pixels: its advances and the kerning between them.
 * @param {GlyphAtlas} atlas @param {string[]} chars @param {FontFace} font
 */
function runWidth(atlas, chars, font) {
  let w = 0
  for (let k = 0; k < chars.length; k++) {
    w += atlas.glyph(chars[k], font).advance
    if (k + 1 < chars.length) w += atlas.kern(chars[k], chars[k + 1], font)
  }
  return w
}
