// Orbiting in motion: dragging, panning, zooming and gliding, and the limits holding throughout.
import { afterAll, describe, expect, it } from 'vitest'
import { OrbitControl, OrthographicCamera, PerspectiveCamera, Vec3 } from '../src/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(() => page.restore())

const round = (v) => Math.round(v * 1e4) / 1e4
/** A camera 10 in front of the origin, and a control on a 300 x 150 canvas. */
const orbit = (options = {}, camera = new PerspectiveCamera({ position: [0, 0, 10], target: [0, 0, 0] })) => {
  const element = page.canvas()
  return { control: new OrbitControl(camera, /** @type {any} */ (element), options), element, camera }
}
/** Drag from one point to another with a button (0 left, 2 right), in one move. */
const drag = (element, from, to, button = 0) => {
  element.dispatch('pointerdown', { pointerId: 1, button, pointerType: 'mouse', clientX: from[0], clientY: from[1] })
  element.dispatch('pointermove', { pointerId: 1, clientX: to[0], clientY: to[1] })
  element.dispatch('pointerup', { pointerId: 1, clientX: to[0], clientY: to[1] })
}

describe('orbit limits', () => {
  it('turns no further than minPitch and maxPitch', () => {
    const { control } = orbit({ minPitch: -0.2, maxPitch: 0.5 })
    control.rotate(0, 2)
    expect(round(control.spherical.pitch)).toBe(0.5)
    control.rotate(0, -3)
    expect(round(control.spherical.pitch)).toBe(-0.2)
  })

  it('keeps the picture the right way round all the way up to straight down', () => {
    const { control, camera } = orbit()
    /** Which way is up on screen, in the world - the camera's up, aimed as it is. */
    const screenUp = () => {
      camera.updateMatrix()
      return new Vec3(0, 1, 0).applyQuaternion(camera.quaternion)
    }
    // looking down from the +x side: screen up points away from the camera, along -x
    control.spherical = { yaw: Math.PI / 2, pitch: 1.5, distance: 10 }
    const near = screenUp()
    // turned on up to the limit, just short of straight down: the picture mustn't swing round
    control.rotate(0, 1)
    expect(control.spherical.pitch).toBeGreaterThan(1.569)
    const top = screenUp()
    expect(top.dot(near)).toBeGreaterThan(0.99)
    expect(top[0]).toBeLessThan(-0.99)
    // a camera looking exactly straight down still has north up the screen, as the 'top' preset says
    const above = new PerspectiveCamera({ position: [0, 10, 0], target: [0, 0, 0] })
    above.updateMatrix()
    expect(Array.from(new Vec3(0, 1, 0).applyQuaternion(above.quaternion)).map(round)).toEqual([0, 0, -1])
  })

  it('zooms no closer than minDistance and no further than maxDistance, keeping the direction', () => {
    const { control, camera } = orbit({ minDistance: 4, maxDistance: 20 })
    control.zoomBy(0.1)
    expect(round(control.spherical.distance)).toBe(4)
    control.zoomBy(100)
    expect(round(control.spherical.distance)).toBe(20)
    expect(camera.position.toArray().map(round)).toEqual([0, 0, 20])
  })

  it('zooms an orthographic camera by its view height', () => {
    const { control, camera } = orbit({}, new OrthographicCamera({ position: [0, 0, 10], target: [0, 0, 0], height: 8 }))
    control.zoomBy(0.5)
    expect(camera.height).toBe(4)
    expect(camera.position.z).toBe(10)
  })

  it('pans the camera and its target together, a pixel at a time at the target\'s distance', () => {
    const { control, camera } = orbit()
    control.panBy(30, 0)
    // dragging right moves the scene right: the camera goes left, as much as 30 pixels covers 10 away
    const perPixel = 2 * 10 * Math.tan(Math.PI * 50 / 360) / 150
    expect(round(camera.position.x)).toBe(round(-30 * perPixel))
    expect(round(control.target.x)).toBe(round(camera.position.x))
    expect(round(control.spherical.distance)).toBe(10)
  })
})

describe('orbit by pointer', () => {
  it('turns with a left drag, pans with a right drag, and pans with every drag as a map', () => {
    const { control, element } = orbit()
    drag(element, [100, 75], [150, 75])
    expect(round(control.spherical.yaw)).toBe(round(-50 * 0.005))
    expect(control.target.toArray()).toEqual([0, 0, 0])

    const panned = orbit()
    drag(panned.element, [100, 75], [150, 75], 2)
    expect(panned.control.target.x).toBeLessThan(0)
    expect(round(panned.control.spherical.yaw)).toBe(0)

    const map = orbit({ mode: 'map' })
    drag(map.element, [100, 75], [150, 75])
    expect(map.control.target.x).toBeLessThan(0)
    expect(round(map.control.spherical.yaw)).toBe(0)
  })

  it("leaves the camera alone when disabled, or when pan: false and the drag would pan", () => {
    const off = orbit({ enabled: false })
    drag(off.element, [100, 75], [150, 75])
    expect(off.camera.position.toArray()).toEqual([0, 0, 10])
    const noPan = orbit({ pan: false })
    drag(noPan.element, [100, 75], [150, 75], 2)
    expect(noPan.camera.position.toArray()).toEqual([0, 0, 10])
  })

  it('zooms with the wheel, by zoomSpeed a notch, unless zoom: false', () => {
    const { control, element } = orbit({ zoomSpeed: 0.2, zoomToCursor: false })
    element.dispatch('wheel', { deltaY: 100, clientX: 150, clientY: 75 })
    expect(round(control.spherical.distance)).toBe(12)
    element.dispatch('wheel', { deltaY: -100, clientX: 150, clientY: 75 })
    expect(round(control.spherical.distance)).toBe(9.6)
    const fixed = orbit({ zoom: false })
    fixed.element.dispatch('wheel', { deltaY: 100, clientX: 150, clientY: 75 })
    expect(round(fixed.control.spherical.distance)).toBe(10)
  })

  it('zooms toward the pointer, keeping the point under it still', () => {
    const { control, element } = orbit()
    // at the middle of the canvas: straight in, like zoomBy
    element.dispatch('wheel', { deltaY: -100, clientX: 150, clientY: 75 })
    expect(round(control.spherical.distance)).toBe(9)
    expect(control.target.toArray().map(round)).toEqual([0, 0, 0])
    // off to the side: the target slides toward the pointer
    element.dispatch('wheel', { deltaY: -100, clientX: 250, clientY: 75 })
    expect(control.target.x).toBeGreaterThan(0)
  })

  it("doesn't let a drag count as a click", () => {
    const { element } = orbit()
    drag(element, [100, 75], [150, 75])
    let stopped = false
    element.dispatch('click', { stopImmediatePropagation: () => { stopped = true } })
    expect(stopped).toBe(true)
    // a click without a drag goes through
    element.dispatch('pointerdown', { pointerId: 2, button: 0, pointerType: 'mouse', clientX: 10, clientY: 10 })
    element.dispatch('pointerup', { pointerId: 2, clientX: 10, clientY: 10 })
    stopped = false
    element.dispatch('click', { stopImmediatePropagation: () => { stopped = true } })
    expect(stopped).toBe(false)
  })
})

describe('orbit over time', () => {
  it('turns by itself with autoRotate - half a radian a second, or the speed given - but not mid-drag', () => {
    const { control } = orbit({ autoRotate: true })
    control.update(1)
    expect(round(control.spherical.yaw)).toBe(-0.5)
    const fast = orbit({ autoRotate: 0.2 })
    fast.control.update(2)
    expect(round(fast.control.spherical.yaw)).toBe(-0.4)
    // a finger down holds it
    fast.element.dispatch('pointerdown', { pointerId: 1, button: 0, pointerType: 'touch', clientX: 10, clientY: 10 })
    fast.control.update(1)
    expect(round(fast.control.spherical.yaw)).toBe(-0.4)
  })

  it('glides on after a quick drag, slowing by inertia - and stops at once with inertia 0', () => {
    const { control, element } = orbit({ inertia: 0.9 })
    drag(element, [100, 75], [140, 75])
    const after = control.spherical.yaw
    control.update(1 / 60)
    const first = control.spherical.yaw - after
    control.update(1 / 60)
    const second = control.spherical.yaw - after - first
    expect(first).toBeLessThan(0)
    // each step a tenth slower
    expect(round(second / first)).toBe(0.9)

    const still = orbit({ inertia: 0 })
    drag(still.element, [100, 75], [140, 75])
    const yaw = still.control.spherical.yaw
    still.control.update(1 / 60)
    expect(still.control.spherical.yaw).toBe(yaw)
  })

  it('takes inertia as on or off too: true the default glide, false none', () => {
    expect(orbit({ inertia: true }).control.inertia).toBe(0.85)
    expect(orbit({ inertia: false }).control.inertia).toBe(0)
    // and set later, the same
    const { control } = orbit({ inertia: 0 })
    control.inertia = true
    expect(control.inertia).toBe(0.85)
    control.inertia = false
    expect(control.inertia).toBe(0)
    expect(() => orbit({ inertia: 'lots' })).toThrow('inertia')
  })

  it('does nothing over time when disabled', () => {
    const { control } = orbit({ autoRotate: true, enabled: false })
    control.update(1)
    expect(round(control.spherical.yaw)).toBe(0)
  })
})

describe('smoothing', () => {
  /** A control a frame loop drives: update() called just now, as a View does every frame. */
  const driven = (options = {}) => {
    const o = orbit({ inertia: 0, ...options })
    o.control.update(0)
    return o
  }
  const press = (element, x, y) => element.dispatch('pointerdown', { pointerId: 1, button: 0, pointerType: 'mouse', clientX: x, clientY: y })
  const move = (element, x, y) => element.dispatch('pointermove', { pointerId: 1, clientX: x, clientY: y })

  it('turns a little each frame towards where the drag has taken it, the same at any frame rate', () => {
    const { control, element } = driven()
    press(element, 100, 50)
    move(element, 140, 50)
    // nothing yet: the frame turns it
    expect(round(control.spherical.yaw)).toBe(0)
    const target = -40 * control.rotateSpeed
    control.update(0.05)
    // one smoothing time: about two thirds of the way
    expect(control.spherical.yaw / target).toBeCloseTo(1 - Math.exp(-1), 3)
    // the rest arrives, and no further
    for (let i = 0; i < 60; i++) control.update(1 / 60)
    expect(round(control.spherical.yaw)).toBe(round(target))
    // at another frame rate, the same share after the same time
    const other = driven()
    press(other.element, 100, 50)
    move(other.element, 140, 50)
    for (let i = 0; i < 6; i++) other.control.update(0.05 / 6)
    expect(other.control.spherical.yaw / target).toBeCloseTo(1 - Math.exp(-1), 3)
  })

  it('pans the same way', () => {
    const { control, element, camera } = driven({ pan: true })
    element.dispatch('pointerdown', { pointerId: 1, button: 2, pointerType: 'mouse', clientX: 100, clientY: 50 })
    move(element, 130, 50)
    expect(camera.position[0]).toBe(0)
    for (let i = 0; i < 60; i++) control.update(1 / 60)
    const settled = camera.position[0]
    expect(settled).toBeLessThan(0)
    // as an unsmoothed pan of the same drag
    const plain = orbit({ smoothing: 0 })
    plain.element.dispatch('pointerdown', { pointerId: 1, button: 2, pointerType: 'mouse', clientX: 100, clientY: 50 })
    move(plain.element, 130, 50)
    expect(round(settled)).toBe(round(plain.camera.position[0]))
  })

  it('heads no further than the pitch limits, so dragging back answers at once', () => {
    const { control, element } = driven({ maxPitch: 0.3 })
    press(element, 100, 50)
    // far past the limit, then back a little
    move(element, 100, 50 + 0.3 / control.rotateSpeed + 200)
    move(element, 100, 50 + 0.3 / control.rotateSpeed + 180)
    for (let i = 0; i < 60; i++) control.update(1 / 60)
    expect(round(control.spherical.pitch)).toBe(round(0.3 - 20 * control.rotateSpeed))
  })

  it("moves at once when nothing calls update() - a control on its own, or a view drawing only when asked - and with smoothing: 0", () => {
    const { control, element } = orbit()
    drag(element, [100, 50], [140, 50])
    expect(round(control.spherical.yaw)).toBe(round(-40 * control.rotateSpeed))
    const off = driven({ smoothing: 0 })
    drag(off.element, [100, 50], [140, 50])
    expect(round(off.control.spherical.yaw)).toBe(round(-40 * off.control.rotateSpeed))
  })

  it('cancel() drops what the drag had still to do', () => {
    const { control, element } = driven()
    press(element, 100, 50)
    move(element, 140, 50)
    control.cancel()
    for (let i = 0; i < 30; i++) control.update(1 / 60)
    expect(round(control.spherical.yaw)).toBe(0)
  })
})

describe('turns over time, panning across the ground, and bounds on the target', () => {
  it('turns over a duration, eased, adding quick turns together', () => {
    const { control } = orbit({ smoothing: 0 })
    control.update(0)
    control.rotate(Math.PI / 3, 0, { duration: 0.4 })
    expect(control.turning).toBe(true)
    expect(round(control.spherical.yaw)).toBe(0)
    control.update(0.1)
    // a quarter of the time, eased: less than a quarter of the way
    const early = control.spherical.yaw
    expect(early).toBeGreaterThan(0)
    expect(early).toBeLessThan(Math.PI / 3 / 4)
    // a second press while turning: they add up
    control.rotate(Math.PI / 3, 0, { duration: 0.4 })
    for (let i = 0; i < 10; i++) control.update(0.1)
    expect(control.turning).toBe(false)
    expect(round(control.spherical.yaw)).toBe(round(2 * Math.PI / 3))
    expect(round(control.spherical.distance)).toBe(10)
  })

  it('turns at once with nothing calling update, with still (reduced motion), and stops for stop()', () => {
    const undriven = orbit().control
    undriven.rotate(Math.PI / 2, 0, { duration: 1 })
    expect(round(undriven.spherical.yaw)).toBe(round(Math.PI / 2))
    const { control } = orbit()
    control.update(0)
    control.rotate(Math.PI / 2, 0, { duration: 1 })
    control.update(0.016, true)
    expect(round(control.spherical.yaw)).toBe(round(Math.PI / 2))
    control.rotate(Math.PI / 2, 0, { duration: 1 })
    control.update(0.016)
    control.stop()
    expect(control.turning).toBe(false)
    const at = control.spherical.yaw
    control.update(0.5)
    expect(control.spherical.yaw).toBe(at)
  })

  it("pans across the ground with pan: 'ground', the target keeping its height, the picture moving the same", () => {
    // an orthographic camera tilted down 45 degrees, looking along -z
    const make = (pan) => orbit({ mode: 'map', pan }, new OrthographicCamera({ height: 10, position: [0, 10, 10], target: [0, 0, 0] }))
    const ground = make('ground'), screen = make(true)
    for (const { element } of [ground, screen]) drag(element, [150, 75], [150, 45])
    expect(round(ground.camera.target[1])).toBe(0)
    expect(screen.camera.target[1]).not.toBeCloseTo(0, 3)
    // the same picture: both targets on the same line of sight
    const sight = (c) => { const t = c.camera.target; return [round(t[0]), round(t[2] - t[1])] }
    expect(sight(ground)).toEqual(sight(screen))
    // 30 px of a 150 px canvas showing 10 units is 2 units up the screen: 2 / sin 45 along the ground
    expect(round(ground.camera.target[2])).toBe(round(2 * Math.SQRT2))
    // sideways moves along x, level
    drag(ground.element, [150, 75], [120, 75])
    expect(round(ground.camera.target[0])).toBe(2)
    expect(round(ground.camera.target[1])).toBe(0)
  })

  it('keeps the target inside targetBounds as it pans and zooms to the pointer', () => {
    const { control, element, camera } = orbit({ mode: 'map', pan: 'ground', targetBounds: { min: [-1, -1, -1], max: [1, 1, 1] } },
      new OrthographicCamera({ height: 10, position: [0, 10, 10], target: [0, 0, 0] }))
    const offset = camera.position.clone().sub(camera.target)
    drag(element, [150, 75], [450, 75])
    expect(round(camera.target[0])).toBe(-1)
    // the camera moved with it, keeping its angle
    expect(camera.position.clone().sub(camera.target).toArray().map(round)).toEqual(offset.toArray().map(round))
    control.zoomAt(0.5, 1, 1)
    expect(camera.target[0]).toBeLessThanOrEqual(1)
    expect(camera.target[2]).toBeGreaterThanOrEqual(-1)
    control.targetBounds = null
    drag(element, [150, 75], [450, 75])
    expect(camera.target[0]).toBeLessThan(-1)
  })

  it('says what is wrong with pan and targetBounds', () => {
    expect(() => orbit({ pan: 'sideways' })).toThrow("'pan' is true, false, 'screen' or 'ground', got 'sideways'")
    expect(() => orbit({ targetBounds: [0, 0, 0] })).toThrow("'targetBounds' is { min: [x, y, z], max: [x, y, z] }")
    expect(() => orbit({ targetBounds: { min: [1, 0, 0], max: [0, 1, 1] } })).toThrow("'targetBounds' min is above max on x")
    expect(() => orbit({ panBounds: {} })).toThrow("use 'targetBounds'")
  })
})

describe('moving, zooming and shaking over time', () => {
  it('moves the target to a point over a duration, keeping the angle and the zoom', () => {
    const { control, camera } = orbit({ smoothing: 0 })
    control.update(0)
    control.moveTo([4, 2, -6], { duration: 0.5 })
    expect(control.moving).toBe(true)
    expect(Array.from(camera.target)).toEqual([0, 0, 0])
    control.update(0.125)
    // a quarter of the time, eased: under a quarter of the way
    expect(camera.target[0]).toBeGreaterThan(0)
    expect(camera.target[0]).toBeLessThan(1)
    for (let i = 0; i < 6; i++) control.update(0.1)
    expect(control.moving).toBe(false)
    expect(Array.from(camera.target, round)).toEqual([4, 2, -6])
    expect(Array.from(camera.position, round)).toEqual([4, 2, 4])
    expect(round(control.spherical.distance)).toBe(10)
  })

  it('keeps the target’s height with pan: ground, stops at targetBounds, and a second move takes over', () => {
    const { control, camera } = orbit({ smoothing: 0, pan: 'ground', targetBounds: { min: [-3, -1, -3], max: [3, 1, 3] } })
    control.update(0)
    control.moveTo([10, 5, 0], { duration: 0.2 })
    control.update(0.1)
    control.moveTo([-1, 5, 2], { duration: 0.2 })
    for (let i = 0; i < 4; i++) control.update(0.1)
    expect(Array.from(camera.target, round)).toEqual([-1, 0, 2])
    control.moveTo([10, 0, 0])
    expect(Array.from(camera.target, round)).toEqual([3, 0, 0])
  })

  it('goes at once with nothing calling update or with still, and a press or the wheel stops it', () => {
    const undriven = orbit()
    undriven.control.moveTo([1, 2, 3], { duration: 1 })
    expect(Array.from(undriven.camera.target)).toEqual([1, 2, 3])
    const quiet = orbit({ smoothing: 0 })
    quiet.control.update(0)
    quiet.control.moveTo([1, 2, 3], { duration: 1 })
    quiet.control.update(0.016, true)
    expect(Array.from(quiet.camera.target, round)).toEqual([1, 2, 3])
    for (const stop of ['pointerdown', 'wheel']) {
      const { control, camera, element } = orbit({ smoothing: 0 })
      control.update(0)
      control.moveTo([8, 0, 0], { duration: 1 })
      control.zoomBy(0.5, { duration: 1 })
      control.update(0.5)
      const at = camera.target[0]
      expect(at).toBeGreaterThan(0)
      element.dispatch(stop, stop === 'wheel' ? { deltaY: 0, clientX: 150, clientY: 75, preventDefault() {} } : { pointerId: 1, button: 0, pointerType: 'mouse', clientX: 10, clientY: 10 })
      expect(control.moving, stop).toBe(false)
      control.update(0.5)
      expect(camera.target[0], stop).toBe(at)
    }
  })

  it('zooms over a duration, quick zooms multiplying', () => {
    const { control } = orbit({ smoothing: 0 })
    control.update(0)
    control.zoomBy(0.5, { duration: 0.4 })
    control.update(0.2)
    const half = control.spherical.distance
    expect(half).toBeLessThan(10)
    expect(half).toBeGreaterThan(5)
    control.zoomBy(0.5, { duration: 0.4 })
    for (let i = 0; i < 6; i++) control.update(0.1)
    expect(control.moving).toBe(false)
    expect(round(control.spherical.distance)).toBe(2.5)
    // an orthographic camera's height
    const flat = orbit({ smoothing: 0 }, new OrthographicCamera({ position: [0, 0, 10], target: [0, 0, 0], height: 8 }))
    flat.control.update(0)
    flat.control.zoomBy(2, { duration: 0.2 })
    for (let i = 0; i < 3; i++) flat.control.update(0.1)
    expect(round(flat.camera.height)).toBe(16)
  })

  it('moves to the point itself when asked in the middle of a shake', () => {
    const { control, camera } = orbit({ smoothing: 0 })
    control.update(0)
    control.shake(40, { duration: 0.5 })
    control.update(0.05)
    // the shake has the target off where it would be
    expect(Math.hypot(...camera.target)).toBeGreaterThan(0.01)
    control.moveTo([4, 0, -6], { duration: 0.2 })
    for (let i = 0; i < 12; i++) control.update(0.1)
    expect(Array.from(camera.target, (v) => Math.round(v * 1e4) / 1e4)).toEqual([4, 0, -6])
  })

  it('shakes the view and comes back exactly, with a pan going on under it', () => {
    const { control, camera } = orbit({ smoothing: 0 })
    control.update(0)
    control.shake(12, { duration: 0.3 })
    control.update(0.05)
    const thrown = Math.hypot(camera.target[0], camera.target[1], camera.target[2])
    expect(thrown).toBeGreaterThan(0)
    // across the screen: the camera and its target together, the distance kept
    expect(round(control.spherical.distance)).toBe(10)
    expect(round(camera.target[2])).toBe(0)
    control.panBy(30, 0)
    for (let i = 0; i < 8; i++) control.update(0.05)
    const still = orbit({ smoothing: 0 })
    still.control.panBy(30, 0)
    expect(Array.from(camera.target, round)).toEqual(Array.from(still.camera.target, round))
    expect(Array.from(camera.position, round)).toEqual(Array.from(still.camera.position, round))
    // reduced motion leaves it out
    const quiet = orbit({ smoothing: 0 })
    quiet.control.update(0)
    quiet.control.shake(12)
    quiet.control.update(0.05, true)
    expect(Array.from(quiet.camera.target)).toEqual([0, 0, 0])
  })
})
