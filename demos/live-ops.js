import { PerspectiveCamera, View } from 'phoria2'
import { chart } from 'phoria2/charts'

const PCT = ['p50', 'p95', 'p99']
// each service's request rate, errors a second, and its latency against the whole site's p50
const SERVICES = [
  { name: 'checkout', rps: 420, errors: 0.9, slow: 1.3 },
  { name: 'search', rps: 260, errors: 0.5, slow: 0.8 },
  { name: 'payments', rps: 140, errors: 0.3, slow: 2 },
  { name: 'catalog', rps: 300, errors: 0.7, slow: 0.6 },
]
// the SLA on p99 latency, and the error count over the last 30 s that pages someone
const SLA = 300
const ALERT = 60
// seconds of p99 history: 21,600 points, drawn decimated - the lowest and highest in each pixel or two
const HISTORY = 6 * 3600
// minutes of p99 as candles, one a minute
const CANDLES = 30
// requests timed a second for each service's box plot, over the last minute
const TIMED = 20
const WINDOWS = { '1 min': 60, '2 min': 120, '5 min': 300, '15 min': 900 }
const RATES = { '1x': 1, '2x': 2, '5x': 5, '10x': 10, '20x': 20 }
const SECOND = 1000

// A live ops dashboard: six tiles fed one second of data at a time. Latency percentiles and request
// rates stream in with chart.append() and a time window, so they scroll; error counts are keyed bars
// that grow and shrink in place; p99 a minute at a time is a candle - its first, worst, best and last
// second - the newest one forming as its seconds come in; each service's latency over the last minute
// is a box plot - p5, quartiles, median and p99 - moving as each second comes in; six hours of p99 stream into a chart of 21,600 points a series, drawn
// decimated. Rules mark the SLA, the alert level and each deploy - the deploys scroll out with the data.
export default function run({ canvas, gui, info }) {
  canvas.style.display = 'none'
  const grid = document.createElement('div')
  grid.className = 'demo-dashboard demo-ops'
  document.body.append(grid)

  // the simulation: second s of the day, a deploy now and then and an incident now and then
  const start = Date.UTC(2026, 11, 5, 9) / SECOND
  let s = start
  const at = (/** @type {number} */ t) => new Date(t * SECOND)
  // past incidents and deploys, so the history has some; the live ones are added as they happen
  const incidents = [start - 15000, start - 7800, start - 2600]
  const deploys = [start - 19000, start - 11500, start - 5200, start - 900]
  // smooth, repeatable noise: the same second always reads the same
  const hash = (/** @type {number} */ n) => {
    const x = Math.sin(n * 12.9898) * 43758.5453
    return x - Math.floor(x)
  }
  const noise = (/** @type {number} */ t, k = 0) => hash(t + k * 1e5) - 0.5
  // how far into an incident (0 outside one, up to 1 at its height) - a minute long, rising fast
  const trouble = (/** @type {number} */ t) => {
    let worst = 0
    for (const i of incidents) if (t >= i && t < i + 60) worst = Math.max(worst, Math.min(1, (t - i) / 8) * (1 - (t - i) / 60) * 1.6)
    // a deploy shakes things for ten seconds
    for (const d of deploys) if (t >= d && t < d + 10) worst = Math.max(worst, 0.25 * (1 - (t - d) / 10))
    return Math.min(1, worst)
  }
  const latency = (/** @type {number} */ t) => {
    const daily = 1 + 0.25 * Math.sin(((t / 3600) % 24) / 24 * Math.PI * 2 - 1)
    const p50 = (50 + 6 * Math.sin(t / 97) + 4 * noise(t)) * daily
    const p95 = p50 * 2 + 10 * noise(t, 1)
    const hiccup = hash(t * 0.37) > 0.9993 ? 110 : 0
    const p99 = p50 * 3 + 16 * noise(t, 2) + hiccup
    const f = trouble(t)
    return [p50 * (1 + f * 0.6), p95 * (1 + f * 1.2), p99 * (1 + f * 1.9)]
  }
  const latencyRows = (/** @type {number} */ t) => latency(t).map((ms, k) => ({ time: at(t), percentile: PCT[k], ms: Math.round(ms) }))
  const rpsRows = (/** @type {number} */ t) => SERVICES.map((v, k) => ({
    time: at(t), service: v.name,
    rps: Math.round(v.rps * (1 + 0.15 * Math.sin(t / 300 + k)) * (1 + 0.08 * noise(t, k + 3)) * (v.name === 'payments' ? 1 - trouble(t) * 0.5 : 1)),
  }))
  // some of each service's requests in second t, timed: about its share of the site's p50, spread
  // log-normally, with now and then a slow one - and payments hit hardest in an incident
  const timed = (/** @type {number} */ t) => {
    const p50 = latency(t)[0], f = trouble(t)
    return SERVICES.map((v, k) => Array.from({ length: TIMED }, (_, j) => {
      const n = t * 131 + k * 17 + j * 0.613
      // a normal draw from two uniform ones
      const z = Math.sqrt(-2 * Math.log(1 - hash(n))) * Math.cos(2 * Math.PI * hash(n + 0.5))
      const slow = hash(n + 0.25) > 0.985 ? 3 : 1
      return p50 * v.slow * Math.exp(0.4 * z) * slow * (v.name === 'payments' ? 1 + f * 2 : 1 + f * 0.4)
    }))
  }
  // the last minute's timings, a second at a time
  const lastMinute = []
  // errors in each second, and the last 30 seconds' worth kept to count
  const errorsIn = (/** @type {number} */ t) => SERVICES.map((v, k) => Math.round(Math.max(0, v.errors + noise(t, k + 7) * 2 + (v.name === 'payments' ? trouble(t) * 9 : trouble(t)))))
  const recent = []

  const settings = { 'feed rate': '5x', window: '5 min', 'request rates': 'lines', paused: false }
  const windowOf = () => WINDOWS[settings.window]
  // what a chart of the last w seconds holds, made up to now
  const span = (/** @type {number} */ w, /** @type {(t: number) => any[]} */ rows) => {
    const out = []
    for (let t = s - w + 1; t <= s; t++) out.push(...rows(t))
    return out
  }
  for (let t = s - 29; t <= s; t++) recent.push(errorsIn(t))
  for (let t = s - 59; t <= s; t++) lastMinute.push(timed(t))
  // each service's last minute as a box: p5 to p99, its quartiles and median
  const boxRows = () => SERVICES.map((v, k) => {
    const ms = lastMinute.flatMap((second) => second[k]).sort((a, b) => a - b)
    const p = (/** @type {number} */ q) => Math.round(ms[Math.round(q * (ms.length - 1))])
    return { service: v.name, p5: p(0.05), q1: p(0.25), median: p(0.5), q3: p(0.75), p99: p(0.99) }
  })
  const errorRows = () => SERVICES.map((v, k) => ({ service: v.name, errors: recent.reduce((sum, e) => sum + e[k], 0) }))
  // minute m's p99 as a candle, from its seconds up to now
  const minuteOf = (/** @type {number} */ m) => {
    const ms = []
    for (let t = m * 60; t < Math.min((m + 1) * 60, s + 1); t++) ms.push(Math.round(latency(t)[2]))
    return { minute: at(m * 60), open: ms[0], high: Math.max(...ms), low: Math.min(...ms), close: ms[ms.length - 1] }
  }
  const candleRows = () => {
    const now = Math.floor(s / 60), out = []
    for (let m = now - CANDLES + 1; m <= now; m++) out.push(minuteOf(m))
    return out
  }

  const deployRules = (/** @type {number} */ since) => deploys.filter((d) => d > since).map((d) => ({ x: at(d), label: 'deploy', color: '#76b7b2' }))
  const latencyRules = () => [{ y: SLA, label: `SLA ${SLA} ms`, color: '#e15759' }, ...deployRules(s - windowOf())]
  const historyRules = () => [{ y: SLA, label: 'SLA', color: '#e15759' }, ...deployRules(s - HISTORY)]
  const candleRules = () => [{ y: SLA, label: 'SLA', color: '#e15759' }, ...deployRules((Math.floor(s / 60) - CANDLES + 1) * 60)]
  // each tile a little from the right and above, its y axis upright
  const camera = (/** @type {number[]} */ position, /** @type {number[]} */ target, fov = 32) => new PerspectiveCamera({ position, target, fov })
  const ratesCamera = () => camera([5.843, 3.685, 13.725], [0, 2.1, 0])
  const rateLayouts = {
    'stacked areas': { mark: 'area', stack: true, z: null },
    'ribbons in depth': { mark: 'area', stack: false, z: { field: 'service', title: 'Service', scale: { domain: SERVICES.map((v) => v.name).reverse() } } },
    lines: { mark: 'line', stack: false, z: null },
  }
  const tiles = {
    latency: { title: 'Latency (ms)', camera: camera([5.131, 4.14, 13.948], [0, 2.1, 0]), spec: {
      mark: 'line', data: span(windowOf(), latencyRows), x: { field: 'time', title: '' }, y: { field: 'ms', title: 'ms' }, color: { field: 'percentile', title: '' },
      rules: latencyRules(), legend: { position: 'top-left' } } },
    rates: { title: 'Requests a second', camera: ratesCamera(), spec: {
      ...rateLayouts[settings['request rates']], data: span(windowOf(), rpsRows), x: { field: 'time', title: '' }, y: { field: 'rps', title: 'req/s' }, color: { field: 'service', title: '' },
      legend: { position: 'top-left' } } },
    errors: { title: 'Errors, last 30 s', camera: camera([5.64, 4.338, 13.168], [0, 1.8, 0], 34), spec: {
      mark: 'bar', data: errorRows(), x: { field: 'service', title: '' }, y: { field: 'errors', title: 'errors' }, color: 'service', label: 'errors', legend: false,
      rules: [{ y: ALERT, label: 'alert', color: '#e15759' }] } },
    boxes: { title: 'Latency by service, last minute (p5 to p99)', camera: camera([5.64, 4.338, 13.168], [0, 1.8, 0], 34), spec: {
      mark: 'box', data: boxRows(), x: { field: 'service', title: '' }, min: { field: 'p5', title: 'p5' }, q1: 'q1', median: 'median', q3: 'q3', max: { field: 'p99', title: 'p99' },
      y: { title: 'ms' }, color: 'service', legend: false, rules: [{ y: SLA, label: 'SLA', color: '#e15759' }] } },
    // latency getting worse over a minute is the warm colour, better the cool one
    candles: { title: 'p99 latency, a candle a minute', camera: camera([5.131, 4.14, 13.948], [0, 2.1, 0]), spec: {
      mark: 'candle', data: candleRows(), x: { field: 'minute', title: '' }, open: 'open', high: 'high', low: 'low', close: 'close',
      y: { title: 'ms' }, color: { up: '#f28e2b', down: '#4e79a7' }, rules: candleRules() } },
    history: { title: 'p99 latency, last 6 hours (21,600 points)', camera: camera([6.377, 4.034, 13.493], [0.031, 1.705, 0.101]), spec: {
      mark: 'line', data: span(HISTORY, (t) => [{ time: at(t), ms: Math.round(latency(t)[2]) }]), x: { field: 'time', title: '' }, y: { field: 'ms', title: 'ms' }, color: '#f28e2b',
      rules: historyRules() } },
  }
  /** @type {Record<string, any>} */
  const charts = {}
  const views = Object.entries(tiles).map(([key, { title, camera, spec }]) => {
    const tile = document.createElement('section')
    tile.className = 'demo-tile'
    tile.innerHTML = '<h3></h3><canvas></canvas>'
    tile.querySelector('h3').textContent = title
    grid.append(tile)
    const view = new View({ canvas: tile.querySelector('canvas'), orbit: true, background: '#1b1c22', camera, framing: { keep: 'both', aspect: 1.6 }, keyboard: true })
    charts[key] = view.scene.add(chart({ box: [10, 4, 2], ...spec }))
    return view
  })

  gui.add(settings, 'feed rate', Object.keys(RATES)).name('feed rate (s of data a second)').onChange(restart)
  gui.add(settings, 'window', Object.keys(WINDOWS)).onChange(() => {
    // a window with room for more starts again from the data the simulation has
    charts.latency.update({ data: span(windowOf(), latencyRows), rules: latencyRules() })
    charts.rates.update(span(windowOf(), rpsRows))
  })
  gui.add(settings, 'request rates', Object.keys(rateLayouts)).onChange((name) => {
    charts.rates.update(rateLayouts[name])
    // ribbons read best from an angle
    views[1].camera = name === 'ribbons in depth' ? camera([7, 7, 12], [0, 1.6, 0], 38) : ratesCamera()
  })
  gui.add(settings, 'paused')
  gui.add({ deploy: () => {
    deploys.push(s)
    charts.latency.update({ rules: latencyRules() })
    charts.history.update({ rules: historyRules() })
    charts.candles.update({ rules: candleRules() })
  } }, 'deploy').name('deploy now')
  gui.add({ incident: () => incidents.push(s) }, 'incident').name('start an incident')

  // one second of data in: each chart appends what it shows and keeps its window
  let appendMs = 0
  const tick = () => {
    if (settings.paused) return
    s++
    // now and then, on their own: a deploy every fifteen minutes or so, an incident every forty
    if (hash(s * 0.71) < 1 / 900) deploys.push(s)
    if (hash(s * 0.53) < 1 / 2400) incidents.push(s)
    const a = performance.now()
    const w = { time: windowOf() * SECOND }
    charts.latency.append(latencyRows(s), { window: w })
    charts.rates.append(rpsRows(s), { window: w })
    charts.history.append({ time: at(s), ms: Math.round(latency(s)[2]) }, { window: { time: HISTORY * SECOND } })
    recent.push(errorsIn(s))
    recent.shift()
    // keyed bars: the same services, new heights
    charts.errors.update(errorRows())
    // keyed boxes: each service's last minute, a second on
    lastMinute.push(timed(s))
    lastMinute.shift()
    charts.boxes.update(boxRows())
    // candles keyed by minute: the newest grows as its seconds come in, and a new minute slides the rest on
    charts.candles.update(candleRows())
    // a deploy that has scrolled out of a window leaves its rules
    if (s % 5 === 0) {
      charts.latency.update({ rules: latencyRules() })
      charts.history.update({ rules: historyRules() })
      charts.candles.update({ rules: candleRules() })
    }
    appendMs = appendMs * 0.9 + (performance.now() - a) * 0.1
    const p99 = latency(s)[2]
    info.textContent = `${at(s).toISOString().slice(11, 19)} UTC - p99 ${Math.round(p99)} ms${p99 > SLA ? ' (over SLA)' : ''} - a second of data in ${appendMs.toFixed(1)} ms`
  }
  let timer = 0
  function restart() {
    clearInterval(timer)
    timer = setInterval(tick, SECOND / RATES[settings['feed rate']])
  }
  restart()
  info.textContent = `Streaming - ${RATES[settings['feed rate']]} s of data a second`
  return views[0]
}
