// GPU text, its first two pieces (src/text): the distance field of a glyph's coverage (sdf.js), the
// atlas that packs glyphs into pages (atlas.js), and laying text out from it (layout.js) - all
// without a canvas, from a stand-in rasteriser drawing boxes.
import { describe, expect, it } from 'vitest'
import { distanceField } from '../src/text/sdf.js'
import { GlyphAtlas, PAGE, RASTER, SPREAD } from '../src/text/atlas.js'
import { layoutText } from '../src/text/layout.js'

const font = { style: 'normal', weight: '400', family: 'Test' }

/**
 * A rasteriser drawing each character as a solid box `ink` pixels wide (and 30 tall), its advance
 * from a table; 'AV' kerns 4 pixels closer.
 */
function boxes({ advance = { ' ': 12 }, ink = 20, kern = { AV: -4 } } = {}) {
  const calls = { glyph: 0 }
  const adv = (c) => advance[c] ?? 24
  return {
    calls,
    glyph(char) {
      calls.glyph++
      if (char === ' ') return { width: 0, height: 0, coverage: [], left: 0, top: 0, advance: adv(char) }
      const w = ink + 2 * SPREAD, h = 30 + 2 * SPREAD
      const coverage = new Uint8Array(w * h)
      for (let y = SPREAD; y < h - SPREAD; y++) coverage.fill(255, y * w + SPREAD, y * w + w - SPREAD)
      return { width: w, height: h, coverage, left: -SPREAD, top: 30 + SPREAD, advance: adv(char) }
    },
    advance(text) {
      let w = 0
      const chars = Array.from(text)
      chars.forEach((c, i) => { w += adv(c) + (i + 1 < chars.length ? kern[c + chars[i + 1]] ?? 0 : 0) })
      return w
    },
    metrics: () => ({ ascent: 36, descent: 12 }),
  }
}

describe('distance fields', () => {
  // a 10 x 10 square in the middle of 30 x 30, its edges on whole pixels
  const square = () => {
    const c = new Uint8Array(30 * 30)
    for (let y = 10; y < 20; y++) c.fill(255, y * 30 + 10, y * 30 + 20)
    return c
  }

  it('is high inside, low outside, and halfway at the edge, by distance from it', () => {
    const f = distanceField(square(), 30, 30, 8)
    const at = (x, y) => f[y * 30 + x]
    // the middle is 5 pixels in: more than half; the corner of the image far outside: 0
    expect(at(15, 15)).toBeGreaterThan(200)
    expect(at(0, 0)).toBe(0)
    // either side of the edge between pixels 9 and 10, about half a pixel from it
    expect(Math.abs(at(9, 15) + at(10, 15) - 255)).toBeLessThanOrEqual(2)
    // further out, lower - one step a pixel of 255 / (2 x 8)
    expect(at(8, 15) - at(7, 15)).toBeCloseTo(16, -0.5)
    // exact distances: a diagonal neighbour of the corner is sqrt(2) out, not 2
    const corner = at(8, 8), side = at(8, 15)
    expect(corner).toBeGreaterThan(at(7, 15))
    expect(corner).toBeLessThan(side)
  })

  it('puts the edge of a partly covered pixel part way across it', () => {
    const half = square()
    // the column left of the square half covered: the edge moves half a pixel out
    for (let y = 10; y < 20; y++) half[y * 30 + 9] = 128
    const f = distanceField(half, 30, 30, 8), g = distanceField(square(), 30, 30, 8)
    expect(f[15 * 30 + 9]).toBeGreaterThan(g[15 * 30 + 9])
    expect(Math.abs(f[15 * 30 + 9] - 128)).toBeLessThanOrEqual(2)
  })

  it('makes the field from coverage drawn larger, averaged back to its size', () => {
    // the same square drawn twice as large: the edge where it was, between columns 9 and 10
    const big = new Uint8Array(60 * 60)
    for (let y = 20; y < 40; y++) for (let x = 20; x < 40; x++) big[y * 60 + x] = 255
    const f = distanceField(big, 30, 30, 8, undefined, 2), g = distanceField(square(), 30, 30, 8)
    const at = (/** @type {Uint8Array} */ field, /** @type {number} */ x) => field[15 * 30 + x]
    expect(Math.abs(at(f, 9) + at(f, 10) - 255)).toBeLessThanOrEqual(1)
    // and nearer the true distance: column 9's centre is half a pixel out (119.5) - a field made
    // centre to centre counts it a whole pixel at 1x, three quarters at 2x
    expect(Math.abs(at(f, 9) - 119.5)).toBeLessThan(Math.abs(at(g, 9) - 119.5))
    // a pixel partly covered at 2x moves the edge out
    for (let y = 20; y < 40; y++) big[y * 60 + 19] = 128
    expect(at(distanceField(big, 30, 30, 8, undefined, 2), 9)).toBeGreaterThan(at(f, 9))
  })

  it('stays in range for nothing and for everything', () => {
    expect(distanceField(new Uint8Array(16), 4, 4, 4).every((v) => v === 0)).toBe(true)
    expect(distanceField(new Uint8Array(16).fill(255), 4, 4, 4).every((v) => v === 255)).toBe(true)
  })
})

describe('the glyph atlas', () => {
  it('makes each glyph once, and gives a space an advance and nothing to draw', () => {
    const r = boxes()
    const atlas = new GlyphAtlas(r)
    const a = atlas.glyph('A', font)
    expect(atlas.glyph('A', font)).toBe(a)
    expect(r.calls.glyph).toBe(1)
    expect(a).toMatchObject({ page: 0, width: 20 + 2 * SPREAD, height: 30 + 2 * SPREAD, advance: 24 })
    expect(atlas.glyph(' ', font)).toMatchObject({ page: -1, advance: 12 })
    // another font is another glyph
    atlas.glyph('A', { ...font, weight: '700' })
    expect(r.calls.glyph).toBe(3)
  })

  it('packs glyphs without overlapping, onto new pages when one is full, and marks what changed', () => {
    const atlas = new GlyphAtlas(boxes())
    const per = Math.floor(PAGE / (20 + 2 * SPREAD + 1)) * Math.floor(PAGE / (30 + 2 * SPREAD + 1))
    const glyphs = Array.from({ length: per + 10 }, (_, i) => atlas.glyph(String.fromCodePoint(0x4e00 + i), font))
    expect(atlas.pages).toHaveLength(2)
    expect(glyphs.filter((g) => g.page === 1)).toHaveLength(10)
    const first = glyphs.filter((g) => g.page === 0)
    for (const g of first) {
      expect(g.x + g.width).toBeLessThanOrEqual(PAGE)
      expect(g.y + g.height).toBeLessThanOrEqual(PAGE)
    }
    // no two share a texel
    const taken = new Set()
    for (const g of first.slice(0, 200)) {
      for (let y = g.y; y < g.y + g.height; y += 7) for (let x = g.x; x < g.x + g.width; x += 7) {
        expect(taken.has(y * PAGE + x)).toBe(false)
        taken.add(y * PAGE + x)
      }
    }
    // the glyph's field is in the page: high in its middle
    const g = glyphs[0]
    expect(atlas.pages[0].data[(g.y + (g.height >> 1)) * PAGE + g.x + (g.width >> 1)]).toBeGreaterThan(200)
    // each page's version counts the glyphs put on it, for the drawers to send it again
    expect(atlas.pages.map((p) => p.version)).toEqual(atlas.pages.map((_, i) => glyphs.filter((x) => x.page === i).length))
    expect(atlas.version).toBe(per + 10)
  })

  it('kerns as the font does, from the width of the pair', () => {
    const atlas = new GlyphAtlas(boxes())
    expect(atlas.kern('A', 'V', font)).toBe(-4)
    expect(atlas.kern('V', 'A', font)).toBe(0)
  })
})

describe('laying out text', () => {
  const atlas = () => new GlyphAtlas(boxes())
  // at RASTER px a raster pixel is a pixel
  const style = { font, size: RASTER }

  it('places each glyph along the line by its advance, kerning included, and sizes the block', () => {
    const block = layoutText(atlas(), 'AVA', style)
    expect(block.glyphs.map((g) => g.x)).toEqual([-SPREAD, 24 - 4 - SPREAD, 48 - 4 - SPREAD])
    expect(block.width).toBe(72 - 4)
    expect(block.lines).toBe(1)
    expect(block.height).toBeCloseTo(RASTER * 1.2)
    // each glyph's top: its baseline less its top, the line's height shared out round the font's
    const baseline = (RASTER * 1.2 - 48) / 2 + 36
    expect(block.glyphs[0].y).toBeCloseTo(baseline - 30 - SPREAD)
  })

  it('scales with the size', () => {
    const block = layoutText(atlas(), 'AA', { font, size: RASTER / 2 })
    expect(block.width).toBe(24)
    expect(block.glyphs[1]).toMatchObject({ x: (24 - SPREAD) / 2, width: (20 + 2 * SPREAD) / 2 })
  })

  it('breaks lines at newlines, wraps at spaces to a width, and aligns each line', () => {
    const lines = layoutText(atlas(), 'AA\nA', style)
    expect(lines.lines).toBe(2)
    expect(lines.width).toBe(48)
    // a space is 12: 'AA AA' is 108 wide - at 100 the second AA starts the next line, the A after it
    const wrapped = layoutText(atlas(), 'AA AA A', { ...style, maxWidth: 100 })
    expect(wrapped.lines).toBe(2)
    expect(wrapped.width).toBe(48 + 12 + 24)
    expect(layoutText(atlas(), 'AA AA A', { ...style, maxWidth: 110 }).width).toBe(108)
    // a word wider than the block runs over rather than breaking
    expect(layoutText(atlas(), 'AAAAAA', { ...style, maxWidth: 50 }).lines).toBe(1)
    const centred = layoutText(atlas(), 'AA\nA', { ...style, align: 'center' })
    expect(centred.glyphs[2].x).toBe(12 - SPREAD)
    const right = layoutText(atlas(), 'AA\nA', { ...style, align: 'right' })
    expect(right.glyphs[2].x).toBe(24 - SPREAD)
  })

  it('runs spaces together, and counts none at either end of a line', () => {
    const plain = layoutText(atlas(), 'AA A', style)
    expect(layoutText(atlas(), 'AA   A', style).width).toBe(plain.width)
    expect(layoutText(atlas(), ' AA A ', style).width).toBe(plain.width)
    // so a trailing space doesn't move a centred line
    const centre = { ...style, align: /** @type {const} */ ('center') }
    const at = (/** @type {string} */ t) => layoutText(atlas(), t, centre).glyphs.map((g) => g.x)
    expect(at('AA \nA ')).toEqual(at('AA\nA'))
  })

  it('takes characters outside the basic plane whole', () => {
    expect(layoutText(atlas(), '𝔸𝔸', style).glyphs).toHaveLength(2)
  })
})
