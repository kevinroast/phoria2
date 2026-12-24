// Night scenes: distance fog, and shadows from spot and point lights.
import { describe, expect, it, vi } from 'vitest'
import { DirectionalLight, Fog, Group, InstancedMesh, Mesh, PerspectiveCamera, PointLight, Points, RectAreaLight, Scene, SpotLight, Texture, WebGLRenderer, box, cylinder, plane, sphere } from '../src/index.js'
import { collect } from '../src/frame.js'
import { fitPointShadow, fitSpotShadow, strengthOf } from '../src/shadow.js'
import { ChangeWatch } from '../src/watch.js'
import { fogLight, lightBehind, toneCurve, TONE_MAPPING } from '../src/webgl/tone.js'
import { Box3 } from '../src/value/Box3.js'
import { fakeCanvas, fakeGL } from './fakes.js'
import { forgetModules } from '../src/webgl/context.js'

const camera = () => new PerspectiveCamera({ position: [0, 4, 10], target: [0, 0, 0], aspect: 1 })

/** A renderer on a stand-in context that keeps the shader sources it is given. */
function recording() {
  const { gl, sources, ...rest } = fakeGL()
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
  renderer.setSize(10, 10)
  /** The #defines of the programs compiled since the last call. */
  const defines = () => {
    const defines = sources.map((s) => [...s.matchAll(/#define (\w+)/g)].map((m) => m[1]))
    sources.length = 0
    return defines
  }
  return { renderer, defines, ...rest }
}

describe('fog mixed in as light', () => {
  const lin = (/** @type {number} */ v) => ((v / 255 + 0.055) / 1.055) ** 2.4
  /** A lit colour a share of the way into fog, as the mesh shader shows it. */
  const fogged = (/** @type {number[]} */ lit, /** @type {number[]} */ fog, /** @type {number} */ f, /** @type {number} */ tone, exposure = 1) => {
    const { light, rest } = fogLight(fog, tone, exposure)
    return toneCurve(lit.map((v, i) => (v + (light[i] - v) * f) * exposure), tone).map((v, i) => v + rest[i] * f)
  }

  it('ends on the fog\'s colour exactly, whatever it is - white, a strong hue, a channel at full', () => {
    for (const tone of [TONE_MAPPING.none, TONE_MAPPING.aces, TONE_MAPPING.neutral]) {
      for (const fog of [[1, 1, 1], [1, lin(178), lin(112)], [0, 0.9, 0], [0.2, 0.3, 0.4], [0, 0, 0]]) {
        for (const exposure of [1, 0.5, 2]) {
          fogged([0.5, 0.4, 0.3], fog, 1, tone, exposure).forEach((v, i) => expect(v).toBeCloseTo(fog[i], 5))
        }
      }
    }
  })

  it('comes on evenly: part-way in is near a plain blend, not white a quarter of the way into white fog', () => {
    const ground = [0.55, 0.5, 0.42]
    for (const tone of [TONE_MAPPING.aces, TONE_MAPPING.neutral]) {
      const shown = toneCurve(ground, tone)
      for (const fog of [[1, 1, 1], [1, lin(178), lin(112)], [lin(222), lin(160), lin(105)]]) {
        for (const f of [0.25, 0.5, 0.75]) {
          fogged(ground, fog, f, tone).forEach((v, i) => expect(Math.abs(v - (shown[i] + (fog[i] - shown[i]) * f))).toBeLessThan(0.12))
        }
        // and a peach fog keeps its hue on the way: never redder than the fog itself is
        const half = fogged(ground, fog, 0.5, tone)
        expect(half[1] / half[0]).toBeGreaterThan(Math.min(shown[1] / shown[0], fog[1] / fog[0]) - 0.05)
      }
    }
  })

  it('still lets a bright light shine through: a lamp half-way into fog stays brighter than the fog', () => {
    const lamp = fogged([8, 8, 8], [0.5, 0.55, 0.6], 0.5, TONE_MAPPING.neutral)
    expect(Math.min(...lamp)).toBeGreaterThan(0.6)
  })
})

describe('Fog', () => {
  it('is exponential by default, linear given near and far, and says why it refuses', () => {
    expect(new Fog().toJSON()).toEqual({ color: '#808080', density: 0.05 })
    const linear = new Fog({ color: '#102030', near: 5, far: 40 })
    expect(linear.linear).toBe(true)
    expect(linear.toJSON()).toEqual({ color: '#102030', near: 5, far: 40 })
    expect(() => new Fog({ density: 0.1, far: 10 })).toThrow("give 'density' for exponential fog, or 'near' and 'far' for linear - not both")
    expect(() => new Fog({ near: 10, far: 5 })).toThrow("'far' beyond it")
    expect(() => new Fog({ density: 0 })).toThrow("'density' must be more than 0")
    expect(() => new Fog({ start: 1 })).toThrow("use 'near'")
    expect(() => new Scene({ fog: 'thick' })).toThrow("'fog' must be { color, density } or { color, near, far }")
  })

  it('is set on the scene, changed in place, and redraws an idle view when it changes', () => {
    const scene = new Scene({ fog: { color: '#000000', density: 0.1 } })
    scene.add(new Mesh({ geometry: box() }))
    const cam = camera(), watch = new ChangeWatch()
    watch.changed(scene, cam)
    const changes = [
      () => { scene.fog.density = 0.2 },
      () => scene.fog.color.set('#ffffff'),
      () => { scene.fog = { near: 1, far: 20 } },
      () => { scene.fog = null },
    ]
    for (const change of changes) {
      change()
      expect(watch.changed(scene, cam), String(change)).toBe(true)
    }
    expect(collect(scene, cam).fog).toBeNull()
  })

  it('compiles into what is drawn - meshes, points and lines - unless a material opts out', () => {
    const { renderer, defines } = recording()
    const scene = new Scene({ fog: { density: 0.1 } })
    scene.add(new Mesh({ geometry: box() }))
    scene.add(new Points({ geometry: sphere(), material: { size: 2 } }), new Mesh({ geometry: sphere(), position: [3, 0, 0], material: { fog: false, unlit: true } }))
    renderer.render(scene, camera())
    const fogged = defines().filter((d) => d.includes('FOG'))
    // the lit mesh's and the points' programs, each a vertex and fragment shader; not the unlit one that opted out
    expect(fogged).toHaveLength(4)
    // linear, and additive glows fading out rather than to the fog's colour
    scene.fog = { near: 2, far: 30 }
    scene.add(new Mesh({ geometry: box(), material: { blending: 'additive' } }))
    renderer.render(scene, camera())
    const now = defines()
    expect(now.some((d) => d.includes('FOG_LINEAR') && d.includes('FOG_ADD'))).toBe(true)
  })

  it('fogs lit surfaces in light, towards what the tone map turns into its colour', () => {
    // the tone maps forwards, as the shaders run them: lightBehind must undo them
    const neutral = (/** @type {number[]} */ c) => toneCurve(c, TONE_MAPPING.neutral)
    const aces = (/** @type {number[]} */ c) => toneCurve(c, TONE_MAPPING.aces)
    for (const color of [[0.05, 0.08, 0.11], [0.5, 0.45, 0.3], [0.9, 0.85, 0.7]]) {
      for (const exposure of [1, 0.6]) {
        expect(neutral(lightBehind(color, 2, exposure).map((v) => v * exposure)).map((v, i) => v - color[i]).every((d) => Math.abs(d) < 1e-6)).toBe(true)
        expect(aces(lightBehind(color, 1, exposure).map((v) => v * exposure)).map((v, i) => v - color[i]).every((d) => Math.abs(d) < 1e-6)).toBe(true)
      }
      expect(lightBehind(color, 0, 2)).toEqual(color.map((v) => v / 2))
    }
    // white, which the tone maps never reach, stays finite
    expect(lightBehind([1, 1, 1], 2, 1).every((v) => Number.isFinite(v) && v > 1)).toBe(true)
    // the lit shader mixes in light before its tone map and gets the light to mix towards
    const { renderer, defines } = recording()
    const scene = new Scene({ fog: { color: '#20303c', density: 0.1 } })
    scene.add(new Mesh({ geometry: box() }))
    renderer.render(scene, camera())
    expect(defines().some((d) => d.includes('FOG') && d.includes('LIT'))).toBe(true)
    expect(renderer.info.programs).toBeGreaterThan(0)
  })
})

describe('spot light shadows', () => {
  /** A spot light over a box on the ground, optionally in a lamp of its own. */
  const lit = ({ lamp = false, spots = 1 } = {}) => {
    const scene = new Scene()
    const ground = scene.add(new Mesh({ geometry: plane(20), receiveShadow: true }))
    const crate = scene.add(new Mesh({ geometry: box(1), position: [0, 0.5, 0], castShadow: true }))
    const lights = []
    for (let i = 0; i < spots; i++) {
      const post = scene.add(new Group({ position: [i * 2, 5, 0] }))
      lights.push(post.add(new SpotLight({ direction: [0, -1, 0], angle: 0.6, castShadow: true })))
      if (lamp) post.add(new Mesh({ geometry: cylinder({ radius: 0.4, height: 0.5 }), castShadow: true }))
    }
    scene.updateWorldTree()
    return { scene, ground, crate, lights }
  }

  it('gives each casting spot light its own view and tile, and its casters', () => {
    const { scene, crate } = lit()
    const frame = collect(scene, camera())
    expect(frame.spotShadows).toHaveLength(1)
    const [shadow] = frame.spotShadows
    expect(shadow.tile).toBe(0)
    expect(shadow.light.shadowTile).toBe(0)
    expect(shadow.casters.map((c) => c.node)).toEqual([crate])
    // the light looks straight down at the crate: its middle lands in the middle of the view
    const m = shadow.viewProjection, p = [0, 0.5, 0]
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]
    expect((m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w).toBeCloseTo(0, 5)
    expect((m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w).toBeCloseTo(0, 5)
  })

  it("leaves the light's own lamp out of its shadow", () => {
    const { scene, crate } = lit({ lamp: true })
    const [shadow] = collect(scene, camera()).spotShadows
    expect(shadow.casters.map((c) => c.node)).toEqual([crate])
  })

  it("still shadows from an instanced mesh whose box is round the light - a searchlight on one roof of a city", () => {
    const scene = new Scene()
    scene.add(new Mesh({ geometry: plane(40), receiveShadow: true }))
    const city = scene.add(new InstancedMesh({ geometry: box(1), count: 2, castShadow: true }))
    city.setInstance(0, { position: [-8, 2, 0], scale: [1, 4, 1] }).setInstance(1, { position: [8, 0.5, 0] })
    // above the low building, below the tall one's roof: inside the city's box
    scene.add(new SpotLight({ position: [8, 2, 0], direction: [-1, -0.3, 0], angle: 0.5, castShadow: true }))
    scene.updateWorldTree()
    const [shadow] = collect(scene, camera()).spotShadows
    expect(shadow.casters.map((c) => c.node)).toEqual([city])
  })

  it('has room for four, and leaves non-casting spot lights without', () => {
    const { scene, lights } = lit({ spots: 4 })
    lights[3].castShadow = false
    const frame = collect(scene, camera())
    expect(frame.spotShadows.map((s) => s.tile)).toEqual([0, 1, 2])
    expect(frame.lights.filter((l) => l.kind === 'spot').map((l) => l.shadowTile)).toEqual([0, 1, 2, -1])
  })

  it('fits its view from just short of the casters to the furthest receiver, within range', () => {
    const casters = [new Box3([-0.5, 0, -0.5], [0.5, 1, 0.5])], receivers = [new Box3([-10, 0, -10], [10, 0, 10])]
    const fit = /** @type {NonNullable<ReturnType<typeof fitSpotShadow>>} */ (fitSpotShadow([0, 5, 0], [0, -1, 0], 0.5, 0, casters, receivers))
    // the ground straight below and the top of the crate are inside the depth range; a point nearer the light than any caster isn't
    const depth = (y) => {
      const m = fit.viewProjection
      return (m[2] * 0 + m[6] * y + m[10] * 0 + m[14]) / (m[3] * 0 + m[7] * y + m[11] * 0 + m[15])
    }
    expect(Math.abs(depth(0))).toBeLessThan(1)
    expect(Math.abs(depth(1))).toBeLessThan(1)
    expect(depth(4.2)).toBeLessThan(-1)
    expect(fit.texelAngle).toBeGreaterThan(0)
    expect(fitSpotShadow([0, 5, 0], [0, -1, 0], 0.5, 0, [], receivers)).toBeNull()
  })

  it('draws the casters into the spot shadow map once its code has loaded, and the receivers sample it', async () => {
    const { renderer, defines } = recording()
    let ready = 0
    renderer.onReady = () => ready++
    const { scene } = lit()
    // a directional light too: the two kinds of shadow sit side by side
    scene.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true }))
    renderer.render(scene, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    defines()
    renderer.render(scene, camera())
    const programs = defines()
    expect(programs.some((d) => d.includes('SPOT_SHADOWS') && d.includes('SHADOW'))).toBe(true)
  })
})

describe('point light shadows', () => {
  /** A candle in a lantern: a point light inside a hollow box, a crate beside it, and the ground. */
  const lantern = ({ lights = 1 } = {}) => {
    const scene = new Scene()
    scene.add(new Mesh({ geometry: plane(20), receiveShadow: true }))
    const shell = scene.add(new Mesh({ geometry: box(1), position: [0, 1, 0], castShadow: true, material: { doubleSided: true } }))
    const flame = scene.add(new Mesh({ geometry: sphere(0.05), position: [0, 1, 0], castShadow: false }))
    const crate = scene.add(new Mesh({ geometry: box(1), position: [3, 0.5, 0], castShadow: true }))
    const candles = []
    for (let i = 0; i < lights; i++) candles.push(scene.add(new PointLight({ position: [0, 1, 0], range: 8, castShadow: true })))
    scene.updateWorldTree()
    return { scene, shell, flame, crate, candles }
  }

  it("is cast all round, and the light's own shell blocks it - a lantern, a pumpkin", () => {
    const { scene, shell, crate } = lantern()
    const frame = collect(scene, camera())
    const shadow = /** @type {NonNullable<typeof frame.pointShadow>} */ (frame.pointShadow)
    expect(shadow.light.kind).toBe('point')
    expect(shadow.faces).toHaveLength(6)
    // the shell is round the light, so every face sees it; the crate only from +X
    for (const face of shadow.faces) expect(face.casters.map((c) => c.node)).toContain(shell)
    expect(shadow.faces.map((f) => f.casters.some((c) => c.node === crate))).toEqual([true, false, false, false, false, false])
    expect(shadow.near).toBeGreaterThan(0)
    expect(shadow.far).toBeCloseTo(8 * 1.02, 5) // the range, and a little over
    // a light with castShadow off: no shadow
    const candle = /** @type {PointLight} */ (shadow.light.node)
    candle.castShadow = false
    expect(collect(scene, camera()).pointShadow).toBeNull()
  })

  it('looks along each axis in cube map order, so the shader finds a direction in the right face', () => {
    const fit = /** @type {NonNullable<ReturnType<typeof fitPointShadow>>} */ (fitPointShadow([1, 2, 3], 0, [new Box3([0, 0, 0], [2, 4, 6])], []))
    const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
    fit.viewProjections.forEach((m, i) => {
      // a point one unit along the face's axis lands in the middle of that face, in front
      const p = [1 + axes[i][0], 2 + axes[i][1], 3 + axes[i][2]]
      const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]
      expect(w).toBeGreaterThan(0)
      expect((m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w).toBeCloseTo(0, 5)
      expect((m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w).toBeCloseTo(0, 5)
    })
    // out to the furthest corner, or the range
    expect(fit.far).toBeCloseTo(Math.hypot(1, 2, 3) * 1.02, 5)
    expect(fitPointShadow([1, 2, 3], 2, [new Box3([0, 0, 0], [2, 4, 6])], [])?.far).toBeCloseTo(2.04, 5)
    expect(fitPointShadow([0, 0, 0], 0, [], [])).toBeNull()
  })

  it('has one: a second casting point light warns and goes without', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { scene, candles } = lantern({ lights: 2 })
    expect(collect(scene, camera()).pointShadow?.light.node).toBe(candles[0])
    expect(warn.mock.calls.flat().join(' ')).toContain('more than one point light casts shadows')
    warn.mockRestore()
  })

  it('draws the cube once its code has loaded, and the receivers sample it', async () => {
    const { renderer, defines } = recording()
    let ready = 0
    renderer.onReady = () => ready++
    const { scene } = lantern()
    renderer.render(scene, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    defines()
    renderer.render(scene, camera())
    const programs = defines()
    expect(programs.some((d) => d.includes('POINT_SHADOW'))).toBe(true)
    expect(programs.some((d) => d.includes('SPOT_SHADOWS'))).toBe(false)
  })

  it('keeps castShadow through clone and JSON', () => {
    const light = new PointLight({ castShadow: true, range: 4 })
    expect(light.clone().castShadow).toBe(true)
    expect(light.toJSON()).toMatchObject({ castShadow: true, range: 4 })
    expect(new PointLight().toJSON()).not.toHaveProperty('castShadow')
  })
})

describe('soft shadows (shadowSoftness)', () => {
  /** The ground, a box and a ball above it, lit by one shadow-casting light. @param {import('../src/index.js').Light} light */
  const scene = (light) => {
    const s = new Scene()
    s.add(new Mesh({ geometry: plane(20), receiveShadow: true }))
    s.add(new Mesh({ geometry: box(1), position: [0, 0.5, 0], castShadow: true }))
    s.add(new Mesh({ geometry: sphere(0.5), position: [2, 2, 0], castShadow: true }))
    s.add(light)
    s.updateWorldTree()
    return s
  }
  /** The defines of the programs a scene compiles, once its shadow code has loaded. @param {Scene} s */
  const compiled = async (s) => {
    // each renderer as the first on its page: its shadow code arrives after its first frame
    forgetModules()
    const { renderer, defines } = recording()
    let ready = 0
    renderer.onReady = () => ready++
    renderer.render(s, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    defines()
    renderer.render(s, camera())
    return defines().flat()
  }

  it('turns on the soft lookup for each kind of light only when it is set', async () => {
    for (const [make, plain, soft] of /** @type {const} */ ([
      [(o) => new DirectionalLight({ direction: [-1, -2, -1], castShadow: true, ...o }), 'SHADOW', 'SHADOW_SOFT'],
      [(o) => new SpotLight({ position: [0, 6, 0], direction: [0, -1, 0], angle: 0.6, castShadow: true, ...o }), 'SPOT_SHADOWS', 'SPOT_SHADOWS_SOFT'],
      [(o) => new PointLight({ position: [0, 5, 0], range: 20, castShadow: true, ...o }), 'POINT_SHADOW', 'POINT_SHADOW_SOFT'],
    ])) {
      const hard = await compiled(scene(make({})))
      expect(hard).toContain(plain)
      expect(hard).not.toContain(soft)
      expect(await compiled(scene(make({ shadowSoftness: 1 })))).toContain(soft)
    }
  })

  it('reaches the frame, and is a change to watch', () => {
    const light = new DirectionalLight({ direction: [0, -1, 0], castShadow: true, shadowSoftness: 0.5 })
    const s = scene(light)
    expect(collect(s, camera()).shadow?.light.shadowSoftness).toBe(0.5)
    const watch = new ChangeWatch()
    watch.changed(s, camera())
    light.shadowSoftness = 1
    expect(watch.changed(s, camera())).toBe(true)
  })

  it('keeps shadowSoftness through clone and JSON, and leaves it out at 0', () => {
    for (const light of [new DirectionalLight({ shadowSoftness: 0.7 }), new SpotLight({ shadowSoftness: 0.7 }), new PointLight({ shadowSoftness: 0.7 })]) {
      expect(light.clone().shadowSoftness).toBe(0.7)
      expect(light.toJSON()).toMatchObject({ shadowSoftness: 0.7 })
    }
    expect(new DirectionalLight().toJSON()).not.toHaveProperty('shadowSoftness')
  })
})

describe('lighter shadows (shadowStrength)', () => {
  const lights = () => [new DirectionalLight({ shadowStrength: 0.4 }), new SpotLight({ shadowStrength: 0.4 }), new PointLight({ shadowStrength: 0.4 }), new RectAreaLight({ shadowStrength: 0.4 })]

  it('is 1, a true shadow, unless set - kept through clone and JSON, and left out at 1', () => {
    for (const light of lights()) {
      expect(light.clone().shadowStrength).toBe(0.4)
      expect(light.toJSON()).toMatchObject({ shadowStrength: 0.4 })
      expect(/** @type {any} */ (new (/** @type {any} */ (light.constructor))()).shadowStrength).toBe(1)
    }
    expect(new DirectionalLight().toJSON()).not.toHaveProperty('shadowStrength')
    expect(() => new SpotLight({ shadowStrength: 1.5 })).toThrow("'shadowStrength' must be 0-1")
    expect(() => new DirectionalLight({ shadowIntensity: 0.5 })).toThrow("use 'shadowStrength'")
  })

  it('reaches the shadow each kind of light casts, held to 0-1, and is a change to watch', () => {
    const s = new Scene()
    s.add(new Mesh({ geometry: plane(20), receiveShadow: true }), new Mesh({ geometry: box(1), position: [0, 0.5, 0], castShadow: true }))
    const sun = s.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true, shadowStrength: 0.4 }))
    const spot = s.add(new SpotLight({ position: [0, 6, 0], direction: [0, -1, 0], castShadow: true, shadowStrength: 0.25 }))
    const point = s.add(new PointLight({ position: [0, 5, 0], range: 20, castShadow: true, shadowStrength: 0.75 }))
    s.updateWorldTree()
    const frame = collect(s, camera())
    expect([frame.shadow?.light.shadowStrength, frame.spotShadows[0].light.shadowStrength, frame.pointShadow?.light.shadowStrength]).toEqual([0.4, 0.25, 0.75])
    // a value set on the light later isn't checked: the renderer holds it to the range
    expect([strengthOf({}), strengthOf({ shadowStrength: 3 }), strengthOf({ shadowStrength: -1 }), strengthOf({ shadowStrength: 0.3 })]).toEqual([1, 1, 0, 0.3])
    const watch = new ChangeWatch()
    watch.changed(s, camera())
    for (const light of [sun, spot, point]) {
      light.shadowStrength = 1
      expect(watch.changed(s, camera())).toBe(true)
    }
  })

  it('is read by each kind of shadow lookup, as a mix towards unshadowed', async () => {
    const s = new Scene()
    s.add(new Mesh({ geometry: plane(20), receiveShadow: true }), new Mesh({ geometry: box(1), position: [0, 0.5, 0], castShadow: true }))
    s.add(new DirectionalLight({ direction: [-1, -2, -1], castShadow: true }), new SpotLight({ position: [0, 6, 0], direction: [0, -1, 0], castShadow: true }), new PointLight({ position: [0, 5, 0], range: 20, castShadow: true }))
    s.updateWorldTree()
    forgetModules()
    const { gl, sources } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    let ready = 0
    renderer.onReady = () => ready++
    renderer.render(s, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    renderer.render(s, camera())
    const lit = sources.filter((src) => src.includes('#define SHADOW\n') && src.includes('#define POINT_SHADOW\n') && src.includes('void main'))
    expect(lit.length).toBeGreaterThan(0)
    for (const name of ['mix(vec3(1.0), lit, uShadowStrength)', 'mix(vec3(1.0), lit, uSpotShadowStrength[k])', 'uPointShadowStrength)']) expect(lit.at(-1)).toContain(name)
  })
})

describe('coloured shadows', () => {
  /** A floor, a sun and a spot light, glass casting onto the floor, and a grey crate. */
  const glassScene = () => {
    const scene = new Scene()
    scene.add(new Mesh({ geometry: plane(10), receiveShadow: true }))
    scene.add(new Mesh({ geometry: sphere(1), position: [0, 1, 0], castShadow: true, material: { color: '#ff0000', transmission: 1, thickness: 2 } }))
    scene.add(new Mesh({ geometry: box(1), position: [2, 0.5, 0], castShadow: true }))
    scene.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true }))
    scene.add(new SpotLight({ position: [0, 6, 0], direction: [0, -1, 0], angle: 0.6, castShadow: true }))
    return scene
  }

  it('lets glass colour the light it casts, sun and spot: a glass layer the receivers read', async () => {
    const { renderer, defines, drawLog } = recording()
    let ready = 0
    renderer.onReady = () => ready++
    const scene = glassScene()
    renderer.render(scene, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    defines()
    drawLog.length = 0
    renderer.render(scene, camera())
    const programs = defines()
    expect(programs.some((d) => d.includes('SHADOW_GLASS') && d.includes('SPOT_SHADOWS_GLASS'))).toBe(true)
    // the glass layers - the sun's and the spots' - get the glass, red; the depth maps don't. Its ior
    // and the light's way for what its faces reflect away, more where the light grazes them
    const layers = drawLog.filter((d) => d.program.values.uGlassThrough)
    expect(layers).toHaveLength(2)
    const v = layers[0].program.values
    expect(Array.from(v.uGlassThrough, (/** @type {number} */ x) => +x.toFixed(3))).toEqual([1, 0, 0, 0])
    expect(v.uGlassBody[3]).toBe(1.5)
    expect(v.uLightInverse).toBeDefined()
    expect(programs.some((d) => d.includes('GLASS_FILTER'))).toBe(true)
  })

  it("colours the light through glass by its colour map too - stained glass - read where the picture reads it", async () => {
    const { renderer, defines, drawLog } = recording()
    let ready = 0
    renderer.onReady = () => ready++
    const scene = glassScene()
    const glass = /** @type {Mesh} */ (scene.children[1])
    glass.material.map = new Texture({ image: { data: new Uint8Array([255, 0, 0, 255]), width: 1, height: 1 } })
    renderer.render(scene, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    defines()
    drawLog.length = 0
    renderer.render(scene, camera())
    const programs = defines()
    expect(programs.some((d) => d.includes('GLASS_FILTER') && d.includes('GLASS_MAP'))).toBe(true)
    const layers = drawLog.filter((d) => d.program.values.uGlassThrough)
    expect(layers).toHaveLength(2)
    expect(layers[0].program.values.uMap).toBeDefined()
    expect(layers[0].program.values.uMapUv).toBeDefined()
  })

  it("casts as before without glass, and from a point light (glass's shadow grey there)", async () => {
    const { renderer, defines } = recording()
    let ready = 0
    renderer.onReady = () => ready++
    const scene = glassScene()
    scene.children.filter((n) => n.lightKind).forEach((l) => l.removeFromParent())
    scene.add(new PointLight({ position: [0, 4, 0], castShadow: true }))
    renderer.render(scene, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    defines()
    renderer.render(scene, camera())
    const programs = defines()
    expect(programs.some((d) => d.includes('POINT_SHADOW'))).toBe(true)
    expect(programs.some((d) => d.some((x) => x.endsWith('_GLASS')))).toBe(false)
  })

  it('lets through what glass does: its transmission, tinted by its colour and its body over its thickness', async () => {
    const { glassFilter } = await import('../src/material/features.js')
    const { Material } = await import('../src/index.js')
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    const round = (/** @type {number[]} */ c) => c.map((v) => +v.toFixed(3))
    expect(round(glassFilter(new Material({ transmission: 1 }), identity))).toEqual([1, 1, 1])
    expect(round(glassFilter(new Material({ transmission: 0.5 }), identity))).toEqual([0.5, 0.5, 0.5])
    // a body that leaves half its red over its distance: through twice that, a quarter
    const body = new Material({ transmission: 1, thickness: 2, attenuationDistance: 1 })
    body.attenuationColor.setLinear(0.5, 1, 1)
    expect(round(glassFilter(body, identity))).toEqual([0.25, 1, 1])
    // where it is see-through by opacity, all of the light comes by
    expect(round(glassFilter(new Material({ transmission: 0, opacity: 0.25 }), identity))).toEqual([0.75, 0.75, 0.75])
  })
})

describe('a rect or spot light alone, and a rect light off to one side', () => {
  const shadowsOf = (/** @type {any[]} */ lights, /** @type {number[][]} */ at = [[0, 0.5, 0]]) => {
    const s = new Scene()
    s.add(new Mesh({ geometry: box({ width: 20, height: 0.1, depth: 20 }), position: [0, -0.05, 0], receiveShadow: true, castShadow: false }))
    for (const position of at) s.add(new Mesh({ geometry: box(1), position, castShadow: true }))
    for (const light of lights) s.add(light)
    s.updateWorldTree()
    return collect(s, new PerspectiveCamera({ position: [0, 5, 10], target: [0, 0, 0], aspect: 1 })).spotShadows
  }

  it('gives a light alone the whole map - twice the texels across - and each of several a tile', () => {
    const spot = () => new SpotLight({ position: [0, 5, 0], target: [0, 0, 0], angle: 0.5, castShadow: true })
    const [alone] = shadowsOf([spot()])
    const pair = shadowsOf([spot(), spot()])
    expect(alone.whole).toBe(true)
    expect(pair.map((p) => p.whole)).toEqual([false, false])
    expect(alone.texelAngle).toBeCloseTo(pair[0].texelAngle / 2, 10)
  })

  it('aims a rect light\'s shadow at what casts, so its cone is no wider than that needs', () => {
    // a softbox over the left end of a row of boxes, aimed at the row's middle
    const row = [[-4, 0.5, 0], [0, 0.5, 0], [4, 0.5, 0]]
    const rect = () => new RectAreaLight({ position: [-4, 5, 2], target: [0, 0.5, 0], width: 1, height: 1, castShadow: true })
    const [fit] = shadowsOf([rect()], row)
    // every caster's corners are inside its view
    const inside = (/** @type {number[]} */ p) => {
      const m = fit.viewProjection, w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]
      return w > 0 && Math.abs((m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w) <= 1 && Math.abs((m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w) <= 1
    }
    for (const [x, y, z] of row) for (const dx of [-0.5, 0.5]) for (const dy of [-0.5, 0.5]) for (const dz of [-0.5, 0.5]) expect(inside([x + dx, y + dy, z + dz])).toBe(true)
    // and it is sharper than a cone about the light's own aim would be: that one's half-angle is the
    // angle to the furthest corner of the right-hand box
    const d = [4, -4.5, -2].map((v) => v / Math.hypot(4, 4.5, 2))
    let along = 0
    for (const [x, y, z] of row) for (const dx of [-0.5, 0.5]) for (const dy of [-0.5, 0.5]) for (const dz of [-0.5, 0.5]) {
      const to = [x + dx + 4, y + dy - 5, z + dz - 2]
      along = Math.max(along, Math.acos((to[0] * d[0] + to[1] * d[1] + to[2] * d[2]) / Math.hypot(...to)))
    }
    const aimed = 2 * Math.tan(Math.min(2 * Math.min(along, 1.15) * 1.1 + 0.05, Math.PI * 0.95) / 2) / 2048
    expect(fit.texelAngle).toBeLessThan(aimed * 0.9)
  })
})
