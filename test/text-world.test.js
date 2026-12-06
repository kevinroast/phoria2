// Text in the world (scene/Text.js, laid out by text/world.js): its glyphs as quads in its own plane,
// placed on its point by its alignment; its halo and facing handed to its material's shader; laid
// out again only when what it shows changes - all from a stand-in atlas, without a canvas.
import { afterEach, describe, expect, it } from 'vitest'
import { GlyphAtlas, PAGE, RASTER, SPREAD } from '../src/text/atlas.js'
import { build, faceOf } from '../src/text/world.js'
import { Text, textEngine } from '../src/scene/Text.js'
import { PerspectiveCamera, Scene, create } from '../src/index.js'
import { collect } from '../src/frame.js'

/** A rasteriser drawing every character as a box, 24 raster pixels on (a space 12), an em tall. */
function boxes() {
  return {
    glyph(/** @type {string} */ char) {
      const advance = char === ' ' ? 12 : 24
      if (char === ' ') return { width: 0, height: 0, coverage: [], left: 0, top: 0, advance }
      const w = 20 + 2 * SPREAD, h = 30 + 2 * SPREAD
      return { width: w, height: h, coverage: new Uint8Array(w * h).fill(255), left: -SPREAD, top: 30 + SPREAD, advance }
    },
    advance: (/** @type {string} */ text) => Array.from(text).reduce((w, c) => w + (c === ' ' ? 12 : 24), 0),
    metrics: () => ({ ascent: 36, descent: 12 }),
  }
}

/** A Text laid out from a fresh stand-in atlas. @param {any} o */
function laidOut(o) {
  const text = new Text({ text: 'ab', ...o })
  build(text, new GlyphAtlas(boxes()))
  return text
}

/** Its quads' extent in its own plane. @param {Text} text */
function extent(text) {
  const p = text.geometry.positions
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (let i = 0; i < p.length; i += 3) {
    x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i])
    y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1])
    expect(p[i + 2]).toBe(0)
  }
  return { x0, x1, y0, y1 }
}

// a character's advance at size 1, and the padding round its quad
const ADV = 24 / RASTER, PAD = SPREAD / RASTER

afterEach(() => { textEngine.current = null })

describe('Text laid out', () => {
  it('is a quad a glyph, facing +z, from the atlas', () => {
    const text = laidOut({ text: 'ab c' })
    // three glyphs - the space has nothing to draw
    expect(text.geometry.vertexCount).toBe(12)
    expect(text.geometry.indices?.length).toBe(18)
    expect(Array.from(text.geometry.normals.slice(0, 3))).toEqual([0, 0, 1])
    const uv = text.geometry.uvs
    for (let i = 0; i < uv.length; i++) expect(uv[i]).toBeGreaterThanOrEqual(0)
    // a glyph's quad, its corner in the atlas: on page 0, the red channel - no shift past 1
    expect(uv[2] - uv[0]).toBeCloseTo((20 + 2 * SPREAD) / PAGE)
    expect(uv[0]).toBeLessThan(1)
  })

  it('sits on its point by its alignment, upright its middle', () => {
    const middle = extent(laidOut({ text: 'ab', size: 2 }))
    // the block 2 x 24 raster pixels wide at size 2, its glyphs' quads padded beyond it
    expect(middle.x0).toBeCloseTo(-2 * ADV - 2 * PAD)
    // b's quad: from its advance less the padding, the ink and both paddings wide - at size 2, less half the block
    expect(middle.x1).toBeCloseTo(2 * (24 + 20 + SPREAD) / RASTER - 2 * ADV)
    expect(extent(laidOut({ text: 'ab', align: 'left' })).x0).toBeCloseTo(-PAD)
    expect(extent(laidOut({ text: 'ab', align: 'right' })).x1).toBeCloseTo(-ADV + 20 / RASTER + PAD)
    // a line at line-height 1 (lineHeight times the size) centred on the point, its glyphs padded
    const upright = extent(laidOut({ text: 'a', lineHeight: 1 }))
    expect((upright.y0 + upright.y1) / 2).toBeCloseTo(0.5 - (36 - 15) / RASTER, 1)
  })

  it('wraps to its width, in world units', () => {
    expect(laidOut({ text: 'aa aa', size: 1 }).geometry.vertexCount).toBe(16)
    const one = extent(laidOut({ text: 'aa aa' })), two = extent(laidOut({ text: 'aa aa', maxWidth: 3 * ADV }))
    expect(two.y1 - two.y0).toBeCloseTo(one.y1 - one.y0 + 1.2)
  })

  it('gives its material the atlas, its halo, and - facing the camera - a vertex hook', () => {
    const plain = laidOut({})
    const s = /** @type {NonNullable<Text['material']['shader']>} */ (plain.material.shader)
    expect(s.fragment).toContain('uGlyphs')
    expect(s.vertex).toBe('')
    expect(s.uniforms.uHaloAlpha).toBe(0)
    const haloed = laidOut({ halo: { color: '#ff0000', width: 0.05, blur: 0.03 } }).material.shader
    // a field unit is 2 x SPREAD raster pixels, an em RASTER of them
    const unit = RASTER / (2 * SPREAD)
    expect(haloed?.uniforms.uHaloAlpha).toBe(1)
    expect(haloed?.uniforms.uHaloEdge).toEqual([0.5 - 0.08 * unit, 0.5 - 0.05 * unit].map((v) => expect.closeTo(v, 5)))
    // one wider than the field reaches is kept inside it, gone before the quad's edge
    expect(laidOut({ halo: { width: 0.2, blur: 0.2 } }).material.shader?.uniforms.uHaloEdge).toEqual([0.06, 0.1])
    const facing = laidOut({ facing: 'camera' }).material.shader
    expect(facing?.vertex).toContain('uCameraRight')
    expect(facing?.bounds).toBeGreaterThan(0)
  })

  it('reads a font family, with a style and weight, leaving out a size', () => {
    expect(faceOf('sans-serif')).toEqual({ style: 'normal', weight: '400', family: 'sans-serif' })
    expect(faceOf('italic 600 Inter, sans-serif')).toEqual({ style: 'italic', weight: '600', family: 'Inter, sans-serif' })
    expect(faceOf('bold 20px/1.2 Georgia, serif')).toEqual({ style: 'normal', weight: '700', family: 'Georgia, serif' })
    // keywords in any case
    expect(faceOf('Bold Italic Georgia, serif')).toEqual({ style: 'italic', weight: '700', family: 'Georgia, serif' })
    expect(faceOf('LIGHTER Inter')).toMatchObject({ weight: '100' })
    // no options at all: told what it needs
    expect(() => new Text(/** @type {any} */ (undefined))).toThrow(/'text' is required/)
  })
})

describe('Text in a frame', () => {
  it('asks for its layout code, then is laid out once - again only when what it shows changes', () => {
    const scene = new Scene(), camera = new PerspectiveCamera({ position: [0, 0, 5] })
    const text = scene.add(new Text({ text: 'Hall B', color: '#ff0000' }))
    expect(collect(scene, camera).wantsText).toBe(true)
    expect(text.geometry.vertexCount).toBe(0)
    let builds = 0
    textEngine.current = { build: (t) => { builds++; return build(t, new GlyphAtlas(boxes())) } }
    expect(collect(scene, camera).wantsText).toBeUndefined()
    expect(text.geometry.vertexCount).toBe(20)
    collect(scene, camera)
    expect(builds).toBe(1)
    // a new colour is its material's, not a new layout
    text.color = '#00ff00'
    collect(scene, camera)
    expect(builds).toBe(1)
    expect(text.material.color.getHex()).toBe(0x00ff00)
    text.text = 'Hall C'
    collect(scene, camera)
    expect(builds).toBe(2)
  })

  it('facing the camera, is given the camera\'s right and up each frame', () => {
    const scene = new Scene()
    const text = scene.add(new Text({ text: 'PDU', facing: 'camera' }))
    textEngine.current = { build: (t) => build(t, new GlyphAtlas(boxes())) }
    // a camera turned to look along +x: its right is +z
    const camera = new PerspectiveCamera({ position: [0, 0, 0], target: [5, 0, 0] })
    collect(scene, camera)
    const u = /** @type {any} */ (text.material.shader).uniforms
    expect(u.uCameraRight.map((v) => +v.toFixed(5))).toEqual([0, 0, 1])
    expect(u.uCameraUp.map((v) => +v.toFixed(5))).toEqual([0, 1, 0])
  })

  it('has bounds before it is laid out, about as big as its text', () => {
    const scene = new Scene()
    scene.add(new Text({ text: 'Hall B', size: 2, position: [10, 0, 0] }))
    const b = scene.bounds
    expect(b.min.x).toBeLessThan(10)
    expect(b.max.x).toBeGreaterThan(10)
    expect(b.max.x - b.min.x).toBeCloseTo(6 * 0.55 * 2)
  })

  it('round-trips through JSON as its options, not its glyphs', () => {
    const text = laidOut({ text: 'Hall B', size: 0.4, color: '#cfd8e3', halo: '#000000', align: 'left', maxWidth: 3, facing: 'camera' })
    const json = /** @type {any} */ (text.toJSON())
    expect(json).toMatchObject({ type: 'text', text: 'Hall B', size: 0.4, color: '#cfd8e3', halo: { color: '#000000', width: 0.08, blur: 0.08 }, align: 'left', maxWidth: 3, facing: 'camera' })
    expect(json.geometry).toBeUndefined()
    const back = /** @type {Text} */ (create(json))
    expect(back.layoutKey()).toBe(text.layoutKey())
    expect(text.clone().layoutKey()).toBe(text.layoutKey())
  })
})

describe('a web font still loading', () => {
  /** A stand-in rasteriser whose 'Web' font loads when told to. */
  function loading() {
    let resolve = () => {}
    const loaded = new Promise((r) => { resolve = () => r(undefined) })
    let done = false
    loaded.then(() => { done = true })
    return { rasteriser: { ...boxes(), ready: (/** @type {any} */ f) => (!f.family.startsWith('Web') || done ? true : loaded) }, load: () => { resolve(); return loaded.then(() => {}) } }
  }

  it('leaves Text unmade until it is in, then says so', async () => {
    const { rasteriser, load } = loading()
    const atlas = new GlyphAtlas(rasteriser)
    let woken = 0
    const text = new Text({ text: 'Hall B', font: '600 Web, sans-serif' })
    expect(build(text, atlas, () => woken++)).toBe(false)
    // asked again while it loads: still waiting, and told once
    expect(build(text, atlas, () => woken++)).toBe(false)
    expect(text.geometry.vertexCount).toBe(0)
    expect(atlas.version).toBe(0)
    await load()
    expect(woken).toBe(2)
    expect(build(text, atlas)).toBe(true)
    expect(text.geometry.vertexCount).toBe(20)
    // a font that isn't a web font is ready at once
    expect(atlas.ready({ style: 'normal', weight: '400', family: 'serif' })).toBe(true)
  })

  it('waits for the faces of characters not drawn yet - a font split by unicode-range', async () => {
    // 'Web' draws ASCII at once; past it, a range that loads when first asked for
    let resolve = () => {}
    const loaded = new Promise((r) => { resolve = () => r(undefined) })
    let done = false
    loaded.then(() => { done = true })
    /** @type {string[]} */
    const asked = []
    const atlas = new GlyphAtlas({ ...boxes(), ready: (/** @type {any} */ _f, /** @type {string} */ text) => {
      asked.push(text)
      return /^[\x20-\x7e]*$/.test(text) || done ? true : loaded
    } })
    const web = { style: 'normal', weight: '400', family: 'Web' }
    let woken = 0
    expect(atlas.ready(web, () => woken++, 'Hall')).toBe(true)
    expect(atlas.ready(web, () => woken++, 'Hall')).toBe(true)
    // a Polish name: its letters past ASCII wait for their range
    expect(atlas.ready(web, () => woken++, 'Łódź')).toBe(false)
    expect(build(new Text({ text: 'Łódź', font: 'Web' }), atlas)).toBe(false)
    resolve()
    await loaded
    expect(woken).toBe(1)
    expect(atlas.ready(web, () => woken++, 'Łódź')).toBe(true)
    // each character asked about once: the font and 'Hal', then 'Łódź'
    expect(asked).toEqual(['Hal', 'Łódź', 'Łódź'])
  })

  it('leaves a GPU label out until it is in, then the view is told', async () => {
    const { GpuLabels, lookOf } = await import('../src/text/labels.js')
    const { rasteriser, load } = loading()
    const web = { ...lookOf(/** @type {any} */ ({ fontSize: '13px', fontFamily: 'Web', color: 'rgb(255, 255, 255)' })) }
    const gpu = new GpuLabels(null, new GlyphAtlas(rasteriser), () => web)
    let told = 0
    gpu.onFontLoad = () => told++
    const style = { place: 'center', offset: [0, 0], className: '', priority: 0, overlap: 'hide', occlude: false, leader: false, edge: null, minScale: 0, render: 'gpu', font: '', color: null, halo: null }
    const label = /** @type {any} */ ({ key: 'a', text: 'ab', style, ndc: [0, 0], depth: 0.5, visible: true, scale: 1 })
    expect(gpu.measure([label], 150).items).toEqual([])
    await load()
    expect(told).toBe(1)
    expect(gpu.measure([label], 150).items).toHaveLength(1)
  })
})
