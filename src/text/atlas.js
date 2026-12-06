// The glyph atlas for text drawn on the GPU: each glyph drawn once by the browser - in whatever font
// the page has, web fonts included - at one raster size, turned into a distance field (sdf.js) and
// packed into pages of a single-channel texture. Text of any size samples the same glyphs. Glyphs
// are made as text first needs them, so a page of Latin labels costs a hundred glyphs and a page of
// Japanese ones the characters it uses.
import { distanceField } from './sdf.js'

/** The font size glyphs are drawn at, in pixels: text at other sizes scales them. */
export const RASTER = 48
/** How far the distance field reaches either side of a glyph's edge, in raster pixels - the widest halo. */
export const SPREAD = 8
/** A page's width and height, in texels. */
export const PAGE = 1024
// texels between packed glyphs, so filtering never reads a neighbour
const GAP = 1

/**
 * A font as the atlas keys it: what changes the shapes, not the size.
 * @typedef {{ style: string, weight: string, family: string }} FontFace
 */

/**
 * A glyph as the browser drew it, at RASTER px: its coverage, and where that sits from the pen.
 * @typedef {object} Rasterised
 * @property {number} width @property {number} height the bitmap's size, padded by SPREAD all round (0 for a space)
 * @property {ArrayLike<number>} coverage 0-255 a pixel, rows from the top
 * @property {number} left from the pen to the bitmap's left edge (negative: it starts behind the pen)
 * @property {number} top from the baseline up to the bitmap's top edge
 * @property {number} advance how far the pen moves after it
 */

/**
 * What draws glyphs and measures text for the atlas - the browser's canvas, or a stand-in in tests.
 * @typedef {object} Rasteriser
 * @property {(char: string, font: FontFace) => Rasterised} glyph
 * @property {(text: string, font: FontFace) => number} advance the width of a run, at RASTER px - pairs, for kerning
 * @property {(font: FontFace) => { ascent: number, descent: number }} metrics the font's line, at RASTER px
 */

/**
 * A glyph in the atlas: where on which page, and how it is placed - all in raster pixels.
 * @typedef {object} Glyph
 * @property {number} page -1 for one with nothing to draw (a space)
 * @property {number} x @property {number} y its corner on the page, texels
 * @property {number} width @property {number} height
 * @property {number} left @property {number} top as Rasterised
 * @property {number} advance
 */

/**
 * A page of glyphs: its texels, the shelves they are packed on, and what changed since it was last
 * sent to the GPU.
 * @typedef {object} AtlasPage
 * @property {Uint8Array} data PAGE x PAGE texels, rows from the top
 * @property {{ y: number, height: number, x: number }[]} shelves
 * @property {number} bottom where the next shelf starts
 * @property {{ x0: number, y0: number, x1: number, y1: number } | null} dirty texels changed since the last upload
 * @property {number} version
 */

/** @param {FontFace} f */
export const faceKey = (f) => `${f.style} ${f.weight} ${f.family}`

export class GlyphAtlas {
  /** @type {AtlasPage[]} */
  pages = []
  /** Changes with every glyph added. */
  version = 0
  /** @type {Map<string, Glyph>} */ #glyphs = new Map()
  /** @type {Map<string, number>} */ #kerning = new Map()
  /** @type {Map<string, { ascent: number, descent: number }>} */ #metrics = new Map()

  /** @param {Rasteriser} rasteriser */
  constructor(rasteriser) {
    this.rasteriser = rasteriser
  }

  /**
   * A character's glyph in a font, made the first time it is asked for.
   * @param {string} char one code point @param {FontFace} font
   * @returns {Glyph}
   */
  glyph(char, font) {
    const key = `${faceKey(font)}\u0000${char}`
    let g = this.#glyphs.get(key)
    if (g) return g
    const r = this.rasteriser.glyph(char, font)
    if (!r.width || !r.height) g = { page: -1, x: 0, y: 0, width: 0, height: 0, left: 0, top: 0, advance: r.advance }
    else {
      const field = distanceField(r.coverage, r.width, r.height, SPREAD)
      const [page, x, y] = this.#place(r.width, r.height)
      const p = this.pages[page]
      for (let row = 0; row < r.height; row++) p.data.set(field.subarray(row * r.width, (row + 1) * r.width), (y + row) * PAGE + x)
      p.dirty = p.dirty
        ? { x0: Math.min(p.dirty.x0, x), y0: Math.min(p.dirty.y0, y), x1: Math.max(p.dirty.x1, x + r.width), y1: Math.max(p.dirty.y1, y + r.height) }
        : { x0: x, y0: y, x1: x + r.width, y1: y + r.height }
      p.version++
      this.version++
      g = { page, x, y, width: r.width, height: r.height, left: r.left, top: r.top, advance: r.advance }
    }
    this.#glyphs.set(key, g)
    return g
  }

  /**
   * How much closer (negative) or further apart two characters sit than their advances say - the
   * font's kerning, as the browser applies it - in raster pixels.
   * @param {string} a @param {string} b @param {FontFace} font
   */
  kern(a, b, font) {
    const key = `${faceKey(font)}\u0000${a}${b}`
    let k = this.#kerning.get(key)
    if (k === undefined) {
      k = this.rasteriser.advance(a + b, font) - this.glyph(a, font).advance - this.glyph(b, font).advance
      // what measuring leaves over (sub-pixel rounding) isn't kerning
      if (Math.abs(k) < 0.05) k = 0
      this.#kerning.set(key, k)
    }
    return k
  }

  /** The font's ascent and descent at RASTER px. @param {FontFace} font */
  metrics(font) {
    const key = faceKey(font)
    let m = this.#metrics.get(key)
    if (!m) this.#metrics.set(key, m = this.rasteriser.metrics(font))
    return m
  }

  /**
   * Room for a glyph: on the first shelf of a page that is tall enough (but not much taller) with
   * space left, else on a new shelf, else on a new page.
   * @param {number} width @param {number} height
   * @returns {[number, number, number]} page, x, y
   */
  #place(width, height) {
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i]
      for (const shelf of p.shelves) {
        if (shelf.height >= height && shelf.height <= height + 8 && shelf.x + width <= PAGE) {
          const x = shelf.x
          shelf.x += width + GAP
          return [i, x, shelf.y]
        }
      }
      if (p.bottom + height <= PAGE) {
        const shelf = { y: p.bottom, height, x: width + GAP }
        p.shelves.push(shelf)
        p.bottom += height + GAP
        return [i, 0, shelf.y]
      }
    }
    this.pages.push({ data: new Uint8Array(PAGE * PAGE), shelves: [], bottom: 0, dirty: null, version: 0 })
    return this.#place(width, height)
  }
}

/**
 * The browser's canvas as a rasteriser: glyphs drawn white on clear, their coverage the alpha.
 * Null where there is no canvas to draw with (a server, a worker without OffscreenCanvas).
 * @returns {Rasteriser | null}
 */
export function canvasRasteriser() {
  /** @type {OffscreenCanvas | HTMLCanvasElement | null} */
  let canvas = null
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(RASTER * 3, RASTER * 3)
  else if (typeof document !== 'undefined') canvas = document.createElement('canvas')
  const ctx = /** @type {CanvasRenderingContext2D | null} */ (canvas?.getContext('2d', { willReadFrequently: true }) ?? null)
  if (!canvas || !ctx || typeof ctx.measureText !== 'function') return null
  // the font set last (the canvas reads it back normalised, so it is kept here); resizing the canvas
  // resets it
  let current = ''
  /** @param {FontFace} f */
  const use = (f) => {
    const font = `${f.style} ${f.weight} ${RASTER}px ${f.family}`
    if (current !== font) ctx.font = current = font
  }
  return {
    glyph(char, font) {
      use(font)
      const m = ctx.measureText(char)
      // the ink's box round the pen, a pixel more each way for the antialiasing's edge
      const l = Math.ceil(m.actualBoundingBoxLeft) + 1, r = Math.ceil(m.actualBoundingBoxRight) + 1
      const a = Math.ceil(m.actualBoundingBoxAscent) + 1, d = Math.ceil(m.actualBoundingBoxDescent) + 1
      if (l + r <= 2 || a + d <= 2 || !char.trim()) return { width: 0, height: 0, coverage: [], left: 0, top: 0, advance: m.width }
      const width = l + r + 2 * SPREAD, height = a + d + 2 * SPREAD
      if (canvas.width < width || canvas.height < height) {
        canvas.width = Math.max(canvas.width, width)
        canvas.height = Math.max(canvas.height, height)
        current = ''
        use(font)
      }
      ctx.clearRect(0, 0, width, height)
      ctx.textBaseline = 'alphabetic'
      ctx.textAlign = 'left'
      ctx.fillStyle = '#fff'
      ctx.fillText(char, SPREAD + l, SPREAD + a)
      const pixels = ctx.getImageData(0, 0, width, height).data
      const coverage = new Uint8Array(width * height)
      for (let i = 0; i < coverage.length; i++) coverage[i] = pixels[i * 4 + 3]
      return { width, height, coverage, left: -(SPREAD + l), top: SPREAD + a, advance: m.width }
    },
    advance(text, font) {
      use(font)
      return ctx.measureText(text).width
    },
    metrics(font) {
      use(font)
      const m = ctx.measureText('Hg')
      // the font's own line where the browser gives it, else the ink of capitals and descenders
      const ascent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent, descent = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent
      return { ascent, descent }
    },
  }
}
