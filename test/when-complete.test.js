// view.whenComplete(): a promise for the first complete picture - textures, code loaded when wanted, and shaders.
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { Mesh, Texture, View, box } from '../src/index.js'
import { fakeGL, fakePage } from './fakes.js'

const page = fakePage()
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 50))
  page.restore()
})
/** @type {View[]} */
const made = []
afterEach(() => {
  for (const v of made.splice(0)) v.dispose()
  page.frame(0)
})

const later = (ms = 60) => new Promise((r) => setTimeout(r, ms))

/** A view of a box whose shaders compile in the background until compiled.done is set. */
const viewOf = (material = {}) => {
  const { gl, compiled } = fakeGL({ parallel: true })
  const canvas = /** @type {any} */ (page.canvas())
  canvas.getContext = (/** @type {string} */ type) => (type === 'webgl2' ? gl : null)
  const view = new View({ canvas, pixelRatio: 1, camera: { position: [0, 0, 5], target: [0, 0, 0] } })
  view.scene.add(new Mesh({ geometry: box(1), material }))
  made.push(view)
  let settled = ''
  const watch = () => { view.whenComplete().then((v) => { settled = v === view ? 'ready' : 'wrong' }, (e) => { settled = e.message }) }
  return { view, compiled, watch, settled: () => settled }
}

describe('view.whenComplete()', () => {
  it('waits for the shaders, with no frame of the page needed, and the box is drawn when it resolves', async () => {
    const { view, compiled, watch, settled } = viewOf()
    compiled.done = false
    watch()
    await later()
    expect(settled()).toBe('')
    expect(view.renderer.info.compiling).toBeGreaterThan(0)
    compiled.done = true
    await later()
    expect(settled()).toBe('ready')
    expect(view.renderer.info.compiling).toBe(0)
    expect(view.renderer.info.drawCalls).toBeGreaterThan(0)
  })

  it('is one promise while waited for, and a new one after, for what was added since', async () => {
    const { view, compiled } = viewOf()
    compiled.done = false
    const first = view.whenComplete()
    expect(view.whenComplete()).toBe(first)
    compiled.done = true
    await first
    expect(view.whenComplete()).not.toBe(first)
    await view.whenComplete()
  })

  it('rejects when a texture fails, as view.ready does', async () => {
    const map = new Texture({ image: /** @type {any} */ ({ width: 1, height: 1 }) })
    map.ready = Promise.reject(new Error('no such picture'))
    map.ready.catch(() => {})
    const { compiled, watch, settled } = viewOf({ map })
    compiled.done = true
    watch()
    await later()
    expect(settled()).toBe('no such picture')
  })

  it('stops, unsettled, when the view is disposed of', async () => {
    const { view, compiled, watch, settled } = viewOf()
    compiled.done = false
    watch()
    await later()
    view.dispose()
    compiled.done = true
    await later()
    expect(settled()).toBe('')
  })
})
