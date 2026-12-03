// node scripts/bench-live-charts.mjs: what live charts cost on the CPU, in Node - no GPU, no upload.
// For each chart, update() with new values (the same shape) and each frame of the tween after it;
// then a stream - a row a series each tick, the oldest dropped past a window - its ticks and the
// frames between them. Geometries made counts the mark nodes whose geometry was a new object after a
// frame: each is a GPU buffer freed and made again. With chart.append (when there is one) the stream
// uses it; otherwise update() with the window sliced by hand.
//   node scripts/bench-live-charts.mjs           every case
//   node scripts/bench-live-charts.mjs stream    only the cases whose name has 'stream'
import { Scene } from '../src/index.js'
import { chart } from '../src/charts/index.js'
import { fakePage } from '../test/fakes.js'

const page = fakePage()
const only = process.argv[2] ?? ''
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1]
const DT = 1 / 60
const T0 = Date.UTC(2026, 11, 1)

/** n rows a series for `series` series, a second apart, from `start` - values from k. */
function lineRows(series, n, k = 0, start = 0) {
  const rows = []
  for (let s = 0; s < series; s++) {
    for (let i = start; i < start + n; i++) rows.push({ t: new Date(T0 + i * 1000), series: `s${s}`, v: 50 + 30 * Math.sin(i * 0.11 + s + k) + 10 * Math.sin(i * 0.53 + k) })
  }
  return rows
}
/** A surface's grid of rows, nx by nz. */
function gridRows(nx, nz, k = 0) {
  const rows = []
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) rows.push({ x: i, z: j, y: Math.sin(i * 0.2 + k) * Math.cos(j * 0.3 + k) })
  return rows
}

/** Every mark node's geometry, to see which are new objects after a frame. */
const geometries = (c) => c.marks.map((m) => m.geometry)
const changed = (before, after) => after.filter((g, i) => g !== before[i]).length

/** update() then the tween's frames, `rounds` times: ms of each, and geometries made a frame. */
function tweened(make, next, rounds = 15) {
  const scene = new Scene()
  const c = scene.add(make())
  scene.update(DT, 0)
  const updates = [], frames = []
  let made = 0, counted = 0, t = 0
  for (let r = 0; r < rounds; r++) {
    let t0 = performance.now()
    c.update(next(r + 1))
    updates.push(performance.now() - t0)
    // the tween: 0.5 s by default, a frame at a time
    for (let f = 0; f < 30; f++) {
      const before = geometries(c)
      t0 = performance.now()
      scene.update(DT, (t += DT))
      frames.push(performance.now() - t0)
      made += changed(before, geometries(c))
      counted++
    }
  }
  c.dispose()
  return { update: median(updates.slice(3)), frame: median(frames.slice(30)), made: made / counted }
}

/**
 * A stream: `series` series, `window` rows each, a row a series each tick for `ticks` ticks, and
 * `between` frames drawn between ticks.
 */
function stream(series, window, ticks = 600, between = 6) {
  const scene = new Scene()
  let start = 0
  const c = scene.add(chart({ mark: 'line', data: lineRows(series, window), x: 't', y: 'v', color: 'series' }))
  scene.update(DT, 0)
  const appending = typeof c.append === 'function'
  const tickMs = [], frames = []
  let made = 0, counted = 0, t = 0
  for (let k = 0; k < ticks; k++) {
    start++
    let before = geometries(c)
    let t0 = performance.now()
    if (appending) c.append(lineRows(series, 1, 0, start + window - 1), { window })
    else c.update(lineRows(series, window, 0, start))
    tickMs.push(performance.now() - t0)
    made += changed(before, geometries(c))
    for (let f = 0; f < between; f++) {
      before = geometries(c)
      t0 = performance.now()
      scene.update(DT, (t += DT))
      frames.push(performance.now() - t0)
      made += changed(before, geometries(c))
    }
    counted++
  }
  c.dispose()
  return { update: median(tickMs.slice(50)), frame: median(frames.slice(300)), made: made / counted, via: appending ? 'append' : 'update' }
}

const CASES = {
  'line, 3 series x 60': () => tweened(() => chart({ mark: 'line', data: lineRows(3, 60), x: 't', y: 'v', color: 'series' }), (k) => lineRows(3, 60, k)),
  'line, 3 series x 500': () => tweened(() => chart({ mark: 'line', data: lineRows(3, 500), x: 't', y: 'v', color: 'series' }), (k) => lineRows(3, 500, k)),
  'line, 3 series x 2,000': () => tweened(() => chart({ mark: 'line', data: lineRows(3, 2000), x: 't', y: 'v', color: 'series' }), (k) => lineRows(3, 2000, k), 8),
  'area, 3 series x 500': () => tweened(() => chart({ mark: 'area', data: lineRows(3, 500), x: 't', y: 'v', color: 'series' }), (k) => lineRows(3, 500, k)),
  'surface 48 x 24': () => tweened(() => chart({ mark: 'surface', data: gridRows(48, 24), x: 'x', z: 'z', y: 'y' }), (k) => gridRows(48, 24, k)),
  'surface 120 x 64': () => tweened(() => chart({ mark: 'surface', data: gridRows(120, 64), x: 'x', z: 'z', y: 'y' }), (k) => gridRows(120, 64, k), 6),
  'stream, 3 series, window 200': () => stream(3, 200),
  'stream, 3 series, window 2,000': () => stream(3, 2000, 200),
}

try {
  const fmt = (v) => v.toFixed(v < 1 ? 3 : v < 10 ? 2 : 1).padStart(8)
  console.log('chart'.padEnd(32), 'update / tick ms'.padStart(17), 'tween frame ms'.padStart(15), '  geometries made a frame (a tick for streams)')
  for (const [name, run] of Object.entries(CASES)) {
    if (only && !name.includes(only)) continue
    // once to warm the JIT, then the run that counts
    run()
    const r = run()
    console.log(name.padEnd(32), fmt(r.update).padStart(17), fmt(r.frame).padStart(15), '  ', r.made.toFixed(2), r.via ? `(${r.via})` : '')
  }
} finally {
  page.restore()
}
