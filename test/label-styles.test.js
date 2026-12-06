// The label layer writes a label's style only when it changes: a thousand labels standing still cost
// the page nothing, and moving ones just their place (and their order, when that changes).
import { afterAll, describe, expect, it } from 'vitest'
import { Label, View } from '../src/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 50))
  page.restore()
})

/** A view of labels in a row, drawn once, each label element's style writes counted from then on. */
function labelled(n = 6) {
  const view = new View({ canvas: page.canvas(), renderMode: 'manual', camera: { position: [0, 0, 10], target: [0, 0, 0] } })
  const labels = Array.from({ length: n }, (_, i) => view.scene.add(new Label({ text: `label ${i}`, position: [i - n / 2, (i % 3) - 1, 0], overlap: 'show' })))
  view.render()
  const root = /** @type {any} */ (view.canvas).siblings.find((/** @type {any} */ el) => el.className === 'phoria-labels')
  /** @type {string[]} */
  const writes = []
  const elements = root.children.filter((/** @type {any} */ el) => String(el.className).includes('phoria-label'))
  for (const el of elements) {
    el.style = new Proxy(el.style, {
      set(target, key, value) {
        writes.push(String(key))
        target[key] = value
        return true
      },
    })
  }
  return { view, labels, writes, elements }
}

describe('label styles', () => {
  it('are not written again while nothing changes', () => {
    const { view, writes, elements } = labelled()
    expect(elements.length).toBe(6)
    view.render()
    view.render()
    expect(writes).toEqual([])
    view.dispose()
  })

  it('are written for a label that moves: its place, and nothing it already has', () => {
    const { view, labels, writes, elements } = labelled()
    const before = elements.map((/** @type {any} */ el) => el.style.transform)
    labels[2].position.x += 1.5
    view.render()
    // one label's place - not its display or opacity, which it has, nor any other label's anything
    expect(writes).toEqual(['transform'])
    expect(elements.filter((/** @type {any} */ el, /** @type {number} */ i) => el.style.transform !== before[i])).toHaveLength(1)
    view.dispose()
  })

  it('are placed across the canvas inside its border, not its bounding box', () => {
    const canvas = /** @type {any} */ (page.canvas())
    // a 20px border: the bounding box 40px larger than the canvas inside it
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 340, bottom: 190, width: 340, height: 190 })
    const view = new View({ canvas, renderMode: 'manual', camera: { position: [0, 0, 10], target: [0, 0, 0] } })
    view.scene.add(new Label({ text: 'middle', position: [0, 0, 0] }))
    view.render()
    const root = /** @type {any} */ (view.canvas).siblings.find((/** @type {any} */ el) => el.className === 'phoria-labels')
    const el = root.children.find((/** @type {any} */ e) => String(e.className).includes('phoria-label'))
    // in the middle of 300 x 150: its 60 x 16 box at 120, 67
    expect(el.style.transform).toMatch(/^translate\(120px, 67px\)/)
    view.dispose()
  })

  it('hide a label another covers, and show it again, each written once', () => {
    const view = new View({ canvas: page.canvas(), renderMode: 'manual', camera: { position: [0, 0, 10], target: [0, 0, 0] } })
    // two labels in one place: the one that matters less gives way
    view.scene.add(new Label({ text: 'first', position: [0, 0, 0], overlap: 'hide', priority: 2 }))
    const second = view.scene.add(new Label({ text: 'second', position: [0, 0, 0], overlap: 'hide', priority: 1 }))
    view.render()
    const root = /** @type {any} */ (view.canvas).siblings.find((/** @type {any} */ el) => el.className === 'phoria-labels')
    const elements = root.children.filter((/** @type {any} */ el) => String(el.className).includes('phoria-label'))
    expect(elements.map((/** @type {any} */ el) => el.style.display ?? '')).toEqual(['', 'none'])
    /** @type {string[]} */
    const writes = []
    for (const el of elements) el.style = new Proxy(el.style, { set(target, key, value) { writes.push(String(key)); target[key] = value; return true } })
    // still covered: nothing written, however often it is drawn
    view.render()
    view.render()
    expect(writes).toEqual([])
    // moved clear: shown, at its new place
    second.position.x = 5
    view.render()
    view.render()
    expect(writes.filter((w) => w === 'display')).toHaveLength(1)
    expect(elements[1].style.display).toBe('')
    // and back under the first: hidden once
    writes.length = 0
    second.position.x = 0
    view.render()
    view.render()
    expect(writes).toEqual(['display'])
    expect(elements[1].style.display).toBe('none')
    view.dispose()
  })

  it('fade a label by its fade, and take one faded right out of the layout', () => {
    const { view, labels, elements } = labelled(2)
    labels[0].fade = 0.5
    view.render()
    expect(elements[0].style.opacity).toBe('0.5')
    labels[0].fade = 0
    view.render()
    expect(elements[0].style.display).toBe('none')
    labels[0].fade = 1
    view.render()
    expect(elements[0].style.display).toBe('')
    expect(elements[0].style.opacity).toBe('')
    view.dispose()
  })
})
