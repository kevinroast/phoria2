// What editors build on: rays meeting planes, letting go of an orbit gesture, and outlines round
// what is selected.
import { describe, expect, it, vi } from 'vitest'
import { Group, Mesh, OrbitControl, PerspectiveCamera, Ray, Scene, WebGLRenderer, box } from '../src/index.js'
import { collect } from '../src/frame.js'
import { ChangeWatch } from '../src/watch.js'
import { forgetModules } from '../src/webgl/context.js'
import { fakeCanvas, fakeElement, fakeGL } from './fakes.js'

const camera = () => new PerspectiveCamera({ position: [0, 5, 5], target: [0, 0, 0], aspect: 1 })

describe('Ray.intersectPlane', () => {
  it('finds where a ray meets a plane, and nothing when it runs along it or away from it', () => {
    const down = new Ray([0, 5, 0], [0, -1, 0])
    expect(down.intersectPlane([0, 1, 0], [0, 2, 0])).toBeCloseTo(3)
    const slant = new Ray([0, 4, 0], [1, -1, 0])
    expect(slant.at(/** @type {number} */ (slant.intersectPlane([0, 1, 0], [0, 0, 0]))).toArray().map((v) => Math.round(v * 1e6) / 1e6)).toEqual([4, 0, 0])
    expect(new Ray([0, 1, 0], [1, 0, 0]).intersectPlane([0, 1, 0], [0, 0, 0])).toBeNull()
    expect(new Ray([0, 1, 0], [0, 1, 0]).intersectPlane([0, 1, 0], [0, 0, 0])).toBeNull()
  })
})

describe('OrbitControl.cancel', () => {
  it('lets go of the gesture under way, so the camera stops following the pointer', () => {
    const element = fakeElement('canvas')
    /** @type {Map<string, Function>} */
    const listeners = new Map()
    element.addEventListener = (type, fn) => listeners.set(type, fn)
    element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 })
    const cam = camera()
    const orbit = new OrbitControl(cam, element)
    const event = (type, x) => listeners.get(type)?.({ pointerId: 1, button: 0, pointerType: 'mouse', clientX: x, clientY: 0, preventDefault() {} })
    event('pointerdown', 0)
    event('pointermove', 20)
    const turned = cam.position.toArray()
    expect(turned).not.toEqual([0, 5, 5])
    orbit.cancel()
    event('pointermove', 60)
    expect(cam.position.toArray()).toEqual(turned)
  })
})

describe('outlines', () => {
  it('gather the meshes under each outlined node, to be drawn round together', () => {
    const scene = new Scene()
    const sofa = scene.add(new Group({ outline: { color: '#ffcc00', width: 3 } }))
    const seat = sofa.add(new Mesh({ geometry: box() })), back = sofa.add(new Mesh({ geometry: box(), position: [0, 1, 0] }))
    scene.add(new Mesh({ geometry: box(), position: [3, 0, 0] }))
    // an outlined group with nothing drawn in it outlines nothing
    scene.add(new Group({ outline: 'red' }))
    scene.updateWorldTree()
    const frame = collect(scene, camera())
    expect(frame.outlines).toHaveLength(1)
    expect(frame.outlines[0].items.map((i) => i.node)).toEqual([seat, back])
    expect(frame.outlines[0].width).toBe(3)
    expect(frame.outlines[0].color.getHex()).toBe(0xffcc00)
  })

  it('take a colour or { color, width }, and say why they refuse', () => {
    const mesh = new Mesh({ geometry: box(), outline: '#00ff00' })
    expect([mesh.outline?.color.getHex(), mesh.outline?.width]).toEqual([0x00ff00, 2])
    mesh.outline = null
    expect(mesh.outline).toBeNull()
    expect(() => { mesh.outline = { width: 0 } }).toThrow("'outline.width' is in pixels")
    expect(() => { mesh.outline = { colour: 'red' } }).toThrow("unknown option 'outline.colour'")
    expect(() => new Mesh({ geometry: box(), selected: true })).toThrow("node.outline = '#ffcc00'")
  })

  it('occlude: hidden behind what is in front - off unless asked, kept in a description, seen by the frame and the redraw check', () => {
    const scene = new Scene()
    const inked = scene.add(new Group({ outline: { color: 'black', occlude: true } }))
    inked.add(new Mesh({ geometry: box() }))
    const plain = new Group({ outline: 'red' })
    expect([inked.outline?.occlude, plain.outline?.occlude]).toEqual([true, false])
    expect(inked.toJSON().outline).toMatchObject({ width: 2, occlude: true })
    expect(plain.toJSON().outline).not.toHaveProperty('occlude')
    expect(() => { plain.outline = { occlude: 1 } }).toThrow("'outline.occlude' is true or false")
    scene.updateWorldTree()
    expect(collect(scene, camera()).outlines[0].occlude).toBe(true)
    const cam = camera(), watch = new ChangeWatch()
    watch.changed(scene, cam)
    inked.outline = { color: 'black' }
    expect(watch.changed(scene, cam)).toBe(true)
  })

  it('redraw an idle view when they come, change or go - as do new pointer handlers', () => {
    const scene = new Scene()
    const mesh = scene.add(new Mesh({ geometry: box() }))
    const cam = camera(), watch = new ChangeWatch()
    watch.changed(scene, cam)
    for (const change of [() => { mesh.outline = 'red' }, () => mesh.outline?.color.set('blue'), () => { mesh.outline = null }, () => { mesh.onDrag = () => {} }]) {
      change()
      expect(watch.changed(scene, cam), String(change)).toBe(true)
    }
  })

  it('lay out a shared material once, and still see it change, swap or go from any part', async () => {
    const { Material } = await import('../src/index.js')
    const scene = new Scene()
    const shared = new Material({ color: '#888888' }), other = new Material({ color: '#224466' })
    const parts = Array.from({ length: 50 }, (_, i) => scene.add(new Mesh({ geometry: box(), material: shared, position: [i, 0, 0] })))
    const cam = camera(), watch = new ChangeWatch()
    watch.changed(scene, cam)
    expect(watch.changed(scene, cam)).toBe(false)
    const changes = [
      () => shared.color.set('#ff0000'),
      () => { shared.roughness = 0.2 },
      () => { parts[30].material = other },
      () => other.color.set('#00ff00'),
      // the part the shared material was first laid out at stops showing it
      () => { parts[0].visible = false },
      () => shared.color.set('#0000ff'),
      () => { parts[0].visible = true },
      () => { parts[0].material = other },
      () => { parts[49].material = other },
    ]
    for (const change of changes) {
      change()
      expect(watch.changed(scene, cam), String(change)).toBe(true)
      expect(watch.changed(scene, cam), 'then still: ' + String(change)).toBe(false)
    }
  })

  it('see a shape swapped, changed or drawn less anywhere in a run of parts that share it', async () => {
    const { sphere } = await import('../src/index.js')
    const scene = new Scene()
    const shared = box(), other = box(), round = sphere()
    const parts = Array.from({ length: 30 }, (_, i) => scene.add(new Mesh({ geometry: i < 20 ? shared : round, position: [i, 0, 0] })))
    const cam = camera(), watch = new ChangeWatch()
    watch.changed(scene, cam)
    expect(watch.changed(scene, cam)).toBe(false)
    const changes = [
      // another shape just like it, in the middle of the run, at its start and at its end
      () => { parts[10].geometry = other },
      () => { parts[0].geometry = other },
      () => { parts[19].geometry = other },
      // one of the next run's taking this run's, and giving it back
      () => { parts[20].geometry = shared },
      () => { parts[20].geometry = round },
      () => shared.needsUpdate(),
      () => { shared.drawCount = 6 },
      () => { parts[5].renderOrder = 2 },
      () => { parts[29].castShadow = true },
    ]
    for (const change of changes) {
      change()
      expect(watch.changed(scene, cam), String(change)).toBe(true)
      expect(watch.changed(scene, cam), 'then still: ' + String(change)).toBe(false)
    }
  })

  it('see what few nodes have - a clip, a highlight, an outline, a matrix of its own - and everything walked after such a node', async () => {
    const { Group, InstancedMesh, Lines, Geometry } = await import('../src/index.js')
    const scene = new Scene()
    const before = scene.add(new Mesh({ geometry: box() }))
    const group = scene.add(new Group())
    const odd = group.add(new Mesh({ geometry: box(), clip: { normal: [0, 1, 0], offset: 0.2, cap: 'red' }, highlight: 'yellow', outline: { color: 'blue', width: 3 }, matrixAutoUpdate: false }))
    const copies = group.add(new InstancedMesh({ geometry: box(0.2), instances: [{ position: [1, 0, 0] }, { position: [2, 0, 0] }] }))
    const arrows = group.add(new Lines({ geometry: new Geometry({ positions: [0, 0, 0, 1, 1, 1] }), arrows: 'end' }))
    const after = scene.add(new Mesh({ geometry: box(), position: [3, 0, 0] }))
    const cam = camera(), watch = new ChangeWatch()
    watch.changed(scene, cam)
    expect(watch.changed(scene, cam)).toBe(false)
    const changes = [
      () => { /** @type {any} */ (odd.clip).offset = 0.3 },
      () => /** @type {any} */ (odd.clip).cap.set('green'),
      () => /** @type {any} */ (odd.highlight).set('orange'),
      () => { odd.highlight = false },
      () => { odd.highlight = null },
      () => { /** @type {any} */ (odd.outline).width = 5 },
      () => { odd.matrix[12] = 4 },
      () => { odd.outline = null },
      () => { odd.clip = null },
      () => { copies.setPositionAt?.(0, [5, 0, 0]) ?? copies.needsUpdate() },
      () => { copies.count = 1 },
      () => { arrows.arrows = 'both' },
      // and the plain nodes either side of them, in every number of where they are
      () => { before.position.x = 1 },
      () => { after.position.z = -1 },
      () => { after.quaternion.set(0, 0.6, 0, 0.8) },
      () => { after.scale.y = 2 },
      () => { after.visible = false },
      () => { after.visible = true },
      () => { group.position.y = 1 },
    ]
    for (const change of changes) {
      change()
      expect(watch.changed(scene, cam), String(change)).toBe(true)
      expect(watch.changed(scene, cam), 'then still: ' + String(change)).toBe(false)
    }
  })

  it('see a pointer handler or a listener come and go, as the bits a node answers with', () => {
    const scene = new Scene()
    const mesh = scene.add(new Mesh({ geometry: box() }))
    const cam = camera(), watch = new ChangeWatch()
    watch.changed(scene, cam)
    expect(mesh.pointerBits).toBe(0)
    /** @type {(() => void)[]} */
    const off = []
    const steps = /** @type {[() => void, number][]} */ ([
      [() => { mesh.onClick = () => {} }, 1],
      [() => { mesh.onHover = () => {} }, 3],
      [() => { mesh.tooltip = () => 'x' }, 7],
      [() => { mesh.onDrag = () => {} }, 15],
      [() => { mesh.highlightWhole = true }, 31],
      [() => { mesh.onClick = null }, 30],
      // a listener counts as the handler does - and stops counting once it has stopped listening
      [() => off.push(mesh.on('click', () => {})), 31],
      [() => { mesh.onHover = null }, 29],
      [() => off.push(mesh.on('hover', () => {})), 31],
      [() => off[0](), 30],
      [() => off[1](), 28],
    ])
    for (const [step, bits] of steps) {
      step()
      expect(mesh.pointerBits, String(step)).toBe(bits)
      expect(watch.changed(scene, cam), String(step)).toBe(true)
      expect(watch.changed(scene, cam), 'then still: ' + String(step)).toBe(false)
    }
  })

  it('lay a material out again after a check that threw part way through', async () => {
    const { Material } = await import('../src/index.js')
    const scene = new Scene(), only = new Material({ color: '#888888' })
    const parts = Array.from({ length: 4 }, (_, i) => scene.add(new Mesh({ geometry: box(), material: only, position: [i, 0, 0] })))
    const cam = camera(), watch = new ChangeWatch()
    watch.changed(scene, cam)
    parts[2].showFrom = () => { throw new Error('once') }
    expect(() => watch.changed(scene, cam)).toThrow('once')
    parts[2].showFrom = null
    watch.changed(scene, cam)
    expect(watch.changed(scene, cam)).toBe(false)
    // every part shares the one material: its values are in the signature, so a change to them shows
    only.roughness = 0.1
    expect(watch.changed(scene, cam)).toBe(true)
  })

  /** The names a program's shaders define. @param {any} program */
  const definesOf = (program) => program.shaders.flatMap((/** @type {any} */ sh) => [...sh.source.matchAll(/#define (\w+)/g)].map((m) => m[1]))

  /**
   * Draw an outlined box twice (the passes load after the first), recording shaders, GL calls and the
   * second frame's draws.
   * @param {object} [options] the renderer's @param {any} [outline] the box's
   */
  const drawOutlined = async (options = {}, outline = 'red') => {
    // as a page's first renderer: told when its passes arrive
    forgetModules()
    const { gl, count, sources, drawLog } = fakeGL()
    const calls = []
    // how many draws had been made when back faces were asked to be culled
    const culls = []
    const recording = new Proxy(gl, {
      get: (t, k) => (k === 'blitFramebuffer' || k === 'renderbufferStorageMultisample' ? () => calls.push(k)
        : k === 'cullFace' ? (/** @type {any[]} */ ...args) => { culls.push(drawLog.length); return t[k]?.(...args) } : t[k]),
    })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(recording), ...options })
    renderer.setSize(10, 10)
    let ready = 0
    renderer.onReady = () => ready++
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(), outline }))
    renderer.render(scene, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    drawLog.length = 0
    renderer.render(scene, camera())
    return { renderer, scene, sources, calls, count, drawLog, culls }
  }

  it('are drawn once the passes have loaded: a mask, widened, then drawn over the scene - smooth by default', async () => {
    const { sources, calls, count } = await drawOutlined()
    // the mask drawn multisampled with its coverage beside it, both resolved, then measured from its edge
    expect(sources.some((s) => s.includes('out vec4 fragCoverage'))).toBe(true)
    expect(sources.some((s) => s.includes('uniform sampler2D uNearest'))).toBe(true)
    expect(calls.filter((c) => c === 'renderbufferStorageMultisample')).toHaveLength(2)
    expect(calls.filter((c) => c === 'blitFramebuffer')).toHaveLength(2)
    expect(count('renderbuffer')).toBe(2)
  })

  it('outlineAntialias: false draws them in hard pixel steps, as before', async () => {
    const { sources, calls, count } = await drawOutlined({ outlineAntialias: false })
    expect(sources.some((s) => s.includes('fragColor = widened(vUv)'))).toBe(true)
    expect(sources.some((s) => s.includes('fragCoverage'))).toBe(false)
    expect([calls.length, count('renderbuffer')]).toEqual([0, 0])
  })

  it('occlude: the scene depth drawn first, the shape marked whole, then masked only where it shows', async () => {
    for (const smooth of [true, false]) {
      const { drawLog, culls } = await drawOutlined({ outlineAntialias: smooth }, { color: 'black', occlude: true })
      const meshes = drawLog.filter((d) => d.call === 'drawElements')
      // the depth's faces culled as the picture's are, so a floor seen from below hides nothing: one
      // more cull asked for before the frame's first draw than an outline over everything asks for
      const before = (/** @type {number[]} */ list) => list.filter((n) => n === 0).length
      expect(before(culls)).toBe(before((await drawOutlined({ outlineAntialias: smooth })).culls) + 1)
      // the box's depth, its whole shape marked, where it shows, and the picture
      expect(meshes.map((d) => definesOf(d.program).includes('OCCLUDE'))).toEqual([false, false, true, false])
      // the mark: in the mask, with no line to come from it
      expect(Array.from(meshes[1].program.values.uMask)).toEqual([0, 0, 0, smooth ? 0 : 1 / 255])
      expect(meshes[2].program.values.uSceneDepth).toBeDefined()
      expect(meshes[2].program.values.uMask[3]).toBeCloseTo(2 / 16)
      // the depth is drawn into a target of its own, before the mask
      expect(meshes[0].framebuffer).not.toBe(meshes[1].framebuffer)
    }
    // an outline over everything draws no depth and no marks: its mask, and the picture
    const { drawLog } = await drawOutlined()
    expect(drawLog.filter((d) => d.call === 'drawElements').map((d) => definesOf(d.program).includes('OCCLUDE'))).toEqual([false, false])
  })

  it('outlineAntialias follows antialias unless given, and can change between frames', async () => {
    const make = (options) => new WebGLRenderer({ canvas: fakeCanvas(fakeGL().gl), ...options }).outlineAntialias
    expect([make({}), make({ antialias: false }), make({ antialias: false, outlineAntialias: true }), make({ outlineAntialias: false })])
      .toEqual([true, false, true, false])
    expect(() => make({ outlineAntiAlias: false })).toThrow("did you mean 'outlineAntialias'")
    // switching remakes the outline's buffers: the multisampled ones go, and come back
    const { renderer, scene, count } = await drawOutlined()
    renderer.outlineAntialias = false
    for (let i = 0; i < 31; i++) renderer.render(scene, camera())
    expect(count('renderbuffer')).toBe(0)
    renderer.outlineAntialias = true
    renderer.render(scene, camera())
    expect(count('renderbuffer')).toBe(2)
  })
})

describe('highlight set after construction', () => {
  it('is a colour however it is given, so it never reaches a shader as a string', () => {
    const chair = new Group()
    chair.highlight = '#dbe9ff'
    expect(chair.highlight?.getHex()).toBe(0xdbe9ff)
    chair.highlight = null
    expect(chair.highlight).toBe(null)
    expect(() => { chair.highlight = 'notacolour' }).toThrow('notacolour')
  })
})
