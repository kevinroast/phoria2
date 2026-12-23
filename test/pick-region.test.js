// GPU picking draws only what can reach the few pixels round the pointer: a solid mesh whose bounds
// are elsewhere is left out, so hovering over a warehouse of thousands of parts draws a dozen.
// Points, lines and instances reach past their bounds (sprites, widths, copies spread anywhere) and
// are always drawn.
import { describe, expect, it, vi } from 'vitest'
import { Geometry, InstancedMesh, Mesh, PerspectiveCamera, Points, Scene, box } from '../src/index.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { fakeCanvas, fakeGL } from './fakes.js'
import { forgetModules } from '../src/webgl/context.js'

const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })

/** A renderer with its picking code loaded, and a frame of the scene. @param {Scene} scene */
async function ready(scene) {
  const { gl, drawLog } = fakeGL()
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
  renderer.setSize(640, 640)
  let loaded = 0
  renderer.onReady = () => loaded++
  let frame = renderer.render(scene, camera())
  // the first pick loads the picking code; the frame drawn once anything else lazy is in
  renderer.pick(frame, 320, 320)
  await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
  frame = renderer.render(scene, camera())
  // what one pick at (x, y) drew: the draws into the pick's 33 x 33 target
  const pickDraws = (/** @type {number} */ x, /** @type {number} */ y) => {
    const from = drawLog.length
    renderer.pick(frame, x, y)
    return drawLog.slice(from).filter((d) => d.viewport[2] === 33).length
  }
  return { renderer, frame, pickDraws }
}

describe('picking points', () => {
  it('shapes them as the picture does - sized by distance, round unless mapped, drawn as squares - from the same table', async () => {
    const { Texture } = await import('../src/index.js')
    const map = new Texture({ image: { data: new Uint8Array(4), width: 1, height: 1 } })
    const shaping = ['SIZE_ATTENUATION', 'MAP', 'SPRITES']
    for (const [material, sized] of /** @type {const} */ ([[{}, false], [{ sizeAttenuation: false }, false], [{ map }, false], [{ map, sizeAttenuation: false }, true]])) {
      // each renderer as the first on its page: its picking code arrives after it is first asked for
      forgetModules()
      const { gl, sources } = fakeGL()
      const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
      renderer.setSize(64, 64)
      const scene = new Scene()
      const positions = [0, 0, 0, 1, 0, 0]
      scene.add(new Points({ geometry: new Geometry(sized ? { positions, sizes: [1, 2] } : { positions }), material }))
      let loaded = 0
      renderer.onReady = () => loaded++
      let frame = renderer.render(scene, camera())
      renderer.pick(frame, 32, 32)
      await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
      frame = renderer.render(scene, camera())
      renderer.pick(frame, 32, 32)
      const definesOf = (/** @type {string} */ s) => shaping.filter((d) => new RegExp(`#define ${d}\\b`).test(s))
      const drawn = sources.filter((s) => s.includes('gl_PointSize') || s.includes('vPointIndex')).find((s) => !s.includes('PICK'))
      const picked = sources.find((s) => s.includes('#define PICK') && s.includes('#define POINTS'))
      expect(drawn && picked).toBeTruthy()
      expect(definesOf(/** @type {string} */ (picked))).toEqual(definesOf(/** @type {string} */ (drawn)))
    }
  })
})

/** A 5 x 5 grid of unit boxes across the view, the middle one at the origin. @param {Scene} scene */
const grid = (scene) => {
  const boxes = []
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) boxes.push(scene.add(new Mesh({ geometry: box(1), position: [i * 1.5, j * 1.5, 0] })))
  return boxes
}

describe('the pick pass', () => {
  it('draws only the meshes whose bounds reach the pointer', async () => {
    const scene = new Scene()
    grid(scene)
    const { renderer, frame, pickDraws } = await ready(scene)
    expect(frame.opaque.length).toBe(25)
    // the middle of the canvas: the middle box alone
    expect(pickDraws(320, 320)).toBe(1)
    // halfway to the next box: both their bounding spheres reach it (a unit box's is 0.87 round)
    expect(pickDraws(320 + 0.75 / 9.33 * 640, 320)).toBe(2)
    // off the grid's right edge, past every sphere: nothing to draw, and no draw at all
    expect(pickDraws(630, 320)).toBe(0)
    renderer.dispose(scene)
  })

  it('still draws points, instances, hooks without bounds and what asks not to be culled', async () => {
    const scene = new Scene()
    grid(scene)
    scene.add(new Points({ geometry: new Geometry({ positions: [3, 3, 0] }), material: { size: 40, sizeAttenuation: false } }))
    scene.add(new InstancedMesh({ geometry: box(0.5), instances: [{ position: [3, -3, 0] }] }))
    scene.add(new Mesh({ geometry: box(0.5), position: [-3, 3, 0], frustumCulled: false }))
    scene.add(new Mesh({ geometry: box(0.5), position: [-3, -3, 0], material: { shader: { vertex: 'position.y += 0.0;' } } }))
    // a hook that says how far it moves things is culled by that much more
    scene.add(new Mesh({ geometry: box(0.5), position: [3, 0, 0], material: { shader: { vertex: 'position.y += 0.0;', bounds: 0.1 } } }))
    const { renderer, pickDraws } = await ready(scene)
    // the middle box, the points, the instances, the unculled mesh, the hook without bounds
    expect(pickDraws(320, 320)).toBe(5)
    renderer.dispose(scene)
  })
})

describe('a pick that does not wait', () => {
  it('gives no answer while a shape\'s pick program compiles, and says when it has', async () => {
    const { gl, compiled } = fakeGL({ parallel: true })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(640, 640)
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(1) }))
    let ready = 0
    renderer.onReady = () => ready++
    let frame = renderer.render(scene, camera())
    renderer.pick(frame, 320, 320)
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    frame = renderer.render(scene, camera())
    // the picking code is here, its program for a mesh not yet: neither pick answers
    expect(renderer.pickAsync(frame, 320, 320)).toBeUndefined()
    expect(renderer.pick(frame, 320, 320)).toBeUndefined()
    const before = ready
    compiled.done = true
    await vi.waitFor(() => expect(ready).toBeGreaterThan(before))
    expect(renderer.pick(frame, 320, 320)).not.toBeUndefined()
  })

  it('reads back into new storage each time - one buffer, never written twice before it is read', async () => {
    const { gl } = fakeGL()
    /** @type {any[][]} */
    const calls = []
    const recording = new Proxy(gl, {
      get: (target, key) => {
        const value = target[key]
        return typeof value === 'function' ? (...args) => { calls.push([key, ...args]); return value.apply(target, args) } : value
      },
    })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(/** @type {any} */ (recording)) })
    renderer.setSize(640, 640)
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(1) }))
    let loaded = 0
    renderer.onReady = () => loaded++
    let frame = renderer.render(scene, camera())
    // the first pick loads the picking code
    renderer.pick(frame, 320, 320)
    await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
    frame = renderer.render(scene, camera())
    calls.length = 0
    for (let i = 0; i < 3; i++) await renderer.pickAsync(frame, 320, 320)
    const pack = gl.PIXEL_PACK_BUFFER
    // what happens to the read-back buffer, in order: new storage, written, read - three times over.
    // Written again with the storage it had, Chrome warns in the console at every pick
    const steps = calls.filter(([call, target]) => (call === 'bufferData' && target === pack) || call === 'readPixels' || (call === 'getBufferSubData' && target === pack)).map(([call]) => call)
    expect(steps).toEqual(Array(3).fill(['bufferData', 'readPixels', 'getBufferSubData']).flat())
    // the one buffer throughout, and nothing left bound for the next readPixels to land in
    const bound = calls.filter(([call, target]) => call === 'bindBuffer' && target === pack).map(([, , buffer]) => buffer)
    expect(new Set(bound.filter(Boolean)).size).toBe(1)
    expect(bound.at(-1)).toBeNull()
    // and a pick while one is out is refused, not started on the same buffer
    const first = renderer.pickAsync(frame, 320, 320)
    expect(renderer.pickAsync(frame, 320, 320)).toBeNull()
    await first
    renderer.dispose(scene)
  })
})
