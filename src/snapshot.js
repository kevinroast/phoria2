// view.toImage(): the canvas as an image file, with the HTML labels painted in so the export
// matches what is on screen.
import { PhoriaError, checkRange, fail, warnOnce } from './validate.js'

/** @import { Leader } from './labels.js' */

/**
 * @typedef {object} ImageOptions
 * @property {string} [type] 'image/png' (default), 'image/jpeg' or 'image/webp'
 * @property {number} [quality] 0-1 for jpeg and webp
 * @property {boolean} [labels] the labels on show in the image - HTML labels painted in, GPU labels drawn (default true)
 * @property {number} [scale] draw it this many times the canvas's size - 2 for print, 0.25 for a thumbnail
 *   (default 1); lines, points and labels scale with it
 * @property {number} [width] draw it this many pixels wide, the height following the canvas's shape
 * @property {number} [height] draw it this many pixels high, the width following the canvas's shape
 * @property {number} [samples] refine it first: this many pictures averaged, each from a slightly
 *   different point in each pixel and with each shadow from a different point across its light -
 *   antialiased edges and exact soft shadows (default 1: the picture as drawn). Needs float render
 *   targets; without them, the picture as drawn
 */

/**
 * How much larger than the canvas's drawing buffer toImage() draws: its `scale`, or the `width` or
 * `height` asked for over the buffer's - kept within what the GPU draws, with a warning (once per
 * `owner`) when that makes it smaller than asked.
 * Worked out over the buffer's unrounded size, the canvas's size times its pixel ratio: rounded once
 * when it is drawn, a width asked for comes out exactly, not a pixel off at a fractional ratio.
 * @param {{ scale?: number, width?: number, height?: number }} o
 * @param {{ width: number, height: number }} buffer the drawing buffer, as it is
 * @param {number} unroundedWidth @param {number} unroundedHeight the canvas's size times its pixel ratio
 * @param {number} largest the widest or tallest the GPU draws
 * @param {object} owner for the warning, once
 * @returns {number}
 */
export function imageFactor(o, buffer, unroundedWidth, unroundedHeight, largest, owner) {
  const sized = o.width !== undefined || o.height !== undefined
  if (o.scale !== undefined && sized) fail('View', "toImage() takes 'scale' or a 'width' / 'height', not both")
  const uw = unroundedWidth, uh = unroundedHeight
  let factor = 1
  if (o.scale !== undefined) factor = checkRange('View', 'toImage scale', o.scale, 0, Infinity, { above: true })
  else if (sized) {
    const fw = o.width === undefined ? null : checkRange('View', 'toImage width', o.width, 0, Infinity, { above: true }) / uw
    const fh = o.height === undefined ? null : checkRange('View', 'toImage height', o.height, 0, Infinity, { above: true }) / uh
    if (fw !== null && fh !== null && Math.abs(fw / fh - 1) > 0.01) {
      fail('View', `toImage() draws the canvas's shape (${buffer.width} x ${buffer.height}): give a 'width' or a 'height' and the other follows, or 'scale'`)
    }
    factor = fw ?? /** @type {number} */ (fh)
  }
  if (factor === 1) return 1
  if (Math.round(Math.max(uw, uh) * factor) > largest) {
    warnOnce(owner, `toImage(): ${Math.round(uw * factor)} x ${Math.round(uh * factor)} is more than this GPU draws (${largest} across) - made as large as it can`)
    factor = largest / Math.max(uw, uh)
  }
  return factor
}

/**
 * Encode a just-drawn WebGL canvas, painting label elements over it. Call in the same task as the
 * draw: the drawing buffer is only guaranteed until the browser composites.
 * @param {HTMLCanvasElement} canvas
 * @param {HTMLElement[]} labels the label elements on show
 * @param {ImageOptions} options
 * @param {Leader[]} [leaders] callouts' lines, drawn under the labels
 * @returns {Promise<Blob>}
 */
export function snapshot(canvas, labels, { type = 'image/png', quality, labels: withLabels = true } = {}, leaders = []) {
  let out = canvas
  if (withLabels && labels.length) {
    out = document.createElement('canvas')
    out.width = canvas.width
    out.height = canvas.height
    const ctx = /** @type {CanvasRenderingContext2D} */ (out.getContext('2d'))
    ctx.drawImage(canvas, 0, 0)
    const frame = canvas.getBoundingClientRect()
    const scale = canvas.width / (frame.width || 1)
    for (const leader of leaders) paintLeader(ctx, leader, scale)
    for (const el of labels) paintLabel(ctx, el, frame, scale)
  }
  return new Promise((resolve, reject) => out.toBlob((blob) => {
    if (blob) resolve(blob)
    else reject(new PhoriaError(`View: toImage() couldn't encode '${type}'`))
  }, type, quality))
}

/** The text as CSS text-transform shows it. @param {string} text @param {string} transform */
function transformText(text, transform) {
  if (transform === 'uppercase') return text.toUpperCase()
  if (transform === 'lowercase') return text.toLowerCase()
  if (transform === 'capitalize') return text.replace(/\b\p{L}/gu, (c) => c.toUpperCase())
  return text
}

/** @param {CanvasRenderingContext2D} ctx @param {Leader} leader @param {number} scale */
function paintLeader(ctx, { from, to, color, opacity }, scale) {
  ctx.save()
  ctx.globalAlpha = opacity
  ctx.strokeStyle = ctx.fillStyle = color
  ctx.lineWidth = scale
  ctx.beginPath()
  ctx.moveTo(from[0] * scale, from[1] * scale)
  ctx.lineTo(to[0] * scale, to[1] * scale)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(from[0] * scale, from[1] * scale, 2.5 * scale, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

/**
 * A label as it looks: its box and its text. One showing an element of its own (Label's content)
 * paints the text it was given in its place - a canvas can't draw HTML - or, given no text, isn't
 * painted at all.
 * @param {CanvasRenderingContext2D} ctx @param {HTMLElement} el @param {DOMRect} frame @param {number} scale
 */
function paintLabel(ctx, el, frame, scale) {
  const text = el.dataset.text ?? el.textContent ?? ''
  if (el.dataset.text === '') return
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el)
  const x = (r.left - frame.left) * scale, y = (r.top - frame.top) * scale
  const w = r.width * scale, h = r.height * scale
  // its opacity as shown - 0 for one faded right out, not taken for 'none given'
  const opacity = parseFloat(el.style.opacity || cs.opacity)
  if (opacity <= 0) return
  ctx.save()
  ctx.globalAlpha = Number.isFinite(opacity) ? Math.min(1, opacity) : 1
  if (!/rgba\(.*,\s*0\)$|transparent/.test(cs.backgroundColor)) {
    ctx.fillStyle = cs.backgroundColor
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, (parseFloat(cs.borderTopLeftRadius) || 0) * scale)
    ctx.fill()
  }
  // an underline - a bottom border alone; a full border would need its other sides too
  const rule = parseFloat(cs.borderBottomWidth) || 0
  if (rule > 0 && cs.borderBottomStyle !== 'none' && !parseFloat(cs.borderTopWidth)) {
    ctx.fillStyle = cs.borderBottomColor
    ctx.fillRect(x, y + h - rule * scale, w, rule * scale)
  }
  ctx.fillStyle = cs.color
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${parseFloat(cs.fontSize) * scale}px ${cs.fontFamily}`
  ctx.textBaseline = 'middle'
  const right = cs.textAlign === 'right' || cs.textAlign === 'end'
  ctx.textAlign = right ? 'right' : 'left'
  const at = right ? x + w - (parseFloat(cs.paddingRight) || 0) * scale : x + (parseFloat(cs.paddingLeft) || 0) * scale
  ctx.fillText(transformText(text, cs.textTransform), at, y + h / 2)
  ctx.restore()
}
