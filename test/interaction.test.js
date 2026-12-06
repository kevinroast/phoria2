import { describe, expect, it } from 'vitest'
import {
  DirectionalLight, Group, InstancedMesh, Label, Lines, Mesh, OrthographicCamera, PerspectiveCamera, Points, Raycaster,
  Box3, Scene, Texture, Vec3, box, cameraPreset, grid, plane,
} from '../src/index.js'
import { collect } from '../src/frame.js'
import { mat4, vec4 } from '../src/math.js'
import { explain } from '../src/explain.js'
import { fitPoints, framingScale } from '../src/presets.js'
import { alignColumns, layoutLabels, leaderEnd, placeBox, stackColumns } from '../src/labelLayout.js'
import { OrbitControl } from '../src/OrbitControl.js'
import { ChangeWatch } from '../src/watch.js'

const camera = () => new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0], aspect: 1 })
const PIXEL = new Texture({ image: { width: 1, height: 1, data: new Uint8Array(4) } })

describe('data binding', () => {
  it('hands back the row for the instance, point or node that was hit', () => {
    const rows = [{ name: 'a' }, { name: 'b' }, { name: 'c' }]
    const bars = new InstancedMesh({ geometry: box(1), data: rows, instances: rows.map((_, i) => ({ position: [(i - 1) * 3, 0, 0] })) })
    expect(bars.count).toBe(3)
    const rc = new Raycaster().setFromCamera([0, 0], camera())
    expect(rc.intersect(bars)[0]).toMatchObject({ instance: 1, datum: { name: 'b' } })

    const pts = new Points({ geometry: { positions: [0, 0, 0, 5, 5, 5] }, data: ['first', 'second'] })
    expect(new Raycaster().setFromCamera([0, 0], camera()).intersect(pts)[0].datum).toBe('first')

    const mesh = new Mesh({ geometry: box(1), data: { id: 7 } })
    expect(new Raycaster().setFromCamera([0, 0], camera()).intersect(mesh)[0].datum).toEqual({ id: 7 })
    expect(new Raycaster().setFromCamera([0, 0], camera()).intersect(new Mesh({ geometry: box(1) }))[0].datum).toBeNull()
  })

  it('takes count from the data and points userData habits at data', () => {
    expect(new InstancedMesh({ geometry: box(1), data: [1, 2, 3, 4] }).count).toBe(4)
    expect(() => new Mesh({ geometry: box(1), userData: {} })).not.toThrow()
    expect(() => new Mesh({ geometry: box(1), rows: [] })).toThrow("use 'data'")
  })
})

describe('labels', () => {
  it('places boxes around their point', () => {
    expect(placeBox(100, 100, 40, 20, 'center', [0, 0])).toEqual([80, 90])
    expect(placeBox(100, 100, 40, 20, 'above', [0, 0])).toEqual([80, 74])
    expect(placeBox(100, 100, 40, 20, 'below', [0, 0])).toEqual([80, 106])
    expect(placeBox(100, 100, 40, 20, 'left', [0, 0])).toEqual([54, 90])
    expect(placeBox(100, 100, 40, 20, 'right', [5, -5])).toEqual([111, 85])
  })

  it('sets callouts in a column at an edge of the view, level with their point, with a leader to them', () => {
    // 16px in from the edge whatever the point's x; offset moves it in and up or down
    expect(placeBox(300, 100, 40, 20, 'center', [0, 0], 'left', 800)).toEqual([16, 90])
    expect(placeBox(300, 100, 40, 20, 'above', [10, -9], 'left', 800)).toEqual([26, 81])
    expect(placeBox(300, 100, 40, 20, 'center', [0, 0], 'right', 800)).toEqual([744, 90])
    // the leader meets the box's nearest point - its near side, or a corner
    expect(leaderEnd(300, 100, { left: 16, top: 90, width: 40, height: 20 })).toEqual([56, 100])
    expect(leaderEnd(300, 140, { left: 16, top: 90, width: 40, height: 20 })).toEqual([56, 110])
    // a point in its own label needs none
    expect(leaderEnd(30, 100, { left: 16, top: 90, width: 40, height: 20 })).toBeNull()
  })

  it('spaces out a column of callouts in order, each as near its point as it can be', () => {
    const at = (top, edge = 'left') => ({ top, height: 20, edge })
    // apart already: left alone
    const apart = [at(0), at(50)]
    stackColumns(apart, 400)
    expect(apart.map((b) => b.top)).toEqual([0, 50])
    // two wanting the same place: centred on it, one above the other, 4 apart
    const pair = [at(100), at(100)]
    stackColumns(pair, 400)
    expect(pair.map((b) => b.top)).toEqual([88, 112])
    // three crowding a point: in order, the group centred where they wanted to be
    const three = [at(110), at(100), at(105)]
    stackColumns(three, 400)
    expect(three.map((b) => b.top)).toEqual([129, 81, 105])
    // the columns are spaced on their own, and labels at no edge aren't touched
    const sides = [at(100), at(100, 'right'), { top: 100, height: 20, edge: null }]
    stackColumns(sides, 400)
    expect(sides.map((b) => b.top)).toEqual([100, 100, 100])
    // a group running off the top or bottom is kept inside the view
    const top = [at(0), at(0), at(0)]
    stackColumns(top, 400)
    expect(top.map((b) => b.top)).toEqual([0, 24, 48])
    const bottom = [at(390), at(390)]
    stackColumns(bottom, 400)
    expect(bottom.map((b) => b.top)).toEqual([356, 380])
  })

  it('lines up each column of callouts, and meets them at the inner end of their bottom edge', () => {
    const boxes = [{ left: 16, width: 40, edge: 'left' }, { left: 16, width: 90, edge: 'left' }, { left: 724, width: 60, edge: 'right' }, { left: 50, width: 30, edge: null }]
    alignColumns(boxes)
    // as wide as the widest in the column; the right column keeps its right side where it was
    expect(boxes.map((b) => [b.left, b.width])).toEqual([[16, 90], [16, 90], [724, 60], [50, 30]])
    const right = [{ left: 724, width: 60, edge: 'right' }, { left: 694, width: 90, edge: 'right' }]
    alignColumns(right)
    expect(right.map((b) => [b.left, b.width])).toEqual([[694, 90], [694, 90]])
    // the leader meets the end of the underline: inner side, bottom
    expect(leaderEnd(300, 50, { left: 16, top: 90, width: 90, height: 20 }, 'left')).toEqual([106, 110])
    expect(leaderEnd(300, 150, { left: 694, top: 90, width: 90, height: 20 }, 'right')).toEqual([694, 110])
    // on the middle of a 1px underline, not below it
    expect(leaderEnd(300, 150, { left: 694, top: 90, width: 90, height: 20 }, 'right', 1)).toEqual([694, 109.5])
  })

  it('keeps leader and edge on a label, through JSON, and points callout habits at them', () => {
    const label = new Label({ text: 'Vent', position: [0, 1, 0], leader: true, edge: 'right', offset: [0, -9] })
    expect([label.leader, label.edge]).toEqual([true, 'right'])
    expect(label.toJSON()).toMatchObject({ leader: true, edge: 'right' })
    expect(new Label({ text: 'plain' }).toJSON()).not.toHaveProperty('edge')
    expect(() => new Label({ text: 'x', edge: /** @type {any} */ ('top') })).toThrow('edge')
    expect(() => new Label({ text: 'x', /** @type {any} */ callout: true })).toThrow('use leader: true')
    expect(() => new Label({ text: 'x', /** @type {any} */ column: 'left' })).toThrow("use edge: 'left' | 'right'")
  })

  it('hides overlapping labels by priority, then nearness, and always shows overlap: show', () => {
    const at = (left, priority = 0, depth = 1, overlap = 'hide') => ({ left, top: 0, width: 50, height: 20, priority, overlap, depth })
    // 30px apart, two 50px labels share 40% - too much for a label newly showing
    expect(layoutLabels([at(0), at(30)])).toEqual(['show', 'hide'])
    expect(layoutLabels([at(0), at(30, 1)])).toEqual(['hide', 'show'])
    expect(layoutLabels([at(0, 0, 5), at(30, 0, 2)])).toEqual(['hide', 'show'])
    expect(layoutLabels([at(0, 5), at(30, 0, 1, 'show')])).toEqual(['hide', 'show'])
    // apart, both show; 'show' labels show even when they overlap each other
    expect(layoutLabels([at(0), at(100)])).toEqual(['show', 'show'])
    expect(layoutLabels([at(0, 0, 1, 'show'), at(10, 0, 1, 'show')])).toEqual(['show', 'show'])
  })

  it('keeps new labels apart, keeps labels that were showing, and dims instead of hiding', () => {
    const at = (left, extra = {}) => ({ left, top: 0, width: 50, height: 20, priority: 0, overlap: 'hide', depth: 1, ...extra })
    // a new label needs half its line height (10px) clear beside the last
    expect(layoutLabels([at(0), at(60)])).toEqual(['show', 'show'])
    expect(layoutLabels([at(0), at(57)])).toEqual(['show', 'hide'])
    // above or below, it may run in by a tenth of its height
    expect(layoutLabels([at(0), at(10, { top: 18 })])).toEqual(['show', 'show'])
    expect(layoutLabels([at(0), at(10, { top: 17 })])).toEqual(['show', 'hide'])
    // a label already showing holds on until it runs a tenth of its line height (2px) into one beside
    // it, where a new one wouldn't show, and wins a tie against a new one
    expect(layoutLabels([at(0, { priority: 1 }), at(48, { sticky: true })])).toEqual(['show', 'show'])
    expect(layoutLabels([at(0, { priority: 1 }), at(48)])).toEqual(['show', 'hide'])
    expect(layoutLabels([at(0), at(48, { sticky: true })])).toEqual(['hide', 'show'])
    expect(layoutLabels([at(0, { priority: 1 }), at(46, { sticky: true })])).toEqual(['show', 'hide'])
    // and a fifth (4px) above or below
    expect(layoutLabels([at(0, { priority: 1 }), at(10, { top: 16, sticky: true })])).toEqual(['show', 'show'])
    expect(layoutLabels([at(0, { priority: 1 }), at(10, { top: 15, sticky: true })])).toEqual(['show', 'hide'])
    // a dimmed label is drawn faint, and doesn't block the next one
    expect(layoutLabels([at(0), at(30, { overlap: 'dim' }), at(60)])).toEqual(['show', 'dim', 'show'])
    // covered by geometry: always loses, by its own rule, and blocks nothing; 'show' shows anyway
    expect(layoutLabels([at(0, { covered: true }), at(10)])).toEqual(['hide', 'show'])
    expect(layoutLabels([at(0, { covered: true, overlap: 'dim', priority: 1 }), at(10)])).toEqual(['dim', 'show'])
    expect(layoutLabels([at(0, { covered: true, overlap: 'show' })])).toEqual(['show'])
  })

  it('makes one label per instance from its data, at the top of each instance', () => {
    const scene = new Scene()
    const rows = [{ v: 10 }, { v: null }, { v: 30 }]
    scene.add(new InstancedMesh({
      geometry: box(1), data: rows, labels: { text: (row) => row.v, place: 'above', priority: 2 },
      instances: rows.map((_, i) => ({ position: [i, 0, 0], scale: [1, 2, 1] })),
    }))
    scene.add(new Label({ text: 'title', position: [0, 3, 0], overlap: 'show', offset: [0, -4] }))
    scene.updateWorldTree()
    const labels = collect(scene, camera()).labels
    expect(labels.map((l) => l.text)).toEqual(['10', '30', 'title'])
    expect(labels[1].position.toArray()).toEqual([2, 1, 0])
    expect(labels[0]).toMatchObject({ index: 0, style: { place: 'above', priority: 2, overlap: 'hide' } })
    expect(labels[2]).toMatchObject({ index: null, style: { overlap: 'show', offset: [0, -4] } })
    expect(labels[0].key).not.toBe(labels[1].key)
  })

  it('makes several labels per instance from a list, each its own label, with how far zoomed in it is', () => {
    const scene = new Scene()
    scene.add(new InstancedMesh({
      geometry: box(1), data: [{ s: 'H', n: 'Hydrogen' }, { s: 'He', n: 'Helium' }],
      labels: [{ text: (e) => e.s }, { text: (e) => e.n, minScale: 40, className: 'detail' }],
      instances: [{ position: [0, 0, 0] }, { position: [2, 0, 0] }],
    }))
    scene.updateWorldTree()
    const cam = camera()
    const labels = collect(scene, cam).labels
    expect(labels.map((l) => l.text)).toEqual(['H', 'He', 'Hydrogen', 'Helium'])
    expect(new Set(labels.map((l) => l.key)).size).toBe(4)
    expect(labels[2].style).toMatchObject({ minScale: 40, className: 'detail' })
    // half the view's height in world units at the point is 1 / scale: the projection's scale over its depth
    // the label sits on the box's top face, in the plane z = 0: 10 from the camera
    expect(labels[0].scale).toBeCloseTo(cam.projectionMatrix[5] / 10, 6)
    expect(() => new InstancedMesh({ geometry: box(1), count: 1, labels: [] })).toThrow('at least one')
    expect(() => new Label({ text: 'x', minScale: -2 })).toThrow("'minScale'")
  })

  it('checks label options', () => {
    expect(() => new Label({ text: 'x', place: 'top' })).toThrow("'place' 'top' is not valid")
    expect(() => new Label({ text: 'x', anchor: 'top' })).toThrow("use place:")
    expect(() => new InstancedMesh({ geometry: box(1), count: 1, labels: { text: 'x' } })).toThrow("'labels' must be { text: (datum, index) => string")
    expect(() => new Points({ geometry: { positions: [0, 0, 0] }, labels: { text: () => 'a', zIndex: 2 } })).toThrow("use 'priority'")
    expect(new Label({ text: 'x', place: 'right', priority: 3 }).toJSON()).toMatchObject({ type: 'label', text: 'x', place: 'right', priority: 3 })
  })
})

describe('ChangeWatch', () => {
  it('reports changes to anything that affects the picture, and nothing else', () => {
    const scene = new Scene()
    const cam = camera()
    const cube = scene.add(new Mesh({ geometry: box(1), material: { color: 'red' } }))
    const bars = scene.add(new InstancedMesh({ geometry: box(1), count: 2 }))
    const light = scene.add(new DirectionalLight({ direction: [0, -1, 0] }))
    const label = scene.add(new Label({ text: 'a' }))
    const watch = new ChangeWatch()
    expect(watch.changed(scene, cam)).toBe(true)
    expect(watch.changed(scene, cam)).toBe(false)

    const changes = [
      () => { cube.position.x = 1 },
      () => cube.material.color.set('blue'),
      () => { cube.material.roughness = 0.9 },
      () => { cube.material.map = PIXEL },
      // the same texture, moved to another slot
      () => { cube.material.map = null; cube.material.emissiveMap = PIXEL },
      () => cube.geometry.needsUpdate(),
      () => bars.setColor(0, 'green'),
      () => { light.intensity = 2 },
      () => { label.text = 'b' },
      () => { cam.position.z = 12 },
      () => { scene.background = '#123456' },
      () => scene.add(new Group()),
      () => { cube.visible = false },
    ]
    for (const change of changes) {
      change()
      expect(watch.changed(scene, cam)).toBe(true)
      expect(watch.changed(scene, cam)).toBe(false)
    }
    // inside a hidden node nothing matters until it shows again
    cube.material.color.set('white')
    expect(watch.changed(scene, cam)).toBe(false)
  })
})

describe('camera presets', () => {
  it('makes orthographic views from the named directions', () => {
    const iso = cameraPreset('isometric', { distance: 10 })
    expect(iso).toBeInstanceOf(OrthographicCamera)
    const p = iso.position.toArray().map((v) => +v.toFixed(3))
    expect(p[0]).toBe(p[1])
    expect(p[1]).toBe(p[2])
    expect(cameraPreset('top').position.toArray()).toEqual([0, 10, 0])
    expect(cameraPreset('front', { target: [1, 2, 3], distance: 5 }).position.toArray()).toEqual([1, 2, 8])
    expect(cameraPreset('perspective')).toBeInstanceOf(PerspectiveCamera)
    expect(() => cameraPreset(/** @type {any} */ ('plan'))).toThrow("use 'top'")
    expect(() => cameraPreset(/** @type {any} */ ('isometrc'))).toThrow("did you mean 'isometric'")
  })
})

describe('framing', () => {
  it('keeps the framed height, width, or everything as the canvas changes shape', () => {
    // set up for 1.5:1, shown in a square
    expect(framingScale('height', 1.5, 1)).toBe(1)
    expect(framingScale('width', 1.5, 1)).toBe(1.5)
    expect(framingScale('both', 1.5, 1)).toBe(1.5)
    // shown wider than designed: 'width' zooms in to keep the width; 'both' keeps the height
    expect(framingScale('width', 1.5, 3)).toBe(0.5)
    expect(framingScale('both', 1.5, 3)).toBe(1)
    expect(framingScale('both', 1.5, 0)).toBe(1)
  })
})

describe('fitting a box - its corners, by fitPoints', () => {
  /** @param {Box3} b */
  const cornersOf = (b) => Array.from({ length: 8 }, (_, i) => [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]])
  // how far out the box's furthest corner lands, in clip space - 1 is the edge of the view
  const reach = (b, cam) => {
    cam.updateWorld()
    const vp = mat4.multiply(new Float32Array(16), cam.projectionMatrix, cam.viewMatrix)
    let most = 0
    for (let i = 0; i < 8; i++) {
      const p = vec4.transformMat4(new Float32Array(4), [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2], 1], vp)
      most = Math.max(most, Math.abs(p[0] / p[3]), Math.abs(p[1] / p[3]))
    }
    return most
  }
  // a perspective camera placed as frame() places it
  const fitted = (b, from, { fov = 45, aspect = 1.5, padding = 0 } = {}) => {
    const direction = new Vec3(from[0], from[1], from[2]).normalize()
    const { center, size: distance } = fitPoints(cornersOf(b), direction, { fov, aspect, padding })
    return { distance, camera: new PerspectiveCamera({ fov, aspect, position: center.clone().add(direction.multiplyScalar(distance)), target: center }) }
  }

  it('puts every corner just inside the view', () => {
    const cube = new Box3([-1, 0, -1], [1, 2, 1])
    expect(reach(cube, fitted(cube, [0.6, 0.45, 1]).camera)).toBeCloseTo(1, 3)
    // padding leaves a margin
    expect(reach(cube, fitted(cube, [0.6, 0.45, 1], { padding: 0.25 }).camera)).toBeLessThan(0.85)
  })

  it('brings a flat, wide box closer than the sphere round it would', () => {
    const floor = new Box3([-13, 0, -13], [13, 1, 13])
    const { distance, camera } = fitted(floor, [0, 1.2, 1])
    expect(reach(floor, camera)).toBeCloseTo(1, 3)
    const sphere = floor.getRadius() / Math.sin(45 * Math.PI / 360)
    expect(distance).toBeLessThan(sphere * 0.8)
  })

  it('handles a view straight down', () => {
    const plan = new Box3([-10, 0, -5], [10, 0, 5])
    const { distance, camera } = fitted(plan, [0, 1, 0])
    expect(Number.isFinite(distance)).toBe(true)
    expect(reach(plan, camera)).toBeCloseTo(1, 3)
  })

  it('fits points centred across the view and just below its middle, the furthest on an edge', () => {
    const b = new Box3([-5, 0, -3], [5, 6, 3])
    const points = []
    for (let i = 0; i < 8; i++) points.push([i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]])
    const direction = new Vec3(0.5, 0.6, 1).normalize(), fov = 45, aspect = 1.5
    const { center, size } = fitPoints(points, direction, { fov, aspect })
    const cam = new PerspectiveCamera({ fov, aspect, position: center.clone().add(direction.clone().multiplyScalar(size)), target: center })
    cam.updateWorld()
    const vp = mat4.multiply(new Float32Array(16), cam.projectionMatrix, cam.viewMatrix)
    const ndc = points.map((p) => { const q = vec4.transformMat4(new Float32Array(4), [p[0], p[1], p[2], 1], vp); return [q[0] / q[3], q[1] / q[3]] })
    const xs = ndc.map((q) => q[0]), ys = ndc.map((q) => q[1])
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(0, 2)
    // its middle 0.12 of the half-height below the view's, so it stands rather than hangs
    expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(-0.12, 2)
    expect(Math.max(...ndc.flat().map(Math.abs))).toBeCloseTo(1, 2)
    // padding leaves a margin
    const padded = fitPoints(points, direction, { fov, aspect, padding: 0.25 })
    expect(padded.size).toBeGreaterThan(size)
    // orthographic: the height that fits them, centred on their middle
    const plan = fitPoints([[-10, 0, -5], [10, 0, 5]], [0, 1, 0], { aspect: 2 })
    expect(plan.size).toBeCloseTo(10)
    expect(plan.center.toArray().map((v) => Math.round(v * 1e6) / 1e6 || 0)).toEqual([0, 0, 0])
  })

  it('gives an orthographic height that fits the box at the aspect', () => {
    const plan = new Box3([-10, 0, -5], [10, 0, 5])
    // from above, the plan is 20 across and 10 deep: a 2:1 view fits it at height 10, a square one needs 20
    expect(fitPoints(cornersOf(plan), [0, 1, 0], { aspect: 2 }).size).toBeCloseTo(10)
    expect(fitPoints(cornersOf(plan), [0, 1, 0], { aspect: 1 }).size).toBeCloseTo(20)
    expect(fitPoints(cornersOf(plan), [0, 1, 0], { aspect: 2, padding: 0.2 }).size).toBeCloseTo(12)
  })
})

describe('OrbitControl', () => {
  const element = /** @type {any} */ ({ style: {}, clientHeight: 100, addEventListener() {}, removeEventListener() {} })

  it('zooms towards the pointer, keeping the point under it still', () => {
    const cam = new OrthographicCamera({ position: [0, 0, 10], target: [0, 0, 0], height: 10, aspect: 1 })
    const control = new OrbitControl(cam, element)
    // the pointer at the right edge, half way up: world x = 5 at the target
    control.zoomAt(0.5, 1, 0)
    expect(cam.height).toBe(5)
    // the view is now 5 wide, so the right edge is 2.5 from the centre - the centre moved to 2.5
    expect(cam.target.x).toBeCloseTo(2.5)
    expect(cam.position.x).toBeCloseTo(2.5)
    expect(cam.target.x + cam.height / 2).toBeCloseTo(5)
  })

  it('has a map mode and explains three.js option names', () => {
    expect(new OrbitControl(camera(), element, { mode: 'map' }).mode).toBe('map')
    expect(() => new OrbitControl(camera(), element, { mode: 'pan' })).toThrow("'mode' 'pan' is not valid")
    expect(() => new OrbitControl(camera(), element, { enableRotate: false })).toThrow("use mode: 'map'")
  })
})

describe('explain', () => {
  const info = (scene, cam, extra = {}) => {
    scene.updateWorldTree()
    return explain({
      width: 800, height: 600, pixelRatio: 2, renderMode: 'auto', running: false, frame: collect(scene, cam), labels: null,
      bounds: scene.bounds, nodes: 3, autoLight: true, contextLost: false,
      interaction: { hover: 0, click: 0, tooltip: false, highlight: false }, ...extra,
    })
  }

  it('describes the frame and warns about the usual mistakes', () => {
    const scene = new Scene()
    expect(info(scene, camera())).toContain('the scene has nothing to draw')

    scene.add(new Mesh({ geometry: box(1), position: [0, 0, 50] }))
    expect(info(scene, camera())).toContain('nothing is in view')

    const far = new Scene()
    far.add(new Mesh({ geometry: box(1), position: [0, 0, -2000] }))
    expect(info(far, new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, -2000], aspect: 1 }))).toContain('beyond camera.far')

    const ok = new Scene()
    ok.add(new Mesh({ geometry: box(2) }), new Lines({ geometry: grid({ size: 4 }) }))
    const text = info(ok, camera())
    expect(text).toContain('drew 2 - 1 mesh, 1 lines')
    expect(text).toContain('No warnings.')
    expect(info(ok, camera(), { autoLight: false })).toContain('no lights and autoLight is off')
    expect(info(ok, camera(), { width: 0 })).toContain('the canvas is 0 x 600')
  })

  it('reports shadows and the environment, and what stops shadows showing', () => {
    const scene = new Scene({ environment: { image: { data: new Float32Array(4), width: 1, height: 1 }, url: 'studio.hdr' } })
    const sun = scene.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true }))
    expect(info(scene, camera())).toContain("environment 'studio.hdr' (HDR)")
    const cube = scene.add(new Mesh({ geometry: box(1) }))
    expect(info(scene, camera())).toContain('a light has castShadow but nothing casts')
    cube.castShadow = true
    expect(info(scene, camera())).toContain('nothing in view has receiveShadow')
    scene.add(new Mesh({ geometry: plane(10), position: [0, -1, 0], receiveShadow: true }))
    const text = info(scene, camera())
    expect(text).toMatch(/Shadows: 1 caster, 1 receiver in view, [\d.e-]+ units per shadow texel/)
    expect(text).toContain('No warnings.')
    // a small texel (0.0026 here - the old formatter said 0) is said with its digits
    const small = new Scene()
    small.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true }))
    small.add(new Mesh({ geometry: box(5), castShadow: true }))
    small.add(new Mesh({ geometry: plane(16), position: [0, -2.5, 0], receiveShadow: true }))
    const said = /([\d.e-]+) units per shadow texel/.exec(info(small, camera()))?.[1]
    expect(Number(said)).toBeGreaterThan(0)
    expect(said).not.toBe('0')
    void sun
  })
})
