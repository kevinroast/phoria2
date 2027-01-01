import { afterEach, describe, expect, it, vi } from 'vitest'
import { DirectionalLight, Material, Mesh, PerspectiveCamera, Points, Scene, Texture, box, sphere } from '../src/index.js'
import { WebGLRenderer, bloomSettings } from '../src/webgl/WebGLRenderer.js'
import { fakeCanvas, fakeGL } from './fakes.js'

const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
const pixels = () => new Texture({ image: { data: new Uint8Array([255, 0, 0, 255]), width: 1, height: 1 } })

describe('drawing points', () => {
  it("draws each vertex once - not one per index - when the geometry is a mesh's, indexed", () => {
    const { gl, draws } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const scene = new Scene()
    const geometry = box(1)
    scene.add(new Points({ geometry, material: { size: 4, sizeAttenuation: false } }))
    renderer.render(scene, camera())
    // 24 vertices, 36 indices: anything past the 24th would be read as the origin
    expect(draws.sizes).toEqual([geometry.vertexCount])
    expect(geometry.indices?.length).toBeGreaterThan(geometry.vertexCount)
  })
})

describe('GPU resources', () => {
  afterEach(() => {
    delete globalThis.document
    vi.useRealTimers()
  })

  it('a renderer with its own context frees everything on dispose', () => {
    vi.useFakeTimers()
    const { gl, live, lost, count } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(1), material: new Material({ map: pixels() }) }))
    renderer.render(scene, camera())
    expect(live.size).toBeGreaterThan(0)
    renderer.dispose(scene)
    // the scene's copies go at once; the programs and the context itself a moment later (a renderer
    // on the canvas before then takes them up)
    expect([count('vertex array'), count('program') > 0, lost.count]).toEqual([0, true, 0])
    vi.runAllTimers()
    expect([count('program'), lost.count, live.size]).toEqual([0, 1, 0])
  })

  it('bloom draws into buffers of its own once its code has loaded, remade at a new size and freed on dispose', async () => {
    const { gl, count } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl), bloom: true })
    renderer.setSize(64, 64)
    let ready = 0
    renderer.onReady = () => ready++
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(1) }))
    renderer.render(scene, camera())
    // drawn plainly while its code loads
    expect(count('framebuffer')).toBe(0)
    await vi.waitFor(() => expect(ready).toBe(1))
    renderer.render(scene, camera())
    // the multisampled buffer (colour and depth), the resolved picture, and levels of 32, 16 and 8
    expect([count('framebuffer'), count('renderbuffer')]).toEqual([5, 2])
    renderer.setSize(128, 128)
    renderer.render(scene, camera())
    // the old ones go once frames have gone by without them; a level more at this size
    for (let i = 0; i < 31; i++) renderer.render(scene, camera())
    expect([count('framebuffer'), count('renderbuffer')]).toEqual([6, 2])
    renderer.bloom = false
    for (let i = 0; i < 31; i++) renderer.render(scene, camera())
    expect([count('framebuffer'), count('renderbuffer')]).toEqual([0, 0])
    renderer.dispose(scene)
    expect([count('framebuffer'), count('renderbuffer')]).toEqual([0, 0])
  })

  it('a new renderer on the canvas straight after a dispose keeps its context (React StrictMode)', () => {
    vi.useFakeTimers()
    const { gl, lost, draws } = fakeGL()
    const canvas = fakeCanvas(gl)
    const first = new WebGLRenderer({ canvas })
    first.setSize(10, 10)
    const a = new Scene()
    a.add(new Mesh({ geometry: box(1) }))
    first.render(a, camera())
    first.dispose(a)
    const second = new WebGLRenderer({ canvas })
    second.setSize(10, 10)
    const b = new Scene()
    b.add(new Mesh({ geometry: sphere(1) }))
    vi.runAllTimers()
    const before = draws.count
    second.render(b, camera())
    expect([lost.count, draws.count > before]).toEqual([0, true])
  })

  it('a new renderer on a canvas whose context was let go of and lost asks for it back', () => {
    vi.useFakeTimers()
    const { gl, lost } = fakeGL()
    const canvas = fakeCanvas(gl)
    const first = new WebGLRenderer({ canvas })
    first.dispose(new Scene())
    vi.runAllTimers()
    expect(lost.count).toBe(1)
    new WebGLRenderer({ canvas })
    expect([lost.restores, gl.isContextLost()]).toEqual([1, false])
  })

  it('asks for its context back when its page comes back from the back/forward cache with it lost', () => {
    vi.useFakeTimers()
    /** @type {Record<string, (e: any) => void>} */
    const page = {}, on = {}
    vi.stubGlobal('addEventListener', (/** @type {string} */ type, /** @type {any} */ fn) => { page[type] = fn })
    vi.stubGlobal('removeEventListener', (/** @type {string} */ type, /** @type {any} */ fn) => { if (page[type] === fn) delete page[type] })
    try {
      const { gl, lost } = fakeGL()
      const canvas = { ...fakeCanvas(gl), addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => { on[type] = fn } }
      const renderer = new WebGLRenderer({ canvas })
      renderer.setSize(10, 10)
      const scene = new Scene()
      scene.add(new Mesh({ geometry: box(1) }))
      renderer.render(scene, camera())
      // back with its context as it was: nothing to ask for
      page.pageshow({ persisted: true })
      vi.runAllTimers()
      expect(lost.restores).toBe(0)
      // taken by the browser while the page was away: told just after the page is shown, and asked
      // for back once it has been
      lost.now = true
      page.pageshow({ persisted: true })
      on.webglcontextlost({ preventDefault() {} })
      expect(lost.restores).toBe(0)
      vi.runAllTimers()
      expect(lost.restores).toBe(1)
      // a page loaded afresh has contexts of its own making
      lost.now = true
      page.pageshow({ persisted: false })
      vi.runAllTimers()
      expect(lost.restores).toBe(1)
      renderer.dispose(scene)
      vi.runAllTimers()
      expect(page.pageshow).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('asks for a context back that is taken while its page is on show - not while away or hidden, and only so often', () => {
    vi.useFakeTimers()
    /** @type {Record<string, (e: any) => void>} */
    const page = {}, on = {}, doc = {}
    const shownAs = { visibilityState: 'visible', addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => { doc[type] = fn }, removeEventListener: (/** @type {string} */ type) => { delete doc[type] } }
    vi.stubGlobal('addEventListener', (/** @type {string} */ type, /** @type {any} */ fn) => { page[type] = fn })
    vi.stubGlobal('removeEventListener', (/** @type {string} */ type, /** @type {any} */ fn) => { if (page[type] === fn) delete page[type] })
    vi.stubGlobal('document', shownAs)
    try {
      const { gl, lost } = fakeGL()
      const canvas = { ...fakeCanvas(gl), addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => { on[type] = fn } }
      const renderer = new WebGLRenderer({ canvas })
      renderer.setSize(10, 10)
      const scene = new Scene()
      scene.add(new Mesh({ geometry: box(1) }))
      renderer.render(scene, camera())
      const take = () => {
        lost.now = true
        on.webglcontextlost({ preventDefault() {} })
        vi.runAllTimers()
      }
      // pushed out by another canvas on a page that is showing (a page of many frames, each a view): asked for
      take()
      expect(lost.restores).toBe(1)
      // put away in the back/forward cache: its contexts are the ones to give up
      page.pagehide({ persisted: true })
      take()
      expect(lost.restores).toBe(1)
      // and back: asked for then
      page.pageshow({ persisted: true })
      vi.runAllTimers()
      expect(lost.restores).toBe(2)
      // a tab not being looked at leaves it, until it is
      shownAs.visibilityState = 'hidden'
      take()
      expect(lost.restores).toBe(2)
      shownAs.visibilityState = 'visible'
      doc.visibilitychange()
      vi.runAllTimers()
      expect(lost.restores).toBe(3)
      // taken again and again (more views on show than the browser allows): four times in ten seconds, then left
      take()
      take()
      take()
      expect(lost.restores).toBe(4)
      // and asked for again later
      vi.advanceTimersByTime(11000)
      take()
      expect(lost.restores).toBe(5)
      renderer.dispose(scene)
      vi.runAllTimers()
      expect([page.pagehide, doc.visibilitychange]).toEqual([undefined, undefined])
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('frees nothing of a lost context when a geometry drawn before the loss is disposed', () => {
    /** @type {Record<string, (e: any) => void>} */
    const on = {}
    const { gl } = fakeGL()
    const canvas = { ...fakeCanvas(gl), addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => { on[type] = fn } }
    const renderer = new WebGLRenderer({ canvas })
    renderer.setSize(10, 10)
    const scene = new Scene()
    const geometry = box(1)
    scene.add(new Mesh({ geometry }))
    renderer.render(scene, camera())
    on.webglcontextlost({ preventDefault() {} })
    on.webglcontextrestored({})
    renderer.render(scene, camera())
    expect(renderer.info.geometries).toBe(1)
    const deleted = vi.spyOn(gl, 'deleteVertexArray')
    geometry.dispose()
    // its vertex array on the restored context, and not the one that went with the lost one
    expect(deleted).toHaveBeenCalledTimes(1)
    // and counted once: info is as of the last frame
    renderer.render(new Scene(), camera())
    expect(renderer.info.geometries).toBe(0)
  })

  it('views sharing a context free only what no other view draws, and the last one frees the rest', () => {
    const { gl, lost, count } = fakeGL()
    // the shared context makes its own canvas
    globalThis.document = { createElement: () => fakeCanvas(gl) }
    const a = new WebGLRenderer({ canvas: fakeCanvas(null), shared: true })
    const b = new WebGLRenderer({ canvas: fakeCanvas(null), shared: true })
    expect(a.gl).toBe(b.gl)
    for (const r of [a, b]) r.setSize(10, 10)

    const common = sphere(), texture = pixels()
    const sceneA = new Scene(), sceneB = new Scene()
    sceneA.add(new Mesh({ geometry: box(1), material: new Material({ map: texture }) }), new Mesh({ geometry: common }))
    sceneB.add(new Mesh({ geometry: box(2), material: new Material({ map: texture }) }), new Mesh({ geometry: common }))
    a.render(sceneA, camera())
    b.render(sceneB, camera())
    // three geometries, one texture between them
    expect([count('vertex array'), count('texture')]).toEqual([3, 1])

    a.dispose(sceneA)
    // A's own box goes; the shared sphere and texture stay for B
    expect([count('vertex array'), count('texture'), lost.count]).toEqual([2, 1, 0])
    b.render(sceneB, camera())
    expect(count('vertex array')).toBe(2)

    b.dispose(sceneB)
    expect([lost.count, count('vertex array'), count('program')]).toEqual([1, 0, 0])
  })

  it('leaves out what is still compiling, draws it once compiled, and waits when asked', () => {
    const { gl, compiled, draws } = fakeGL({ parallel: true })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    let ready = 0
    renderer.onReady = () => ready++
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(1) }))
    renderer.render(scene, camera())
    expect([renderer.info.compiling, draws.count]).toEqual([1, 0])
    // a frame that must be complete - an image export - waits instead
    renderer.renderFrame(renderer.render(scene, camera()), { wait: true })
    expect([renderer.info.compiling, draws.count]).toEqual([0, 1])

    // a new kind of program starts compiling; once done it draws, without waiting
    scene.add(new Mesh({ geometry: sphere(), material: { unlit: true } }))
    renderer.render(scene, camera())
    expect(renderer.info.compiling).toBe(1)
    compiled.done = true
    const before = draws.count
    renderer.render(scene, camera())
    expect([renderer.info.compiling, draws.count - before]).toEqual([0, 2])
    expect(ready).toBe(0)
  })

  it('leaves an outline out while its programs compile, not holding the page up for them', async () => {
    // the outline pass's code, which loads the first time a frame needs it
    await import('../src/webgl/passes.js')
    const { gl, compiled, drawLog } = fakeGL({ parallel: true })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const scene = new Scene()
    const mesh = scene.add(new Mesh({ geometry: box(1) }))
    // the picture's own program, waited for
    renderer.renderFrame(renderer.render(scene, camera()), { wait: true })
    expect(renderer.info.compiling).toBe(0)
    // an outline, the first there has been: the mesh is still drawn, the line isn't yet
    mesh.outline = '#fff'
    renderer.render(scene, camera())
    await new Promise((r) => setTimeout(r, 0))
    drawLog.length = 0
    renderer.render(scene, camera())
    expect(renderer.info.compiling).toBeGreaterThan(0)
    expect(drawLog.length).toBe(1)
    compiled.done = true
    drawLog.length = 0
    renderer.render(scene, camera())
    expect(renderer.info.compiling).toBe(0)
    expect(drawLog.length).toBeGreaterThan(2)
    // and a picture that must be whole waits for them
    const fresh = fakeGL({ parallel: true })
    const other = new WebGLRenderer({ canvas: fakeCanvas(fresh.gl) })
    other.setSize(10, 10)
    other.render(scene, camera())
    await new Promise((r) => setTimeout(r, 0))
    fresh.drawLog.length = 0
    other.renderFrame(other.render(scene, camera()), { wait: true })
    expect(other.info.compiling).toBe(0)
    expect(fresh.drawLog.length).toBeGreaterThan(2)
  })

  it('draws a shadow map again once a caster left out of it has compiled', async () => {
    await import('../src/webgl/passes.js')
    const { gl, compiled } = fakeGL({ parallel: true })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const scene = new Scene()
    scene.add(new DirectionalLight({ castShadow: true }))
    scene.add(new Mesh({ geometry: box(1), castShadow: true, receiveShadow: true }))
    renderer.render(scene, camera())
    await new Promise((r) => setTimeout(r, 0))
    // the map is drawn without its caster, which is still compiling
    renderer.render(scene, camera())
    expect(renderer.info.compiling).toBeGreaterThan(0)
    compiled.done = true
    // nothing in the scene changed, but the map is drawn again - not kept empty
    renderer.render(scene, camera())
    expect([renderer.info.compiling, renderer.info.shadowMaps, renderer.info.shadowMapsKept]).toEqual([0, 1, 0])
    renderer.render(scene, camera())
    expect([renderer.info.shadowMaps, renderer.info.shadowMapsKept]).toEqual([0, 1])
  })
})

describe('bloom settings', () => {
  it('takes true, false or numbers, with hints for the names people reach for', () => {
    expect(bloomSettings('View', true)).toEqual({ strength: 1, radius: 0.6, threshold: 0.6 })
    expect([bloomSettings('View', false), bloomSettings('View', null), bloomSettings('View', undefined)]).toEqual([null, null, null])
    expect(bloomSettings('View', { strength: 2 })).toEqual({ strength: 2, radius: 0.6, threshold: 0.6 })
    expect(() => bloomSettings('View', /** @type {any} */ ({ intensity: 2 }))).toThrow("use 'strength'")
    expect(() => bloomSettings('View', /** @type {any} */ ('on'))).toThrow('bloom is true, false or { strength, radius, threshold }')
    expect(() => bloomSettings('View', /** @type {any} */ ({ radius: 'wide' }))).toThrow('radius')
  })

  it('says - but still takes - a number out of its range, which it has always clamped when drawing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(bloomSettings('View', { radius: 1.5, strength: -1 })).toEqual({ strength: -1, radius: 1.5, threshold: 0.6 })
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      "phoria2: View bloom: 'strength' is 0 or more, got -1 - drawn as the nearest that is",
      "phoria2: View bloom: 'radius' is from 0 to 1, got 1.5 - drawn as the nearest that is",
    ])
    warn.mockRestore()
  })
})

describe('renderer settings', () => {
  it('checks tone mapping, exposure and pixel ratio when set later, as when given at the start', () => {
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(fakeGL().gl) })
    expect(() => { renderer.toneMapping = /** @type {any} */ ('filmic') }).toThrow("'toneMapping'")
    expect(renderer.toneMapping).toBe('neutral')
    renderer.toneMapping = 'aces'
    expect(() => { renderer.exposure = -1 }).toThrow('exposure')
    expect(() => { renderer.pixelRatio = 0 }).toThrow('pixelRatio')
    expect(() => renderer.setSize(10, 10, /** @type {any} */ ('retina'))).toThrow('pixelRatio')
    renderer.exposure = 1.5
    renderer.fxaa = /** @type {any} */ (1)
    expect([renderer.toneMapping, renderer.exposure, renderer.fxaa]).toEqual(['aces', 1.5, true])
  })
})
