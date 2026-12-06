// GPU labels: labels with render: 'gpu', laid out as HTML labels are - placed by their point, giving
// way by priority, hidden behind geometry, shown when zoomed in - but drawn by the GPU over the
// picture (webgl/text.js), from the glyph atlas. Each label's text is laid out once, when it or its
// style changes; a frame only moves labels and fades them. Their look comes from CSS, as HTML
// labels' does: a hidden element with the label's classes is asked for its font, colour and
// text-shadow (the halo), once a class. Loaded the first time a view has a GPU label.
import { RASTER, SPREAD, fontWords, pageAtlas } from './atlas.js'
import { layoutText } from './layout.js'
import { arrange, leaderEnd } from '../labelLayout.js'
import { zoomedOut } from '../frame.js'
import { GLYPH_FLOATS, LINE_FLOATS, SLOT_ROW } from '../webgl/text.js'

/** @import { FrameLabel } from '../frame.js' */
/** @import { LabelPlacement } from '../scene/drawables.js' */
/** @import { LaidOut } from '../labels.js' */
/** @import { FontFace, GlyphAtlas } from './atlas.js' */
/** @import { TextBlock } from './layout.js' */
/** @import { TextBatch } from '../webgl/text.js' */

/**
 * How a label's text looks, from its CSS.
 * @typedef {object} LabelLook
 * @property {FontFace} font
 * @property {number} size CSS pixels
 * @property {number} lineHeight times the size; 0 for CSS's normal, the font's own height
 * @property {[number, number, number, number]} color sRGB, 0-1, straight alpha
 * @property {[number, number, number, number]} halo its colour, its alpha how strong it is at the text
 * @property {number} haloWidth a solid outline this wide, CSS pixels, before it fades
 * @property {number} haloBlur and then fading out over this far, CSS pixels
 * @property {[number, number, number, number]} pad space round the text: left, top, right, bottom (CSS padding)
 * @property {number} rule an underline this thick (CSS border-bottom), under the padding
 * @property {[number, number, number, number]} ruleColor
 */

/**
 * A GPU label as known from frame to frame.
 * @typedef {object} Entry
 * @property {string} text @property {string} lookKey its class and the options over it
 * @property {LabelLook} look
 * @property {TextBlock} block
 * @property {number} slot its place in the batch's slots
 * @property {boolean} showing it showed last frame
 * @property {boolean} seen it is in this frame
 */

/** What a frame's GPU labels came to, before the layout: those left out, and why. */
const counts = () => ({ total: 0, offscreen: 0, zoomedOut: 0, occluded: 0 })

// the default look where there is no page to ask (tests, servers)
/** @type {LabelLook} */
const PLAIN = { font: { style: 'normal', weight: '400', family: 'sans-serif' }, size: 13, lineHeight: 0, color: [1, 1, 1, 1], halo: [0, 0, 0, 0], haloWidth: 0, haloBlur: 0, pad: [0, 0, 0, 0], rule: 0, ruleColor: [0, 0, 0, 0] }

// how faint a covered label is drawn, with overlap: 'dim' - as HTML labels
const DIM = 0.4


export class GpuLabels {
  /** Called when a web font a label waits for has loaded - the View draws again. @type {(() => void) | null} */
  onFontLoad = null
  /** @type {Map<any, Entry>} */ #entries = new Map()
  /** @type {Map<string, LabelLook>} each class's look (with the options over it), asked once */ #looks = new Map()
  /** @type {HTMLDivElement | null} */ #probe = null
  /** @type {((className: string) => LabelLook) | null} */ #lookFor = null
  #fontLoaded = () => this.onFontLoad?.()
  /** The style last keyed this frame, and its key. @type {object | null} */ #keyed = null
  #styleKey = ''
  #version = 0
  #dirty = true
  /** @type {Float32Array} */ #glyphs = new Float32Array(0)
  #count = 0
  /** @type {Float32Array} */ #slots = new Float32Array(0)
  /** @type {Float32Array} leaders and underlines, made each frame */ #lines = new Float32Array(0)

  /**
   * @param {HTMLCanvasElement | OffscreenCanvas | null} canvas the view's: labels' CSS is the page's round it
   * @param {GlyphAtlas} [atlas] (tests give one with a stand-in rasteriser)
   * @param {(className: string) => LabelLook} [look] a class's look, in place of the page's CSS (tests)
   */
  constructor(canvas, atlas, look) {
    this.canvas = canvas
    this.#lookFor = look ?? null
    this.atlas = atlas ?? pageAtlas()
  }

  /**
   * This frame's GPU labels, sized for the layout: those to place - in view, zoomed in to, not faded
   * out or hidden behind geometry - with their text's size. Counts the rest.
   * @param {(FrameLabel & { occluded?: boolean })[]} labels
   * @param {number} height the view's, CSS pixels
   * @returns {{ items: LaidOut[], counts: ReturnType<typeof counts> }}
   */
  measure(labels, height) {
    const c = counts()
    /** @type {LaidOut[]} */
    const items = []
    for (const e of this.#entries.values()) e.seen = false
    this.#keyed = null
    // nothing to draw them with (no canvas): counted, never shown
    c.total = labels.length
    if (!this.atlas) return { items, counts: c }
    for (const label of labels) {
      const entry = this.#entry(label)
      // its font still loading: left out until it's in
      if (!entry) continue
      entry.seen = true
      if (!label.visible) c.offscreen++
      else if (zoomedOut(label, height / 2)) c.zoomedOut++
      else if (label.fade !== undefined && label.fade <= 0) continue
      else if (label.occluded && label.style.overlap === 'hide') c.occluded++
      else {
        const { pad, rule } = entry.look
        items.push({ label, width: entry.block.width + pad[0] + pad[2], height: entry.block.height + pad[1] + pad[3] + rule, sticky: entry.showing })
      }
    }
    // labels no longer in the frame go, and their glyphs with them
    for (const [key, e] of this.#entries) {
      if (e.seen) continue
      this.#entries.delete(key)
      this.#dirty = true
    }
    return { items, counts: c }
  }

  /**
   * Lay out GPU labels on their own, when a view has no HTML labels to lay them out with.
   * @param {LaidOut[]} items @param {number} width @param {number} height the view, CSS pixels
   * @returns {{ shown: number, dimmed: number, overlapped: number }}
   */
  arrange(items, width, height) {
    const { boxes, states } = arrange(items.map((g) => ({ ndc: g.label.ndc, width: g.width, height: g.height, style: g.label.style, depth: g.label.depth, sticky: g.sticky, covered: !!g.label.occluded })), width, height)
    const out = { shown: 0, dimmed: 0, overlapped: 0 }
    items.forEach((g, i) => {
      g.state = states[i]
      g.box = boxes[i]
      if (g.state === 'hide') out.overlapped++
      else if (g.state === 'dim') out.dimmed++
      else out.shown++
    })
    return out
  }

  /**
   * What the GPU draws for the labels as laid out: their glyphs - made again only when a label's
   * text or look changed, or labels came or went - where each label is now, and its leader and
   * underline.
   * @param {LaidOut[]} items @param {number} width @param {number} height the view, CSS pixels
   * @returns {TextBatch | null}
   */
  batch(items, width, height) {
    if (!this.atlas) return null
    if (this.#dirty) this.#build()
    const slots = this.#slots
    // every label hidden, but those laid out to show
    for (let i = 2; i < slots.length; i += 4) slots[i] = 0
    for (const e of this.#entries.values()) e.showing = false
    let lines = 0
    const line = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1,
      /** @type {number} */ half, /** @type {[number, number, number, number]} */ color, /** @type {number} */ opacity) => {
      if (this.#lines.length < (lines + 1) * LINE_FLOATS) {
        const grown = new Float32Array(Math.max(16, lines * 2) * LINE_FLOATS)
        grown.set(this.#lines)
        this.#lines = grown
      }
      const o = lines++ * LINE_FLOATS, out = this.#lines
      out[o] = x0; out[o + 1] = y0; out[o + 2] = x1; out[o + 3] = y1
      out[o + 4] = color[0]; out[o + 5] = color[1]; out[o + 6] = color[2]; out[o + 7] = color[3] * opacity
      out[o + 8] = half
    }
    for (const g of items) {
      const e = this.#entries.get(g.label.key)
      if (!e || !g.state || g.state === 'hide' || !g.box) continue
      e.showing = g.state === 'show'
      const box = g.box, opacity = (g.state === 'dim' ? DIM : 1) * (g.label.fade ?? 1)
      // whole pixels keep text crisp; a column's labels are as wide as its widest, the right column's
      // text kept to the edge
      const b = { left: Math.round(box.left), top: Math.round(box.top), width: box.width, height: box.height }
      const o = e.slot * 4
      slots[o] = box.edge === 'right' ? b.left + b.width - g.width : b.left
      slots[o + 1] = b.top
      slots[o + 2] = opacity
      const { look } = e
      if (look.rule > 0) {
        const y = b.top + b.height - look.rule / 2, half = look.rule / 2
        line(b.left + half, y, b.left + b.width - half, y, half, look.ruleColor, opacity)
      }
      // a line from its point to the label, and a dot on the point - in the label's colour
      if (g.label.style.leader) {
        const end = leaderEnd(box.x, box.y, b, box.edge, look.rule)
        if (end) line(box.x, box.y, end[0], end[1], 0.5, look.color, opacity)
        line(box.x, box.y, box.x, box.y, 2.5, look.color, opacity)
      }
    }
    return { owner: this, atlas: this.atlas, glyphs: this.#glyphs, count: this.#count, version: this.#version, slots, slotCount: this.#entries.size,
      lines: this.#lines, lineCount: lines, cssWidth: width, cssHeight: height }
  }

  dispose() {
    this.#probe?.remove()
    this.#probe = null
    this.#entries.clear()
    this.#looks.clear()
  }

  /**
   * A label's entry: its text laid out again when the text or its look changed. Null while its font is
   * still loading.
   * @param {FrameLabel} label
   * @returns {Entry | null}
   */
  #entry(label) {
    let e = this.#entries.get(label.key)
    // a mesh's labels share one style: its key made once a frame
    if (this.#keyed !== label.style) {
      this.#keyed = label.style
      this.#styleKey = keyOf(label.style)
    }
    const lookKey = this.#styleKey
    if (e && e.text === label.text && e.lookKey === lookKey) return e
    const look = this.#look(label.style, lookKey)
    const atlas = /** @type {GlyphAtlas} */ (this.atlas)
    if (!atlas.ready(look.font, this.#fontLoaded, label.text)) return null
    // line-height: normal is the font's own ascent and descent, as the browser takes it
    const m = look.lineHeight ? null : atlas.metrics(look.font)
    const block = layoutText(atlas, label.text, { font: look.font, size: look.size, lineHeight: look.lineHeight || (m ? (m.ascent + m.descent) / RASTER : 1.2) })
    if (e) Object.assign(e, { text: label.text, lookKey, look, block })
    else this.#entries.set(label.key, e = { text: label.text, lookKey, look, block, slot: 0, showing: false, seen: true })
    this.#dirty = true
    return e
  }

  /** Every label's glyphs into one array, a slot a label. */
  #build() {
    let n = 0
    for (const e of this.#entries.values()) n += e.block.glyphs.length
    if (this.#glyphs.length < n * GLYPH_FLOATS) this.#glyphs = new Float32Array(Math.ceil(n * 1.5) * GLYPH_FLOATS)
    const out = this.#glyphs
    let o = 0, slot = 0
    for (const e of this.#entries.values()) {
      e.slot = slot++
      const { look, block } = e
      const [haloOuter, haloInner] = haloEdges(look)
      const [padLeft, padTop] = look.pad
      for (const g of block.glyphs) {
        const gl = g.glyph
        out[o] = g.x + padLeft; out[o + 1] = g.y + padTop; out[o + 2] = g.width; out[o + 3] = g.height
        out[o + 4] = gl.x / PAGE_SIZE; out[o + 5] = gl.y / PAGE_SIZE; out[o + 6] = (gl.x + gl.width) / PAGE_SIZE; out[o + 7] = (gl.y + gl.height) / PAGE_SIZE
        out.set(look.color, o + 8)
        out.set(look.halo, o + 12)
        out[o + 16] = e.slot; out[o + 17] = gl.page; out[o + 18] = haloOuter; out[o + 19] = haloInner
        o += GLYPH_FLOATS
      }
    }
    this.#count = n
    // a texel a label, in whole rows past the first
    const length = (slot > SLOT_ROW ? Math.ceil(slot / SLOT_ROW) * SLOT_ROW : Math.max(1, slot)) * 4
    if (this.#slots.length !== length) this.#slots = new Float32Array(length)
    this.#version++
    this.#dirty = false
  }

  /**
   * How a label looks, from the page's CSS: a hidden label with its class - and its font and colour
   * options as inline styles, as an HTML label has them - beside the canvas where the labels go, asked
   * once a look. Its halo option over that.
   * @param {Required<LabelPlacement>} style @param {string} key
   * @returns {LabelLook}
   */
  #look(style, key) {
    let look = this.#looks.get(key)
    if (look) return look
    const { className, font } = style
    // checked: '#rrggbb' or null
    const color = /** @type {string | null} */ (style.color)
    const parent = this.canvas && 'parentElement' in this.canvas ? this.canvas.parentElement : null
    if (this.#lookFor || !parent || typeof getComputedStyle === 'undefined') {
      // no page to ask: the class's look (tests give one), the options over it
      look = { ...(this.#lookFor ? this.#lookFor(className) : PLAIN) }
      if (font) Object.assign(look, fontOf(font))
      if (color) look.color = parseColor(color) ?? look.color
    } else {
      if (!this.#probe) {
        this.#probe = document.createElement('div')
        Object.assign(this.#probe.style, { position: 'absolute', visibility: 'hidden', pointerEvents: 'none', left: '0', top: '0' })
        this.#probe.textContent = 'x'
      }
      if (this.#probe.parentElement !== parent) parent.append(this.#probe)
      this.#probe.className = `phoria-label${className ? ` ${className}` : ''}`
      // cleared first: a font the browser won't take leaves the one before, not the class's
      this.#probe.style.font = ''
      this.#probe.style.font = font
      this.#probe.style.color = color ?? ''
      look = lookOf(getComputedStyle(this.#probe))
    }
    const halo = /** @type {{ color: string, width: number, blur: number } | false | null} */ (style.halo)
    if (halo === false) look = { ...look, halo: [0, 0, 0, 0], haloWidth: 0, haloBlur: 0 }
    else if (halo) look = { ...look, halo: parseColor(halo.color) ?? [0, 0, 0, 1], haloWidth: halo.width, haloBlur: halo.blur }
    this.#looks.set(key, look)
    return look
  }
}

/** What a label's look depends on: its class, and the options over it. @param {Required<LabelPlacement>} s */
function keyOf(s) {
  const halo = /** @type {{ color: string, width: number, blur: number } | false | null} */ (s.halo)
  return `${s.className}|${s.font}|${s.color ?? ''}|${halo ? `${halo.color} ${halo.width} ${halo.blur}` : halo}`
}

/**
 * A CSS font read without a page: its style, weight, size in pixels, line height and family - or
 * nothing, for one it can't read (a size not in pixels), leaving the look it goes over as it was.
 * @param {string} font
 * @returns {Partial<LabelLook>}
 */
export function fontOf(font) {
  const { style, weight, rest } = fontWords(font)
  const m = rest.match(/^([\d.]+)px(?:\s*\/\s*([\d.]+)(px)?)?\s+(.+?)\s*$/i)
  if (!m) return {}
  const size = +m[1]
  return {
    font: { style, weight, family: m[4] },
    size,
    lineHeight: m[2] ? (m[3] ? +m[2] / size : +m[2]) : 0,
  }
}

// the atlas's page size (atlas.js PAGE)
const PAGE_SIZE = 1024

/**
 * A label's look from its computed style.
 * @param {CSSStyleDeclaration} cs
 * @returns {LabelLook}
 */
export function lookOf(cs) {
  const size = parseFloat(cs.fontSize) || PLAIN.size
  const lh = cs.lineHeight === 'normal' || !cs.lineHeight ? 0 : parseFloat(cs.lineHeight) / size || 0
  const shadow = haloOf(cs.textShadow)
  const weight = parseFloat(cs.fontWeight) || 400
  return {
    font: { style: cs.fontStyle || 'normal', weight: cs.fontWeight || '400', family: cs.fontFamily || 'sans-serif' },
    size, lineHeight: lh,
    color: parseColor(cs.color) ?? PLAIN.color,
    halo: shadow ? shadowColor(shadow.color, shadow.blur, size, weight) : [0, 0, 0, 0],
    haloWidth: 0,
    haloBlur: shadow?.blur ?? 0,
    pad: [px(cs.paddingLeft), px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom)],
    rule: cs.borderBottomStyle && cs.borderBottomStyle !== 'none' ? px(cs.borderBottomWidth) : 0,
    ruleColor: parseColor(cs.borderBottomColor ?? '') ?? [0, 0, 0, 0],
  }
}

/** A CSS length in pixels, 0 for none. @param {string | undefined} v */
const px = (v) => parseFloat(v ?? '') || 0

/**
 * A soft shadow's colour as a halo's: blurring thin strokes spreads them thin, so a shadow behind
 * small text is fainter than its colour - about erf(stroke / (2 sqrt 2 sigma)) at the stroke, sigma
 * half the blur. Sharp shadows (no blur) keep their colour.
 * @param {[number, number, number, number]} color @param {number} blur @param {number} size @param {number} weight
 * @returns {[number, number, number, number]}
 */
function shadowColor(color, blur, size, weight) {
  if (blur <= 0) return color
  // a stroke's width, roughly, as a share of the size: thicker for bolder faces
  const stroke = size * (0.06 + weight / 10000)
  const strength = Math.tanh(1.2 * stroke / (1.414 * blur))
  return [color[0], color[1], color[2], color[3] * Math.min(1, strength * 1.6)]
}

/**
 * Where a label's halo is in the field: the value it fades out by, and the value it is whole from -
 * a solid outline its width out from the edge (0.5), then fading over its blur. The field only
 * reaches SPREAD raster pixels out, so the halo is kept inside that, gone before the quad's edge.
 * @param {LabelLook} look
 * @returns {[number, number]}
 */
export function haloEdges(look) {
  // field units a CSS pixel
  const unit = RASTER / look.size / (2 * SPREAD)
  const inner = Math.max(0.1, 0.5 - look.haloWidth * unit)
  const outer = Math.max(0.06, inner - look.haloBlur * unit)
  return [outer, Math.max(inner, outer)]
}

/**
 * A text-shadow as a halo: its first shadow's colour and blur (offsets left out - a halo is all round).
 * @param {string} shadow
 * @returns {{ color: [number, number, number, number], blur: number } | null}
 */
export function haloOf(shadow) {
  if (!shadow || shadow === 'none') return null
  const first = splitTop(shadow)[0]
  // its colour in any notation - rgb(), oklch(), color(display-p3 ...), a hex - its lengths the rest
  const color = first.match(/[a-z-]+\((?:[^()]|\([^()]*\))*\)|#[0-9a-f]{3,8}\b/i)
  const lengths = (color ? first.replace(color[0], '') : first).trim().split(/\s+/).map(parseFloat).filter(Number.isFinite)
  const blur = lengths[2] ?? 0
  const rgba = color ? parseColor(color[0]) : /** @type {[number, number, number, number]} */ ([0, 0, 0, 1])
  return rgba ? { color: rgba, blur } : null
}

/** A list split at its top-level commas (not those inside rgba()). @param {string} s */
function splitTop(s) {
  const out = []
  let depth = 0, start = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++
    else if (s[i] === ')') depth--
    else if (s[i] === ',' && depth === 0) {
      out.push(s.slice(start, i))
      start = i + 1
    }
  }
  out.push(s.slice(start))
  return out
}

/**
 * A computed colour - rgb(), rgba() or a hex - as sRGB 0-1 with alpha; another notation (oklch(),
 * color(display-p3 ...), as a browser keeps them computed) by painting it; null for one it can't read.
 * @param {string} c
 * @returns {[number, number, number, number] | null}
 */
export function parseColor(c) {
  const plain = plainColor(c)
  return plain || !/^[a-z-]+\(/i.test(c.trim()) ? plain : paintedColor(c.trim())
}

/** rgb(), rgba() or a hex. @param {string} c @returns {[number, number, number, number] | null} */
function plainColor(c) {
  const m = c.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)/)
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])
    return [+m[1] / 255, +m[2] / 255, +m[3] / 255, a]
  }
  const h = c.match(/^#([0-9a-f]{3,8})$/i)
  if (h) {
    let x = h[1]
    if (x.length <= 4) x = [...x].map((d) => d + d).join('')
    const n = (i) => parseInt(x.slice(i, i + 2), 16) / 255
    return [n(0), n(2), n(4), x.length === 8 ? n(6) : 1]
  }
  return null
}

/** A pixel to paint colours on, made when first needed; null without a canvas. @type {OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null | undefined} */
let paint

/**
 * A colour in a notation not read above, as sRGB: painted on a pixel and read back (out of gamut,
 * clamped, as the browser draws it). Null where nothing can paint, or the canvas doesn't take it.
 * @param {string} c
 * @returns {[number, number, number, number] | null}
 */
function paintedColor(c) {
  if (paint === undefined) {
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : typeof document !== 'undefined' ? document.createElement('canvas') : null
    const ctx = /** @type {any} */ (canvas?.getContext('2d', { willReadFrequently: true }) ?? null)
    paint = ctx && typeof ctx.getImageData === 'function' ? ctx : null
  }
  if (!paint) return null
  // one it doesn't take leaves the fill as it was: two fills, and only the colour's own gets past both
  paint.fillStyle = '#010203'
  paint.fillStyle = c
  const a = paint.fillStyle
  paint.fillStyle = '#040506'
  paint.fillStyle = c
  if (paint.fillStyle !== a) return null
  paint.clearRect(0, 0, 1, 1)
  paint.fillRect(0, 0, 1, 1)
  const [r, g, b, alpha] = paint.getImageData(0, 0, 1, 1).data
  return [r / 255, g / 255, b / 255, alpha / 255]
}
