// Gaussian splat files read to SplatData: .splat, the training's .ply and SPZ (v2 and v3 gzipped, v4
// zstd) - each file written here as its own writer writes it - then turned the scene's way up.
import { describe, expect, it, vi } from 'vitest'
import { zstdCompressSync } from 'node:zlib'
import { decode, formatOfUrl, keepMost, sniff, splatSettings } from '../src/splat/decode.js'
import { SH_C0, orient, splatData } from '../src/splat/data.js'

const OWNER = 'parseSplats'
const round = (a, d = 3) => Array.from(a, (x) => +x.toFixed(d) + 0)

// three splats: a centre, radii, a turn (x, y, z, w), an opacity, a colour - and degree-1 harmonics
const SPLATS = [
  { p: [0.5, -1.25, 2], s: [0.1, 0.02, 0.3], q: [0, 0, 0, 1], o: 0.9, c: [0.8, 0.2, 0.1], sh: [[0.1, 0.2, 0.3], [-0.4, 0.5, -0.1], [0.25, 0, -0.25]] },
  { p: [-3, 0.75, -0.5], s: [0.05, 0.05, 0.05], q: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], o: 0.25, c: [0.1, 0.6, 0.9], sh: [[0, 0, 0], [0.3, -0.3, 0.3], [-0.5, 0.5, 0]] },
  { p: [1, 2, 3], s: [0.4, 0.2, 0.1], q: [0.1825742, 0.3651484, 0.5477226, 0.7302967], o: 0.5, c: [0.5, 0.5, 0.5], sh: [[0.2, -0.2, 0.2], [0, 0.1, 0], [0.4, 0.4, -0.4]] },
]
const sigmoidInverse = (x) => Math.log(x / (1 - x))
const dc = (c) => (c - 0.5) / SH_C0

function dotSplat(list = SPLATS) {
  const bytes = new Uint8Array(list.length * 32), v = new DataView(bytes.buffer)
  list.forEach((s, i) => {
    const o = i * 32
    s.p.forEach((x, k) => v.setFloat32(o + k * 4, x, true))
    s.s.forEach((x, k) => v.setFloat32(o + 12 + k * 4, x, true))
    s.c.forEach((x, k) => { bytes[o + 24 + k] = Math.round(x * 255) })
    bytes[o + 27] = Math.round(s.o * 255)
    const [x, y, z, w] = s.q
    ;[w, x, y, z].forEach((c, k) => { bytes[o + 28 + k] = Math.max(0, Math.min(255, Math.round(c * 128 + 128))) })
  })
  return bytes
}

/** The training's .ply: f_rest channel by channel. */
function splatPLY(list = SPLATS, { degree = 1, little = true } = {}) {
  const k = [0, 3, 8, 15][degree]
  const names = ['x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2', ...Array.from({ length: k * 3 }, (_, i) => `f_rest_${i}`), 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']
  const head = `ply\nformat binary_${little ? 'little' : 'big'}_endian 1.0\nelement vertex ${list.length}\n${names.map((n) => `property float ${n}`).join('\n')}\nend_header\n`
  const h = new TextEncoder().encode(head)
  const bytes = new Uint8Array(h.length + list.length * names.length * 4), v = new DataView(bytes.buffer)
  bytes.set(h)
  list.forEach((s, i) => {
    const rest = []
    for (let ch = 0; ch < 3; ch++) for (let c = 0; c < k; c++) rest.push(s.sh[c]?.[ch] ?? 0)
    const values = [...s.p, 0, 0, 0, ...s.c.map(dc), ...rest, sigmoidInverse(s.o), ...s.s.map(Math.log), s.q[3], s.q[0], s.q[1], s.q[2]]
    values.forEach((x, j) => v.setFloat32(h.length + (i * names.length + j) * 4, x, little))
  })
  return bytes
}

/** SPZ's blocks, as Niantic's packer writes them: positions, alphas, colours, scales, rotations, harmonics. */
function spzBlocks(list, { version, bits = 12, degree = 1 }) {
  const n = list.length, k = [0, 3, 8, 15][degree]
  const pos = new Uint8Array(n * 9), alpha = new Uint8Array(n), color = new Uint8Array(n * 3), scale = new Uint8Array(n * 3)
  const rot = new Uint8Array(n * (version >= 3 ? 4 : 3)), sh = new Uint8Array(n * k * 3)
  const u8 = (x) => Math.max(0, Math.min(255, Math.round(x)))
  list.forEach((s, i) => {
    s.p.forEach((x, a) => {
      const f = Math.round(x * (1 << bits)) & 0xffffff
      pos[(i * 3 + a) * 3] = f & 255
      pos[(i * 3 + a) * 3 + 1] = (f >> 8) & 255
      pos[(i * 3 + a) * 3 + 2] = (f >> 16) & 255
    })
    alpha[i] = u8(s.o * 255)
    s.c.forEach((c, a) => { color[i * 3 + a] = u8(dc(c) * 0.15 * 255 + 127.5) })
    s.s.forEach((x, a) => { scale[i * 3 + a] = u8((Math.log(x) + 10) * 16) })
    let q = [...s.q]
    if (version >= 3) {
      let largest = 0
      for (let c = 1; c < 4; c++) if (Math.abs(q[c]) > Math.abs(q[largest])) largest = c
      if (q[largest] < 0) q = q.map((x) => -x)
      let comp = largest
      for (let c = 0; c < 4; c++) {
        if (c === largest) continue
        comp = (comp << 10) | ((q[c] < 0 ? 1 : 0) << 9) | Math.round((511 * Math.abs(q[c])) / Math.SQRT1_2)
      }
      comp >>>= 0
      for (let b = 0; b < 4; b++) rot[i * 4 + b] = (comp >>> (b * 8)) & 255
    } else {
      if (q[3] < 0) q = q.map((x) => -x)
      for (let a = 0; a < 3; a++) rot[i * 3 + a] = u8(q[a] * 127.5 + 127.5)
    }
    for (let c = 0; c < k; c++) for (let ch = 0; ch < 3; ch++) sh[(i * k + c) * 3 + ch] = u8(Math.round(s.sh[c][ch] * 128) + 128)
  })
  return [pos, alpha, color, scale, rot, ...(degree ? [sh] : [])]
}

async function spzLegacy(list = SPLATS, { version = 3, degree = 1, antialiased = false } = {}) {
  const blocks = spzBlocks(list, { version, degree })
  const head = new Uint8Array(16), v = new DataView(head.buffer)
  v.setUint32(0, 0x5053474e, true)
  v.setUint32(4, version, true)
  v.setUint32(8, list.length, true)
  head[12] = degree
  head[13] = 12
  head[14] = antialiased ? 1 : 0
  const raw = new Blob([head, ...blocks])
  return new Uint8Array(await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
}

function spzV4(list = SPLATS, { degree = 1 } = {}) {
  const blocks = spzBlocks(list, { version: 4, degree }).map((b) => new Uint8Array(zstdCompressSync(b)))
  const toc = 32, head = new Uint8Array(32 + blocks.length * 16), v = new DataView(head.buffer)
  v.setUint32(0, 0x5053474e, true)
  v.setUint32(4, 4, true)
  v.setUint32(8, list.length, true)
  head[12] = degree
  head[13] = 12
  head[15] = blocks.length
  v.setUint32(16, toc, true)
  blocks.forEach((b, i) => {
    v.setBigUint64(toc + i * 16, BigInt(b.length), true)
    v.setBigUint64(toc + i * 16 + 8, 0n, true)
  })
  const out = new Uint8Array(head.length + blocks.reduce((s, b) => s + b.length, 0))
  out.set(head)
  let at = head.length
  for (const b of blocks) { out.set(b, at); at += b.length }
  return out
}

const read = (bytes, format, options = {}) => decode(bytes, format, splatSettings(OWNER, options), OWNER)

/** Expect the data to hold SPLATS, within the format's quantisation, as the file's own axes have them. */
function expectSplats(d, { pos = 4, size = 2, turn = 2, colour = 2, sh = null } = {}) {
  expect(d.count).toBe(SPLATS.length)
  SPLATS.forEach((s, i) => {
    s.p.forEach((x, a) => expect(d.positions[i * 3 + a]).toBeCloseTo(x, pos))
    s.s.forEach((x, a) => expect(d.scales[i * 3 + a] / x).toBeCloseTo(1, size - 1))
    // a turn and its negation are the same turn
    const q = Array.from(d.rotations.subarray(i * 4, i * 4 + 4)), sign = Math.sign(q.reduce((t, x, c) => t + x * s.q[c], 0)) || 1
    q.forEach((x, c) => expect(x * sign).toBeCloseTo(s.q[c], turn))
    expect(d.opacities[i]).toBeCloseTo(s.o, 2)
    s.c.forEach((x, a) => expect(d.colors[i * 3 + a]).toBeCloseTo(x, colour))
    // kept a byte each: (b - 128) / 128, to within half a step
    if (sh) s.sh.forEach((c, k) => c.forEach((x, ch) => expect(Math.abs((d.sh[(i * 3 + k) * 3 + ch] - 128) / 128 - x)).toBeLessThanOrEqual(0.5 / 128 + 1e-6)))
  })
}

describe('splat formats', () => {
  it('reads .splat', async () => {
    expectSplats(await read(dotSplat(), 'splat', { up: 'y' }), { size: 5, turn: 1 })
  })

  it("reads the training's .ply, either byte order, with its harmonics regrouped a coefficient's r, g, b together", async () => {
    for (const little of [true, false]) {
      const d = await read(splatPLY(SPLATS, { little }), 'ply', { up: 'y', shDegree: 3 })
      expect(d.shDegree).toBe(1)
      expectSplats(d, { size: 5, turn: 5, colour: 5, sh: 5 })
    }
    // all a file has by default (up to 3); none when shDegree is 0
    expect((await read(splatPLY(), 'ply', { up: 'y' })).shDegree).toBe(1)
    expect((await read(splatPLY(), 'ply', { up: 'y', shDegree: 0 })).sh).toBeNull()
  })

  it('reads a .ply the same however its floats are reached: in place, a chunk copied at a time, or a value at a time', async () => {
    // more splats than a chunk, so a copied file's are read across the join
    const many = Array.from({ length: 20000 }, (_, i) => ({ ...SPLATS[i % SPLATS.length], p: [i, -i / 2, i % 7] }))
    const file = splatPLY(many)
    // the same file from each byte of a buffer: its floats on a 4-byte boundary in one, off it in three
    const shifted = [1, 2, 3].map((k) => {
      const b = new Uint8Array(file.length + k)
      b.set(file, k)
      return b.subarray(k)
    })
    // and the other byte order, which is read a value at a time
    const [first, ...rest] = await Promise.all([file, ...shifted, splatPLY(many, { little: false })].map((b) => read(b, 'ply', { up: 'y' })))
    expect(first.count).toBe(20000)
    expect(Array.from(first.positions.subarray(19999 * 3))).toEqual([19999, -9999.5, 0])
    // compared a value at a time, by bits: toEqual on arrays this long takes seconds
    const differs = (/** @type {ArrayLike<number>} */ x, /** @type {ArrayLike<number>} */ y) => {
      if (x.length !== y.length) return `${x.length} long, not ${y.length}`
      for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) return `at ${i}: ${x[i]}, not ${y[i]}`
      return null
    }
    for (const [n, d] of rest.entries()) {
      for (const key of ['positions', 'scales', 'rotations', 'opacities', 'colors', 'sh']) expect(differs(d[key], first[key]), `file ${n + 1}'s ${key}`).toBeNull()
    }
  })

  it('reads SPZ - v2 and v3 gzipped, v4 in zstd streams - with its antialiasing flag', async () => {
    for (const version of [2, 3]) expectSplats(await read(await spzLegacy(SPLATS, { version }), 'spz', { shDegree: 1 }), { sh: 1 })
    expectSplats(await read(spzV4(), 'spz', { shDegree: 1 }), { sh: 1 })
    expect((await read(await spzLegacy(SPLATS, { antialiased: true }), 'spz')).antialiased).toBe(true)
    expect((await read(spzV4(), 'spz')).antialiased).toBe(false)
  })

  it('tells the formats apart by name or by their first bytes', async () => {
    expect(formatOfUrl('scans/shoe.SPZ?v=2')).toBe('spz')
    expect(formatOfUrl('a/b.splat#x')).toBe('splat')
    expect(formatOfUrl('api/7')).toBeNull()
    expect(sniff(splatPLY())).toBe('ply')
    expect(sniff(await spzLegacy())).toBe('spz')
    expect(sniff(spzV4())).toBe('spz')
    expect(sniff(dotSplat())).toBe('splat')
  })

  it('says what is wrong with a file', async () => {
    await expect(read(dotSplat().subarray(0, 40), 'splat')).rejects.toThrow(/32 bytes a splat - this one is 40 bytes/)
    const ply = splatPLY()
    await expect(read(ply.subarray(0, ply.length - 20), 'ply')).rejects.toThrow(/says it has 3 splats but has room for 2 - is it cut short/)
    await expect(read(new TextEncoder().encode('ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n'), 'ply')).rejects.toThrow(/no 'y'/)
    const gz = await spzLegacy()
    await expect(read(gz.subarray(0, gz.length - 12), 'spz')).rejects.toThrow(/cut short/)
    await expect(read(new Uint8Array(40), 'spz')).rejects.toThrow(/isn't an .spz file/)
  })

  it('checks its options, and says what a wrong one is for', () => {
    expect(() => splatSettings(OWNER, { upAxis: 'z' })).toThrow(/use up: 'y', '-y' or 'z'/)
    expect(() => splatSettings(OWNER, { up: 'x' })).toThrow(/up/)
    expect(() => splatSettings(OWNER, { shDegree: 4 })).toThrow(/shDegree/)
    expect(() => splatSettings(OWNER, { shDegree: 1.5 })).toThrow(/whole number/)
    expect(() => splatSettings(OWNER, { normals: 'smooth' })).toThrow(/splats have no normals/)
  })
})

describe('splats that aren\'t numbers', () => {
  it('are left out, said once - training leaves a few in some files', async () => {
    const file = dotSplat([SPLATS[0], { ...SPLATS[1], p: [NaN, 0, 0] }, { ...SPLATS[2], s: [Infinity, 1, 1] }, SPLATS[2]])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const d = await read(file, 'splat', { up: 'y' })
    expect(d.count).toBe(2)
    expect(round(d.positions)).toEqual([0.5, -1.25, 2, 1, 2, 3])
    expect(warn.mock.calls.flat().join()).toMatch(/2 of its 4 splats aren't numbers \(NaN or infinite\) - left out/)
    warn.mockRestore()
  })

  it('fail a file that has no others', async () => {
    await expect(read(dotSplat([{ ...SPLATS[0], p: [NaN, NaN, NaN] }]), 'splat')).rejects.toThrow(/none of its 1 splats has numbers for its centre, size and colour/)
  })
})

describe('maxSplats: a capture cut to a budget', () => {
  /** n splats at x = 0, 1, ..., each its opacity and radii as given, with degree-1 harmonics marking which it is. */
  const capture = (splats) => {
    const d = splatData(splats.length, 1)
    splats.forEach(({ o, s }, i) => {
      d.positions[i * 3] = i
      d.scales.set(s, i * 3)
      d.rotations[i * 4 + 3] = 1
      d.opacities[i] = o
      d.colors.set([i / 10, 0, 0], i * 3)
      d.sh.fill(i, i * 9, i * 9 + 9)
    })
    d.antialiased = true
    return d
  }

  it('keeps those that show most - opaque, broad - in the order they came, with all that is theirs', () => {
    const d = capture([
      { o: 0.9, s: [1, 1, 0.01] }, // 0: solid and broad, if thin - kept
      { o: 0.02, s: [1, 1, 1] }, // 1: big but nearly clear - goes
      { o: 1, s: [0.01, 0.01, 0.01] }, // 2: solid but a speck - goes
      { o: 0.5, s: [0.5, 2, 0.1] }, // 3: kept
      { o: 0.3, s: [0.4, 0.4, 0.4] }, // 4: kept
    ])
    const kept = keepMost(d, 3)
    expect(kept.count).toBe(3)
    expect(Array.from(kept.positions.filter((_, k) => k % 3 === 0))).toEqual([0, 3, 4])
    expect(round(kept.opacities)).toEqual([0.9, 0.5, 0.3])
    expect(round(kept.scales.subarray(3, 6))).toEqual([0.5, 2, 0.1])
    expect(round(kept.colors.filter((_, k) => k % 3 === 0))).toEqual([0, 0.3, 0.4])
    expect(Array.from(kept.sh.filter((_, k) => k % 9 === 0))).toEqual([0, 3, 4])
    expect(kept.shDegree).toBe(1)
    expect(kept.antialiased).toBe(true)
  })

  it('keeps exactly as many as asked when some score alike - the first of them', () => {
    const d = capture(Array.from({ length: 6 }, () => ({ o: 0.5, s: [1, 1, 1] })))
    const kept = keepMost(d, 4)
    expect(Array.from(kept.positions.filter((_, k) => k % 3 === 0))).toEqual([0, 1, 2, 3])
  })

  it('is applied as a file is read - every splat kept when it has no more than that', async () => {
    const bytes = await spzLegacy(SPLATS, { version: 3 })
    expect((await read(bytes, 'spz', { maxSplats: 2 })).count).toBe(2)
    expect((await read(bytes, 'spz', { maxSplats: 3 })).count).toBe(3)
    expect((await read(bytes, 'spz')).count).toBe(3)
    for (const bad of [0, 1.5, -1, '2', Infinity]) expect(() => splatSettings(OWNER, { maxSplats: bad })).toThrow(/'maxSplats' is a whole number of splats/)
  })
})

describe('turning a capture the scene’s way up', () => {
  /** A splat's longest axis in the world: its turn applied to x. */
  const axisX = (q) => {
    const [x, y, z, w] = q
    return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)]
  }
  const one = (p, q) => {
    const d = splatData(1, 1)
    d.positions.set(p)
    d.rotations.set(q)
    d.scales.set([0.5, 1, 2])
    // 0.125, 0.25, 0.375 as bytes
    d.sh.set([144, 144, 144, 160, 160, 160, 176, 176, 176])
    return d
  }
  const q = [0.1825742, 0.3651484, 0.5477226, 0.7302967]

  it("'-y' (training files): half round x - y and z negated, splat turns and odd harmonics with them", () => {
    const d = one([1, 2, 3], q)
    const before = axisX(q)
    orient(d, '-y', 1)
    expect(round(d.positions)).toEqual([1, -2, -3])
    expect(round(axisX(d.rotations))).toEqual(round([before[0], -before[1], -before[2]]))
    // degree 1 is y, z, x: the y and z ones negate
    expect(Array.from(d.sh)).toEqual([112, 112, 112, 96, 96, 96, 176, 176, 176])
    // -1 negates to the top byte, 0.992
    const e = one([0, 0, 0], q)
    e.sh.fill(0)
    orient(e, '-y', 1)
    expect(e.sh[0]).toBe(255)
  })

  it("'z': a quarter round x, (x, y, z) to (x, z, -y) - turns too; harmonics let go for now", () => {
    const d = one([1, 2, 3], q)
    const before = axisX(q)
    expect(orient(d, 'z', 2)).toBe(true)
    expect(round(d.positions)).toEqual([2, 6, -4])
    expect(round(axisX(d.rotations))).toEqual(round([before[0], before[2], -before[1]]))
    expect(d.sh).toBeNull()
    // the radii scaled with it, along the splat's own axes
    expect(round(d.scales)).toEqual([1, 2, 4])
  })

  it('reads .ply and .splat y down by default, SPZ as it is', async () => {
    expect(round((await read(dotSplat(), 'splat')).positions.subarray(0, 3))).toEqual([0.5, 1.25, -2])
    expect(round((await read(splatPLY(), 'ply')).positions.subarray(0, 3))).toEqual([0.5, 1.25, -2])
    expect(round((await read(spzV4(), 'spz')).positions.subarray(0, 3))).toEqual([0.5, -1.25, 2])
  })
})
