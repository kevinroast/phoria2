// SOG (src/splat/sog.js): splats packed as SOG v2 and v3 pack them - into lossless WebP images in a
// ZIP, or beside a meta.json - and read back.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { read } from '../src/splat/sog.js'
import { decode, fetchSplats, formatOfUrl, nameOfUrl, sniff, splatSettings } from '../src/splat/decode.js'
import { SH_C0, shByte } from '../src/splat/data.js'
import { Splats } from '../src/splat/index.js'
import { loadModel, parseModel } from '../src/models/index.js'
import { webp, zip } from './files.js'

const OWNER = 'loadSplats'
afterEach(() => vi.restoreAllMocks())

// three splats: a centre, radii, a turn (x, y, z, w), an opacity, a colour, and degree-1 harmonics
const SPLATS = [
  { p: [0.5, -1.25, 2], s: [0.1, 0.02, 0.3], q: [0, 0, 0, 1], o: 0.9, c: [0.8, 0.2, 0.1], sh: [[0.1, 0.2, 0.3], [-0.4, 0.5, -0.1], [0.25, 0, -0.25]] },
  { p: [-3, 0.75, -0.5], s: [0.05, 0.05, 0.05], q: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], o: 0.25, c: [0.1, 0.6, 0.9], sh: [[0, 0, 0], [0.3, -0.3, 0.3], [-0.5, 0.5, 0]] },
  { p: [1, 2, 3], s: [0.4, 0.2, 0.1], q: [0.1825742, 0.3651484, 0.5477226, 0.7302967], o: 0.5, c: [0.5, 0.5, 0.5], sh: [[0.2, -0.2, 0.2], [0, 0.1, 0], [0.4, 0.4, -0.4]] },
]
const COEFFICIENTS = [0, 3, 8, 15, 24]
/** 256 evenly spaced values from lo to hi, and the index nearest a value. */
const book = (lo, hi) => Array.from({ length: 256 }, (_, i) => lo + ((hi - lo) * i) / 255)
const nearest = (b, v) => b.reduce((best, x, i) => (Math.abs(x - v) < Math.abs(b[best] - v) ? i : best), 0)

/**
 * The SOG files for these splats: { 'meta.json': text, '<image>.webp': bytes }, as `version` packs them,
 * with `bands` of harmonics (the first band SPLATS' own, the rest zero), images 2 x 2.
 */
function sogFiles({ version = 2, bands = 1, model } = {}) {
  const n = SPLATS.length, W = 2, H = 2
  const image = (f) => {
    const px = new Uint8Array(W * H * 4).fill(255)
    SPLATS.forEach((s, i) => px.set(f(s, i), i * 4))
    return webp(W, H, px)
  }
  const unlog = (v) => Math.sign(v) * Math.log(1 + Math.abs(v))
  const mins = [0, 1, 2].map((a) => Math.min(...SPLATS.map((s) => unlog(s.p[a]))))
  const maxs = [0, 1, 2].map((a) => Math.max(...SPLATS.map((s) => unlog(s.p[a]))))
  const q16 = (s, a) => Math.round(((unlog(s.p[a]) - mins[a]) / (maxs[a] - mins[a])) * 65535)
  const scaleBook = book(-6, 0), colourBook = book(-2, 2), shBook = book(-1, 1).map((_, i) => (i - 128) / 128)
  const files = {
    'means_l.webp': image((s) => [0, 1, 2].map((a) => q16(s, a) & 255)),
    'means_u.webp': image((s) => [0, 1, 2].map((a) => q16(s, a) >> 8)),
    'scales.webp': image((s) => s.s.map((r) => nearest(scaleBook, Math.log(r)))),
    'sh0.webp': image((s) => [...s.c.map((c) => nearest(colourBook, (c - 0.5) / SH_C0)), version === 3 ? Math.round(Math.sqrt(s.o) * 204) : Math.round(s.o * 255)]),
    'quats.webp': image((s) => (version === 3 ? rotationVector(s.q) : smallestThree(s.q))),
  }
  const meta = {
    version,
    count: n,
    ...(model ? { model } : {}),
    means: { mins, maxs, files: ['means_l.webp', 'means_u.webp'] },
    scales: { codebook: scaleBook, files: ['scales.webp'] },
    quats: { files: ['quats.webp'] },
    sh0: { codebook: colourBook, files: ['sh0.webp'] },
  }
  if (bands) {
    // a palette entry a splat: 64 entries a row, each its coefficients side by side
    const own = COEFFICIENTS[bands], palette = new Uint8Array(64 * own * 4).fill(255)
    SPLATS.forEach((s, i) => {
      for (let c = 0; c < own; c++) palette.set(c < 3 ? s.sh[c].map(shByte) : [128, 128, 128], (i * own + c) * 4)
    })
    files['shN_centroids.webp'] = webp(64 * own, 1, palette)
    files['shN_labels.webp'] = image((s, i) => [i, 0, 0])
    meta.shN = { codebook: shBook, files: ['shN_centroids.webp', 'shN_labels.webp'], ...(version === 3 ? { count: n, bands } : {}) }
  }
  files['meta.json'] = JSON.stringify(meta)
  return files
}

/** v3's turn: the rotation vector, its length the turn over a half turn, a byte an axis. */
function rotationVector([x, y, z, w]) {
  const half = Math.acos(Math.min(1, w)), k = half > 0 ? half / (Math.PI / 2) / Math.sin(half) : 0
  return [x, y, z].map((v) => Math.round(v * k * 127 + 128))
}

/** v2's turn: the three smallest of w, x, y, z as bytes, and which was left out (252 + its place). */
function smallestThree([x, y, z, w]) {
  let q = [w, x, y, z]
  const largest = q.reduce((best, v, i) => (Math.abs(v) > Math.abs(q[best]) ? i : best), 0)
  if (q[largest] < 0) q = q.map((v) => -v)
  return [...q.filter((_, i) => i !== largest).map((v) => Math.round((v / Math.SQRT2 + 0.5) * 255)), 252 + largest]
}

/** Expect SPLATS back, within what SOG keeps, in the file's own axes. */
function expectSplats(d, { degree }) {
  expect(d.count).toBe(SPLATS.length)
  expect(d.shDegree).toBe(degree)
  SPLATS.forEach((s, i) => {
    for (let a = 0; a < 3; a++) {
      expect(d.positions[i * 3 + a]).toBeCloseTo(s.p[a], 3)
      expect(d.scales[i * 3 + a] / s.s[a]).toBeCloseTo(1, 1)
      expect(d.colors[i * 3 + a]).toBeCloseTo(s.c[a], 2)
    }
    expect(d.opacities[i]).toBeCloseTo(s.o, 2)
    const q = Array.from(d.rotations.subarray(i * 4, i * 4 + 4))
    const sign = Math.sign(q[3] * s.q[3] + q[0] * s.q[0] + q[1] * s.q[1] + q[2] * s.q[2]) || 1
    q.forEach((v, k) => expect(v * sign).toBeCloseTo(s.q[k], 1))
    if (degree) {
      const k = (degree + 1) ** 2 - 1
      const own = Array.from(d.sh.subarray(i * k * 3, (i + 1) * k * 3))
      expect(own.slice(0, 9)).toEqual(s.sh.flat().map(shByte))
      expect(own.slice(9).every((b) => b === 128)).toBe(true)
    }
  })
}

const bundle = (options) => zip(sogFiles(options))

describe('SOG', () => {
  it('reads a v2 .sog: centres in two images, radii and colours from tables, the smallest three of a turn, a harmonics palette', async () => {
    expectSplats(await read(await bundle(), OWNER, 3, null), { degree: 1 })
  })

  it('reads v3: the turn as a rotation vector, opacity squared from 204, 24-bit labels - a fourth band left off', async () => {
    const d = await read(await bundle({ version: 3, bands: 4, model: 'antialiased' }), OWNER, 3, null)
    expectSplats(d, { degree: 3 })
    expect(d.antialiased).toBe(true)
  })

  it('keeps as many bands as asked, and none without decoding the palette', async () => {
    expect((await read(await bundle({ version: 3, bands: 3 }), OWNER, 1, null)).shDegree).toBe(1)
    const files = sogFiles()
    delete files['shN_centroids.webp']
    expect((await read(await zip(files), OWNER, 0, null)).sh).toBeNull()
  })

  it('reads an unbundled capture: its meta.json, and the images beside it', async () => {
    const files = sogFiles({ version: 3 })
    const beside = vi.fn(async (name) => files[name])
    expectSplats(await read(new TextEncoder().encode(files['meta.json']), OWNER, 3, beside), { degree: 1 })
    expect(beside).toHaveBeenCalledWith('means_l.webp')
    await expect(read(new TextEncoder().encode(files['meta.json']), 'parseSplats', 3, null)).rejects.toThrow(/an unbundled SOG's meta.json - its images are files beside it, so it loads from its url, not from its bytes/)
  })

  it('fetches an unbundled capture’s images from beside its meta.json, named for its folder', async () => {
    const files = sogFiles()
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => new Response(files[String(url).split('/').pop()]))
    const d = await fetchSplats('https://example.test/captures/logo/meta.json', splatSettings(OWNER, {}), OWNER)
    expect(d.count).toBe(3)
    expect(fetch).toHaveBeenCalledWith('https://example.test/captures/logo/sh0.webp')
    expect(nameOfUrl('https://example.test/captures/logo/meta.json')).toBe('logo')
  })

  it('is told by its name or its first bytes, and stood y up as a training .ply is', async () => {
    expect(formatOfUrl('scans/skull.SOG?v=2')).toBe('sog')
    expect(formatOfUrl('scans/logo/meta.json')).toBe('sog')
    expect(formatOfUrl('scans/meta.jsonx')).toBeNull()
    const bytes = await bundle()
    expect(sniff(bytes)).toBe('sog')
    const d = await decode(bytes, sniff(bytes), splatSettings(OWNER, {}), OWNER)
    expect(d.positions[1]).toBeCloseTo(1.25, 3) // y down in the file
    expect(d.positions[2]).toBeCloseTo(-2, 3)
  })

  it('comes from loadModel and parseModel as a Model holding it', async () => {
    const bytes = await bundle()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(bytes))
    const model = await loadModel('scans/skull.sog')
    expect(model.name).toBe('skull')
    expect(model.children[0]).toBeInstanceOf(Splats)
    expect((await parseModel(bytes, { format: 'sog' })).children[0].count).toBe(3)
  })

  it('comes from loadModel unbundled too: its meta.json by url, its images fetched from beside it', async () => {
    const files = sogFiles({ version: 3 })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => new Response(files[String(url).split('/').pop()]))
    const model = await loadModel('https://example.test/captures/logo/meta.json')
    expect(model.name).toBe('logo')
    expect(model.children[0].count).toBe(3)
    expect(model.children[0].src).toBe('https://example.test/captures/logo/meta.json')
    await expect(parseModel(files['meta.json'], { format: 'sog' })).rejects.toThrow(/it loads from its url, not from its bytes/)
  })

  it('says what is wrong with a file', async () => {
    const withMeta = async (change) => {
      const files = sogFiles()
      const meta = JSON.parse(files['meta.json'])
      change(meta, files)
      files['meta.json'] = JSON.stringify(meta)
      return zip(files)
    }
    await expect(read(await withMeta((m) => delete m.version), OWNER, 3, null)).rejects.toThrow(/no version - an early SOG; re-save it/)
    await expect(read(await withMeta((m) => (m.version = 4)), OWNER, 3, null)).rejects.toThrow(/SOG version 4 - versions 2 and 3 are read/)
    await expect(read(await withMeta((m) => (m.model = '2dgs')), OWNER, 3, null)).rejects.toThrow(/2DGS/)
    await expect(read(await withMeta((m) => (m.count = 5)), OWNER, 3, null)).rejects.toThrow(/'means_l.webp' is 2 x 2 - too small for 5 splats/)
    await expect(read(await withMeta((m) => delete m.scales.codebook), OWNER, 3, null)).rejects.toThrow(/its meta.json's 'scales' is missing, or lacks its file or its table of 256 values - the SOG is damaged/)
    await expect(read(await withMeta((m) => delete m.quats), OWNER, 3, null)).rejects.toThrow(/its meta.json's 'quats' is missing/)
    await expect(read(await withMeta((m) => m.means.files.pop()), OWNER, 3, null)).rejects.toThrow(/'means' is missing, or lacks its 2 files/)
    await expect(read(await withMeta((m) => delete m.means.mins), OWNER, 3, null)).rejects.toThrow(/'means' has no range/)
    await expect(read(await withMeta((m, f) => delete f['quats.webp']), OWNER, 3, null)).rejects.toThrow(/the .sog has no 'quats.webp' in it/)
    await expect(read(await withMeta((m, f) => (f['quats.webp'] = webp(2, 2, new Uint8Array(16)))), OWNER, 3, null)).rejects.toThrow(/a splat's turn is marked 0 - the SOG is damaged/)
    await expect(read(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]), OWNER, 3, null)).rejects.toThrow(/this isn't a .sog file - it isn't a ZIP archive/)
  })
})
