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
 * @property {number} [scale] how much larger than its width and height the coverage is drawn (default 1)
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
 * @property {(font: FontFace, text: string) => true | Promise<void>} [ready] true when the font can draw these
 *   characters now; else its faces for them loading (a web font not yet in - or, split by unicode-range as web
 *   fonts are served, the range they are in), settling when they have - or have failed, and the fallback is all there is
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
 * A page of glyphs: its texels, the shelves they are packed on, and how often it has changed - each
 * drawer sends a page again when its version moves on.
 * @typedef {object} AtlasPage
 * @property {Uint8Array} data PAGE x PAGE texels, rows from the top
 * @property {{ y: number, height: number, x: number }[]} shelves
 * @property {number} bottom where the next shelf starts
 * @property {number} version
 */

/** @param {FontFace} f */
export const faceKey = (f) => `${f.style} ${f.weight} ${f.family}`

/**
 * The style and weight words a CSS font starts with - in either order and any case, as CSS takes
 * them: 'bold' and 'bolder' 700, 'lighter' 100 (as against normal) - and what follows them.
 * @param {string} font
 * @returns {{ style: string, weight: string, rest: string }}
 */
export function fontWords(font) {
  let style = 'normal', weight = '400', rest = font.trim()
  for (let m; (m = rest.match(/^(italic|oblique|normal|bold|bolder|lighter|[1-9]00)\s+/i));) {
    const w = m[1].toLowerCase()
    if (w === 'italic' || w === 'oblique') style = w
    else if (w === 'bold' || w === 'bolder') weight = '700'
    else if (w === 'lighter') weight = '100'
    else if (w !== 'normal') weight = w
    rest = rest.slice(m[0].length)
  }
  return { style, weight, rest }
}

export class GlyphAtlas {
  /** @type {AtlasPage[]} */
  pages = []
  /** Changes with every glyph added. */
  version = 0
  /** @type {Map<string, Glyph>} */ #glyphs = new Map()
  /** @type {Map<string, number>} */ #kerning = new Map()
  /** @type {Map<string, { ascent: number, descent: number }>} */ #metrics = new Map()
  /** each font's characters known to be drawable in it ('' for the font itself) @type {Map<string, Set<string>>} */ #drawable = new Map()
  /** loads under way, by font and characters, and what to call when each is in @type {Map<string, Set<() => void>>} */ #loading = new Map()

  /** How many glyphs it has made, spaces included. */
  get size() {
    return this.#glyphs.size
  }

  /** @param {Rasteriser} rasteriser */
  constructor(rasteriser) {
    this.rasteriser = rasteriser
  }

  /**
   * Whether a font can draw some text now. A web font not yet loaded is asked for, and `then` called
   * once it is in (or has failed): until then its glyphs aren't made, or they would be the fallback
   * font's for good. Asked by the characters, as a web font split by unicode-range - by script, as
   * they are served - loads each range when text in it is first wanted; each is asked about once.
   * @param {FontFace} font @param {() => void} [then] @param {string} [text]
   * @returns {boolean}
   */
  ready(font, then, text = '') {
    const key = faceKey(font)
    let known = this.#drawable.get(key)
    if (!known) this.#drawable.set(key, known = new Set())
    // the font itself first - its line and its spaces - then the characters not yet asked about
    /** @type {string[]} */
    const need = known.has('') ? [] : ['']
    for (const c of text) if (c !== '\n' && !known.has(c) && !need.includes(c)) need.push(c)
    if (!need.length) return true
    const chars = need.join('')
    const r = this.rasteriser.ready ? this.rasteriser.ready(font, chars) : true
    const learn = () => { for (const c of need) /** @type {Set<string>} */ (known).add(c) }
    if (r === true) {
      learn()
      return true
    }
    const loadKey = `${key}\u0000${chars}`
    let waiting = this.#loading.get(loadKey)
    if (!waiting) {
      this.#loading.set(loadKey, waiting = new Set())
      const done = () => {
        learn()
        this.#loading.delete(loadKey)
        for (const fn of /** @type {Set<() => void>} */ (waiting)) fn()
      }
      r.then(done, done)
    }
    if (then) waiting.add(then)
    return false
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
      const field = distanceField(r.coverage, r.width, r.height, SPREAD, undefined, r.scale)
      const [page, x, y] = this.#place(r.width, r.height)
      const p = this.pages[page]
      for (let row = 0; row < r.height; row++) p.data.set(field.subarray(row * r.width, (row + 1) * r.width), (y + row) * PAGE + x)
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
    this.pages.push({ data: new Uint8Array(PAGE * PAGE), shelves: [], bottom: 0, version: 0 })
    return this.#place(width, height)
  }
}

/**
 * The browser's canvas as a rasteriser: glyphs drawn white on clear, their coverage the alpha.
 * Null where there is no canvas to draw with (a server, a worker without OffscreenCanvas).
 * @returns {Rasteriser | null}
 */
export function canvasRasteriser() {
  const SCALE = 2
  /** @type {OffscreenCanvas | HTMLCanvasElement | null} */
  let canvas = null
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(RASTER * 3, RASTER * 3)
  else if (typeof document !== 'undefined') canvas = document.createElement('canvas')
  const ctx = /** @type {CanvasRenderingContext2D | null} */ (canvas?.getContext('2d', { willReadFrequently: true }) ?? null)
  if (!canvas || !ctx || typeof ctx.measureText !== 'function') return null
  // the font set last (the canvas reads it back normalised, so it is kept here); resizing the canvas
  // resets it
  let current = ''
  /** @param {FontFace} f @param {number} [scale] */
  const use = (f, scale = 1) => {
    const font = `${f.style} ${f.weight} ${RASTER * scale}px ${f.family}`
    if (current !== font) ctx.font = current = font
  }
  /** fonts loading, by their CSS font and the characters asked for @type {Map<string, Promise<void>>} */
  const loading = new Map()
  return {
    ready(f, text) {
      const fonts = typeof document !== 'undefined' ? document.fonts : null
      if (!fonts || typeof fonts.check !== 'function') return true
      const font = `${f.style} ${f.weight} ${RASTER}px ${f.family}`
      // the faces these characters are in (a space: the font's first)
      const sample = text || ' '
      try {
        // true for a font the page has (or system fonts, which it has no @font-face for)
        if (fonts.check(font, sample)) return true
      } catch {
        return true
      }
      const key = `${font}\u0000${sample}`
      let p = loading.get(key)
      if (!p) loading.set(key, p = fonts.load(font, sample).then(() => {}, () => {}))
      return p
    },
    glyph(char, font) {
      use(font)
      const m = ctx.measureText(char)
      // the ink's box round the pen, a pixel more each way for the antialiasing's edge
      const l = Math.ceil(m.actualBoundingBoxLeft) + 1, r = Math.ceil(m.actualBoundingBoxRight) + 1
      const a = Math.ceil(m.actualBoundingBoxAscent) + 1, d = Math.ceil(m.actualBoundingBoxDescent) + 1
      if (l + r <= 2 || a + d <= 2 || !char.trim()) return { width: 0, height: 0, coverage: [], left: 0, top: 0, advance: m.width }
      const width = l + r + 2 * SPREAD, height = a + d + 2 * SPREAD
      // drawn twice as large, for its field (sdf.js): measured, placed and advanced at RASTER
      const w = width * SCALE, h = height * SCALE
      if (canvas.width < w || canvas.height < h) {
        canvas.width = Math.max(canvas.width, w)
        canvas.height = Math.max(canvas.height, h)
        current = ''
      }
      use(font, SCALE)
      ctx.clearRect(0, 0, w, h)
      ctx.textBaseline = 'alphabetic'
      ctx.textAlign = 'left'
      ctx.fillStyle = '#fff'
      ctx.fillText(char, (SPREAD + l) * SCALE, (SPREAD + a) * SCALE)
      const pixels = ctx.getImageData(0, 0, w, h).data
      const coverage = new Uint8Array(w * h)
      for (let i = 0; i < coverage.length; i++) coverage[i] = pixels[i * 4 + 3]
      return { width, height, coverage, scale: SCALE, left: -(SPREAD + l), top: SPREAD + a, advance: m.width }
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

/** @type {GlyphAtlas | null | undefined} */
let shared

/**
 * The page's one atlas, made the first time it's asked for: glyphs drawn once, whichever view - and
 * whether label or Text - shows them. Null where there is no canvas to draw them (servers, tests).
 * @returns {GlyphAtlas | null}
 */
export function pageAtlas() {
  if (shared === undefined) {
    const rasteriser = canvasRasteriser()
    shared = rasteriser ? new GlyphAtlas(rasteriser) : null
  }
  return shared
}
