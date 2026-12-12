// The Splats node - its capture, its bounds from where most of it is, cloning - and how its splats
// reach the GPU: packed two texels a splat, sorted back to front, drawn by the renderer's splat code
// once that has loaded.
import { describe, expect, it, vi } from 'vitest'
import { Clip, PerspectiveCamera, Scene, create } from '../src/index.js'
import { WebGLRenderer } from '../src/webgl/WebGLRenderer.js'
import { Splats, loadSplats, parseSplats } from '../src/splat/index.js'
import { loadModel, parseModel } from '../src/models/index.js'
import { splatData } from '../src/splat/data.js'
import { coreBox } from '../src/splat/Splats.js'
import { eyeIn, pack, packSH, planeInModel, sortSplats } from '../src/webgl/splat-gpu.js'
import { fakeCanvas, fakeGL, preprocess } from './fakes.js'

/** A capture of n splats along x, from 0 to n - 1. */
function line(n) {
  const d = splatData(n)
  for (let i = 0; i < n; i++) {
    d.positions[i * 3] = i
    d.scales.set([0.1, 0.1, 0.1], i * 3)
    d.rotations[i * 4 + 3] = 1
    d.opacities[i] = 1
    d.colors.set([1, 0.5, 0], i * 3)
  }
  return d
}

describe('Splats', () => {
  it('holds a capture, its centres as its geometry, drawn see-through without writing depth', () => {
    const d = line(10)
    const s = new Splats({ splats: d, name: 'shoe', opacity: 0.5 })
    expect(s.count).toBe(10)
    expect(s.splats).toBe(d)
    expect(s.geometry.positions).toBe(d.positions)
    expect(s.material.transparent).toBe(true)
    expect(s.material.depthWrite).toBe(false)
    expect(s.material.opacity).toBe(0.5)
    expect(s.isSplats).toBe(true)
  })

  it('says what it needs, and what it makes itself', () => {
    expect(() => new Splats({})).toThrow(/needs 'splats' \(a capture's data\) or 'src'/)
    expect(() => new Splats({ splats: {} })).toThrow(/'splats' is a capture's data - load one with loadSplats/)
    expect(() => new Splats({ splats: line(2), src: 'a.splat' })).toThrow(/not both/)
    expect(() => new Splats({ splats: line(2), up: 'z' })).toThrow(/'up' is how a file is read - it goes with 'src'/)
    expect(() => new Splats({ splats: line(2), geometry: { positions: [0, 0, 0] } })).toThrow(/come from the capture - use 'opacity'/)
    expect(() => new Splats({ splats: line(2), size: 2 })).toThrow(/size/)
  })

  it('is bounded by where most of it is: floaters far off left out', () => {
    const d = line(1000)
    // a stray splat a long way off
    d.positions.set([5000, -3000, 9000], 999 * 3)
    const box = new Splats({ splats: d, position: [0, 10, 0] }).bounds
    expect(box.max[0]).toBeLessThan(1000)
    expect(box.max[0]).toBeGreaterThan(980)
    expect(box.min[1]).toBeCloseTo(10)
    expect(coreBox(d).max[2]).toBe(0)
  })

  it('clones sharing the capture', () => {
    const s = new Splats({ splats: line(3), name: 'a', opacity: 0.4, position: [1, 2, 3] })
    const c = s.clone()
    expect(c).toBeInstanceOf(Splats)
    expect(c.splats).toBe(s.splats)
    expect(c.material.opacity).toBe(0.4)
    expect(c.position.toArray()).toEqual([1, 2, 3])
  })

  it('comes from parseSplats, its format from its first bytes', async () => {
    const d = new Uint8Array(64)
    new DataView(d.buffer).setFloat32(32, 2, true)
    const s = await parseSplats(d, { up: 'y' })
    expect(s.count).toBe(2)
    expect(s.splats.positions[3]).toBe(2)
    await expect(parseSplats('nope')).rejects.toThrow(/needs the file's bytes/)
  })
})

describe('splats on the GPU', () => {
  it('packs a splat in two texels: centre as float bits, colour and opacity as bytes, turn and radii as halves', () => {
    const d = line(2)
    d.rotations.set([0, 0, Math.SQRT1_2, Math.SQRT1_2], 4)
    const p = pack(d)
    expect(p.length).toBe(1024 * 8)
    expect(new Float32Array(p.buffer, 8 * 4, 3)).toEqual(new Float32Array([1, 0, 0]))
    // colours ten bits each, 255 to 1 from -1: 1, 0.5 and 0 are 510, 383 and 255
    expect(p[8 + 3] >>> 0).toBe((510 | (383 << 10) | (255 << 20)) >>> 0)
    // halves: 0.70710678 is 0x39a8, 0.1 is 0x2e66 - and the opacity's byte above the last radius
    expect(p[8 + 5]).toBe((0x39a8 | (0x39a8 << 16)) >>> 0)
    expect(p[8 + 6]).toBe((0x2e66 | (0x2e66 << 16)) >>> 0)
    expect(p[8 + 7]).toBe((0x2e66 | (255 << 16)) >>> 0)
  })

  it('keeps a base colour outside 0-1 - where training leaves it for the harmonics to bring back - and a byte\'s exactly', () => {
    const d = line(2)
    d.colors.set([1.8, -0.3, 200 / 255, 5, -4, 0.5])
    const p = pack(d)
    const colour = (i) => [p[i * 8 + 3] & 1023, (p[i * 8 + 3] >> 10) & 1023, (p[i * 8 + 3] >> 20) & 1023].map((c) => c / 255 - 1)
    expect(colour(0)[0]).toBeCloseTo(1.8, 2)
    expect(colour(0)[1]).toBeCloseTo(-0.3, 2)
    expect(colour(0)[2] * 255).toBeCloseTo(200, 9)
    // held to what ten bits reach: -1 to 3
    expect(colour(1).slice(0, 2).map((c) => +c.toFixed(2))).toEqual([3.01, -1])
  })

  it('leaves out a capture of more splats than the GPU\'s textures hold, saying how many it takes', async () => {
    const { gl, drawLog } = fakeGL()
    const small = new Proxy(gl, {
      get(target, key) {
        if (key === 'getParameter') return (name) => (name === target.MAX_TEXTURE_SIZE ? 2 : target.getParameter(name))
        const v = target[key]
        return typeof v === 'function' ? v.bind(target) : v
      },
    })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(small) })
    renderer.setSize(64, 64)
    let loaded = 0
    renderer.onReady = () => loaded++
    const scene = new Scene()
    scene.add(new Splats({ splats: line(2049) }))
    const camera = new PerspectiveCamera({ position: [150, 0, 400], target: [150, 0, 0], aspect: 1 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    renderer.render(scene, camera)
    await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
    const from = drawLog.length
    renderer.render(scene, camera)
    renderer.render(scene, camera)
    expect(drawLog.slice(from).filter((d) => d.call === 'drawArraysInstanced' && d.count === 4)).toHaveLength(0)
    expect(warn.mock.calls.flat().filter((m) => /a capture of 2,049 splats is more than this GPU can hold \(2,048\).*maxSplats: 2048/.test(m))).toHaveLength(1)
    warn.mockRestore()
  })

  it('sorts back to front - the furthest along the view first', () => {
    const d = line(5)
    const out = new Uint32Array(5)
    // looking down -x: z in the view is -x, so the largest x is furthest
    sortSplats(d.positions, 5, [-1, 0, 0, 0], out, new Float32Array(5), new Uint32Array(65536))
    expect(Array.from(out)).toEqual([4, 3, 2, 1, 0])
    sortSplats(d.positions, 5, [1, 0, 0, -10], out, new Float32Array(5), new Uint32Array(65536))
    expect(Array.from(out)).toEqual([0, 1, 2, 3, 4])
  })

  it('draws a capture as one instanced strip a splat, once its code has loaded - sorting again only when the view turns', async () => {
    const { gl, drawLog } = fakeGL()
    const calls = []
    const proxy = new Proxy(gl, {
      get(target, key) {
        if (key === 'bufferSubData') return (...args) => { calls.push(key); return target[key](...args) }
        const v = target[key]
        return typeof v === 'function' ? v.bind(target) : v
      },
    })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(proxy) })
    renderer.setSize(64, 64)
    let loaded = 0
    renderer.onReady = () => loaded++
    const scene = new Scene()
    scene.add(new Splats({ splats: line(300) }))
    const camera = new PerspectiveCamera({ position: [150, 0, 400], target: [150, 0, 0], aspect: 1 })
    renderer.render(scene, camera)
    await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
    const from = drawLog.length
    renderer.render(scene, camera)
    // the fake logs a draw's vertices: a strip of 4, instanced a splat each
    const strips = drawLog.slice(from).filter((d) => d.call === 'drawArraysInstanced' && d.count === 4)
    expect(strips).toHaveLength(1)
    expect(calls).toHaveLength(1)
    renderer.render(scene, camera)
    expect(calls).toHaveLength(1)
    camera.position.set(-300, 0, 10)
    camera.lookAt([150, 0, 0])
    renderer.render(scene, camera)
    expect(calls).toHaveLength(2)
  })

  it('keeps an order for each node drawing a capture: copies seen from different sides don\'t sort it in turns', async () => {
    const { gl, live, sources } = fakeGL()
    let sorts = 0
    const proxy = new Proxy(gl, {
      get(target, key) {
        if (key === 'bufferSubData') return (...args) => { sorts++; return target[key](...args) }
        const v = target[key]
        return typeof v === 'function' ? v.bind(target) : v
      },
    })
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(proxy) })
    renderer.setSize(64, 64)
    let loaded = 0
    renderer.onReady = () => loaded++
    const scene = new Scene()
    const node = scene.add(new Splats({ splats: line(300) }))
    const copy = scene.add(node.clone())
    copy.rotation.y = 2
    const camera = new PerspectiveCamera({ position: [150, 0, 400], target: [150, 0, 0], aspect: 1 })
    renderer.render(scene, camera)
    await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
    renderer.render(scene, camera)
    // one sort each, then none while nothing moves
    expect(sorts).toBe(2)
    renderer.render(scene, camera)
    renderer.render(scene, camera)
    expect(sorts).toBe(2)
    // the capture's splats are sent once, whoever draws them: one texture, a buffer each
    expect([...live].filter((o) => o.kind === 'texture')).toHaveLength(1)
    // a pick looks at a few pixels: there a splat keeps its quad however far its centre is from them
    const vertex = sources.find((s) => s.includes('uSplats') && s.includes('gl_VertexID'))
    const culls = (defines) => preprocess(vertex.replace(/^(#version[^\n]*\n)/, `$1${defines}`)).lines.join('\n').includes('1.2 * clip.w')
    expect(culls('#define SH_DEGREE 0\n')).toBe(true)
    expect(culls('#define SH_DEGREE 0\n#define PICK\n')).toBe(false)
  })

  it('packs view-dependent colour only for a capture that has it: its bytes in whole texels a splat', () => {
    expect(packSH(line(4))).toBeNull()
    for (const [degree, texels] of [[1, 1], [2, 2], [3, 3]]) {
      const d = splatData(3, degree)
      for (let k = 0; k < d.sh.length; k++) d.sh[k] = k % 251
      const out = new Uint8Array(packSH(d).buffer)
      const bytes = d.sh.length / 3
      // a row of 1024 splats, so the texture's rows stay whole
      expect(out.length).toBe(1024 * texels * 16)
      for (let i = 0; i < 3; i++) expect(Array.from(out.subarray(i * texels * 16, i * texels * 16 + bytes))).toEqual(Array.from(d.sh.subarray(i * bytes, (i + 1) * bytes)))
    }
  })

  it("finds the camera in a capture's own space, and an orthographic camera's look there", () => {
    const node = new Splats({ splats: line(2), position: [1, 2, 3], rotation: [0, Math.PI / 2, 0], scale: [2, 2, 2] })
    const camera = new PerspectiveCamera({ position: [5, 6, 20], target: [5, 6, 0], aspect: 1 })
    node.updateWorld()
    camera.updateWorld()
    const mv = new Float32Array(16)
    // model-view = view x world, column-major
    const v = camera.viewMatrix, w = node.worldMatrix
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) mv[c * 4 + r] = v[r] * w[c * 4] + v[4 + r] * w[c * 4 + 1] + v[8 + r] * w[c * 4 + 2] + v[12 + r] * w[c * 4 + 3]
    const eye = new Float32Array(3), look = new Float32Array(3)
    eyeIn(mv, eye, look)
    // the camera at (5, 6, 20): back through the node's move, turn and scale
    const p = [(5 - 1) / 2, (6 - 2) / 2, (20 - 3) / 2]
    // a quarter turn about y takes the node's (x, y, z) to (z, y, -x): back is (x, y, z) to (-z, y, x)
    expect(Array.from(eye).map((x) => +x.toFixed(4))).toEqual([-p[2], p[1], p[0]].map((x) => +x.toFixed(4)))
    // looking down world -z: in the node's space, +x
    expect(Array.from(look).map((x) => +x.toFixed(4) || 0)).toEqual([1, 0, 0])
  })

  it('draws view-dependent colour with a shader and texture of its own, freed with it - and none for a capture without', async () => {
    const { gl, live } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 64)
    let loaded = 0
    renderer.onReady = () => loaded++
    const scene = new Scene()
    const shiny = splatData(10, 2)
    shiny.positions.set(line(10).positions)
    shiny.opacities.fill(1)
    shiny.rotations.set(line(10).rotations)
    shiny.scales.fill(0.1)
    const node = scene.add(new Splats({ splats: shiny }))
    const camera = new PerspectiveCamera({ position: [5, 0, 30], target: [5, 0, 0], aspect: 1 })
    renderer.render(scene, camera)
    await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
    renderer.render(scene, camera)
    const textures = () => [...live].filter((o) => o.kind === 'texture').length
    const withSH = [...live].find((o) => o.kind === 'program' && o.values.uSH)
    expect(withSH).toBeTruthy()
    // the camera in its own space - here the same as the scene's
    expect(Array.from(withSH.values.uEye).map((x) => +x.toFixed(3))).toEqual([5, 0, 30])
    const before = textures()
    scene.remove(node)
    node.dispose()
    expect(textures()).toBe(before - 2)
    // a plain capture: the plain shader, one texture
    const plain = scene.add(new Splats({ splats: line(10) }))
    const programs = [...live].filter((o) => o.kind === 'program').length
    renderer.render(scene, camera)
    renderer.render(scene, camera)
    expect(textures()).toBe(before - 1)
    expect([...live].filter((o) => o.kind === 'program').length).toBe(programs + 1)
    expect([...live].filter((o) => o.kind === 'program' && o.values.uSH)).toHaveLength(1)
    plain.dispose()
  })
})

/** A .splat file's bytes: a splat a step along x, each its own colour, turned not at all. */
function dotSplat(n) {
  const bytes = new Uint8Array(n * 32), view = new DataView(bytes.buffer)
  for (let i = 0; i < n; i++) {
    view.setFloat32(i * 32, i, true)
    for (let k = 0; k < 3; k++) view.setFloat32(i * 32 + 12 + k * 4, 0.1, true)
    bytes.set([255, 128, 0, 255, 255, 128, 128, 128], i * 32 + 24)
  }
  return bytes
}

/** A binary splat .ply as training writes it, one splat at x = 1, 2, ... */
function splatPLY(n) {
  const names = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']
  const head = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n${names.map((p) => `property float ${p}\n`).join('')}end_header\n`)
  const body = new Float32Array(n * names.length)
  for (let i = 0; i < n; i++) body.set([i + 1, 0, 0, 0, 0, 0, 2, -2, -2, -2, 1, 0, 0, 0], i * names.length)
  const out = new Uint8Array(head.length + body.byteLength)
  out.set(head)
  out.set(new Uint8Array(body.buffer), head.length)
  return out
}

describe('Splats in the scene', () => {
  it('loads itself from src - as create() and a scene\'s JSON build it - and its JSON names the file, not the splats', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(dotSplat(3)))
    const node = create({ type: 'splats', src: 'captures/shoe.splat', up: 'y', opacity: 0.5 })
    expect(node).toBeInstanceOf(Splats)
    expect(node.count).toBe(0)
    expect(node.name).toBe('shoe')
    await node.ready
    expect(node.count).toBe(3)
    expect(node.splats.positions[3]).toBe(1)
    expect(node.geometry.positions).toBe(node.splats.positions)
    expect(node.src).toBe('captures/shoe.splat')
    const json = node.toJSON()
    expect(json).toMatchObject({ type: 'splats', name: 'shoe', src: 'captures/shoe.splat', up: 'y', opacity: 0.5 })
    expect(json.geometry).toBeUndefined()
    vi.restoreAllMocks()
  })

  it('knows its file before it is in: its src, its JSON - and a copy made meanwhile gets the capture too', async () => {
    let arrive = () => {}
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise((r) => { arrive = () => r(new Response(dotSplat(3))) }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const node = new Splats({ src: 'captures/shoe.splat', maxSplats: 5 })
    expect(node.src).toBe('captures/shoe.splat')
    expect(node.toJSON()).toMatchObject({ type: 'splats', src: 'captures/shoe.splat', maxSplats: 5 })
    const copy = node.clone()
    expect(copy.count).toBe(0)
    arrive()
    await Promise.all([node.ready, copy.ready])
    expect(copy.count).toBe(3)
    expect(copy.splats).toBe(node.splats)
    expect(copy.toJSON()).toMatchObject({ src: 'captures/shoe.splat', maxSplats: 5 })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('keeps how loadSplats read it, its own scale folded into the node\'s', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(dotSplat(2)))
    const node = await loadSplats('a/plant.splat?v=2', { scale: 2 })
    node.scale.set(1, 3, 1)
    expect(node.name).toBe('plant')
    expect(node.splats.positions[3]).toBe(2)
    expect(node.toJSON()).toMatchObject({ src: 'a/plant.splat?v=2', scale: [2, 6, 2] })
    // a budget is kept with it, and read the same way again
    const cut = await loadSplats('a/plant.splat', { maxSplats: 1 })
    expect(cut.count).toBe(1)
    expect(cut.toJSON()).toMatchObject({ src: 'a/plant.splat', maxSplats: 1 })
    const again = create(cut.toJSON())
    await again.ready
    expect(again.count).toBe(1)
    vi.restoreAllMocks()
  })

  it("says when it can't load, whether or not it's waited on", async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 404, statusText: 'Not Found' }))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const waited = new Splats({ src: 'gone.splat' })
    await expect(waited.ready).rejects.toThrow("Splats: couldn't fetch 'gone.splat' - 404 Not Found")
    new Splats({ src: 'gone.splat' })
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringMatching(/couldn't fetch 'gone.splat'/)))
    expect(error).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
  })

  it("warns that a capture from bytes can't be kept in JSON", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const node = await parseSplats(dotSplat(1))
    expect(node.toJSON().src).toBeUndefined()
    expect(warn.mock.calls.flat().join()).toMatch(/toJSON\(\) can't keep a capture that wasn't loaded from a url/)
    vi.restoreAllMocks()
  })

  it('shares one geometry between copies, and takes no other', () => {
    const s = new Splats({ splats: line(4) })
    expect(s.clone().geometry).toBe(s.geometry)
    expect(() => { s.geometry = { positions: [0, 0, 0] } }).toThrow(/can't take another/)
  })

  it('takes a section plane into its own space', () => {
    // cut away past z = 1 in the world; the node 5 along z and turned half round y
    const m = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 5, 1]
    const p = planeInModel([0, 0, 1, -1], m)
    // a point in the node's space at z = 3 is at world z = 2: cut; at z = 5, world 0: kept
    expect(p[0] * 0 + p[1] * 0 + p[2] * 3 + p[3]).toBeGreaterThan(0)
    expect(p[2] * 5 + p[3]).toBeLessThan(0)
  })

  it('frees its GPU copies when disposed, and sends its clip to the GPU', async () => {
    const { gl, live } = fakeGL()
    const renderer = new WebGLRenderer({ canvas: fakeCanvas(gl) })
    renderer.setSize(64, 64)
    let loaded = 0
    renderer.onReady = () => loaded++
    const scene = new Scene()
    const node = scene.add(new Splats({ splats: line(10), clip: new Clip({ normal: [1, 0, 0], offset: 4 }) }))
    const camera = new PerspectiveCamera({ position: [5, 0, 30], target: [5, 0, 0], aspect: 1 })
    renderer.render(scene, camera)
    await vi.waitFor(() => expect(loaded).toBeGreaterThan(0))
    renderer.render(scene, camera)
    const program = [...live].find((o) => o.kind === 'program' && o.values.uClip)
    expect(program.values.uClip).toEqual([1, 0, 0, -4])
    const textures = () => [...live].filter((o) => o.kind === 'texture').length
    const before = textures()
    node.dispose()
    expect(textures()).toBe(before - 1)
  })

  it('comes from loadModel and parseModel: .splat and .spz files, and a .ply with splats in it, as a Model holding it', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(dotSplat(2)))
    // (a '%' in a name that isn't an escape is kept as it is)
    expect((await loadModel('scans/100%.splat')).name).toBe('100%')
    // a splat .ply, said to be y down as its default already is
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(splatPLY(2)))
    expect((await loadModel('scans/cap.ply', { up: '-y' })).children[0]).toBeInstanceOf(Splats)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(dotSplat(2)))
    const model = await loadModel('scans/shoe.splat')
    const [node] = model.children
    expect(node).toBeInstanceOf(Splats)
    expect(model.name).toBe('shoe')
    expect(node.count).toBe(2)
    // y down as training writes it, turned the scene's way up
    expect(node.toJSON()).toMatchObject({ src: 'scans/shoe.splat', format: 'splat' })
    const ply = await parseModel(splatPLY(3), { format: 'ply', up: 'y' })
    expect(ply.children[0]).toBeInstanceOf(Splats)
    expect(ply.children[0].splats.positions[3]).toBe(2)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await parseModel(dotSplat(1), { format: 'splat', normals: 'flat' })
    expect(warn.mock.calls.flat().join()).toMatch(/'normals' doesn't apply to Gaussian splats/)
    vi.restoreAllMocks()
  })

  it('says a compressed splat .ply (SuperSplat\'s) isn\'t read, rather than the mesh reader finding no points in it', async () => {
    const props = ['packed_position', 'packed_rotation', 'packed_scale', 'packed_color'].map((p) => `property uint ${p}`)
    const head = new TextEncoder().encode(['ply', 'format binary_little_endian 1.0', 'element chunk 1', ...['min_x', 'max_x'].map((p) => `property float ${p}`), 'element vertex 2', ...props, 'end_header', ''].join('\n'))
    const file = new Uint8Array(head.length + 8 + 32)
    file.set(head)
    await expect(parseModel(file, { format: 'ply' })).rejects.toThrow(/compressed splat \.ply \(SuperSplat's\) - not read yet; export it as a plain \.ply, \.spz or \.sog/)
  })
})
