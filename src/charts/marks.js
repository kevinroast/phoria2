// The marks: each turns rows into a flat numeric state - a few numbers per item - and writes a
// state into its nodes. The chart tweens between states for transitions, so a mark only has to
// lay out and draw, never animate.
import { Geometry } from '../geometry/Geometry.js'
import { box as boxGeometry, cylinder, icosphere } from '../geometry/generators.js'
import { Texture } from '../material/Texture.js'
import { Color } from '../value/Color.js'
import { InstancedMesh, Lines, Mesh, Points } from '../scene/drawables.js'
import { fail } from '../validate.js'
import { distinct, scaleColor } from './scales.js'
import { keep, room, written } from './kept.js'
import { DECIMATE_OVER, along, bucketWidth, decimate } from './decimate.js'

/**
 * Where a row stacks: on the others at its x and in its depth series, negatives down from zero on
 * their own. One rule for the bars, the lines and areas, and the y domain they are drawn in.
 * @param {any} ch the spec's channels @param {any} row @param {number} v its y value
 * @returns {string}
 */
export function stackKey(ch, row, v) {
  const xv = ch.x?.get(row)
  return `${xv instanceof Date ? xv.getTime() : xv}|${ch.z ? ch.z.get(row) : ''}|${v < 0 ? '-' : '+'}`
}

/**
 * The channel that splits rows into series - lines, areas, a window's count: the colour field when it
 * names categories, else detail, else a z field. Colour by a number is a ramp along one series, not a
 * series a value.
 * @param {any} ch the spec's channels
 */
export function seriesChannel(ch) {
  return ch.color?.field && ch.color.type !== 'quantitative' ? ch.color : ch.detail ?? (ch.z?.field ? ch.z : null)
}

/**
 * Room in an instanced mark for n items, twice that when it grows - the same node, so its styling
 * and handlers stay. @param {InstancedMesh} mesh @param {number} n
 */
export function grow(mesh, n) {
  if (n > mesh.instanceMatrices.length / 16) mesh.reserve(n * 2)
}

/** @import { Node } from '../scene/Node.js' */
/** @import { Scale, ColorScale } from './scales.js' */
/** @import { Channel, normalise } from './spec.js' */

/**
 * @typedef {object} MarkContext
 * @property {ReturnType<typeof normalise>} spec
 * @property {[number, number, number]} box
 * @property {{ x?: Scale, y?: Scale, z?: Scale }} scales
 * @property {Scale | null} size
 * @property {(row: any) => number[]} rgb a row's colour, sRGB 0-1
 * @property {'dark' | 'light'} theme
 * @property {'dim' | 'hide' | 'show'} overlap what the chart's labels do when covered
 * @property {(channel: Channel, value: any) => string} format
 * @property {(value: any) => import('../value/Color.js').Color} linkColor a network link's colour for a value
 */

/**
 * What a mark draws for some rows: a state of `stride` numbers per item, and the rows behind them.
 * Keyed items can enter, move and leave one by one; unkeyed states only tween when their shapes match.
 * @typedef {object} Target
 * @property {any[]} rows
 * @property {any[] | Float64Array | null} keys a key an item; a line's, when all numbers, as a typed array
 * @property {Float32Array} state
 * @property {number} stride
 * @property {any} [shape] mark-specific layout that stays fixed through a tween (series lengths, grid size)
 */

/**
 * @typedef {object} Mark
 * @property {Node[]} nodes
 * @property {(rows: any[], all?: any[]) => Target} layout the rows to draw - and every row, filtered or
 *   not, for a mark that lays out the whole (a surface's grid, with holes where rows are left out)
 * @property {(state: Float32Array, target: Target) => void} apply
 * @property {(item: Float32Array) => void} [enter] make one item's state absent (zero height, zero size)
 * @property {(dt: number) => void} [tick] per-frame work, such as flowing packets
 * @property {(hit: any) => any} [tooltipRows] which tooltip channels apply to a hit, when not the chart's
 * @property {(was: Was, target: Target) => { from: Float32Array, to: Float32Array, frame: Target } | null} [tween]
 *   a mark whose items aren't independent (a line's points) builds its own tween: the states to go
 *   between and the layout drawn meanwhile. Null to leave it to the chart
 */

/**
 * What is drawn when a tween starts: the layout and state on screen, the state it was heading for,
 * the update it was heading for, and the scales it was laid out with.
 * @typedef {object} Was
 * @property {Target} shown
 * @property {Float32Array} state
 * @property {Float32Array} goal
 * @property {Target} final
 * @property {{ x?: Scale, y?: Scale, z?: Scale }} scales
 */

/** The theme's label class for values on marks. @param {MarkContext} ctx */
const valueClass = (ctx) => `phoria-value phoria-${ctx.theme}`

/**
 * The label option for an InstancedMesh or Points, from the label channel.
 * @param {MarkContext} ctx @param {'above' | 'center'} place
 */
export function labelsOf(ctx, place) {
  const c = ctx.spec.channels.label
  if (!c) return null
  const p = c.priority
  const priority = typeof p === 'function' ? p : typeof p === 'string' ? (row) => Number(row[p]) || 0 : (p ?? 0)
  // a row's text is worked out once and kept while these labels are the mark's: the frame asks for
  // every label's text every time it is drawn, and a formatted number isn't cheap to make
  /** @type {WeakMap<object, string>} */
  const texts = new WeakMap()
  const text = (/** @type {any} */ row) => {
    if (!row) return null
    if (typeof row !== 'object') return ctx.format(c, c.get(row))
    let t = texts.get(row)
    if (t === undefined) texts.set(row, t = ctx.format(c, c.get(row)))
    return t
  }
  return { text, place, className: valueClass(ctx), priority, occlude: true, overlap: ctx.overlap }
}

/** A position along a scale; bands give their centre. @param {Scale | undefined} s @param {Channel | undefined} c @param {any} row */
const pos = (s, c, row) => (s && c ? s(c.get(row)) : 0)

// --- bars ---------------------------------------------------------------------------------

/** @param {MarkContext} ctx @returns {Mark} */
export function barMark(ctx) {
  const mesh = new InstancedMesh({ geometry: boxGeometry(1), material: { roughness: 0.55 }, count: 64, labels: labelsOf(ctx, 'above') })
  mesh.count = 0
  const mark = {
    nodes: [mesh],
    layout(rows) {
      const { x, y, z } = ctx.scales, ch = ctx.spec.channels
      // bars from x to x2 fill their span, side by side as a histogram's do, unless width says otherwise
      const spans = !!ch.x2
      const share = ctx.spec.options.width ?? (spans ? 1 : 0.7)
      const w = (x.bandwidth ?? ctx.box[0] / 20) * share / (1 - 0.2)
      const d = z?.bandwidth !== undefined ? z.bandwidth * (spans ? 0.7 : share) / (1 - 0.2) : Math.min(spans ? ctx.box[0] / 12 : w, ctx.box[2] * 0.8)
      const base = y(Math.max(y.domain[0], Math.min(0, y.domain[1])))
      // stacking: running totals per x (and z), in row order
      const stacks = new Map()
      const stride = 9, state = new Float32Array(rows.length * stride)
      rows.forEach((row, i) => {
        const v = Number(ch.y.get(row)) || 0
        // from y2 to y, or up from zero
        let y0 = ch.y2 ? y(Number(ch.y2.get(row)) || 0) : base, y1 = y(v)
        if (ctx.spec.options.stack) {
          const at = stackKey(ch, row, v)
          const below = stacks.get(at) ?? 0
          y0 = y(below)
          y1 = y(below + v)
          stacks.set(at, below + v)
        }
        // a bar from x to x2: in the middle, as wide as its span
        const x0 = pos(x, ch.x, row), x1 = spans ? pos(x, ch.x2, row) : x0
        state.set([(x0 + x1) / 2, pos(z, ch.z, row), y0, y1, spans ? Math.abs(x1 - x0) * share : w, d, ...ctx.rgb(row)], i * stride)
      })
      return { rows, keys: keysOf(ctx, rows), state, stride }
    },
    apply(state, target) {
      const n = state.length / target.stride
      grow(mesh, n)
      mesh.count = n
      mesh.data = target.rows
      for (let i = 0; i < n; i++) {
        const [x, z, y0, y1, w, d, r, g, b] = state.subarray(i * 9, i * 9 + 9)
        mesh.setInstance(i, { position: [x, (y0 + y1) / 2, z], scale: [w, Math.max(1e-3, Math.abs(y1 - y0)), d], color: [r, g, b] })
      }
    },
    enter(item) {
      item[3] = item[2]
    },
  }
  return mark
}

// --- candles ------------------------------------------------------------------------------

// a close at or above the open, and below it: Tableau's green and red, as the scheme's
const UP = '#59a14f', DOWN = '#e15759'

/**
 * Candlesticks: for each row a body from its open to its close and a wick from its low to its high,
 * coloured up (close at or above open) or down. Both are boxes, instanced and keyed as bars are, so
 * candles grow in, move and stream the same way. A candle is as wide as most of the gap to its
 * neighbours (width, 0.7 by default).
 * @param {MarkContext} ctx @returns {Mark}
 */
export function candleMark(ctx) {
  const bodies = new InstancedMesh({ geometry: boxGeometry(1), material: { roughness: 0.55 }, count: 64, labels: labelsOf(ctx, 'above') })
  const wicks = new InstancedMesh({ geometry: boxGeometry(1), material: { roughness: 0.7 }, count: 64 })
  bodies.count = wicks.count = 0
  const stride = 11
  return {
    nodes: [wicks, bodies],
    layout(rows) {
      const { x, y, z } = ctx.scales, ch = ctx.spec.channels
      const colors = ctx.spec.options.candle ?? {}
      const up = Color.fromInput(colors.up ?? UP, 'chart()').toSRGB(), down = Color.fromInput(colors.down ?? DOWN, 'chart()').toSRGB()
      const xs = rows.map((row) => pos(x, ch.x, row))
      const { w, d } = spread(ctx, xs)
      const state = new Float32Array(rows.length * stride)
      rows.forEach((row, i) => {
        const open = Number(ch.open.get(row)), close = Number(ch.close.get(row))
        const o = i * stride
        state[o] = xs[i]
        state[o + 1] = pos(z, ch.z, row)
        state[o + 2] = y(open)
        state[o + 3] = y(close)
        state[o + 4] = y(Number(ch.low.get(row)))
        state[o + 5] = y(Number(ch.high.get(row)))
        state[o + 6] = w
        state[o + 7] = d
        state.set(close >= open ? up : down, o + 8)
      })
      return { rows, keys: placeKeys(ctx, rows), state, stride }
    },
    apply(state, target) {
      const n = state.length / stride
      grow(bodies, n)
      grow(wicks, n)
      bodies.count = wicks.count = n
      bodies.data = wicks.data = target.rows
      // a candle that opens and closes level (a doji) still shows its body, as a line
      const thin = ctx.box[1] * 0.004
      for (let i = 0; i < n; i++) {
        const o = i * stride
        const x = state[o], z = state[o + 1], open = state[o + 2], close = state[o + 3], low = state[o + 4], high = state[o + 5]
        const w = state[o + 6], d = state[o + 7], color = [state[o + 8], state[o + 9], state[o + 10]]
        bodies.setInstance(i, { position: [x, (open + close) / 2, z], scale: [w, Math.max(thin, Math.abs(close - open)), d], color })
        // the wick a seventh of the body's narrower side, square in section
        const s = Math.max(1e-3, Math.min(w, d) / 7)
        wicks.setInstance(i, { position: [x, (low + high) / 2, z], scale: [s, Math.max(1e-3, Math.abs(high - low)), s], color })
      }
    },
    enter(item) {
      // a new candle grows out of the middle of its body
      const mid = (item[2] + item[3]) / 2
      item[2] = item[3] = item[4] = item[5] = mid
    },
  }
}

// --- box plots ----------------------------------------------------------------------------

/**
 * Box plots: for each row a box from its q1 to its q3, a darker slab across it at the median, and a
 * whisker from its min to its max with a small plate at each end - all boxes, instanced and keyed as
 * candles are (by x and z), so they grow in from the median, move and stream the same way. Coloured
 * by color, as bars are; as wide as width (0.5) of the band, or of the gap to the next on a number or
 * time axis.
 * @param {MarkContext} ctx @returns {Mark}
 */
export function boxMark(ctx) {
  const box = () => new InstancedMesh({ geometry: boxGeometry(1), material: { roughness: 0.6 }, count: 64 })
  const whiskers = box(), lows = box(), highs = box(), medians = box()
  const boxes = new InstancedMesh({ geometry: boxGeometry(1), material: { roughness: 0.55 }, count: 64, labels: labelsOf(ctx, 'above') })
  const parts = [whiskers, lows, highs, boxes, medians]
  for (const p of parts) p.count = 0
  const stride = 12
  const color = [0, 0, 0], dark = [0, 0, 0]
  return {
    nodes: parts,
    layout(rows) {
      const { x, y, z } = ctx.scales, ch = ctx.spec.channels
      const xs = rows.map((row) => pos(x, ch.x, row))
      // half the band: a box plot is read by its height, and wider ones crowd
      const { w, d } = spread(ctx, xs, 0.5)
      const state = new Float32Array(rows.length * stride)
      rows.forEach((row, i) => {
        const o = i * stride
        state[o] = xs[i]
        state[o + 1] = pos(z, ch.z, row)
        for (let k = 0; k < 5; k++) state[o + 2 + k] = y(Number(ch[FIVE[k]].get(row)))
        state[o + 7] = w
        state[o + 8] = d
        state.set(ctx.rgb(row), o + 9)
      })
      return { rows, keys: placeKeys(ctx, rows), state, stride }
    },
    apply(state, target) {
      const n = state.length / stride
      for (const p of parts) {
        grow(p, n)
        p.count = n
        p.data = target.rows
      }
      // a box with its quartiles level still shows, as a slab
      const thin = ctx.box[1] * 0.004
      for (let i = 0; i < n; i++) {
        const o = i * stride
        const x = state[o], z = state[o + 1], min = state[o + 2], q1 = state[o + 3], median = state[o + 4], q3 = state[o + 5], max = state[o + 6]
        const w = state[o + 7], d = state[o + 8]
        color[0] = state[o + 9]
        color[1] = state[o + 10]
        color[2] = state[o + 11]
        // the median a shade of the box's own colour, so it reads on either theme
        dark[0] = color[0] * 0.35
        dark[1] = color[1] * 0.35
        dark[2] = color[2] * 0.35
        // the whisker a sixteenth of the box's narrower side, square in section; its end plates half
        // the box's size, and as thick as the whisker is wide
        const s = Math.max(1e-3, Math.min(w, d) / 16)
        whiskers.setInstance(i, { position: [x, (min + max) / 2, z], scale: [s, Math.max(1e-3, Math.abs(max - min)), s], color })
        lows.setInstance(i, { position: [x, min, z], scale: [w * 0.5, s, d * 0.5], color })
        highs.setInstance(i, { position: [x, max, z], scale: [w * 0.5, s, d * 0.5], color })
        boxes.setInstance(i, { position: [x, (q1 + q3) / 2, z], scale: [w, Math.max(thin, Math.abs(q3 - q1)), d], color })
        // a little proud of the box all round, so it shows on every side
        medians.setInstance(i, { position: [x, median, z], scale: [w * 1.03, Math.max(thin, s * 0.6), d * 1.03], color: dark })
      }
    },
    enter(item) {
      // a new box grows out from its median
      item[2] = item[3] = item[5] = item[6] = item[4]
    },
  }
}

const FIVE = ['min', 'q1', 'median', 'q3', 'max']

/**
 * How wide and deep a candle or a box is: width (by default share) of its band - or, on a number or time axis, of
 * the usual gap between neighbours - and as deep as it is wide, or 0.7 of a z band.
 * @param {MarkContext} ctx @param {number[]} xs the rows' x positions @param {number} [share]
 */
function spread(ctx, xs, share = 0.7) {
  const { x, z } = ctx.scales
  let gap = ctx.box[0] / 20
  if (x.bandwidth !== undefined) gap = x.bandwidth / (1 - 0.2)
  else {
    const sorted = [...new Set(xs)].sort((a, b) => a - b)
    const gaps = sorted.slice(1).map((v, i) => v - sorted[i]).sort((a, b) => a - b)
    if (gaps.length) gap = gaps[gaps.length >> 1]
  }
  const w = gap * (ctx.spec.options.width ?? share)
  const d = z?.bandwidth !== undefined ? z.bandwidth * share / (1 - 0.2) : Math.min(w, ctx.box[2] * 0.8)
  return { w, d }
}

/**
 * A candle or a box stands for its place on x (and z) - a period, a category - so unless a key or id
 * says otherwise it is keyed by that: a window sliding on keeps each where it is rather than sliding
 * it into the next.
 * @param {MarkContext} ctx @param {any[]} rows
 */
function placeKeys(ctx, rows) {
  const ch = ctx.spec.channels
  if (ch.key || (rows.length && rows[0] && 'id' in rows[0])) return keysOf(ctx, rows)
  const at = (/** @type {any} */ v) => (v instanceof Date ? v.getTime() : v)
  return rows.map((r) => (ch.z ? `${at(ch.x.get(r))}|${at(ch.z.get(r))}` : at(ch.x.get(r))))
}

/** Keys for transitions: the key channel, an id field, or nothing (match by order). @param {MarkContext} ctx @param {any[]} rows */
function keysOf(ctx, rows) {
  const k = ctx.spec.channels.key
  if (k) return rows.map((r) => k.get(r))
  if (rows.length && rows[0] && 'id' in rows[0]) return rows.map((r) => r.id)
  return rows.map((_, i) => i)
}

// --- points -------------------------------------------------------------------------------

/** @param {MarkContext} ctx @returns {Mark} */
export function pointMark(ctx) {
  const sized = !!ctx.spec.channels.size?.field
  const unit = Math.min(...ctx.box) / 40
  const opacity = ctx.spec.channels.opacity?.value
  const material = { roughness: 0.4, ...(opacity !== undefined ? { opacity } : {}) }
  /** @type {any} */
  const node = sized
    ? new InstancedMesh({ geometry: icosphere({ radius: 1, detail: 1 }), material, count: 64, labels: labelsOf(ctx, 'above') })
    // dots with a darker rim, so each one reads where they crowd together - drawn furthest first, so
    // each blends over the ones behind it
    : new Points({ geometry: emptyPoints(64), material: { size: ctx.spec.channels.size?.value ?? unit * 1.4, vertexColors: true, map: dot(), depthWrite: false, ...material },
      sort: true, labels: labelsOf(ctx, 'above') })
  if (sized) node.count = 0
  const mark = {
    nodes: [node],
    layout(rows) {
      const { x, y, z } = ctx.scales, ch = ctx.spec.channels
      const stride = sized ? 7 : 6, state = new Float32Array(rows.length * stride)
      // written straight into the state, a row at a time - no array is made for each row
      rows.forEach((row, i) => {
        let o = i * stride
        state[o++] = pos(x, ch.x, row)
        state[o++] = pos(y, ch.y, row)
        state[o++] = pos(z, ch.z, row)
        if (sized) state[o++] = ctx.size(ch.size.get(row))
        const rgb = ctx.rgb(row)
        state[o] = rgb[0]
        state[o + 1] = rgb[1]
        state[o + 2] = rgb[2]
      })
      return { rows, keys: keysOf(ctx, rows), state, stride }
    },
    apply(state, target) {
      const n = state.length / target.stride
      node.data = target.rows
      if (sized) {
        grow(node, n)
        node.count = n
        for (let i = 0; i < n; i++) {
          const [x, y, z, s, r, g, b] = state.subarray(i * 7, i * 7 + 7)
          node.setInstance(i, { position: [x, y, z], scale: Math.max(1e-4, s), color: [r, g, b] })
        }
        return
      }
      const geometry = node.geometry
      if (n > geometry.vertexCount) node.geometry = emptyPoints(n * 2)
      const p = node.geometry.positions, c = node.geometry.colors
      for (let i = 0; i < n; i++) {
        p.set(state.subarray(i * 6, i * 6 + 3), i * 3)
        c.set(state.subarray(i * 6 + 3, i * 6 + 6), i * 3)
      }
      node.geometry.drawCount = n
      node.geometry.needsUpdate()
      if (node.geometry !== geometry) geometry.dispose()
    },
    enter(item) {
      // points rise from the floor; sized points grow from nothing
      if (sized) item[3] = 0
      else item[1] = 0
    },
  }
  return mark
}

/** @type {Texture | null} */
let dotTexture = null

/**
 * A dot: a white disc whose outer part darkens to a rim, with a soft edge - pixels of its own, so
 * charts need no canvas to make it. Shared by every scatter.
 */
function dot() {
  if (dotTexture) return dotTexture
  const size = 64, data = new Uint8Array(size * size * 4), r = size / 2
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - r, y + 0.5 - r) / r
      // the colour full to 0.78 of the radius, then down to 0.62 at the edge; alpha soft over the last pixel and a half
      const shade = d < 0.78 ? 1 : 1 - (d - 0.78) / 0.22 * 0.38
      const alpha = Math.min(1, Math.max(0, (1 - d) * r / 1.5))
      const o = (y * size + x) * 4
      data[o] = data[o + 1] = data[o + 2] = Math.round(shade * 255)
      data[o + 3] = Math.round(alpha * 255)
    }
  }
  return (dotTexture = new Texture({ image: { data, width: size, height: size } }))
}

/** @param {number} n */
function emptyPoints(n) {
  const g = new Geometry({ positions: new Float32Array(n * 3), colors: new Float32Array(n * 3) })
  g.drawCount = 0
  return g
}

// --- lines and areas ----------------------------------------------------------------------

/**
 * A vertex's place and colour into a geometry's arrays.
 * @param {Float32Array} p @param {Float32Array} c @param {number} v @param {number} x @param {number} y @param {number} z
 * @param {number} r @param {number} g @param {number} b
 */
function put(p, c, v, x, y, z, r, g, b) {
  const o = v * 3
  p[o] = x; p[o + 1] = y; p[o + 2] = z
  c[o] = r; c[o + 1] = g; c[o + 2] = b
}

/** @param {MarkContext} ctx @param {boolean} area @returns {Mark} */
export function lineMark(ctx, area) {
  const lines = new Lines({ geometry: new Geometry({ positions: [0, 0, 0, 0, 0, 0] }), material: { width: 2.5, vertexColors: true }, pickable: false })
  const dots = new Points({ geometry: emptyPoints(8), material: { size: 7, sizeAttenuation: false, vertexColors: true }, labels: labelsOf(ctx, 'above') })
  const fill = area ? new Mesh({ geometry: new Geometry({ positions: [0, 0, 0, 0, 0, 0, 0, 0, 0] }), material: { vertexColors: true, opacity: 0.55, doubleSided: true, unlit: true }, pickable: false }) : null
  // a long series' buckets of x (decimate.js): their width kept from one layout to the next
  let bucket = { kind: '', width: 0 }
  /** @type {any[]} the rows behind the dots drawn, in their order: one list, written again each frame */
  const dotRows = []
  return {
    nodes: fill ? [fill, lines, dots] : [lines, dots],
    layout(rows) {
      const { x, y, z } = ctx.scales, ch = ctx.spec.channels
      // series by colour, detail or z field; each in x order
      const by = seriesChannel(ch)
      // each row's x read once - a date channel makes a Date a read - and where it lands
      const n = rows.length
      const xvs = new Array(n), xws = new Float64Array(n)
      /** @type {Map<string, number[]>} */
      const groups = new Map()
      if (by) {
        for (let r = 0; r < n; r++) {
          const row = rows[r]
          const xv = ch.x.get(row)
          xvs[r] = xv
          xws[r] = x(xv)
          const k = String(by.get(row))
          let g = groups.get(k)
          if (!g) groups.set(k, (g = []))
          g.push(r)
        }
      } else if (n) {
        // one series: every row, as they come
        const all = new Array(n)
        for (let r = 0; r < n; r++) {
          const xv = ch.x.get(rows[r])
          xvs[r] = xv
          xws[r] = x(xv)
          all[r] = r
        }
        groups.set('', all)
      }
      // in order along the x axis, whatever its type (numbers, dates or categories) - as a stream's
      // rows already are, which a walk along them finds for less than a sort would
      const names = [...groups.keys()]
      const order = [...groups.values()].map((g) => {
        for (let i = 1; i < g.length; i++) if (!(xws[g[i - 1]] <= xws[g[i]])) return g.sort((a, b) => xws[a] - xws[b])
        return g
      })
      const lengths = order.map((g) => g.length)
      // each point keyed by its x within its series, so a window that slides tweens as a scroll
      // (scrollTween); the same x twice in a series is told apart by its order. Numbers and dates
      // with no x twice go in a typed array (no object a key), and scrollTween walks them in order
      /** @type {any[] | Float64Array} */
      let keys = new Float64Array(n)
      let typed = true
      for (let s = 0, w = 0; s < order.length && typed; s++) {
        const g = order[s]
        let last = NaN
        for (let e = 0; e < g.length; e++) {
          const xv = xvs[g[e]]
          const key = xv instanceof Date ? xv.getTime() : xv
          if (typeof key !== 'number' || key === last) {
            typed = false
            break
          }
          keys[w++] = last = key
        }
      }
      if (!typed) {
        keys = []
        for (const g of order) {
          let last = null, repeat = 0
          for (const r of g) {
            const xv = xvs[r]
            const key = xv instanceof Date ? xv.getTime() : xv
            // a repeat follows its twin, the series being in x order
            repeat = key === last ? repeat + 1 : 0
            keys.push(repeat ? `${key}\u0001${repeat}` : key)
            last = key
          }
        }
      }
      // stacked areas: each series sits on the running total at its x
      const stack = ctx.spec.options.stack
      const totals = new Map()
      // every x any series has, in order along the axis: a series without a point at one of them, but
      // drawn across it, still holds up the series above there - at its line's height (stackGaps)
      const xs = stack && order.length > 1 ? stackXs(order, xws, xvs) : null
      const ordered = new Array(n), from = new Uint32Array(n)
      const state = new Float32Array(n * 4)
      let i = 0
      for (let s = 0; s < order.length; s++) {
        const g = order[s]
        if (xs) stackGaps(ch, rows, g, xws, xs, totals)
        for (let e = 0; e < g.length; e++) {
          const r = g[e]
          const row = rows[r], v = Number(ch.y.get(row)) || 0
          let below = 0
          if (stack) {
            const at = stackKey(ch, row, v)
            below = totals.get(at) ?? 0
            totals.set(at, below + v)
          }
          // an area fills down to y2 - the other edge of a band - or to what's below it
          const o = i * 4
          state[o] = xws[r]
          state[o + 1] = y(below + v)
          state[o + 2] = pos(z, ch.z, row)
          state[o + 3] = ch.y2 ? y(Number(ch.y2.get(row)) || 0) : y(below)
          ordered[i] = row
          from[i++] = r
        }
      }
      // a long series drawn as the lowest and highest point in each bucket of x - after the stack's
      // totals, which need every point
      let out = { rows: ordered, keys, state, lengths }
      const kind = x?.kind
      if (ctx.spec.options.decimate !== false && (kind === 'linear' || kind === 'log' || kind === 'time') && lengths.some((len) => len > DECIMATE_OVER)) {
        if (bucket.kind !== kind) bucket = { kind, width: 0 }
        const [d0, d1] = x.domain
        bucket.width = bucketWidth(Math.abs(along(kind, d1) - along(kind, d0)), bucket.width)
        const cut = decimate(lengths, (j) => along(kind, xvs[from[j]]), state, 4, bucket.width)
        if (cut) out = picked(out, cut)
      }
      // dense series get smaller dots, so the line still reads - decided by the data, not by a scroll's
      // frames, which carry a point or two more on their way out
      const dense = lengths.some((len) => len > 40)
      return { rows: out.rows, keys: out.keys, state: out.state, stride: 4, shape: { lengths: out.lengths, colors: order.map((g) => ctx.rgb(rows[g[0]])), series: names, clip: xClip(x), dense,
        ramp: !!ch.color?.field && ch.color.type === 'quantitative' } }
    },
    tween(was, target) {
      return scrollTween(was, target, ctx.scales)
    },
    apply(state, target) {
      const { lengths, colors, clip, ramp } = target.shape
      const n = state.length / 4
      // kept geometry, written in place: a segment (two vertices) a point at most, a dot a point, and
      // for an area four vertices and six indices a segment
      const L = lines.geometry = room(lines.geometry, 2 * n)
      const D = dots.geometry = room(dots.geometry, n)
      // (indexed even with no points yet: room for one quad's indices at least)
      const F = fill ? (fill.geometry = room(fill.geometry, 4 * n, { indices: Math.max(6, 6 * n) })) : null
      const lp = L.positions, lc = /** @type {Float32Array} */ (L.colors), dp = D.positions, dc = /** @type {Float32Array} */ (D.colors)
      const fp = F ? F.positions : lp, fc = F ? /** @type {Float32Array} */ (F.colors) : lc, fi = F ? /** @type {Uint32Array} */ (F.indices) : null
      const all = target.rows
      let lv = 0, dv = 0, fv = 0, fx = 0
      // what is drawn is cut at the ends of the x axis: a scrolling line slides out of the box at one
      // end and in at the other, rather than through its walls
      const lo = clip ? clip[0] : -Infinity, hi = clip ? clip[1] : Infinity
      let i = 0
      for (let s = 0; s < lengths.length; s++) {
        // (the series' colour read once, not a vertex - unless coloured by a number, a ramp along it:
        // each point its own colour, and a segment blending from the one before)
        const len = lengths[s]
        let cr = colors[s][0], cg = colors[s][1], cb = colors[s][2], qr = cr, qg = cg, qb = cb
        for (let k = 0; k < len; k++, i++) {
          const o = i * 4
          const px = state[o], py = state[o + 1], pz = state[o + 2], base = state[o + 3]
          if (ramp) {
            qr = cr; qg = cg; qb = cb
            if (all[i] !== undefined) {
              const c = ctx.rgb(all[i])
              cr = c[0]; cg = c[1]; cb = c[2]
            }
            if (k === 0) { qr = cr; qg = cg; qb = cb }
          }
          if (px >= lo && px <= hi) {
            put(dp, dc, dv, px, py, pz, cr, cg, cb)
            dotRows[dv++] = all[i]
          }
          if (k === 0) continue
          let ax = state[o - 4], ay = state[o - 3], az = state[o - 2], ab = state[o - 1]
          let bx = px, by = py, bz = pz, bb = base
          // the segment's part inside the axis
          if ((ax < lo && bx < lo) || (ax > hi && bx > hi)) continue
          const t0 = ax < lo ? (lo - ax) / (bx - ax) : ax > hi ? (hi - ax) / (bx - ax) : 0
          const t1 = bx < lo ? (lo - ax) / (bx - ax) : bx > hi ? (hi - ax) / (bx - ax) : 1
          if (t0 !== 0 || t1 !== 1) {
            const x0 = ax, y0 = ay, z0 = az, b0 = ab, dx = bx - ax, dy = by - ay, dz = bz - az, db = bb - ab
            ax = x0 + dx * t0; ay = y0 + dy * t0; az = z0 + dz * t0; ab = b0 + db * t0
            bx = x0 + dx * t1; by = y0 + dy * t1; bz = z0 + dz * t1; bb = b0 + db * t1
          }
          put(lp, lc, lv++, ax, ay, az, qr, qg, qb)
          put(lp, lc, lv++, bx, by, bz, cr, cg, cb)
          if (fi) {
            // a quad from the line down to its base
            put(fp, fc, fv, ax, ay, az, qr, qg, qb)
            put(fp, fc, fv + 1, ax, ab, az, qr, qg, qb)
            put(fp, fc, fv + 2, bx, by, bz, cr, cg, cb)
            put(fp, fc, fv + 3, bx, bb, bz, cr, cg, cb)
            fi[fx] = fv; fi[fx + 1] = fv + 1; fi[fx + 2] = fv + 2; fi[fx + 3] = fv + 1; fi[fx + 4] = fv + 3; fi[fx + 5] = fv + 2
            fv += 4
            fx += 6
          }
        }
      }
      written(L, lv)
      written(D, dv)
      if (F) written(F, fv, fx)
      dots.material.size = target.shape.dense ? 4 : 7
      if (dotRows.length > dv) dotRows.length = dv
      dots.data = dotRows
    },
  }
}

/**
 * The points decimate() kept of a line's layout.
 * @param {{ rows: any[], keys: any[] | Float64Array, state: Float32Array }} all
 * @param {{ keep: Uint32Array, lengths: number[] }} cut
 */
function picked(all, { keep, lengths }) {
  const m = keep.length, rows = new Array(m), keys = all.keys instanceof Float64Array ? new Float64Array(m) : new Array(m), state = new Float32Array(m * 4)
  for (let p = 0; p < m; p++) {
    const j = keep[p]
    rows[p] = all.rows[j]
    keys[p] = all.keys[j]
    state[p * 4] = all.state[j * 4]; state[p * 4 + 1] = all.state[j * 4 + 1]; state[p * 4 + 2] = all.state[j * 4 + 2]; state[p * 4 + 3] = all.state[j * 4 + 3]
  }
  return { rows, keys, state, lengths }
}

/**
 * Every x the series have, by where it lands, in order: [where, value].
 * @param {number[][]} order each series' rows, in x order @param {Float64Array} xws @param {any[]} xvs
 * @returns {[number, any][]}
 */
function stackXs(order, xws, xvs) {
  /** @type {Map<number, any>} */
  const all = new Map()
  for (const g of order) for (const r of g) if (!all.has(xws[r])) all.set(xws[r], xvs[r])
  return [...all].sort((a, b) => a[0] - b[0])
}

/**
 * A stacked series' share at the xs it has no point at, between its first and last: its line's
 * height there, added to the running totals - so the series above sits on the line as drawn, rather
 * than dropping to what is below it at that x.
 * @param {any} ch @param {any[]} rows @param {number[]} g the series' rows, in x order
 * @param {Float64Array} xws @param {[number, any][]} xs @param {Map<string, number>} totals
 */
function stackGaps(ch, rows, g, xws, xs, totals) {
  if (g.length < 2) return
  const lo = xws[g[0]], hi = xws[g[g.length - 1]]
  let k = 0
  for (const [at, xv] of xs) {
    if (at <= lo || at >= hi) continue
    while (k < g.length - 2 && xws[g[k + 1]] < at) k++
    const a = g[k], b = g[k + 1]
    if (xws[a] === at || xws[b] === at) continue
    const va = Number(ch.y.get(rows[a])) || 0, vb = Number(ch.y.get(rows[b])) || 0
    const v = va + (vb - va) * (at - xws[a]) / (xws[b] - xws[a])
    // the key the rows at that x would have (stackKey): its x, the series' depth, the sign
    const key = `${xv instanceof Date ? xv.getTime() : xv}|${ch.z ? ch.z.get(rows[a]) : ''}|${v < 0 ? '-' : '+'}`
    totals.set(key, (totals.get(key) ?? 0) + v)
  }
}

/** A line target's points by series, then key: the index of each. @param {Target} t */
function byKey(t) {
  /** @type {Map<string, Map<any, number>>} */
  const out = new Map()
  let i = 0
  const keys = /** @type {any[] | Float64Array} */ (t.keys)
  t.shape.lengths.forEach((/** @type {number} */ n, /** @type {number} */ k) => {
    const m = new Map()
    out.set(t.shape.series[k], m)
    for (let e = i + n; i < e; i++) m.set(keys[i], i)
  })
  return out
}

/** The x axis's ends, to cut a line at - for a scale of numbers or dates; null for categories. @param {Scale | undefined} x */
function xClip(x) {
  if (!x?.invert || !x.range) return null
  const [a, b] = x.range
  return [Math.min(a, b), Math.max(a, b)]
}

/**
 * Whether a line target's keys can be walked in order: numbers in a typed array, each series' rising.
 * @param {Target} t
 */
function rising(t) {
  const keys = t.keys, lengths = t.shape.lengths
  if (!(keys instanceof Float64Array)) return false
  let i = 0
  for (let k = 0; k < lengths.length; k++) {
    for (let first = i, e = i + lengths[k]; i < e; i++) {
      // (a NaN - no date - equals nothing, itself included: such keys are looked up instead)
      if (keys[i] !== keys[i] || (i > first && !(keys[i] > keys[i - 1]))) return false
    }
  }
  return true
}

/** A line target's series by name: where each one's points start and end. @param {Target} t */
function spans(t) {
  /** @type {Map<string, [number, number]>} */
  const out = new Map()
  let i = 0
  for (let k = 0; k < t.shape.lengths.length; k++) out.set(t.shape.series[k], [i, (i += t.shape.lengths[k])])
  return out
}

/**
 * scrollTween's matching, for keys that rise along each series (rising()): the three walked together,
 * with no table of keys made.
 * @param {Target} shown @param {Target} final @param {Target} target
 * @param {Int32Array} onScreen @param {number[]} leaving @param {number[]} leavingSeries
 */
function matchWalked(shown, final, target, onScreen, leaving, leavingSeries) {
  const sk = /** @type {Float64Array} */ (shown.keys), fk = /** @type {Float64Array} */ (final.keys), tk = /** @type {Float64Array} */ (target.keys)
  const heading = spans(final), now = spans(target)
  let i = 0
  for (let k = 0; k < shown.shape.lengths.length; k++) {
    const name = shown.shape.series[k], e = i + shown.shape.lengths[k]
    const f = heading.get(name), t = now.get(name)
    if (!f) {
      i = e
      continue
    }
    let fp = f[0], tp = t ? t[0] : 0
    const fe = f[1], te = t ? t[1] : 0
    for (; i < e; i++) {
      const key = sk[i]
      while (fp < fe && fk[fp] < key) fp++
      // already on its way out: gone
      if (fp >= fe || fk[fp] !== key) continue
      while (tp < te && tk[tp] < key) tp++
      if (tp < te && tk[tp] === key) onScreen[tp] = i
      else {
        leaving.push(i)
        leavingSeries.push(k)
      }
    }
  }
}

/**
 * scrollTween's matching, by tables of keys - any keys, in any order.
 * @param {Target} shown @param {Target} final @param {Target} target
 * @param {Int32Array} onScreen @param {number[]} leaving @param {number[]} leavingSeries
 */
function matchLookedUp(shown, final, target, onScreen, leaving, leavingSeries) {
  const heading = byKey(final), now = byKey(target)
  const sk = /** @type {any[] | Float64Array} */ (shown.keys), tk = /** @type {any[] | Float64Array} */ (target.keys)
  /** @type {Map<string, Map<any, number>>} what is on screen and not already going, by series and key */
  const before = new Map()
  let i = 0
  for (let k = 0; k < shown.shape.lengths.length; k++) {
    const name = shown.shape.series[k], going = heading.get(name), kept = now.get(name)
    const here = new Map()
    before.set(name, here)
    for (let e = i + shown.shape.lengths[k]; i < e; i++) {
      const key = sk[i]
      if (!going?.has(key)) continue
      here.set(key, i)
      if (!kept?.has(key)) {
        leaving.push(i)
        leavingSeries.push(k)
      }
    }
  }
  i = 0
  for (let k = 0; k < target.shape.lengths.length; k++) {
    const here = before.get(target.shape.series[k])
    for (let e = i + target.shape.lengths[k]; i < e; i++) onScreen[i] = here?.get(tk[i]) ?? -1
  }
}

/**
 * A line's or area's tween, point by point by key, as a scroll: a point kept moves from where it is
 * drawn to its new place; a new one starts where the old axes would have put it - off the end of the
 * box when the window has slid, so it slides in with the rest - and one leaving goes where the new
 * axes put it, off the other end. Each series is drawn through its points, kept, new and leaving, in
 * x order, and cut at the box's ends (lineMark's apply). Null - the chart's own tween - where the
 * axes can't be read back (categories) or nothing was drawn before.
 * @param {Was} was @param {Target} target @param {{ x?: Scale, y?: Scale }} scales the new axes
 * @returns {{ from: Float32Array, to: Float32Array, frame: Target } | null}
 */
export function scrollTween(was, target, scales) {
  const { shown, state: cur, goal, final } = was
  const ox = was.scales.x, oy = was.scales.y, nx = scales.x, ny = scales.y
  if (!shown.keys || !final.keys || shown.stride !== 4 || !ox?.invert || !oy?.invert || !nx?.invert || !ny?.invert || !shown.shape?.series) return null
  const oxi = ox.invert, oyi = oy.invert, nxi = nx.invert, nyi = ny.invert
  const keys = /** @type {any[] | Float64Array} */ (target.keys), n = keys.length
  // what is on screen now, matched by series and key - but not a point that was already on its way
  // out (not in what was being headed for): it has gone. Where each of the target's points is on
  // screen (-1: it is new), and the points on screen that leave, each with its series there
  const onScreen = new Int32Array(n).fill(-1)
  /** @type {number[]} */
  const leaving = []
  /** @type {number[]} */
  const leavingSeries = []
  if (rising(shown) && rising(final) && rising(target)) matchWalked(shown, final, target, onScreen, leaving, leavingSeries)
  else matchLookedUp(shown, final, target, onScreen, leaving, leavingSeries)
  // the target's points first, then any leaving, each as an index into from and to
  const count = n + leaving.length
  const from = new Float32Array(count * 4), to = new Float32Array(count * 4)
  to.set(target.state)
  for (let p = 0; p < n; p++) {
    const j = onScreen[p]
    const o = p * 4
    if (j >= 0) {
      from[o] = cur[j * 4]; from[o + 1] = cur[j * 4 + 1]; from[o + 2] = cur[j * 4 + 2]; from[o + 3] = cur[j * 4 + 3]
    } else {
      // new: where the old axes put it
      from[o] = ox(nxi(to[o])); from[o + 1] = oy(nyi(to[o + 1])); from[o + 2] = to[o + 2]; from[o + 3] = oy(nyi(to[o + 3]))
    }
  }
  if (!leaving.length) return { from, to, frame: { ...target, state: to } }
  // leaving: from where it is drawn to where the new axes put what it was heading for
  const names = [...target.shape.series], colors = [...target.shape.colors]
  const slot = new Map(names.map((name, k) => [name, k]))
  /** @type {number[][]} leaving points' indices, by the frame's series */
  const out = names.map(() => [])
  for (let e = 0; e < leaving.length; e++) {
    const j = leaving[e], o = (n + e) * 4
    from[o] = cur[j * 4]; from[o + 1] = cur[j * 4 + 1]; from[o + 2] = cur[j * 4 + 2]; from[o + 3] = cur[j * 4 + 3]
    to[o] = nx(oxi(goal[j * 4])); to[o + 1] = ny(oyi(goal[j * 4 + 1])); to[o + 2] = goal[j * 4 + 2]; to[o + 3] = ny(oyi(goal[j * 4 + 3]))
    const name = shown.shape.series[leavingSeries[e]]
    let k = slot.get(name)
    if (k === undefined) {
      slot.set(name, (k = names.length))
      names.push(name)
      colors.push(shown.shape.colors[leavingSeries[e]])
      out.push([])
    }
    out[k].push(n + e)
  }
  // each series' points in x order: the target's are already; the leaving merged in among them
  const order = new Uint32Array(count), lengths = []
  let w = 0, start = 0
  for (let k = 0; k < names.length; k++) {
    const len = k < target.shape.lengths.length ? target.shape.lengths[k] : 0
    const going = out[k].length > 1 ? out[k].sort((p, q) => to[p * 4] - to[q * 4]) : out[k]
    let t = start, g = 0
    const end = start + len
    while (t < end || g < going.length) {
      if (g >= going.length || (t < end && to[t * 4] <= to[going[g] * 4])) order[w++] = t++
      else order[w++] = going[g++]
    }
    start = end
    lengths.push(len + going.length)
  }
  const sk = /** @type {any[] | Float64Array} */ (shown.keys)
  const f = new Float32Array(count * 4), tt = new Float32Array(count * 4)
  const rows = new Array(count), frameKeys = keys instanceof Float64Array && sk instanceof Float64Array ? new Float64Array(count) : new Array(count)
  for (let p = 0; p < count; p++) {
    const q = order[p], a = q * 4, b = p * 4
    f[b] = from[a]; f[b + 1] = from[a + 1]; f[b + 2] = from[a + 2]; f[b + 3] = from[a + 3]
    tt[b] = to[a]; tt[b + 1] = to[a + 1]; tt[b + 2] = to[a + 2]; tt[b + 3] = to[a + 3]
    rows[p] = q < n ? target.rows[q] : shown.rows[leaving[q - n]]
    frameKeys[p] = q < n ? keys[q] : sk[leaving[q - n]]
  }
  return { from: f, to: tt, frame: { ...target, rows, keys: frameKeys, state: tt, shape: { ...target.shape, lengths, colors, series: names } } }
}
/** A new geometry in place of an old one, freeing the old one's GPU copy. @param {Geometry} old @param {any} options */
function replace(old, options) {
  old.dispose()
  return new Geometry(options)
}

/**
 * The same geometry with new values, when they fit it - as many vertices and indices as it has, and
 * normals exactly when it has them - so a surface redrawn every frame (time, a tween) keeps its GPU
 * buffers rather than making new ones; otherwise a new geometry, as replace().
 * @param {Geometry} old @param {{ positions: Float32Array, normals?: Float32Array, colors: Float32Array, indices: Uint32Array }} options
 */
function refill(old, options) {
  const { positions, normals, colors, indices } = options
  const fits = old.positions.length === positions.length && old.colors?.length === colors.length && old.indices?.length === indices.length &&
    (normals ? old.hasNormals : !old.hasNormals)
  if (!fits) return replace(old, options)
  const oldColors = /** @type {Float32Array} */ (old.colors), oldIndices = /** @type {Uint16Array | Uint32Array} */ (old.indices)
  old.positions.set(positions)
  oldColors.set(colors)
  oldIndices.set(indices)
  if (normals) old.normals.set(normals)
  return old.needsUpdate()
}

// --- surfaces -----------------------------------------------------------------------------

/** @param {MarkContext} ctx @returns {Mark} */
export function surfaceMark(ctx) {
  const mesh = new Mesh({ geometry: new Geometry({ positions: [0, 0, 0, 0, 0, 0, 0, 0, 0] }), material: { vertexColors: true, roughness: 0.6, doubleSided: true } })
  // contour lines, on the surface or under it: faint, in the theme's ink, unless given a colour
  const contours = ctx.spec.options.contours || null
  const ink = contours?.color ?? (ctx.theme === 'light' ? '#1b1c22' : '#ffffff')
  const lines = contours ? new Lines({ geometry: new Geometry({ positions: [0, 0, 0, 0, 0, 0] }), material: { color: ink, opacity: contours.color ? 1 : 0.5, width: 1.25 }, pickable: false }) : null
  /**
   * A grid's state from its rows in order, nx along and nz across: position and colour a point,
   * and - for a function's surface, which brings its normals in data units - the normal in world
   * space (each axis's units per data unit), so shading follows the function: three more numbers a point.
   * @param {any[]} rows @param {number} nx @param {number} nz @param {Float32Array | null} [normals] three a row
   * @param {Set<any> | null} [shown] the rows drawn, when some are filtered out: the others are holes
   * @returns {Target}
   */
  const gridTarget = (rows, nx, nz, normals = null, shown = null) => {
    const { x, y, z } = ctx.scales, ch = ctx.spec.channels
    const lit = !!normals && normals.length === rows.length * 3, stride = lit ? 9 : 6
    const kx = x(1) - x(0), ky = y(1) - y(0), kz = z(1) - z(0)
    const state = new Float32Array(rows.length * stride)
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], o = i * stride, rgb = ctx.rgb(row)
      state[o] = x(ch.x.get(row)); state[o + 1] = y(Number(ch.y.get(row)) || 0); state[o + 2] = z(ch.z.get(row))
      state[o + 3] = rgb[0]; state[o + 4] = rgb[1]; state[o + 5] = rgb[2]
      if (!lit) continue
      // a normal scales by the other two axes' units, as the cross product of the scaled tangents does.
      // z's scale runs backwards, which flips the normal just as it flips the triangles' winding, so
      // the normal faces the way the triangles do - the side two-sided shading turns to the viewer
      const n = /** @type {Float32Array} */ (normals), m = i * 3
      const nx0 = n[m] * ky * kz, ny0 = n[m + 1] * kx * kz, nz0 = n[m + 2] * kx * ky, l = Math.hypot(nx0, ny0, nz0) || 1
      state[o + 6] = nx0 / l; state[o + 7] = ny0 / l; state[o + 8] = nz0 / l
    }
    const holes = shown ? Uint8Array.from(rows, (r) => (shown.has(r) ? 0 : 1)) : null
    return { rows, keys: null, state, stride, shape: { nx, nz, holes } }
  }
  /** Position, colour and normal a row into the mesh's arrays. @param {Float32Array} state @param {number} stride @param {number} n */
  const unpack = (state, stride, n) => {
    const positions = new Float32Array(n * 3), colors = new Float32Array(n * 3), normals = stride === 9 ? new Float32Array(n * 3) : null
    for (let i = 0; i < n; i++) {
      const o = i * stride, q = i * 3
      positions[q] = state[o]; positions[q + 1] = state[o + 1]; positions[q + 2] = state[o + 2]
      colors[q] = state[o + 3]; colors[q + 1] = state[o + 4]; colors[q + 2] = state[o + 5]
      if (normals) { normals[q] = state[o + 6]; normals[q + 1] = state[o + 7]; normals[q + 2] = state[o + 8] }
    }
    return { positions, colors, normals }
  }
  return {
    nodes: lines ? [mesh, lines] : [mesh],
    layout(shownRows, rows = shownRows) {
      const ch = ctx.spec.channels
      // the grid is laid out from every row; those filtered or toggled out are holes in it
      const shown = shownRows.length < rows.length ? new Set(shownRows) : null
      // a function's rows - heights or a parametric surface - come in grid order already, z across
      // and x along (for a parametric one its x and z are where the points are, not the grid's lines)
      const sampled = ctx.spec.grid
      // the surface where a function is at a level: its rows are its triangles' corners, joined as
      // its mesh says - as a grid of none across, so that it only tweens to one of as many corners
      // joined the same way (a change of colour), and otherwise is replaced
      const joined = ctx.spec.mesh
      if (joined) {
        const target = gridTarget(rows, rows.length, 0, ctx.spec.normals, null)
        target.shape = { nx: rows.length, nz: joined.indices.length, holes: null, indices: joined.indices }
        return target
      }
      if (sampled && rows.length === sampled.nx * sampled.nz) return gridTarget(rows, sampled.nx, sampled.nz, ctx.spec.normals, shown)
      const xs = distinct(rows.map((r) => ch.x.get(r))), zs = distinct(rows.map((r) => ch.z.get(r)))
      const grid = new Map(rows.map((r) => [`${+ch.x.get(r)}|${+ch.z.get(r)}|${ch.x.get(r)}|${ch.z.get(r)}`, r]))
      const cell = (a, b) => grid.get(`${+a}|${+b}|${a}|${b}`)
      const missing = xs.length * zs.length - grid.size
      if (missing > 0) {
        const gap = xs.flatMap((a) => zs.map((b) => [a, b])).find(([a, b]) => !cell(a, b))
        fail('chart()', `a surface needs a value for every x and z pair - ${missing} of ${xs.length * zs.length} are missing (first: x ${gap[0]}, z ${gap[1]})`)
      }
      const ordered = []
      for (const b of zs) for (const a of xs) ordered.push(cell(a, b))
      return gridTarget(ordered, xs.length, zs.length, null, shown)
    },
    apply(state, target) {
      if (target.shape.indices) {
        const cut = unpack(state, target.stride, target.rows.length)
        mesh.geometry = refill(mesh.geometry, cut.normals ? { ...cut, indices: target.shape.indices } : { positions: cut.positions, colors: cut.colors, indices: target.shape.indices })
        mesh.data = target.rows
        return
      }
      const { nx, nz, holes } = target.shape, stride = target.stride, n = nx * nz
      const { positions, colors, normals } = unpack(state, stride, n)
      // each cell split along its shorter diagonal, in 3D: the triangles follow a ridge or a
      // valley running across the grid, where one diagonal everywhere cuts it into a sawtooth
      const gap = (/** @type {number} */ p, /** @type {number} */ q) => {
        const dx = positions[p * 3] - positions[q * 3], dy = positions[p * 3 + 1] - positions[q * 3 + 1], dz = positions[p * 3 + 2] - positions[q * 3 + 2]
        return dx * dx + dy * dy + dz * dz
      }
      const indices = new Uint32Array(Math.max(0, nx - 1) * Math.max(0, nz - 1) * 6)
      let k = 0
      for (let j = 0; j < nz - 1; j++) {
        for (let i = 0; i < nx - 1; i++) {
          const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1
          // a cell with a corner filtered out is left open
          if (holes && (holes[a] || holes[b] || holes[c] || holes[d])) continue
          if (gap(a, d) < gap(b, c)) { indices[k++] = a; indices[k++] = c; indices[k++] = d; indices[k++] = a; indices[k++] = d; indices[k++] = b }
          else { indices[k++] = a; indices[k++] = c; indices[k++] = b; indices[k++] = b; indices[k++] = c; indices[k++] = d }
        }
      }
      const drawn = k < indices.length ? indices.slice(0, k) : indices
      mesh.geometry = refill(mesh.geometry, normals ? { positions, normals, colors, indices: drawn } : { positions, colors, indices: drawn })
      // a row per vertex: picking gives the nearest grid point's row
      mesh.data = target.rows
      if (lines && contours) {
        const y = /** @type {Scale} */ (ctx.scales.y)
        const [lo, hi] = [Math.min(...y.range), Math.max(...y.range)]
        // the heights given, or about contours.count of the y axis's ticks, leaving out its two ends
        const values = contours.values ?? y.ticks(contours.count).filter((v) => y(v) > lo + 1e-6 && y(v) < hi - 1e-6)
        const segments = contourSegments(positions, nx, nz, values.map((v) => y(v)), contours.place)
        lines.geometry = keep(lines.geometry, segments)
      }
    },
  }
}


// --- curves -------------------------------------------------------------------------------

/**
 * A path through x, y and z, drawn in the order of its rows - a helix, an orbit, a GPS track - not
 * sorted along x as a line is. One path, or one per detail value. Coloured by the colour channel,
 * or from end to end along the viridis ramp; size, a number, is its width in pixels.
 * @param {MarkContext} ctx @returns {Mark}
 */
export function curveMark(ctx) {
  const ch = ctx.spec.channels
  const lines = new Lines({ geometry: new Geometry({ positions: [0, 0, 0, 0, 0, 0] }), material: { width: ch.size?.value ?? 3, vertexColors: true } })
  return {
    nodes: [lines],
    layout(rows) {
      const { x, y, z } = ctx.scales
      const by = ch.detail ?? null
      const groups = new Map()
      for (const row of rows) {
        const k = by ? String(by.get(row)) : ''
        if (!groups.has(k)) groups.set(k, [])
        groups.get(k).push(row)
      }
      const series = [...groups.values()], ordered = series.flat()
      // no colour channel: end to end along the ramp; a field or a constant colour as any mark has it
      const ramp = ch.color ? null : scaleColor({ kind: 'sequential', domain: [0, 1], scheme: 'viridis' })
      const state = new Float32Array(ordered.length * 6)
      let i = 0
      for (const path of series) {
        path.forEach((row, k) => {
          const rgb = ramp ? ramp(path.length > 1 ? k / (path.length - 1) : 0).toSRGB() : ctx.rgb(row)
          state.set([pos(x, ch.x, row), pos(y, ch.y, row), pos(z, ch.z, row), ...rgb], i++ * 6)
        })
      }
      return { rows: ordered, keys: null, state, stride: 6, shape: { lengths: series.map((p) => p.length) } }
    },
    apply(state, target) {
      const positions = [], colors = [], data = []
      let i = 0
      for (const n of target.shape.lengths) {
        for (let k = 0; k < n; k++, i++) {
          if (k === 0) continue
          positions.push(...state.subarray((i - 1) * 6, (i - 1) * 6 + 3), ...state.subarray(i * 6, i * 6 + 3))
          colors.push(...state.subarray((i - 1) * 6 + 3, i * 6), ...state.subarray(i * 6 + 3, i * 6 + 6))
          // a segment is its far end's row: hovering a curve names the point it reaches
          data.push(target.rows[i])
        }
      }
      lines.geometry = keep(lines.geometry, positions, colors)
      lines.data = data
    },
  }
}

// --- vector fields ------------------------------------------------------------------------

/** An arrow a unit long along +Y and a unit wide, centred on the origin: a shaft and a cone. */
function arrowGeometry() {
  const shaft = cylinder({ radius: 0.07, height: 0.68, segments: 10 }), head = cylinder({ radius: 0.2, radiusTop: 0, height: 0.32, segments: 14 })
  const positions = [], normals = [], indices = []
  for (const [g, dy] of /** @type {[Geometry, number][]} */ ([[shaft, -0.16], [head, 0.34]])) {
    const base = positions.length / 3
    const p = g.positions, n = /** @type {Float32Array} */ (g.normals)
    for (let i = 0; i < p.length; i += 3) positions.push(p[i], p[i + 1] + dy, p[i + 2])
    normals.push(...n)
    for (const k of /** @type {Uint32Array} */ (g.indices)) indices.push(base + k)
  }
  return new Geometry({ positions, normals, indices })
}

/**
 * An arrow at each sample of a field, pointing its way, as long as its magnitude allows - the
 * longest nearly the gap to the next sample - and coloured by the colour channel (by default the
 * magnitude). Arrows keep their shape down to a width of a third of the longest, so a weak one is still seen.
 * Directions follow the axes' scales, so with unequal units they lean as drawn.
 * @param {MarkContext} ctx @returns {Mark}
 */
export function vectorMark(ctx) {
  /** @type {any} */
  const node = new InstancedMesh({ geometry: arrowGeometry(), material: { roughness: 0.45 }, count: 64 })
  node.count = 0
  const mark = {
    nodes: [node],
    layout(rows) {
      const { x, y, z } = ctx.scales, ch = ctx.spec.channels
      // world units per data unit along each axis
      const kx = x(1) - x(0), ky = y(1) - y(0), kz = z(1) - z(0)
      const gap = (s, c) => {
        const values = distinct(rows.map((r) => c.get(r)))
        return values.length > 1 ? Math.abs(s(values[1]) - s(values[0])) : Infinity
      }
      const cell = Math.min(gap(x, ch.x), gap(y, ch.y), gap(z, ch.z))
      const dirs = rows.map((r) => [r.vx * kx, r.vy * ky, r.vz * kz])
      const longest = Math.max(...dirs.map((d) => Math.hypot(...d)), 0) || 1
      const reach = Number.isFinite(cell) ? cell * 0.9 : Math.min(...ctx.box) / 10, scale = reach / longest
      const state = new Float32Array(rows.length * 10)
      rows.forEach((row, i) => {
        const d = dirs[i], len = Math.hypot(...d)
        const u = len > 0 ? d.map((v) => v / len) : [0, 1, 0]
        state.set([x(ch.x.get(row)), y(ch.y.get(row)), z(ch.z.get(row)), ...u, len * scale, ...ctx.rgb(row)], i * 10)
      })
      return { rows, keys: null, state, stride: 10, shape: { count: rows.length, width: reach } }
    },
    apply(state, target) {
      const n = state.length / target.stride
      grow(node, n)
      node.count = n
      node.data = target.rows
      for (let i = 0; i < n; i++) {
        const [px, py, pz, ux, uy, uz, len, r, g, b] = state.subarray(i * 10, i * 10 + 10)
        // turned from +Y to its direction (a tween leaves it a little short of unit length)
        const m = Math.hypot(ux, uy, uz) || 1, dx = ux / m, dy = uy / m, dz = uz / m
        const q = dy < -0.9999 ? [1, 0, 0, 0] : normalised([dz, 0, -dx, 1 + dy])
        // shaped as the arrow is - as wide as it is long - down to a floor, so a weak one is still an arrow, not a disc
        const w = len > 1e-6 ? Math.max(len, target.shape.width * 0.35) : 1e-4
        node.setInstance(i, { position: [px, py, pz], quaternion: q, scale: [w, Math.max(1e-4, len), w], color: [r, g, b] })
      }
    },
  }
  return mark
}

/** @param {number[]} q */
function normalised(q) {
  const l = Math.hypot(...q)
  return q.map((v) => v / l)
}

// --- contours -----------------------------------------------------------------------------

// marching squares: which edges of a cell a level crosses, by which corners are above it (a, b, c, d
// round the cell, bit 0 a); edges 0 a-b, 1 b-c, 2 c-d, 3 d-a. The saddles, 5 and 10, are settled by
// the cell's middle
const CELL_EDGES = [[], [[3, 0]], [[0, 1]], [[3, 1]], [[1, 2]], null, [[0, 2]], [[3, 2]], [[3, 2]], [[0, 2]], null, [[1, 2]], [[3, 1]], [[0, 1]], [[3, 0]], []]

/**
 * Lines of equal height over a grid of points - x, y, z each, nx along and nz across - at each of
 * the levels (heights in the same space): on the surface, projected flat under it at y = 0, or
 * both. Segments as pairs of points.
 * @param {ArrayLike<number>} p @param {number} nx @param {number} nz @param {number[]} levels
 * @param {'surface' | 'floor' | 'both'} place
 * @returns {number[]}
 */
export function contourSegments(p, nx, nz, levels, place) {
  const out = []
  const corner = [0, 0, 0, 0]
  /** Where a level crosses an edge, as a point. @param {number} e @param {number} level */
  const cross = (e, level) => {
    const i = corner[e], j = corner[(e + 1) % 4]
    const yi = p[i * 3 + 1], yj = p[j * 3 + 1], t = (level - yi) / (yj - yi || 1e-12)
    return [p[i * 3] + (p[j * 3] - p[i * 3]) * t, level, p[i * 3 + 2] + (p[j * 3 + 2] - p[i * 3 + 2]) * t]
  }
  const push = (/** @type {number[]} */ a, /** @type {number[]} */ b) => {
    if (place !== 'floor') out.push(...a, ...b)
    if (place !== 'surface') out.push(a[0], 0, a[2], b[0], 0, b[2])
  }
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      corner[0] = j * nx + i
      corner[1] = corner[0] + 1
      corner[2] = corner[1] + nx
      corner[3] = corner[0] + nx
      const ys = corner.map((k) => p[k * 3 + 1])
      for (const level of levels) {
        const code = (ys[0] > level ? 1 : 0) | (ys[1] > level ? 2 : 0) | (ys[2] > level ? 4 : 0) | (ys[3] > level ? 8 : 0)
        let edges = CELL_EDGES[code]
        if (!edges) {
          const middle = (ys[0] + ys[1] + ys[2] + ys[3]) / 4 > level
          // a and c above (5), or b and d (10): the middle says which pair the high ground joins
          edges = (code === 5) === middle ? [[0, 1], [2, 3]] : [[3, 0], [1, 2]]
        }
        for (const [e0, e1] of edges) push(cross(e0, level), cross(e1, level))
      }
    }
  }
  return out
}
