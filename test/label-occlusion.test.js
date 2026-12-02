// Whether a label is hidden behind something: a ray a label against what the frame drew. Sorting the
// solids across the screen first (Raycaster.sortForScreen) must change how many are tested, never the
// answer - and a long thin shape's box is tried before its triangles without losing a hit.
import { describe, expect, it } from 'vitest'
import { InstancedMesh, Mesh, OrthographicCamera, PerspectiveCamera, Raycaster, Scene, box, plane, sphere } from '../src/index.js'
import { collect } from '../src/frame.js'

/** Numbers the same every run. @param {number} seed */
const random = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647

/**
 * A scene to hide labels in: instanced bars of every height on a grid, a few meshes among them - one
 * huge, one round the camera, one off to the side - and a floor.
 */
function crowded(rnd) {
  const scene = new Scene()
  const bars = scene.add(new InstancedMesh({ geometry: box(1), count: 144 }))
  for (let i = 0; i < 144; i++) {
    const h = 0.2 + rnd() * 6
    bars.setInstance(i, { position: [(i % 12) * 1.5 - 8, h / 2, Math.floor(i / 12) * 1.5 - 8], scale: [0.6 + rnd(), h, 0.6 + rnd()], rotation: [0, rnd() * 3, 0] })
  }
  scene.add(new Mesh({ geometry: plane(60) }))
  scene.add(new Mesh({ geometry: sphere({ radius: 2 }), position: [3, 3, 4] }))
  scene.add(new Mesh({ geometry: box(40), position: [0, 0, -60] }))
  scene.add(new Mesh({ geometry: box(1), position: [200, 0, 0] }))
  scene.updateWorldTree()
  return { scene, bars }
}

describe('label occlusion', () => {
  it('answers the same with the solids sorted across the screen as with every one tested', () => {
    const rnd = random(11)
    const cameras = [
      new PerspectiveCamera({ position: [14, 9, 16], target: [0, 2, 0], aspect: 4 / 3 }),
      // among the bars: some are round the camera or behind it
      new PerspectiveCamera({ position: [0.4, 2, 0.7], target: [5, 1, 5], aspect: 4 / 3, fov: 70 }),
      new OrthographicCamera({ position: [10, 12, 14], target: [0, 2, 0], height: 16, aspect: 4 / 3 }),
    ]
    let hidden = 0, shown = 0
    for (const camera of cameras) {
      const { scene, bars } = crowded(rnd)
      const frame = collect(scene, camera)
      const solids = Raycaster.solids(frame.opaque, frame.transparent)
      const all = new Raycaster().from(camera), sorted = new Raycaster().from(camera).sortForScreen(solids)
      for (let k = 0; k < 600; k++) {
        const ndc = [rnd() * 2 - 1, rnd() * 2 - 1]
        const distance = 1 + rnd() * 40
        // a label on nothing, and one on a bar (which doesn't hide its own)
        const skip = k % 3 ? null : bars, instance = k % 3 ? null : Math.floor(rnd() * 144)
        all.through(ndc)
        sorted.through(ndc)
        const expected = all.blocked(solids, distance, skip, instance)
        expect(sorted.blocked(solids, distance, skip, instance, ndc)).toBe(expected)
        if (expected) hidden++
        else shown++
      }
    }
    // the cases covered both answers, many times
    expect(hidden).toBeGreaterThan(200)
    expect(shown).toBeGreaterThan(200)
  })

  it('goes back to testing every solid once solids() has been asked again, or for a point off the screen', () => {
    const camera = new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
    const scene = new Scene()
    scene.add(new Mesh({ geometry: box(2) }))
    scene.updateWorldTree()
    const frame = collect(scene, camera)
    const rc = new Raycaster().from(camera)
    let solids = Raycaster.solids(frame.opaque, frame.transparent)
    rc.sortForScreen(solids)
    rc.through([0, 0])
    expect(rc.blocked(solids, 20, null, null, [0, 0])).toBe(true)
    // another list: the sorting was of the last one's spheres, and isn't used
    const other = new Scene()
    other.add(new Mesh({ geometry: box(2), position: [0, 0, 3] }))
    other.add(new Mesh({ geometry: box(1), position: [3, 0, 0] }))
    other.updateWorldTree()
    const next = collect(other, camera)
    solids = Raycaster.solids(next.opaque, next.transparent)
    expect(rc.blocked(solids, 20, null, null, [0, 0])).toBe(true)
    expect(rc.blocked(solids, 5, null, null, [0, 0])).toBe(false) // its face is 6 away
    // a ray said to go off the screen's edge is tested against everything: the grid has no cell for it
    rc.sortForScreen(solids)
    rc.ray.origin.set(3, 0, 10)
    rc.ray.direction.set(0, 0, -1)
    expect(rc.blocked(solids, 20, null, null, [5, 0])).toBe(true)
  })

  it('tries a shape\'s box before its triangles, and still finds what a ray through its bounding sphere hits', () => {
    // a tall thin bar: its sphere is wide, the bar a sliver of it
    const scene = new Scene()
    const bar = scene.add(new Mesh({ geometry: box({ width: 0.2, height: 8, depth: 0.2 }), rotation: [0, 0.6, 0.3] }))
    scene.updateWorldTree()
    const rnd = random(5)
    let hits = 0, misses = 0
    for (let k = 0; k < 400; k++) {
      const rc = new Raycaster()
      rc.ray.origin.set(rnd() * 6 - 3, rnd() * 8 - 4, 12)
      rc.ray.direction.set(rnd() * 0.2 - 0.1, rnd() * 0.2 - 0.1, -1).normalize()
      const found = rc.intersect(bar)
      // against every triangle, the box left out of it: the same ray on a copy whose bounds are huge
      const far = Float32Array.from(bar.geometry.positions)
      const brute = new Mesh({ geometry: bar.geometry.clone(), rotation: [0, 0.6, 0.3] })
      brute.geometry.positions.set(far)
      Object.defineProperty(brute.geometry, 'bounds', { value: { min: [-1e6, -1e6, -1e6], max: [1e6, 1e6, 1e6], isEmpty: () => false } })
      brute.updateWorld()
      const expected = rc.intersect(brute)
      expect(found.length).toBe(expected.length)
      if (found.length) {
        expect(found[0].distance).toBeCloseTo(expected[0].distance, 4)
        expect(found[0].face).toBe(expected[0].face)
        hits++
      } else misses++
    }
    expect(hits).toBeGreaterThan(5)
    expect(misses).toBeGreaterThan(100)
  })
})
