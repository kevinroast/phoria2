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
