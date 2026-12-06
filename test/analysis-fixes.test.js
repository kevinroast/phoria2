// Bugs found by the whole-framework static analysis (2026-12-06), each held to the case that showed it.
import { describe, expect, it, vi } from 'vitest'
import { DirectionalLight, Geometry, InstancedMesh, Lines, Material, Mesh, PerspectiveCamera, Points, Scene, Texture, View, box, create, sphere, torus } from '../src/index.js'
import { Emitter } from '../src/particles/index.js'
import { chart } from '../src/charts/index.js'
import { area, triangulate } from '../src/geometry/triangulate.js'
import { outline } from '../src/geometry/outline.js'
import { materialFrom } from '../src/gltf/materials.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { fakeCanvas, fakeGL, fakePage } from './fakes.js'

/** A fake context that keeps which capabilities are on, and logs them at every draw. */
function stateGL() {
  const fake = fakeGL()
  const caps = new Map()
  /** @type {{ call: string, args: any[], blend: boolean | undefined, cull: boolean | undefined, depth: boolean | undefined, frontFace: number | undefined }[]} */
  const draws = []
  let frontFace
  const gl = new Proxy(fake.gl, {
    get: (target, key) => {
      const v = target[key]
      if (typeof v !== 'function') return v
      return (/** @type {any[]} */ ...args) => {
        if (key === 'enable') caps.set(args[0], true)
        if (key === 'disable') caps.set(args[0], false)
        if (key === 'frontFace') frontFace = args[0]
        if (/^draw(Arrays|Elements)/.test(String(key))) draws.push({ call: String(key), args, blend: caps.get(target.BLEND), cull: caps.get(target.CULL_FACE), depth: caps.get(target.DEPTH_TEST), frontFace })
        return v.apply(target, args)
      }
    },
  })
  return { ...fake, gl, draws }
}

/** A renderer that has drawn the scene once, for a frame after its first to be watched. */
function drawn(/** @type {Scene} */ scene, /** @type {any} */ gl) {
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
  renderer.setSize(64, 64)
  const camera = new PerspectiveCamera({ position: [0, 2, 10], target: [0, 0, 0], aspect: 1 })
  renderer.render(scene, camera)
  return { renderer, camera }
}

describe('view', () => {
  it('follows a real resize by exactly the pixel ratio, as a tile going full screen at 2x', () => {
    const page = fakePage()
    const dpr = globalThis.devicePixelRatio
    globalThis.devicePixelRatio = 2
    try {
      const canvas = /** @type {any} */ (page.canvas())
      canvas.clientWidth = 720
      canvas.clientHeight = 450
      const view = new View({ canvas })
      expect(canvas.width).toBe(1440)
      // its CSS size, not its buffer, says how big it is
      canvas.clientWidth = 1440
      canvas.clientHeight = 900
      view.resize()
      expect([view.width, view.height, canvas.width, canvas.height]).toEqual([1440, 900, 2880, 1800])
      expect(canvas.style.width).toBeUndefined()
      view.dispose()
    } finally {
      globalThis.devicePixelRatio = dpr
      page.restore()
    }
  })
})

describe('a canvas let go of and taken up again', () => {
  /** A renderer that has drawn a shadowed scene with its passes loaded (waiting for them if it must). */
  async function shadowed(/** @type {any} */ canvas, /** @type {Scene} */ scene, wait = true) {
    const renderer = new WebGLRenderer({ canvas })
    renderer.setSize(32, 32)
    let ready = 0
    renderer.onReady = () => ready++
    const camera = new PerspectiveCamera({ position: [0, 2, 10], target: [0, 0, 0], aspect: 1 })
    renderer.render(scene, camera)
    if (wait) await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    renderer.render(scene, camera)
    return renderer
  }
  const scene = () => {
    const s = new Scene()
    s.add(new DirectionalLight({ direction: [0.3, -1, 0.2], castShadow: true }))
    s.add(new Mesh({ geometry: box(), castShadow: true }))
    return s
  }

  it("keeps what the first renderer made (a shadow map and more) for the next, rather than leaking it", async () => {
    const { gl, count } = fakeGL()
    const canvas = fakeCanvas(gl)
    const a = scene()
    const first = await shadowed(canvas, a)
    const textures = count('texture'), framebuffers = count('framebuffer')
    expect(textures).toBeGreaterThan(0)
    first.dispose(a)
    const b = scene()
    // the context taken up as it was: its passes already there
    const second = await shadowed(canvas, b, false)
    expect([count('texture'), count('framebuffer')]).toEqual([textures, framebuffers])
    second.dispose(b)
  })

  it("a renderer let go of twice doesn't lose the context of the one that took its canvas", async () => {
    vi.useFakeTimers()
    try {
      const { gl, lost } = fakeGL()
      const canvas = fakeCanvas(gl)
      const first = new WebGLRenderer({ canvas })
      first.dispose()
      const second = new WebGLRenderer({ canvas })
      first.dispose()
      vi.runAllTimers()
      expect(lost.count).toBe(0)
      second.dispose()
      vi.runAllTimers()
      expect(lost.count).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('renderer state', () => {
  it('blends everything see-through after double-sided glass, whose back faces are drawn first', () => {
    const s = stateGL()
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(), material: { color: 'gray' }, position: [0, 0, -3] }))
    scene.add(new Mesh({ geometry: sphere(), material: new Material({ transmission: 1, transparent: true, doubleSided: true }), position: [2, 0, 0] }))
    scene.add(new Mesh({ geometry: box(), material: { color: 'red', opacity: 0.5, transparent: true }, position: [-2, 0, 2] }))
    const { renderer, camera } = drawn(scene, s.gl)
    s.draws.length = 0
    renderer.render(scene, camera)
    // the last two mesh draws: the glass's front faces, then the half-opaque box - both blended
    const meshes = s.draws.filter((d) => d.call === 'drawElements')
    expect(meshes.slice(-2).map((d) => d.blend)).toEqual([true, true])
  })

  it('winds instances mirrored by their own scale as they are turned, apart from the rest', () => {
    const s = stateGL()
    const scene = new Scene()
    const mixed = new InstancedMesh({ geometry: box(), material: { color: 'gray' }, count: 3 })
    mixed.setInstance(0, { position: [-2, 0, 0] })
    mixed.setInstance(1, { position: [0, 0, 0], scale: [-1, 1, 1] })
    mixed.setInstance(2, { position: [2, 0, 0], scale: 0 })
    scene.add(mixed)
    const { renderer, camera } = drawn(scene, s.gl)
    const { CW, CCW } = s.gl
    const watch = () => {
      s.draws.length = 0
      renderer.render(scene, camera)
      return s.draws.filter((d) => d.call === 'drawElementsInstanced').map((d) => d.frontFace)
    }
    // some mirrored: two goes, each its own winding
    expect(watch()).toEqual([CCW, CW])
    expect(mixed.mirroring).toBe(2)
    // all mirrored, and under a mirrored node: the two turns undo each other
    mixed.setInstance(0, { position: [-2, 0, 0], scale: [1, -1, 1] })
    expect(watch()).toEqual([CW])
    mixed.scale.set(1, 1, -1)
    expect(watch()).toEqual([CCW])
    // none mirrored
    mixed.scale.set(1, 1, 1)
    mixed.setInstance(0, { position: [-2, 0, 0] })
    mixed.setInstance(1, { position: [0, 0, 0] })
    expect(watch()).toEqual([CCW])
  })
})

describe('copies', () => {
  it('clones and reloads an instanced mesh drawing fewer instances than it has room for, as a chart keeps', () => {
    const bars = new InstancedMesh({ geometry: box(), count: 2 })
    bars.setInstance(1, { position: [3, 0, 0], color: 'red' })
    bars.reserve(8)
    const copy = bars.clone()
    expect([copy.count, copy.instanceMatrices.length, copy.instanceMatrices[28]]).toEqual([2, 128, 3])
    const json = bars.toJSON()
    expect(json.instanceMatrices.length).toBe(32)
    const back = /** @type {InstancedMesh} */ (create(json))
    expect([back.count, back.instanceMatrices[28], back.instanceColors?.length]).toEqual([2, 3, 6])
  })

  it("an emitter's copy steps itself, not the original a second time", () => {
    const scene = new Scene()
    const sparks = scene.add(new Emitter({ rate: 10 }))
    const steps = vi.spyOn(sparks, 'step')
    scene.add(sparks.clone())
    scene.update(1 / 60, 0)
    expect(steps).toHaveBeenCalledTimes(1)
  })
})

describe('charts', () => {
  const linesOf = (/** @type {any} */ c) => c.marks.find((/** @type {any} */ m) => m.constructor.type === 'lines')
  const settle = (/** @type {Scene} */ scene) => { for (let k = 0; k < 120; k++) scene.update(1 / 60, k / 60) }

  it('draws a line coloured by a number as one line, its colour a ramp along it, and windows it as one', () => {
    const scene = new Scene()
    const data = [0, 1, 2, 3, 4].map((i) => ({ x: i, y: i % 2, heat: i * 10 }))
    const c = /** @type {any} */ (scene.add(chart({ mark: 'line', data, x: 'x', y: 'y', color: 'heat' })))
    settle(scene)
    const g = linesOf(c).geometry
    // four segments, two vertices each, the first blue-ish end apart from the last
    expect(g.drawnVertices).toBe(8)
    const first = Array.from(g.colors.slice(0, 3)), last = Array.from(g.colors.slice(7 * 3, 8 * 3))
    expect(first).not.toEqual(last)
    c.append([5, 6, 7].map((i) => ({ x: i, y: 0, heat: i * 10 })), { window: 4 })
    expect(c.data.map((/** @type {any} */ r) => r.x)).toEqual([4, 5, 6, 7])
  })

  it('leaves a row with a missing value out - of the domain and the marks - rather than at 0 or 1970', () => {
    const scene = new Scene()
    const data = [{ x: 1, y: 5 }, { x: 2, y: null }, { x: 3, y: 7 }, { x: null, y: 6 }]
    const line = /** @type {any} */ (scene.add(chart({ mark: 'line', data, x: 'x', y: 'y' })))
    settle(scene)
    expect(line.scales.y.domain[0]).toBeGreaterThan(0)
    expect(linesOf(line).geometry.drawnVertices).toBe(2)
    // a log axis
    expect(() => scene.add(chart({ mark: 'point', data, x: 'x', y: { field: 'y', scale: { type: 'log' } } }))).not.toThrow()
    // dates
    const days = [{ d: '2026-01-01', v: 1 }, { d: null, v: 2 }, { d: '2026-01-03', v: 3 }]
    const dated = /** @type {any} */ (scene.add(chart({ mark: 'line', data: days, x: 'd', y: 'v' })))
    expect(new Date(dated.scales.x.domain[0]).getUTCFullYear()).toBe(2026)
  })

  it("leaves out a row whose size or category can't be placed, rather than throwing", () => {
    const scene = new Scene()
    const sized = [{ x: 1, y: 1, s: 3 }, { x: 2, y: 2, s: null }]
    expect(() => { scene.add(chart({ mark: 'point', data: sized, x: 'x', y: 'y', size: 's' })); settle(scene) }).not.toThrow()
    const bars = [{ k: 'a', v: 1 }, { k: 'b', v: 2 }, { k: 'zz', v: 3 }]
    expect(() => { scene.add(chart({ mark: 'bar', data: bars, x: { field: 'k', scale: { domain: ['a', 'b'] } }, y: 'v' })); settle(scene) }).not.toThrow()
    const candles = [{ t: 1, o: 1, h: 3, l: 0, c: 2 }, { t: 2, o: 2, h: null, l: 1, c: 3 }]
    expect(() => { scene.add(chart({ mark: 'candle', data: candles, x: 't', open: 'o', high: 'h', low: 'l', close: 'c' })); settle(scene) }).not.toThrow()
  })

  it("keeps each series' colour as a window drops the rows that first showed them", () => {
    const scene = new Scene()
    const data = [{ x: 0, s: 'a', y: 1 }, { x: 1, s: 'b', y: 2 }, { x: 1, s: 'a', y: 3 }]
    const c = /** @type {any} */ (scene.add(chart({ mark: 'line', data, x: 'x', y: 'y', color: 's' })))
    settle(scene)
    const before = c.scales.color.domain.slice()
    c.append([{ x: 2, s: 'b', y: 1 }, { x: 2, s: 'a', y: 2 }], { window: { time: 1 } })
    settle(scene)
    expect(c.scales.color.domain).toEqual(before)
  })
})

describe('geometry', () => {
  it('fills an outline with holes stacked in a column, or a grid of them, exactly', () => {
    /** @param {[number, number][]} o @param {[number, number][][]} holes */
    const filled = (o, holes) => {
      const pts = [...o, ...holes.flat()], tris = triangulate(o, holes)
      let sum = 0, backwards = 0
      for (let i = 0; i < tris.length; i += 3) {
        const a = area([pts[tris[i]], pts[tris[i + 1]], pts[tris[i + 2]]]) / 2
        sum += Math.abs(a)
        if (a < -1e-9) backwards++
      }
      const expected = Math.abs(area(o)) / 2 - holes.reduce((s, h) => s + Math.abs(area(h)) / 2, 0)
      return { area: +sum.toFixed(6), expected: +expected.toFixed(6), backwards }
    }
    const column = filled(outline.rect({ width: 2, height: 12 }), [-4, -2, 0, 2, 4].map((y) => outline.circle({ radius: 0.4, segments: 16, center: [0, y] })))
    expect(column.area).toBe(column.expected)
    expect(column.backwards).toBe(0)
    const grid = filled(outline.rect({ width: 8, height: 8 }), Array.from({ length: 16 }, (_, i) => outline.circle({ radius: 0.5, segments: 4, center: [(i % 4) * 2 - 3, Math.floor(i / 4) * 2 - 3] })))
    expect(grid.area).toBe(grid.expected)
    expect(grid.backwards).toBe(0)
  })
})

describe('fragment hooks in the passes that draw only shapes', () => {
  it('give a hook the normal matrix in shadow maps, so what it discards by its normal is cut from the shadow too', async () => {
    const { gl, live } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(32, 32)
    let ready = 0
    renderer.onReady = () => ready++
    const scene = new Scene()
    scene.add(new DirectionalLight({ direction: [0.3, -1, 0.2], castShadow: true }))
    scene.add(new Mesh({ geometry: box(), castShadow: true, material: { shader: { fragment: 'if (normal.y > 0.5) discard;' } } }))
    const camera = new PerspectiveCamera({ position: [0, 2, 10], target: [0, 0, 0], aspect: 1 })
    renderer.render(scene, camera)
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    renderer.render(scene, camera)
    // every program drawing the hooked box that reads a normal matrix has been given one
    const hooked = [...live].filter((o) => o.kind === 'program' && o.uniforms.some((u) => u.name === 'uNormalMatrix') && o.shaders.some((sh) => sh.source.includes('normal.y > 0.5')))
    expect(hooked.length).toBeGreaterThan(1)
    for (const p of hooked) expect(Array.from(p.values.uNormalMatrix ?? [0]).some((v) => v !== 0)).toBe(true)
  })
})

describe('charts, batch 2', () => {
  const settle = (/** @type {Scene} */ scene) => { for (let k = 0; k < 120; k++) scene.update(1 / 60, k / 60) }
  const barsOf = (/** @type {any} */ c) => c.marks.find((/** @type {any} */ m) => m.constructor.type === 'instanced-mesh')

  it('places dates in bands by the day they name, against a domain of date strings, and a rule at one', () => {
    const scene = new Scene()
    const data = [{ m: '2026-01-01', v: 3 }, { m: '2026-02-01', v: 5 }, { m: '2026-03-01', v: 4 }]
    const c = /** @type {any} */ (scene.add(chart({ mark: 'bar', data, x: { field: 'm', scale: { domain: ['2026-03-01', '2026-02-01', '2026-01-01'] } }, y: 'v', rules: [{ x: '2026-02-01', label: 'launch' }] })))
    settle(scene)
    const bars = barsOf(c)
    expect(bars.count).toBe(3)
    // in the order given: March first, on the left
    const xs = Array.from({ length: 3 }, (_, i) => bars.instanceMatrices[i * 16 + 12])
    expect(xs[0]).toBeGreaterThan(xs[2])
    expect(c.scales.x('2026-02-01')).toBeCloseTo(c.scales.x(new Date('2026-02-01')))
    expect(Number.isNaN(c.scales.x('2026-02-01'))).toBe(false)
  })

  it('draws a network link of negative width as the thinnest, its flow as slow as none', () => {
    const scene = new Scene()
    const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const links = [{ source: 'a', target: 'b', w: -3, f: -5 }, { source: 'b', target: 'c', w: 4, f: 2 }]
    expect(() => {
      scene.add(chart({ mark: 'network', data: { nodes, links }, link: { width: 'w', flow: 'f' } }))
      settle(scene)
    }).not.toThrow()
  })

  it('filters a surface by leaving holes in its grid, rather than throwing', () => {
    const scene = new Scene()
    const data = []
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) data.push({ x, z, y: x + z })
    const c = /** @type {any} */ (scene.add(chart({ mark: 'surface', data, x: 'x', y: 'y', z: 'z' })))
    settle(scene)
    const mesh = c.marks.find((/** @type {any} */ m) => m.constructor.type === 'mesh')
    expect(mesh.geometry.indices.length).toBe(9 * 6)
    expect(() => { c.filter((/** @type {any} */ r) => !(r.x === 1 && r.z === 1)); settle(scene) }).not.toThrow()
    // the four cells round the point left out are open
    expect(mesh.geometry.indices.length).toBe(5 * 6)
    c.filter(null)
    settle(scene)
    expect(mesh.geometry.indices.length).toBe(9 * 6)
  })
})

describe('scene graph, batch 2', () => {
  it('takes a rotation as { x, y, z }, as its type allows', () => {
    const node = new Mesh({ geometry: box(), rotation: { x: 0, y: Math.PI / 2, z: 0 } })
    expect(node.rotation.y).toBeCloseTo(Math.PI / 2)
    node.rotation = { x: 0.1, y: 0, z: 0 }
    expect(node.rotation.x).toBeCloseTo(0.1)
    const many = new InstancedMesh({ geometry: box(), count: 1 })
    expect(() => many.setInstance(0, { rotation: { x: 0, y: 1, z: 0 } })).not.toThrow()
  })

  it('reads a turn near 90 degrees of pitch back as it was given', () => {
    const node = new Mesh({ geometry: box() })
    node.quaternion.setFromEuler(0.3, Math.PI / 2 - 1e-4, 0.2)
    const back = new Mesh({ geometry: box(), rotation: [node.rotation.x, node.rotation.y, node.rotation.z] })
    for (let k = 0; k < 4; k++) expect(Math.abs(back.quaternion[k] - node.quaternion[k])).toBeLessThan(1e-5)
  })

  it('clones a node whose userData holds a function or an element, sharing those', () => {
    const fn = () => 1
    const node = new Mesh({ geometry: box(), userData: { fn, n: 2 } })
    const copy = node.clone()
    expect(copy.userData.fn).toBe(fn)
    expect(copy.userData).not.toBe(node.userData)
    // plain data is still copied deeply
    const plain = new Mesh({ geometry: box(), userData: { list: [1, 2] } })
    expect(plain.clone().userData.list).not.toBe(plain.userData.list)
  })
})

describe('renderer, batch 2', () => {
  it("draws as many sprite points as drawCount says, when it changes without a new version", () => {
    const s = stateGL()
    const scene = new Scene()
    const geometry = new Geometry({ positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0], sizes: [1, 1, 1, 1] })
    scene.add(new Points({ geometry, material: { size: 4 } }))
    const { renderer, camera } = drawn(scene, s.gl)
    const sprites = () => {
      s.draws.length = 0
      renderer.render(scene, camera)
      return s.draws.filter((d) => d.call === 'drawArraysInstanced').map((d) => d.args[3])
    }
    expect(sprites()).toEqual([4])
    geometry.drawCount = 2
    expect(sprites()).toEqual([2])
  })

  it('picks a line drawn over everything (depthTest: false) without testing its depth', async () => {
    const s = stateGL()
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(2) }))
    scene.add(new Lines({ geometry: new Geometry({ positions: [-1, 0, 3, 1, 0, 3] }), material: { depthTest: false } }))
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(s.gl) })
    renderer.setSize(64, 64)
    let loaded = 0
    renderer.onReady = () => loaded++
    const camera = new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
    let frame = renderer.render(scene, camera)
    renderer.pick(frame, 32, 32)
    await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
    frame = renderer.render(scene, camera)
    s.draws.length = 0
    renderer.pick(frame, 32, 32)
    // the mesh depth-tested, the line not
    expect(s.draws.map((d) => [d.call, d.depth])).toEqual([['drawElements', true], ['drawArraysInstanced', false]])
  })

  it('forgets what texture units held between frames, as an app may bind its own between them', () => {
    const s = stateGL()
    const scene = new Scene()
    const map = new Texture({ image: { data: new Uint8Array([255, 0, 0, 255]), width: 1, height: 1 } })
    scene.add(new Mesh({ geometry: box(), material: { map } }))
    const { renderer, camera } = drawn(scene, s.gl)
    let binds = 0
    const bind = s.gl.bindTexture
    s.gl.bindTexture = (/** @type {any[]} */ ...args) => { binds++; return bind(...args) }
    renderer.render(scene, camera)
    expect(binds).toBeGreaterThan(0)
  })
})

describe('glass, batch 2', () => {
  it("takes mirrored glass's own depth from its front faces, culled and wound as the picture draws it", async () => {
    const s = stateGL()
    const scene = new Scene()
    // everything mirrored: every culled draw of a mesh is wound clockwise
    scene.add(new Mesh({ geometry: box(), material: { color: 'gray' }, position: [0, 0, -3], scale: [-1, 1, 1] }))
    // a torus: not one surface at each pixel, so it takes its own depth first
    scene.add(new Mesh({ geometry: torus(), material: new Material({ transmission: 1, transparent: true }), scale: [-1, 1, 1] }))
    const { renderer, camera } = drawn(scene, s.gl)
    let ready = 0
    renderer.onReady = () => ready++
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    renderer.render(scene, camera)
    s.draws.length = 0
    renderer.render(scene, camera)
    const meshes = s.draws.filter((d) => d.call === 'drawElements')
    expect(meshes.length).toBeGreaterThan(2)
    for (const d of meshes) expect([d.cull, d.frontFace]).toEqual([true, s.gl.CW])
  })
})

describe('view, batch 2', () => {
  /** A page and a view on it looking down -z at the origin from 10 away; run(fn) and the page goes after. */
  async function withView(/** @type {(v: { view: View, canvas: any, frame: () => void }) => any} */ fn, options = {}) {
    const page = fakePage()
    let clock = 0
    try {
      const view = new View({ canvas: page.canvas(), camera: { position: [0, 0, 10], target: [0, 0, 0] }, ...options })
      try {
        await fn({ view, canvas: /** @type {any} */ (view.canvas), frame: () => page.frame((clock += 16)) })
      } finally {
        view.dispose()
      }
    } finally {
      await new Promise((r) => setTimeout(r, 20))
      page.restore()
    }
  }

  it('lets go of what is hovered, and the hand over it, once nothing needs the hover', () => withView(({ view, canvas, frame }) => {
    const thing = view.scene.add(new Mesh({ geometry: box(1) }))
    const off = view.on('click', () => {})
    frame()
    canvas.dispatch('pointermove', { clientX: 150, clientY: 75 })
    frame()
    frame()
    expect(view.hovered?.node).toBe(thing)
    expect(canvas.style.cursor).toBe('pointer')
    off()
    frame()
    frame()
    expect(view.hovered).toBeNull()
    expect(canvas.style.cursor).toBe('')
  }))

  it("rejects a picture asked for before dispose(), rather than drawing a disposed view's scene", () => withView(async ({ view }) => {
    view.scene.add(new Mesh({ geometry: box(1) }))
    const image = view.toImage()
    view.dispose()
    await expect(image).rejects.toThrow(/disposed/)
  }))

  it('stops a fling when frame() places the camera, rather than turning away from it', () => withView(({ view, canvas, frame }) => {
    view.scene.add(new Mesh({ geometry: box(1) }))
    frame()
    // a quick drag across, let go of while moving
    const at = (/** @type {number} */ x) => ({ clientX: x, clientY: 75, pointerId: 1, button: 0, buttons: 1, pointerType: 'mouse' })
    canvas.dispatch('pointerdown', at(100))
    for (const x of [120, 140, 160, 180]) canvas.dispatch('pointermove', at(x))
    canvas.dispatch('pointerup', at(180))
    view.frame()
    const placed = Array.from(view.camera.position)
    for (let k = 0; k < 10; k++) frame()
    expect(Array.from(view.camera.position).map((v, k) => Math.abs(v - placed[k]) < 1e-6)).toEqual([true, true, true])
  }, { orbit: true }))
})

describe('glTF materials', () => {
  const tex = () => new Texture({ image: { data: new Uint8Array(4), width: 1, height: 1 } })

  it("doesn't make an emissive map glow white when no emissiveFactor is given (it is black by default)", () => {
    const m = materialFrom({ emissiveTexture: { index: 0 } }, 0, tex)
    expect(m.emissiveMap).toBeTruthy()
    expect([m.emissive.r, m.emissive.g, m.emissive.b]).toEqual([0, 0, 0])
  })

  it("cuts a MASK material out by its base colour's alpha - the factor's as well as the map's", () => {
    const m = materialFrom({ alphaMode: 'MASK', alphaCutoff: 0.5, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.8], baseColorTexture: { index: 0 } } }, 0, tex)
    // a map alpha of 0.6 is 0.48 in all: cut away
    expect(m.alphaTest).toBeCloseTo(0.625)
    expect(m.transparent).toBe(false)
    const gone = materialFrom({ alphaMode: 'MASK', alphaCutoff: 0.5, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.3] } }, 0, tex)
    expect(gone.opacity).toBe(0)
  })
})
