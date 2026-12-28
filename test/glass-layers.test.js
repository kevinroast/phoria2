// Glass seen through glass: what is inside glass ordered so each bends the other, the picture behind
// taken again only for glass over something see-through, and solid glass's back surface drawn first
// so it bends twice. Watched through the GL fake's draw log.
import { describe, expect, it } from 'vitest'
import { Mesh, PerspectiveCamera, Scene, box, torus } from '../src/index.js'
import { collect } from '../src/frame.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { fakeCanvas, fakeGL } from './fakes.js'

const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
const SOLID = { transmission: 1, thickness: 0.5 }
const SHELL = { transmission: 1, thickness: 0.05, thinWalled: true, doubleSided: true }
/** A scene of named boxes: [name, size, position, material, renderOrder]. */
const sceneOf = (/** @type {any[][]} */ ...parts) => {
  const s = new Scene()
  for (const [name, size, position, material, renderOrder = 0] of parts) s.add(new Mesh({ name, geometry: box(size), position, material, renderOrder }))
  s.updateWorldTree()
  return s
}
const order = (/** @type {Scene} */ s) => collect(s, camera()).transparent.map((d) => d.node.name)
const definesOf = (/** @type {any} */ program) => program.shaders.flatMap((/** @type {any} */ sh) => [...sh.source.matchAll(/#define (\w+)/g)].map((m) => m[1]))
/** The GL fake, its copies of the picture logged among the draws; float targets if asked. */
const logged = (float = false) => {
  const fake = fakeGL()
  const gl = new Proxy(fake.gl, {
    get: (t, k) => (k === 'blitFramebuffer'
      ? (/** @type {any[]} */ ...args) => { fake.drawLog.push(/** @type {any} */ ({ call: k })); return t[k]?.(...args) }
      : k === 'getExtension' && float ? (/** @type {string} */ n) => (n === 'EXT_color_buffer_float' ? {} : t.getExtension(n))
        : t[k]),
  })
  return { ...fake, gl }
}
/** A scene's second frame - the first given time to load the passes - as its draw log. */
const drawn = async (/** @type {Scene} */ s, float = false) => {
  const { gl, drawLog } = logged(float)
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
  renderer.setSize(64, 48)
  renderer.renderFrame(collect(s, camera()))
  await new Promise((done) => setTimeout(done, 30))
  drawLog.length = 0
  renderer.renderFrame(collect(s, camera()))
  return drawLog
}
const copies = (/** @type {any[]} */ log) => log.filter((d) => d.call === 'blitFramebuffer').length

describe('the order of glass inside glass', () => {
  it('draws what is inside a shell before it, and what is inside a solid piece after it', () => {
    // a drink in a tumbler's wall, ice in the drink - whichever way their middles sort
    for (const nudge of [-0.01, 0.01]) {
      expect(order(sceneOf(['wall', 2, [0, 0, 0], SHELL], ['drink', 1.5, [0, 0, nudge], SOLID], ['ice', 0.4, [0, 0.3, -nudge], SOLID]))).toEqual(['drink', 'ice', 'wall'])
    }
    // not inside: back to front, as ever
    expect(order(sceneOf(['near', 1, [0, 0, 3], SOLID], ['far', 2, [0, 0, -3], SOLID]))).toEqual(['far', 'near'])
    // the larger is never inside the smaller, though its middle is in the smaller's box
    expect(order(sceneOf(['small', 1, [0, 0, 0.2], SOLID], ['large', 3, [0, 0, 0], SHELL]))).toEqual(['small', 'large'])
  })

  it('leaves the order a renderOrder asks for', () => {
    expect(order(sceneOf(['wall', 2, [0, 0, 0], SHELL], ['drink', 1.5, [0, 0, 0], SOLID, 1]))).toEqual(['wall', 'drink'])
  })

  it('orders see-through things that are not glass inside glass too - smoke in a bottle', () => {
    expect(order(sceneOf(['bottle', 2, [0, 0, 0], SHELL], ['smoke', 1, [0, 0, 0.5], { opacity: 0.5 }]))).toEqual(['smoke', 'bottle'])
  })

  it('marks a solid piece with something solid inside it, each frame', () => {
    const s = sceneOf(['amber', 2, [0, 0, 0], SOLID], ['fly', 0.2, [0, 0.1, 0], {}])
    const glass = () => collect(s, camera()).transparent[0]
    expect(glass().holds).toBe(true)
    const fly = /** @type {any} */ (s.children[1])
    fly.position.set(5, 0, 0)
    s.updateWorldTree()
    expect(glass().holds).toBe(false)
  })
})

describe('glass seen through glass', () => {
  it('takes the picture behind again for glass over glass, and only then', async () => {
    // one behind the other: the nearer bends the farther
    expect(copies(await drawn(sceneOf(['far', 1, [0, 0, -2], SOLID], ['near', 1, [0, 0, 2], SOLID])))).toBe(2)
    // side by side: one picture between them
    expect(copies(await drawn(sceneOf(['left', 1, [-3, 0, 0], SOLID], ['right', 1, [3, 0, 0], SOLID])))).toBe(1)
    // something see-through that isn't glass, behind glass, shows through it too
    expect(copies(await drawn(sceneOf(['smoke', 1, [0, 0, -2], { opacity: 0.5 }], ['pane', 1, [0, 0, 2], SOLID])))).toBe(2)
    // and in front of it, it is only blended over
    expect(copies(await drawn(sceneOf(['pane', 1, [0, 0, -2], SOLID], ['smoke', 1, [0, 0, 2], { opacity: 0.5 }])))).toBe(1)
  })

  it('stops taking it again after eight layers', async () => {
    const stack = Array.from({ length: 12 }, (_, i) => [`pane${i}`, 1, [0, 0, i * 0.5 - 3], SOLID])
    expect(copies(await drawn(sceneOf(...stack)))).toBe(8)
  })
})

describe('solid glass bends twice', () => {
  const glassDraws = (/** @type {any[]} */ log) => log.filter((d) => d.program && definesOf(d.program).includes('REFRACTION'))
  const backDraws = (/** @type {any[]} */ log) => log.filter((d) => d.program && definesOf(d.program).includes('GLASS_BACK') && !definesOf(d.program).includes('REFRACTION'))

  it('draws its back faces first - their normals and distances - and reads them as it is drawn', async () => {
    const log = await drawn(sceneOf(['block', 1, [0, 0, 2], SOLID]), true)
    const [glass] = glassDraws(log)
    expect(definesOf(glass.program)).toContain('GLASS_BACK')
    expect(glass.program.values.uGlassBack).toBeDefined()
    const [back] = backDraws(log)
    expect(log.indexOf(back)).toBeLessThan(log.indexOf(glass))
    expect(back.program.values.uGlassEye).toBeDefined()
  })

  it('one pass for glass side by side, one each for glass in front of glass', async () => {
    expect(backDraws(await drawn(sceneOf(['left', 1, [-3, 0, 0], SOLID], ['right', 1, [3, 0, 0], SOLID]), true))).toHaveLength(2)
    const stacked = await drawn(sceneOf(['far', 1, [0, 0, -2], SOLID], ['near', 1, [0, 0, 2], SOLID]), true)
    const backs = backDraws(stacked), glass = glassDraws(stacked)
    // far's back, far, near's back, near
    expect([backs[0], glass[0], backs[1], glass[1]].map((d) => stacked.indexOf(d))).toEqual([...[backs[0], glass[0], backs[1], glass[1]].map((d) => stacked.indexOf(d))].sort((a, b) => a - b))
  })

  it('past the last layer too: every piece in a long row of glass still has its own back surface found', async () => {
    // twelve in a row, each in front of the last: the picture behind is taken again only so many
    // times, but a piece that bends twice must not read the back surfaces of the pieces before it
    const row = Array.from({ length: 12 }, (_, i) => [`g${i}`, 1, [0, 0, -6 + i], SOLID])
    const log = await drawn(sceneOf(...row), true)
    const backs = backDraws(log), glass = glassDraws(log)
    expect([backs.length, glass.length]).toEqual([12, 12])
    // each one's back is drawn after the piece before it and before itself
    for (let i = 0; i < 12; i++) {
      expect(log.indexOf(backs[i])).toBeLessThan(log.indexOf(glass[i]))
      if (i) expect(log.indexOf(backs[i])).toBeGreaterThan(log.indexOf(glass[i - 1]))
    }
    expect(copies(log)).toBeLessThanOrEqual(8)
  })

  it('not a thin wall, a shell, glass with no thickness - nor glass with something solid in it', async () => {
    for (const material of [{ ...SOLID, thinWalled: true }, SHELL, { transmission: 1 }]) {
      const log = await drawn(sceneOf(['glass', 1, [0, 0, 2], material]), true)
      expect(backDraws(log)).toHaveLength(0)
      expect(definesOf(glassDraws(log).at(-1).program)).not.toContain('GLASS_BACK')
    }
    const held = await drawn(sceneOf(['amber', 2, [0, 0, 2], SOLID], ['fly', 0.2, [0, 0.1, 2], {}]), true)
    expect(backDraws(held)).toHaveLength(0)
  })

  it('keeps its one bend where float targets cannot be drawn to', async () => {
    const log = await drawn(sceneOf(['block', 1, [0, 0, 2], SOLID]))
    expect(backDraws(log)).toHaveLength(0)
    expect(definesOf(glassDraws(log)[0].program)).not.toContain('GLASS_BACK')
  })

  it('finds its nearest surface and its back surface both, for a shape that folds over itself', async () => {
    const s = new Scene()
    s.add(new Mesh({ geometry: torus(), position: [0, 0, 2], material: SOLID }))
    s.updateWorldTree()
    const log = await drawn(s, true)
    const defines = definesOf(glassDraws(log)[0].program)
    expect(defines).toContain('GLASS_SELF')
    expect(defines).toContain('GLASS_BACK')
  })
})
