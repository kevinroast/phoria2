// The shader check: every shader variant the renderer can build, compiled on a real GPU. phoria2's
// shaders are assembled from #defines - material features, lights, the frame, the pass - and the
// tests never compile GLSL, so a variant no demo uses compiles for the first time on someone's
// machine; one of phoria2's own that fails stops their frame. This draws small scenes through the
// real renderer, so each program is built exactly as an app's would be:
// - every material feature alone, and every pair, for meshes, points and lines - the features come
//   from the renderer's own table (material/features.js), and one this page can't switch on fails
//   the check, so it can't fall behind;
// - each in three frames: plain; full - every light and shadow, studio light, fog, a clip with its
//   cap, an outline, ambient occlusion, the ground shadow, bloom and FXAA, and a GPU pick; and linear
//   light with an HDR environment;
// - shader hooks, instancing, the second UV set, and skinned and morphed meshes, each in those frames too;
// - GPU text: Text nodes (their glyph hook, facing the camera too) and GPU labels drawn over each frame;
// - Gaussian splats with view-dependent colour of each degree, 0 to 3 - their own programs, picked too.
// `shaders.html?only=text` (`npm run shaders -- text`) draws just the variants whose names have it.
// Every frame waits for its shaders, so each compiles now; a failure is caught, with the driver's
// log, and the check goes on. Run from shaders.html, or headless with `npm run shaders`.
import {
  AmbientLight, DirectionalLight, Fog, Geometry, Group, HemisphereLight, InstancedMesh, Lines, Mesh, PerspectiveCamera,
  PointLight, Points, RectAreaLight, ReflectionProbe, Scene, SpotLight, Text, Texture, box,
} from '../src/index.js'
import { install as installText } from '../src/text/world.js'
import { GpuLabels } from '../src/text/labels.js'
import { FEATURES } from '../src/material/features.js'
import { collect } from '../src/frame.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { Skin } from '../src/scene/deform.js'
import { checking } from '../src/webgl/selection.js'
import { Splats } from '../src/splat/Splats.js'
import { splatData } from '../src/splat/data.js'

// and every draw's defines worked out again against those its signature found (webgl/selection.js):
// two draws alike to the signature but not in their defines would share a program wrongly
checking.on = true
// every GLSL part registered before the first frame, as if each had loaded: a material waiting for
// its part is left out of a frame, and its variants would go unchecked (src/webgl/parts.js)
import { SHADOW_PARTS } from '../src/webgl/parts-shadows.js'
import { RECT_PARTS } from '../src/webgl/parts-rect.js'
import { MATERIAL_PARTS } from '../src/webgl/parts-materials.js'
import { HOOK_PARTS } from '../src/webgl/parts-hooks.js'
import { addParts } from '../src/webgl/parts.js'

addParts('shadows', SHADOW_PARTS)
addParts('rect', RECT_PARTS)
addParts('materials', MATERIAL_PARTS)
addParts('hooks', HOOK_PARTS)
// Text laid out as it would be once its code had loaded
installText(() => {})

/** @typedef {{ name: string, ok: boolean, error: string | null }} Result */
/** @type {{ done: boolean, results: Result[], programs: number, error: string | null }} */
const out = { done: false, results: [], programs: 0, error: null }
// @ts-ignore - read by scripts/shaders.mjs
window.__shaders = out
const log = /** @type {HTMLElement} */ (document.getElementById('log'))

const tex = (/** @type {object} */ o = {}) => new Texture({ image: { data: new Uint8Array([200, 180, 160, 255]), width: 1, height: 1 }, ...o })
// an HDR environment: float pixels
const hdr = new Texture({ image: { data: new Float32Array(8 * 4 * 4).fill(1), width: 8, height: 4 } })

// how to switch on each feature in the renderer's table, by its name, for each kind
/** @type {Record<string, Record<string, object>>} */
const ENABLE = {
  mesh: {
    lit: {}, unlit: { unlit: true },
    map: { map: tex() }, roughnessMap: { roughnessMap: tex() }, metalnessMap: { metalnessMap: tex() }, normalMap: { normalMap: tex() },
    bumpMap: { bumpMap: tex() }, aoMap: { aoMap: tex() }, emissiveMap: { emissiveMap: tex() }, lightMap: { lightMap: tex() }, matcap: { matcap: tex() },
    cutout: { alphaTest: 0.5, map: tex() }, glass: { transmission: 0.6 }, clearcoat: { clearcoat: 0.8 }, sheen: { sheen: 0.6 },
    brushed: { anisotropy: 0.6 }, translucent: { translucency: 0.5 }, toon: { toon: 4 }, flat: { flatShading: true }, double: { doubleSided: true },
    iridescent: { iridescence: 1 }, iridescenceThicknessMap: { iridescence: 1, iridescenceThicknessMap: tex() },
    thicknessMap: { transmission: 0.6, thickness: 0.5, thicknessMap: tex() },
    // the extensions' maps, each with its effect on
    transmissionMap: { transmission: 0.6, transmissionMap: tex() }, clearcoatMap: { clearcoat: 0.8, clearcoatMap: tex() },
    clearcoatRoughnessMap: { clearcoat: 0.8, clearcoatRoughnessMap: tex() }, clearcoatNormalMap: { clearcoat: 0.8, clearcoatNormalMap: tex() },
    sheenColorMap: { sheen: 0.6, sheenColorMap: tex() }, sheenRoughnessMap: { sheen: 0.6, sheenRoughnessMap: tex() },
    iridescenceMap: { iridescence: 1, iridescenceMap: tex() }, specularIntensityMap: { specularIntensityMap: tex() },
    specularColorMap: { specularColorMap: tex() }, anisotropyMap: { anisotropy: 0.6, anisotropyMap: tex() },
    translucencyMap: { translucency: 0.5, translucencyMap: tex() }, translucencyColorMap: { translucency: 0.5, translucencyColorMap: tex() },
    triplanar: { triplanar: 2, normalMap: tex() }, vcolor: { vertexColors: true },
    additive: { blending: 'additive', transparent: true, opacity: 0.6 }, multiply: { blending: 'multiply', transparent: true, opacity: 0.6 },
  },
  points: {
    map: { map: tex() }, sized: { sizeAttenuation: true }, vcolor: { vertexColors: true },
    additive: { blending: 'additive', transparent: true }, multiply: { blending: 'multiply', transparent: true },
  },
  lines: {
    dashed: { dash: 0.2 }, vcolor: { vertexColors: true },
    additive: { blending: 'additive', transparent: true }, multiply: { blending: 'multiply', transparent: true },
  },
}
// what each feature needs of the geometry or node beside its material
const EXTRA = /** @type {Record<string, { geometry?: object, node?: object }>} */ ({
  sprites: { geometry: { sizes: [1, 2, 1, 2] } },
  arrows: { node: { arrows: 'both' } },
})
const HOOKS = {
  mesh: { vertex: 'local += n * 0.01 * sin(uTime);', fragment: 'base.rgb *= 0.9 + 0.1 * vnoise(vUv * 4.0); normal = normalize(normal + vec3(0.0, 0.01, 0.0));', lit: 'color *= 0.95;' },
  points: { vertex: 'size *= 1.0 + 0.1 * float(index % 3);', fragment: 'base.a *= 1.0 - length(pointUv - 0.5);', lit: 'color *= 0.95;' },
  lines: { vertex: 'local.y += 0.01 * along;', fragment: 'base.rgb *= 0.5 + 0.5 * step(0.5, fract(distance * 4.0));', lit: 'color *= 0.95;' },
}

/** The features of a kind in the table, each with how to switch it on - throwing for one this page doesn't know. @param {'mesh' | 'points' | 'lines'} kind */
function featuresOf(kind) {
  const names = [...new Set(FEATURES.filter((f) => f.name && f.kinds.includes(kind)).map((f) => /** @type {string} */ (f.name)))]
  const unknown = names.filter((n) => !(n in ENABLE[kind]))
  if (unknown.length) throw new Error(`the shader check doesn't know how to switch on these ${kind} features: ${unknown.join(', ')} - add them to ENABLE in scripts/shaders-page.js`)
  const extras = kind === 'points' ? ['sprites'] : kind === 'lines' ? ['arrows'] : []
  return [...names, ...extras]
}

const positions = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]
const geometryFor = (/** @type {string} */ kind, /** @type {object} */ extra = {}) => new Geometry({
  positions, normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], uvs: [0, 0, 1, 0, 1, 1, 0, 1], uvs2: [0, 0, 1, 0, 1, 1, 0, 1],
  colors: [1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1], ...(kind === 'mesh' ? { indices: [0, 1, 2, 0, 2, 3] } : kind === 'lines' ? { indices: [0, 1, 1, 2, 2, 3] } : {}), ...extra,
})

/**
 * A drawable of a kind with the features named, in a group (for a clip), with its node options.
 * @param {'mesh' | 'points' | 'lines'} kind @param {string[]} features @param {{ hooks?: boolean, instanced?: boolean, uv2?: boolean, skinned?: boolean, morphs?: 'normals' | 'positions' }} axes
 */
function drawable(kind, features, axes) {
  const material = /** @type {Record<string, any>} */ ({})
  let geometry = {}, node = {}
  for (const f of features) {
    if (EXTRA[f]) {
      geometry = { ...geometry, ...EXTRA[f].geometry }
      node = { ...node, ...EXTRA[f].node }
    } else Object.assign(material, ENABLE[kind][f])
  }
  if (axes.hooks) material.shader = { ...HOOKS[kind], uniforms: { uAmp: 0.5, uTex: tex() }, bounds: 0.1 }
  if (axes.uv2) Object.assign(material, { aoMap: tex({ uvSet: 1 }), lightMap: tex({ uvSet: 1 }) })
  const g = kind === 'mesh' && !axes.uv2 && !axes.instanced ? box(1) : geometryFor(kind, geometry)
  if (axes.instanced) {
    const m = new InstancedMesh({ geometry: g, count: 2, material, castShadow: true, receiveShadow: true })
    m.setInstance(1, { position: [0.6, 0, 0] })
    return m
  }
  const Kind = kind === 'mesh' ? Mesh : kind === 'points' ? Points : Lines
  const made = new /** @type {any} */ (Kind)({ geometry: g, material, castShadow: true, receiveShadow: true, ...node })
  if (axes.skinned || axes.morphs) deform(made, axes)
  return made
}

/**
 * A mesh skinned to two joints, and/or given a blend shape (with normals or without) half on - as a
 * glTF model's would be - so the skinned and morphed programs compile.
 * @param {any} mesh @param {{ skinned?: boolean, morphs?: 'normals' | 'positions' }} axes
 */
function deform(mesh, axes) {
  const g = mesh.geometry.clone(), n = g.vertexCount
  mesh.geometry = g
  const joints = axes.skinned ? new Float32Array(n * 4) : null, weights = axes.skinned ? new Float32Array(n * 4) : null
  if (joints && weights) for (let v = 0; v < n; v++) {
    joints[v * 4] = v % 2
    weights[v * 4] = 1
  }
  const targets = axes.morphs ? [{ positions: new Float32Array(n * 3).fill(0.05), normals: axes.morphs === 'normals' ? new Float32Array(n * 3) : null, reach: 0.09 }] : []
  g.deform = { joints, weights, targets }
  if (axes.skinned) {
    const a = new Group(), b = new Group({ position: [0, 0.2, 0] })
    a.add(b)
    mesh.add(a)
    mesh.skin = new Skin([a, b], null)
  }
  if (axes.morphs) {
    mesh.morphWeights = new Float32Array([0.5])
    mesh.morphNames = ['grow']
  }
}

/**
 * A few splats round the middle, with view-dependent colour of this degree: enough to draw and pick.
 * @param {number} degree
 */
function splats(degree) {
  const d = splatData(8, degree)
  for (let i = 0; i < 8; i++) {
    d.positions.set([(i % 2) - 0.5, ((i >> 1) % 2) - 0.5, (i >> 2) - 0.5], i * 3)
    d.scales.fill(0.25, i * 3, i * 3 + 3)
    d.rotations.set([0, 0, 0, 1], i * 4)
    d.colors.set([0.8, 0.5, 0.3], i * 3)
    d.opacities[i] = 0.9
  }
  if (d.sh) for (let i = 0; i < d.sh.length; i++) d.sh[i] = 128 + ((i * 37) % 61) - 30
  return new Splats({ splats: d })
}

/** The frames each variant is drawn in. */
const FRAMES = {
  plain: { lights: false, effects: false, linear: false },
  full: { lights: true, effects: true, linear: false },
  linear: { lights: true, effects: false, linear: true },
}

const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('gl'))
const renderer = new WebGLRenderer({ canvas })
renderer.setSize(160, 120, 1)
const camera = new PerspectiveCamera({ position: [1.5, 1.5, 3], target: [0, 0, 0], aspect: 160 / 120 })
// a material's own code that fails is reported, not thrown - for this check, a failure all the same
const failedHooks = /** @type {string[]} */ ([])
const warn = console.warn
console.warn = (...a) => {
  const text = a.join(' ')
  if (/didn't compile|failed to compile|nothing sets|more than the/.test(text)) failedHooks.push(text)
  warn(...a)
}

/** @param {Scene} scene @param {'plain' | 'full' | 'linear'} frame */
function dress(scene, frame) {
  const f = FRAMES[frame]
  if (f.lights) {
    scene.add(new AmbientLight({ intensity: 0.2 }), new HemisphereLight({ intensity: 0.3 }))
    scene.add(new DirectionalLight({ direction: [-1, -2, -1], castShadow: true }))
    scene.add(new PointLight({ position: [1, 2, 1], range: 6, castShadow: true }))
    scene.add(new SpotLight({ position: [-1, 3, 1], range: 8, angle: 0.6, castShadow: true, target: [0, 0, 0] }))
    scene.fog = new Fog({ color: '#888888', near: 1, far: 20 })
  }
  scene.environment = frame === 'linear' ? hdr : frame === 'full' ? 'studio' : 'none'
  scene.background = frame === 'linear' ? hdr : null
}

/**
 * A GPU label's batch, to draw over a frame: haloed, with a leader's dot - both of the text pass's
 * programs.
 */
function labelBatch() {
  const labels = new GpuLabels(null)
  const style = { place: 'center', offset: [0, 0], className: '', priority: 0, overlap: 'show', occlude: false, leader: true, edge: null, minScale: 0,
    render: 'gpu', font: '', color: '#ffffff', halo: { color: '#000000', width: 1, blur: 1 } }
  const label = /** @type {any} */ ({ key: 'label', text: 'Ag', style, ndc: [0, 0], depth: 0.5, visible: true, scale: 1, position: [0, 0, 0] })
  const { items } = labels.measure([label], 120)
  labels.arrange(items, 160, 120)
  return labels.batch(items, 160, 120)
}

/** Draw one variant in one frame, every pass it has; returns the error, if any. */
async function draw(/** @type {string} */ name, /** @type {() => any} */ make, /** @type {'plain' | 'full' | 'linear'} */ frame, /** @type {(scene: Scene) => void} */ light = () => {}, /** @type {any} */ text = null) {
  const scene = new Scene()
  dress(scene, frame)
  light(scene)
  const f = FRAMES[frame]
  const holder = scene.add(new Group(f.effects ? { clip: { normal: [0, 0, 1], offset: 0.2, cap: '#ff0000' } } : {}))
  const node = holder.add(make())
  if (f.effects) node.outline = '#00ff00'
  renderer.bloom = f.effects
  renderer.fxaa = f.effects
  renderer.ambientOcclusion = f.effects
  renderer.groundShadow = f.effects
  failedHooks.length = 0
  try {
    scene.updateWorldTree()
    const frameDescription = collect(scene, camera)
    renderer.renderFrame(frameDescription, { wait: true, linear: f.linear, text })
    // GPU labels left out (their drawing not loaded) would pass without being checked
    if (text && !renderer.info.glyphs) throw new Error('the GPU labels were not drawn')
    // splats left out while their drawing loads would pass without being checked
    if (node.isSplats && renderer.info.compiling) throw new Error('the splats were not drawn - their code had not loaded')
    if (f.effects) renderer.pick(frameDescription, 80, 60)
    if (failedHooks.length) throw new Error(failedHooks.join('\n'))
    return null
  } catch (e) {
    return String(/** @type {any} */ (e)?.message ?? e).slice(0, 2400)
  }
}

/** Load every pass's code first: draw everything once and wait until nothing is still loading. */
async function loadEverything() {
  const scene = new Scene()
  dress(scene, 'full')
  const m = scene.add(new Mesh({ geometry: box(1), outline: '#00ff00', castShadow: true }))
  scene.updateWorldTree()
  Object.assign(renderer, { bloom: true, fxaa: true, ambientOcclusion: true, groundShadow: true })
  // GPU labels' drawing loads the first time a frame has them
  const text = labelBatch()
  for (let i = 0; i < 100; i++) {
    const frame = collect(scene, camera)
    renderer.renderFrame(frame, { text })
    const picked = renderer.pick(frame, 80, 60)
    // passes, bloom, effects and the picker in
    if (picked !== undefined && i > 3) break
    await new Promise((r) => setTimeout(r, 50))
  }
  scene.remove(m)
  // and the splats' drawing, loaded the first time a frame has them - drawn alone, unpicked, and
  // a failure let go: their variants below draw them again, each reporting its own
  const s = scene.add(splats(0))
  Object.assign(renderer, { bloom: false, fxaa: false, ambientOcclusion: false, groundShadow: false })
  for (let i = 0; i < 100; i++) {
    try {
      renderer.renderFrame(collect(scene, camera))
    } catch {
      break
    }
    if (!renderer.info.compiling) break
    await new Promise((r) => setTimeout(r, 50))
  }
  scene.remove(s)
}

try {
  await loadEverything()
  /** @type {[string, () => any][]} */
  const variants = []
  for (const kind of /** @type {const} */ (['mesh', 'points', 'lines'])) {
    const features = featuresOf(kind)
    variants.push([`${kind}`, () => drawable(kind, [], {})])
    for (let i = 0; i < features.length; i++) {
      variants.push([`${kind} ${features[i]}`, () => drawable(kind, [features[i]], {})])
      for (let j = i + 1; j < features.length; j++) variants.push([`${kind} ${features[i]}+${features[j]}`, () => drawable(kind, [features[i], features[j]], {})])
    }
    // every feature at once, and each axis
    variants.push([`${kind} everything`, () => drawable(kind, features.filter((f) => f !== 'unlit' && f !== 'multiply'), {})])
    variants.push([`${kind} hooks`, () => drawable(kind, [], { hooks: true })])
    variants.push([`${kind} hooks+everything`, () => drawable(kind, features.filter((f) => f !== 'unlit' && f !== 'multiply'), { hooks: true })])
  }
  variants.push(['mesh instanced', () => drawable('mesh', [], { instanced: true })])
  variants.push(['mesh instanced+hooks+cutout', () => drawable('mesh', ['cutout'], { instanced: true, hooks: true })])
  variants.push(['mesh uv2', () => drawable('mesh', ['map'], { uv2: true })])
  variants.push(['mesh uv2+triplanar+cutout', () => drawable('mesh', ['triplanar', 'cutout'], { uv2: true })])
  // glTF skins and blend shapes, posed in the vertex shader - in every pass, so their shadows and picks
  const solid = featuresOf('mesh').filter((f) => f !== 'unlit' && f !== 'multiply')
  variants.push(['mesh skinned', () => drawable('mesh', [], { skinned: true })])
  variants.push(['mesh morphed', () => drawable('mesh', [], { morphs: 'positions' })])
  variants.push(['mesh morphed with normals', () => drawable('mesh', [], { morphs: 'normals' })])
  variants.push(['mesh skinned+morphed+everything', () => drawable('mesh', solid, { skinned: true, morphs: 'normals' })])
  variants.push(['mesh skinned+morphed+hooks+cutout', () => drawable('mesh', ['cutout'], { skinned: true, morphs: 'positions', hooks: true })])
  // GPU text: Text's glyph hook, in its plane and facing the camera (a vertex hook too), haloed
  variants.push(['text', () => new Text({ text: 'Ag', size: 0.5 })])
  variants.push(['text facing camera+halo', () => new Text({ text: 'Ag', size: 0.5, facing: 'camera', halo: '#000000' })])
  // Gaussian splats: a program for each degree of view-dependent colour, in each frame - linear output
  // in two - and the picker's
  for (const degree of [0, 1, 2, 3]) variants.push([`splats sh${degree}`, () => splats(degree)])
  // GPU labels over the frame: the text pass's own two programs
  const labels = labelBatch()

  // Lights whose code is compiled only when a scene has them - rect-area lights, soft shadows - drawn
  // once each in the full frame, with only the features their code meets, rather than added to every
  // variant above (each would compile their code again: minutes more for nothing new).
  const rect = (/** @type {object} */ o = {}) => (/** @type {Scene} */ scene) => scene.add(new RectAreaLight({ position: [1, 3, -1], width: 1.5, height: 0.8, target: [0, 0, 0], ...o }))
  const soft = (/** @type {Scene} */ scene) => {
    for (const light of scene.children) if (/** @type {any} */ (light).castShadow && /** @type {any} */ (light).lightKind) /** @type {any} */ (light).shadowSoftness = 0.5
  }
  // a reflection probe: its picture taken, then the mesh lit by it - whole scene's, and fitted to a box
  const probe = (/** @type {object} */ o = {}) => (/** @type {Scene} */ scene) => scene.add(new ReflectionProbe({ position: [0, 2, 0], resolution: 32, ...o }))
  // the features the rect light's code has its own paths for
  const meets = ['clearcoat', 'sheen', 'toon', 'translucent', 'brushed', 'iridescent', 'double', 'flat']
  const everything = featuresOf('mesh').filter((f) => f !== 'unlit' && f !== 'multiply')
  /** @type {[string, () => any, (scene: Scene) => void][]} */
  const lit = [
    ['rect', () => drawable('mesh', [], {}), rect()],
    ...meets.map((f) => /** @type {[string, () => any, (scene: Scene) => void]} */ ([`rect ${f}`, () => drawable('mesh', [f], {}), rect()])),
    ['rect everything', () => drawable('mesh', everything, {}), rect()],
    ['rect hooks+everything', () => drawable('mesh', everything, { hooks: true }), rect()],
    ['rect instanced', () => drawable('mesh', [], { instanced: true }), rect()],
    // its shadow: the soft spot lookup, beside the plain spot light's
    ['rect shadow', () => drawable('mesh', [], {}), rect({ castShadow: true })],
    ['rect shadow translucent', () => drawable('mesh', ['translucent'], {}), rect({ castShadow: true })],
    ['rect shadow everything', () => drawable('mesh', everything, {}), rect({ castShadow: true })],
    ['probe', () => drawable('mesh', [], {}), probe()],
    ['probe box', () => drawable('mesh', [], {}), probe({ bounds: { min: [-5, -5, -5], max: [5, 5, 5] } })],
    ['probe everything', () => drawable('mesh', everything, {}), probe()],
    ['probe hooks+everything', () => drawable('mesh', everything, { hooks: true }), probe()],
    ['probe instanced', () => drawable('mesh', [], { instanced: true }), probe()],
    // soft shadows from the sun, the spot and the point light
    ['soft shadows', () => drawable('mesh', [], {}), soft],
    ['soft shadows translucent', () => drawable('mesh', ['translucent'], {}), soft],
    ['soft shadows everything', () => drawable('mesh', everything, {}), soft],
    ['soft shadows and rect shadow everything', () => drawable('mesh', everything, {}), (scene) => { soft(scene); rect({ castShadow: true })(scene) }],
  ]

  // just those asked for: shaders.html?only=text
  const only = new URLSearchParams(location.search).get('only')
  const wanted = (/** @type {string} */ name) => !only || name.includes(only)
  const drawn = variants.filter(([name]) => wanted(name)), lights = lit.filter(([name]) => wanted(name))
  const total = drawn.length * Object.keys(FRAMES).length + lights.length + (wanted('text labels') ? 3 : 0)
  let n = 0
  if (wanted('text labels')) {
    for (const frame of /** @type {const} */ (['plain', 'full', 'linear'])) {
      const error = await draw('text labels', () => new Group(), frame, () => {}, labels)
      out.results.push({ name: `text labels (${frame})`, ok: !error, error })
    }
  }
  for (const [name, make] of drawn) {
    for (const frame of /** @type {const} */ (['plain', 'full', 'linear'])) {
      const error = await draw(name, make, frame)
      out.results.push({ name: `${name} (${frame})`, ok: !error, error })
      if (++n % 25 === 0) {
        log.textContent = `${n} of ${total}`
        await new Promise((r) => setTimeout(r, 0))
      }
    }
  }
  for (const [name, make, light] of lights) {
    const error = await draw(name, make, 'full', light)
    out.results.push({ name: `${name} (full)`, ok: !error, error })
  }
  out.programs = renderer.info.programs
  const failed = out.results.filter((r) => !r.ok)
  log.textContent = `${out.results.length} variants drawn, ${out.programs} programs compiled; ${failed.length} failed\n\n${failed.map((r) => `${r.name}\n${r.error}`).join('\n\n')}`
} catch (e) {
  out.error = String(/** @type {any} */ (e)?.stack ?? e)
  log.textContent = out.error
}
out.done = true
