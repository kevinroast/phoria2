// The scene's draws send GL only what changed: render state (glstate.js), uniforms and texture binds
// (programs.js), and a program found once per material variant a frame (WebGLRenderer #memoFor).
import { describe, expect, it } from 'vitest'
import { Material, Mesh, PerspectiveCamera, Scene, Texture, WebGLRenderer, box } from '../src/index.js'
import { GLState } from '../src/webgl/glstate.js'
import { collect } from '../src/frame.js'
import { fakeCanvas, fakeGL } from './fakes.js'

/** A fake GL that also lists every call made, by name and arguments. */
function counting() {
  const { gl } = fakeGL()
  /** @type {any[][]} */
  const calls = []
  const proxy = new Proxy(gl, {
    get: (target, key) => {
      const value = target[key]
      return typeof value === 'function' ? (...args) => {
        calls.push([key, ...args])
        return value.apply(target, args)
      } : value
    },
  })
  return { gl: /** @type {any} */ (proxy), calls }
}

const camera = () => new PerspectiveCamera({ position: [0, 6, 12], target: [0, 0, 0], aspect: 1 })

/** A renderer and a row of meshes, all of one material; the calls of each frame drawn. */
function row(n, material) {
  const { gl, calls } = counting()
  const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
  renderer.setSize(100, 100)
  const scene = new Scene()
  for (let i = 0; i < n; i++) scene.add(new Mesh({ geometry: box(), material, position: [i * 1.5 - n * 0.75, 0, 0] }))
  const frame = () => {
    calls.length = 0
    renderer.render(scene, camera())
    return calls
  }
  return { gl, frame }
}

/** The calls setting a uniform by its name. @param {any[][]} calls @param {string} name */
const sends = (calls, name) => calls.filter(([call, loc]) => String(call).startsWith('uniform') && loc?.name === name)

describe('the scene draws', () => {
  it('send a run of one material its program, render state and material uniforms once', () => {
    const material = new Material({ color: 'teal', roughness: 0.4 })
    const { frame } = row(10, material)
    frame()
    const calls = frame()
    const count = (name) => calls.filter(([call]) => call === name).length
    const drawn = count('drawElements')
    expect(drawn).toBeGreaterThan(5)
    expect([count('useProgram'), count('cullFace'), count('frontFace'), count('polygonOffset')]).toEqual([1, 1, 1, 1])
    // each mesh is placed on its own; the material's numbers are where the last frame left them
    expect(sends(calls, 'uModel')).toHaveLength(drawn)
    expect(sends(calls, 'uRoughness')).toHaveLength(0)
    // a change is sent, once
    material.roughness = 0.8
    expect(sends(frame(), 'uRoughness').map(([, , v]) => v)).toEqual([0.8])
  })

  it('leave polygon offset off after the draws, as everything else expects', () => {
    const { gl, frame } = row(3, new Material())
    frame()
    const toggles = frame().filter(([call, cap]) => (call === 'enable' || call === 'disable') && cap === gl.POLYGON_OFFSET_FILL)
    // on for the first mesh, then off once the opaque run is done - and again after the (empty)
    // see-through run, which starts not knowing
    expect(toggles.map(([call]) => call)).toEqual(['enable', 'disable', 'disable'])
  })

  it("bind a texture only where its unit doesn't already hold it", () => {
    const map = new Texture({ image: { width: 1, height: 1, data: new Uint8Array(4) } })
    const { frame } = row(4, new Material({ map }))
    const binds = (calls) => calls.filter(([call]) => call === 'activeTexture' || call === 'bindTexture')
    // the first frame uploads the map and binds it to its sampler's unit, once for all four draws
    expect(binds(frame()).length).toBeGreaterThan(0)
    // the next frame binds it once again - the units aren't taken as known across frames, as an app may
    // bind its own between them - and still once for all four draws
    expect(binds(frame())).toEqual([['activeTexture', expect.any(Number)], ['bindTexture', expect.any(Number), expect.anything()]])
  })
})

// Materials shared by many meshes: each one's draws kept together (frame.js), so its maps are bound
// and its uniforms set once a run, not at every switch - and a draw after one of the same material
// on the same program sets none of them (WebGLRenderer #draw).
describe('draws sharing materials', () => {
  /** n meshes along the view, materials taking turns: [scene, camera, materials]. */
  const alternating = (/** @type {Material[]} */ materials, n) => {
    const scene = new Scene()
    for (let i = 0; i < n; i++) scene.add(new Mesh({ geometry: box(), material: materials[i % materials.length], position: [0, 0, -i * 2] }))
    return { scene, camera: new PerspectiveCamera({ position: [0, 0, 8], target: [0, 0, -100], aspect: 1, far: 500 }) }
  }
  const mapped = () => new Material({ map: new Texture({ image: { width: 1, height: 1, data: new Uint8Array(4) } }) })

  it('are kept together, each group placed by its nearest draw and front to back within it', () => {
    const a = new Material({ color: 'red' }), b = new Material({ color: 'blue' })
    const scene = new Scene()
    // a at depths 1 and 5, b at 3: a's group first - its nearest is nearer
    for (const [material, z] of [[a, -1], [b, -3], [a, -5]]) scene.add(new Mesh({ geometry: box(0.5), material, position: [0, 0, z] }))
    const camera = new PerspectiveCamera({ position: [0, 0, 0.001], target: [0, 0, -10], aspect: 1 })
    scene.updateWorldTree()
    const order = collect(scene, camera).opaque.map((item) => [item.material === a ? 'a' : 'b', -item.node.position.z])
    expect(order).toEqual([['a', 1], ['a', 5], ['b', 3]])

    // a material each: front to back, as ever
    const own = new Scene()
    for (const z of [-4, -1, -3, -2]) own.add(new Mesh({ geometry: box(0.5), material: new Material(), position: [0, 0, z] }))
    own.updateWorldTree()
    expect(collect(own, camera).opaque.map((item) => -item.node.position.z)).toEqual([1, 2, 3, 4])
  })

  it("bind their maps once a group, and every draw has its own material's map bound", () => {
    const { gl } = fakeGL()
    /** @type {any[][]} */
    const calls = []
    const proxy = new Proxy(gl, {
      get: (target, key) => {
        const value = target[key]
        return typeof value === 'function' ? (...args) => { calls.push([key, ...args]); return value.apply(target, args) } : value
      },
    })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(/** @type {any} */ (proxy)) })
    renderer.setSize(100, 100)
    const materials = [mapped(), mapped(), mapped()]
    const { scene, camera } = alternating(materials, 30)
    renderer.render(scene, camera)
    renderer.render(scene, camera)
    // follow the units: which texture each holds, and the colour map's unit, at every draw
    const units = new Map()
    let active = 0, mapUnit = -1
    /** @type {any[]} */
    const atDraws = []
    let frames = 0, binds = 0
    for (const [call, ...args] of calls) {
      if (call === 'activeTexture') active = args[0] - gl.TEXTURE0
      else if (call === 'bindTexture' && args[0] === gl.TEXTURE_2D) {
        units.set(active, args[1])
        if (frames === 1) binds++
      } else if (call === 'uniform1i' && args[0]?.name === 'uMap') mapUnit = args[1]
      else if (call === 'clear') frames++
      else if (call === 'drawElements' && frames === 2) atDraws.push(units.get(mapUnit))
    }
    expect(atDraws).toHaveLength(30)
    // three groups of ten, each with its own map - the binding changes only between groups
    const changes = atDraws.filter((t, i) => i > 0 && t !== atDraws[i - 1]).length
    expect(new Set(atDraws).size).toBe(3)
    expect(changes).toBe(2)
    // the first frame binds a map at each group, not at each draw
    expect(binds).toBeLessThan(10)
  })
})

describe('GLState', () => {
  it('sends a setting only when it changes, and everything again after reset()', () => {
    const { gl, calls } = counting()
    const s = new GLState(gl)
    s.set(gl.CULL_FACE, true)
    s.set(gl.CULL_FACE, true)
    s.depthMask(false)
    s.depthMask(false)
    s.blendFunc(gl.ONE, gl.ONE)
    s.blendFunc(gl.ONE, gl.ONE)
    s.blendFunc(gl.ONE, gl.ZERO)
    expect(calls.map(([call]) => call)).toEqual(['enable', 'depthMask', 'blendFunc', 'blendFunc'])
    calls.length = 0
    s.reset()
    s.set(gl.CULL_FACE, true)
    s.depthMask(false)
    expect(calls.map(([call]) => call)).toEqual(['enable', 'depthMask'])
  })
})

// The walk's lists of what casts and receives are kept between frames and written over, and the
// opaque draws are sorted where they are by keys their materials share (frame.js).
describe('a frame collected after another', () => {
  it('has only its own casters and receivers, fewer or more than the last', async () => {
    const { DirectionalLight, SpotLight, plane } = await import('../src/index.js')
    const scene = new Scene()
    scene.add(new DirectionalLight({ direction: [-1, -2, -1], castShadow: true }))
    scene.add(new SpotLight({ position: [0, 6, 0], target: [0, 0, 0], castShadow: true }))
    scene.add(new Mesh({ geometry: plane({ width: 20, depth: 20 }), receiveShadow: true }))
    const crates = [-2, 0, 2].map((x) => scene.add(new Mesh({ geometry: box(), position: [x, 0.5, 0], castShadow: true, receiveShadow: true })))
    const camera = new PerspectiveCamera({ position: [0, 5, 10], target: [0, 0, 0], aspect: 1 })
    const casting = () => {
      scene.updateWorldTree()
      const frame = collect(scene, camera)
      return [frame.shadow?.casters.map((c) => crates.indexOf(/** @type {any} */ (c.node))), frame.spotShadows[0]?.casters.length, frame.shadow?.texelSize]
    }
    const [all, spotAll, texel] = casting()
    expect([all, spotAll]).toEqual([[0, 1, 2], 3])
    scene.remove(crates[0])
    scene.remove(crates[2])
    expect(casting().slice(0, 2)).toEqual([[1], 1])
    scene.add(crates[0], crates[2])
    // the same three, fitted as they were
    const again = casting()
    expect(again[0]?.slice().sort()).toEqual([0, 1, 2])
    expect(again[2]).toBeCloseTo(/** @type {number} */ (texel), 9)
  })

  it('orders by renderOrder first, whole or not, and gives a material drawn as two kinds a place for each', async () => {
    const { Geometry, Points } = await import('../src/index.js')
    const camera = new PerspectiveCamera({ position: [0, 0, 0.001], target: [0, 0, -10], aspect: 1 })
    const scene = new Scene()
    // nearest drawn last: renderOrder comes before depth
    for (const [z, renderOrder] of [[-1, 0.5], [-2, 0.25], [-3, 0]]) scene.add(new Mesh({ geometry: box(0.5), material: new Material(), position: [0, 0, z], renderOrder }))
    scene.updateWorldTree()
    expect(collect(scene, camera).opaque.map((item) => item.node.renderOrder)).toEqual([0, 0.25, 0.5])

    const shared = new Material({ color: 'red' }), mixed = new Scene()
    const solid = mixed.add(new Mesh({ geometry: box(0.5), material: shared, position: [0, 0, -4] }))
    const dots = mixed.add(new Points({ geometry: new Geometry({ positions: [0, 0, -2] }), material: shared }))
    mixed.add(new Mesh({ geometry: box(0.5), material: shared, position: [0, 0, -6] }))
    mixed.updateWorldTree()
    const opaque = collect(mixed, camera).opaque
    const groupOf = (/** @type {any} */ node) => /** @type {any} */ (opaque.find((item) => item.node === node)).group
    expect(opaque).toHaveLength(3)
    // each kind's own variant, the material's one number and nearest draw
    expect(groupOf(solid)).not.toBe(groupOf(dots))
    expect([groupOf(dots).kind, groupOf(solid).kind]).toEqual(['points', 'mesh'])
    expect(groupOf(dots).material).toBe(groupOf(solid).material)
    expect(groupOf(dots).near).toBe(groupOf(solid).near)
    // the two meshes together, front to back
    const meshes = opaque.filter((item) => item.node !== dots)
    expect(Math.abs(opaque.indexOf(meshes[0]) - opaque.indexOf(meshes[1]))).toBe(1)
    expect(meshes.map((item) => item.node.position.z)).toEqual([-4, -6])
  })
})

// The program in use and the vertex array bound are remembered for the whole context (glstate.js
// Bound): a run of one shape binds its vertex array once, in the picture and in a light's depth pass.
describe('the program in use and the vertex array bound', () => {
  /** Meshes sharing shapes, lit by a sun that casts; the calls of each frame, with the array bound at each draw. */
  const shapes = async (/** @type {(i: number) => any} */ geometryOf, n = 12) => {
    const { DirectionalLight, plane } = await import('../src/index.js')
    const { gl, calls } = counting()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(100, 100)
    const scene = new Scene(), material = new Material({ color: 'teal' })
    scene.add(new DirectionalLight({ direction: [-1, -2, -1], castShadow: true }))
    scene.add(new Mesh({ geometry: plane({ width: 40, depth: 40 }), receiveShadow: true }))
    for (let i = 0; i < n; i++) scene.add(new Mesh({ geometry: geometryOf(i), material, position: [(i - n / 2) * 0.5, 0.5, -i * 0.01], castShadow: true }))
    let loaded = 0
    renderer.onReady = () => loaded++
    const frame = () => {
      calls.length = 0
      // something casting moves, so the sun's map is drawn again, not kept
      scene.children[2].position.y += 0.001
      renderer.render(scene, camera())
      // each draw with the vertex array bound when it was made, and how much it drew
      let bound = null
      /** @type {[any, number][]} */
      const draws = []
      for (const [call, a, b] of calls) {
        if (call === 'bindVertexArray') bound = a
        else if (call === 'drawElements') draws.push([bound, b])
      }
      return { calls: calls.slice(), draws }
    }
    frame()
    // the shadow pass's code arrives after the first frame asks for it
    const { vi } = await import('vitest')
    await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
    frame()
    return { frame, scene, renderer }
  }
  const count = (/** @type {any[][]} */ calls, /** @type {string} */ name) => calls.filter(([call]) => call === name).length

  it('are asked for once a run of one shape - in the picture and in the shadow pass - not once a draw', async () => {
    const one = box(0.3)
    const { frame } = await shapes(() => one)
    const { calls, draws } = frame()
    // twelve boxes twice (the sun's depth pass, then the picture) and the floor
    expect(draws.length).toBeGreaterThanOrEqual(25)
    // the box's array once a pass, the floor's, and a few for the passes between - not one a draw
    expect(count(calls, 'bindVertexArray')).toBeLessThan(10)
    expect(count(calls, 'useProgram')).toBeLessThan(10)
    // and every box drawn with the box's own array bound
    const boxes = draws.filter(([, elements]) => elements === one.elementCount)
    expect(boxes).toHaveLength(24)
    expect(new Set(boxes.map(([array]) => array)).size).toBe(1)
    expect(boxes[0][0]).toBeTruthy()
  })

  it('are each shape\'s own when shapes take turns, and the new one\'s when a shape is rebuilt', async () => {
    const { sphere } = await import('../src/index.js')
    const a = box(0.3), b = sphere({ radius: 0.15, segments: 8, rings: 6 })
    const { frame } = await shapes((i) => i % 2 ? a : b)
    const arrayOf = (/** @type {[any, number][]} */ draws, /** @type {any} */ geometry) => {
      const arrays = new Set(draws.filter(([, elements]) => elements === geometry.elementCount).map(([array]) => array))
      expect(arrays.size).toBe(1)
      return [...arrays][0]
    }
    const first = frame().draws
    expect(arrayOf(first, a)).not.toBe(arrayOf(first, b))
    // the box given more vertices: its buffers are made again - the array deleted was the one bound
    const was = arrayOf(first, a)
    const more = sphere({ radius: 0.15, segments: 5, rings: 4 })
    a.positions = more.positions
    a.normals = more.normals
    a.uvs = more.uvs
    a.indices = more.indices
    a.needsUpdate()
    const next = frame().draws
    expect(arrayOf(next, a)).not.toBe(was)
    expect(arrayOf(next, a)).not.toBe(arrayOf(next, b))
    expect(arrayOf(next, b)).toBe(arrayOf(first, b))
  })

  it('are not taken as known from one frame to the next, or after a context comes back', async () => {
    const { Bound, boundOf } = await import('../src/webgl/glstate.js')
    const { gl, calls } = counting()
    const bound = new Bound(gl), program = {}, array = {}
    bound.useProgram(program)
    bound.useProgram(program)
    bound.bindVertexArray(array)
    bound.bindVertexArray(array)
    expect([count(calls, 'useProgram'), count(calls, 'bindVertexArray')]).toEqual([1, 1])
    // another array's deletion changes nothing; the bound one's is forgotten, as GL unbinds it
    bound.forget({})
    bound.bindVertexArray(array)
    expect(count(calls, 'bindVertexArray')).toBe(1)
    bound.forget(array)
    bound.bindVertexArray(array)
    expect(count(calls, 'bindVertexArray')).toBe(2)
    // all of it forgotten: each is sent again
    bound.forget()
    bound.useProgram(program)
    bound.bindVertexArray(array)
    expect([count(calls, 'useProgram'), count(calls, 'bindVertexArray')]).toEqual([2, 3])
    // one a context
    expect(boundOf(gl)).toBe(boundOf(gl))
    expect(boundOf(gl)).not.toBe(boundOf(counting().gl))

    // a frame after an app has used the context itself: the frame's first of each is sent
    const one = box(0.3)
    const { frame, renderer } = await shapes(() => one)
    renderer.gl.bindVertexArray(null)
    renderer.gl.useProgram(null)
    const { draws } = frame()
    expect(draws.every(([array]) => array)).toBe(true)
  })

  it('are asked for nowhere else: every gl.useProgram and gl.bindVertexArray is in glstate.js', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs')
    const { join, relative, resolve } = await import('node:path')
    const src = resolve(import.meta.dirname, '../src')
    /** @type {string[]} */
    const raw = []
    const walk = (/** @type {string} */ dir) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name.endsWith('.js') && name !== 'glstate.js') {
          readFileSync(path, 'utf8').split('\n').forEach((line, i) => {
            if (/\bgl\s*\.\s*(useProgram|bindVertexArray)\s*\(/.test(line)) raw.push(`${relative(src, path)}:${i + 1}`)
          })
        }
      }
    }
    walk(src)
    expect(raw).toEqual([])
  })
})

// What is the same for a run of draws is said once, not compared at each: that nothing is highlighted
// (WebGLRenderer #draw), a light's view in its depth pass (passes.js drawDepth). Where a thing is
// differs at every draw, so it is sent without being compared (programs.js EVERY_DRAW).
describe('uniforms a run of draws shares', () => {
  it('say nothing is highlighted once, and again only after a draw that is', () => {
    const material = new Material({ color: 'teal' })
    const { gl, calls } = counting()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(100, 100)
    const scene = new Scene()
    const meshes = [0, 1, 2, 3, 4].map((i) => scene.add(new Mesh({ geometry: box(0.4), material, position: [(i - 2) * 0.8, 0, -i * 0.1] })))
    scene.updateWorldTree()
    /** The frame drawn, perhaps with a node highlighted: what the highlight index was at each draw. */
    const frame = (/** @type {any} */ highlighted = null) => {
      calls.length = 0
      const described = collect(scene, camera())
      if (highlighted) described.highlight = { node: highlighted, color: [1, 1, 0], amount: 0.5, index: null }
      renderer.renderFrame(described)
      const sent = sends(calls, 'uHighlightIndex').map(([, , value]) => value)
      return { sent, drawn: calls.filter(([call]) => call === 'drawElements').length }
    }
    // the first frame says so once for the five draws; the next has nothing to say
    expect(frame()).toEqual({ sent: [-2], drawn: 5 })
    expect(frame().sent).toEqual([])
    // one highlighted, in the middle of the run: said for it, and unsaid for the draw after
    expect(frame(meshes[2]).sent).toEqual([-1, -2])
    expect(frame(meshes[2]).sent).toEqual([-1, -2])
    expect(frame().sent).toEqual([])
    // the last one drawn (the farthest): left said at the frame's end, unsaid by the next frame's first draw
    expect(frame(meshes[4]).sent).toEqual([-1])
    expect(frame().sent).toEqual([-2])
    expect(frame().sent).toEqual([])
  })

  it("send a light's view to each depth program once when it changes, and where each caster is at every draw", async () => {
    const { DirectionalLight, InstancedMesh, plane } = await import('../src/index.js')
    const { vi } = await import('vitest')
    const { gl, calls } = counting()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(100, 100)
    const scene = new Scene(), material = new Material({ color: 'teal' })
    const sun = scene.add(new DirectionalLight({ direction: [-1, -2, -1], castShadow: true }))
    scene.add(new Mesh({ geometry: plane({ width: 40, depth: 40 }), receiveShadow: true }))
    // six casters of one program, and an instanced one of another - two of them at the same place
    for (let i = 0; i < 6; i++) scene.add(new Mesh({ geometry: box(0.3), material, position: [Math.min(i, 4) * 0.5 - 1, 0.5, 0], castShadow: true }))
    scene.add(new InstancedMesh({ geometry: box(0.3), material, instances: [{ position: [0, 0.5, 1] }, { position: [1, 0.5, 1] }], castShadow: true }))
    let loaded = 0
    renderer.onReady = () => loaded++
    const frame = () => {
      calls.length = 0
      renderer.render(scene, camera())
      return calls.slice()
    }
    frame()
    await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
    frame()
    // the light turned: its map is drawn again, each of its two programs told the new view once
    sun.direction = [-1, -2, -0.5]
    const turned = frame()
    expect(sends(turned, 'uViewProjection')).toHaveLength(2)
    const views = sends(turned, 'uViewProjection').map(([, , , matrix]) => [...matrix])
    expect(views[0]).toEqual(views[1])
    // every draw is placed: the seven casters and the eight in the picture - the two meshes at one
    // place each sent theirs, the same as the last
    expect(sends(turned, 'uModel')).toHaveLength(turned.filter(([call]) => call === 'drawElements' || call === 'drawElementsInstanced').length)
    expect(sends(turned, 'uModel').length).toBeGreaterThanOrEqual(15)
    // and turned again: told again
    sun.direction = [-1, -2, 0]
    expect(sends(frame(), 'uViewProjection')).toHaveLength(2)
  })
})
