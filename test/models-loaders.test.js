// phoria2/models: loadModel and the shared parts, then each format - files built in the tests.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Group, Lines, Mesh, Points } from '../src/index.js'
import { loadModel, parse3MF, parseModel, parseOBJ, parsePLY, parseSTL } from '../src/models/index.js'
import { creaseGeometry, weld } from '../src/models/crease.js'
import { zip } from './files.js'

afterEach(() => vi.restoreAllMocks())

/** A cube's 12 triangles, corner by corner, counter-clockwise from outside. @param {number} [s] half its size */
function cubeSoup(s = 1) {
  const v = [[-s, -s, -s], [s, -s, -s], [s, s, -s], [-s, s, -s], [-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s]]
  const quads = [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6], [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]]
  const out = []
  for (const [a, b, c, d] of quads) out.push(...v[a], ...v[b], ...v[c], ...v[a], ...v[c], ...v[d])
  return new Float32Array(out)
}

/** An n-sided prism standing on z = 0, its triangles corner by corner. */
function prismSoup(n = 32, h = 2) {
  const out = []
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2
    const [ax, ay, bx, by] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)]
    out.push(ax, ay, 0, bx, by, 0, bx, by, h, ax, ay, 0, bx, by, h, ax, ay, h)
    out.push(0, 0, h, ax, ay, h, bx, by, h)
    out.push(0, 0, 0, bx, by, 0, ax, ay, 0)
  }
  return new Float32Array(out)
}

/** A binary STL of these triangles, with each one's spare bytes and an 80-byte header. */
function binarySTL(soup, { header = 'binary', attributes = null } = {}) {
  const count = soup.length / 9
  const bytes = new Uint8Array(84 + count * 50)
  bytes.set(new TextEncoder().encode(header).subarray(0, 80))
  const view = new DataView(bytes.buffer)
  view.setUint32(80, count, true)
  for (let t = 0; t < count; t++) {
    const o = 84 + t * 50
    for (let k = 0; k < 9; k++) view.setFloat32(o + 12 + k * 4, soup[t * 9 + k], true)
    view.setUint16(o + 48, attributes ? attributes[t] : 0, true)
  }
  return bytes
}

/** An ASCII STL: { name: soup } per solid. */
function asciiSTL(solids) {
  let s = ''
  for (const [name, soup] of Object.entries(solids)) {
    s += `solid ${name}\n`
    for (let t = 0; t < soup.length / 9; t++) {
      s += '  facet normal 0 0 0\n    outer loop\n'
      for (let k = 0; k < 3; k++) s += `      vertex ${soup[t * 9 + k * 3]} ${soup[t * 9 + k * 3 + 1]} ${soup[t * 9 + k * 3 + 2]}\n`
      s += '    endloop\n  endfacet\n'
    }
    s += `endsolid ${name}\n`
  }
  return s
}

const meshes = (model) => model.children.filter((c) => c instanceof Mesh)
const round = (a, d = 4) => Array.from(a, (v) => Math.round(v * 10 ** d) / 10 ** d + 0)

describe('crease normals', () => {
  it('gives a fan of thousands of faces at one vertex its normal in one pass, not one a corner', () => {
    // a shallow cone of 60,000 slivers round one point - a turned part's centre: every corner there is
    // within the crease of every other, so they share the point's normal (once quadratic: 15 s)
    const n = 60000, p = new Float32Array(n * 9)
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2
      p.set([0, 0.1, 0, Math.cos(a), 0, -Math.sin(a), Math.cos(b), 0, -Math.sin(b)], i * 9)
    }
    const t = performance.now()
    const g = creaseGeometry(p, 30)
    expect(performance.now() - t).toBeLessThan(2000)
    const tip = [...Array(g.vertexCount).keys()].filter((v) => g.positions[v * 3 + 1] > 0.05)
    expect(tip).toHaveLength(1)
    expect(round([...g.normals.subarray(tip[0] * 3, tip[0] * 3 + 3)])).toEqual([0, 1, 0])
  })

  it('welds corners at the same place, within a millionth of the size', () => {
    const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0, 1e-8, 1, 0])
    expect(weld(p).count).toBe(4)
  })

  it('keeps a cube flat-faced at 30 degrees, and makes it one smooth vertex a corner at 180', () => {
    const sharp = creaseGeometry(cubeSoup(), 30)
    expect(sharp.vertexCount).toBe(24)
    for (let i = 0; i < sharp.vertexCount; i++) {
      const n = round(sharp.normals.subarray(i * 3, i * 3 + 3))
      expect(n.filter((v) => v !== 0)).toHaveLength(1)
    }
    const smooth = creaseGeometry(cubeSoup(), 180)
    expect(smooth.vertexCount).toBe(8)
    expect(smooth.indices.length).toBe(36)
  })

  it('smooths a prism round its sides and keeps its caps sharp', () => {
    const g = creaseGeometry(prismSoup(32), 30)
    // each side vertex's normal points straight out, level; each cap's straight up or down
    const out = new Set(), caps = new Set()
    for (let i = 0; i < g.vertexCount; i++) {
      const [x, y] = g.positions.subarray(i * 3, i * 3 + 3), [nx, ny, nz] = g.normals.subarray(i * 3, i * 3 + 3)
      if (Math.abs(nz) > 0.99) caps.add(i)
      else {
        expect(Math.abs(nz)).toBeLessThan(1e-6)
        // radial: the normal along the vertex's own direction from the axis
        expect(nx * x + ny * y).toBeCloseTo(Math.hypot(x, y), 4)
        out.add(i)
      }
    }
    // 32 round each rim on the side, shared by the side's faces; the caps' own (rims and centres)
    expect(out.size).toBe(64)
    expect(caps.size).toBe(66)
  })

  it('leaves out triangles with no area', () => {
    const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 0])
    expect(creaseGeometry(p, 30).indices.length).toBe(3)
  })
})

describe('STL', () => {
  it('reads a binary file whose header starts "solid", turned Z-up to Y-up', async () => {
    const tri = new Float32Array([0, 0, 10, 1, 0, 10, 0, 1, 10])
    const model = await parseSTL(binarySTL(tri, { header: 'solid exported by a CAD package' }))
    const [mesh] = meshes(model)
    expect(mesh.geometry.vertexCount).toBe(3)
    // z = 10 is up: y = 10; y = 1 goes to z = -1
    expect(round(mesh.geometry.positions)).toEqual([0, 10, 0, 1, 10, 0, 0, 10, -1])
    expect(round(mesh.geometry.normals.subarray(0, 3))).toEqual([0, 1, 0])
  })

  it('reads ASCII with a mesh a solid, named, and scales', async () => {
    const model = await parseSTL(asciiSTL({ base: cubeSoup(), lid: cubeSoup(0.5) }), { scale: 0.001, up: 'y' })
    const [base, lid] = meshes(model)
    expect([base.name, lid.name]).toEqual(['base', 'lid'])
    // creased at 60° by default: the cube's right-angled edges stay sharp
    expect(base.geometry.vertexCount).toBe(24)
    expect(Math.max(...base.geometry.positions)).toBeCloseTo(0.001)
  })

  it('keeps VisCAM and Magics colours as vertex colours', async () => {
    const soup = cubeSoup()
    // VisCAM: bit 15 set, red in the high bits
    const red = 0x8000 | (31 << 10)
    const vis = meshes(await parseSTL(binarySTL(soup, { attributes: new Array(12).fill(red) })))[0]
    expect(vis.material.vertexColors).toBe(true)
    expect(round(vis.geometry.colors.subarray(0, 3))).toEqual([1, 0, 0])
    // Magics: a COLOR= default, and red in the low bits with bit 15 clear for its own
    const header = new Uint8Array(80)
    header.set(new TextEncoder().encode('COLOR='))
    header.set([0, 0, 255, 255], 6)
    const attributes = [31, ...new Array(11).fill(0x8000)]
    const file = binarySTL(soup, { attributes })
    file.set(header.subarray(0, 80), 0)
    const mag = meshes(await parseSTL(file))[0]
    const colours = new Set()
    for (let i = 0; i < mag.geometry.vertexCount; i++) colours.add(round(mag.geometry.colors.subarray(i * 3, i * 3 + 3)).join())
    expect([...colours].sort()).toEqual(['0,0,1', '1,0,0'])
    // plain files stay plain
    expect(meshes(await parseSTL(binarySTL(soup)))[0].geometry.colors).toBeNull()
  })

  it('says when a file is cut short or not an STL', async () => {
    const whole = binarySTL(cubeSoup())
    await expect(parseSTL(whole.subarray(0, whole.length - 60))).rejects.toThrow(/says it has 12 triangles but has room for 10 - is it cut short/)
    await expect(parseSTL('hello')).rejects.toThrow(/isn't an STL file/)
    await expect(parseSTL('solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\n')).rejects.toThrow(/part way through a triangle/)
  })

  it('takes its options, and says what an unknown one is for', async () => {
    const file = binarySTL(cubeSoup())
    expect(meshes(await parseSTL(file, { normals: 'smooth' }))[0].geometry.vertexCount).toBe(8)
    await expect(parseSTL(file, { units: 'mm' })).rejects.toThrow(/use 'scale'/)
    await expect(parseSTL(file, { supports: true })).rejects.toThrow(/only 3MF files have supports/)
    await expect(parseSTL(file, { normals: 200 })).rejects.toThrow(/normals/)
    const own = { color: '#ff0000' }
    expect(meshes(await parseSTL(file, { material: own }))[0].material.color.getHex()).toBe(0xff0000)
  })
})

describe('loadModel', () => {
  it('picks the format from the extension, and names the model for the file', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(binarySTL(cubeSoup())))
    const model = await loadModel('https://example.com/parts/Bracket%20v2.stl?rev=3')
    expect(model.name).toBe('Bracket v2')
    expect(meshes(model)).toHaveLength(1)
  })

  it("says what to do with formats it doesn't read, and asks for one it can't tell", async () => {
    await expect(loadModel('robot.fbx')).rejects.toThrow(/FBX isn't read - export it as glTF/)
    await expect(loadModel('part.step')).rejects.toThrow(/export the part as STL or 3MF/)
    await expect(loadModel('blob:https://example.com/1234')).rejects.toThrow(/format: 'stl'/)
    await expect(loadModel('model.xyz')).rejects.toThrow(/reads STL, 3MF, OBJ, PLY, glTF \(\.glb, \.gltf\) and Gaussian splats/)
    await expect(parseModel(new Uint8Array(84), {})).rejects.toThrow(/needs to know the file's format/)
  })

  it("says when a file can't be fetched", async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404, statusText: 'Not Found' }))
    await expect(loadModel('missing.stl')).rejects.toThrow("loadSTL: couldn't fetch 'missing.stl' (404 Not Found)")
  })

  it('hands glTF to phoria2/gltf, saying once that up and scale are the model node\'s there', async () => {
    const gltf = { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], scene: 0, nodes: [{ name: 'part' }] }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(gltf)))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const model = await loadModel('chair.gltf', { scale: 0.001 })
    expect(model.find('part')).toBeTruthy()
    expect(warn.mock.calls.flat().join()).toMatch(/'scale' doesn't apply to glTF files/)
  })
})

/** A PLY file: a header from its elements, then their rows - as text, or binary in either byte order. */
function ply(format, elements, comments = []) {
  const head = ['ply', `format ${format} 1.0`, ...comments.map((c) => `comment ${c}`)]
  for (const e of elements) {
    head.push(`element ${e.name} ${e.rows.length}`)
    for (const p of e.properties) head.push(p.list ? `property list ${p.list} ${p.type} ${p.name}` : `property ${p.type} ${p.name}`)
  }
  head.push('end_header')
  const text = head.join('\n') + '\n'
  if (format === 'ascii') return text + elements.map((e) => e.rows.map((r) => e.properties.map((p, k) => (p.list ? [r[k].length, ...r[k]] : [r[k]]).join(' ')).join(' ')).join('\n')).join('\n') + '\n'
  const little = format === 'binary_little_endian'
  const SIZE = { uchar: 1, char: 1, short: 2, ushort: 2, int: 4, uint: 4, float: 4, double: 8 }
  const SET = { uchar: 'setUint8', char: 'setInt8', short: 'setInt16', ushort: 'setUint16', int: 'setInt32', uint: 'setUint32', float: 'setFloat32', double: 'setFloat64' }
  const parts = []
  for (const e of elements) {
    for (const row of e.rows) {
      e.properties.forEach((p, k) => {
        const values = p.list ? [row[k].length, ...row[k]] : [row[k]]
        values.forEach((v, i) => {
          const type = p.list && i === 0 ? p.list : p.type
          const b = new DataView(new ArrayBuffer(SIZE[type]))
          b[SET[type]](0, v, little)
          parts.push(new Uint8Array(b.buffer))
        })
      })
    }
  }
  const head8 = new TextEncoder().encode(text)
  const out = new Uint8Array(head8.length + parts.reduce((n, p) => n + p.length, 0))
  out.set(head8)
  let o = head8.length
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

const XYZ = [{ name: 'x', type: 'float' }, { name: 'y', type: 'float' }, { name: 'z', type: 'float' }]
const square = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]

describe('PLY', () => {
  it('reads a mesh with polygon faces and byte colours, as text and as binary either way round', async () => {
    const elements = [
      { name: 'vertex', properties: [...XYZ, { name: 'red', type: 'uchar' }, { name: 'green', type: 'uchar' }, { name: 'blue', type: 'uchar' }],
        rows: square.map((p) => [...p, 255, 0, 0]) },
      { name: 'face', properties: [{ name: 'vertex_indices', list: 'uchar', type: 'int' }], rows: [[[0, 1, 2, 3]]] },
    ]
    for (const format of ['ascii', 'binary_little_endian', 'binary_big_endian']) {
      const [mesh] = meshes(await parsePLY(ply(format, elements)))
      expect(mesh.geometry.indices.length).toBe(6)
      expect(round(mesh.geometry.colors.subarray(0, 3))).toEqual([1, 0, 0])
      expect(mesh.material.vertexColors).toBe(true)
      // Y-up already: the square stays in the x-y plane, facing +z
      expect(round(mesh.geometry.normals.subarray(0, 3))).toEqual([0, 0, 1])
    }
  })

  it('finds a binary file\'s body after a header with letters past ASCII in it', async () => {
    const elements = [{ name: 'vertex', properties: XYZ, rows: [[1, 2, 3]] }]
    const plain = ply('binary_little_endian', elements)
    const at = new TextDecoder('latin1').decode(plain).indexOf('element')
    // a comment's é, as one byte (Latin-1) and as two (UTF-8)
    for (const letter of [[0xe9], [0xc3, 0xa9]]) {
      const comment = [...new TextEncoder().encode('comment cr'), ...letter, ...new TextEncoder().encode('e par scan\n')]
      const file = Uint8Array.from([...plain.subarray(0, at), ...comment, ...plain.subarray(at)])
      const [points] = (await parsePLY(file)).children
      expect(Array.from(points.geometry.positions)).toEqual([1, 2, 3])
    }
  })

  it('keeps the normals a file gives, sharing its vertices', async () => {
    const elements = [
      { name: 'vertex', properties: [...XYZ, { name: 'nx', type: 'float' }, { name: 'ny', type: 'float' }, { name: 'nz', type: 'float' }],
        rows: square.map((p) => [...p, 0, 0, -1]) },
      { name: 'face', properties: [{ name: 'vertex_index', list: 'uchar', type: 'uint' }], rows: [[[0, 1, 2]], [[0, 2, 3]]] },
    ]
    const [mesh] = meshes(await parsePLY(ply('binary_little_endian', elements)))
    expect(mesh.geometry.vertexCount).toBe(4)
    expect(round(mesh.geometry.normals.subarray(0, 3))).toEqual([0, 0, -1])
  })

  it('draws a file with no faces as a point cloud, sized from how far apart its points are', async () => {
    const rows = []
    for (let i = 0; i < 100; i++) rows.push([i % 10, Math.floor(i / 10), 0, 0, 255, 0])
    const elements = [{ name: 'vertex', properties: [...XYZ, ...['red', 'green', 'blue'].map((name) => ({ name, type: 'uchar' }))], rows }]
    const model = await parsePLY(ply('binary_little_endian', elements))
    const [cloud] = model.children
    expect(cloud).toBeInstanceOf(Points)
    expect(cloud.geometry.vertexCount).toBe(100)
    expect(cloud.material.size).toBeCloseTo(1.35)
    expect(round(cloud.geometry.colors.subarray(0, 3))).toEqual([0, 1, 0])
  })

  it('shows a PLY with splat colours but no splat shapes as points in their base colours, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const elements = [{ name: 'vertex', properties: [...XYZ, ...['f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity'].map((name) => ({ name, type: 'float' }))],
      rows: [[0, 0, 0, 1.7724538509055159, -1.7724538509055159, 0, 1]] }]
    const [cloud] = (await parsePLY(ply('binary_little_endian', elements))).children
    expect(round(cloud.geometry.colors, 3)).toEqual([1, 0, 0.5])
    expect(warn.mock.calls.flat().join()).toMatch(/Gaussian splat colours but not the opacity, size and turn/)
  })

  it("reads per-face texture coordinates, with v down the image, and loads the comment's texture", async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(new Uint8Array([1])))
    const elements = [
      { name: 'vertex', properties: XYZ, rows: square },
      { name: 'face', properties: [{ name: 'vertex_indices', list: 'uchar', type: 'int' }, { name: 'texcoord', list: 'uchar', type: 'float' }],
        rows: [[[0, 1, 2], [0, 0, 1, 0, 1, 1]]] },
    ]
    const model = await parsePLY(ply('ascii', elements, ['TextureFile skin.png']), { baseUrl: 'https://example.com/scan/', waitForTextures: false })
    const [mesh] = meshes(model)
    expect(round(mesh.geometry.uvs)).toEqual([0, 1, 1, 1, 1, 0])
    expect(mesh.material.map.url).toBe('https://example.com/scan/skin.png')
  })

  it('says when a file is cut short or not a PLY', async () => {
    const elements = [{ name: 'vertex', properties: XYZ, rows: square }]
    const whole = ply('binary_little_endian', elements)
    await expect(parsePLY(whole.subarray(0, whole.length - 5))).rejects.toThrow(/ends part way through its 'vertex' elements \(3 of 4\)/)
    await expect(parsePLY('solid x')).rejects.toThrow(/isn't a PLY file/)
    await expect(parsePLY('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\n')).rejects.toThrow(/no 'end_header'/)
    // a list whose count runs past the end, and a count that isn't one
    const faces = ply('binary_little_endian', [...elements, { name: 'face', properties: [{ name: 'vertex_indices', list: 'uchar', type: 'int' }], rows: [[[0, 1, 2, 3]]] }])
    faces[faces.length - 17] = 200
    await expect(parsePLY(faces)).rejects.toThrow(/ends part way through its 'face' elements \(0 of 1\)/)
    await expect(parsePLY('ply\nformat ascii 1.0\nelement vertex lots\nproperty float x\nend_header\n')).rejects.toThrow(/an element's count isn't a whole number: 'element vertex lots'/)
    // a face naming a vertex that isn't there, and a text file whose list says it is longer than the file
    const stray = [...elements, { name: 'face', properties: [{ name: 'vertex_indices', list: 'uchar', type: 'int' }], rows: [[[0, 1, 9]]] }]
    for (const format of ['ascii', 'binary_little_endian']) await expect(parsePLY(ply(format, stray))).rejects.toThrow(/a face names vertex 9, but the file has 4 \(0 to 3\)/)
    await expect(parsePLY('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n900000000 0 0 0\n')).rejects.toThrow(/ends before its elements do/)
  })

  it('turns a scan with y down - COLMAP\'s axes - the scene\'s way up', async () => {
    const elements = [{ name: 'vertex', properties: [...XYZ, { name: 'nx', type: 'float' }, { name: 'ny', type: 'float' }, { name: 'nz', type: 'float' }], rows: [[1, 2, 3, 0, 1, 0]] },
      { name: 'face', properties: [{ name: 'vertex_indices', list: 'uchar', type: 'int' }], rows: [[[0, 0, 0]]] }]
    const [mesh] = meshes(await parsePLY(ply('binary_little_endian', elements), { up: '-y', scale: 2 }))
    expect(round(mesh.geometry.positions.subarray(0, 3))).toEqual([2, -4, -6])
    expect(round(mesh.geometry.normals.subarray(0, 3))).toEqual([0, -1, 0])
    await expect(parseSTL('solid a\nendsolid a', { up: '-y' })).rejects.toThrow(/'up'/)
  })
})

/** Twice a mesh's area, summed over its triangles - to check a polygon was filled, and only once. */
function area(g) {
  let a = 0
  const p = g.positions, idx = g.indices ?? Array.from({ length: g.vertexCount }, (_, i) => i)
  for (let t = 0; t < idx.length; t += 3) {
    const [i, j, k] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3]
    const u = [p[j] - p[i], p[j + 1] - p[i + 1], p[j + 2] - p[i + 2]], w = [p[k] - p[i], p[k + 1] - p[i + 1], p[k + 2] - p[i + 2]]
    a += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0])
  }
  return a / 2
}

const lines = (...l) => l.join('\n') + '\n'

describe('OBJ', () => {
  it('reads v/vt/vn corners, sharing the ones that match, with v down the image', async () => {
    const obj = lines('# a square', 'v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0', 'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'vn 0 0 1', 'f 1/1/1 2/2/1 3/3/1 4/4/1')
    const [mesh] = meshes(await parseOBJ(obj))
    expect(mesh.geometry.vertexCount).toBe(4)
    expect(mesh.geometry.indices.length).toBe(6)
    expect(round(mesh.geometry.uvs)).toEqual([0, 1, 1, 1, 1, 0, 0, 0])
    expect(round(mesh.geometry.normals.subarray(0, 3))).toEqual([0, 0, 1])
  })

  it('fills a concave polygon once, the way it faces, and reads negative indices', async () => {
    // an L, counter-clockwise seen from +z, given with indices from the end
    const obj = lines('v 0 0 0', 'v 2 0 0', 'v 2 1 0', 'v 1 1 0', 'v 1 2 0', 'v 0 2 0', 'f -6 -5 -4 -3 -2 -1')
    const [mesh] = meshes(await parseOBJ(obj))
    expect(area(mesh.geometry)).toBeCloseTo(3)
    for (let i = 0; i < mesh.geometry.vertexCount; i++) expect(round(mesh.geometry.normals.subarray(i * 3, i * 3 + 3))).toEqual([0, 0, 1])
  })

  it('makes a part an object and material, with crease normals where it gives none', async () => {
    const cube = cubeSoup()
    const l = ['mtllib parts.mtl']
    for (let i = 0; i < cube.length; i += 3) l.push(`v ${cube[i]} ${cube[i + 1]} ${cube[i + 2]}`)
    l.push('o body', 'usemtl red')
    for (let t = 0; t < 6; t++) l.push(`f ${t * 3 + 1} ${t * 3 + 2} ${t * 3 + 3}`)
    l.push('usemtl shiny')
    for (let t = 6; t < 12; t++) l.push(`f ${t * 3 + 1} ${t * 3 + 2} ${t * 3 + 3}`)
    l.push('o wire', 'l 1 2 3')
    const mtl = lines('newmtl red', 'Kd 1 0 0', 'Ns 250', 'd 0.5', 'newmtl shiny', 'Kd 0 0 1', 'Pr 0.1', 'Pm 1', 'map_Kd -s 2 2 1 tex/wood grain.png')
    const asked = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      asked.push(String(url))
      return new Response(String(url).endsWith('.mtl') ? mtl : new Uint8Array([1]))
    })
    const model = await parseOBJ(lines(...l), { baseUrl: 'https://example.com/models/', waitForTextures: false, normals: 30 })
    const body = model.find('body')
    expect(body).toBeInstanceOf(Group)
    const [red, shiny] = body.children
    expect([red.name, shiny.name]).toEqual(['red', 'shiny'])
    expect(red.material.color.getHex()).toBe(0xff0000)
    expect(red.material.roughness).toBeCloseTo(0.5)
    expect([red.material.opacity, red.material.transparent]).toEqual([0.5, true])
    expect([shiny.material.roughness, shiny.material.metalness]).toEqual([0.1, 1])
    expect(shiny.material.map.url).toBe('https://example.com/models/tex/wood%20grain.png')
    expect(shiny.material.map.repeat).toEqual([2, 2])
    // a cube's faces kept flat: four vertices a face
    expect(red.geometry.vertexCount + shiny.geometry.vertexCount).toBe(24)
    expect(model.find('wire')).toBeInstanceOf(Lines)
    expect(model.find('wire').geometry.vertexCount).toBe(4)
    expect(asked[0]).toBe('https://example.com/models/parts.mtl')
  })

  it('draws plain, saying once, when its .mtl is missing - and keeps vertex colours', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404, statusText: 'Not Found' }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const obj = lines('mtllib gone.mtl', 'v 0 0 0 1 0 0', 'v 1 0 0 0 255 0', 'v 0 1 0 0 0 1', 'usemtl paint', 'f 1 2 3')
    const [mesh] = meshes(await parseOBJ(obj))
    expect(warn.mock.calls.flat().join()).toMatch(/couldn't fetch its materials 'gone.mtl' \(404 Not Found\)/)
    expect(mesh.material.vertexColors).toBe(true)
    const colours = new Set()
    for (let i = 0; i < 3; i++) colours.add(round(mesh.geometry.colors.subarray(i * 3, i * 3 + 3)).join())
    expect([...colours].sort()).toEqual(['0,0,1', '0,1,0', '1,0,0'])
  })

  it('reads points, and statements carried on to the next line', async () => {
    const model = await parseOBJ(lines('v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'p 1 \\', '  2 3'))
    const [cloud] = model.children
    expect(cloud).toBeInstanceOf(Points)
    expect(cloud.geometry.vertexCount).toBe(3)
  })
})

const RELS = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'

/** A 3MF object: a unit cube's mesh from (0,0,0), its triangles with these attributes each. */
function cubeObject(id, attrs = '', triangle = () => '') {
  const v = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]
  const quads = [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6], [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]]
  const tris = quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]])
  return `<object id="${id}" type="model" ${attrs}><mesh><vertices>${v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices>` +
    `<triangles>${tris.map(([a, b, c], t) => `<triangle v1="${a}" v2="${b}" v3="${c}" ${triangle(t)}/>`).join('')}</triangles></mesh></object>`
}

const model3mf = (body, attrs = '') => '<?xml version="1.0" encoding="UTF-8"?>' +
  `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ${attrs}>${body}</model>`

describe('3MF', () => {
  it('builds its items where they are put - turned Z-up to Y-up - in their base materials, with its units', async () => {
    const body = '<resources><basematerials id="1"><base name="Red PLA" displaycolor="#FF0000FF"/><base name="Glass" displaycolor="#0000FF80"/></basematerials>' +
      cubeObject(2, 'name="Block" pid="1" pindex="0"', (t) => (t >= 10 ? 'pid="1" p1="1"' : '')) +
      '</resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 10 20 30"/></build>'
    const file = await zip({ '_rels/.rels': RELS, '3D/3dmodel.model': model3mf(body, 'unit="inch"').replace('unit="millimeter" ', '') }, ['3D/3dmodel.model'])
    const model = await parse3MF(file)
    expect(model.units).toBe('inch')
    const block = model.find('Block')
    expect(block).toBeInstanceOf(Group)
    // z = 30 up: y = 30; y = 20 goes to z = -20
    expect(round(block.position.toArray())).toEqual([10, 30, -20])
    const [red, glass] = block.children
    expect([red.name, glass.name]).toEqual(['Red PLA', 'Glass'])
    expect(red.material.color.getHex()).toBe(0xff0000)
    expect(glass.material.opacity).toBeCloseTo(0.5, 2)
    expect(glass.material.transparent).toBe(true)
  })

  it('shares an object used twice, and places components by their transforms', async () => {
    const body = `<resources>${cubeObject(1, 'name="Leg"')}` +
      '<object id="2" name="Table"><components><component objectid="1"/><component objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></components></object>' +
      '</resources><build><item objectid="2"/></build>'
    const model = await parse3MF(await zip({ '_rels/.rels': RELS, '3D/3dmodel.model': model3mf(body) }))
    const table = model.find('Table')
    const [a, b] = table.children
    expect(a.geometry).toBe(b.geometry)
    expect(round(b.position.toArray())).toEqual([5, 0, 0])
    expect(a.geometry.vertexCount).toBe(24)
  })

  it('reads colour groups as vertex colours, and objects in other model parts (Production)', async () => {
    const part = model3mf(`<resources><m:colorgroup id="5"><m:color color="#00FF00"/><m:color color="#0000FF"/></m:colorgroup>${cubeObject(7, 'name="Part" pid="5" pindex="0"', (t) => (t < 2 ? 'p1="1"' : ''))}</resources><build/>`,
      'xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"')
    const main = model3mf('<resources/><build><item objectid="7" p:path="/3D/Objects/part.model"/></build>',
      'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"')
    const model = await parse3MF(await zip({ '_rels/.rels': RELS, '3D/3dmodel.model': main, '3D/Objects/part.model': part }))
    const mesh = model.find('Part')
    expect(mesh.material.vertexColors).toBe(true)
    const colours = new Set()
    for (let i = 0; i < mesh.geometry.vertexCount; i++) colours.add(round(mesh.geometry.colors.subarray(i * 3, i * 3 + 3)).join())
    expect([...colours].sort()).toEqual(['0,0,1', '0,1,0'])
  })

  it('leaves supports out unless asked, and says what it skips', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const body = `<resources>${cubeObject(1, 'name="Part"')}${cubeObject(2, 'name="Support"').replace('type="model"', 'type="support"')}</resources>` +
      '<build><item objectid="1"/><item objectid="2"/><item objectid="9"/></build>'
    const file = await zip({ '_rels/.rels': RELS, '3D/3dmodel.model': model3mf(body, 'xmlns:b="http://schemas.microsoft.com/3dmanufacturing/beamlattice/2017/02" requiredextensions="b"') })
    expect((await parse3MF(file)).children.map((c) => c.name)).toEqual(['Part'])
    expect((await parse3MF(file, { supports: true })).children.map((c) => c.name)).toEqual(['Part', 'Support'])
    const said = warn.mock.calls.flat().join()
    expect(said).toMatch(/needs beam lattices, which aren't drawn/)
    expect(said).toMatch(/names object 9/)
  })

  it('reads texture groups, the image from the package, with v down the image', async () => {
    const body = '<resources><m:texture2d id="3" path="/3D/Textures/wood.png" contenttype="image/png" tilestyleu="wrap" tilestylev="clamp"/>' +
      '<m:texture2dgroup id="4" texid="3"><m:tex2coord u="0" v="0"/><m:tex2coord u="1" v="0.25"/></m:texture2dgroup>' +
      cubeObject(1, 'name="Crate" pid="4" pindex="0"', (t) => (t === 0 ? 'p1="0" p2="1" p3="1"' : '')) + '</resources><build><item objectid="1"/></build>'
    const file = await zip({ '_rels/.rels': RELS, '3D/3dmodel.model': model3mf(body, 'xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"'), '3D/Textures/wood.png': new Uint8Array([1, 2, 3]) })
    const crate = (await parse3MF(file, { waitForTextures: false })).find('Crate')
    expect(crate.material.map.wrap).toEqual(['repeat', 'clamp'])
    expect(crate.material.map.url.startsWith('blob:')).toBe(true)
    const vs = new Set()
    for (let i = 0; i < crate.geometry.vertexCount; i++) vs.add(round([crate.geometry.uvs[i * 2 + 1]])[0])
    expect([...vs].sort()).toEqual([0.75, 1])
  })

  it('passes over what is written inside a comment', async () => {
    const body = '<resources>' + cubeObject(1) + '<!-- <object id="2"><mesh><vertices><vertex x="0" y="0" z="0"/></vertices></mesh></object> --></resources>' +
      '<build><item objectid="1"/><!-- <item objectid="1"/> --></build>'
    const model = await parse3MF(await zip({ '_rels/.rels': RELS, '3D/3dmodel.model': model3mf(body) }))
    expect(model.children).toHaveLength(1)
  })

  it("says when it isn't a 3MF, or can't be read", async () => {
    await expect(parse3MF(new Uint8Array(100))).rejects.toThrow(/isn't a ZIP archive/)
    await expect(parse3MF(await zip({ '_rels/.rels': RELS }))).rejects.toThrow(/no model part '\/3D\/3dmodel.model'/)
    // an object made of itself would never finish
    const loop = '<resources><object id="1"><components><component objectid="2"/></components></object>' +
      '<object id="2"><components><component objectid="1"/></components></object></resources><build><item objectid="1"/></build>'
    await expect(parse3MF(await zip({ '_rels/.rels': RELS, '3D/3dmodel.model': model3mf(loop) }))).rejects.toThrow(/object 1 is made of itself/)
    const secret = model3mf('<resources/><build/>', 'xmlns:sc="http://schemas.microsoft.com/3dmanufacturing/securecontent/2019/04" requiredextensions="sc"')
    await expect(parse3MF(await zip({ '_rels/.rels': RELS, '3D/3dmodel.model': secret }))).rejects.toThrow(/encrypted/)
  })
})
