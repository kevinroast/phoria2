// Chart specs in, normalised specs out: channels resolved to fields or constants, types inferred,
// and every mistake explained - including Vega-Lite, ECharts and Plotly habits - since a spec is
// exactly what an agent writes.
import { Color } from '../value/Color.js'
import { checkNumber, describe, didYouMean, fail } from '../validate.js'
import { missing, toDate } from './scales.js'
import { CURVED_OPTIONS, FUNCTION_OPTIONS, placeData, sampleFunction } from './functions.js'

/** @typedef {'quantitative' | 'nominal' | 'ordinal' | 'temporal'} FieldType */
/** @typedef {'bar' | 'point' | 'line' | 'area' | 'surface' | 'curve' | 'vector' | 'network' | 'candle' | 'box'} Mark */

/**
 * A channel after normalising: a field (with a type and a getter) or a constant value.
 * @typedef {object} Channel
 * @property {string | null} field
 * @property {any} value a constant, when there is no field
 * @property {FieldType} type
 * @property {string} title for axes, legends and tooltips
 * @property {any} format Intl options or a function
 * @property {Record<string, any>} scale scale options: domain, range, scheme, zero, nice, type
 * @property {Record<string, any> | false} axis
 * @property {(row: any) => any} get the row's value (dates parsed)
 * @property {any} [priority] labels: a number, a field name or a function
 */

export const MARKS = /** @type {Mark[]} */ (['bar', 'point', 'line', 'area', 'surface', 'curve', 'vector', 'network', 'candle', 'box'])
export const CHANNELS = ['x', 'y', 'z', 'x2', 'y2', 'color', 'size', 'opacity', 'label', 'key', 'detail', 'open', 'high', 'low', 'close', 'min', 'q1', 'median', 'q3', 'max']
// the numbers a candle and a box plot are drawn from, each its own channel, and which of them bound
// the value axis
const OHLC = ['open', 'high', 'low', 'close']
const FIVE = ['min', 'q1', 'median', 'q3', 'max']
/** @type {Record<string, { stats: string[], low: string, high: string, what: string, a: string }>} */
const SUMMARY = {
  candle: { stats: OHLC, low: 'low', high: 'high', what: 'price', a: "a 'candle' chart" },
  box: { stats: FIVE, low: 'min', high: 'max', what: 'number', a: "a 'box' chart" },
}
// which mark each of those channels belongs to
const SUMMARY_OF = Object.fromEntries(Object.entries(SUMMARY).flatMap(([mark, { stats }]) => stats.map((n) => [n, mark])))
export const OPTIONS = ['mark', 'data', 'encoding', 'tooltip', 'box', 'stack', 'width', 'layout', 'flat', 'steps', 'seed',
  'source', 'target', 'link', 'highlight', 'legend', 'theme', 'overlap', 'transition', 'title', '$schema', 'description', 'equal', 'frame', 'time', 'contours', 'decimate', 'rules',
  ...FUNCTION_OPTIONS, ...CHANNELS]
export const CHANNEL_OPTIONS = ['field', 'type', 'title', 'format', 'scale', 'axis', 'value', 'priority', 'legend']

// what other chart libraries call things
export const OPTION_HINTS = {
  series: "phoria2 charts map fields to channels instead of listing series - e.g. { mark: 'bar', x: 'month', y: 'sales', color: 'region' }",
  xAxis: "axes come from the channels - use x: { field, axis: { title } }",
  yAxis: "axes come from the channels - use y: { field, axis: { title } }",
  zAxis: "axes come from the channels - use z: { field, axis: { title } }",
  type: "use mark: 'bar' | 'point' | 'line' | 'area' | 'surface' | 'curve' | 'vector' | 'network' | 'candle' | 'box'",
  transform: "transforms aren't supported - filter, sum or sort the rows before charting them",
  selection: "use view.on('click', (hit) => ...) or a chart's onClick; hit.datum is the row",
  facet: 'small multiples aren\'t supported - make one chart (or one View) per panel',
  repeat: 'small multiples aren\'t supported - make one chart (or one View) per panel',
  layer: 'layers aren\'t supported yet - add several charts to the same scene with the same box',
  hconcat: 'put each chart in its own View', vconcat: 'put each chart in its own View', concat: 'put each chart in its own View',
  height: "the canvas sets the size in pixels; 'box' sets the chart's size in the scene",
  colour: "use 'color'", colors: "use color: { field, scale: { range: [...] } }",
  nodes: "a network's nodes and links go in data: { nodes, links }", links: "a network's nodes and links go in data: { nodes, links }",
}
const MARK_HINTS = {
  scatter: 'point', scatter3d: 'point', circle: 'point', dots: 'point', column: 'bar', bars: 'bar', histogram: 'bar',
  heatmap: 'surface', mesh3d: 'surface', graph: 'network', tree: 'network', ribbon: 'area', lines: 'line', rect: 'bar',
  candlestick: 'candle', ohlc: 'candle', candles: 'candle', boxplot: 'box', 'box-plot': 'box', whisker: 'box', boxes: 'box',
}
export const CHANNEL_HINTS = {
  overlap: "set overlap on the chart - { overlap: 'dim' | 'hide' | 'show' } - it applies to all the chart's labels",
  aggregate: 'aggregate the rows first (e.g. sum per month) - charts draw rows as given',
  bin: 'bin the rows first - charts draw rows as given',
  timeUnit: 'round the dates in the rows first - charts draw rows as given',
  sort: 'sort with scale: { domain: [...] } in the order you want',
  stack: "stacking is the chart's option: stack: true",
}

/**
 * @param {Record<string, any>} input the spec as written
 * @returns {{ mark: Mark, rows: any[], links: any[], fields: string[], channels: Record<string, Channel>,
 *   tooltip: Channel[] | ((hit: any) => any) | null, link: Record<string, Channel>, options: Record<string, any>,
 *   grid: { nx: number, nz: number } | null, mesh: { indices: Uint32Array } | null, normals: Float32Array | null, coords: string | null,
 *   rings: import('./functions.js').Rings | null, about: string | null }}
 */
export function normalise(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('chart()', `expected a spec such as { mark: 'bar', data, x, y }, got ${describe(input)}`)
  for (const key of Object.keys(input)) {
    if (OPTIONS.includes(key)) continue
    fail('chart()', `unknown option '${key}' - ${OPTION_HINTS[key] ?? `expected ${OPTIONS.filter((k) => k[0] !== '$').join(', ')}${didYouMean(key, OPTIONS)}`}`)
  }
  // a chart of a function: sampled into rows - or data in curved coordinates, placed - and from here
  // a chart like any other
  const fromFn = input.fn !== undefined
  const curvedData = !fromFn && input.coords !== undefined && input.coords !== 'cartesian'
  if (curvedData) {
    for (const key of FUNCTION_OPTIONS) {
      if (!CURVED_OPTIONS.includes(key) && input[key] !== undefined) fail('chart()', `'${key}' is for charts of a function - with data, the rows are what's drawn`)
    }
  }
  const sampled = fromFn ? sampleFunction(input) : curvedData ? placeData(input) : null
  if (sampled) input = sampled.input
  else {
    for (const key of FUNCTION_OPTIONS) {
      if (input[key] === undefined || (key === 'coords' && input[key] === 'cartesian')) continue
      if (CURVED_OPTIONS.includes(key)) fail('chart()', `'${key}' is for curved coordinates - add coords: 'polar', 'cylindrical' or 'spherical'`)
      fail('chart()', `'${key}' is for charts of a function - add fn, such as fn: (x, z) => Math.sin(x) * Math.cos(z)`)
    }
  }
  if (typeof input.width === 'number' && input.width > 1) fail('chart()', `'width' is a bar's share of its band (0-1); in Vega-Lite it is pixels - here the canvas sets the size`)

  const mark = markOf(input.mark)
  const { rows, links } = dataOf(input.data, mark)
  const fields = fieldsOf(rows)
  // Vega-Lite nests channels under 'encoding'; flat channels win if both are given
  const encoding = { ...(input.encoding ?? {}) }
  for (const key of Object.keys(encoding)) {
    if (!CHANNELS.includes(key) && key !== 'tooltip') fail('chart()', `encoding '${key}' isn't a channel we have - channels are ${CHANNELS.join(', ')}, tooltip`)
  }
  // a candle's or a box plot's value axis is made from its lowest and highest numbers
  const summary = SUMMARY[mark] ? summaryOf(mark, input, encoding) : null
  /** @type {Record<string, Channel>} */
  const channels = {}
  for (const name of CHANNELS) {
    const spec = summary && name in summary.channels ? summary.channels[name] : input[name] ?? encoding[name]
    if (spec === undefined || spec === null) continue
    const owner = SUMMARY_OF[name]
    if (owner && owner !== mark) {
      fail('chart()', owner === 'candle'
        ? `${name} is one of a candle's prices - open, high, low and close are for mark: 'candle', not '${mark}'`
        : `${name} is one of a box plot's numbers - min, q1, median, q3 and max are for mark: 'box', not '${mark}'`)
    }
    channels[name] = channel(name, spec, rows, fields)
    if (owner && (channels[name].field === null || channels[name].type !== 'quantitative')) {
      fail('chart()', `${name} on ${SUMMARY[mark].a} is a field of numbers - a ${SUMMARY[mark].what} - such as ${name}: '${name}'`)
    }
  }
  if (mark === 'network') {
    for (const name of ['x', 'y', 'z']) {
      if (channels[name] && input.layout !== 'given') fail('chart()', `${name} on a 'network' places its nodes - add layout: 'given' to use positions from the data`)
    }
  } else {
    if (mark === 'vector' && !sampled) fail('chart()', "a vector field is drawn from a function - fn: (x, y, z) => [vx, vy, vz], with x and z ranges such as x: [-2, 2]")
    for (const name of mark === 'surface' || mark === 'vector' ? ['x', 'z', 'y'] : ['x', 'y']) {
      if (!channels[name]) fail('chart()', `a '${mark}' chart needs ${name} - e.g. ${name}: '${fields[0] ?? 'field'}'`)
      // bars, lines, areas and surfaces are laid out along these scales; only points can sit at a constant
      if (mark !== 'point' && channels[name].field === null) {
        fail('chart()', `${name} on a '${mark}' chart lays its marks out along a scale - it needs a field, not a constant value - e.g. ${name}: '${fields[0] ?? 'field'}'`)
      }
    }
  }
  // the other end of a range: a bar from x to x2 along a number axis (a histogram's bins), an area
  // or a bar from y to y2 (a band between two lines, a bar floating between two values)
  if (channels.x2) {
    if (mark !== 'bar') fail('chart()', `x2 is where a bar ends along x, with x where it starts - for mark: 'bar', not '${mark}'`)
    if (channels.x2.field === null || channels.x2.type !== 'quantitative' || channels.x.type !== 'quantitative') {
      fail('chart()', "x2 spans a bar along a number axis - x and x2 are fields of numbers, such as x: 'from', x2: 'to'")
    }
  }
  if (channels.y2 && !summary) {
    if (mark !== 'area' && mark !== 'bar') fail('chart()', `y2 is the other edge of an area, or the other end of a bar - for mark: 'area' or 'bar', not '${mark}'`)
    if (channels.y2.field === null || channels.y2.type !== 'quantitative') fail('chart()', "y2 is a field of numbers, the other edge from y - such as y: 'high', y2: 'low'")
    if (input.stack) fail('chart()', 'stack or y2, not both - stacked marks sit on the ones below them, y2 says where each starts')
  }

  const tooltipSpec = input.tooltip ?? encoding.tooltip
  const markTooltip = typeof input.mark === 'object' ? input.mark.tooltip : undefined
  // a candle's or a box's tooltip, unless told otherwise: where it is, then its numbers
  const tooltip = summary && (tooltipSpec === undefined || tooltipSpec === true) && markTooltip !== false
    ? summaryTooltip(channels, SUMMARY[mark].stats)
    : tooltipOf(tooltipSpec ?? (markTooltip === false ? false : undefined), channels, rows, fields)

  /** @type {Record<string, Channel>} */
  const link = {}
  if (input.link !== undefined) {
    if (mark !== 'network') fail('chart()', "'link' sets a network's link channels - it needs mark: 'network'")
    const linkFields = fieldsOf(links)
    for (const [name, spec] of Object.entries(input.link)) {
      if (!['width', 'color', 'opacity', 'flow', 'tooltip'].includes(name)) fail('chart()', `link has no '${name}' - link channels are width, color, opacity, flow, tooltip`)
      if (name !== 'tooltip') link[name] = channel(`link.${name}`, spec, links, linkFields)
    }
    if (input.link.tooltip !== undefined) link.tooltip = /** @type {any} */ (tooltipOf(input.link.tooltip, {}, links, linkFields))
  }

  /** @type {Record<string, any>} */
  const options = {}
  for (const key of OPTIONS) if (!CHANNELS.includes(key) && !['mark', 'data', 'encoding', 'tooltip', 'link'].includes(key) && input[key] !== undefined) options[key] = input[key]
  // a network's force layout: how long it settles, and where it starts
  if (options.steps !== undefined && (!Number.isInteger(options.steps) || options.steps < 1)) {
    fail('chart()', `'steps' is how many steps the force layout takes, a whole number of 1 or more, got ${describe(options.steps)}`)
  }
  if (options.seed !== undefined) checkNumber('chart()', 'seed', options.seed)
  if (options.legend?.ticks !== undefined) checkTicks('legend', options.legend.ticks)
  if (options.box !== undefined && (!Array.isArray(options.box) || options.box.length !== 3 || !options.box.every((n) => n > 0))) {
    fail('chart()', `'box' is the chart's size in the scene, [x, y, z] above 0, got ${describe(options.box)}`)
  }
  if (options.equal !== undefined && typeof options.equal !== 'boolean') fail('chart()', `'equal' is true or false, got ${describe(options.equal)}`)
  if (options.decimate !== undefined && typeof options.decimate !== 'boolean') fail('chart()', `'decimate' is true or false, got ${describe(options.decimate)}`)
  if (options.frame !== undefined && options.frame !== true && options.frame !== false && options.frame !== 'origin') {
    fail('chart()', `'frame' is true (walls), false (none) or 'origin' (axes through zero, with arrows), got ${describe(options.frame)}`)
  }
  if (options.time !== undefined) {
    if (typeof options.time !== 'boolean') fail('chart()', `'time' is true or false, got ${describe(options.time)}`)
    if (options.time && !fromFn) fail('chart()', "'time' animates a chart of a function - add fn, which is handed the time in seconds as t: fn: (x, z, { t }) => ...")
  }
  if (options.contours !== undefined) options.contours = contoursOf(options.contours, mark)
  // shapes - parametric surfaces, curves, vector fields - keep their proportions unless told not to
  if (options.equal === undefined) options.equal = sampled ? sampled.equal : mark === 'curve'
  // curved coordinates are drawn on axes through the origin, with rings around it
  if (options.frame === undefined && sampled?.coords) options.frame = 'origin'
  if (options.rules !== undefined) options.rules = rulesOf(options.rules, { mark, channels, frame: options.frame, layout: options.layout })
  if (summary?.colors) options.candle = summary.colors
  if (options.stack && summary) {
    fail('chart()', mark === 'candle' ? "candles don't stack - each is drawn from its own open, high, low and close" : "box plots don't stack - each is drawn from its own min, q1, median, q3 and max")
  }
  return { mark, rows, links, fields, channels, tooltip, link, options, grid: sampled?.grid ?? null, mesh: sampled?.mesh ?? null, normals: sampled?.normals ?? null, coords: sampled?.coords ?? null, rings: sampled?.rings ?? null, about: sampled?.about ?? null }
}

/**
 * @typedef {{ axis: 'x' | 'y' | 'z', from: any, to: any, band: boolean, label: string | null, color: any }} Rule
 * A reference line (from = to) or band across a chart's box, at a value on one of its axes.
 */

/**
 * A chart's rules - reference lines and bands - checked.
 * @param {unknown} rules @param {{ mark: string, channels: Record<string, Channel>, frame: any, layout: any }} chart
 * @returns {Rule[]}
 */
function rulesOf(rules, { mark, channels, frame, layout }) {
  if (!Array.isArray(rules)) fail('chart()', `'rules' is a list of reference lines and bands - [{ y: 250, label: 'SLA' }, { x: when, label: 'deploy' }, { y: [200, 300] }] - got ${describe(rules)}`)
  if (frame === false || frame === 'origin' || (mark === 'network' && layout !== 'given')) {
    fail('chart()', "'rules' are drawn across the chart's box, on its walls - they need its frame (frame: true, the default; a network's only with layout: 'given')")
  }
  return rules.map((r, i) => {
    const at = `rules[${i}]`
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail('chart()', `${at} is { y: value } - or x or z, a value or [from, to] for a band - with label and color if wanted, got ${describe(r)}`)
    for (const key of Object.keys(r)) if (!['x', 'y', 'z', 'label', 'color'].includes(key)) fail('chart()', `${at} has no '${key}' - a rule takes x, y or z, label and color`)
    const on = /** @type {('x' | 'y' | 'z')[]} */ (['x', 'y', 'z']).filter((a) => r[a] !== undefined)
    if (on.length !== 1) fail('chart()', `${at} needs one of x, y or z - the value it marks on that axis${on.length ? `, not both ${on.join(' and ')}` : ''}`)
    const axis = on[0]
    if (!channels[axis]?.field) fail('chart()', `${at} is on ${axis}, and the chart has no ${axis} field`)
    const v = r[axis], band = Array.isArray(v)
    if (band && v.length !== 2) fail('chart()', `${at}.${axis} is a value, or [from, to] for a band, got ${describe(v)}`)
    const values = band ? v : [v]
    for (const value of values) {
      const ok = (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string' || (value instanceof Date && !Number.isNaN(value.getTime()))
      if (!ok) fail('chart()', `${at}.${axis} is a number, a date or a category${band ? ' at each end' : ''}, got ${describe(value)}`)
    }
    if (r.label !== undefined && typeof r.label !== 'string') fail('chart()', `${at}.label is text, got ${describe(r.label)}`)
    if (r.color !== undefined) Color.fromInput(r.color, `chart() ${at}.color`)
    return { axis, from: values[0], to: values[values.length - 1], band, label: r.label ?? null, color: r.color ?? null }
  })
}

/**
 * A candle's or a box plot's own channels: the value axis made from the lowest numbers (y) and the
 * highest (y2), styled by a y without a field ({ title, format, scale, axis }); and a candle's
 * colours, { up, down }.
 * @param {string} mark @param {Record<string, any>} input @param {Record<string, any>} encoding
 * @returns {{ channels: Record<string, any>, colors: { up: any, down: any } | null }}
 */
function summaryOf(mark, input, encoding) {
  const { stats, low, high, what, a } = SUMMARY[mark]
  const candle = mark === 'candle'
  const given = (/** @type {string} */ n) => input[n] ?? encoding[n]
  const list = `${stats.slice(0, -1).join(', ')} and ${stats.at(-1)}`
  const absent = stats.filter((n) => given(n) === undefined || given(n) === null)
  if (absent.length) fail('chart()', `${a} needs ${list} - fields of numbers, such as ${stats[0]}: '${stats[0]}' - missing ${absent.join(', ')}`)
  const fieldOf = (/** @type {any} */ c) => (typeof c === 'string' ? c : c?.field)
  for (const n of stats) {
    if (typeof fieldOf(given(n)) !== 'string') fail('chart()', `${n} on ${a} is a field of numbers - a ${what} - such as ${n}: '${n}', got ${describe(given(n))}`)
  }
  const y = given('y')
  if (y !== undefined && (typeof y !== 'object' || y === null || Array.isArray(y) || y.field !== undefined || y.value !== undefined)) {
    fail('chart()', `${candle ? "a candle's prices" : "a box plot's numbers"} come from ${list} - y styles their axis: y: { title, format, scale }, got ${describe(y)}`)
  }
  if (given('y2') !== undefined) fail('chart()', candle ? "y2 isn't for candles - their wicks run from low to high" : "y2 isn't for box plots - their whiskers run from min to max")
  // the axis takes in the lowest and highest; the title is the y's, or none - the numbers speak for themselves
  const channels = { y: { title: '', ...(y ?? {}), field: fieldOf(given(low)) }, y2: { field: fieldOf(given(high)) } }
  if (!candle) return { channels, colors: null }
  const color = given('color')
  if (color !== undefined && (typeof color !== 'object' || color === null || Array.isArray(color) || Object.keys(color).some((k) => k !== 'up' && k !== 'down'))) {
    fail('chart()', `a candle's colours are color: { up, down } - for the close above the open and below it - got ${describe(color)}`)
  }
  for (const side of ['up', 'down']) if (color?.[side] !== undefined) Color.fromInput(color[side], `chart() color.${side}`)
  return { channels: { ...channels, color: undefined }, colors: { up: color?.up ?? null, down: color?.down ?? null } }
}

/**
 * A candle's or a box's tooltip: where it is - x, then z and colour fields - and then its numbers.
 * @param {Record<string, Channel>} channels @param {string[]} stats
 */
function summaryTooltip(channels, stats) {
  const seen = new Set()
  return ['x', 'z', 'color', ...stats].map((n) => channels[n]).filter((c) => c?.field && !seen.has(c.field) && seen.add(c.field))
}

/**
 * A surface's contour lines: true (about ten), how many, or { count, values, place, color } -
 * place 'surface' (on it, the default), 'floor' (projected under it) or 'both'.
 * @param {any} v @param {Mark} mark
 * @returns {{ count: number, values: number[] | null, place: 'surface' | 'floor' | 'both', color: string | null } | false}
 */
function contoursOf(v, mark) {
  if (v === false || v === null) return false
  if (mark !== 'surface') fail('chart()', `'contours' are lines of equal height on a surface - mark: 'surface', not '${mark}'`)
  const o = v === true ? {} : typeof v === 'number' ? { count: v } : v
  if (!o || typeof o !== 'object' || Array.isArray(o)) fail('chart()', `'contours' is true, a count such as 12, or { count, values, place, color }, got ${describe(v)}`)
  for (const key of Object.keys(o)) {
    if (!['count', 'values', 'place', 'color'].includes(key)) fail('chart()', `contours has no '${key}' - it takes count, values, place, color`)
  }
  if (o.count !== undefined && (!Number.isInteger(o.count) || o.count < 1 || o.count > 100)) fail('chart()', `contours' count is a whole number from 1 to 100, got ${describe(o.count)}`)
  if (o.values !== undefined && (!Array.isArray(o.values) || !o.values.every((n) => typeof n === 'number' && Number.isFinite(n)))) {
    fail('chart()', `contours' values are the heights to draw lines at, such as [-0.5, 0, 0.5], got ${describe(o.values)}`)
  }
  if (o.place !== undefined && !['surface', 'floor', 'both'].includes(o.place)) fail('chart()', `contours' place is 'surface', 'floor' or 'both', got ${describe(o.place)}`)
  if (o.color !== undefined && !isColor(o.color)) fail('chart()', `contours' color isn't a colour, got ${describe(o.color)}`)
  return { count: o.count ?? 10, values: o.values ?? null, place: o.place ?? 'surface', color: o.color ?? null }
}

/** @param {unknown} v @returns {Mark} */
function markOf(v) {
  let mark = v
  if (mark && typeof mark === 'object') {
    // Vega-Lite's { type: 'bar', tooltip: true }
    for (const key of Object.keys(mark)) {
      if (key !== 'type' && key !== 'tooltip') fail('chart()', `mark option '${key}' isn't supported - use the chart's options (width, stack, ...) or style the chart's nodes`)
    }
    mark = /** @type {any} */ (mark).type
  }
  if (typeof mark !== 'string') fail('chart()', `'mark' is required: one of ${MARKS.map((m) => `'${m}'`).join(', ')}`)
  if (!MARKS.includes(/** @type {Mark} */ (mark))) {
    const hint = MARK_HINTS[mark]
    if (mark === 'pie' || mark === 'arc' || mark === 'donut') fail('chart()', "pie and donut charts aren't supported - in 3D they distort values; use mark: 'bar'")
    fail('chart()', `mark '${mark}' - ${hint ? `use '${hint}'` : `expected one of ${MARKS.map((m) => `'${m}'`).join(', ')}${didYouMean(mark, MARKS)}`}`)
  }
  return /** @type {Mark} */ (mark)
}

/** @param {any} data @param {Mark} mark */
function dataOf(data, mark) {
  if (data && typeof data === 'object' && !Array.isArray(data) && 'url' in data) {
    fail('chart()', "data: { url } isn't loaded for you - fetch the rows and pass data: rows")
  }
  if (mark === 'network') {
    if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.links)) fail('chart()', `a network's data is { nodes: [...], links: [...] }, got ${describe(data)}`)
    return { rows: data.nodes, links: data.links }
  }
  const rows = Array.isArray(data) ? data : data && Array.isArray(data.values) ? data.values : null
  if (!rows) fail('chart()', `'data' must be an array of rows (objects), or { values: [...] }, got ${describe(data)}`)
  if (rows.some((r) => !r || typeof r !== 'object')) fail('chart()', "every row in 'data' must be an object, such as { month: 'Jan', sales: 41 }")
  return { rows, links: [] }
}

// channels that are numbers unless the rows say otherwise
const MEASURED = ['x', 'y', 'z', 'x2', 'y2', 'size', 'opacity', 'theta', 'phi', 'r', 'open', 'high', 'low', 'close', 'min', 'q1', 'median', 'q3', 'max']

/** Field names from the first rows. @param {any[]} rows @returns {string[]} */
function fieldsOf(rows) {
  const names = new Set()
  for (const row of rows.slice(0, 50)) for (const k of Object.keys(row)) names.add(k)
  return [...names]
}

/** @param {any[]} rows @param {string} field @returns {FieldType} */
function inferType(rows, field) {
  const v = rows.find((r) => r[field] !== null && r[field] !== undefined)?.[field]
  if (typeof v === 'number') return 'quantitative'
  if (v instanceof Date || (typeof v === 'string' && /^\d{4}-\d{2}(-\d{2})?([T ][\d:.]+Z?)?$/.test(v))) return 'temporal'
  return 'nominal'
}

/**
 * @param {string} name @param {any} spec @param {any[]} rows @param {string[]} fields
 * @returns {Channel}
 */
function channel(name, spec, rows, fields) {
  const owner = 'chart()'
  // no rows yet - a stream's chart, waiting for append(): any name is taken as a field, and its type
  // read once rows come
  const open = rows.length === 0
  /** @type {Record<string, any>} */
  let o
  if (typeof spec === 'string') {
    if (fields.includes(spec)) o = { field: spec }
    else if (/color|colour/.test(name) && isColor(spec)) o = { value: spec }
    else if (open) o = { field: spec }
    else fail(owner, `${name}: field '${spec}' isn't in the data - fields are ${fields.join(', ') || '(none)'}${didYouMean(spec, fields)}`)
  } else if (typeof spec === 'number' && ['size', 'opacity', 'link.width', 'link.opacity', 'link.flow'].includes(name)) {
    o = { value: spec }
  } else if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
    o = spec
    for (const key of Object.keys(o)) {
      if (!CHANNEL_OPTIONS.includes(key)) fail(owner, `${name}: '${key}' - ${CHANNEL_HINTS[key] ?? `unknown; a channel takes ${CHANNEL_OPTIONS.join(', ')}`}`)
    }
    if (o.field !== undefined && !open && !fields.includes(o.field)) {
      fail(owner, `${name}: field '${o.field}' isn't in the data - fields are ${fields.join(', ') || '(none)'}${didYouMean(String(o.field), fields)}`)
    }
    if (o.field === undefined && o.value === undefined) fail(owner, `${name} needs a field (or a constant value)`)
  } else {
    // a size given as [x, y, z] meant the chart's size
    if (name === 'size' && Array.isArray(spec)) fail(owner, "'size' is a channel - the chart's size in the scene is 'box: [x, y, z]'")
    return fail(owner, `${name} must be a field name or { field, ... }, got ${describe(spec)}`)
  }
  if (o.axis?.ticks !== undefined) checkTicks(`${name}: axis`, o.axis.ticks)
  const field = o.field ?? null
  // with no rows to read it from, a position or a size is a number until they come
  const type = o.type ?? (!field ? 'nominal' : open ? (MEASURED.includes(name) ? 'quantitative' : 'nominal') : inferType(rows, field))
  if (!['quantitative', 'nominal', 'ordinal', 'temporal'].includes(type)) {
    fail(owner, `${name}: type '${type}' - expected 'quantitative', 'nominal', 'ordinal' or 'temporal'${didYouMean(String(type), ['quantitative', 'nominal', 'ordinal', 'temporal'])}`)
  }
  // a missing date is null - left out of the domain and the marks - not 1970
  const get = field === null ? () => o.value : type === 'temporal' ? (r) => (missing(r[field]) ? null : toDate(r[field])) : (r) => r[field]
  return { field, value: o.value, type, title: o.title ?? field ?? name, format: o.format, scale: o.scale ?? {}, axis: o.axis ?? {}, get,
    priority: o.priority }
}

/** Ticks are a list of the values to mark, or about how many. @param {string} what @param {unknown} ticks */
function checkTicks(what, ticks) {
  if (Array.isArray(ticks) || (Number.isInteger(ticks) && /** @type {number} */ (ticks) > 0)) return
  fail('chart()', `${what} ticks are a list of the values to mark, such as [0, 25, 50, 75, 100], or about how many, got ${describe(ticks)}`)
}

/** @param {string} s */
function isColor(s) {
  try {
    Color.fromInput(s)
    return true
  } catch {
    return false
  }
}

/**
 * Tooltip rows from fields, a function, or (by default) every channel with a field.
 * @param {any} spec @param {Record<string, Channel>} channels @param {any[]} rows @param {string[]} fields
 */
function tooltipOf(spec, channels, rows, fields) {
  if (spec === false || spec === null) return null
  if (typeof spec === 'function') return spec
  if (spec === undefined || spec === true) {
    const seen = new Set()
    return Object.entries(channels).filter(([n, c]) => c.field && n !== 'key' && !seen.has(c.field) && seen.add(c.field)).map(([, c]) => c)
  }
  const list = Array.isArray(spec) ? spec : [spec]
  // a field named on its own reads as its channel does - with that channel's title and format
  const encoded = (item) => typeof item === 'string' && Object.entries(channels).find(([n, c]) => n !== 'key' && c.field === item)?.[1]
  return list.map((item) => encoded(item) || channel('tooltip', item, rows, fields))
}
