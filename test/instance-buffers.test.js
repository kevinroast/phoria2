// An instanced mesh's two buffers - its transforms and its colours - are each sent again for its own
// change, and as far as the instances drawn: what a hover's setColor, a frame of setInstance and a
// chart's room to grow each send to the GPU.
// @ts-nocheck
import { describe, expect, it, vi } from 'vitest'
import { Box3, InstancedMesh, Material, PerspectiveCamera, Scene, box } from '../src/index.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { fakeCanvas, fakeGL } from './fakes.js'

/** A renderer over a fake GL that lists what each bufferSubData sent: [values]. */
function counting() {
  const { gl } = fakeGL()
  /** @type {number[]} */
  const sent = []
  const proxy = new Proxy(gl, {
    get: (target, key) => {
      const value = target[key]
      if (key === 'bufferSubData') return (...args) => { sent.push(args[4] ?? args[2].length); return value.apply(target, args) }
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(proxy) })
  renderer.setSize(64, 64)
  return { renderer, sent }
}

/** Five coloured instances drawn once, and a draw that says what it sent. */
function drawn(count = 5) {
  const { renderer, sent } = counting()
  const scene = new Scene()
  const many = scene.add(new InstancedMesh({ geometry: box(0.2), count, material: new Material({ unlit: true }) }))
  for (let i = 0; i < count; i++) many.setInstance(i, { position: [i - 2, 0, 0], color: '#4477cc' })
  const camera = new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
  const draw = () => {
    sent.length = 0
    renderer.render(scene, camera)
    return [...sent]
  }
  draw()
  return { many, draw, scene }
}

describe('an instanced mesh', () => {
  it('has a version for its transforms and one for its colours, each changed by what may have changed it', () => {
    const many = new InstancedMesh({ geometry: box(), count: 3 })
    const versions = () => [many.version, many.matrixVersion, many.colorVersion]
    const changed = (/** @type {() => void} */ change) => {
      const before = versions()
      change()
      return versions().map((v, i) => v !== before[i])
    }
    expect(changed(() => many.setInstance(0, { position: [1, 0, 0] }))).toEqual([true, true, false])
    expect(changed(() => many.setColor(1, '#ff0000'))).toEqual([true, false, true])
    expect(changed(() => many.setInstance(2, { position: [1, 0, 0], color: '#00ff00' }))).toEqual([true, true, true])
    // written directly, more room made, or the version counted up by hand: either may have changed
    expect(changed(() => many.needsUpdate())).toEqual([true, true, true])
    expect(changed(() => many.reserve(6))).toEqual([true, true, true])
    expect(changed(() => many.version++)).toEqual([true, true, true])
    expect(changed(() => {})).toEqual([false, false, false])
  })

  it('sends its colours alone for a colour set, its transforms alone for an instance placed', () => {
    const { many, draw } = drawn()
    expect(draw()).toEqual([])
    many.setColor(3, '#ff5533')
    expect(draw()).toEqual([5 * 3])
    many.setInstance(1, { position: [0, 1, 0] })
    expect(draw()).toEqual([5 * 16])
    many.setInstance(1, { position: [0, 2, 0], color: '#ffffff' })
    expect(draw().sort()).toEqual([5 * 3, 5 * 16].sort())
    expect(draw()).toEqual([])
  })

  it('sends both when it cannot tell which changed', () => {
    const { many, draw } = drawn()
    many.instanceMatrices[13] = 2
    many.needsUpdate()
    expect(draw().sort()).toEqual([5 * 3, 5 * 16].sort())
    many.instanceColors[0] = 0
    many.version++
    expect(draw().sort()).toEqual([5 * 3, 5 * 16].sort())
    // several changes between two draws: each buffer once
    many.setColor(0, '#000000')
    many.setColor(1, '#000000')
    many.setInstance(2, { position: [0, 0, 1] })
    expect(draw().sort()).toEqual([5 * 3, 5 * 16].sort())
  })

  it('sends the instances it draws, not all it has room for - and those it comes to draw', () => {
    const { many, draw } = drawn()
    // room for twenty: buffers made anew, whole (bufferData), nothing refilled
    many.reserve(20)
    expect(draw()).toEqual([])
    many.setInstance(0, { position: [0, 3, 0] })
    expect(draw()).toEqual([5 * 16])
    many.setColor(0, '#ff0000')
    expect(draw()).toEqual([5 * 3])
    // set beyond those drawn, then drawn: the buffers hold five, and are sent the eight
    many.setInstance(7, { position: [0, 4, 0], color: '#00ff00' })
    draw()
    many.count = 8
    expect(draw().sort()).toEqual([8 * 3, 8 * 16].sort())
    expect(draw()).toEqual([])
    // fewer drawn: nothing to send, and nothing for going back to as many as the buffers hold
    many.count = 2
    expect(draw()).toEqual([])
    many.count = 8
    expect(draw()).toEqual([])
    // but a change while fewer were drawn sent only those: more drawn again are sent
    many.count = 2
    many.setColor(0, '#0000ff')
    expect(draw()).toEqual([2 * 3])
    many.count = 8
    expect(draw().sort()).toEqual([8 * 3, 8 * 16].sort())
  })

  it('sends no colours where it has none', () => {
    const { renderer, sent } = counting()
    const scene = new Scene()
    const many = scene.add(new InstancedMesh({ geometry: box(0.2), count: 4, material: new Material({ unlit: true }) }))
    const camera = new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
    renderer.render(scene, camera)
    many.setInstance(0, { position: [1, 0, 0] })
    many.needsUpdate()
    sent.length = 0
    renderer.render(scene, camera)
    expect(sent).toEqual([4 * 16])
  })

  it('keeps its bounds through a colour set, and finds them again when an instance moves', () => {
    const { many, scene } = drawn()
    scene.updateWorldTree()
    const boxes = vi.spyOn(many, 'eachInstanceBox')
    const bounds = () => many.expandBounds(new Box3())
    bounds()
    expect(boxes).toHaveBeenCalledTimes(1)
    many.setColor(0, '#ff0000')
    bounds()
    expect(boxes).toHaveBeenCalledTimes(1)
    many.setInstance(0, { position: [0, 9, 0] })
    expect(bounds().max[1]).toBeGreaterThan(8)
    expect(boxes).toHaveBeenCalledTimes(2)
    many.instanceMatrices[13] = 20
    many.needsUpdate()
    expect(bounds().max[1]).toBeGreaterThan(19)
    expect(boxes).toHaveBeenCalledTimes(3)
  })
})
