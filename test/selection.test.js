// Which program a draw uses (webgl/selection.js): a draw is told apart by a number, its signature,
// and the frame's first draw with each signature works out the defines for the rest. So the signature
// must tell apart everything the defines do - checked here over many kinds of draw, with
// `checking.on` working every draw's defines out again and comparing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectionalLight, Fog, Geometry, Group, InstancedMesh, Mesh, PerspectiveCamera, Scene, SpotLight, Texture, box } from '../src/index.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { checking } from '../src/webgl/selection.js'
import { fakeCanvas, fakeGL } from './fakes.js'

const camera = () => new PerspectiveCamera({ position: [0, 2, 10], target: [0, 0, 0], aspect: 1 })
/** A 1-pixel texture, on the first UV set or the second. @param {0 | 1} [uvSet] */
const tex = (uvSet = 0) => new Texture({ image: { data: new Uint8Array(4), width: 1, height: 1 }, uvSet })

/** A box's geometry, with a second UV set or vertex colours as asked. @param {{ uvs2?: boolean, colors?: boolean }} o */
function shape({ uvs2 = false, colors = false } = {}) {
  const b = box(1), n = b.vertexCount
  return new Geometry({
    positions: b.positions, normals: /** @type {Float32Array} */ (b.normals), uvs: /** @type {Float32Array} */ (b.uvs), indices: /** @type {any} */ (b.indices),
    ...(uvs2 ? { uvs2: /** @type {Float32Array} */ (b.uvs) } : {}),
    ...(colors ? { colors: new Float32Array(n * 3).fill(0.5) } : {}),
  })
}

/** Render a scene twice with checking on - throwing if two draws with one signature want different defines. @param {Scene} scene @param {object} [options] */
async function check(scene, options = {}) {
  const { gl } = fakeGL()
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl), ...options })
  renderer.setSize(32, 32)
  // drawn until nothing is left compiling or loading - every draw chosen its program
  await vi.waitFor(() => {
    renderer.render(scene, camera())
    expect(renderer.info.compiling).toBe(0)
  })
  renderer.render(scene, camera())
  return renderer
}

beforeEach(() => { checking.on = true })
afterEach(() => { checking.on = false })

describe("a draw's program", () => {
  it('is told apart from another by its signature whenever their defines differ - across materials, shapes, placings, shadows, fog and glass', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const materials = [
      {}, { map: tex() }, { map: tex(1) }, { map: tex(), aoMap: tex(1) }, { map: tex(1), aoMap: tex() },
      // maps a feature doesn't read, on either UV set: an unlit material's lit maps, a coat's maps without a coat
      { unlit: true, map: tex(), roughnessMap: tex(), emissiveMap: tex(1) },
      { unlit: true, map: tex(), emissiveMap: tex(), lightMap: tex(1) },
      { clearcoatMap: tex(1), specularColorMap: tex() }, { specularColorMap: tex(1) },
      { clearcoat: 1, clearcoatMap: tex(1), clearcoatRoughnessMap: tex(1) },
      // one texture in several slots: one sampler
      ...(() => { const orm = tex(); return [{ roughnessMap: orm, metalnessMap: orm, aoMap: orm }, { roughnessMap: tex(), metalnessMap: tex(), aoMap: tex() }] })(),
      { blending: 'additive', transparent: true }, { blending: 'multiply', transparent: true }, { fog: false },
      { vertexColors: true }, { transmission: 1, thickness: 0.5 }, { transmission: 1, doubleSided: true },
      { shader: { fragment: 'base.rgb *= 0.9;' } }, { alphaTest: 0.5, map: tex() },
    ]
    const shapes = [shape(), shape({ uvs2: true }), shape({ colors: true }), shape({ uvs2: true, colors: true })]
    const scene = new Scene({ fog: new Fog({ color: '#888888', near: 1, far: 50 }) })
    scene.add(new DirectionalLight({ direction: [-1, -2, -1], castShadow: true, shadowSoftness: 0.5 }))
    scene.add(new SpotLight({ position: [0, 6, 0], direction: [0, -1, 0], angle: 0.6, castShadow: true }))
    const cut = scene.add(new Group({ clip: { normal: [1, 0, 0], offset: 0 } }))
    let x = 0
    for (const m of materials) {
      for (const geometry of shapes) {
        const at = /** @type {[number, number, number]} */ ([(x++ % 10) - 5, 0, -Math.floor(x / 10)])
        scene.add(new Mesh({ geometry, material: m, position: at, receiveShadow: true, castShadow: true }))
        scene.add(new Mesh({ geometry, material: m, position: at, receiveShadow: false }))
        cut.add(new Mesh({ geometry, material: m, position: at, receiveShadow: true }))
        scene.add(new InstancedMesh({ geometry, material: m, count: 2, instances: [{ position: at }, { position: [at[0], 1, at[2]] }] }))
      }
    }
    const renderer = await check(scene, { ambientOcclusion: true })
    expect(renderer.info.drawCalls).toBeGreaterThan(materials.length * shapes.length * 3)
  })

  it('reads each map from the UV set it is on, for materials whose unread maps sit apart - the signature names only the maps read', async () => {
    // both read only a specular colour map - A's on the second UV set; B's on the first, with a coat's
    // map on the second that nothing reads without a coat. Their first maps sit at the same place in
    // the list, which the signature used to go by - and one took the other's program, reading its
    // specular colour from the wrong UVs
    const scene = new Scene()
    const geometry = shape({ uvs2: true })
    scene.add(new Mesh({ geometry, material: { specularColorMap: tex(1) } }))
    scene.add(new Mesh({ geometry, material: { clearcoatMap: tex(1), specularColorMap: tex() } }))
    expect((await check(scene)).info.drawCalls).toBe(2)
  })
})

// A material's memo - its features, the maps it reads, its part of a draw's signature - is kept from
// frame to frame. So it must be made again whenever what it follows from changes: each of these
// changes one such thing between frames, and looks at the defines the next frame draws with.
describe("a material's memo, kept from frame to frame", () => {
  /** A program's defines: the lines its vertex shader starts with. @param {any} program */
  const definesOf = (program) => {
    const lines = program.shaders[0].source.split('\n').slice(1)
    return lines.slice(0, lines.findIndex((/** @type {string} */ l) => !l.startsWith('#define '))).map((/** @type {string} */ l) => l.slice(8))
  }
  /** A renderer, and the defines each mesh of a scene is drawn with once nothing is left compiling. */
  const drawing = () => {
    const fake = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(fake.gl) })
    renderer.setSize(32, 32)
    const draw = async (/** @type {Scene} */ scene) => {
      await vi.waitFor(() => {
        renderer.render(scene, camera())
        expect(renderer.info.compiling).toBe(0)
      })
      fake.drawLog.length = 0
      renderer.render(scene, camera())
      return fake.drawLog.filter((d) => d.call === 'drawElements').map((d) => definesOf(d.program))
    }
    return { renderer, draw }
  }
  const lit = () => {
    const scene = new Scene()
    scene.add(new DirectionalLight({ direction: [0, -1, -1] }))
    return scene
  }

  it('follows the material: lit or not, a map given and taken away', async () => {
    const scene = lit(), { draw } = drawing()
    const mesh = scene.add(new Mesh({ geometry: shape(), material: { color: '#888888' } }))
    let [d] = await draw(scene)
    expect([d.includes('LIT'), d.includes('MAP')]).toEqual([true, false])
    // drawn again, unchanged: the same
    expect((await draw(scene))[0]).toEqual(d)
    mesh.material.unlit = true
    ;[d] = await draw(scene)
    expect(d.includes('LIT')).toBe(false)
    mesh.material.unlit = false
    mesh.material.map = tex()
    ;[d] = await draw(scene)
    expect([d.includes('LIT'), d.includes('MAP')]).toEqual([true, true])
    mesh.material.map = null
    ;[d] = await draw(scene)
    expect(d.includes('MAP')).toBe(false)
  })

  // In these a twin is drawn beside the material that changes - the same features, unchanged. A frame
  // finds each signature's program from the first draw that has it, so a memo left as it was would
  // give the two one signature, and one of them the other's program.
  it('follows a map moved to the second UV set, and two slots given one texture - beside a twin left alone', async () => {
    const scene = lit(), { draw } = drawing()
    const geometry = shape({ uvs2: true })
    const map = tex(), rough = tex(), metal = tex()
    const mesh = scene.add(new Mesh({ geometry, position: [-1, 0, 0], material: { map, roughnessMap: rough, metalnessMap: metal } }))
    const twin = scene.add(new Mesh({ geometry, position: [1, 0, 0], material: { map: tex(), roughnessMap: tex(), metalnessMap: tex() } }))
    /** What each is drawn with: on the second UV set? sharing a sampler? */
    const both = async () => {
      const seen = new Map()
      for (const d of await draw(scene)) seen.set(`${d.includes('UV2')}/${d.some((x) => x.includes('_FROM'))}`, (seen.get(`${d.includes('UV2')}/${d.some((x) => x.includes('_FROM'))}`) ?? 0) + 1)
      return Object.fromEntries(seen)
    }
    expect(await both()).toEqual({ 'false/false': 2 })
    // the same texture, now read from the second set - nothing about the material's slots changed
    map.uvSet = 1
    expect(await both()).toEqual({ 'true/false': 1, 'false/false': 1 })
    map.uvSet = 0
    expect(await both()).toEqual({ 'false/false': 2 })
    // metalness now the roughness's texture: one sampler for both
    mesh.material.metalnessMap = rough
    expect(await both()).toEqual({ 'false/true': 1, 'false/false': 1 })
    // and apart again
    mesh.material.metalnessMap = metal
    expect(await both()).toEqual({ 'false/false': 2 })
    expect(twin.material.metalnessMap).not.toBe(twin.material.roughnessMap)
  })

  it('follows the material leaving the fog - beside a twin still in it', async () => {
    const scene = lit(), { draw } = drawing()
    scene.fog = new Fog({ color: '#ffffff', density: 0.05 })
    const mesh = scene.add(new Mesh({ geometry: shape(), position: [-1, 0, 0], material: { color: '#888888' } }))
    scene.add(new Mesh({ geometry: shape(), position: [1, 0, 0], material: { color: '#777777' } }))
    const fogged = async () => (await draw(scene)).filter((d) => d.includes('FOG')).length
    expect(await fogged()).toBe(2)
    mesh.material.fog = false
    expect(await fogged()).toBe(1)
    mesh.material.fog = true
    expect(await fogged()).toBe(2)
  })

  it('follows shader hooks given to a material, changed and taken away', async () => {
    const scene = lit(), { draw } = drawing()
    const mesh = scene.add(new Mesh({ geometry: shape(), material: { color: '#888888' } }))
    const hooks = async () => (await draw(scene))[0].filter((d) => d.startsWith('HOOK'))
    expect(await hooks()).toEqual([])
    mesh.material.shader = { fragment: 'diffuse.rgb *= 0.5;' }
    const first = await hooks()
    expect(first.includes('HOOK_FRAGMENT')).toBe(true)
    // other GLSL: another set of hooks, with its own number
    mesh.material.shader = { fragment: 'diffuse.rgb *= 0.25;', vertex: 'local.y += 0.1;' }
    const second = await hooks()
    expect([second.includes('HOOK_FRAGMENT'), second.includes('HOOK_VERTEX')]).toEqual([true, true])
    expect(second.find((d) => d.startsWith('HOOKS '))).not.toBe(first.find((d) => d.startsWith('HOOKS ')))
    mesh.material.shader = null
    expect(await hooks()).toEqual([])
  })

  it('is one material in two renderers and two scenes: each drawing has its own programs', async () => {
    const material = new Mesh({ geometry: shape(), material: { color: '#888888' } }).material
    const one = lit(), two = lit()
    two.add(new DirectionalLight({ direction: [1, -1, 0] }))
    one.add(new Mesh({ geometry: shape(), material }))
    two.add(new Mesh({ geometry: shape(), material }))
    const a = drawing(), b = drawing()
    const lights = (/** @type {string[]} */ d) => d.find((x) => x.startsWith('NUM_DIRECTIONAL'))
    // turn about, several times: one light in the first scene, two in the second
    for (let i = 0; i < 3; i++) {
      expect(lights((await a.draw(one))[0])).toBe('NUM_DIRECTIONAL 1')
      expect(lights((await b.draw(two))[0])).toBe('NUM_DIRECTIONAL 2')
    }
    // and one renderer drawing both scenes in turn
    for (let i = 0; i < 3; i++) {
      expect(lights((await a.draw(two))[0])).toBe('NUM_DIRECTIONAL 2')
      expect(lights((await a.draw(one))[0])).toBe('NUM_DIRECTIONAL 1')
    }
  })

  it('draws a frame collected once as often as asked', async () => {
    const { collect } = await import('../src/frame.js')
    const scene = lit(), { renderer, draw } = drawing()
    scene.add(new Mesh({ geometry: shape(), material: { color: '#888888' } }))
    const [first] = await draw(scene)
    scene.updateWorldTree()
    const frame = collect(scene, camera())
    renderer.renderFrame(frame)
    renderer.renderFrame(frame)
    expect(renderer.info.drawCalls).toBe(1)
    expect((await draw(scene))[0]).toEqual(first)
  })
})
