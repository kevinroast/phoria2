// GPU labels (src/text/labels.js): which of a frame's labels take part in the layout, where each
// goes, and what the GPU is given to draw them - from a stand-in atlas, so no canvas is needed. And
// HTML and GPU labels laid out together, giving way to each other.
import { afterAll, describe, expect, it, vi } from 'vitest'
import { GpuLabels, fontOf, haloEdges, haloOf, lookOf } from '../src/text/labels.js'
import { GlyphAtlas, RASTER, SPREAD } from '../src/text/atlas.js'
import { GLYPH_FLOATS, LINE_FLOATS } from '../src/webgl/text.js'
import { LabelLayer, textShadow } from '../src/labels.js'
import { Label, View } from '../src/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 50))
  page.restore()
})

/** A rasteriser drawing every character as a box, 24 raster pixels on (a space 12). */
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

const style = (o = {}) => ({ place: 'center', offset: [0, 0], className: '', priority: 0, overlap: 'hide', occlude: false, leader: false, edge: null, minScale: 0, render: 'gpu',
  font: '', color: null, halo: null, ...o })

/** A frame's label, at a point in the view (ndc). */
const label = (key, text, ndc = [0, 0], o = {}) => /** @type {any} */ ({ key, node: null, index: null, text, style: style(o.style), position: [0, 0, 0], ndc, depth: o.depth ?? 0.5, visible: o.visible ?? true, scale: 1, fade: o.fade, occluded: o.occluded })

// with no page to ask, a label is 13px: a character 24 raster pixels on is 6.5px
const W = 24 * 13 / RASTER
// and a line, at line-height: normal, the stand-in font's ascent and descent: an em
const LINE = 13

describe('GPU labels', () => {
  const make = () => new GpuLabels(null, new GlyphAtlas(boxes()))

  it('size the labels to lay out, and count those left out and why', () => {
    const gpu = make()
    const { items, counts } = gpu.measure([
      label('a', 'abc'),
      label('off', 'x', [0, 0], { visible: false }),
      label('gone', 'x', [0, 0], { fade: 0 }),
      label('behind', 'x', [0, 0], { occluded: true }),
      label('dim', 'xy', [0.5, 0], { occluded: true, style: { overlap: 'dim' } }),
    ], 150)
    expect(items.map((i) => i.label.key)).toEqual(['a', 'dim'])
    expect(items[0].width).toBeCloseTo(3 * W)
    expect(items[0].height).toBeCloseTo(LINE)
    expect(counts).toEqual({ total: 5, offscreen: 1, zoomedOut: 0, occluded: 1 })
  })

  it('place each label, and give the GPU its corner and how strongly it shows', () => {
    const gpu = make()
    const { items } = gpu.measure([label('a', 'ab', [0, 0]), label('b', 'ab', [0.6, 0], { fade: 0.5 })], 150)
    expect(gpu.arrange(items, 300, 150)).toEqual({ shown: 2, dimmed: 0, overlapped: 0 })
    expect(items[0].state).toBe('show')
    const batch = /** @type {import('../src/webgl/text.js').TextBatch} */ (gpu.batch(items, 300, 150))
    expect(batch.count).toBe(4)
    expect(batch.slotCount).toBe(2)
    const slot = (/** @type {number} */ k) => Array.from(batch.slots.slice(k * 4, k * 4 + 3))
    // centred on its point, in whole pixels
    expect(slot(0)).toEqual([Math.round(150 - W), Math.round(75 - LINE / 2), 1])
    expect(batch.lineCount).toBe(0)
    expect(slot(1)[2]).toBe(0.5)
    // each glyph knows its label's slot
    expect(batch.glyphs[GLYPH_FLOATS * 2 + 16]).toBe(1)
  })

  it('hide one label under another, and dim one whose overlap is dim', () => {
    const gpu = make()
    const { items } = gpu.measure([
      label('first', 'abc', [0, 0], { style: { priority: 2 } }),
      label('second', 'abc', [0, 0], { style: { priority: 1 } }),
      label('third', 'abc', [0, 0], { style: { overlap: 'dim' } }),
    ], 150)
    expect(gpu.arrange(items, 300, 150)).toEqual({ shown: 1, dimmed: 1, overlapped: 1 })
    const batch = /** @type {any} */ (gpu.batch(items, 300, 150))
    expect([0, 1, 2].map((k) => batch.slots[k * 4 + 2])).toEqual([1, 0, Math.fround(0.4)])
  })

  it('make the glyphs again only when labels come, go or change their text', () => {
    const gpu = make()
    const frame = (/** @type {any[]} */ labels) => {
      const { items } = gpu.measure(labels, 150)
      gpu.arrange(items, 300, 150)
      return /** @type {any} */ (gpu.batch(items, 300, 150))
    }
    const a = label('a', 'ab', [-0.5, 0]), b = label('b', 'cd', [0.5, 0])
    const first = frame([a, b]).version
    // moving costs only the slots
    expect(frame([{ ...a, ndc: [-0.4, 0] }, b]).version).toBe(first)
    expect(frame([a, { ...b, text: 'cde' }])).toMatchObject({ version: first + 1, count: 5 })
    expect(frame([a])).toMatchObject({ version: first + 2, count: 2, slotCount: 1 })
  })

  it('draw a leader from the point to the label, a dot on the point, and the text at its column\'s edge', () => {
    const gpu = make()
    const { items } = gpu.measure([
      label('a', 'ab', [0.5, 0.5], { style: { leader: true, edge: 'right' } }),
      label('b', 'abcd', [0.5, -0.5], { style: { leader: true, edge: 'right' } }),
    ], 150)
    gpu.arrange(items, 300, 150)
    const batch = /** @type {any} */ (gpu.batch(items, 300, 150))
    const lines = Array.from({ length: batch.lineCount }, (_, k) => Array.from(batch.lines.slice(k * LINE_FLOATS, k * LINE_FLOATS + 9)))
    // a line and a dot each
    expect(lines).toHaveLength(4)
    const [line, dot] = lines
    // from the point (225, 37.5) to the inner end of the label's bottom
    expect(line.slice(0, 2)).toEqual([225, 37.5])
    expect(line[8]).toBe(0.5)
    expect(dot.slice(0, 4)).toEqual([225, 37.5, 225, 37.5])
    expect(dot[8]).toBe(2.5)
    // the column as wide as 'abcd', both right-aligned at 16px in from the edge
    expect(batch.slots[0] + 2 * W).toBeCloseTo(300 - 16, 0)
    expect(batch.slots[4] + 4 * W).toBeCloseTo(300 - 16, 0)
    expect(line[2]).toBeCloseTo(300 - 16 - 4 * W, 0)
  })

  it('make room for a class\'s padding and underline, and draw the underline under it', () => {
    const look = { ...lookOf(/** @type {any} */ ({ fontSize: '13px', lineHeight: 'normal', color: 'rgb(255, 255, 255)', textShadow: 'none',
      paddingLeft: '4px', paddingTop: '2px', paddingRight: '4px', paddingBottom: '2px', borderBottomStyle: 'solid', borderBottomWidth: '2px', borderBottomColor: 'rgb(255, 0, 0)' })) }
    expect(look).toMatchObject({ pad: [4, 2, 4, 2], rule: 2, ruleColor: [1, 0, 0, 1] })
    // a class's look, as the page's CSS would give it
    const tagged = new GpuLabels(null, new GlyphAtlas(boxes()), (className) => (className === 'tag' ? look : lookOf(/** @type {any} */ ({}))))
    const { items } = tagged.measure([label('a', 'ab', [0, 0], { style: { className: 'tag' } })], 150)
    expect(items[0].width).toBeCloseTo(2 * W + 8)
    expect(items[0].height).toBeCloseTo(LINE + 6)
    tagged.arrange(items, 300, 150)
    const batch = /** @type {any} */ (tagged.batch(items, 300, 150))
    expect(batch.lineCount).toBe(1)
    const rule = Array.from(batch.lines.slice(0, 9))
    expect(rule[1]).toBe(rule[3])
    expect(rule[8]).toBe(1)
    // the glyphs in from the padding
    expect(batch.glyphs[0]).toBeCloseTo(4 - SPREAD * 13 / RASTER)
  })

  it('draw nothing without an atlas', () => {
    const gpu = new GpuLabels(null)
    if (gpu.atlas) return
    const { items } = gpu.measure([label('a', 'ab')], 150)
    expect(items).toEqual([])
    expect(gpu.batch(items, 300, 150)).toBeNull()
  })
})

describe('GPU label looks', () => {
  const cs = (/** @type {Record<string, string>} */ o) => /** @type {any} */ ({ fontSize: '16px', lineHeight: 'normal', fontStyle: 'normal', fontWeight: '700', fontFamily: 'Inter, sans-serif', color: 'rgb(255, 204, 0)', textShadow: 'none', ...o })

  it('come from the computed style', () => {
    const look = lookOf(cs({ lineHeight: '24px' }))
    expect(look).toMatchObject({ font: { style: 'normal', weight: '700', family: 'Inter, sans-serif' }, size: 16, lineHeight: 1.5, haloBlur: 0 })
    expect(look.color).toEqual([1, 0.8, 0, 1])
    expect(look.halo[3]).toBe(0)
  })

  it('take a text-shadow as a soft halo: its colour, fainter behind thin strokes, as far out as its blur', () => {
    expect(haloOf('rgba(0, 0, 0, 0.5) 1px 2px 3px')).toEqual({ color: [0, 0, 0, 0.5], blur: 3 })
    expect(haloOf('rgb(10, 20, 30) 0px 0px 4px, rgb(0, 0, 0) 0px 0px 8px')?.blur).toBe(4)
    expect(haloOf('none')).toBeNull()
    // a colour in a newer notation, as browsers keep oklch() computed: painted to read it, and its
    // numbers not taken for the shadow's lengths
    const pixel = { fillStyle: '', clearRect() {}, fillRect() {}, getImageData: () => ({ data: [51, 102, 153, 255] }) }
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return pixel } })
    try {
      expect(haloOf('oklch(0.5 0.1 200) 1px 2px 3px')).toEqual({ color: [0.2, 0.4, 0.6, 1], blur: 3 })
      expect(lookOf(cs({ color: 'oklch(0.5 0.1 200)' })).color).toEqual([0.2, 0.4, 0.6, 1])
    } finally {
      vi.unstubAllGlobals()
    }
    const small = lookOf(cs({ fontSize: '12px', fontWeight: '400', textShadow: 'rgb(0, 0, 0) 0px 0px 3px' }))
    const large = lookOf(cs({ fontSize: '32px', fontWeight: '400', textShadow: 'rgb(0, 0, 0) 0px 0px 3px' }))
    expect(small.halo[3]).toBeLessThan(large.halo[3])
    expect(small.halo[3]).toBeGreaterThan(0.3)
    // whole at the text's edge, gone by its blur - or by the edge of the field, before the quad's
    const [outer, inner] = haloEdges(large)
    expect(inner).toBe(0.5)
    expect(outer).toBeCloseTo(0.5 - 3 * RASTER / 32 / (2 * SPREAD))
    expect(haloEdges(small)[0]).toBeGreaterThan(0)
  })
})

describe('font, color and halo options', () => {
  const tag = () => ({ ...lookOf(/** @type {any} */ ({ fontSize: '13px', color: 'rgb(255, 255, 255)', textShadow: 'rgb(0, 0, 0) 0px 0px 3px' })) })
  const labels = () => new GpuLabels(null, new GlyphAtlas(boxes()), tag)
  const lookOfLabel = (/** @type {any} */ o) => {
    const l = new Label({ text: 'ab', position: [0, 0, 0], render: 'gpu', ...o })
    const gpu = labels()
    const { items } = gpu.measure([label('a', 'ab', [0, 0], { style: { font: l.font, color: l.color, halo: l.halo } })], 150)
    gpu.arrange(items, 300, 150)
    const batch = /** @type {any} */ (gpu.batch(items, 300, 150))
    return { item: items[0], color: Array.from(batch.glyphs.slice(8, 12)), halo: Array.from(batch.glyphs.slice(12, 16)), edges: Array.from(batch.glyphs.slice(18, 20)) }
  }

  it('are checked, and kept as given', () => {
    const l = new Label({ text: 'a', position: [0, 0, 0], font: '600 14px Inter, sans-serif', color: 0xffcc00, halo: '#123456' })
    expect(l).toMatchObject({ font: '600 14px Inter, sans-serif', color: '#ffcc00', halo: { color: '#123456', width: 1, blur: 1 } })
    expect(new Label({ text: 'a', position: [0, 0, 0], halo: { width: 2 } }).halo).toEqual({ color: '#000000', width: 2, blur: 1 })
    expect(new Label({ text: 'a', position: [0, 0, 0], halo: false }).halo).toBe(false)
    expect(() => new Label({ text: 'a', position: [0, 0, 0], halo: /** @type {any} */ ({ size: 2 }) })).toThrow(/halo/)
    expect(() => new Label({ text: 'a', position: [0, 0, 0], font: 'Inter' })).toThrow(/font/)
    // a size without a unit is no CSS font: the browser would ignore it
    expect(() => new Label({ text: 'a', position: [0, 0, 0], font: '14 sans-serif' })).toThrow(/font/)
    expect(new Label({ text: 'a', position: [0, 0, 0], font: 'italic 600 1.2em/1.4 Georgia, serif' }).font).toBe('italic 600 1.2em/1.4 Georgia, serif')
    const json = l.toJSON()
    expect(json).toMatchObject({ font: '600 14px Inter, sans-serif', color: '#ffcc00', halo: { color: '#123456', width: 1, blur: 1 } })
    expect(/** @type {any} */ (l.clone())).toMatchObject({ font: l.font, color: l.color, halo: l.halo })
  })

  it('read a font without a page: style, weight, size, line height and family', () => {
    expect(fontOf('italic 600 14px/20px Inter, sans-serif')).toEqual({ font: { style: 'italic', weight: '600', family: 'Inter, sans-serif' }, size: 14, lineHeight: 20 / 14 })
    expect(fontOf('bold 10px serif')).toMatchObject({ font: { weight: '700', family: 'serif' }, lineHeight: 0 })
    expect(fontOf('Bold 10PX serif')).toMatchObject({ font: { style: 'normal', weight: '700', family: 'serif' }, size: 10 })
    expect(fontOf('large serif')).toEqual({})
  })

  it('go over the class on a GPU label: its size, colour and halo', () => {
    const plain = lookOfLabel({})
    const big = lookOfLabel({ font: '26px sans-serif', color: '#ff0000', halo: { color: '#0000ff', width: 2, blur: 0 } })
    expect(big.item.width).toBeCloseTo(plain.item.width * 2)
    expect(big.color).toEqual([1, 0, 0, 1])
    expect(big.halo).toEqual([0, 0, 1, 1])
    // a solid outline: whole out to its width, gone just past it
    expect(big.edges[0]).toBeCloseTo(big.edges[1])
    expect(big.edges[1]).toBeCloseTo(0.5 - 2 * RASTER / 26 / (2 * SPREAD))
    // the class's soft shadow, or none
    expect(plain.halo[3]).toBeGreaterThan(0)
    expect(lookOfLabel({ halo: false }).halo[3]).toBe(0)
  })

  it('are a text-shadow on an HTML label', () => {
    expect(textShadow({ color: '#000000', width: 0, blur: 3 })).toBe('0 0 3px #000000')
    const outline = textShadow({ color: '#000000', width: 1, blur: 1 }).split(', ')
    expect(outline).toHaveLength(8)
    expect(outline[0]).toBe('1px 0px 1px #000000')
    const layer = new LabelLayer(page.canvas())
    layer.update([label('a', 'a', [0, 0], { style: { render: 'html', font: '600 14px serif', color: '#ff0000', halo: false } })])
    const el = /** @type {any} */ (layer).shown[0]
    expect(el.style).toMatchObject({ font: '600 14px serif', color: '#ff0000', textShadow: 'none' })
    layer.dispose()
  })
})

describe('HTML and GPU labels together', () => {
  it('give way to each other in one layout', () => {
    const layer = new LabelLayer(page.canvas())
    const html = label('html', 'html', [0, 0], { style: { render: 'html', priority: 1 } })
    const gpu = make()
    const { items } = gpu.measure([label('under', 'abcdefgh', [0, 0]), label('clear', 'ab', [0.8, 0.8], { style: { priority: 5 } })], 150)
    const stats = layer.update([html], [], items)
    // the HTML label matters more than the GPU label in its place, less than none elsewhere
    expect(items.map((i) => i.state)).toEqual(['hide', 'show'])
    expect(stats).toMatchObject({ total: 1, shown: 2, overlapped: 1 })
    layer.dispose()

    function make() { return new GpuLabels(null, new GlyphAtlas(boxes())) }
  })

  it('a view takes render: gpu labels, and keeps them in JSON', () => {
    const view = new View({ canvas: page.canvas(), renderMode: 'manual' })
    const l = view.scene.add(new Label({ text: 'gpu', position: [0, 0, 0], render: 'gpu' }))
    view.render()
    expect(l.toJSON()).toMatchObject({ render: 'gpu' })
    expect(() => new Label({ content: /** @type {any} */ ({}), position: [0, 0, 0], render: 'gpu' })).toThrow(/render/)
    view.dispose()
  })
})

describe('explain() with GPU text', () => {
  it('counts GPU labels and Text, and says when a Text is not drawn yet', async () => {
    const view = new View({ canvas: page.canvas(), renderMode: 'manual', camera: { position: [0, 0, 10], target: [0, 0, 0] } })
    view.scene.add(new Label({ text: 'gpu', position: [0, 0, 0], render: 'gpu' }), new Label({ text: 'html', position: [1, 0, 0] }))
    const { Text } = await import('../src/index.js')
    view.scene.add(new Text({ text: 'Hall B' }))
    const text = await view.explain()
    expect(text).toMatch(/Labels: .* - 1 drawn by the GPU/)
    // the fake page has no canvas to draw glyphs with: no atlas, and the Text waits for its code
    expect(text).toMatch(/GPU text: 1 Text \(1 not drawn yet/)
    view.dispose()
  })
})
