// Draw items reused from frame to frame (frame.js RECORDS): the View's own picture takes over the
// items of the frame it replaces, and nothing else does. Each test here is a way that could go
// quietly wrong - something reading a frame whose items another frame has written over - and what
// stops it: one caller, holds, and stale frames that are empty and say so.
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { DirectionalLight, Group, Mesh, PerspectiveCamera, Scene, Text, View, WebGLRenderer, box, plane } from '../src/index.js'
import { STALE_READ, collect, holdFrame, solidItems, staleReads } from '../src/frame.js'
import { fakeCanvas, fakeGL, fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())
const made = []
afterEach(() => {
  for (const view of made.splice(0)) view.dispose()
  page.frame(0)
})
const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
/** A view of a scene, looking down -z at the origin from 10 away; the canvas is 300 x 150. */
const viewOf = (options = {}) => {
  const view = new View({ canvas: page.canvas(), camera: { position: [0, 0, 10], target: [0, 0, 0] }, renderMode: 'manual', ...options })
  made.push(view)
  return view
}
/** A scene of meshes in a row, named a, b, c... @param {number} n */
const row = (n, scene = new Scene()) => {
  const meshes = Array.from({ length: n }, (_, i) => scene.add(new Mesh({ geometry: box(1), name: 'abcdefgh'[i], position: [i - n / 2, 0, 0] })))
  scene.updateWorldTree()
  return { scene, meshes }
}
const names = (/** @type {any[]} */ items) => items.map((i) => i.node.name).sort()
const staleWarnings = (/** @type {any} */ warn) => warn.mock.calls.flat().filter((m) => String(m).includes(STALE_READ)).length

describe('collect() reusing draw items', () => {
  it('makes its own, and keeps none, when not asked: no frame is touched by another', () => {
    const { scene } = row(3)
    const first = collect(scene, camera())
    const items = [...first.opaque]
    const second = collect(scene, camera())
    expect(first.records).toBeUndefined()
    expect(first.stale).toBe(false)
    expect(first.opaque).toEqual(items)
    expect(second.opaque.some((item) => items.includes(item))).toBe(false)
  })

  it('takes over the frame before: the same items written again, the old frame stale and empty', () => {
    const { scene, meshes } = row(3)
    const first = collect(scene, camera(), { reuse: null })
    const items = new Set(first.opaque)
    expect(first.records).toHaveLength(3)
    // the scene changes under it: another order, one moved, one dissolving
    scene.remove(meshes[0])
    scene.add(meshes[0])
    meshes[1].position.set(2, 3, 0)
    meshes[2].dissolve = 0.25
    scene.updateWorldTree()
    for (const item of first.opaque) item.group = /** @type {any} */ ({ left: 'over' })
    const second = collect(scene, camera(), { reuse: first })
    expect(second.opaque.every((item) => items.has(item))).toBe(true)
    expect(names(second.opaque)).toEqual(['a', 'b', 'c'])
    // every field is this frame's: the node's own matrix, how far it has dissolved, a group of its own
    for (const item of second.opaque) {
      expect(item.worldMatrix).toBe(item.node.worldMatrix)
      expect(item.geometry).toBe(item.node.geometry)
      expect(item.dissolve).toBe(item.node.dissolve)
      expect(/** @type {any} */ (item.group).left).toBeUndefined()
    }
    expect(second.opaque.find((i) => i.node === meshes[1])?.y).toBe(3)
    expect([first.stale, second.stale]).toEqual([true, false])
    expect([first.shadow, first.pointShadow, first.caustics]).toEqual([null, null, null])
  })

  it('reading a stale frame finds it empty and says so, once - and its lists take nothing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { scene } = row(2)
    const first = collect(scene, camera(), { reuse: null })
    collect(scene, camera(), { reuse: first })
    // asking whether it is stale is free
    const reads = staleReads.count
    expect(first.stale).toBe(true)
    expect([staleReads.count - reads, staleWarnings(warn)]).toEqual([0, 0])
    expect(first.opaque.length).toBe(0)
    expect([...first.transparent, ...first.outlines, ...first.silhouettes, ...first.caps, ...first.spotShadows]).toEqual([])
    expect(staleReads.count).toBeGreaterThan(reads)
    expect(staleWarnings(warn)).toBe(1)
    expect(() => first.opaque.push(/** @type {any} */ ({}))).toThrow()
    warn.mockRestore()
  })

  it('lets go of what a frame no longer draws: an item kept for later points at nothing', () => {
    const { scene, meshes } = row(4)
    const first = collect(scene, camera(), { reuse: null })
    const records = /** @type {any[]} */ (first.records)
    scene.remove(meshes[2])
    scene.remove(meshes[3])
    scene.updateWorldTree()
    const second = collect(scene, camera(), { reuse: first })
    expect(second.records).toBe(records)
    expect([second.used, records.length]).toEqual([2, 4])
    for (const spare of records.slice(2)) expect([spare.node, spare.geometry, spare.material, spare.worldMatrix, spare.group]).toEqual([null, null, null, null, null])
    // and they are taken up again when there is more to draw
    scene.add(meshes[2])
    scene.updateWorldTree()
    const third = collect(scene, camera(), { reuse: second })
    expect(names(third.opaque)).toEqual(['a', 'b', 'c'])
    expect(third.opaque.every((item) => records.includes(item))).toBe(true)
  })

  it('leaves a held frame alone: the next frame makes its own items, and takes over again once let go', () => {
    const { scene, meshes } = row(3)
    const first = collect(scene, camera(), { reuse: null })
    const items = [...first.opaque], nodes = items.map((i) => i.node)
    const release = holdFrame(first)
    scene.remove(meshes[0])
    scene.add(meshes[0])
    scene.updateWorldTree()
    const second = collect(scene, camera(), { reuse: first })
    // the held frame is as it was, item for item
    expect(first.stale).toBe(false)
    expect(first.opaque).toEqual(items)
    expect(first.opaque.map((i) => i.node)).toEqual(nodes)
    expect(second.opaque.some((item) => items.includes(item))).toBe(false)
    // held twice, let go of twice - and letting go twice by one holder counts once
    const again = holdFrame(first)
    release()
    release()
    expect(first.held).toBe(1)
    expect([first.stale, first.opaque.length]).toEqual([false, 3])
    again()
    expect(first.held).toBe(0)
    // the frame that replaced it is the one taken over next, not the one that was held
    const third = collect(scene, camera(), { reuse: second })
    expect(second.stale).toBe(true)
    expect(third.opaque.some((item) => items.includes(item))).toBe(false)
  })

  it('a held frame passed over gives its items up when let go - to the frame after, so none are made anew', () => {
    const { scene } = row(4)
    const a = collect(scene, camera(), { reuse: null })
    const itemsOfA = new Set(a.records)
    const release = holdFrame(a), second = holdFrame(a)
    const b = collect(scene, camera(), { reuse: a })
    expect([a.passed, a.stale, b.passed]).toEqual([true, false, false])
    // one holder still reading: whole
    release()
    expect([a.stale, a.opaque.length]).toEqual([false, 4])
    // the last lets go: stale, its items spare - pointing at nothing while they wait
    second()
    expect(a.stale).toBe(true)
    for (const item of itemsOfA) expect([item.node, item.worldMatrix]).toEqual([null, null])
    // b is the latest, and still whole; held in its turn, the next frame takes a's items, not new ones
    expect([b.stale, names(b.opaque)]).toEqual([false, ['a', 'b', 'c', 'd']])
    const releaseB = holdFrame(b)
    const c = collect(scene, camera(), { reuse: b })
    expect(c.records?.every((item) => itemsOfA.has(item))).toBe(true)
    expect(names(c.opaque)).toEqual(['a', 'b', 'c', 'd'])
    expect(c.opaque.every((item) => item.worldMatrix === item.node.worldMatrix)).toBe(true)
    expect(b.opaque.some((item) => itemsOfA.has(item))).toBe(false)
    // the spare is used once: with b still held, the frame after c takes c's own
    const d = collect(scene, camera(), { reuse: c })
    expect([c.stale, d.records === undefined, d.records?.every((item) => itemsOfA.has(item))]).toEqual([true, false, true])
    releaseB()
    expect(b.stale).toBe(true)
    expect(names(d.opaque)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('letting go of the latest frame leaves it whole: only one passed over gives its items up', () => {
    const { scene } = row(3)
    const a = collect(scene, camera(), { reuse: null })
    const items = [...a.opaque]
    holdFrame(a)()
    expect([a.stale, a.passed]).toEqual([false, false])
    expect(a.opaque).toEqual(items)
    // and it is taken over in the usual way
    const b = collect(scene, camera(), { reuse: a })
    expect(b.opaque.every((item) => items.includes(item))).toBe(true)
  })

  it('reuses the items of casters the camera does not see, and a shadow drawn from them is this frame\'s', () => {
    const scene = new Scene()
    scene.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true }))
    scene.add(new Mesh({ geometry: plane(40), name: 'floor', receiveShadow: true }))
    const seen = scene.add(new Mesh({ geometry: box(1), name: 'seen', castShadow: true }))
    // far off to one side: out of the camera's view, but its shadow is cast
    const unseen = scene.add(new Mesh({ geometry: box(1), name: 'unseen', position: [15, 2, 0], castShadow: true }))
    scene.updateWorldTree()
    const first = collect(scene, camera(), { reuse: null })
    expect(names(/** @type {any} */ (first.shadow).casters)).toEqual(['seen', 'unseen'])
    expect(first.used).toBe(3)
    seen.position.set(0, 1, 0)
    unseen.position.set(15, 4, 0)
    scene.updateWorldTree()
    const second = collect(scene, camera(), { reuse: first })
    const casters = /** @type {any} */ (second.shadow).casters
    expect(names(casters)).toEqual(['seen', 'unseen'])
    expect(casters.every((/** @type {any} */ item) => /** @type {any[]} */ (second.records).includes(item) && item.worldMatrix === item.node.worldMatrix)).toBe(true)
    expect(second.used).toBe(3)
    // seen and sorted in one frame, out of view in the next: nothing of the sort is left on its item
    expect(second.opaque.find((i) => i.node === seen)?.group).toBeTruthy()
    seen.position.set(-15, 1, 0)
    scene.updateWorldTree()
    const third = collect(scene, camera(), { reuse: second })
    const caster = /** @type {any} */ (third.shadow).casters.find((/** @type {any} */ i) => i.node === seen)
    expect(third.opaque.some((i) => i.node === seen)).toBe(false)
    expect(caster.group).toBeNull()
  })

  it('gives the pool back whatever happens: an item made after collect() - or after it threw - is its own', () => {
    const { scene, meshes } = row(3)
    const first = collect(scene, camera(), { reuse: null })
    const records = /** @type {any[]} */ (first.records)
    // a ground shadow's items, made by the renderer after the frame is collected
    const solids = solidItems(first)
    expect(solids).toHaveLength(3)
    expect(solids.some((item) => records.includes(item))).toBe(false)
    expect(records).toHaveLength(3)
    // a walk that throws part-way
    const group = scene.add(new Group())
    group.add(new Mesh({ geometry: box(1) }))
    Object.defineProperty(meshes[2], 'isDrawable', { configurable: true, get() { throw new Error('mid-walk') } })
    expect(() => collect(scene, camera(), { reuse: first })).toThrow('mid-walk')
    delete (/** @type {any} */ (meshes[2])).isDrawable
    // the frame it was taking over is gone, as it had begun; nothing later is drawn into its pool
    expect(first.stale).toBe(true)
    const length = records.length
    const plain = collect(scene, camera())
    expect(plain.opaque.some((item) => records.includes(item))).toBe(false)
    expect(solidItems(plain).some((item) => records.includes(item))).toBe(false)
    expect(records).toHaveLength(length)
    // and a stale frame is not taken over twice
    const next = collect(scene, camera(), { reuse: first })
    expect(next.records).not.toBe(records)
    expect(names(next.opaque)).toEqual(['', 'a', 'b', 'c'])
  })

  it('a frame collected in the middle of another keeps to its own items', () => {
    const { scene, meshes } = row(3)
    const other = row(2).scene
    const first = collect(scene, camera(), { reuse: null })
    const records = /** @type {any[]} */ (first.records)
    let inner = null
    // something on the walk that collects another scene's frame: a handler that draws
    meshes[1].showFrom = () => {
      inner ??= collect(other, camera())
      return true
    }
    const second = collect(scene, camera(), { reuse: first })
    expect(names(second.opaque)).toEqual(['a', 'b', 'c'])
    expect(second.opaque.every((item) => records.includes(item))).toBe(true)
    expect(/** @type {any} */ (inner).opaque.some((/** @type {any} */ item) => records.includes(item))).toBe(false)
    expect(records).toHaveLength(3)
  })
})

describe('the renderer and a stale frame', () => {
  const rendererOf = () => {
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(fakeGL().gl) })
    renderer.setSize(64, 64)
    return renderer
  }

  it('refuses to draw or pick one', async () => {
    const renderer = rendererOf()
    const { scene } = row(2)
    const first = collect(scene, camera(), { reuse: null })
    const second = collect(scene, camera(), { reuse: first })
    expect(() => renderer.renderFrame(first)).toThrow('taken over by a later frame')
    renderer.renderFrame(second)
    // the picking code, which loads on first use
    renderer.pick(second, 32, 32)
    await import('../src/webgl/picking.js')
    await new Promise((r) => setTimeout(r, 0))
    expect(() => renderer.pick(first, 32, 32)).toThrow('taken over by a later frame')
    expect(() => renderer.pickAsync(first, 32, 32)).toThrow('taken over by a later frame')
    expect(renderer.pick(second, 32, 32)).not.toBeUndefined()
  })

  it('holds a frame while a pick that does not wait is out, and lets go once its answer has been read', async () => {
    const renderer = rendererOf()
    const { scene } = row(2)
    const first = collect(scene, camera(), { reuse: null })
    renderer.renderFrame(first)
    renderer.pick(first, 32, 32)
    await import('../src/webgl/picking.js')
    await new Promise((r) => setTimeout(r, 0))
    const items = [...first.opaque]
    const request = renderer.pickAsync(first, 32, 32)
    expect(request).toBeInstanceOf(Promise)
    expect(first.held).toBe(1)
    // frames drawn while it is out make their own items
    const second = collect(scene, camera(), { reuse: first })
    renderer.renderFrame(second)
    expect(first.stale).toBe(false)
    expect(first.opaque).toEqual(items)
    // still held as the answer is read...
    let heldWhenRead = -1
    await /** @type {Promise<any>} */ (request).then(() => { heldWhenRead = /** @type {number} */ (first.held) })
    expect(heldWhenRead).toBe(1)
    // ...and let go of after
    await new Promise((r) => setTimeout(r, 5))
    expect(first.held).toBe(0)
  })
})

describe('a View reusing its draw items', () => {
  it('takes over its last picture\'s items for the next, and what it hands out is good until then', () => {
    const reads = staleReads.count
    const view = viewOf()
    row(3, view.scene)
    const first = view.render()
    const items = [...first.opaque]
    expect(view.lastFrame).toBe(first)
    const second = view.render()
    expect(view.lastFrame).toBe(second)
    expect(second.opaque.every((item) => items.includes(item))).toBe(true)
    expect(names(second.opaque)).toEqual(['a', 'b', 'c'])
    expect(first.stale).toBe(true)
    // nothing the view did read the stale frame
    expect(staleReads.count).toBe(reads)
    // an app that kept the first frame finds it empty (and is told why, the first time: above)
    expect(first.opaque.length).toBe(0)
    expect(staleReads.count).toBeGreaterThan(reads)
  })

  it('leaves its picture alone when it makes other frames: prepare()\'s rehearsals, a renderer\'s own', async () => {
    const view = viewOf()
    const { meshes } = row(3, view.scene)
    const hidden = view.scene.add(new Mesh({ geometry: box(1), name: 'hidden', visible: false }))
    const last = view.render()
    const items = [...last.opaque], nodes = items.map((i) => i.node)
    const untouched = () => {
      expect(view.lastFrame).toBe(last)
      expect(last.stale).toBe(false)
      expect(last.opaque).toEqual(items)
      expect(last.opaque.map((i) => i.node)).toEqual(nodes)
      expect(nodes).not.toContain(hidden)
    }
    // frames of its own that are not its picture
    collect(view.scene, view.camera)
    untouched()
    view.renderer.render(view.scene, view.camera)
    untouched()
    // prepare() draws the scene as it could be - the hidden mesh too - then the true picture, which
    // is the one frame that takes the last over
    /** @type {boolean[]} */
    const staleAtEachDraw = []
    const renderFrame = view.renderer.renderFrame.bind(view.renderer)
    view.renderer.renderFrame = (frame, options) => {
      staleAtEachDraw.push(!!last.stale)
      return renderFrame(frame, options)
    }
    await view.prepare({ also: ['dissolve', 'outline'] })
    view.renderer.renderFrame = renderFrame
    // every rehearsal was drawn with the picture still whole: only the true picture, last, took it over
    expect(staleAtEachDraw.length).toBeGreaterThan(3)
    expect(staleAtEachDraw.slice(0, 3)).toEqual([false, false, false])
    expect(last.stale).toBe(true)
    const now = /** @type {any} */ (view.lastFrame)
    expect(names(now.opaque)).toEqual(['a', 'b', 'c'])
    expect(now.opaque.every((/** @type {any} */ item) => item.node !== hidden && item.dissolve === 0)).toBe(true)
    expect(meshes.every((m) => m.dissolve === 0)).toBe(true)
  })

  it('a hover pick that lands frames later names what was under the pointer then, not what took its place', async () => {
    const view = viewOf({ renderMode: 'always' })
    // vertex hooks: picked on the GPU, however small the scene
    const hooked = { shader: { vertex: 'local.y += 0.0;' } }
    const tank = view.scene.add(new Mesh({ geometry: box(1), name: 'tank', material: hooked }))
    view.scene.add(new Mesh({ geometry: box(1), name: 'tree', material: hooked, position: [3, 0, 0] }))
    const hovered = []
    view.on('hover', (hit) => hovered.push(hit?.node.name ?? null))
    let clock = 0
    const frame = () => page.frame((clock += 16))
    const landed = () => new Promise((r) => setTimeout(r, 20))
    // (the picking code loads on the first pick, which is then made again)
    frame()
    view.canvas.dispatch('pointermove', { clientX: 140, clientY: 75 })
    frame()
    await landed()
    frame()
    await landed()
    hovered.length = 0
    // the next pick goes out for real - holding its frame - and its answer is the tank's draw item,
    // as it was in that frame, handed over only when the test says
    /** @type {(() => void)[]} */
    const answers = []
    /** @type {any[]} */
    const picked = []
    const pickAsync = view.renderer.pickAsync.bind(view.renderer)
    view.renderer.pickAsync = (frame, x, y) => {
      const request = pickAsync(frame, x, y)
      if (!request) return request
      const item = frame.opaque.find((i) => i.node === tank)
      picked.push(frame)
      return new Promise((resolve) => answers.push(() => request.then(() => resolve({ item, element: 0, ndc: [0, 0, 0.5] }))))
    }
    view.canvas.dispatch('pointermove', { clientX: 150, clientY: 75 })
    frame()
    expect(answers).toHaveLength(1)
    const [frameOf] = picked
    expect(frameOf.held).toBe(1)
    // while it is out: the tree takes the tank's place in the scene's order, and frames go by
    view.scene.remove(tank)
    view.scene.add(tank)
    for (let i = 0; i < 5; i++) frame()
    expect(frameOf.stale).toBe(false)
    expect(view.lastFrame).not.toBe(frameOf)
    expect(names(/** @type {any} */ (view.lastFrame).opaque)).toEqual(['tank', 'tree'])
    // the answer lands: the tank
    answers[0]()
    await landed()
    expect(hovered).toEqual(['tank'])
    expect(frameOf.held).toBe(0)
    // let go of, the frame that was held is stale now: its items wait for the next frame
    expect(frameOf.stale).toBe(true)
    // and with nothing held, the view's frames take each other over again
    frame()
    const before = /** @type {any} */ (view.lastFrame), items = [...before.opaque]
    frame()
    expect(before.stale).toBe(true)
    expect(view.lastFrame?.opaque.every((item) => items.includes(item))).toBe(true)
  })

  it('makes no new draw items while the pointer moves all the time, a pick out every frame', async () => {
    const view = viewOf({ renderMode: 'always' })
    const hooked = { shader: { vertex: 'local.y += 0.0;' } }
    for (let i = 0; i < 5; i++) view.scene.add(new Mesh({ geometry: box(1), material: hooked, position: [i - 2, 0, 0] }))
    view.on('hover', () => {})
    let clock = 0
    /** @type {Set<any>} */
    const known = new Set()
    let fresh = 0, picks = 0
    // the pick that is out: its answer is waited for before the next frame, whatever the machine's
    // timers do - left to them, a slow run holds a pick across more frames than any before it, and a
    // new set of items is rightly made then (frames held by a pick: the test above)
    /** @type {Promise<any> | null} */
    let out = null
    // and the frame it holds: let go of in a task after the answer (WebGLRenderer pickAsync), which a
    // slow machine's timers can bring a frame or two late - two frames held at once, and a new set
    // is rightly made for the next. So that is waited for too
    /** @type {any} */
    let held = null
    const pickAsync = view.renderer.pickAsync.bind(view.renderer)
    view.renderer.pickAsync = (frame, x, y) => {
      const request = pickAsync(frame, x, y)
      if (request) { picks++; out = request; held = frame }
      return request
    }
    for (let i = 0; i < 60; i++) {
      view.canvas.dispatch('pointermove', { clientX: 100 + (i % 20) * 5, clientY: 75 })
      page.frame((clock += 16))
      await new Promise((r) => setTimeout(r, 4))
      if (out) {
        await out
        await Promise.resolve()
        out = null
      }
      while (held?.held) await new Promise((r) => setTimeout(r, 0))
      // once it has settled: every item drawn is one seen before
      for (const item of /** @type {any} */ (view.lastFrame).opaque) {
        if (i >= 20 && !known.has(item)) fresh++
        known.add(item)
      }
    }
    expect(picks).toBeGreaterThan(10)
    expect(fresh).toBe(0)
    // a few sets of items went round - the latest frame's, and those picks were reading - and no more
    expect(known.size).toBeLessThanOrEqual(20)
  })

  it('picks from the scene, not from a stale frame, when the frame meant to replace it failed to draw', () => {
    const reads = staleReads.count
    const view = viewOf()
    const cube = view.scene.add(new Mesh({ geometry: box(1), name: 'cube', material: { shader: { vertex: 'local.y += 0.0;' } } }))
    view.render()
    // the next frame is collected - taking the last one over - and then drawing it throws
    const renderFrame = view.renderer.renderFrame.bind(view.renderer)
    view.renderer.renderFrame = () => { throw new Error('lost in drawing') }
    expect(() => view.render()).toThrow('lost in drawing')
    view.renderer.renderFrame = renderFrame
    expect(view.lastFrame?.stale).toBe(true)
    // a click still finds the cube, and nothing reads the stale frame's lists
    expect(view.pick(150, 75)?.node).toBe(cube)
    expect(view.pick(5, 5)).toBeNull()
    expect(staleReads.count).toBe(reads)
    // and the next picture is whole
    const next = view.render()
    expect([next.stale, names(next.opaque)]).toEqual([false, ['cube']])
  })

  it('holds the frame explain() reports on across its awaits, whatever is drawn meanwhile', async () => {
    const view = viewOf()
    row(3, view.scene)
    // text in the scene: the report waits for the glyph atlas's code part-way through, then reads the frame
    view.scene.add(new Text({ text: 'Hall B' }))
    const alone = await view.explain()
    const reads = staleReads.count
    // the view draws twice more right after explain() draws its frame - before the report, waiting
    // on the atlas, has read it
    const render = view.render.bind(view)
    let drawnMeanwhile = 0
    view.render = () => {
      const frame = render()
      queueMicrotask(() => {
        render()
        render()
        drawnMeanwhile++
      })
      return frame
    }
    const report = await view.explain()
    view.render = render
    expect(drawnMeanwhile).toBe(1)
    expect(report).toBe(alone)
    expect(staleReads.count).toBe(reads)
    // nothing is left held
    const last = /** @type {any} */ (view.lastFrame)
    view.render()
    expect(last.stale).toBe(true)
  })

  it('goes many frames - things added, taken away, hovered and clicked - without reading a stale frame', async () => {
    const reads = staleReads.count
    const view = viewOf({ renderMode: 'always', highlight: '#ffffff' })
    const { meshes } = row(6, view.scene)
    view.scene.add(new DirectionalLight({ castShadow: true }))
    for (const m of meshes) m.castShadow = m.receiveShadow = true
    meshes[0].outline = '#fff'
    meshes[1].silhouette = '#f00'
    meshes[2].clip = { normal: [0, 1, 0], offset: 0, cap: '#888' }
    view.on('hover', () => {})
    const clicked = []
    view.on('click', (hit) => clicked.push(hit?.node.name ?? null))
    let clock = 0
    for (let i = 0; i < 40; i++) {
      if (i % 5 === 0) view.scene.remove(meshes[i % 6])
      if (i % 5 === 2) view.scene.add(meshes[(i - 2) % 6])
      if (i % 3 === 0) view.canvas.dispatch('pointermove', { clientX: 100 + i * 3, clientY: 75 })
      if (i % 7 === 0) view.canvas.dispatch('click', { clientX: 150, clientY: 75 })
      page.frame((clock += 16))
      if (i % 4 === 0) await new Promise((r) => setTimeout(r, 2))
      const frame = /** @type {any} */ (view.lastFrame)
      expect(frame.stale).toBe(false)
      // every item this frame draws is of something in the scene now, placed as it is now
      for (const item of [...frame.opaque, ...frame.transparent]) {
        expect(item.node.root).toBe(view.scene)
        expect(item.worldMatrix).toBe(item.node.worldMatrix)
      }
    }
    expect(clicked.length).toBeGreaterThan(0)
    expect(staleReads.count).toBe(reads)
  })
})
