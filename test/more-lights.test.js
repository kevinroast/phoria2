// Point and spot lights past the punctual limit: those with a range are kept, as many small lights
// that light only what is within it - in a texture, read by the lit shader - and cast no shadows.
import { describe, expect, it, vi } from 'vitest'
import { LIGHT_LIMITS, Mesh, PerspectiveCamera, PointLight, Scene, SpotLight, WebGLRenderer, box } from '../src/index.js'
import { collect } from '../src/frame.js'
import { fakeCanvas, fakeGL } from './fakes.js'

const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
const round = (v) => Math.round(v * 1e4) / 1e4

describe('many small lights', () => {
  it('keeps the first four as they were, and those past them that have a range', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const scene = new Scene()
    for (let i = 0; i < 4; i++) scene.add(new PointLight({ position: [i, 0, 0] }))
    const lamp = scene.add(new PointLight({ position: [9, 0, 0], range: 3, castShadow: true }))
    const torch = scene.add(new SpotLight({ position: [8, 0, 0], range: 5, castShadow: true }))
    scene.add(new PointLight({ position: [7, 0, 0] }))
    scene.updateWorldTree()
    const frame = collect(scene, camera())
    expect(frame.lights.map((l) => l.group)).toEqual(['punctual', 'punctual', 'punctual', 'punctual', 'ranged', 'ranged'])
    expect(frame.lights.filter((l) => l.group === 'ranged').map((l) => [l.node, l.castShadow])).toEqual([[lamp, false], [torch, false]])
    // the one with no range is left out, and says how to be kept
    expect(warn.mock.calls.flat().join(' ')).toContain(`give a light a range and a scene can have ${LIGHT_LIMITS.ranged} more`)
    warn.mockRestore()
  })

  it('takes no more than the limit', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const scene = new Scene()
    for (let i = 0; i < LIGHT_LIMITS.punctual + LIGHT_LIMITS.ranged + 3; i++) scene.add(new PointLight({ position: [i, 0, 0], range: 2 }))
    scene.updateWorldTree()
    const frame = collect(scene, camera())
    expect(frame.lights.filter((l) => l.group === 'ranged')).toHaveLength(LIGHT_LIMITS.ranged)
    expect(warn.mock.calls.flat().join(' ')).toContain(`more than ${LIGHT_LIMITS.punctual + LIGHT_LIMITS.ranged} point and spot lights`)
    warn.mockRestore()
  })

  it('sends them as a texture of three texels a light, and their count, to a program compiled for them', () => {
    const { gl } = fakeGL()
    const sent = [], counts = [], sources = []
    const texImage2D = gl.texImage2D
    gl.texImage2D = (...args) => {
      if (args[2] === gl.RGBA32F && args[3] === 3) sent.push({ rows: args[4], data: Array.from(args[8], round) })
      return texImage2D(...args)
    }
    const uniform1i = gl.uniform1i
    gl.uniform1i = (location, value) => {
      if (location?.name === 'uMoreLightCount') counts.push(value)
      return uniform1i(location, value)
    }
    const shaderSource = gl.shaderSource
    gl.shaderSource = (shader, source) => {
      sources.push(source)
      return shaderSource(shader, source)
    }
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(10, 10)
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box() }))
    for (let i = 0; i < 4; i++) scene.add(new PointLight({ position: [i, 5, 0] }))
    renderer.render(scene, camera())
    expect(sources.some((s) => s.includes('#define MORE_LIGHTS'))).toBe(false)
    scene.add(new PointLight({ position: [1, 2, 3], range: 4, color: '#ffffff', intensity: 2 }))
    scene.add(new SpotLight({ position: [0, 5, 0], direction: [0, -1, 0], angle: Math.PI / 3, penumbra: 0.5, range: 6, color: '#ffffff', intensity: 1 }))
    renderer.render(scene, camera())
    expect(sources.some((s) => s.includes('#define MORE_LIGHTS'))).toBe(true)
    expect(counts.at(-1)).toBe(2)
    expect(sent.at(-1)).toEqual({ rows: 2, data: [
      // a point: where and how far; its colour times its intensity, and a cone wider than any angle
      1, 2, 3, 4, 2, 2, 2, -2, 0, 0, 0, -1,
      // a spot: the way it shines, cos(outer) and cos(inner)
      0, 5, 0, 6, 1, 1, 1, 0.5, 0, -1, 0, round(Math.cos(Math.PI / 6)),
    ] })
  })

  it('makes the texture again on a context that was lost and restored', () => {
    /** @type {Record<string, (e: any) => void>} */
    const on = {}
    const { gl } = fakeGL()
    let made = 0, updated = 0
    const texImage2D = gl.texImage2D, texSubImage2D = gl.texSubImage2D
    gl.texImage2D = (...args) => {
      if (args[2] === gl.RGBA32F && args[3] === 3) made++
      return texImage2D(...args)
    }
    gl.texSubImage2D = (...args) => {
      if (args[4] === 3 && args[7] === gl.FLOAT) updated++
      return texSubImage2D?.(...args)
    }
    const canvas = { ...fakeCanvas(gl), addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => { on[type] = fn } }
    const renderer = new WebGLRenderer({ canvas })
    renderer.setSize(10, 10)
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box() }))
    for (let i = 0; i < 6; i++) scene.add(new PointLight({ position: [i, 5, 0], range: 4 }))
    renderer.render(scene, camera())
    renderer.render(scene, camera())
    expect([made, updated]).toEqual([1, 1])
    on.webglcontextlost({ preventDefault() {} })
    on.webglcontextrestored({})
    renderer.render(scene, camera())
    // the old texture went with the old context: a new one, not an update of what is gone
    expect([made, updated]).toEqual([2, 1])
  })
})
