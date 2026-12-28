// Shader programs as the GPU would see them, without one: the fake GL preprocesses each program's
// shaders and reports the uniforms its variant declares, so finding uniforms, making their setters,
// handing out texture units and the limits on them all run in tests - and each draw is logged with
// where it went. Every uniform the code sets by name is one some shader declares.
import { readFileSync, readdirSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DirectionalLight, Mesh, PerspectiveCamera, PointLight, Scene, SpotLight, Texture, box, plane } from '../src/index.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { Programs, SAMPLER_UNITS } from '../src/webgl/programs.js'
import { FULLSCREEN_VERTEX } from '../src/webgl/shaders.js'
import { declaredUniforms, fakeCanvas, fakeGL, preprocess } from './fakes.js'

afterEach(() => vi.restoreAllMocks())
const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
const pixels = () => new Texture({ image: { data: new Uint8Array(4), width: 1, height: 1 } })
/** A full-screen program of our own, with the fragment shader given. */
const fragment = (body) => /** @type {[string, string]} */ ([FULLSCREEN_VERTEX, `precision highp float;\nout vec4 c;\n${body}\nvoid main() { c = vec4(1.0); }`])

describe("the fake's preprocessor", () => {
  it('keeps the lines its #if, #ifdef, #elif and #else take, with numbers from #define', () => {
    const { lines } = preprocess(['#define A', '#define N 2', '#ifdef A', 'a', '#ifndef B', 'not b', '#endif', '#endif',
      '#if defined(B) || N > 1', 'b or n', '#elif defined(A)', 'elif', '#else', 'else', '#endif',
      '#if defined(A) && !defined(B)', '#ifdef B', 'never', '#else', 'nested else', '#endif', '#endif'].join('\n'))
    expect(lines).toEqual(['a', 'not b', 'b or n', 'nested else'])
  })

  it('finds the uniforms a variant declares, arrays sized from its defines', () => {
    const u = declaredUniforms(['#define NUM 3\nuniform vec3 uColor[NUM];\n#ifdef FOG\nuniform float uFog;\n#endif\nuniform highp sampler2D uMap;'])
    expect([...u]).toEqual([['uColor', { type: 'vec3', size: 3 }], ['uMap', { type: 'sampler2D', size: 1 }]])
  })
})

describe('a program\'s uniforms', () => {
  it('a drawn mesh\'s program has the uniforms its variant declares, set to what the frame gives', () => {
    const { gl, live } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl), exposure: 1.5 })
    renderer.setSize(10, 10)
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(1), material: { color: '#ff0000' } }))
    renderer.render(scene, camera())
    const lit = [...live].find((o) => o.kind === 'program' && o.uniforms.some((/** @type {any} */ u) => u.name === 'uExposure'))
    expect(lit.uniforms.length).toBeGreaterThan(10)
    expect(lit.values.uExposure).toBe(1.5)
    expect(lit.values.uColor.map((/** @type {number} */ v) => +v.toFixed(3))).toEqual([1, 0, 0])
    // fog isn't on, so its uniforms aren't in this variant
    expect(lit.uniforms.some((/** @type {any} */ u) => u.name === 'uFogColor')).toBe(false)
  })

  it("the built-in studio environment is scaled by the scene's environmentIntensity", () => {
    const { gl, live } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const scene = new Scene({ environment: 'studio', environmentIntensity: 0.3 })
    scene.add(new Mesh({ geometry: box(1) }))
    renderer.render(scene, camera())
    const lit = [...live].find((o) => o.kind === 'program' && o.shaders.some((/** @type {any} */ s) => s.source.includes('#define STUDIO')))
    expect(lit.values.uEnvIntensity).toBeCloseTo(0.3)
  })

  it('sets int and uint arrays and vectors, and binds each sampler kind to its own target', () => {
    const { gl, live } = fakeGL()
    const programs = new Programs(gl)
    const p = programs.ready('mixed', [], fragment('uniform int uA[3];\nuniform ivec3 uB;\nuniform uvec2 uC;\nuniform mat2 uD;\nuniform samplerCube uCube;\nuniform sampler2DArray uLayers;'))
    p.set('uA', new Int32Array([1, 2, 3]))
    p.set('uB', [4, 5, 6])
    p.set('uC', new Uint32Array([7, 8]))
    p.set('uD', [1, 0, 0, 1])
    p.set('uCube', {})
    p.set('uLayers', {})
    const program = [...live].find((o) => o.kind === 'program')
    // the samplers: the cube on unit 0, the array on unit 1
    expect(program.values).toEqual({ uA: [1, 2, 3], uB: [4, 5, 6], uC: [7, 8], uD: [1, 0, 0, 1], uCube: 0, uLayers: 1 })
  })

  it('sends a vector, an array of vectors and a number only when they change - whatever kind of value brings them', () => {
    const fake = fakeGL()
    /** @type {Record<string, number>} */
    const sent = {}
    const gl = new Proxy(fake.gl, { get: (target, key) => (typeof key === 'string' && /^uniform\d/.test(key) ? (/** @type {any[]} */ ...args) => { sent[key] = (sent[key] ?? 0) + 1; return target[key](...args) } : target[key]) })
    const p = new Programs(gl).ready('vectors', [], fragment('uniform vec3 uTint;\nuniform vec3 uLamps[2];\nuniform vec2 uSize;\nuniform float uAmount;'))
    const values = () => [...fake.live].find((o) => o.kind === 'program').values
    // the same three numbers as a plain array, a Float32Array, a Float64Array and a Color-like subclass
    class Tint extends Float32Array {}
    for (const v of [[0.5, 0.25, 1], new Float32Array([0.5, 0.25, 1]), new Float64Array([0.5, 0.25, 1]), Tint.from([0.5, 0.25, 1])]) p.set('uTint', v)
    expect(sent.uniform3fv).toBe(1)
    // numbers a 32-bit float can't hold exactly: still the same the second time
    p.set('uTint', [0.1, 0.2, 0.3])
    p.set('uTint', [0.1, 0.2, 0.3])
    expect(sent.uniform3fv).toBe(2)
    p.set('uTint', [0.1, 0.2, 0.31])
    expect([sent.uniform3fv, [...values().uTint]]).toEqual([3, [0.1, 0.2, 0.31]])
    // an array of vectors is one value, all its numbers compared
    p.set('uLamps', [1, 2, 3, 4, 5, 6])
    p.set('uLamps', new Float32Array([1, 2, 3, 4, 5, 6]))
    p.set('uLamps', [1, 2, 3, 4, 5, 7])
    expect([sent.uniform3fv, [...values().uLamps]]).toEqual([5, [1, 2, 3, 4, 5, 7]])
    // a number: the same one isn't sent again, back and forth is
    for (const v of [0.5, 0.5, 0.75, 0.5, 0.5, 0]) p.set('uAmount', v)
    expect([sent.uniform1f, values().uAmount]).toEqual([4, 0])
    p.set('uSize', [10, 20])
    p.set('uSize', [10, 20])
    expect(sent.uniform2fv).toBe(1)
  })

  it('says at once when a uniform has a type nothing sets, or is an array of samplers', () => {
    const programs = new Programs(fakeGL().gl)
    expect(() => programs.ready('odd', [], fragment('uniform dvec2 uOdd;'))).toThrow("has uniform 'uOdd' of a type nothing sets")
    expect(() => programs.ready('maps', [], fragment('uniform sampler2D uMaps[2];'))).toThrow("has an array of samplers ('uMaps')")
  })

  it(`allows ${SAMPLER_UNITS} textures a draw - one of phoria2's own shaders over it is a bug, a material's hooks over it are reported`, () => {
    const programs = new Programs(fakeGL().gl)
    const samplers = (n) => Array.from({ length: n }, (_, i) => `uniform sampler2D uT${i};`).join('\n')
    expect(() => programs.ready('fifteen', [], fragment(samplers(SAMPLER_UNITS)))).not.toThrow()
    expect(() => programs.ready('sixteen', [], fragment(samplers(SAMPLER_UNITS + 1)))).toThrow(`samples 16 textures, more than the ${SAMPLER_UNITS}`)
    // a material's hooks with sixteen textures of their own: reported, drawn without them
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { gl } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const uniforms = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`uTex${i}`, pixels()]))
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(1), material: { shader: { fragment: 'base.rgb *= 1.0;', uniforms } } }))
    renderer.render(scene, camera())
    expect(warn.mock.calls.map((c) => c[0]).join('\n')).toContain('give its hooks fewer texture uniforms')
    warn.mockRestore()
  })

  it("draws a material with more maps than a draw's units without its extensions' maps, said once - and maps of one texture take one unit", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { gl } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const slots = ['map', 'roughnessMap', 'metalnessMap', 'normalMap', 'bumpMap', 'aoMap', 'emissiveMap', 'lightMap', 'iridescenceThicknessMap',
      'thicknessMap', 'transmissionMap', 'clearcoatMap', 'clearcoatRoughnessMap', 'clearcoatNormalMap', 'sheenColorMap', 'sheenRoughnessMap',
      'iridescenceMap', 'specularIntensityMap', 'specularColorMap', 'anisotropyMap', 'translucencyMap', 'translucencyColorMap']
    const effects = { transmission: 0.5, clearcoat: 1, sheen: 1, iridescence: 1, anisotropy: 0.5, translucency: 0.5 }
    const heavy = new Mesh({ geometry: box(1), material: { name: 'heavy', ...effects, ...Object.fromEntries(slots.map((s) => [s, pixels()])) } })
    const scene = new Scene()
    scene.add(heavy)
    expect(() => { renderer.render(scene, camera()); renderer.render(scene, camera()) }).not.toThrow()
    const said = warn.mock.calls.map((c) => String(c[0])).filter((w) => w.includes("material 'heavy' samples more textures"))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('drawn without transmissionMap, clearcoatMap')
    // compiled in the background, as Chrome does: too many is known only frames later, once done -
    // and drawn stripped then, its hooks (when it has them) kept
    for (const shader of [null, { fragment: 'base.rgb *= 0.9;' }]) {
      warn.mockClear()
      const fake = fakeGL({ parallel: true })
      const later = new WebGLRenderer({ canvas: fakeCanvas(fake.gl) })
      later.setSize(10, 10)
      const own = new Scene()
      own.add(new Mesh({ geometry: box(1), material: { name: 'later', shader, ...effects, ...Object.fromEntries(slots.map((s) => [s, pixels()])) } }))
      later.render(own, camera())
      fake.compiled.done = true
      expect(() => { later.render(own, camera()); later.render(own, camera()); later.render(own, camera()) }).not.toThrow()
      const words = warn.mock.calls.map((c) => String(c[0]))
      expect(words.filter((w) => w.includes("material 'later' samples more textures"))).toHaveLength(1)
      expect(words.filter((w) => /hook/i.test(w))).toEqual([])
      expect(later.info.compiling).toBe(0)
    }
    // every slot the one texture: one unit, no warning
    warn.mockClear()
    const one = pixels()
    heavy.material = { name: 'packed', ...effects, ...Object.fromEntries(slots.map((s) => [s, one])) }
    renderer.render(scene, camera())
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('samples more textures'))).toEqual([])
    warn.mockRestore()
  })
})

describe("a frame's own textures over a draw's units", () => {
  it('draws a mesh without soft shadows, then the rest in turn, rather than throwing - with no extension maps in it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { gl } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const scene = new Scene()
    // every kind of soft shadow: a depth map, a depth reader each, and the blue noise
    scene.add(new DirectionalLight({ direction: [-1, -2, -1], castShadow: true, shadowSoftness: 0.5 }))
    scene.add(new SpotLight({ position: [0, 6, 0], direction: [0, -1, 0], angle: 0.6, castShadow: true, shadowSoftness: 0.5 }))
    scene.add(new PointLight({ position: [0, 5, 0], range: 20, castShadow: true, shadowSoftness: 0.5 }))
    scene.add(new Mesh({ geometry: box(1), position: [0, 1, 0], castShadow: true }))
    // and a receiver with nine maps of its own - none of them an extension's
    const maps = ['map', 'roughnessMap', 'metalnessMap', 'normalMap', 'bumpMap', 'aoMap', 'emissiveMap', 'lightMap', 'iridescenceThicknessMap']
    scene.add(new Mesh({ geometry: plane(20), receiveShadow: true, material: { name: 'floor', iridescence: 1, ...Object.fromEntries(maps.map((m) => [m, pixels()])) } }))
    let ready = 0
    renderer.onReady = () => ready++
    renderer.render(scene, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    expect(() => { for (let i = 0; i < 3; i++) renderer.render(scene, camera()) }).not.toThrow()
    const words = warn.mock.calls.map((c) => String(c[0])).filter((w) => w.includes("material 'floor' samples more textures"))
    expect(words).toEqual([expect.stringContaining('drawn without soft shadows')])
    expect(renderer.info.compiling).toBe(0)
    warn.mockRestore()
  })
})

describe('the draw log', () => {
  it('shows each draw in its target: with FXAA, the scene into a buffer of its own, FXAA last onto the canvas', async () => {
    const { gl, drawLog } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl), fxaa: true, ambientOcclusion: true })
    renderer.setSize(64, 48)
    let ready = 0
    renderer.onReady = () => ready++
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(1) }))
    renderer.render(scene, camera())
    await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
    renderer.render(scene, camera())
    drawLog.length = 0
    renderer.render(scene, camera())
    const fxaa = drawLog.at(-1)
    expect([fxaa?.framebuffer, fxaa?.viewport]).toEqual([null, [0, 0, 64, 48]])
    // the box: its prepass at half size, then drawn into FXAA's buffer at full size
    const box3 = drawLog.filter((d) => d.call === 'drawElements')
    expect(box3.map((d) => d.viewport)).toEqual([[0, 0, 32, 24], [0, 0, 64, 48]])
    expect(box3[1].framebuffer).not.toBeNull()
    expect(box3[1].framebuffer).not.toBe(box3[0].framebuffer)
  })
})

describe('uniform names', () => {
  it('every uniform the code sets by name is declared in some shader - a misspelt name is set nowhere, without a word', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((p) => p.endsWith('.js')).map((p) => readFileSync(`src/${p}`, 'utf8'))
    const all = files.join('\n')
    const declared = new Set([...all.matchAll(/uniform\s+(?:(?:highp|mediump|lowp)\s+)?\w+\s+(\w+)/g)].map((m) => m[1]))
    // the maps' transforms are declared from a list: \`uniform mat3 \${m}Uv\`
    for (const name of [...declared]) declared.add(`${name}Uv`)
    const set = new Set([...all.matchAll(/\.set\('(u[A-Z]\w*)'/g)].map((m) => m[1]))
    expect(set.size).toBeGreaterThan(50)
    expect([...set].filter((name) => !declared.has(name))).toEqual([])
  })
})
