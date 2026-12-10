// Writes the model-files demo's own sample files into public/models, from phoria2's geometry, so they
// carry no one else's licence: an STL bracket, a 3MF chess set as a print plate, and an OBJ desk lamp
// with its MTL. (The bunny PLYs come from the Stanford scans - see CREDITS.md.)
// usage: node scripts/model-samples.mjs
import { writeFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import { cylinder, extrude, lathe, outline, sphere } from '../src/index.js'

const OUT = new URL('../public/models/', import.meta.url)

/** A geometry's triangles as [[x, y, z] x3] in a flat soup, each point passed through `at`. */
function triangles(geometry, at = (p) => p) {
  const p = geometry.positions, idx = geometry.indices
  const n = idx ? idx.length : p.length / 3
  const out = []
  for (let i = 0; i < n; i += 3) {
    const tri = [0, 1, 2].map((k) => {
      const v = idx ? idx[i + k] : i + k
      return at([p[v * 3], p[v * 3 + 1], p[v * 3 + 2]])
    })
    out.push(tri)
  }
  return out
}
const moved = (dx, dy, dz) => ([x, y, z]) => [x + dx, y + dy, z + dz]
const shifted = (shape, dx, dy) => shape.map(([x, y]) => [x + dx, y + dy])
const r4 = (n) => +n.toFixed(4)

// ---- STL: an angle bracket, millimetres, Z up - a base with two slots' worth of holes, an upright
// with one, a gusset between them

function bracket() {
  const base = extrude({ shape: outline.rect({ width: 60, height: 30, radius: 3 }), holes: [shifted(outline.circle({ radius: 3.2, segments: 32 }), -18, 0), shifted(outline.circle({ radius: 3.2, segments: 32 }), 18, 0)], depth: 5 })
  // the upright and the gussets: outlines in x and y, pushed along z, then stood up - each turn a
  // rotation, not a mirror, so their triangles stay wound outward
  const upright = extrude({ shape: [[-30, 0], [30, 0], [30, 34], [-30, 34]], holes: [shifted(outline.circle({ radius: 4.2, segments: 32 }), 0, 20)], depth: 5 })
  const gusset = extrude({ shape: [[0, 0], [20, 0], [0, 24]], depth: 4 })
  return [
    // the base's top at z = 5
    ...triangles(base, moved(0, 0, 2.5)),
    // the upright along the back edge, y 10 to 15: its outline's y up the part
    ...triangles(upright, ([x, y, z]) => [x, 12.5 - z, y]),
    // a gusset each side, running forward from the upright along the base
    ...[-27, 27].flatMap((at) => triangles(gusset, ([x, y, z]) => [at - z, 10 - x, 5 + y])),
  ]
}

function binarySTL(tris, header) {
  const bytes = Buffer.alloc(84 + tris.length * 50)
  bytes.write(header.padEnd(80, ' ').slice(0, 80), 0, 'latin1')
  bytes.writeUInt32LE(tris.length, 80)
  tris.forEach((t, i) => {
    const o = 84 + i * 50
    const [a, b, c] = t
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    const l = Math.hypot(...n) || 1
    n.forEach((x, k) => bytes.writeFloatLE(x / l, o + k * 4))
    t.flat().forEach((x, k) => bytes.writeFloatLE(x, o + 12 + k * 4))
  })
  return bytes
}

// ---- 3MF: a chess set's two front rows on a board, as a print plate. The board's squares are a
// colour group (a colour a triangle); the pieces are in base materials, white and black PLA; each
// pawn is one object built eight times; the rook is two objects - its body and its crenellated top -
// put together as components

const SQUARE = 20, BOARD = 4

/** The board: a slab, its top a grid of squares, its triangles coloured from colour group 2. */
function board() {
  const v = [], t = []
  const id = (x, y, z) => { v.push([x * SQUARE, y * SQUARE, z]); return v.length - 1 }
  const top = [], bottom = []
  for (let y = 0; y <= 8; y++) for (let x = 0; x <= 8; x++) { top.push(id(x, y, BOARD)); bottom.push(id(x, y, 0)) }
  const at = (g, x, y) => g[y * 9 + x]
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      // a1 is dark: (x + y) even
      const c = (x + y) % 2 === 0 ? 0 : 1
      t.push([at(top, x, y), at(top, x + 1, y), at(top, x + 1, y + 1), c], [at(top, x, y), at(top, x + 1, y + 1), at(top, x, y + 1), c])
      t.push([at(bottom, x, y), at(bottom, x + 1, y + 1), at(bottom, x + 1, y), 2], [at(bottom, x, y), at(bottom, x, y + 1), at(bottom, x + 1, y + 1), 2])
    }
  }
  // the sides: round the edge, outward
  const edge = [
    ...Array.from({ length: 8 }, (_, i) => [[i, 0], [i + 1, 0]]),
    ...Array.from({ length: 8 }, (_, i) => [[8, i], [8, i + 1]]),
    ...Array.from({ length: 8 }, (_, i) => [[8 - i, 8], [7 - i, 8]]),
    ...Array.from({ length: 8 }, (_, i) => [[0, 8 - i], [0, 7 - i]]),
  ]
  for (const [[x0, y0], [x1, y1]] of edge) {
    t.push([at(bottom, x0, y0), at(bottom, x1, y1), at(top, x1, y1), 2], [at(bottom, x0, y0), at(top, x1, y1), at(top, x0, y0), 2])
  }
  return { v, t }
}

/** A mesh, welded, from a soup of triangles. */
function welded(tris) {
  const v = [], t = [], ids = new Map()
  const id = (p) => {
    const key = p.map(r4).join()
    if (!ids.has(key)) { ids.set(key, v.length); v.push(p.map(r4)) }
    return ids.get(key)
  }
  for (const tri of tris) {
    const [a, b, c] = tri.map(id)
    if (a !== b && b !== c && a !== c) t.push([a, b, c])
  }
  return { v, t }
}

// a pawn and a rook's body, turned about z, their profiles [radius, height] from the bottom up
const PAWN = [[0, 0], [7, 0], [7, 1.6], [6, 2.4], [4.2, 3.6], [3, 7], [2.4, 12], [4.4, 13], [4.4, 14], [2.6, 14.8], [3.6, 16.2], [4.4, 18], [4.2, 19.8], [3.4, 21.4], [1.8, 22.4], [0, 22.7]]
const ROOK = [[0, 0], [7.6, 0], [7.6, 1.8], [6.6, 2.8], [5.2, 4], [4.6, 9], [4.4, 16], [5.6, 17], [6, 18.4], [0, 18.4]]

function pawn() {
  return welded(triangles(lathe({ points: PAWN, segments: 48, axis: 'z' })))
}
function rookBody() {
  return welded(triangles(lathe({ points: ROOK, segments: 48, axis: 'z' })))
}
/** A rook's crown: a ring with four notches cut down into it. */
function rookTop() {
  const ring = []
  const notches = 4, per = 12
  for (let k = 0; k < notches; k++) {
    for (let i = 0; i <= per; i++) {
      const a = ((k + (i / per) * 0.62) / notches) * Math.PI * 2
      ring.push([6 * Math.cos(a), 6 * Math.sin(a)])
    }
    const a1 = ((k + 0.62) / notches) * Math.PI * 2, a2 = ((k + 1) / notches) * Math.PI * 2
    ring.push([4.2 * Math.cos(a1), 4.2 * Math.sin(a1)], [4.2 * Math.cos(a2), 4.2 * Math.sin(a2)])
  }
  const crown = extrude({ shape: ring, holes: [outline.circle({ radius: 3.4, segments: 48 })], depth: 5 })
  return welded(triangles(crown, moved(0, 0, 2.5)))
}

function meshXML({ v, t }, colour = () => '') {
  return `<mesh><vertices>${v.map(([x, y, z]) => `<vertex x="${r4(x)}" y="${r4(y)}" z="${r4(z)}"/>`).join('')}</vertices>` +
    `<triangles>${t.map((tri) => `<triangle v1="${tri[0]}" v2="${tri[1]}" v3="${tri[2]}"${colour(tri)}/>`).join('')}</triangles></mesh>`
}

function chess() {
  const place = (x, y, z = BOARD) => `1 0 0 0 1 0 0 0 1 ${(x + 0.5) * SQUARE} ${(y + 0.5) * SQUARE} ${z}`
  // a row of pawns each side, and a rook in each corner of the back rows
  const items = ['<item objectid="1"/>']
  for (let x = 0; x < 8; x++) items.push(`<item objectid="2" transform="${place(x, 1)}"/>`, `<item objectid="3" transform="${place(x, 6)}"/>`)
  for (const x of [0, 7]) items.push(`<item objectid="10" transform="${place(x, 0)}"/>`, `<item objectid="11" transform="${place(x, 7)}"/>`)
  const p = pawn(), body = rookBody(), top = rookTop()
  const model = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">\n' +
    '<metadata name="Title">Chess plate</metadata><metadata name="Designer">phoria2</metadata>\n<resources>\n' +
    '<basematerials id="20"><base name="White PLA" displaycolor="#EFEBE2FF"/><base name="Black PLA" displaycolor="#2A2A2EFF"/></basematerials>\n' +
    '<m:colorgroup id="21"><m:color color="#6B4A32FF"/><m:color color="#D9B98CFF"/><m:color color="#4A3324FF"/></m:colorgroup>\n' +
    `<object id="1" name="Board" type="model">${meshXML(board(), (tri) => ` pid="21" p1="${tri[3]}"`)}</object>\n` +
    `<object id="2" name="White pawn" type="model" pid="20" pindex="0">${meshXML(p)}</object>\n` +
    `<object id="3" name="Black pawn" type="model" pid="20" pindex="1">${meshXML(p)}</object>\n` +
    `<object id="4" name="Rook body" type="model" pid="20" pindex="0">${meshXML(body)}</object>\n` +
    `<object id="5" name="Rook crown" type="model" pid="20" pindex="0">${meshXML(top)}</object>\n` +
    `<object id="6" name="Rook body" type="model" pid="20" pindex="1">${meshXML(body)}</object>\n` +
    `<object id="7" name="Rook crown" type="model" pid="20" pindex="1">${meshXML(top)}</object>\n` +
    '<object id="10" name="White rook" type="model"><components><component objectid="4"/><component objectid="5" transform="1 0 0 0 1 0 0 0 1 0 0 18.4"/></components></object>\n' +
    '<object id="11" name="Black rook" type="model"><components><component objectid="6"/><component objectid="7" transform="1 0 0 0 1 0 0 0 1 0 0 18.4"/></components></object>\n' +
    `</resources>\n<build>\n${items.join('\n')}\n</build>\n</model>\n`
  return zip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n',
    '3D/3dmodel.model': model,
  })
}

// a ZIP, each part deflated, with its CRC - as a slicer writes one
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
function zip(files) {
  const local = [], central = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8'), data = deflateRawSync(raw, { level: 9 }), n = Buffer.from(name, 'utf8'), crc = crc32(raw)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8)
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(n.length, 26)
    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(8, 10)
    dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(raw.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(offset, 42)
    local.push(head, n, data)
    central.push(dir, n)
    offset += 30 + n.length + data.length
  }
  const size = central.reduce((s, b) => s + b.length, 0), count = Object.keys(files).length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, ...central, end])
}

// ---- OBJ: a desk lamp, centimetres, Y up, a part an object, its materials in lamp.mtl. The turned
// parts are written with their normals (v//vn), the jointed arm without, for the loader to work out

function lamp() {
  const lines = ['# A desk lamp - written for phoria2 by scripts/model-samples.mjs', 'mtllib lamp.mtl']
  let vBase = 1, nBase = 1
  /** a part: its geometry's triangles moved by `at` (rotation about z by `turn`, then a shift) */
  const part = (name, material, geometry, { turn = 0, shift = [0, 0, 0], normals = true } = {}) => {
    const c = Math.cos(turn), s = Math.sin(turn)
    const rot = ([x, y, z]) => [x * c - y * s, x * s + y * c, z]
    const p = geometry.positions, n = geometry.normals, idx = geometry.indices
    lines.push(`o ${name}`, `usemtl ${material}`)
    for (let i = 0; i < p.length; i += 3) {
      const q = rot([p[i], p[i + 1], p[i + 2]])
      lines.push(`v ${r4(q[0] + shift[0])} ${r4(q[1] + shift[1])} ${r4(q[2] + shift[2])}`)
    }
    if (normals) for (let i = 0; i < n.length; i += 3) lines.push(`vn ${rot([n[i], n[i + 1], n[i + 2]]).map(r4).join(' ')}`)
    for (let i = 0; i < idx.length; i += 3) {
      const f = [0, 1, 2].map((k) => (normals ? `${idx[i + k] + vBase}//${idx[i + k] + nBase}` : `${idx[i + k] + vBase}`))
      lines.push(`f ${f.join(' ')}`)
    }
    vBase += p.length / 3
    if (normals) nBase += n.length / 3
  }
  const base = lathe({ points: [[0, 0], [9, 0], [9, 1.2], [8.4, 2], [3, 2.6], [1.6, 3.4], [0, 3.4]], segments: 64 })
  part('Base', 'steel', base)
  // the arm: two rods and their knuckles. A turn by a about z takes the rod's up (0, 1) to
  // (-sin a, cos a): the lower rod leans back over the base, the upper one reaches forward
  const rod = cylinder({ radius: 0.6, height: 20, segments: 16 })
  const knuckle = sphere({ radius: 1.2, segments: 24 })
  const along = (from, a, d) => [from[0] - Math.sin(a) * d, from[1] + Math.cos(a) * d, 0]
  const shoulder = [0, 3.4, 0], lower = -0.3, upper = 1.1
  const elbow = along(shoulder, lower, 20), head = along(elbow, upper, 20)
  part('Shoulder', 'black', knuckle, { shift: shoulder })
  part('Lower arm', 'black', rod, { turn: lower, shift: along(shoulder, lower, 10), normals: false })
  part('Elbow', 'black', knuckle, { shift: elbow })
  part('Upper arm', 'black', rod, { turn: upper, shift: along(elbow, upper, 10), normals: false })
  // the shade, hung from the end of the arm, its mouth tipped down and forward
  const shade = lathe({ points: [[7, -9], [6.8, -8.6], [2.4, -1.2], [1.6, 0], [1.6, 1.4], [0, 1.6]], segments: 64 })
  const tip = -0.7
  part('Shade', 'red', shade, { turn: tip, shift: head })
  const inside = lathe({ points: [[0, 1.4], [1.5, 1.3], [2.3, -1.2], [6.7, -8.6]], segments: 64 })
  part('Shade inside', 'white', inside, { turn: tip, shift: head })
  part('Bulb', 'bulb', sphere({ radius: 2.2, segments: 32 }), { shift: along(head, tip, -3.2) })
  return lines.join('\n') + '\n'
}

const MTL = `# The desk lamp's materials - Pr and Pm are the PBR extension's roughness and metalness
newmtl steel
Kd 0.78 0.79 0.81
Pm 1
Pr 0.32

newmtl black
Kd 0.05 0.05 0.06
Ns 60

newmtl red
Kd 0.72 0.08 0.06
Ns 700

newmtl white
Kd 0.92 0.92 0.9
Ns 10

newmtl bulb
Kd 1 0.95 0.85
Ke 1 0.86 0.62
`

writeFileSync(new URL('bracket.stl', OUT), binarySTL(bracket(), 'Angle bracket - phoria2 sample, millimetres, Z up'))
writeFileSync(new URL('chess.3mf', OUT), chess())
writeFileSync(new URL('lamp.obj', OUT), lamp())
writeFileSync(new URL('lamp.mtl', OUT), MTL)
console.log('wrote bracket.stl, chess.3mf, lamp.obj and lamp.mtl to public/models')
