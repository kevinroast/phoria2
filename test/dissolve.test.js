// A node's dissolve fades its whole subtree as one thing: every drawable under it leaves out the same
// share of its pixels, in the picture and in its shadow, whatever its materials.
import { describe, expect, it } from 'vitest'
import { DirectionalLight, Group, Label, Lines, Mesh, PerspectiveCamera, Points, Scene, WebGLRenderer, box, create, edges } from '../src/index.js'
import { collect, solidItems } from '../src/frame.js'
import { placementDefines, shapePlacement } from '../src/webgl/shape.js'
import { ChangeWatch } from '../src/watch.js'
import { fakeCanvas, fakeGL } from './fakes.js'

const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })

describe('Node.dissolve', () => {
  it('is 0 to 1, 0 by default, and says why it refuses', () => {
    const mesh = new Mesh({ geometry: box() })
    expect(mesh.dissolve).toBe(0)
    mesh.dissolve = 0.4
    expect(mesh.dissolve).toBe(0.4)
    expect(new Group({ dissolve: 1 }).dissolve).toBe(1)
    expect(() => { mesh.dissolve = 1.5 }).toThrow("'dissolve' must be from 0 to 1, got 1.5")
    expect(() => new Group({ dissolve: -0.1 })).toThrow("'dissolve' must be from 0 to 1")
    expect(() => new Group({ dissolve: 'half' })).toThrow("'dissolve' must be a number")
    expect(() => new Group({ opacity: 0.5 })).toThrow('use dissolve (0-1)')
  })

  it('round-trips through descriptions and clones', () => {
    const group = create({ type: 'group', dissolve: 0.25, children: [{ type: 'mesh', geometry: { type: 'box' } }] })
    expect(group.dissolve).toBe(0.25)
    expect(group.toJSON().dissolve).toBe(0.25)
    expect(group.clone().dissolve).toBe(0.25)
    expect('dissolve' in new Group().toJSON()).toBe(false)
  })
})

describe('dissolving in frames', () => {
  it('gives everything under the node its dissolve - meshes, points and lines - and multiplies what is left', () => {
    const scene = new Scene()
    const outer = scene.add(new Group({ dissolve: 0.5 }))
    const a = outer.add(new Mesh({ geometry: box() }))
    const glass = outer.add(new Mesh({ geometry: box(), material: { opacity: 0.5 } }))
    const dots = outer.add(new Points({ geometry: box().clone() }))
    const wire = outer.add(new Lines({ geometry: edges(box()) }))
    const inner = outer.add(new Group({ dissolve: 0.5 }))
    const b = inner.add(new Mesh({ geometry: box() }))
    const free = scene.add(new Mesh({ geometry: box(), position: [0, -2, 0] }))
    scene.updateWorldTree()
    const frame = collect(scene, camera())
    const item = (node) => [...frame.opaque, ...frame.transparent].find((i) => i.node === node)
    for (const node of [a, glass, dots, wire]) expect(item(node).dissolve).toBe(0.5)
    // half of a half is left
    expect(item(b).dissolve).toBe(0.75)
    expect(item(free).dissolve).toBe(0)
  })

  it('leaves out what has dissolved right away, its shadow and its ground shadow too', () => {
    const scene = new Scene()
    scene.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true }))
    const gone = scene.add(new Group({ dissolve: 1 }))
    const ghost = gone.add(new Mesh({ geometry: box(), castShadow: true }))
    const fading = scene.add(new Mesh({ geometry: box(), castShadow: true, dissolve: 0.25, position: [2, 0, 0] }))
    scene.add(new Mesh({ geometry: box(10), position: [0, -6, 0], receiveShadow: true }))
    scene.updateWorldTree()
    const frame = collect(scene, camera())
    expect(frame.opaque.some((i) => i.node === ghost)).toBe(false)
    expect(frame.shadow?.casters.some((i) => i.node === ghost)).toBe(false)
    expect(frame.shadow?.casters.find((i) => i.node === fading)?.dissolve).toBe(0.25)
    const solids = solidItems(frame)
    expect(solids.some((i) => i.node === ghost)).toBe(false)
    expect(solids.find((i) => i.node === fading)?.dissolve).toBe(0.25)
  })

  it('fades a label under it', () => {
    const scene = new Scene()
    const group = scene.add(new Group({ dissolve: 0.75 }))
    const label = group.add(new Label({ text: 'unit' }))
    const plain = scene.add(new Label({ text: 'plain' }))
    scene.updateWorldTree()
    const frame = collect(scene, camera())
    expect(frame.labels.find((l) => l.node === label).fade).toBe(0.25)
    expect(frame.labels.find((l) => l.node === plain).fade).toBe(plain.fade)
  })
})

describe('dissolving and programs', () => {
  it('is a define of its own in every pass, and a placement of its own', () => {
    const scene = new Scene()
    const whole = scene.add(new Mesh({ geometry: box() }))
    const fading = scene.add(new Mesh({ geometry: box(), dissolve: 0.5 }))
    scene.updateWorldTree()
    const frame = collect(scene, camera())
    const item = (node) => frame.opaque.find((i) => i.node === node)
    expect(placementDefines(item(whole))).not.toContain('DISSOLVE')
    expect(placementDefines(item(fading))).toContain('DISSOLVE')
    expect(shapePlacement(item(fading))).not.toBe(shapePlacement(item(whole)))
  })

  it('draws through the renderer, the uniform set for what is dissolving', () => {
    const { gl } = fakeGL()
    const set = []
    const uniform1f = gl.uniform1f
    gl.uniform1f = (location, value) => {
      if (location?.name === 'uDissolve') set.push(value)
      return uniform1f(location, value)
    }
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box() }))
    scene.add(new Mesh({ geometry: box(), dissolve: 0.5, position: [2, 0, 0] }))
    renderer.render(scene, camera())
    expect(set).toEqual([0.5])
  })
})

describe('dissolving and redrawing', () => {
  it('redraws as a node dissolves', () => {
    const scene = new Scene()
    const group = scene.add(new Group())
    group.add(new Mesh({ geometry: box() }))
    const cam = camera()
    const watch = new ChangeWatch()
    watch.changed(scene, cam)
    group.dissolve = 0.2
    expect(watch.changed(scene, cam)).toBe(true)
    expect(watch.changed(scene, cam)).toBe(false)
    group.dissolve = 0
    expect(watch.changed(scene, cam)).toBe(true)
  })
})
