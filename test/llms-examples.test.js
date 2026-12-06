// The examples in llms-full.txt that run without a page: what agents copy has to work.
import { describe, expect, it } from 'vitest'
import { Group, InstancedMesh, Lines, Mesh, NullRenderer, PerspectiveCamera, Raycaster, Scene, Text, box, curve, create, ellipse, registerType } from '../src/index.js'
import { Timeline, follow, reveal, face } from '../src/motion/index.js'
import { Emitter, Body } from '../src/particles/index.js'
import { chart, formatValue, scaleBand, scaleLinear, tickStep } from '../src/charts/index.js'
import { afterAll } from 'vitest'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

describe('llms-full.txt examples', () => {
  it('GPU labels per instance, and Text on the floor and facing the camera', () => {
    const racks = [{ id: 'A1-001', alarm: null }, { id: 'A1-002', alarm: 'fan failure' }]
    const mesh = new InstancedMesh({ geometry: box(1), data: racks, labels: [
      { text: (r) => r.id, place: 'above', className: 'rack', priority: (r) => (r.alarm ? 2 : 0), minScale: 12, render: 'gpu' },
      { text: (r) => r.alarm, place: 'above', offset: [0, -16], className: 'alarm', priority: 3, render: 'gpu' },
    ] })
    expect(/** @type {any[]} */ (mesh.labels).map((l) => l.render)).toEqual(['gpu', 'gpu'])
    const scene = new Scene()
    scene.add(new Text({ text: 'Hall B', size: 1.2, position: [0, 0.02, 4], rotation: [-Math.PI / 2, 0, 0], color: '#7f8ea6' }))
    const pdu = scene.add(new Text({ text: 'PDU overload', size: 0.4, position: [3, 2.6, 0], facing: 'camera', color: '#ffd166', halo: '#000' }))
    expect(pdu.halo).toEqual({ color: '#000000', width: 0.08, blur: 0.08 })
  })

  it('motion: a probe follows a dashed route that draws in, on a looping timeline', () => {
    const route = curve([[0, 0, 0], [2, 3, 0], [6, 2, 1]])
    const trail = new Lines({ geometry: route.line({ dash: [0.3, 0.15] }), material: { color: 'orange', width: 2 } })
    const probe = new Group(), flag = new Group({ visible: false }), labels = []
    const story = new Timeline({ loop: true })
    story.add(4, (t) => { follow(probe, route, t); reveal(trail, t) }, { label: 'Transfer', ease: 'inOut' })
    story.add(2, (t) => { flag.visible = t > 0 }, { label: 'Arrival' })
    story.onStep((index, label) => labels.push(label))
    story.update(5)
    expect(labels).toEqual(['Transfer', 'Arrival'])
    expect(flag.visible).toBe(true)
    expect(probe.position.distanceTo(route.at(1))).toBeLessThan(1e-4)
    story.seekStep('Transfer')
    expect(story.label).toBe('Transfer')
    face(probe, [0, 1, 0], { forward: '+y' })
    expect(route.tube({ radius: 0.1, sides: 6 }).positions.length).toBeGreaterThan(0)
    expect(ellipse({ radiusX: 4, radiusZ: 3, center: [8, 0, 0] }).closed).toBe(true)
  })

  it('particles: an emitter with a colour fade and a burst, and a Body moving a node', () => {
    const sparks = new Emitter({
      rate: 200, velocity: [0, 3, 0], velocitySpread: 1, gravity: [0, -9.8, 0],
      lifetime: [0.8, 1.4], color: ['#ffd27f', '#ff5a1f', '#000'],
    })
    sparks.burst(500, { velocitySpread: 8 })
    expect(sparks.count).toBe(500)
    const rock = new Group(), body = new Body({ velocity: [0, 20, 0], gravity: [0, -9.8, 0] })
    rock.onUpdate(body.update)
    body.impulse([1, 0, 0])
    body.update(rock, 0.1)
    expect(rock.position[0]).toBeGreaterThan(0)
  })

  it('plain data: create() builds a group with a mesh and a label', () => {
    const crate = create({
      type: 'group', children: [
        { type: 'mesh', geometry: { type: 'box', size: 2 }, material: { color: 'orange' }, position: [0, 1, 0] },
        { type: 'label', text: 'Crate', position: [0, 2.4, 0] },
      ],
    })
    expect(crate.children.map((c) => c.constructor.name)).toEqual(['Mesh', 'Label'])
    expect(create(crate.toJSON()).children[0]).toBeInstanceOf(Mesh)
  })

  it('testing without a GPU: a NullRenderer counts frames, a Raycaster finds what is below', () => {
    const scene = new Scene()
    const floor = scene.add(new Mesh({ geometry: box({ width: 4, height: 0.2, depth: 4 }), material: { color: 'grey' } }))
    let ticks = 0
    floor.onUpdate(() => ticks++)
    const renderer = new NullRenderer()
    scene.update(0.016, 0.016)
    renderer.render(scene, new PerspectiveCamera({ position: [0, 2, 8] }))
    expect([ticks, renderer.frameCount]).toEqual([1, 1])
    const ray = new Raycaster()
    ray.ray.origin.set(0, 10, 0); ray.ray.direction.set(0, -1, 0)
    const ground = ray.intersect(scene)[0]
    expect(ground.node).toBe(floor)
    expect(ground.point[1]).toBeCloseTo(0.1)
    floor.position.set(0, 1, 0)
    expect(floor.updateWorldTree()).toBeUndefined()
    expect(floor.worldPosition[1]).toBe(1)
  })

  it('plain data: a node type of your own round-trips through create()', () => {
    class Beacon extends Group {
      static type = 'beacon'
      static get OPTIONS() { return [...super.OPTIONS, 'blink'] }
      constructor({ blink = 1, ...options } = {}) { super(options); this.blink = blink }
      toJSON() { return { ...super.toJSON(), blink: this.blink } }
    }
    registerType(Beacon)
    const beacon = create({ type: 'beacon', blink: 2, position: [0, 3, 0] })
    expect(beacon).toBeInstanceOf(Beacon)
    expect([beacon.blink, beacon.position[1]]).toEqual([2, 3])
    const again = create(JSON.parse(JSON.stringify(beacon.toJSON())))
    expect([again.constructor, again.blink]).toEqual([Beacon, 2])
    expect(() => new Beacon({ blnk: 2 })).toThrow("did you mean 'blink'")
  })

  it('charts: live data appended into a time window, with an SLA rule; rules, decimate and the scales', () => {
    const scene = new Scene()
    const t0 = Date.UTC(2026, 11, 5)
    const row = (s, percentile, ms) => ({ time: new Date(t0 + s * 1000), percentile, ms })
    const firstRows = [row(0, 'p50', 80), row(0, 'p99', 240)]
    const latency = scene.add(chart({
      mark: 'line', data: [], x: 'time', y: 'ms', color: 'percentile',
      rules: [{ y: 300, label: 'SLA', color: '#e15759' }],
    }))
    latency.append(firstRows)
    for (let s = 1; s <= 400; s++) latency.append([row(s, 'p50', 80), row(s, 'p99', 240)], { window: { time: 5 * 60_000 } })
    scene.update(1 / 60, 1)
    expect(latency.data.length).toBe(2 * 301)
    expect(latency.scales.y.domain[1]).toBeGreaterThanOrEqual(300)
    const lines = latency.marks[0].geometry
    expect(lines.drawnVertices).toBeLessThan(lines.positions.length / 3)
    expect(Object.keys(latency.spec.options)).toContain('rules')
    expect(() => chart({ mark: 'line', data: firstRows, x: 'time', y: 'ms', rules: [{ y: [100, 160], label: 'target' }, { x: new Date(t0), label: 'deploy' }], decimate: false })).not.toThrow()
    expect(() => chart({ mark: 'line', data: firstRows, x: 'time', y: 'ms', rules: [{ y: 1 }], frame: false })).toThrow('frame')
    // scales on their own
    const y = scaleLinear({ domain: [0, 120], range: [0, 6] })
    expect([y(60), y.ticks(5).length, tickStep(120, 5)]).toEqual([3, 7, 20])
    const months = scaleBand({ domain: ['Jan', 'Feb', 'Mar'], range: [0, 9], padding: 0.2 })
    expect([months('Feb'), +months.bandwidth.toFixed(2)]).toEqual([4.5, 2.4])
    expect(formatValue(latency.spec.channels.y, 1234.5)).toMatch(/1.?234.5/)
  })
})
