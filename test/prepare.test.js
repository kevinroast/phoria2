// View.prepare(): everything the scene could come to draw is drawn before it is needed - hidden
// nodes, instances not yet made, every shape picked - so nothing compiles in the middle of play.
import { afterAll, describe, expect, it } from 'vitest'
import { Group, InstancedMesh, Mesh, PerspectiveCamera, PointLight, Scene, View, box } from '../src/index.js'
import { collect } from '../src/frame.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())
const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })

describe('a rehearsal frame', () => {
  it('has what is hidden, turned away, out of view or not yet made - but only the lights that shine', () => {
    const scene = new Scene()
    const hidden = scene.add(new Group({ visible: false }))
    const a = hidden.add(new Mesh({ geometry: box() }))
    hidden.add(new PointLight())
    const b = scene.add(new Mesh({ geometry: box(), showFrom: () => false }))
    const far = scene.add(new Mesh({ geometry: box(), position: [500, 0, 0] }))
    const none = scene.add(new InstancedMesh({ geometry: box(), count: 0 }))
    const lamp = scene.add(new PointLight())
    scene.updateWorldTree()
    const plain = collect(scene, camera())
    expect(plain.opaque.map((i) => i.node)).toEqual([])
    const frame = collect(scene, camera(), { display: false, rehearse: {} })
    expect(new Set(frame.opaque.map((i) => i.node))).toEqual(new Set([a, b, far, none]))
    expect(frame.lights.map((l) => l.node)).toEqual([lamp])
    expect(frame.opaque.every((i) => i.dissolve === 0)).toBe(true)
    // and all of it part dissolved, for that program of each
    expect(collect(scene, camera(), { display: false, rehearse: { dissolve: true } }).opaque.every((i) => i.dissolve === 0.5)).toBe(true)
    // one dissolved right away is rehearsed as it will be when it comes back
    const gone = scene.add(new Mesh({ geometry: box(), dissolve: 1 }))
    scene.updateWorldTree()
    expect(collect(scene, camera()).opaque.map((i) => i.node)).not.toContain(gone)
    expect(collect(scene, camera(), { display: false, rehearse: {} }).opaque.find((i) => i.node === gone)?.dissolve).toBe(0)
    expect(collect(scene, camera(), { display: false, rehearse: { dissolve: true } }).opaque.find((i) => i.node === gone)?.dissolve).toBe(0.5)
    scene.remove(gone)
    // the next frame is a plain one again
    expect(collect(scene, camera()).opaque).toEqual([])
  })
})

describe('View.prepare', () => {
  it('draws the scene as it could be until nothing is compiling, says how far it has got, and leaves the true picture', async () => {
    const view = new View({ canvas: page.canvas(), renderMode: 'manual' })
    const shown = view.scene.add(new Mesh({ geometry: box() }))
    const later = view.scene.add(new Mesh({ geometry: box(), material: { color: 'red', metalness: 1 }, visible: false }))
    const progress = []
    expect(await view.prepare({ also: ['dissolve', 'outline', 'silhouette'], onProgress: (done, total) => progress.push([done, total]) })).toBe(view)
    expect(progress.length).toBeGreaterThan(0)
    const [done, total] = progress.at(-1)
    expect(done).toBe(total)
    // the picture left is the scene's own: the hidden mesh isn't in it
    expect(view.lastFrame.opaque.map((i) => i.node)).toEqual([shown])
    expect(later.visible).toBe(false)
    // and showing it now compiles nothing new
    const before = view.renderer.info.programs
    later.visible = true
    later.dissolve = 0.5
    shown.outline = '#fff'
    view.render()
    expect(view.renderer.info.programs).toBe(before)
    view.dispose()
  })

  it('readies an extra for only the nodes named, and so makes fewer programs', async () => {
    const build = () => {
      const view = new View({ canvas: page.canvas(), renderMode: 'manual' })
      const land = view.scene.add(new Group())
      land.add(new Mesh({ geometry: box() }))
      land.add(new InstancedMesh({ geometry: box(), count: 2 }))
      const units = view.scene.add(new Group())
      const unit = units.add(new Mesh({ geometry: box() }))
      return { view, land, units, unit }
    }
    const all = build()
    await all.view.prepare({ also: ['dissolve', 'outline'] })
    const some = build()
    await some.view.prepare({ also: { dissolve: [some.units], outline: [some.units] } })
    expect(some.view.renderer.info.programs).toBeLessThan(all.view.renderer.info.programs)
    // what was named is ready: dissolving and outlining it compiles nothing new
    const before = some.view.renderer.info.programs
    some.unit.dissolve = 0.5
    some.units.outline = '#fff'
    some.view.render()
    expect(some.view.renderer.info.programs).toBe(before)
    // true is everything, as the list is
    const whole = build()
    await whole.view.prepare({ also: { dissolve: true, outline: true } })
    expect(whole.view.renderer.info.programs).toBe(all.view.renderer.info.programs)
    for (const { view } of [all, some, whole]) view.dispose()
  })

  it('refuses what it does not know', async () => {
    const other = new View({ canvas: page.canvas(), renderMode: 'manual' })
    await expect(other.prepare({ also: { dissolve: 'units' } })).rejects.toThrow('also.dissolve is true or a list of nodes')
    await expect(other.prepare({ also: { glow: true } })).rejects.toThrow("'prepare: also'")
    other.dispose()
    const view = new View({ canvas: page.canvas(), renderMode: 'manual' })
    await expect(view.prepare({ also: ['glow'] })).rejects.toThrow("'prepare: also'")
    view.dispose()
  })
})
