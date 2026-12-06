// Bugs found by the whole-framework static analysis (2026-12-06), each held to the case that showed it.
import { describe, expect, it, vi } from 'vitest'
import { DirectionalLight, Geometry, Group, InstancedMesh, curve, Lines, Mat4, Material, Mesh, PerspectiveCamera, Points, Raycaster, Scene, Texture, Vec3, View, box, create, sphere, torus } from '../src/index.js'
import { Emitter } from '../src/particles/index.js'
import { chart } from '../src/charts/index.js'
import { Timeline, face } from '../src/motion/index.js'
import { Animation } from '../src/gltf/Animation.js'
import { History } from '../src/edit/index.js'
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

  it("give a hook the picture's base - colour, vertex colours, opacity - so what it discards by colour is cut too", async () => {
    const { gl, live } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(32, 32)
    let ready = 0
    renderer.onReady = () => ready++
    const scene = new Scene()
    scene.add(new DirectionalLight({ direction: [0.3, -1, 0.2], castShadow: true }))
    const g = box()
    g.colors = new Float32Array(g.vertexCount * 3).fill(0.5)
    scene.add(new Mesh({ geometry: g, castShadow: true, material: { color: '#ff0000', opacity: 0.5, vertexColors: true, shader: { fragment: 'if (base.r < 0.2) discard;' } } }))
    const camera = new PerspectiveCamera({ position: [0, 2, 10], target: [0, 0, 0], aspect: 1 })
    renderer.render(scene, camera)
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    renderer.render(scene, camera)
    const programs = [...live].filter((o) => o.kind === 'program' && o.shaders.some((sh) => sh.source.includes('base.r < 0.2')))
    // the shape passes' programs: no lighting, and the vertex colours read
    const shapes = programs.filter((p) => !p.uniforms.some((u) => u.name === 'uRoughness'))
    expect(shapes.length).toBeGreaterThan(0)
    for (const p of shapes) {
      expect(p.shaders.some((sh) => sh.source.includes('#define VERTEX_COLORS'))).toBe(true)
      expect(Array.from(p.values.uColor ?? [0])).toEqual([1, 0, 0])
      expect(p.values.uOpacity).toBe(0.5)
    }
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

describe('normal maps, batch 3', () => {
  it("reads a flipped normal map's green the other way up, as its upload turned it", async () => {
    const { normalScale } = await import('../src/material/features.js')
    const tex = (flipY) => new Texture({ image: { data: new Uint8Array(4), width: 1, height: 1 }, flipY })
    expect(Array.from(normalScale(tex(false), 0.5))).toEqual([0.5, 0.5])
    expect(Array.from(normalScale(tex(true), 0.5))).toEqual([0.5, -0.5])
  })
})

describe('view, batch 3', () => {
  it('fits a view looking nearly straight down along the axes the camera will have', async () => {
    const { fitPoints } = await import('../src/presets.js')
    // long along x, narrow along z; looking down, a hair off vertical (as the orbit's pitch limit leaves
    // it): the camera keeps world up, so x runs up the screen
    const points = [[-10, 0, -1], [10, 0, -1], [-10, 0, 1], [10, 0, 1]]
    const d = Math.hypot(0.005, 1)
    const fit = fitPoints(points, [0.005 / d, 1 / d, 0], { aspect: 2 })
    expect(fit.size).toBeCloseTo(20, 1)
  })
})

describe('view settings, batch 3', () => {
  it('draws again when renderMode or autoLight changes on an idle view', async () => {
    const page = fakePage()
    let clock = 0
    const frame = () => page.frame((clock += 16))
    try {
      const view = new View({ canvas: page.canvas(), renderMode: 'manual', camera: { position: [0, 0, 10], target: [0, 0, 0] } })
      view.scene.add(new Mesh({ geometry: box(1) }))
      for (let k = 0; k < 4; k++) frame()
      expect(page.pending).toBe(0)
      let drawn = 0
      const render = view.render.bind(view)
      view.render = () => { drawn++; return render() }
      view.renderMode = 'auto'
      frame()
      expect(drawn).toBe(1)
      // auto now: a change is seen without asking
      view.scene.children[0].position.x = 1
      frame()
      expect(drawn).toBe(2)
      view.autoLight = false
      frame()
      expect(drawn).toBe(3)
      view.dispose()
    } finally {
      await new Promise((r) => setTimeout(r, 20))
      page.restore()
    }
  })
})

describe('view extras, batch 3', () => {
  it("gives each instance's box with its index, so a hidden one before it doesn't shift the rest", () => {
    const many = new InstancedMesh({ geometry: box(1), count: 3 })
    many.setInstance(0, { position: [0, 0, 0], scale: 0 })
    many.setInstance(1, { position: [5, 0, 0] })
    many.setInstance(2, { position: [10, 0, 0] })
    many.updateWorld()
    /** @type {[number, number][]} */
    const seen = []
    many.eachInstanceBox((x0, _y0, _z0, x1, _y1, _z1, index) => seen.push([index, (x0 + x1) / 2]))
    expect(seen).toEqual([[1, 5], [2, 10]])
  })

  it("leaves the canvas's attributes as they were after a view with a description and the keyboard goes", async () => {
    const page = fakePage()
    try {
      const canvas = /** @type {any} */ (page.canvas())
      const view = new View({ canvas, keyboard: true, description: 'Sales by region' })
      await import('../src/keyboard.js')
      await new Promise((r) => setTimeout(r, 0))
      expect(canvas.getAttribute('role')).toBe('application')
      expect(canvas.getAttribute('aria-label')).toBe('Sales by region')
      view.dispose()
      expect([canvas.getAttribute('role'), canvas.getAttribute('aria-label')]).toEqual([null, null])
    } finally {
      await new Promise((r) => setTimeout(r, 20))
      page.restore()
    }
  })
})

describe('scene graph, batch 3', () => {
  /** Where a node's -Z points in the world. @param {any} n */
  const facing = (n) => { n.updateWorld(); const m = n.worldMatrix; return new Vec3(-m[8], -m[9], -m[10]).normalize() }

  it('looks at a target under a mirrored, or unevenly scaled and turned, parent', () => {
    for (const parent of [new Group({ scale: [-1, 1, 1] }), new Group({ scale: [1, 3, 1], rotation: [0.4, 0.7, 0] })]) {
      const eye = parent.add(new Group({ position: [1, 0.5, 2] }))
      eye.updateWorld()
      const target = new Vec3(4, -2, -3)
      eye.lookAt(target)
      const want = target.clone().sub(eye.worldPosition).normalize()
      expect(facing(eye).dot(want)).toBeCloseTo(1, 5)
    }
  })

  it('gives a world turn and scale that make the world matrix again under a mirroring parent', () => {
    const parent = new Group({ scale: [-1, 1, 1] })
    const child = parent.add(new Group({ rotation: [0.3, 0.5, 0.1], scale: 2 }))
    child.updateWorld()
    const m = new Mat4().compose(child.worldPosition, child.worldQuaternion, child.worldScale)
    for (let k = 0; k < 16; k++) expect(m[k]).toBeCloseTo(child.worldMatrix[k], 5)
  })
})

describe('raycasting, batch 3', () => {
  it("finds a mesh's further face when its nearest is before near", () => {
    const scene = new Scene()
    // scaled, so near and far are taken into the mesh's own units
    scene.add(new Mesh({ geometry: box(1), material: { doubleSided: true }, scale: 2 }))
    scene.updateWorldTree()
    const r = new Raycaster()
    r.ray.origin.set(0, 0, 10)
    r.ray.direction.set(0, 0, -1)
    expect(r.intersect([scene])[0].distance).toBeCloseTo(9)
    r.near = 10
    expect(r.intersect([scene])[0]?.distance).toBeCloseTo(11)
    r.near = 0
    r.far = 8
    expect(r.intersect([scene])).toEqual([])
  })
})

describe('descriptions, batch 3', () => {
  it("keeps a still node's own matrix through toJSON and create()", () => {
    const node = new Group({ matrixAutoUpdate: false })
    node.matrix.set([2, 0, 0, 0, 0, 1, 0.5, 0, 0, 0, 1, 0, 3, 4, 5, 1])
    const back = /** @type {Group} */ (create(JSON.parse(JSON.stringify(node.toJSON()))))
    expect(Array.from(back.matrix)).toEqual(Array.from(node.matrix))
    // and one put somewhere, still, sits there - not at the origin
    const put = new Group({ position: [1, 2, 3], matrixAutoUpdate: false })
    expect(Array.from(put.matrix.slice(12, 15))).toEqual([1, 2, 3])
  })

  it('writes a camera with no far plane as JSON can, and reads it back', () => {
    const camera = new PerspectiveCamera({ far: Infinity })
    const back = /** @type {PerspectiveCamera} */ (create(JSON.parse(JSON.stringify(camera.toJSON()))))
    expect(back.far).toBe(Infinity)
  })
})

describe('geometry, batch 3', () => {
  it("closes a tube round a loop that isn't flat without a twist at the seam", () => {
    // a trefoil-like knot: its frame comes round rolled over 100 degrees
    const loop = curve(Array.from({ length: 12 }, (_, i) => { const t = i / 12 * Math.PI * 2; return [Math.sin(t) + 2 * Math.sin(2 * t), Math.cos(t) - 2 * Math.cos(2 * t), -Math.sin(3 * t)] }), { closed: true })
    const sides = 6, segments = 64
    const g = loop.tube({ radius: 0.2, sides, segments })
    const p = g.positions
    /** ring i's centre, and its first vertex from it */
    const ring = (/** @type {number} */ i) => {
      const c = [0, 0, 0]
      for (let s = 0; s < sides; s++) for (let k = 0; k < 3; k++) c[k] += p[(i * sides + s) * 3 + k] / sides
      return new Vec3(p[i * sides * 3] - c[0], p[i * sides * 3 + 1] - c[1], p[i * sides * 3 + 2] - c[2]).normalize()
    }
    // the turn from one ring's first vertex to the next's: as small at the seam as anywhere
    const turns = Array.from({ length: segments }, (_, i) => Math.acos(Math.min(1, ring(i).dot(ring((i + 1) % segments)))))
    const seam = turns[segments - 1], elsewhere = Math.max(...turns.slice(0, -1))
    expect(seam).toBeLessThan(elsewhere * 1.5 + 0.01)
  })

  it('says so when a curve is given a tension outside 0-1, or a tube a radius of 0 or less', () => {
    expect(() => curve([[0, 0, 0], [1, 1, 0], [2, 0, 0]], { tension: 3 })).toThrow(/tension/)
    expect(() => curve([[0, 0, 0], [1, 0, 0]]).tube({ radius: -0.1 })).toThrow(/radius/)
  })
})

describe('materials and geometry, batch 3', () => {
  it("keeps a colour map sRGB when the same texture is a data map elsewhere, in either order", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const a = new Texture({ image: { data: new Uint8Array(4), width: 1, height: 1 } })
      new Material({ map: a })
      new Material({ bumpMap: a })
      expect(a.colorSpace).toBe('srgb')
      const b = new Texture({ image: { data: new Uint8Array(4), width: 1, height: 1 } })
      new Material({ bumpMap: b })
      expect(b.colorSpace).toBe('linear')
      new Material({ map: b })
      expect(b.colorSpace).toBe('srgb')
      // a data map alone is switched as before
      const c = new Texture({ image: { data: new Uint8Array(4), width: 1, height: 1 } })
      new Material({ normalMap: c })
      expect(c.colorSpace).toBe('linear')
    } finally {
      warn.mockRestore()
    }
  })

  it("lets a copy's worked-out normals follow its own edits, and leaves them out of JSON", () => {
    const g = new Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] })
    expect(g.normals[2]).toBeCloseTo(1)
    const copy = g.clone()
    // turn the copy's triangle round: its normal turns with it
    copy.positions.set([0, 0, 0, 0, 1, 0, 1, 0, 0])
    copy.needsUpdate()
    expect(copy.normals[2]).toBeCloseTo(-1)
    expect(g.toJSON().normals).toBeUndefined()
  })
})

describe('charts, batch 3', () => {
  const settle = (/** @type {Scene} */ scene) => { for (let k = 0; k < 120; k++) scene.update(1 / 60, k / 60) }

  it('labels a time axis by its ticks: midnight with its date over more than a day', async () => {
    const { scaleTime } = await import('../src/charts/scales.js')
    const s = scaleTime({ domain: ['2026-03-01T00:00', '2026-03-03T00:00'] })
    const labels = s.ticks().map(s.format)
    expect(labels.filter((l) => /\d{2}:\d{2}/.test(l)).length).toBeLessThan(labels.length)
    expect(labels[0]).not.toMatch(/\d{2}:\d{2}/)
  })

  it("stacks an area on the line below as drawn, where that series has no point", () => {
    const scene = new Scene()
    // b has no point at x 1: a's top there sits on b's line between 0 and 2, not on nothing
    const data = [{ x: 0, s: 'b', y: 2 }, { x: 2, s: 'b', y: 2 }, { x: 0, s: 'a', y: 1 }, { x: 1, s: 'a', y: 1 }, { x: 2, s: 'a', y: 1 }]
    const c = /** @type {any} */ (scene.add(chart({ mark: 'area', data, x: 'x', y: 'y', color: 's', stack: true, transition: false })))
    settle(scene)
    const dots = c.marks.find((/** @type {any} */ m) => m.constructor.type === 'points')
    const tops = dots.data.map((/** @type {any} */ r, /** @type {number} */ i) => [r.s, r.x, +c.scales.y.invert(dots.geometry.positions[i * 3 + 1]).toFixed(3)])
    const a = tops.filter((/** @type {any[]} */ t) => t[0] === 'a').map((/** @type {any[]} */ t) => t[2])
    expect(a).toEqual([3, 3, 3])
  })
})

describe('ticks, batch 3', () => {
  it("labels zero '0', never '-0', and gives a narrow log axis ticks", async () => {
    const { scaleLinear, scaleLog } = await import('../src/charts/scales.js')
    const lin = scaleLinear({ domain: [-0.3, 0.3], nice: true })
    expect(lin.ticks().map(lin.format)).not.toContain('-0')
    expect(scaleLog({ domain: [3, 4] }).ticks().length).toBeGreaterThan(2)
    expect(scaleLog({ domain: [300, 450] }).ticks().length).toBeGreaterThan(2)
  })
})

describe('particles, batch 3', () => {
  it('gives each new burst colour its own palette once all 255 are in use', () => {
    const e = new Emitter({ rate: 0, lifetime: 10, max: 400 })
    const hex = (k) => '#' + (k * 101).toString(16).padStart(6, '0')
    for (let k = 1; k <= 260; k++) e.burst(1, { color: hex(k) })
    e.step(0.1)
    const c = e.geometry.colors, at = (i) => Array.from(c.subarray(i * 3, i * 3 + 3)).join()
    // the last few bursts each keep their own colour, rather than all sharing palette 1
    const last = [255, 256, 257, 258, 259].map(at)
    expect(new Set(last).size).toBe(5)
  })
})

describe('motion, batch 3', () => {
  it("keeps face()'s default up in the parent's space, as the direction is", () => {
    // the parent turned a quarter about z: its +Y is the world's -X
    const parent = new Group({ rotation: [0, 0, Math.PI / 2] })
    const node = new Group()
    parent.add(node)
    face(node, [0, 0, -1])
    const up = new Vec3(0, 1, 0).applyQuaternion(node.quaternion).toArray().map((v) => Math.round(v * 1e6) / 1e6 + 0)
    expect(up).toEqual([0, 1, 0])
  })
})

describe('animation, batch 3', () => {
  it('keeps playing a clip played again while it fades out to stop', () => {
    const node = new Group()
    const clip = new Animation('Rise', [{ node, path: 'position', weights: null, times: new Float32Array([0, 2]), values: new Float32Array([0, 0, 0, 0, 2, 0]), interpolation: 'LINEAR' }])
    clip.play()
    clip.fadeTo(0, 1, true)
    clip.step(0.5)
    clip.play()
    clip.step(1)
    expect(clip.playing).toBe(true)
    expect(clip.weight).toBe(1)
  })
})

describe('timelines, batch 3', () => {
  it('stops at the start when playing backwards, or loops round', () => {
    const seen = []
    const story = new Timeline({ speed: -1 }).add(2, (t) => seen.push(t))
    story.seek(1).play()
    story.update(5)
    expect(story.time).toBe(0)
    expect(story.playing).toBe(false)
    // played again from the start it would run backwards from: from the end
    story.play()
    story.update(0.5)
    expect(story.time).toBe(1.5)

    const round = new Timeline({ speed: -1, loop: true }).add(2, () => {})
    round.seek(0.5).play()
    round.update(1)
    expect(round.time).toBeCloseTo(1.5)
    expect(round.playing).toBe(true)
  })
})

describe('picking fragment hooks, last batch', () => {
  it("picks a mesh with a fragment hook on the GPU however small the scene - the CPU can't see its discards", () => {
    const page = fakePage()
    try {
      const view = new View({ canvas: page.canvas(), camera: { position: [0, 0, 10], target: [0, 0, 0] } })
      view.scene.add(new Mesh({ geometry: box(2), material: { shader: { fragment: 'if (vUv.x > 0.5) discard;' } } }))
      view.render()
      const gpu = vi.spyOn(view.renderer, 'pick')
      view.pick(150, 75)
      expect(gpu).toHaveBeenCalled()
      view.dispose()
    } finally {
      page.restore()
    }
  })
})

describe('texture wrap, last batch', () => {
  it('wraps each direction its own way - as a glTF sampler can - and keeps it through JSON', () => {
    const image = { data: new Uint8Array(16).fill(255), width: 2, height: 2 }
    const t = new Texture({ image, wrap: ['repeat', 'clamp'] })
    expect(t.wrap).toEqual(['repeat', 'clamp'])
    expect(new Texture({ image, wrap: ['mirror', 'mirror'] }).wrap).toBe('mirror')
    expect(() => new Texture({ image, wrap: ['repeat'] })).toThrow("'wrap'")
    expect(new Texture({ url: 'a.png', wrap: ['clamp', 'repeat'] }).toJSON()).toEqual({ url: 'a.png', wrap: ['clamp', 'repeat'] })

    const fake = fakeGL()
    /** @type {[number, number][]} */
    const set = []
    const gl = new Proxy(fake.gl, {
      get: (target, key) => {
        const v = target[key]
        if (typeof v !== 'function') return v
        return (/** @type {any[]} */ ...args) => {
          if (key === 'texParameteri' && (args[1] === target.TEXTURE_WRAP_S || args[1] === target.TEXTURE_WRAP_T)) set.push([args[1], args[2]])
          return v.apply(target, args)
        }
      },
    })
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(), material: { map: t, unlit: true } }))
    drawn(scene, gl)
    expect(set).toContainEqual([fake.gl.TEXTURE_WRAP_S, fake.gl.REPEAT])
    expect(set).toContainEqual([fake.gl.TEXTURE_WRAP_T, fake.gl.CLAMP_TO_EDGE])
  })
})

describe('history, last batch', () => {
  it('drops the oldest steps at once when its limit is made smaller', () => {
    const history = new History()
    for (let i = 0; i < 10; i++) history.push({ label: `step ${i}`, undo: () => {}, redo: () => {} })
    history.limit = 3
    expect(history.undoCount).toBe(3)
    history.push({ label: 'step 10', undo: () => {}, redo: () => {} })
    expect(history.undoCount).toBe(3)
    expect(() => { history.limit = 0 }).toThrow("'limit'")
  })
})
