// Reflection probes: the scene as seen from a point, in place of the scene's environment for what is
// lit near it - its options; which draws a frame gives it; its picture taken before the frame that
// uses it, six ways, without what it leaves out and without probes; when it is due; and the lit
// shader's variant and uniforms.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DirectionalLight, Mesh, PerspectiveCamera, ReflectionProbe, Scene, box, create, sphere } from '../src/index.js'
import { collect } from '../src/frame.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { fakeCanvas, fakeGL } from './fakes.js'

afterEach(() => vi.restoreAllMocks())
const camera = () => new PerspectiveCamera({ position: [0, 2, 10], target: [0, 0, 0], aspect: 1 })
const definesOf = (/** @type {any} */ program) => program.shaders.flatMap((/** @type {any} */ sh) => [...sh.source.matchAll(/#define (\w+)/g)].map((m) => m[1]))

/** A shiny ball between a box and a sign that isn't lit, with a light. */
function room(probe = {}) {
  const scene = new Scene()
  scene.add(new DirectionalLight({ direction: [0, -1, 0] }))
  const ball = scene.add(new Mesh({ name: 'ball', geometry: sphere(0.5), material: { metalness: 1, roughness: 0.1 } }))
  const crate = scene.add(new Mesh({ name: 'crate', geometry: box(1), position: [3, 0, 0] }))
  const sign = scene.add(new Mesh({ name: 'sign', geometry: box(0.5), position: [-3, 0, 0], material: { unlit: true } }))
  const p = scene.add(new ReflectionProbe({ exclude: ball, ...probe }))
  scene.updateWorldTree()
  return { scene, ball, crate, sign, probe: p }
}

/** A renderer whose passes have loaded, on a fake context - one that can draw to float textures, unless told not. */
async function rendering(float = true) {
  const { gl: plain, drawLog } = fakeGL()
  const gl = new Proxy(plain, { get: (t, k) => (k === 'getExtension' && float ? (/** @type {string} */ n) => (n === 'EXT_color_buffer_float' ? {} : t.getExtension(n)) : t[k]) })
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
  renderer.setSize(40, 30)
  let ready = 0
  renderer.onReady = () => ready++
  // a frame with a probe asks for the passes, which take its picture
  renderer.render(room().scene, camera())
  await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
  drawLog.length = 0
  return { renderer, drawLog }
}

describe('ReflectionProbe', () => {
  it('is a node with a box, a resolution and when it is taken - its options checked', () => {
    const scene = new Scene()
    const a = scene.add(new Mesh({ geometry: box(1) }))
    const p = new ReflectionProbe({ position: [0, 1, 0], bounds: { min: [-4, 0, -3], max: [4, 3, 3] }, resolution: 128, update: 4, intensity: 0.5, exclude: a, serves: [a] })
    expect([p.resolution, p.update, p.intensity, p.near, p.far]).toEqual([128, 4, 0.5, 0.05, 1000])
    expect([p.bounds?.min.toArray(), p.bounds?.max.toArray()]).toEqual([[-4, 0, -3], [4, 3, 3]])
    expect([p.exclude, p.serves]).toEqual([[a], [a]])
    expect(new ReflectionProbe().bounds).toBeNull()
    expect(new ReflectionProbe().serves).toBeNull()
    expect(() => new ReflectionProbe({ resolution: 300 })).toThrow("'resolution' must be one of 32, 64, 128, 256, 512, 1024")
    expect(() => new ReflectionProbe({ bounds: /** @type {any} */ (4) })).toThrow("'bounds' is a box")
    expect(() => new ReflectionProbe({ bounds: { min: [0, 0, 0], max: [1, 0, 1] } })).toThrow("'bounds' must have some size each way")
    expect(() => new ReflectionProbe({ update: 0 })).toThrow("'update' as a number")
    expect(() => new ReflectionProbe({ update: /** @type {any} */ ('always') })).toThrow('update')
    expect(() => new ReflectionProbe({ near: 2, far: 1 })).toThrow("'far' (1) must be beyond 'near' (2)")
    expect(() => new ReflectionProbe({ intensity: -1 })).toThrow("'intensity'")
    expect(() => new ReflectionProbe({ exclude: /** @type {any} */ ('ball') })).toThrow("'exclude' takes a node")
    expect(() => new ReflectionProbe(/** @type {any} */ ({ size: 4 }))).toThrow("use 'bounds'")
    expect(() => new ReflectionProbe(/** @type {any} */ ({ only: a }))).toThrow("use 'serves'")
  })

  it('is taken again after needsUpdate(), and at a new resolution', () => {
    const p = new ReflectionProbe()
    const v = p.version
    p.needsUpdate()
    expect(p.version).toBe(v + 1)
    p.resolution = 256
    expect(p.version).toBe(v + 1)
    p.resolution = 64
    expect(p.version).toBe(v + 2)
  })

  it('is written as JSON, and made from it - but for the nodes it names', () => {
    const p = new ReflectionProbe({ position: [0, 1, 0], bounds: { min: [-1, 0, -1], max: [1, 2, 1] }, resolution: 64, update: 'frame', exclude: new Mesh({ geometry: box(1) }) })
    const json = /** @type {any} */ (p.toJSON())
    expect(json).toMatchObject({ type: 'reflection-probe', position: [0, 1, 0], bounds: { min: [-1, 0, -1], max: [1, 2, 1] }, resolution: 64, update: 'frame' })
    expect('exclude' in json).toBe(false)
    const again = /** @type {ReflectionProbe} */ (create(json))
    expect(again).toBeInstanceOf(ReflectionProbe)
    expect([again.resolution, again.update, again.bounds?.max.toArray()]).toEqual([64, 'frame', [1, 2, 1]])
    expect(/** @type {any} */ (new ReflectionProbe().toJSON()).resolution).toBeUndefined()
  })
})

describe('a frame with probes', () => {
  const probeOf = (/** @type {any} */ frame, /** @type {any} */ node) => [...frame.opaque, ...frame.transparent].find((i) => i.node === node)?.probe?.probe ?? null

  it('gives what is lit its probe - not what is unlit, and nothing where there are none', () => {
    const { scene, ball, crate, sign, probe } = room()
    const frame = collect(scene, camera())
    expect(frame.probes?.map((p) => p.probe)).toEqual([probe])
    expect([probeOf(frame, ball), probeOf(frame, crate), probeOf(frame, sign)]).toEqual([probe, probe, null])
    scene.remove(probe)
    const plain = collect(scene, camera())
    expect(plain.probes).toBeUndefined()
    expect(probeOf(plain, ball)).toBeNull()
  })

  it('with bounds serves what stands in its box - the smallest box, where they overlap - and a hidden probe nothing', () => {
    const { scene, ball, crate, probe } = room({ bounds: { min: [-1, -1, -1], max: [1, 1, 1] } })
    const wide = scene.add(new ReflectionProbe({ bounds: { min: [-5, -5, -5], max: [5, 5, 5] } }))
    scene.updateWorldTree()
    let frame = collect(scene, camera())
    expect([probeOf(frame, ball), probeOf(frame, crate)]).toEqual([probe, wide])
    // a probe of the whole scene takes what no box has
    wide.bounds = null
    frame = collect(scene, camera())
    expect([probeOf(frame, ball), probeOf(frame, crate)]).toEqual([probe, wide])
    wide.visible = false
    frame = collect(scene, camera())
    expect([frame.probes?.length, probeOf(frame, ball), probeOf(frame, crate)]).toEqual([1, probe, null])
  })

  it("serves only the nodes it names, and all under them, when it names some", () => {
    const { scene, ball, crate, probe } = room()
    probe.serves = [ball]
    const frame = collect(scene, camera())
    expect([probeOf(frame, ball), probeOf(frame, crate)]).toEqual([probe, null])
  })

  it("a probe's own picture leaves out what it excludes with all under it, and uses no probes", () => {
    const { scene, ball, crate, probe } = room()
    ball.add(new Mesh({ name: 'stud', geometry: box(0.1) }))
    scene.updateWorldTree()
    const frame = collect(scene, camera(), { display: false, without: probe.exclude })
    expect(frame.opaque.map((i) => i.node.name).sort()).toEqual(['crate', 'sign'])
    expect(frame.probes).toBeUndefined()
    expect(probeOf(frame, crate)).toBeNull()
  })
})

describe('drawing with probes', () => {
  it('takes its picture first - six views of the scene without what it excludes, lit without probes - then draws what it serves from it', async () => {
    const { renderer, drawLog } = await rendering()
    const { scene, probe } = room({ position: [0, 1, 0], bounds: { min: [-4, 0, -4], max: [4, 3, 4] }, resolution: 64, intensity: 0.5 })
    renderer.render(scene, camera())
    expect(renderer.info.probes).toBe(1)
    const lit = (/** @type {any} */ d) => definesOf(d.program).includes('DIRECTIONAL_LIGHTS') || 'uProbeMin' in d.program.values || definesOf(d.program).includes('ENV_PROBE')
    // the six views into the probe's own target: the crate in the one that looks its way, the sign in
    // another, the ball left out
    const views = drawLog.filter((d) => d.viewport[2] === 64 && d.viewport[3] === 64)
    expect(views.length).toBe(2)
    // each folded into the panorama, four views round, and into the small one the diffuse light is read
    // from - six draws each, and one more that size as the panorama is prefiltered
    expect(drawLog.filter((d) => d.viewport[2] === 256 && d.viewport[3] === 128).length).toBe(7)
    expect(drawLog.filter((d) => d.viewport[2] === 64 && d.viewport[3] === 32).length).toBe(7)
    expect(new Set(views.map((d) => d.framebuffer)).size).toBe(1)
    expect(views[0].framebuffer).not.toBeNull()
    for (const d of views) expect(definesOf(d.program)).not.toContain('ENV_PROBE')
    // each view is drawn in linear light, as it is
    expect(views.every((d) => definesOf(d.program).includes('LINEAR_OUTPUT'))).toBe(true)
    // then the frame itself: the ball and the crate by the probe, the sign not
    const frame = drawLog.filter((d) => d.framebuffer === null)
    expect(drawLog.indexOf(frame[0])).toBeGreaterThan(drawLog.indexOf(views[1]))
    const probed = frame.filter((d) => definesOf(d.program).includes('ENV_PROBE'))
    expect(probed.length).toBe(2)
    expect(lit(probed[0])).toBe(true)
    expect(definesOf(probed[0].program)).toContain('ENV_MAP')
    const values = probed[0].program.values
    expect([[...values.uProbePosition], [...values.uProbeMin], [...values.uProbeMax], values.uEnvIntensity]).toEqual([[0, 1, 0], [-4, 0, -4], [4, 3, 4], 0.5])
    expect(values.uEnvSH.length).toBe(27)
    // a probe of the whole scene: its box far off every way
    probe.bounds = null
    drawLog.length = 0
    renderer.render(scene, camera())
    const whole = drawLog.find((d) => d.framebuffer === null && definesOf(d.program).includes('ENV_PROBE'))
    expect(whole?.program.values.uProbeMax[0]).toBeGreaterThan(1e6)
  })

  it('when it is due: once and after needsUpdate(), each frame, or every nth', async () => {
    const { renderer } = await rendering()
    const counts = (/** @type {any} */ update) => {
      const { scene, probe } = room({ update })
      const taken = []
      for (let i = 0; i < 7; i++) {
        if (update === 'manual' && i === 4) probe.needsUpdate()
        renderer.render(scene, camera())
        taken.push(renderer.info.probes)
      }
      return taken.join('')
    }
    expect(counts('manual')).toBe('1000100')
    expect(counts('frame')).toBe('1111111')
    expect(counts(3)).toBe('1001001')
  })

  it('leaves a scene without probes as it was, and frees a disposed probe\'s picture', async () => {
    const { renderer, drawLog } = await rendering()
    const { scene, probe } = room()
    renderer.render(scene, camera())
    expect(drawLog.some((d) => definesOf(d.program).includes('ENV_PROBE'))).toBe(true)
    scene.remove(probe)
    probe.dispose()
    drawLog.length = 0
    renderer.render(scene, camera())
    expect(renderer.info.probes).toBe(0)
    expect(drawLog.some((d) => definesOf(d.program).includes('ENV_PROBE'))).toBe(false)
    // drawn again, its picture is taken again
    scene.add(probe)
    renderer.render(scene, camera())
    expect(renderer.info.probes).toBe(1)
  })

  it("uses the scene's environment, with a warning, where float textures can't be drawn to", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { renderer, drawLog } = await rendering(false)
    renderer.render(room().scene, camera())
    expect(renderer.info.probes).toBe(0)
    expect(drawLog.some((d) => definesOf(d.program).includes('ENV_PROBE'))).toBe(false)
    expect(warn.mock.calls.some((c) => String(c[0]).includes('reflection probes need a device that can draw to float textures'))).toBe(true)
  })

  it("isn't taken while what it sees is still compiling - tried again each frame, the page not held up - but is for a frame that must be whole", async () => {
    const fake = fakeGL({ parallel: true })
    fake.compiled.done = true
    const gl = new Proxy(fake.gl, { get: (t, k) => (k === 'getExtension' ? (/** @type {string} */ n) => (n === 'EXT_color_buffer_float' ? {} : t.getExtension(n)) : t[k]) })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(40, 30)
    let ready = 0
    renderer.onReady = () => ready++
    renderer.render(room().scene, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    // a new scene, its shaders compiling in the background
    fake.compiled.done = false
    const { scene } = room({ resolution: 64 })
    scene.add(new Mesh({ geometry: box(1), position: [0, 0, 3], material: { clearcoat: 1 } }))
    scene.updateWorldTree()
    renderer.render(scene, camera())
    renderer.render(scene, camera())
    expect(renderer.info.probes).toBe(0)
    expect(renderer.info.compiling).toBeGreaterThan(0)
    // compiled: taken on the next frame
    fake.compiled.done = true
    renderer.render(scene, camera())
    expect(renderer.info.probes).toBe(1)
    renderer.render(scene, camera())
    expect([renderer.info.probes, fake.drawLog.some((d) => d.framebuffer === null && definesOf(d.program).includes('ENV_PROBE'))]).toEqual([0, true])
    // and a frame that waits for its shaders waits for the probe's too
    fake.compiled.done = false
    const other = room({ resolution: 64 }).scene
    other.add(new Mesh({ geometry: box(1), position: [0, 0, 3], material: { sheen: 1 } }))
    other.updateWorldTree()
    renderer.renderFrame(collect(other, camera()), { wait: true })
    expect(renderer.info.probes).toBe(1)
  })

  it('two probes share a program, each draw with its own box', async () => {
    const { renderer, drawLog } = await rendering()
    const { scene } = room({ bounds: { min: [-1, -1, -1], max: [1, 1, 1] } })
    scene.add(new ReflectionProbe({ position: [3, 0, 0], bounds: { min: [2, -1, -1], max: [4, 1, 1] } }))
    scene.updateWorldTree()
    renderer.render(scene, camera())
    expect(renderer.info.probes).toBe(2)
    const probed = drawLog.filter((d) => d.framebuffer === null && definesOf(d.program).includes('ENV_PROBE'))
    expect(probed.length).toBe(2)
    expect(new Set(probed.map((d) => d.program)).size).toBe(1)
  })
})
