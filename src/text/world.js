// Laying Text out into glyphs (scene/Text.js): its text set in the page's atlas, a quad a glyph in its
// own x-y plane, and a fragment hook on its material that turns the atlas's distance field into
// sharp letters and a halo. The atlas reaches the material as an ordinary texture, four atlas pages
// to it, a page a channel - a glyph's UVs say which, past 1 (u + 2 x channel). Loaded the first time
// a frame has a Text; installs itself as the textEngine.
import { PAGE, RASTER, SPREAD, pageAtlas } from './atlas.js'
import { layoutText } from './layout.js'
import { Geometry } from '../geometry/Geometry.js'
import { Texture } from '../material/Texture.js'
import { textEngine } from '../scene/Text.js'
import { warnOnce } from '../validate.js'

/** @import { FontFace, GlyphAtlas } from './atlas.js' */
/** @import { Text } from '../scene/Text.js' */

// the letters from the field - its edge softened over about a pixel at any distance - over their
// halo, which goes from whole at its inner edge to nothing at its outer
const FRAGMENT = /* glsl */ `
float ch = floor(vUv.x * 0.5);
vec4 t = texture(uGlyphs, vec2(vUv.x - ch * 2.0, vUv.y));
float d = ch < 0.5 ? t.r : ch < 1.5 ? t.g : ch < 2.5 ? t.b : t.a;
float w = max(fwidth(d) * 0.7, 1e-4);
float fill = smoothstep(0.5 - w, 0.5 + w, d);
float halo = uHaloAlpha > 0.0 ? smoothstep(uHaloEdge.x - w, uHaloEdge.y + w, d) * uHaloAlpha : 0.0;
float a = fill + (1.0 - fill) * halo;
if (a < 0.004) discard;
base.rgb = mix(uHaloColor, base.rgb, fill / a);
base.a *= a;
`

// facing the camera: the quads laid along the camera's own right and up (Text.prepare sets them each
// frame), about the node's point and at its scale - square to the screen wherever it is in the view
const VERTEX = /* glsl */ `
vec3 o = (uModel * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
float s = length(uModel[0].xyz);
local = (inverse(uModel) * vec4(o + (uCameraRight * local.x + uCameraUp * local.y) * s, 1.0)).xyz;
`

/**
 * The atlas as textures, four pages to one: each texture, and the version of each page it holds.
 * @type {WeakMap<GlyphAtlas, { textures: Texture[], versions: number[] }>}
 */
const copies = new WeakMap()

/**
 * The texture holding a group of four atlas pages, brought up to date with them.
 * @param {GlyphAtlas} atlas @param {number} group
 * @returns {Texture}
 */
function pagesTexture(atlas, group) {
  let c = copies.get(atlas)
  if (!c) copies.set(atlas, c = { textures: [], versions: [] })
  let texture = c.textures[group]
  if (!texture) {
    texture = c.textures[group] = new Texture({ image: { data: new Uint8Array(PAGE * PAGE * 4), width: PAGE, height: PAGE }, colorSpace: 'linear', wrap: 'clamp' })
  }
  let changed = false
  for (let k = 0; k < 4; k++) {
    const p = group * 4 + k, page = atlas.pages[p]
    if (!page || c.versions[p] === page.version) continue
    const out = /** @type {{ data: Uint8Array }} */ (texture.image).data, src = page.data
    for (let i = 0, o = k; i < src.length; i++, o += 4) out[o] = src[i]
    c.versions[p] = page.version
    changed = true
  }
  if (changed) texture.needsUpdate()
  return texture
}

/**
 * A Text's font as the atlas takes it: its family, with a style and weight if given (a size in it is
 * left out - the Text's size gives that).
 * @param {string} font
 * @returns {FontFace}
 */
export function faceOf(font) {
  const m = font.match(/^\s*(?:(italic|oblique|normal)\s+)?(?:(normal|bold|bolder|lighter|\d{3})\s+)?(?:[\d.]+[a-z%]*(?:\s*\/\s*[\d.]+[a-z%]*)?\s+)?(.+?)\s*$/i)
  if (!m) return { style: 'normal', weight: '400', family: font }
  return { style: m[1] ?? 'normal', weight: m[2] === 'bold' ? '700' : m[2] && /\d/.test(m[2]) ? m[2] : '400', family: m[3] }
}

/**
 * Lay a Text out: its glyphs as quads in its own plane, its material given the atlas and its halo.
 * False while its font is still loading - `fontLoaded` is called once it is in.
 * @param {Text} text @param {GlyphAtlas | null} [atlas] (tests give one with a stand-in rasteriser)
 * @param {() => void} [fontLoaded]
 * @returns {boolean}
 */
export function build(text, atlas = pageAtlas(), fontLoaded) {
  if (!atlas) return true
  const font = faceOf(text.font)
  if (!atlas.ready(font, fontLoaded)) return false
  const block = layoutText(atlas, text.text, { font, size: text.size, lineHeight: text.lineHeight, maxWidth: text.maxWidth ?? Infinity, align: text.align })
  // the block on the node's point: by its left end, middle or right end, and upright its middle
  const dx = text.align === 'left' ? 0 : text.align === 'right' ? -block.width : -block.width / 2
  const dy = block.height / 2
  const glyphs = block.glyphs.filter((g) => g.glyph.page < 4)
  if (glyphs.length < block.glyphs.length) warnOnce(text, 'Text: the glyph atlas is full - more than four pages of glyphs - so some letters are left out')
  const n = glyphs.length
  const positions = new Float32Array(n * 12), normals = new Float32Array(n * 12), uvs = new Float32Array(n * 8)
  const indices = n * 4 > 65535 ? new Uint32Array(n * 6) : new Uint16Array(n * 6)
  let radius = 0
  glyphs.forEach((g, i) => {
    const gl = g.glyph, shift = (gl.page & 3) * 2
    const x0 = g.x + dx, x1 = x0 + g.width, y0 = dy - g.y, y1 = y0 - g.height
    const u0 = gl.x / PAGE + shift, u1 = (gl.x + gl.width) / PAGE + shift, v0 = gl.y / PAGE, v1 = (gl.y + gl.height) / PAGE
    positions.set([x0, y0, 0, x1, y0, 0, x0, y1, 0, x1, y1, 0], i * 12)
    for (let k = 0; k < 4; k++) normals[i * 12 + k * 3 + 2] = 1
    uvs.set([u0, v0, u1, v0, u0, v1, u1, v1], i * 8)
    // top left, bottom left, bottom right; top left, bottom right, top right - facing +z
    const v = i * 4
    indices.set([v, v + 2, v + 3, v, v + 3, v + 1], i * 6)
    radius = Math.max(radius, Math.hypot(Math.max(-x0, x1), Math.max(y0, -y1)))
  })
  const old = text.geometry
  text.geometry = new Geometry({ positions, normals, uvs, indices })
  old.dispose()

  // the halo's edges in the field: a field unit is 2 x SPREAD raster pixels, an em RASTER of them
  const h = text.halo, unit = RASTER / (2 * SPREAD)
  const inner = h ? Math.max(0.1, 0.5 - h.width * unit) : 0.5
  const outer = h ? Math.max(0.06, inner - h.blur * unit) : 0.5
  text.material.shader = /** @type {any} */ ({
    fragment: FRAGMENT,
    ...(text.facing === 'camera' ? { vertex: VERTEX, bounds: radius * 2 } : {}),
    uniforms: { uGlyphs: pagesTexture(atlas, 0), uHaloColor: h?.color ?? '#000000', uHaloAlpha: h ? 1 : 0, uHaloEdge: [outer, Math.max(inner, outer)],
      ...(text.facing === 'camera' ? { uCameraRight: [1, 0, 0], uCameraUp: [0, 1, 0] } : {}) },
  })
  return true
}

/**
 * Make this the way Text is laid out.
 * @param {() => void} fontLoaded called when a web font a Text waits for has loaded
 */
export function install(fontLoaded) {
  textEngine.current = { build: (text) => build(text, pageAtlas(), fontLoaded) }
}
