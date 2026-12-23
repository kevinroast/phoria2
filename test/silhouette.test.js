// A node's silhouette shows its subtree through whatever is in front of it: a flat tint over the
// pixels where it is hidden, and nothing where it is in view.
import { describe, expect, it } from 'vitest'
import { Group, Lines, Mesh, PerspectiveCamera, Scene, WebGLRenderer, box, create, edges } from '../src/index.js'
import { collect } from '../src/frame.js'
import { ChangeWatch } from '../src/watch.js'
import { fakeCanvas, fakeGL } from './fakes.js'

const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })

describe('Node.silhouette', () => {
  it('takes a colour or { color, opacity }, and says why it refuses', () => {
    const mesh = new Mesh({ geometry: box() })
    expect(mesh.silhouette).toBeNull()
    mesh.silhouette = '#ff0000'
    expect([mesh.silhouette.color.getHex(), mesh.silhouette.opacity]).toEqual([0xff0000, 0.5])
    mesh.silhouette = { color: 'blue', opacity: 0.25 }
    expect([mesh.silhouette.color.getHex(), mesh.silhouette.opacity]).toEqual([0x0000ff, 0.25])
    mesh.silhouette = null
    expect(mesh.silhouette).toBeNull()
    expect(() => { mesh.silhouette = { opacity: 0 } }).toThrow("'silhouette.opacity' is above 0 and up to 1, got 0")
    expect(() => new Group({ silhouette: { colour: 'red' } })).toThrow('silhouette')
    expect(() => new Group({ xray: true })).toThrow("node.silhouette = '#ffcc00'")
  })

  it('round-trips through descriptions and clones', () => {
    const group = create({ type: 'group', silhouette: { color: '#00ff00', opacity: 0.3 }, children: [{ type: 'mesh', geometry: { type: 'box' } }] })
    expect(group.toJSON().silhouette).toEqual({ color: '#00ff00', opacity: 0.3 })
    expect(group.clone().silhouette.opacity).toBe(0.3)
    expect('silhouette' in new Group().toJSON()).toBe(false)
  })
})

describe('silhouettes in frames', () => {
  it('gathers the meshes under each, the nearest above a mesh taking it; lines and empty ones are left out', () => {
    const scene = new Scene()
    const outer = scene.add(new Group({ silhouette: '#ff0000' }))
    const a = outer.add(new Mesh({ geometry: box() }))
    outer.add(new Lines({ geometry: edges(box()) }))
    const inner = outer.add(new Group({ silhouette: { color: '#0000ff', opacity: 0.2 } }))
    const b = inner.add(new Mesh({ geometry: box() }))
    scene.add(new Group({ silhouette: '#00ff00' }))
    scene.add(new Mesh({ geometry: box(), position: [0, -2, 0] }))
    scene.updateWorldTree()
    const frame = collect(scene, camera())
    expect(frame.silhouettes.map((s) => [s.color.getHex(), s.opacity, s.items.map((i) => i.node)])).toEqual([[0xff0000, 0.5, [a]], [0x0000ff, 0.2, [b]]])
    // not part of a picture taken without what a view shows on top
    expect(collect(scene, camera(), { display: false }).silhouettes).toEqual([])
  })
})

describe('silhouettes and drawing', () => {
  it('marks where the shape is in view, then tints where it is behind something and not marked', () => {
    const { gl } = fakeGL()
    const names = new Map()
    const calls = []
    const recording = new Proxy(gl, {
      get(target, key) {
        const value = target[key]
        if (typeof key === 'string' && /^[A-Z0-9_]+$/.test(key)) names.set(value, key)
        if (typeof key === 'string' && /^(stencilFunc|stencilOp|depthFunc|colorMask|blendFunc|polygonOffset|uniform4fv)$/.test(key)) {
          return (...args) => {
            if (key === 'uniform4fv' && args[0]?.name !== 'uTint') return value(...args)
            calls.push(key === 'uniform4fv' ? ['uTint', ...args[1]] : [key, ...args.map((a) => names.get(a) ?? a)])
            return value?.(...args)
          }
        }
        return value
      },
    })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(recording) })
    renderer.setSize(10, 10)
    const scene = new Scene()
    scene.add(new Group({ silhouette: { color: '#000000', opacity: 0.5 } })).add(new Mesh({ geometry: box() }))
    renderer.render(scene, camera())
    const from = calls.findIndex(([name, what]) => name === 'stencilFunc' && what === 'ALWAYS')
    expect(calls.slice(from - 3, from + 9)).toEqual([
      ['colorMask', false, false, false, false],
      ['depthFunc', 'LEQUAL'],
      ['polygonOffset', -1, -4],
      ['stencilFunc', 'ALWAYS', 1, 0xff],
      ['stencilOp', 'KEEP', 'KEEP', 'REPLACE'],
      // the tint is premultiplied: black at half strength
      ['uTint', 0, 0, 0, 0.5],
      ['colorMask', true, true, true, true],
      ['depthFunc', 'GREATER'],
      ['stencilFunc', 'EQUAL', 0, 0xff],
      ['stencilOp', 'KEEP', 'KEEP', 'INCR'],
      ['blendFunc', 'ONE', 'ONE_MINUS_SRC_ALPHA'],
      ['depthFunc', 'LEQUAL'],
    ])
    // and the depth test is put back as the picture's
    expect(calls.filter(([name]) => name === 'depthFunc').at(-1)).toEqual(['depthFunc', 'LEQUAL'])
    // nothing of the sort without one
    calls.length = 0
    scene.children[0].silhouette = null
    renderer.render(scene, camera())
    expect(calls.some(([name]) => name === 'uTint')).toBe(false)
  })
})

describe('silhouettes and redrawing', () => {
  it('redraws when one is set, recoloured, faded or removed', () => {
    const scene = new Scene()
    const group = scene.add(new Group())
    group.add(new Mesh({ geometry: box() }))
    const cam = camera()
    const watch = new ChangeWatch()
    watch.changed(scene, cam)
    for (const value of ['#ff0000', '#00ff00', { color: '#00ff00', opacity: 0.2 }, null]) {
      group.silhouette = value
      expect(watch.changed(scene, cam), String(value)).toBe(true)
      expect(watch.changed(scene, cam)).toBe(false)
    }
  })
})
