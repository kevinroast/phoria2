// The frame's plumbing: render targets made from one description and kept in a pool, a frame drawn
// into a target of its own rather than the canvas, and a frame drawn in linear light - the post
// chain in its fixed order, bloom, the encode to sRGB, FXAA. Watched through the GL fake's draw log.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InstancedMesh, Mesh, PerspectiveCamera, Scene, box, cylinder, icosphere, plane, sphere, torus } from '../src/index.js'
import { collect } from '../src/frame.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { TargetPool, makeTarget } from '../src/webgl/targets.js'
import { fakeCanvas, fakeGL } from './fakes.js'

afterEach(() => vi.restoreAllMocks())
const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
const scene = () => {
  const s = new Scene()
  s.add(new Mesh({ geometry: box(1) }))
  s.updateWorldTree()
  return s
}
/** A renderer whose lazy code has loaded, for the options given. */
async function loaded(options, gl) {
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl), ...options })
  renderer.setSize(64, 48)
  let ready = 0
  renderer.onReady = () => ready++
  const s = scene()
  renderer.render(s, camera())
  await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
  renderer.render(s, camera())
  return { renderer, s }
}
/** The defines of the program a draw used. @param {any} program */
const definesOf = (program) => program.shaders.flatMap((/** @type {any} */ sh) => [...sh.source.matchAll(/#define (\w+)/g)].map((m) => m[1]))

describe('render targets', () => {
  it('are made from a description - colour formats, depth, multisampling - and freed whole', () => {
    const { gl, count } = fakeGL()
    const plain = makeTarget(gl, { width: 8, height: 8 })
    expect([plain.texture !== null, plain.renderbuffers.length, plain.depthTexture]).toEqual([true, 0, null])
    const deep = makeTarget(gl, { width: 8, height: 8, color: null, depth: 'texture' })
    expect([deep.texture, deep.depthTexture !== null]).toEqual([null, true])
    // multisampled: buffers, not textures - read by resolving into another target
    const msaa = makeTarget(gl, { width: 8, height: 8, color: [gl.RGBA8, gl.R8], depth: 'stencil', samples: 4 })
    expect([msaa.textures.length, msaa.renderbuffers.length]).toEqual([0, 3])
    expect([count('framebuffer'), count('texture'), count('renderbuffer')]).toEqual([3, 2, 3])
  })

  it('a pool hands back the same target for a name and description, and frees what frames stop using', () => {
    const { gl, count } = fakeGL()
    const pool = new TargetPool(gl)
    const a = pool.get('bloom-0', { width: 32, height: 32 })
    expect(pool.get('bloom-0', { width: 32, height: 32 })).toBe(a)
    // another size, or another name, is another target
    expect(pool.get('bloom-0', { width: 16, height: 16 })).not.toBe(a)
    expect(pool.get('bloom-1', { width: 32, height: 32 })).not.toBe(a)
    expect(pool.size).toBe(3)
    // a target used every frame stays; the rest go once 30 frames have passed since they were last
    // used (in the first of these) - 30 per view sharing the context
    for (let i = 0; i < 31; i++) {
      pool.get('bloom-0', { width: 32, height: 32 })
      pool.sweep(1)
    }
    expect(pool.size).toBe(1)
    expect(count('framebuffer')).toBe(1)
    pool.dispose()
    expect([pool.size, count('framebuffer'), count('texture')]).toEqual([0, 0, 0])
  })
})

describe('a frame drawn into a target', () => {
  it('draws everything there - nothing on the canvas - at the target\'s size', () => {
    const { gl, drawLog } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 48)
    const target = makeTarget(gl, { width: 20, height: 10, depth: 'buffer' })
    const s = scene()
    renderer.renderFrame(collect(s, camera()), { target })
    expect(drawLog.length).toBeGreaterThan(0)
    expect(drawLog.every((d) => d.framebuffer === target.framebuffer)).toBe(true)
    expect(drawLog.map((d) => d.viewport)).toEqual([[0, 0, 20, 10]])
  })

  it('with a post chain too: its last step draws into the target', async () => {
    const { gl, drawLog } = fakeGL()
    const { renderer, s } = await loaded({ fxaa: true }, gl)
    const target = makeTarget(gl, { width: 20, height: 10 })
    drawLog.length = 0
    renderer.renderFrame(collect(s, camera()), { target })
    expect(drawLog.some((d) => d.framebuffer === null)).toBe(false)
    expect([drawLog.at(-1)?.framebuffer, drawLog.at(-1)?.viewport]).toEqual([target.framebuffer, [0, 0, 20, 10]])
  })
})

describe('a frame drawn in linear light', () => {
  /** A fake that can render to float targets, as nearly every WebGL 2 device can. */
  const floatGL = () => {
    const fake = fakeGL()
    const gl = new Proxy(fake.gl, {
      get: (t, k) => (k === 'getExtension' ? (/** @type {string} */ n) => (n === 'EXT_color_buffer_float' ? {} : t.getExtension(n)) : t[k]),
    })
    return { ...fake, gl }
  }

  it('draws the scene in linear light into a float picture, encoded to sRGB by one last step', () => {
    const { gl, drawLog } = floatGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 48)
    renderer.renderFrame(collect(scene(), camera()), { linear: true })
    const [box3, encode] = drawLog
    expect(drawLog).toHaveLength(2)
    expect(definesOf(box3.program)).toContain('LINEAR_OUTPUT')
    expect(box3.framebuffer).not.toBeNull()
    expect([encode.call, encode.framebuffer]).toEqual(['drawArrays', null])
    expect(encode.program.shaders[1].source).toContain('linearToSrgb(c.rgb / c.a) * c.a')
  })

  it('runs its chain in order - bloom in linear light, the encode, then FXAA onto the canvas', async () => {
    const { gl, drawLog } = floatGL()
    const { renderer, s } = await loaded({ bloom: true, fxaa: true }, gl)
    drawLog.length = 0
    renderer.renderFrame(collect(s, camera()), { linear: true })
    // the full-size full-screen draws: bloom's composite, the encode, FXAA
    const steps = drawLog.filter((d) => d.call === 'drawArrays' && d.viewport[2] === 64)
    const kinds = steps.map((d) => {
      const fragment = d.program.shaders[1].source
      return fragment.includes('uBloom') ? 'bloom' : fragment.includes('linearToSrgb(c.rgb / c.a)') ? 'encode' : fragment.includes('uTexel') && fragment.includes('luma') ? 'fxaa' : 'other'
    })
    expect(kinds).toEqual(['bloom', 'encode', 'fxaa'])
    // bloom reads and writes linear light; only the last draws on the canvas
    expect(definesOf(steps[0].program)).toContain('LINEAR_INPUT')
    expect(steps.map((d) => d.framebuffer === null)).toEqual([false, false, true])
  })

  it('is not what bloom needs: it reads a float sRGB picture, blended as the canvas would be, and works out the light behind it', async () => {
    const { gl, drawLog } = floatGL()
    const formats = /** @type {number[]} */ ([])
    const spy = new Proxy(gl, {
      get: (t, k) => (k === 'texStorage2D' || k === 'renderbufferStorageMultisample' || k === 'texImage2D'
        ? (/** @type {any[]} */ ...args) => { formats.push(k === 'renderbufferStorageMultisample' ? args[2] : k === 'texStorage2D' ? args[2] : args[2]); return t[k](...args) }
        : t[k]),
    })
    const { renderer, s } = await loaded({ bloom: true }, spy)
    drawLog.length = 0
    renderer.renderFrame(collect(s, camera()))
    const scenePass = drawLog.find((d) => d.call !== 'drawArrays')
    expect(definesOf(/** @type {any} */ (scenePass).program)).not.toContain('LINEAR_OUTPUT')
    expect(formats).toContain(gl.RGBA16F)
    // bloom draws straight onto the canvas: no encode
    const steps = drawLog.filter((d) => d.call === 'drawArrays' && d.viewport[2] === 64)
    expect(steps.map((d) => d.program.shaders[1].source.includes('uBloom'))).toEqual([true])
    expect(definesOf(steps[0].program)).not.toContain('LINEAR_INPUT')
    const bright = drawLog.find((d) => d.call === 'drawArrays' && d.program.shaders[1].source.includes('uThreshold'))
    expect(/** @type {any} */ (bright).program.shaders[1].source).toContain('untone(inputColor(c))')
  })

  it("isn't how a refine sample is drawn: as the plain frame, sRGB - glass blending as on the canvas - averaged in linear light", () => {
    const { gl, drawLog } = floatGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 48)
    renderer.renderFrame(collect(scene(), camera()), { accumulate: { index: 0, show: true } })
    const [box3, average, encode] = drawLog
    expect(definesOf(box3.program)).not.toContain('LINEAR_OUTPUT')
    // into the average: decoded, then out through the encode
    expect(average.program.shaders[1].source).toContain('inputColor(c) * c.a')
    expect(definesOf(average.program)).not.toContain('LINEAR_INPUT')
    expect([encode.framebuffer, encode.program.shaders[1].source.includes('linearToSrgb(c.rgb / c.a)')]).toEqual([null, true])
    // held: nothing on the canvas
    drawLog.length = 0
    renderer.renderFrame(collect(scene(), camera()), { accumulate: { index: 1, show: false } })
    expect(drawLog.some((d) => d.framebuffer === null)).toBe(false)
  })

  it("keeps each renderer's refine average to itself - views sharing a context share its pool", () => {
    /** @type {string[]} */
    const names = []
    const get = TargetPool.prototype.get
    vi.spyOn(TargetPool.prototype, 'get').mockImplementation(function (/** @type {string} */ name, /** @type {any} */ spec) {
      names.push(name)
      return get.call(this, name, spec)
    })
    for (let i = 0; i < 2; i++) {
      const renderer = new WebGLRenderer({ canvas: fakeCanvas(floatGL().gl) })
      renderer.setSize(64, 48)
      renderer.renderFrame(collect(scene(), camera()), { accumulate: { index: 0, show: false } })
    }
    expect(new Set(names.filter((n) => n.startsWith('refine'))).size).toBe(2)
  })

  it('shows an average into a target that encodes itself, with no other step: copied there as it is', () => {
    const { gl, drawLog } = floatGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 48)
    const target = makeTarget(gl, { width: 64, height: 48, color: gl.SRGB8_ALPHA8 })
    renderer.renderFrame(collect(scene(), camera()), { target: { framebuffer: target.framebuffer, width: 64, height: 48, srgb: true }, accumulate: { index: 0, show: true } })
    const last = drawLog[drawLog.length - 1]
    expect(last.framebuffer).toBe(target.framebuffer)
    expect(definesOf(last.program)).toContain('LINEAR_INPUT')
  })

  it('without float targets, is drawn as any other frame', () => {
    const { gl, drawLog } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 48)
    renderer.renderFrame(collect(scene(), camera()), { linear: true })
    expect(drawLog).toHaveLength(1)
    expect(definesOf(drawLog[0].program)).not.toContain('LINEAR_OUTPUT')
    expect(drawLog[0].framebuffer).toBeNull()
  })
})

describe('glass', () => {
  /** A box, with a glass box in front of it, made of `material`. */
  const withGlass = (/** @type {any} */ material, /** @type {any} */ geometry = box(1)) => {
    const s = scene()
    s.add(new Mesh({ geometry, position: [0, 0, 2], material }))
    s.updateWorldTree()
    return s
  }
  /** The GL fake, its copies logged among the draws. */
  const logged = () => {
    const fake = fakeGL()
    const gl = new Proxy(fake.gl, {
      get: (t, k) => (k === 'blitFramebuffer'
        ? (/** @type {any[]} */ ...args) => { fake.drawLog.push(/** @type {any} */ ({ call: k })); return t[k]?.(...args) }
        : t[k]),
    })
    return { ...fake, gl }
  }
  // the calls in order, each smaller level of the picture behind (a full-screen draw) as 'level'
  const calls = (/** @type {any[]} */ log) => log.map((d) => (d.call === 'drawArrays' ? 'level' : d.call))
  // a 64 x 48 picture's smaller levels: 32 x 24 down to 1 x 1
  const LEVELS = ['level', 'level', 'level', 'level', 'level', 'level']
  /** The last draw of a mesh: the glass. @param {any[]} log */
  const lastMesh = (log) => log.findLast((d) => d.call === 'drawElements')

  it('bends what is behind it: the picture so far copied out, with smaller levels, before it is drawn', () => {
    const { gl, drawLog } = logged()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 48)
    renderer.renderFrame(collect(withGlass({ transmission: 1, thickness: 0.5, ior: 1.4 }), camera()))
    expect(calls(drawLog)).toEqual(['drawElements', 'blitFramebuffer', ...LEVELS, 'drawElements'])
    // each level drawn from the one above, half its size
    expect(drawLog.filter((d) => d.call === 'drawArrays').map((d) => d.viewport.slice(2))).toEqual([[32, 24], [16, 12], [8, 6], [4, 3], [2, 1], [1, 1]])
    const glass = lastMesh(drawLog).program
    expect(definesOf(glass)).toContain('REFRACTION')
    // no dispersion: no spread of the ior; and a plain frame bends by all of a spread
    expect(glass.values.uRefraction.map((/** @type {number} */ v) => +v.toFixed(3))).toEqual([1.4, 0.5, 0, 0])
    expect(glass.values.uSpectrum).toBe(1)
    expect(glass.values.uBehind).toBeDefined()
    expect(definesOf(drawLog[0].program)).not.toContain('REFRACTION')
  })

  it('splits colours by an ior each - spread as KHR_materials_dispersion does, by a share a refine sample picks', () => {
    const { gl, drawLog } = logged()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 48)
    const frame = collect(withGlass({ transmission: 1, thickness: 1, ior: 1.5, dispersion: 2 }), camera())
    frame.spectrum = 0.25
    renderer.renderFrame(frame)
    const glass = lastMesh(drawLog).program
    // half spread: (ior - 1) / 40 times the dispersion
    expect(glass.values.uRefraction.map((/** @type {number} */ v) => +v.toFixed(4))).toEqual([1.5, 1, 0.025, 0])
    expect(glass.values.uSpectrum).toBe(0.25)
  })

  it('draws double-sided glass back faces first, taken into the picture behind again for its front faces', () => {
    const { gl, drawLog } = logged()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 48)
    renderer.renderFrame(collect(withGlass({ transmission: 1, thickness: 0.1, thinWalled: true, doubleSided: true }), camera()))
    // the box, the copy, the glass's back faces, the copy again, its front faces
    expect(calls(drawLog)).toEqual(['drawElements', 'blitFramebuffer', ...LEVELS, 'drawElements', 'blitFramebuffer', ...LEVELS, 'drawElements'])
    expect(lastMesh(drawLog).program.values.uRefraction[3]).toBe(1)
    // one-sided glass: one copy, one draw
    drawLog.length = 0
    renderer.renderFrame(collect(withGlass({ transmission: 1, thickness: 0.1 }), camera()))
    expect(drawLog.filter((d) => d.call === 'blitFramebuffer')).toHaveLength(1)
  })

  it('draws one-sided glass by its nearest surface only: its own depth drawn first, apart from the picture', async () => {
    const drawn = async (/** @type {any} */ material, /** @type {any} */ geometry = torus()) => {
      const { gl, drawLog } = logged()
      const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
      renderer.setSize(64, 48)
      let ready = 0
      renderer.onReady = () => ready++
      const frame = () => collect(withGlass({ transmission: 1, thickness: 0.5, ...material }, geometry), camera())
      renderer.renderFrame(frame())
      // one-sided: its depth pass's code, then a frame with it
      if (!material.doubleSided) await vi.waitFor(() => expect(ready).toBeGreaterThan(0))
      drawLog.length = 0
      renderer.renderFrame(frame())
      const glass = drawLog.filter((d) => d.program && definesOf(d.program).includes('REFRACTION'))
      return { glass: glass[glass.length - 1], before: drawLog[drawLog.indexOf(glass[glass.length - 1]) - 1] }
    }
    const solid = await drawn({})
    expect(definesOf(solid.glass.program)).toContain('GLASS_SELF')
    expect(solid.glass.program.values.uGlassSelf).toBeDefined()
    // just before it, its depth alone
    expect(solid.before.call).toBe('drawElements')
    expect(definesOf(solid.before.program)).not.toContain('REFRACTION')
    // double-sided glass shows its far side through its near one: all of it drawn
    const vessel = await drawn({ thinWalled: true, doubleSided: true })
    expect(definesOf(vessel.glass.program)).not.toContain('GLASS_SELF')
  })

  it('draws no depth of its own for glass one surface thick from every side - a box, a ball - as it was made', async () => {
    /** The second frame's draws, by their defines - the first given time to load the depth pass, if it asks. */
    const drawn = async (/** @type {any} */ geometry, /** @type {any} */ material = {}, instanced = false) => {
      const { gl, drawLog } = logged()
      const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
      renderer.setSize(64, 48)
      const glassy = { transmission: 1, thickness: 0.5, ...material }
      const s = scene()
      if (instanced) {
        const many = new InstancedMesh({ geometry, material: glassy, count: 2 })
        many.setInstance(0, { position: [0, 0, 2] })
        many.setInstance(1, { position: [0.2, 0, 2.5] })
        s.add(many)
      } else s.add(new Mesh({ geometry, position: [0, 0, 2], material: glassy }))
      s.updateWorldTree()
      renderer.renderFrame(collect(s, camera()))
      await new Promise((done) => setTimeout(done, 30))
      drawLog.length = 0
      renderer.renderFrame(collect(s, camera()))
      // the meshes drawn: the copies of what is behind the glass are drawn too, as triangles alone
      return drawLog.filter((d) => d.program && d.call.startsWith('drawElements')).map((d) => definesOf(d.program))
    }
    for (const geometry of [box(1), sphere(0.5), icosphere(0.5), cylinder({ radius: 0.5, height: 1 }), plane(1)]) {
      const programs = await drawn(geometry)
      const glass = programs.filter((d) => d.includes('REFRACTION'))
      expect(glass).toHaveLength(1)
      expect(glass[0]).not.toContain('GLASS_SELF')
      // the box behind and the glass, and no depth of the glass between them
      expect(programs).toHaveLength(2)
    }
    // a shape that folds over itself has more than one surface a pixel; so may one whose vertices
    // were moved since it was made, one a hook moves, and one drawn many times over
    const edited = box(1)
    edited.positions[0] += 0.1
    edited.needsUpdate()
    const cases = [await drawn(torus()), await drawn(edited), await drawn(box(1), { shader: { vertex: 'position.y += 0.1;' } }), await drawn(box(1), {}, true)]
    for (const programs of cases) {
      const glass = programs.filter((d) => d.includes('REFRACTION'))
      expect(glass).toHaveLength(1)
      expect(glass[0]).toContain('GLASS_SELF')
      expect(programs).toHaveLength(3)
    }
  })

  it("tints by its body over a distance - none where the distance is Infinity, which a uniform can't hold", () => {
    const tinted = (/** @type {any} */ material) => {
      const { gl, drawLog } = logged()
      const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
      renderer.setSize(64, 48)
      renderer.renderFrame(collect(withGlass({ transmission: 1, thickness: 1, ...material }), camera()))
      return lastMesh(drawLog).program.values.uAttenuation.map((/** @type {number} */ v) => +v.toFixed(3))
    }
    expect(tinted({})).toEqual([1, 1, 1, 0])
    expect(tinted({ attenuationColor: '#ff0000', attenuationDistance: 0.5 })).toEqual([1, 0, 0, 0.5])
  })

  it('copies nothing for a frame without glass, nor for see-through things that only fade', () => {
    for (const material of [{ opacity: 0.5 }, { transmission: 1, unlit: true }]) {
      const { gl, drawLog } = logged()
      const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
      renderer.setSize(64, 48)
      renderer.renderFrame(collect(withGlass(material), camera()))
      expect(drawLog.map((d) => d.call)).toEqual(['drawElements', 'drawElements'])
      expect(definesOf(drawLog[1].program)).not.toContain('REFRACTION')
    }
  })
})
