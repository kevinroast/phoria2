// phoria2/models: numbers read straight from a text file's bytes - the scanner itself, then each text
// format read the quick way and the careful way to the same model.
import { describe, expect, it } from 'vitest'
import { Mesh } from '../src/index.js'
import { parse3MF, parseOBJ, parsePLY, parseSTL } from '../src/models/index.js'
import { Growing, Scan } from '../src/models/scan.js'
import { zip } from './files.js'

const bytesOf = (/** @type {string} */ s) => new TextEncoder().encode(s)
/** What the scanner makes of a word, and where it stops. @param {string} word */
const scanned = (word) => {
  const scan = new Scan(bytesOf(word + ' next'))
  return [scan.number(), scan.at]
}
/** Every mesh's arrays, for comparing two readings of one model. */
const shapes = (model) => {
  const out = []
  model.traverse((n) => {
    if (n instanceof Mesh) out.push({ name: n.name, positions: [...n.geometry.positions], normals: [...n.geometry.normals], uvs: n.geometry.uvs ? [...n.geometry.uvs] : null, colors: n.geometry.colors ? [...n.geometry.colors] : null, indices: n.geometry.indices ? [...n.geometry.indices] : null })
  })
  return out
}

describe('numbers read from bytes', () => {
  it('reads what Number() reads, to the bit', () => {
    const words = ['0', '-0', '+5', '1.', '.5', '-.5', '1e5', '1E-5', '00012.500', '900719925474099', '9007199254740991', '9007199254740993',
      '4.285714149475098', '0.14285714924335480', '-63.31317138671875', '1e22', '1e23', '1e-22', '1e-23', '5e-324', '1.7976931348623157e308',
      '3.4028234663852886e+38', '123456789012345678901234567890', '0.1000000000000000055511151231257827', '1e400', '-1e-400', '1e0000000000000000000001']
    for (const w of words) expect(scanned(w), w).toEqual([Number(w), w.length])
    // what isn't a number is NaN, as Number() has it - and the scan still moves past the word
    for (const w of ['abc', 'NaN', '.', '-', '+', '1e', '1e+', '1.5.2', '1_000', '12abc', '--1', '1e1e1']) expect(scanned(w), w).toEqual([NaN, w.length])
    for (const w of ['Infinity', '-Infinity', '0x10']) expect(scanned(w), w).toEqual([Number(w), w.length])
  })

  it('agrees with Number() on thousands of spellings, long ones and ones next to a rounding tie among them', () => {
    let seed = 20261213
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
    const int = (/** @type {number} */ n) => (rnd() * n) | 0
    const words = []
    for (let k = 0; k < 6000; k++) {
      // digits of any length to 21 with a point somewhere, and perhaps an exponent
      let d = String(1 + int(9))
      for (let i = int(21); i > 0; i--) d += int(10)
      const at = int(d.length + 1)
      words.push((rnd() < 0.3 ? '-' : '') + (at === 0 ? '0.' + '0'.repeat(int(4)) + d : at === d.length ? d : d.slice(0, at) + '.' + d.slice(at)) + (rnd() < 0.3 ? 'e' + (int(30) - 15) : ''))
      // floats and doubles written out in full, as a script writes them
      words.push(String(Math.fround((rnd() - 0.5) * 10 ** (int(12) - 4))), String((rnd() - 0.5) * 10 ** (int(40) - 20)), ((rnd() - 0.5) * 1e3).toPrecision(16 + int(4)))
      // whole numbers past 2^53, where every other one is half way between two doubles
      const big = 2n ** BigInt(53 + int(10)) + BigInt(int(1 << 20)) * BigInt(1 + int(4096))
      if (big < 10n ** 19n) words.push(String(big), String(big) + 'e3', String(big).slice(0, -3) + '.' + String(big).slice(-3))
    }
    const scan = new Scan(bytesOf(words.join(' ')))
    let wrong = 0
    for (const w of words) {
      scan.skip()
      if (!Object.is(scan.number(), Number(w))) wrong++
    }
    expect(wrong).toBe(0)
    expect(scan.skip()).toBe(false)
  })

  it('stops a number at its stop byte, and at the end of the bytes', () => {
    const quoted = new Scan(bytesOf('x="12.5" y="-3"'), 3, undefined, 34)
    expect(quoted.number()).toBe(12.5)
    expect(quoted.at).toBe(7)
    expect(new Scan(bytesOf('-3.25')).number()).toBe(-3.25)
    // without a stop, the quote is part of the word: not a number
    expect(new Scan(bytesOf('12.5" '), 0).number()).toBeNaN()
    const words = new Scan(bytesOf('  \t\r\n vertex 1'))
    expect(words.skip()).toBe(true)
    expect(words.starts('vertex')).toBe(true)
    expect(words.starts('vertexes')).toBe(false)
    expect(words.word(words.at)).toBe('vertex')
  })

  it('gathers numbers in an array that grows', () => {
    const g = new Growing(Float32Array, 4)
    for (let i = 0; i < 100; i++) g.push3(i, i + 0.5, -i)
    expect(g.length).toBe(300)
    expect([...g.done().subarray(297)]).toEqual([99, 99.5, -99])
    // filled() is the same memory; done() a copy of its own length
    expect(g.filled().buffer).toBe(g.data.buffer)
    expect(g.done().buffer.byteLength).toBe(300 * 4)
  })
})

describe('text formats read from bytes', () => {
  it('reads an OBJ the same however its lines are written', async () => {
    const plain = ['v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0.5', 'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'vn 0 0 1', 'vn 0 1 0',
      'f 1/1/1 2/2/1 3/3/1', 'f 1/1/1 3/3/1 4/4/2', 'f 1//1 2//1 4//2', 'f 2/2 3/3 4/4', 'f 1 2 3 4'].join('\n')
    // the same, as awkwardly as the format allows: tabs, CRLF, comments, exponents, signs, a line
    // carried on, long numbers, indices from the end - every one a statement the quick path hands on
    const awkward = ['v\t0 0 0 # origin', 'v 1e0 0 0', 'v +1 1.000000000000000000000 0', 'v 0 1 \\', ' 5e-1', 'vt 0 0', 'vt 1 0 0', 'vt 1 1', 'vt 0 1', 'vn 0 0 1', 'vn 0 1 0',
      'f 1/1/1 2/2/1 3/3/1 # a face', 'f -4/-4/-2 3/3/1 \\', '4/4/2', 'f +1//1 2//1 4//2', 'f 2/2 3/3 4/4/', 'f  1  2\t3 4  '].join('\r\n') + '\r\n'
    const a = shapes(await parseOBJ(plain)), b = shapes(await parseOBJ(awkward))
    expect(a).toHaveLength(1)
    expect(a[0].positions.length).toBeGreaterThan(0)
    expect(b).toEqual(a)
  })

  it('shares OBJ corners by their three indices - thousands of them, each once', async () => {
    const n = 40, out = []
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) out.push(`v ${i} ${j} 0`)
    out.push('vn 0 0 1', 'vt 0 0', 'vt 1 1')
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i + 1
      // every other square takes the second uv: the same position then two vertices
      const t = (i + j) % 2 ? 1 : 2
      out.push(`f ${a}/${t}/1 ${a + 1}/${t}/1 ${a + n + 2}/${t}/1 ${a + n + 1}/${t}/1`)
    }
    const [mesh] = shapes(await parseOBJ(out.join('\n')))
    expect(mesh.indices).toHaveLength(n * n * 6)
    // each square's four corners, shared only with squares of the same uv - the ones across its corners
    const keys = new Set()
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (const [x, y] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]]) keys.add(`${x} ${y} ${(i + j) % 2}`)
    expect(mesh.positions).toHaveLength(keys.size * 3)
  })

  it('reads ASCII STL a word at a time: any spacing, long numbers, names with spaces', async () => {
    const tri = [[0, 0, 0], [1, 0, 0], [0, 1, 0]]
    const plain = `solid my part\nfacet normal 0 0 1\nouter loop\n${tri.map((p) => `vertex ${p.join(' ')}`).join('\n')}\nendloop\nendfacet\nendsolid my part\n`
    const awkward = `solid my part \r\n  facet normal 0 0 1\r\n\touter loop\r\n vertex 0\n0 0  vertex\t1.000000000000000000000 0e0 0 vertex 0 +1 0\r\nendloop endfacet\r\nendsolid my part`
    const a = await parseSTL(plain, { up: 'y' }), b = await parseSTL(awkward, { up: 'y' })
    expect(a.children[0].name).toBe('my part')
    expect(shapes(b)).toEqual(shapes(a))
    // a keyword run on into a longer word isn't one: no second solid
    const run = await parseSTL(plain.replace('facet normal', 'solidworks normal'), { up: 'y' })
    expect(run.children).toHaveLength(1)
    await expect(parseSTL(plain.replace('vertex 1 0 0', 'vertex 1 zero 0'))).rejects.toThrow(/a vertex isn't three numbers: 'vertex 1 zero 0'/)
    await expect(parseSTL(plain.replace('vertex 1 0 0', 'vertex 1 0 Infinity'))).rejects.toThrow(/a vertex isn't three numbers: 'vertex 1 0 Infinity'/)
  })

  it('reads ASCII PLY numbers written out in full the same as binary holds them', async () => {
    const xs = Float32Array.from({ length: 30 }, (_, i) => Math.sin(i * 1.7) * 123.456)
    const head = (/** @type {string} */ format) => `ply\nformat ${format} 1.0\nelement vertex 10\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n`
    const text = head('ascii') + Array.from({ length: 10 }, (_, i) => `${xs[i * 3]} ${xs[i * 3 + 1]}\t${xs[i * 3 + 2]}`).join('\r\n') + '\n3 0 1 2\n'
    const h = bytesOf(head('binary_little_endian')), binary = new Uint8Array(h.length + 120 + 13), view = new DataView(binary.buffer)
    binary.set(h)
    xs.forEach((x, i) => view.setFloat32(h.length + i * 4, x, true))
    binary[h.length + 120] = 3
    ;[0, 1, 2].forEach((v, k) => view.setInt32(h.length + 121 + k * 4, v, true))
    expect(shapes(await parsePLY(text))).toEqual(shapes(await parsePLY(binary)))
    await expect(parsePLY(text.replace('3 0 1 2', '3 0 one 2'))).rejects.toThrow(/'one' isn't a number/)
    await expect(parsePLY(text.replace('3 0 1 2\n', '3 0 1'))).rejects.toThrow(/ends before its elements do/)
  })

  it('reads a 3MF the same however its vertices and triangles are written', async () => {
    const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'
    const v = [[0, 0, 0], [1.5, 0, 0], [1.5, 2.25, 0], [0, 2.25, 0], [0.75, 1, 3.125]]
    const tris = [[0, 2, 1], [0, 3, 2], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]]
    /** @param {(p: number[], i: number) => string} vertex @param {(t: number[], i: number) => string} triangle */
    const file = (vertex, triangle, { name = 'Pyramid', lead = '' } = {}) => zip({
      '_rels/.rels': rels,
      '3D/3dmodel.model': lead + '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>' +
        '<basematerials id="1"><base name="Red" displaycolor="#FF0000"/><base name="Blue" displaycolor="#0000FF"/></basematerials>' +
        `<object id="2" type="model" name="${name}" pid="1" pindex="0"><mesh><vertices>${v.map(vertex).join('')}</vertices><triangles>${tris.map(triangle).join('')}</triangles></mesh></object>` +
        '</resources><build><item objectid="2"/></build></model>',
    })
    // the last two triangles in the second material
    const property = (/** @type {number} */ i) => (i >= 4 ? ' pid="1" p1="1"' : '')
    const plain = await parse3MF(await file(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`, ([a, b, c], i) => `<triangle v1="${a}" v2="${b}" v3="${c}"${property(i)}/>`))
    expect(shapes(plain)).toHaveLength(2)
    const others = {
      'spaced out over lines': file(([x, y, z]) => `\n  <vertex  x="${x}"\n y="${y}"\tz="${z}" />`, ([a, b, c], i) => `\r\n<triangle v1="${a}" v2="${b}"  v3="${c}"${property(i)} />`),
      'single quotes, another order, a property the quick path stops at': file(([x, y, z], i) => (i % 2 ? `<vertex z='${z}' x='${x}' y='${y}'/>` : `<vertex x="${x}" y="${y}" z="${z}"/>`), ([a, b, c], i) => (i % 2 ? `<triangle v3="${c}" v1="${a}" v2="${b}"${property(i)}/>` : `<triangle v1="${a}" v2="${b}" v3="${c}"${property(i)}></triangle>`)),
      'long numbers and exponents': file(([x, y, z]) => `<vertex x="${x.toFixed(20)}" y="${y.toExponential(3)}" z="${z}e0"/>`, ([a, b, c], i) => `<triangle v1="${a}" v2="${b}" v3="${c}"${property(i)}/>`),
      'a byte-order mark': file(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`, ([a, b, c], i) => `<triangle v1="${a}" v2="${b}" v3="${c}"${property(i)}/>`, { lead: '﻿' }),
      'a comment among them': file(([x, y, z], i) => `<vertex x="${x}" y="${y}" z="${z}"/>${i === 1 ? '<!-- <vertex x="9" y="9" z="9"/> -->' : ''}`, ([a, b, c], i) => `<triangle v1="${a}" v2="${b}" v3="${c}"${property(i)}/>`),
    }
    for (const [how, made] of Object.entries(others)) expect(shapes(await parse3MF(await made)), how).toEqual(shapes(plain))
    // letters past ASCII put the text's places off the bytes': read the careful way, to the same shapes
    const accented = await parse3MF(await file(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`, ([a, b, c], i) => `<triangle v1="${a}" v2="${b}" v3="${c}"${property(i)}/>`, { name: 'Pyramide égyptienne' }))
    expect(accented.find('Pyramide égyptienne')).toBeTruthy()
    expect(shapes(accented).map((s) => s.positions)).toEqual(shapes(plain).map((s) => s.positions))
  })
})
