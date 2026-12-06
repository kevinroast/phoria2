// Text in the world: a node whose geometry is its glyphs, sized in world units and moved and turned
// with it - room names on a floor plan, a title over a model, values on a surface. Drawn as an
// unlit, transparent mesh, so the depth buffer hides it behind what is in front, fog fades it, and
// clipping cuts it. Its glyphs come from the same atlas as GPU labels: the class here holds the
// options, the checks and the JSON; laying it out into glyphs is code loaded the first time a frame
// has a Text (text/world.js).
import { Mesh } from './drawables.js'
import { NODE_OPTIONS } from './Node.js'
import { Material } from '../material/Material.js'
import { Box3 } from '../value/Box3.js'
import { Color } from '../value/Color.js'
import { checkNumber, checkOneOf, describe, fail } from '../validate.js'

/** @import { NodeOptions } from './Node.js' */
/** @import { ColorInput } from '../types.js' */

/**
 * @typedef {NodeOptions & {
 *   text: string | number,
 *   size?: number,
 *   font?: string,
 *   color?: ColorInput,
 *   halo?: TextHalo | ColorInput | false | null,
 *   align?: 'left' | 'center' | 'right',
 *   maxWidth?: number | null,
 *   lineHeight?: number,
 *   facing?: 'plane' | 'camera',
 *   renderOrder?: number,
 * }} TextOptions
 * text: what it says - '\n' starts a new line; spaces run together, as in HTML. size: the font's size (an em), in world units (default 1).
 * font: a CSS font family, with a style and weight if wanted - '600 Inter, sans-serif' (default
 * 'sans-serif'); a size in it is left out, size gives that. color: default white. halo: an outline
 * behind the text, so it reads over anything - a colour, or { color, width, blur } as shares of the
 * size (default none). align: each line, and where the text sits on its point - its left end, middle
 * or right end (default 'center'); upright, its middle is on its point. maxWidth: wrap at spaces to this
 * width, in world units (default: only at '\n'). lineHeight: times the size (default 1.2). facing:
 * 'plane' lies in the node's own x-y plane, facing +z - turn it with rotation to lie on a floor;
 * 'camera' always faces the camera, kept upright (default 'plane').
 */

/**
 * @typedef {object} TextHalo
 * @property {ColorInput} [color] default black
 * @property {number} [width] a solid outline this wide, as a share of the size (default 0.08)
 * @property {number} [blur] then fading out over this far, as a share of the size (default 0.08)
 */

const TEXT_OPTIONS = ['text', 'size', 'font', 'color', 'halo', 'align', 'maxWidth', 'lineHeight', 'facing', 'renderOrder']
const TEXT_HINTS = {
  fontSize: "use 'size' - the font's size in world units",
  height: "use 'size' - the font's size in world units",
  fontFamily: "use font: '600 Inter, sans-serif'",
  fontWeight: "use font: '600 Inter, sans-serif'",
  stroke: "use halo: a colour, or { color, width, blur }",
  textAlign: "use align: 'left' | 'center' | 'right'",
  anchor: "use align: 'left' | 'center' | 'right' - it sets where the text sits on its point too",
  billboard: "use facing: 'camera'",
  lookAt: "use facing: 'camera' to face the camera always",
  width: "use 'maxWidth' - wrap at spaces to this width, in world units",
  wrap: "use 'maxWidth' - wrap at spaces to this width, in world units",
  content: "Text draws text only - for an element of your own use a Label with 'content'",
  geometry: 'Text makes its own geometry from its glyphs',
  material: "Text makes its own material - give it 'color' and 'halo'",
}

/**
 * How Text is laid out into glyphs - set by the text code once it has loaded (text/world.js).
 * @type {{ current: { build(text: Text): boolean } | null }}
 */
export const textEngine = { current: null }

const BOX = new Box3()

/**
 * Text in the world, sized in world units and moved and turned with its node: on a surface, or
 * facing the camera. Drawn by the GPU from a distance-field glyph atlas - sharp at any distance - in
 * the page's fonts. See TextOptions.
 */
export class Text extends Mesh {
  static type = 'text'
  static get OPTIONS() { return [...NODE_OPTIONS, ...TEXT_OPTIONS] }
  static get HINTS() { return /** @type {any} */ (TEXT_HINTS) }
  /** @internal Drawable makes no geometry demand of it: it makes its own. */
  static makesGeometry = true

  /** What it says; '\n' starts a new line. */
  text = ''
  /** The font's size (an em), in world units. */
  size = 1
  /** A CSS font family, with a style and weight if wanted. */
  font = 'sans-serif'
  /** Its colour, '#rrggbb'. Assign any colour. @type {string} */
  color = '#ffffff'
  /** An outline behind the text, its width and blur as shares of the size; null for none. @type {{ color: string, width: number, blur: number } | null} */
  halo = null
  /** Each line, and where the text sits on its point. @type {'left' | 'center' | 'right'} */
  align = 'center'
  /** Wrap at spaces to this width, in world units; null for only at '\n'. @type {number | null} */
  maxWidth = null
  /** A line's height, times the size. */
  lineHeight = 1.2
  /** 'plane': in its own x-y plane, facing +z; 'camera': always facing the camera. @type {'plane' | 'camera'} */
  facing = 'plane'
  /** @internal The layout its glyphs were made from. */
  builtKey = ''
  /** @internal The colour its material was given. */
  #shownColor = ''

  /** @param {TextOptions} options */
  constructor(options) {
    // none at all: to the check below, which says what it needs
    super(/** @type {any} */ (options ?? {}))
    const o = /** @type {Record<string, any>} */ (options ?? {})
    if (typeof o.text !== 'string' && typeof o.text !== 'number') fail('Text', `'text' is required, a string or a number - got ${describe(o.text)}`)
    this.text = String(o.text)
    if (o.size !== undefined) this.size = positive('size', o.size)
    if (o.font !== undefined) {
      if (typeof o.font !== 'string' || !o.font.trim()) fail('Text', `'font' is a CSS font family - 'Inter, sans-serif', '600 Georgia, serif' - got ${describe(o.font)}`)
      this.font = o.font.trim()
    }
    if (o.color != null) this.color = Color.fromInput(o.color, 'Text color').getStyle()
    if (o.halo != null && o.halo !== false) this.halo = textHalo(o.halo)
    if (o.align !== undefined) this.align = /** @type {'left' | 'center' | 'right'} */ (checkOneOf('Text', 'align', o.align, ['left', 'center', 'right']))
    if (o.maxWidth != null) this.maxWidth = positive('maxWidth', o.maxWidth)
    if (o.lineHeight !== undefined) this.lineHeight = positive('lineHeight', o.lineHeight)
    if (o.facing !== undefined) this.facing = /** @type {'plane' | 'camera'} */ (checkOneOf('Text', 'facing', o.facing, ['plane', 'camera']))
    // unlit, blended, seen from both sides; it doesn't hide what is behind its letters' boxes
    this.material = new Material({ unlit: true, transparent: true, doubleSided: true, depthWrite: false, color: this.color })
    this.#shownColor = this.color
  }

  /** @internal Lets the frame spot Text without importing this class. */
  get isText() {
    return true
  }

  /** @internal What its glyphs depend on: laid out again when it changes. */
  layoutKey() {
    const h = this.halo
    return `${this.text}\n${this.size}|${this.font}|${this.align}|${this.maxWidth ?? ''}|${this.lineHeight}|${this.facing}|${h ? `${h.color} ${h.width} ${h.blur}` : ''}`
  }

  /**
   * @internal Before a frame: its colour onto its material, its glyphs made again if what they
   * depend on changed, and - facing the camera - the camera's right and up for its shader. False when
   * they need laying out and can't be yet: the code to do it, or its font, hasn't loaded.
   * @param {import('./cameras.js').Camera} [camera]
   * @returns {boolean}
   */
  prepare(camera) {
    if (this.color !== this.#shownColor) {
      this.material.color.set(this.color, 'Text color')
      this.#shownColor = this.color
    }
    const key = this.layoutKey()
    if (key !== this.builtKey) {
      if (!textEngine.current || !textEngine.current.build(this)) return false
      this.builtKey = key
    }
    const u = this.material.shader?.uniforms
    if (camera && u && 'uCameraRight' in u) {
      const m = camera.worldMatrix
      u.uCameraRight = axis(m, 0)
      u.uCameraUp = axis(m, 4)
    }
    return true
  }

  /** @internal Before it is laid out: a box about as big as its text will be. @param {Box3} box */
  expandBounds(box) {
    if (this.geometry.vertexCount) return super.expandBounds(box)
    const lines = this.text.split('\n')
    const w = Math.min(this.maxWidth ?? Infinity, Math.max(...lines.map((l) => l.length)) * 0.55 * this.size) / 2
    const h = lines.length * this.lineHeight * this.size / 2
    const x = this.align === 'left' ? w : this.align === 'right' ? -w : 0
    BOX.min.set(x - w, -h, 0)
    BOX.max.set(x + w, h, 0)
    return box.union(BOX.applyMatrix4(this.worldMatrix))
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    // its own options, not the geometry and material it made
    const { geometry, material, castShadow, receiveShadow, frustumCulled, data, ...rest } = super.cloneOptions()
    void geometry, material, castShadow, receiveShadow, frustumCulled, data
    return { ...rest, text: this.text, size: this.size, font: this.font, color: this.color, halo: this.halo ? { ...this.halo } : null,
      align: this.align, maxWidth: this.maxWidth, lineHeight: this.lineHeight, facing: this.facing }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    /** @type {Record<string, unknown>} */
    const json = { text: this.text }
    if (this.size !== 1) json.size = this.size
    if (this.font !== 'sans-serif') json.font = this.font
    if (this.color !== '#ffffff') json.color = this.color
    if (this.halo) json.halo = { ...this.halo }
    if (this.align !== 'center') json.align = this.align
    if (this.maxWidth !== null) json.maxWidth = this.maxWidth
    if (this.lineHeight !== 1.2) json.lineHeight = this.lineHeight
    if (this.facing !== 'plane') json.facing = this.facing
    if (this.renderOrder) json.renderOrder = this.renderOrder
    return json
  }
}

/** A camera's axis from its world matrix, made unit length (the camera may be scaled). @param {ArrayLike<number>} m @param {number} at */
function axis(m, at) {
  const x = m[at], y = m[at + 1], z = m[at + 2], l = Math.hypot(x, y, z) || 1
  return [x / l, y / l, z / l]
}

/** @param {string} name @param {unknown} v @returns {number} */
function positive(name, v) {
  const n = checkNumber('Text', name, v)
  if (!(n > 0)) fail('Text', `'${name}' must be more than 0, got ${n}`)
  return n
}

/**
 * A halo, checked: a colour, or { color, width, blur } as shares of the size.
 * @param {unknown} v
 * @returns {{ color: string, width: number, blur: number }}
 */
function textHalo(v) {
  const o = /** @type {any} */ (typeof v === 'object' && !Array.isArray(v) && !(v instanceof Color) ? v : { color: v })
  for (const key of Object.keys(o)) {
    if (!['color', 'width', 'blur'].includes(key)) fail('Text', `'halo' takes color, width and blur, got '${key}'`)
  }
  const width = o.width === undefined ? 0.08 : checkNumber('Text', 'halo.width', o.width)
  const blur = o.blur === undefined ? 0.08 : checkNumber('Text', 'halo.blur', o.blur)
  if (!(width >= 0) || !(blur >= 0)) fail('Text', `'halo' width and blur are shares of the size, 0 or more, got ${width} and ${blur}`)
  return { color: Color.fromInput(o.color ?? '#000000', 'Text halo').getStyle(), width, blur }
}
