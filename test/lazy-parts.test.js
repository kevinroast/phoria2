// GLSL loaded the first time it's wanted (src/webgl/parts.js): the lit shader's bigger optional
// blocks live in modules of their own and fill its `#pragma part` lines. Every other test starts
// with all of them registered (test/setup.js); these forget them, to see a material wait for its
// part, the part load, and the material drawn - and put them back after.
import { afterEach, describe, expect, it } from 'vitest'
import { Material, Mesh, PerspectiveCamera, Scene, WebGLRenderer, box } from '../src/index.js'
import { loadsInFlight } from '../src/lazy.js'
import { addParts, forgetParts, hasParts, holds, onParts, partText, withParts } from '../src/webgl/parts.js'
import { shaderSource } from '../src/webgl/shaders.js'
import { MATERIAL_PARTS } from '../src/webgl/parts-materials.js'
import { HOOK_PARTS } from '../src/webgl/parts-hooks.js'
import { SHADOW_PARTS } from '../src/webgl/parts-shadows.js'
import { RECT_PARTS } from '../src/webgl/parts-rect.js'
import { hookFor } from '../src/webgl/hooks.js'
import { fakeCanvas, fakeGL } from './fakes.js'

const ALL = { materials: MATERIAL_PARTS, hooks: HOOK_PARTS, shadows: SHADOW_PARTS, rect: RECT_PARTS }
const restore = () => {
  for (const [group, parts] of Object.entries(ALL)) addParts(/** @type {any} */ (group), parts)
}
afterEach(restore)

/** The `#pragma part` lines in the shaders' own source, by name. */
async function markers() {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../src/webgl/shaders.js', import.meta.url), 'utf8')
  return [...source.matchAll(/^#pragma part ([\w-]+)$/gm)].map((m) => m[1])
}

/** A renderer drawing one box of a material; each frame's draw calls and compiling count. */
function oneBox(material) {
  const { gl } = fakeGL()
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
  renderer.setSize(64, 64)
  let ready = 0
  renderer.onReady = () => ready++
  const scene = new Scene()
  scene.add(new Mesh({ geometry: box(), material }))
  const camera = new PerspectiveCamera({ position: [0, 2, 5], target: [0, 0, 0], aspect: 1 })
  const frame = () => {
    renderer.render(scene, camera)
    return { drawCalls: renderer.info.drawCalls, compiling: renderer.info.compiling }
  }
  return { frame, ready: () => ready }
}

describe('GLSL parts', () => {
  it('every #pragma part line in the shaders names a part, and every part fills exactly one line', async () => {
    const lines = await markers()
    // (the hook functions are spliced in by hooks.js, with each hook's own code - no line of their own)
    const names = Object.entries(ALL).filter(([group]) => group !== 'hooks').flatMap(([, parts]) => Object.keys(parts))
    expect([...lines].sort()).toEqual([...names].sort())
    expect(new Set(lines).size).toBe(lines.length)
    for (const name of [...names, 'hook-helpers']) expect(partText(name).length).toBeGreaterThan(50)
  })

  it('fills its lines in a source, and leaves a line whose group is not here empty', () => {
    expect(withParts('a\n#pragma part clearcoat\nb')).toBe(`a\n${MATERIAL_PARTS.clearcoat}\nb`)
    forgetParts()
    expect(withParts('a\n#pragma part clearcoat\nb')).toBe('a\n\nb')
    // a source with none is the same string
    const plain = 'void main() {}'
    expect(withParts(plain)).toBe(plain)
  })

  it('fills a part only for a program whose defines turn it on - its text the same whatever else has loaded', () => {
    const coat = 'a\n#ifdef CLEARCOAT\n#pragma part clearcoat\n#endif\nb'
    expect(withParts(coat, ['LIT', 'CLEARCOAT'])).toBe(`a\n#ifdef CLEARCOAT\n${MATERIAL_PARTS.clearcoat}\n#endif\nb`)
    expect(withParts(coat, ['LIT', 'CLEARCOAT_MAP'])).toBe('a\n#ifdef CLEARCOAT\n\n#endif\nb')
    // no defines given: filled, as a source with no condition before its line is
    expect(withParts(coat)).toContain(MATERIAL_PARTS.clearcoat)

    // a plain lit mesh under a sun's shadow: the same text with only the shadows' parts here, and
    // with every group here - the first glass on a page doesn't make it another program
    const defines = ['LIT', 'NUM_DIRECTIONAL 1', 'NUM_PUNCTUAL 0', 'SHADOW']
    forgetParts()
    addParts('shadows', SHADOW_PARTS)
    const alone = shaderSource('mesh', [...defines, 'NUM_RECT 0'])
    restore()
    expect(shaderSource('mesh', [...defines, 'NUM_RECT 0'])).toEqual(alone)
    expect(alone[1]).toContain(SHADOW_PARTS.shadow)
    for (const part of [MATERIAL_PARTS.clearcoat, MATERIAL_PARTS.sheen, RECT_PARTS['rect-lights'], SHADOW_PARTS['spot-shadows']]) expect(alone[1]).not.toContain(part)
    // and each part there for the defines that ask for it
    const has = (/** @type {string[]} */ extra, /** @type {string} */ part) => shaderSource('mesh', [...defines, ...extra])[1].includes(part)
    expect(has(['NUM_RECT 0', 'CLEARCOAT'], MATERIAL_PARTS.clearcoat)).toBe(true)
    expect(has(['NUM_RECT 0', 'SHEEN'], MATERIAL_PARTS.sheen)).toBe(true)
    expect(has(['NUM_RECT 2'], RECT_PARTS['rect-lights'])).toBe(true)
    expect(has(['NUM_RECT 0', 'SPOT_SHADOWS'], SHADOW_PARTS['spot-shadows'])).toBe(true)
    expect(has(['NUM_RECT 0', 'POINT_SHADOW_SOFT'], SHADOW_PARTS['shadow-soft'])).toBe(true)
    expect(has(['NUM_RECT 0'], SHADOW_PARTS['shadow-soft'])).toBe(false)
  })

  it('knows the condition every part is written inside - each directly after an #if of a form it reads', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('../src/webgl/shaders.js', import.meta.url), 'utf8').split('\n')
    const forms = [/^#ifdef \w+$/, /^#if \w+ > 0$/, /^#if defined\(\w+\)(?: \|\| defined\(\w+\))*$/]
    let parts = 0
    source.forEach((line, i) => {
      if (!line.startsWith('#pragma part ')) return
      parts++
      // a condition of another form would be taken as always holding: its part filled into every program
      expect(forms.some((form) => form.test(source[i - 1])), `${line} follows '${source[i - 1]}'`).toBe(true)
      expect(source[i + 1].startsWith('#endif'), `${line} is followed by '${source[i + 1]}'`).toBe(true)
    })
    expect(parts).toBe((await markers()).length)

    expect(holds('#ifdef SHADOW', ['LIT', 'SHADOW'])).toBe(true)
    // a define's name is matched whole: SHADOW_SOFT isn't SHADOW, nor NUM_RECT 2 a define called NUM
    expect(holds('#ifdef SHADOW', ['LIT', 'SHADOW_SOFT'])).toBe(false)
    expect(holds('#ifdef NUM', ['NUM_RECT 2'])).toBe(false)
    expect(holds('#if NUM_RECT > 0', ['NUM_RECT 2'])).toBe(true)
    expect(holds('#if NUM_RECT > 0', ['NUM_RECT 0'])).toBe(false)
    expect(holds('#if NUM_RECT > 0', ['LIT'])).toBe(false)
    expect(holds('#if defined(SHADOW_SOFT) || defined(SPOT_SHADOWS_SOFT) || defined(POINT_SHADOW_SOFT)', ['SPOT_SHADOWS_SOFT'])).toBe(true)
    expect(holds('#if defined(SHADOW_SOFT) || defined(SPOT_SHADOWS_SOFT)', ['SHADOW'])).toBe(false)
    // one it can't read is taken to hold: filled, as before
    expect(holds('#if defined(A) && !defined(B)', [])).toBe(true)
  })

  it("gives a page's later contexts the renderer's modules at once - no first frame, or program, without them", async () => {
    const { DirectionalLight, plane } = await import('../src/index.js')
    const { vi } = await import('vitest')
    /** A renderer of its own context drawing a box in a sun's shadow: each frame's shadow maps and lit programs. */
    const shadowed = () => {
      const { gl, sources } = fakeGL()
      const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
      renderer.setSize(64, 64)
      const scene = new Scene()
      scene.add(new DirectionalLight({ direction: [-1, -2, -1], castShadow: true }))
      scene.add(new Mesh({ geometry: plane({ width: 10, depth: 10 }), receiveShadow: true }))
      scene.add(new Mesh({ geometry: box(), position: [0, 1, 0], castShadow: true, receiveShadow: true }))
      const camera = new PerspectiveCamera({ position: [0, 4, 8], target: [0, 0, 0], aspect: 1 })
      let ready = 0
      renderer.onReady = () => ready++
      const frame = () => {
        renderer.render(scene, camera)
        // the lit programs made so far: with the shadow's lookup, and without
        const lit = sources.filter((s) => s.includes('#define LIT') && s.includes('gl_FragColor') === false && /void main/.test(s) && !s.includes('gl_Position'))
        return { maps: renderer.info.shadowMaps, shadowed: lit.filter((s) => /#define SHADOW\n/.test(s)).length, plain: lit.filter((s) => !/#define SHADOW\n/.test(s)).length }
      }
      return { frame, ready: () => ready }
    }
    // the page's first: its first frame has no shadow - a lit program without one - until the code arrives
    const first = shadowed()
    expect(first.frame()).toEqual({ maps: 0, shadowed: 0, plain: 1 })
    await vi.waitFor(() => expect(first.ready()).toBeGreaterThan(0))
    expect(first.frame()).toMatchObject({ maps: 1, shadowed: 1 })
    // the next context on the page: the shadow in its first frame, and no program made without it
    const second = shadowed()
    expect(second.frame()).toEqual({ maps: 1, shadowed: 1, plain: 0 })
    // two contexts that both ask before the code is here are each told, and each draws its shadow
    const { forgetModules } = await import('../src/webgl/context.js')
    forgetModules()
    const a = shadowed(), b = shadowed()
    expect([a.frame().maps, b.frame().maps]).toEqual([0, 0])
    await vi.waitFor(() => expect(a.ready() && b.ready()).toBeTruthy())
    expect([a.frame().maps, b.frame().maps]).toEqual([1, 1])
  })

  it('loads a group the first time it is wanted, once, and tells its listeners when it is in', async () => {
    forgetParts()
    let heard = 0
    const stop = onParts(() => heard++)
    expect(hasParts('materials')).toBe(false)
    // asking again while it loads starts nothing more
    expect(hasParts('materials')).toBe(false)
    await loadsInFlight()
    expect(hasParts('materials')).toBe(true)
    expect(partText('iridescence')).toBe(MATERIAL_PARTS.iridescence)
    expect(heard).toBe(1)
    stop()
  })

  it('shadows and rect lights come with the modules that need them - not loaded on their own', () => {
    forgetParts()
    expect(hasParts('shadows')).toBe(false)
    expect(hasParts('rect')).toBe(false)
    expect(loadsInFlight()).toBeNull()
  })

  it('a material whose part is loading waits, as one still compiling, and is drawn when it arrives', async () => {
    forgetParts()
    const clearcoat = oneBox(new Material({ color: '#c0392b', clearcoat: 1 }))
    expect(clearcoat.frame()).toEqual({ drawCalls: 0, compiling: 1 })
    await loadsInFlight()
    // its renderer heard - its context listens for parts - so the View draws it
    expect(clearcoat.ready()).toBeGreaterThan(0)
    expect(clearcoat.frame()).toEqual({ drawCalls: 1, compiling: 0 })
  })

  it('a plain material never waits, and loads nothing', () => {
    forgetParts()
    const plain = oneBox(new Material({ color: '#888888', roughness: 0.4 }))
    expect(plain.frame()).toEqual({ drawCalls: 1, compiling: 0 })
    expect(loadsInFlight()).toBeNull()
    expect(hasParts('materials') || hasParts('hooks')).toBe(false)
  })

  it('a material with hooks waits for the functions hooks call - not drawn without its hooks', async () => {
    forgetParts()
    const material = new Material({ shader: { vertex: 'transformed.y += snoise(transformed * 2.0) * 0.1;' } })
    // no hook while they load - and that isn't kept: the next ask, once they're in, has one
    expect(hookFor(material)).toBeNull()
    const hooked = oneBox(material)
    expect(hooked.frame()).toEqual({ drawCalls: 0, compiling: 1 })
    await loadsInFlight()
    expect(hookFor(material)?.source.helpers).toBe(HOOK_PARTS['hook-helpers'])
    expect(hooked.frame()).toEqual({ drawCalls: 1, compiling: 0 })
  })
})

describe('labels load the first time a view has one', () => {
  it('draws without them, loads them, and shows them the frame after - a scene with none loads nothing', async () => {
    const { Label, View } = await import('../src/index.js')
    const { labelSlot } = await import('../src/labelSlot.js')
    const { fakePage } = await import('./fakes.js')
    const page = fakePage()
    const kept = labelSlot.module
    labelSlot.module = null
    try {
      const plain = new View({ canvas: page.canvas(), camera: { position: [0, 0, 10], target: [0, 0, 0] } })
      plain.scene.add(new Mesh({ geometry: box() }))
      plain.render()
      expect(loadsInFlight()).toBeNull()

      const view = new View({ canvas: page.canvas(), camera: { position: [0, 0, 10], target: [0, 0, 0] } })
      view.scene.add(new Label({ text: 'North' }))
      view.render()
      expect(labelSlot.module).toBeNull()
      expect(view.overlay).toBeNull()
      await loadsInFlight()
      // here now, the view drawn again - its label shown
      expect(labelSlot.module).not.toBeNull()
      view.render()
      const root = /** @type {any} */ (view.overlay)
      expect(root.children.some((el) => el.textContent === 'North')).toBe(true)
      plain.dispose()
      view.dispose()
    } finally {
      labelSlot.module = kept
      page.restore()
    }
  })
})
