// Text drawn on the GPU - GPU labels, laid out on the CPU (src/text) and drawn here over the finished
// picture, as HTML labels sit over the canvas: each glyph a quad cut from the atlas's distance field,
// sharp at any size, with a halo behind it. What a frame changes is small: where each label is and
// how far it shows, a texel a label, and its leader and underline. The glyphs themselves are sent
// when the labels' text changes, and the atlas when it gains glyphs. Loaded the first time a frame
// has GPU labels.

/** @import { Programs } from './programs.js' */
/** @import { GlyphAtlas } from '../text/atlas.js' */

/**
 * The floats a glyph takes in a batch's `glyphs`: its quad from its label's corner (x, y, width,
 * height, CSS pixels), its corner and far corner in the atlas (0-1), its colour and its halo's (sRGB,
 * straight alpha), then its label's slot, its atlas page, and where in the field its halo fades out by and
 * is whole from.
 */
export const GLYPH_FLOATS = 20
/** Slots a row of the labels' texture holds. */
export const SLOT_ROW = 1024
/**
 * The floats a line takes in a batch's `lines`: its ends (CSS pixels), its colour (sRGB, straight
 * alpha), half its thickness, and nothing. A line with both ends the same is a dot.
 */
export const LINE_FLOATS = 12

/**
 * What a frame's GPU labels draw: their glyphs, and where each label is now.
 * @typedef {object} TextBatch
 * @property {object} owner what made it, kept from frame to frame: its GPU copies are kept against it
 * @property {GlyphAtlas} atlas
 * @property {Float32Array} glyphs GLYPH_FLOATS a glyph
 * @property {number} count glyphs
 * @property {number} version changes when `glyphs` does
 * @property {Float32Array} slots 4 a label: its corner (CSS pixels from the top left), how far it shows (0 hides it), 0
 * @property {number} slotCount
 * @property {Float32Array} lines LINE_FLOATS a line: leaders, the dots on their points, underlines - under the text
 * @property {number} lineCount
 * @property {number} cssWidth @property {number} cssHeight the view, CSS pixels
 */

const VERTEX = /* glsl */ `
precision highp float;
precision highp int;
layout(location = 0) in vec4 aRect;
layout(location = 1) in vec4 aUv;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec4 aHalo;
layout(location = 4) in vec4 aInfo;
uniform highp sampler2D uSlots;
uniform vec2 uView;
out vec2 vUv;
out vec4 vColor;
out vec4 vHalo;
flat out float vPage;
flat out vec2 vHaloEdge;
void main() {
  int slot = int(aInfo.x + 0.5);
  vec4 label = texelFetch(uSlots, ivec2(slot % ${SLOT_ROW}, slot / ${SLOT_ROW}), 0);
  // two triangles, their corners from the vertex's index: 0 1 2, 2 1 3
  int v = gl_VertexID;
  int i = v < 3 ? v : v - 2;
  vec2 corner = vec2(float(i & 1), float((i >> 1) & 1));
  vec2 p = label.xy + aRect.xy + corner * aRect.zw;
  // a hidden label's quads fall outside the view, drawing nothing
  gl_Position = label.z > 0.0 ? vec4(p.x / uView.x * 2.0 - 1.0, 1.0 - p.y / uView.y * 2.0, 0.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
  vUv = mix(aUv.xy, aUv.zw, corner);
  vColor = vec4(aColor.rgb, aColor.a * label.z);
  vHalo = vec4(aHalo.rgb, aHalo.a * label.z);
  vPage = aInfo.y;
  vHaloEdge = aInfo.zw;
}
`

const FRAGMENT = /* glsl */ `
precision highp float;
uniform mediump sampler2DArray uAtlas;
uniform bool uLinear;
in vec2 vUv;
in vec4 vColor;
in vec4 vHalo;
flat in float vPage;
flat in vec2 vHaloEdge;
out vec4 fragColor;
vec3 linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  float d = texture(uAtlas, vec3(vUv, vPage)).r;
  // the edge softened over about a pixel, however large the text is drawn
  float px = fwidth(d), w = max(px * 0.7, 1e-4);
  // the edge out a quarter of a pixel, as the browser's text is drawn a shade bolder than its outline:
  // it tells at small sizes, not at large
  float edge = 0.5 - px * 0.25;
  float fill = smoothstep(edge - w, edge + w, d);
  // whole from its inner edge in, fading to nothing at its outer: a soft shadow, or a solid outline
  float halo = vHalo.a > 0.0 ? smoothstep(vHaloEdge.x - w, vHaloEdge.y + w, d) : 0.0;
  vec3 color = uLinear ? linear(vColor.rgb) : vColor.rgb, haloColor = uLinear ? linear(vHalo.rgb) : vHalo.rgb;
  // premultiplied: the text over its halo
  vec4 c = vec4(color, 1.0) * vColor.a * fill;
  vec4 h = vec4(haloColor, 1.0) * vHalo.a * halo;
  fragColor = c + h * (1.0 - c.a);
  if (fragColor.a < 0.002) discard;
}
`

// a line as a quad round it, its ends rounded: each fragment's distance from the line, antialiased
// over a device pixel
const LINE_VERTEX = /* glsl */ `
precision highp float;
layout(location = 0) in vec4 aEnds;
layout(location = 1) in vec4 aColor;
layout(location = 2) in vec4 aInfo;
uniform vec2 uView;
out vec2 vPos;
flat out vec4 vEnds;
flat out vec4 vColor;
flat out float vHalf;
void main() {
  int v = gl_VertexID;
  int i = v < 3 ? v : v - 2;
  vec2 corner = vec2(float(i & 1), float((i >> 1) & 1));
  vec2 a = aEnds.xy, b = aEnds.zw, d = b - a;
  float len = length(d);
  vec2 along = len > 1e-4 ? d / len : vec2(1.0, 0.0), across = vec2(-along.y, along.x);
  float r = aInfo.x + 1.0;
  vec2 p = mix(a - along * r, b + along * r, corner.x) + across * r * (corner.y * 2.0 - 1.0);
  gl_Position = vec4(p.x / uView.x * 2.0 - 1.0, 1.0 - p.y / uView.y * 2.0, 0.0, 1.0);
  vPos = p;
  vEnds = aEnds;
  vColor = aColor;
  vHalf = aInfo.x;
}
`

const LINE_FRAGMENT = /* glsl */ `
precision highp float;
uniform bool uLinear;
in vec2 vPos;
flat in vec4 vEnds;
flat in vec4 vColor;
flat in float vHalf;
out vec4 fragColor;
vec3 linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  vec2 pa = vPos - vEnds.xy, ba = vEnds.zw - vEnds.xy;
  float t = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  float dist = length(pa - ba * t);
  // a CSS pixel's share of a device pixel
  float px = max(fwidth(vPos.x), 1e-4);
  float a = vColor.a * clamp((vHalf - dist) / px + 0.5, 0.0, 1.0);
  if (a < 0.002) discard;
  fragColor = vec4(uLinear ? linear(vColor.rgb) : vColor.rgb, 1.0) * a;
}
`

/**
 * A batch's GPU copies: its glyphs' vertex array and buffer, its labels' texture, and its lines'
 * vertex array and buffer.
 * @typedef {{ vao: WebGLVertexArrayObject, buffer: WebGLBuffer, capacity: number, version: number, slots: WebGLTexture, slotRows: number,
 *   lineVao: WebGLVertexArrayObject, lineBuffer: WebGLBuffer, lineCapacity: number }} Copies
 */

export class TextDrawer {
  /** @type {WebGLTexture | null} the atlas's pages, a layer each */ #atlas = null
  #layers = 0
  /** @type {GlyphAtlas | null} */ #atlasOf = null
  /** each page's version as sent @type {number[]} */ #sent = []
  // a batch's copies go with what made it (a view): WebGL frees an object no one holds
  /** @type {WeakMap<object, Copies>} */ #copies = new WeakMap()

  /** @param {WebGL2RenderingContext} gl @param {Programs} programs */
  constructor(gl, programs) {
    this.gl = gl
    this.programs = programs
  }

  /** After a lost context: its GL objects went with it. */
  reset() {
    this.#atlas = null
    this.#layers = 0
    this.#atlasOf = null
    this.#sent = []
    this.#copies = new WeakMap()
  }

  /**
   * Draw a batch over what the framebuffer holds.
   * @param {TextBatch} batch
   * @param {WebGLFramebuffer | null} framebuffer @param {number} width @param {number} height device pixels
   * @param {boolean} linear the framebuffer takes linear colour (it encodes itself)
   * @returns {number} draw calls
   */
  draw(batch, framebuffer, width, height, linear) {
    const glyphs = batch.count > 0 && batch.atlas.pages.length > 0
    if (!glyphs && !batch.lineCount) return 0
    const gl = this.gl, programs = this.programs
    const atlas = glyphs ? this.#sendAtlas(batch.atlas) : null
    const copies = this.#sendBatch(batch)
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.viewport(0, 0, width, height)
    gl.disable(gl.DEPTH_TEST)
    gl.depthMask(false)
    gl.disable(gl.CULL_FACE)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    let calls = 0
    // leaders and underlines first, under the text
    if (batch.lineCount) {
      const lines = programs.ready('text-lines', [], [LINE_VERTEX, LINE_FRAGMENT])
      programs.bound.useProgram(lines.program)
      lines.set('uView', [batch.cssWidth, batch.cssHeight])
      lines.set('uLinear', linear ? 1 : 0)
      programs.bound.bindVertexArray(copies.lineVao)
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, batch.lineCount)
      calls++
    }
    if (glyphs) {
      const program = programs.ready('text', [], [VERTEX, FRAGMENT])
      programs.bound.useProgram(program.program)
      program.set('uAtlas', /** @type {WebGLTexture} */ (atlas))
      program.set('uSlots', copies.slots)
      program.set('uView', [batch.cssWidth, batch.cssHeight])
      program.set('uLinear', linear ? 1 : 0)
      programs.bound.bindVertexArray(copies.vao)
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, batch.count)
      calls++
    }
    programs.bound.bindVertexArray(null)
    gl.disable(gl.BLEND)
    gl.depthMask(true)
    gl.enable(gl.DEPTH_TEST)
    return calls
  }

  /**
   * The atlas as a texture array, a page a layer: made again with more layers when it gains a page,
   * each page sent again when it has gained glyphs.
   * @param {GlyphAtlas} atlas
   * @returns {WebGLTexture}
   */
  #sendAtlas(atlas) {
    const gl = this.gl
    const pages = atlas.pages
    gl.activeTexture(gl.TEXTURE15)
    if (!this.#atlas || this.#atlasOf !== atlas || this.#layers < pages.length) {
      if (this.#atlas) gl.deleteTexture(this.#atlas)
      this.#atlas = /** @type {WebGLTexture} */ (gl.createTexture())
      this.#atlasOf = atlas
      this.#layers = pages.length + 1
      this.#sent = []
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.#atlas)
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, PAGE_SIZE, PAGE_SIZE, this.#layers)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    } else gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.#atlas)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    for (let i = 0; i < pages.length; i++) {
      if (this.#sent[i] === pages[i].version) continue
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, PAGE_SIZE, PAGE_SIZE, 1, gl.RED, gl.UNSIGNED_BYTE, pages[i].data)
      this.#sent[i] = pages[i].version
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null)
    return this.#atlas
  }

  /**
   * A batch's glyphs in their buffer - sent when they change - and where its labels are, sent every
   * frame.
   * @param {TextBatch} batch
   * @returns {Copies}
   */
  #sendBatch(batch) {
    const gl = this.gl
    let c = this.#copies.get(batch.owner)
    if (!c) {
      const vao = /** @type {WebGLVertexArrayObject} */ (gl.createVertexArray())
      const buffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
      this.programs.bound.bindVertexArray(vao)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      for (let a = 0; a < 5; a++) {
        gl.enableVertexAttribArray(a)
        gl.vertexAttribPointer(a, 4, gl.FLOAT, false, GLYPH_FLOATS * 4, a * 16)
        gl.vertexAttribDivisor(a, 1)
      }
      this.programs.bound.bindVertexArray(null)
      const slots = /** @type {WebGLTexture} */ (gl.createTexture())
      gl.activeTexture(gl.TEXTURE15)
      gl.bindTexture(gl.TEXTURE_2D, slots)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.bindTexture(gl.TEXTURE_2D, null)
      const lineVao = /** @type {WebGLVertexArrayObject} */ (gl.createVertexArray())
      const lineBuffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
      this.programs.bound.bindVertexArray(lineVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer)
      for (let a = 0; a < 3; a++) {
        gl.enableVertexAttribArray(a)
        gl.vertexAttribPointer(a, 4, gl.FLOAT, false, LINE_FLOATS * 4, a * 16)
        gl.vertexAttribDivisor(a, 1)
      }
      this.programs.bound.bindVertexArray(null)
      c = { vao, buffer, capacity: 0, version: -1, slots, slotRows: 0, lineVao, lineBuffer, lineCapacity: 0 }
      this.#copies.set(batch.owner, c)
    }
    if (c.version !== batch.version) {
      gl.bindBuffer(gl.ARRAY_BUFFER, c.buffer)
      const floats = batch.count * GLYPH_FLOATS
      if (c.capacity < floats) {
        c.capacity = Math.max(floats, Math.ceil(c.capacity * 1.5))
        gl.bufferData(gl.ARRAY_BUFFER, c.capacity * 4, gl.DYNAMIC_DRAW)
      }
      // none (labels with only a leader left): a length of 0 would send the whole array
      if (floats) gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.glyphs, 0, floats)
      c.version = batch.version
    }
    // the lines, every frame - few, and they move with their labels
    if (batch.lineCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, c.lineBuffer)
      const floats = batch.lineCount * LINE_FLOATS
      if (c.lineCapacity < floats) {
        c.lineCapacity = Math.max(floats, Math.ceil(c.lineCapacity * 1.5))
        gl.bufferData(gl.ARRAY_BUFFER, c.lineCapacity * 4, gl.DYNAMIC_DRAW)
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.lines, 0, floats)
    }
    // where each label is: a texel a label, the rows it needs
    const rows = Math.max(1, Math.ceil(batch.slotCount / SLOT_ROW))
    gl.activeTexture(gl.TEXTURE15)
    gl.bindTexture(gl.TEXTURE_2D, c.slots)
    const width = rows > 1 ? SLOT_ROW : Math.max(1, batch.slotCount)
    if (rows !== c.slotRows || rows === 1) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, rows, 0, gl.RGBA, gl.FLOAT, padded(batch.slots, width * rows * 4))
      c.slotRows = rows
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, rows, gl.RGBA, gl.FLOAT, padded(batch.slots, width * rows * 4))
    gl.bindTexture(gl.TEXTURE_2D, null)
    return c
  }
}

// the atlas's page size (atlas.js PAGE), here without importing the atlas into the renderer's chunk
const PAGE_SIZE = 1024

/**
 * The slots as long as the texture's rows: the array itself when it is, else a copy padded with
 * hidden labels.
 * @param {Float32Array} slots @param {number} length
 */
function padded(slots, length) {
  if (slots.length === length) return slots
  if (slots.length > length) return slots.subarray(0, length)
  const out = new Float32Array(length)
  out.set(slots)
  return out
}
