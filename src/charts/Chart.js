// A chart: a Group that builds its marks, axes and legend from a spec, and animates to new data.
// Everything it makes is ordinary nodes - restyle, pick or add to them like anything else.
import { LabelLayer } from '../labels.js'
import { labelSlot } from '../labelSlot.js'
import { Group, NODE_OPTIONS } from '../scene/Node.js'
import { Label } from '../scene/drawables.js'
import { Color } from '../value/Color.js'
import { registerType } from '../registry.js'
import { describe, fail } from '../validate.js'
import { chartFrame, curvedGuides, frameAt, frameKey, frameSettled, originFrame } from './axes.js'
import { legend } from './legend.js'
import { barMark, boxMark, candleMark, curveMark, lineMark, pointMark, seriesChannel, stackKey, surfaceMark, vectorMark } from './marks.js'
import { networkMark } from './network.js'
import { SCHEMES, distinct, missing, scaleBand, scaleColor, scaleLinear, scaleLog, scaleTime, toDate } from './scales.js'
import { normalise } from './spec.js'
import { sampleFunction } from './functions.js'
import { addStyle } from './style.js'
import { EASES } from '../ease.js'

/** @import { Mark, MarkContext, Target } from './marks.js' */
/** @import { Node } from '../scene/Node.js' */
/** @import { Scale, ColorScale } from './scales.js' */
/** @import { Channel } from './spec.js' */

// node options a chart passes to its Group; 'tooltip' and 'highlight' are the chart's own
const NODE_KEYS = NODE_OPTIONS.filter((k) => !['children', 'tooltip', 'highlight'].includes(k))

/**
 * Build a chart from a spec - mark, data and channels:
 *
 *     scene.add(chart({ mark: 'bar', data: rows, x: 'month', z: 'region', y: 'sales', color: 'region' }))
 * @param {Record<string, any>} spec
 * @returns {Chart}
 */
export function chart(spec) {
  return new Chart(spec)
}

export class Chart extends Group {
  static type = 'chart'
  // only node options reach Node's own checks; the spec is checked by normalise()
  static get OPTIONS() { return NODE_OPTIONS }

  /** The scales in use - place your own content in data coordinates: chart.scales.y(50). @type {{ x?: Scale, y?: Scale, z?: Scale, color?: ColorScale, size?: Scale }} */
  scales = {}
  /**
   * @internal How far the hover tint moves towards its colour, 0-1: gentler for marks tinted
   * whole - a surface, a curve - than for a single bar or point, which takes the View's default.
   * @type {number | undefined}
   */
  highlightAmount = undefined

  /** @type {Record<string, any>} the spec as given, data included */ #input
  /** @type {ReturnType<typeof normalise> | null} */ #spec = null
  /** @type {Mark | null} */ #mark = null
  #signature = ''
  /** @type {MarkContext} */ #ctx
  /** @type {Group | null} */ #frame = null
  /** @type {Label | null} */ #title = null
  // what the frame, title and legend show, as keys: an update that changes none of it keeps them -
  // a live chart's axes rarely change, and making them again is new labels, DOM and line buffers
  /** @type {string | null} */ #frameKey = null
  /** @type {string | null} */ #titleKey = null
  /** @type {string | null} */ #legendKey = null
  /** @type {HTMLElement | null} the legend, where it is - as the overlay or in its container */ #legendEl = null
  /** @type {Set<string>} colour values switched off in the legend */ #hidden = new Set()
  /** @type {((row: any) => boolean) | null} */ #filter = null
  // what is drawn now: its state, and the layout that state is in
  /** @type {Float32Array | null} */ #current = null
  /** @type {Target | null} */ #shown = null
  /** @type {{ from: Float32Array, to: Float32Array, t: number, frame: Target, final: Target, pace?: { duration: number, ease: string } | null, state?: Float32Array } | null} */ #tween = null
  /** @type {Record<string, any>} the scales before the latest update */ #was = {}
  // a chart with time: true - its clock, in seconds, handed to fn as t
  #time = 0
  // the scene's clock as this chart has seen it, in seconds - for the pace of appends
  #clock = 0
  // live data (append()): on since the first append, until update() brings new data
  #live = {
    on: false,
    /** @type {number | { time: number } | null} how many rows a series keeps, or how far back in x */
    window: /** @type {number | { time: number } | null} */ (null),
    /** @type {number[]} the clock at the last few appends */
    times: /** @type {number[]} */ ([]),
    /** @type {[number, number] | null} the y domain shown, which shrinks only lazily */
    y: /** @type {[number, number] | null} */ (null),
    /** @type {number | null} since when the data has used under half the y domain */
    low: /** @type {number | null} */ (null),
    /** @type {{ duration: number, ease: string } | null} the next tween's pace: until the next append is due */
    pace: /** @type {{ duration: number, ease: string } | null} */ (null),
    /** @type {{ field: string, newest: number, ordered: boolean } | null} a time window's rows, as last read: the
     *  newest x, and whether they are in x order - so an append reads the rows it adds, not all of them */
    edge: /** @type {{ field: string, newest: number, ordered: boolean } | null} */ (null),
  }

  /** @param {Record<string, any>} spec mark, data, channels and options - and node options such as position */
  constructor(spec) {
    // charts always have labels - axes, legends, values - so their code comes up front with them,
    // rather than loading after the chart's first frame as a scene's would (labelSlot.js)
    labelSlot.module ??= { LabelLayer }
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) fail('chart()', `expected a spec such as { mark: 'bar', data, x, y }, got ${describe(spec)}`)
    const node = {}, rest = {}
    for (const [k, v] of Object.entries(spec)) (NODE_KEYS.includes(k) ? node : rest)[k] = v
    if (spec.children) fail('chart()', "a chart makes its own children - add other nodes to a Group beside it")
    super(node)
    addStyle()
    this.#input = rest
    this.#ctx = /** @type {MarkContext} */ ({})
    this.#rebuild(true)
    // transitions and flowing links run from the scene clock
    this.onUpdate((_, dt) => this.#step(dt))
  }

  /** The normalised spec: mark, channels (fields, types, titles) and options. */
  get spec() {
    const s = /** @type {ReturnType<typeof normalise>} */ (this.#spec)
    return { mark: s.mark, channels: s.channels, options: s.options }
  }

  /** The data as given - after append(), the rows in its window. */
  get data() {
    return this.#input.data
  }

  /** The nodes drawing the data, for styling: chart.marks[0].material.roughness = 0.2. @returns {import('../scene/drawables.js').Drawable[]} */
  get marks() {
    return this.#mark ? /** @type {import('../scene/drawables.js').Drawable[]} */ ([...this.#mark.nodes]) : []
  }

  /**
   * New data - rows, or { nodes, links } for a network - or changed spec options. Marks animate:
   * new ones grow in, changed ones move, removed ones shrink away, matched by the key channel (or
   * an id field, or position).
   * @param {any[] | Record<string, any>} change
   * @returns {this}
   */
  update(change) {
    const data = Array.isArray(change) || (change && 'nodes' in change && 'links' in change)
    this.#input = data ? { ...this.#input, data: change } : { ...this.#input, ...change }
    // new data is a new start: no longer the rows appended so far
    if (data || (change && typeof change === 'object' && 'data' in change)) this.#live = { on: false, window: null, times: [], y: null, low: null, pace: null, edge: null }
    this.#rebuild(true)
    return this
  }

  /**
   * Add rows to the chart - live data, as it arrives - and keep only a window of them: the oldest go
   * as the newest come in, and lines and areas scroll.
   *
   *     latency.append(rows, { window: 120 })              // the last 120 rows of each series
   *     latency.append(rows, { window: { time: 60_000 } }) // the last minute, by x
   *
   * The window is kept for later appends until another is given. A number counts rows a series (by
   * colour, or detail, or z), in the order they were appended; `{ time }` keeps the rows within that
   * much of the newest x (milliseconds, for dates) and holds the x axis to exactly that span, so it
   * slides evenly. Rows appended at a steady pace - up to 2 s apart - glide: each tween lasts until the
   * next append is due, at an even speed, unless `transition` sets a duration. On appended data, an x
   * axis of numbers isn't rounded out to nice ends (`scale: { nice: true }` rounds it), and the y axis
   * grows at once but shrinks only once the data has used under half of it for 5 s - unless its
   * domain is set. `update()` with new data starts afresh. A chart can start with no rows (data: []):
   * its fields are taken on trust and their types read from the first rows appended.
   * @param {any | any[]} rows a row or an array of them
   * @param {{ window?: number | { time: number } }} [options]
   * @returns {this}
   */
  append(rows, options = {}) {
    const data = this.#input.data
    if (!Array.isArray(data)) fail('Chart', `append() adds rows to a chart of rows - this one's data is ${describe(data)}`)
    const added = Array.isArray(rows) ? rows : [rows]
    if (added.some((r) => !r || typeof r !== 'object')) fail('Chart', `append() takes a row (an object) or an array of them, got ${describe(rows)}`)
    if (!options || typeof options !== 'object') fail('Chart', `append()'s options are { window }, got ${describe(options)}`)
    const live = this.#live
    if (options.window !== undefined) live.window = checkWindow(options.window)
    live.on = true
    // the pace: rows that come at a steady rate glide from one append to the next
    live.times.push(this.#clock)
    if (live.times.length > 5) live.times.shift()
    const gaps = live.times.slice(1).map((t, i) => t - live.times[i]).sort((a, b) => a - b)
    const gap = gaps.length ? gaps[gaps.length >> 1] : 0
    const o = this.#input.transition
    live.pace = gap > 1 / 120 && gap <= 2 && !(o && typeof o === 'object' && o.duration !== undefined)
      ? { duration: gap, ease: (o && typeof o === 'object' && o.ease) || 'linear' } : null
    this.#input = { ...this.#input, data: this.#windowed(data, added) }
    this.#rebuild(true)
    return this
  }

  /**
   * The rows with more added, within the window (append()). A new array: the rows given are left be.
   * @param {any[]} data the rows so far @param {any[]} added
   */
  #windowed(data, added) {
    const live = this.#live, win = live.window
    const rows = data.concat(added)
    if (win === null) return rows
    const ch = /** @type {ReturnType<typeof normalise>} */ (this.#spec).channels
    if (typeof win === 'number') {
      // the last so many of each series, counted back from the newest
      const by = seriesChannel(ch)
      if (!by) return rows.length > win ? rows.slice(rows.length - win) : rows
      /** @type {Map<string, number>} */
      const counts = new Map()
      const keep = new Array(rows.length)
      for (let i = rows.length - 1; i >= 0; i--) {
        const k = String(by.get(rows[i])), n = (counts.get(k) ?? 0) + 1
        counts.set(k, n)
        keep[i] = n <= win
      }
      return rows.filter((_, i) => keep[i])
    }
    const x = ch.x
    if (!x?.field) fail('Chart', "append()'s window: { time } keeps rows by x - this chart has no x field")
    const field = x.field
    // the rows so far are read once - their newest x, and whether they are in x order - and after
    // that only the rows each append adds: rows that come in order, as a stream's do, leave from the
    // front, so finding the window's edge takes as long as there are rows to drop
    let edge = live.edge
    if (!edge || edge.field !== field) {
      edge = live.edge = { field, newest: -Infinity, ordered: true }
      for (let i = 0; i < data.length; i++) see(edge, stamp(x.get(data[i])))
    }
    for (let i = 0; i < added.length; i++) see(edge, stamp(x.get(added[i])))
    const from = edge.newest - win.time
    if (!edge.ordered) return rows.filter((r) => stamp(x.get(r)) >= from)
    let first = 0
    while (first < rows.length && stamp(x.get(rows[first])) < from) first++
    return first ? rows.slice(first) : rows
  }

  /**
   * Live data's own axes: x held to the time window's span and not rounded to nice ends, and y's
   * domain as shown - grown at once to take in the data, shrunk lazily.
   * @param {ReturnType<typeof normalise>} spec @param {[number, number, number]} box
   */
  #liveScales(spec, box) {
    const live = this.#live, ch = spec.channels
    /** @type {{ stream: true, x?: [number, number], y?: [number, number] }} */
    const opts = { stream: true }
    const win = live.window
    if (win !== null && typeof win === 'object' && ch.x?.field && !ch.x.scale.domain && spec.rows.length) {
      // the newest x, as the window found it - or read from the rows, where it hasn't (no append since
      // the rows or their x changed)
      let newest = -Infinity
      if (live.edge?.field === ch.x.field && spec.rows === this.#input.data) newest = live.edge.newest
      else for (const r of spec.rows) {
        const t = stamp(ch.x.get(r))
        if (t > newest) newest = t
      }
      opts.x = [newest - win.time, newest]
    }
    let scales = scalesFor(spec, box, null, opts, this.#colorOrder)
    const y = ch.y, fresh = /** @type {any} */ (scales.y)
    const lazy = y?.field && y.type === 'quantitative' && !y.scale.domain && y.scale.type !== 'log' && fresh?.kind === 'linear'
    if (!lazy) {
      live.y = null
      return scales
    }
    const [a, b] = /** @type {[number, number]} */ (fresh.domain)
    const shown = live.y
    let next = /** @type {[number, number]} */ ([a, b])
    if (shown) {
      if (a < shown[0] || b > shown[1]) {
        // the data has gone past an end: grow at once, keeping the other end
        next = [Math.min(a, shown[0]), Math.max(b, shown[1])]
        live.low = null
      } else if (b - a < (shown[1] - shown[0]) / 2) {
        // using under half: shrink once it has been so for a while
        live.low ??= this.#clock
        if (this.#clock - live.low >= SHRINK_AFTER) live.low = null
        else next = shown
      } else {
        next = shown
        live.low = null
      }
    }
    live.y = next
    // only y is made again: the others, read from every row, are as they were
    if (next[0] !== a || next[1] !== b) scales = scalesFor(spec, box, null, { ...opts, y: next, kept: scales })
    return scales
  }

  /** Show only the rows that pass, animated; null shows them all. @param {((row: any) => boolean) | null} fn @returns {this} */
  filter(fn) {
    if (fn !== null && typeof fn !== 'function') fail('Chart', `filter() takes (row) => boolean, or null, got ${describe(fn)}`)
    this.#filter = fn
    this.#rebuild(true)
    return this
  }

  /** One line about this chart, for view.explain(). */
  explain() {
    const s = /** @type {ReturnType<typeof normalise>} */ (this.#spec)
    const axes = ['x', 'y', 'z'].filter((k) => this.scales[k]).map((k) => {
      const sc = this.scales[k]
      return sc.kind === 'band' ? `${k} band of ${sc.domain.length}` : `${k} ${sc.kind} ${sc.format(sc.domain[0])}-${sc.format(sc.domain[1])}`
    })
    const shown = this.#shown?.rows.length ?? 0
    return `Chart (${s.mark}): ${shown} of ${s.rows.length} rows shown${axes.length ? `; ${axes.join(', ')}` : ''}${s.links.length ? `; ${s.links.length} links` : ''}`
  }

  /**
   * One sentence about this chart for screen readers - the spec's description, or its title and what
   * it shows: "Sales by month: bar chart of 12 rows by Month, Sales". A View with keyboard: true labels
   * its canvas with this.
   * @returns {string}
   */
  summary() {
    const s = /** @type {ReturnType<typeof normalise>} */ (this.#spec), o = /** @type {any} */ (s.options)
    if (o.description) return String(o.description)
    // each field once, though it may set more than one channel (z and colour by region)
    const by = [...new Set(['x', 'y', 'z', 'color', 'size'].map((k) => /** @type {any} */ (s.channels)[k]).filter((c) => c?.field).map((c) => c.title))]
    const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`
    const what = s.about ? `${s.mark} chart of ${s.about}`
      : `${s.mark} chart of ${count(s.rows.length, 'row')}${by.length ? ` by ${by.join(', ')}` : ''}${s.links.length ? ` and ${count(s.links.length, 'link')}` : ''}`
    return o.title ? `${o.title}: ${what}` : what
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    return { ...this.#input }
  }

  toJSON() {
    // the children are made from the spec, so the spec is the description - and the highlight is
    // the spec's, or none, not the colour the chart turned it into
    const json = super.toJSON()
    delete json.children
    if (this.#input.highlight === undefined) delete json.highlight
    return json
  }

  /** A new chart from the same spec and transform. @returns {any} */
  clone() {
    // the node options a chart takes (its tooltip and highlight are its own, in its spec)
    const node = /** @type {Record<string, unknown>} */ (super.cloneOptions())
    delete node.tooltip
    delete node.highlight
    const copy = new Chart({ ...this.#input, ...node })
    // as Node.clone() does - but not the update handlers, which include this chart's own
    copy.userData = structuredClone(this.userData)
    copy.matrixAutoUpdate = this.matrixAutoUpdate
    if (!copy.matrixAutoUpdate) copy.matrix.copy(this.matrix)
    return copy
  }

  /** @param {boolean} animate */
  #rebuild(animate) {
    const spec = normalise(this.#timed(this.#input))
    const o = spec.options, ch = spec.channels
    this.#spec = spec
    let box = /** @type {[number, number, number]} */ (o.box ?? defaultBox(spec))
    // equal units on every axis (a sphere stays round): the box takes the data's proportions, as big
    // as its largest side
    const equal = o.equal ? equalFrame(spec, box) : null
    if (equal) box = equal.box
    const theme = o.theme ?? 'dark'
    if (theme !== 'dark' && theme !== 'light') fail('chart()', `theme '${theme}' - expected 'dark' or 'light'`)
    // one rule for every label the chart draws, covered by another label or by the marks: by default
    // they fade rather than vanish, so the chart keeps its shape as it turns
    const overlap = o.overlap ?? 'dim'
    if (!['dim', 'hide', 'show'].includes(overlap)) fail('chart()', `overlap '${overlap}' - expected 'dim', 'hide' or 'show'`)
    // the axes the marks were laid out with, for a mark that tweens itself (a line that scrolls)
    const was = this.scales
    this.scales = this.#live.on && !equal ? this.#liveScales(spec, box) : scalesFor(spec, box, equal?.domains, null, this.#colorOrder)
    const visible = this.#visible(spec.rows)
    const color = this.scales.color
    const fallback = Color.fromInput(ch.color?.field ? SCHEMES.category[0] : ch.color?.value ?? SCHEMES.category[0], 'chart()').toSRGB()
    const linkColors = spec.link.color?.field ? colorScale(spec.link.color, spec.links.map((l) => spec.link.color.get(l))) : null
    // a category's colour, worked out once for all its rows - shared, so frozen (callers copy it)
    /** @type {Map<unknown, readonly number[]>} */
    const byCategory = new Map()
    const categorical = color?.kind === 'categorical'
    Object.assign(this.#ctx, {
      spec, box, theme, overlap, scales: this.scales,
      size: this.scales.size ?? null,
      rgb: (row) => {
        if (!color) return fallback
        const v = colorValue(spec, row)
        if (!categorical) return color(v).toSRGB()
        let c = byCategory.get(v)
        if (c === undefined) byCategory.set(v, c = Object.freeze(color(v).toSRGB()))
        return c
      },
      format: formatValue,
      linkColor: (v) => /** @type {ColorScale} */ (linkColors)(v),
    })

    // a different kind of chart (or channels) means new marks; the same kind keeps them, to animate.
    // The box counts only for marks whose nodes are sized by it. A surface, curve or vector field
    // isn't one: when its proportions change, as a torus turns into a sphere, it still tweens
    const sized = !['surface', 'curve', 'vector'].includes(spec.mark)
    const signature = JSON.stringify([spec.mark, Object.entries(ch).map(([k, c]) => [k, c.field, c.type]), sized && box, theme, overlap, o.stack, o.layout, o.flat, o.contours, Object.keys(spec.link)])
    if (signature !== this.#signature) {
      this.#signature = signature
      // the old marks go, their GPU copies freed with them
      if (this.#mark) for (const node of this.#mark.nodes) dropNode(this, node)
      this.#mark = makeMark(spec.mark, this.#ctx)
      for (const node of this.#mark.nodes) this.add(node)
      this.#current = this.#shown = null
      this.#tween = null
    }
    this.#was = was
    const frameKind = o.frame === false || (spec.mark === 'network' && o.layout !== 'given') ? null : o.frame === 'origin' ? 'origin' : 'chart'
    const axes = frameKind ? axesFor(spec, this.scales) : null
    // curved coordinates on axes through the origin: rings around it, as polar graph paper - drawn
    // from the rows, so a frame with them is made again each update
    const guided = frameKind === 'origin' && !!spec.coords
    const rules = frameKind === 'chart' ? o.rules ?? [] : []
    const frameNow = frameKind && axes && !guided ? frameKey(frameKind, { box, theme, overlap, axes, rules }) : null
    // a chart that tweens moves its ticks with its data: the new frame is made from the one drawn
    const moves = animate && o.transition !== false && !o.time
    // (one still moving is made again too, from where it is, as the data's tween starts again)
    if (frameNow === null || frameNow !== this.#frameKey || (this.#frame && !frameSettled(this.#frame))) {
      const from = this.#frame
      const made = !frameKind || !axes ? null
        : frameKind === 'origin' ? originFrame({ box, theme, overlap, axes })
        : chartFrame({ box, theme, overlap, axes, rules, from: moves ? from : null, was: moves ? was : null })
      // after the new frame is made: it takes the labels it keeps from the old one
      if (from) dropNode(this, from)
      this.#frame = made ? this.add(made) : null
      const guides = this.#frame && guided ? curvedGuides({ coords: /** @type {any} */ (spec.coords), upright: spec.mark === 'curve', rows: spec.rows, scales: this.scales, theme, overlap, rings: spec.rings }) : null
      if (guides) this.#frame?.add(guides)
      this.#frameKey = frameNow
    }
    const titleNow = o.title ? JSON.stringify([String(o.title), box, theme]) : null
    if (titleNow === null || titleNow !== this.#titleKey) {
      if (this.#title) dropNode(this, this.#title)
      this.#title = o.title ? this.add(new Label({ text: String(o.title), position: [0, box[1] * 1.12, -box[2] / 2], className: `phoria-axis-title phoria-${theme}`, overlap: 'show' })) : null
      this.#titleKey = titleNow
    }

    this.#setLegend(spec, theme)
    this.tooltip = spec.tooltip === null && !spec.link.tooltip ? null : (hit) => this.#tooltipFor(hit)
    const hl = o.highlight
    this.highlight = hl === false ? null : Color.fromInput(hl === undefined || hl === 'neighbours' || hl === 'node' ? '#ffffff' : hl, 'chart()')
    this.highlightAmount = WHOLE_TINT[spec.mark]

    // a chart with time redraws every frame, so a change shows at once rather than tweening
    this.#show(/** @type {Mark} */ (this.#mark).layout(visible, spec.rows), moves)
    // an append's pace is for the tween it starts, if any - not a later one
    this.#live.pace = null
    // with no tween to carry it, the frame goes straight to where it ends
    if (!this.#tween && this.#frame) frameAt(this.#frame, 1)
  }

  /** The rows shown: passing the filter, and not switched off in the legend. @param {any[]} rows */
  #visible(rows) {
    const spec = /** @type {ReturnType<typeof normalise>} */ (this.#spec), ch = spec.channels
    // a row with a value missing where the mark places it (or a category its axis doesn't have) is
    // left out: a gap, rather than a point at 0 - or, for some marks, nothing drawn at all
    const placed = placeable(spec, this.scales)
    // nothing filtered, switched off or missing: the rows as they are (marks only read them)
    if (!this.#filter && !(ch.color?.field && this.#hidden.size) && (!placed || rows.every(placed))) return rows
    return rows.filter((r) => (!placed || placed(r)) && (!this.#filter || this.#filter(r)) && (!ch.color?.field || !this.#hidden.has(String(ch.color.get(r)))))
  }

  /** Categorical colours' values in the order first seen, over the chart's life: a window that drops a series' first rows doesn't swap the colours. @type {Map<unknown, number>} */
  #colorOrder = new Map()

  /** The spec as sampled now: with time on, the chart's clock is t among its params. @param {Record<string, any>} input */
  #timed(input) {
    return input.time === true ? { ...input, params: { ...(input.params ?? {}), t: this.#time } } : input
  }

  /** @param {ReturnType<typeof normalise>} spec @param {'dark' | 'light'} theme */
  #setLegend(spec, theme) {
    const c = spec.channels.color, o = spec.options.legend, scale = this.scales.color
    // a legend that would show the same as the one in place is kept, with only its switched-off
    // entries brought up to date
    const shown = c?.field && o !== false && scale && typeof document !== 'undefined'
    const key = shown ? legendKey(c, scale, theme, o) : null
    if (key !== null && key === this.#legendKey && this.#legendEl) {
      this.#markHidden(this.#legendEl)
      return
    }
    this.#legendKey = key
    this.#dropLegend()
    // no legend outside a browser (tests, servers)
    if (!shown || !scale || !c) return
    const el = legend(scale, {
      title: c.title, theme, position: o?.position, ticks: o?.ticks, format: (v) => formatValue(c, v),
      onToggle: (value, on) => {
        if (on) this.#hidden.delete(String(value))
        else this.#hidden.add(String(value))
        this.#rebuild(true)
      },
    })
    this.#markHidden(el)
    this.#legendEl = el
    const container = o?.container
    if (container) {
      const host = typeof container === 'string' ? document.querySelector(container) : container
      if (!host) fail('chart()', `legend container ${describe(container)} not found`)
      el.classList.remove(`phoria-legend-${o?.position ?? 'top-right'}`)
      // laid out in the page's flow: a row that wraps, as tall as it needs - not the floating box
      Object.assign(el.style, { position: 'static', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
        columnGap: '12px', maxHeight: 'none', overflow: 'visible' })
      host.replaceChildren(el)
    } else {
      this.overlay = el
    }
  }

  /** Take the legend out of the page - from its container too, where the chart doesn't otherwise reach. */
  #dropLegend() {
    this.#legendEl?.remove()
    this.#legendEl = null
    this.overlay?.remove()
    this.overlay = null
  }

  /** Free the chart's parts, and take its legend out of the page. */
  dispose() {
    this.#dropLegend()
    this.#legendKey = null
    super.dispose()
  }

  /** Keep switched-off entries looking off - and switched-on ones on. @param {HTMLElement} el */
  #markHidden(el) {
    el.querySelectorAll('.phoria-legend-item').forEach((item, i) => {
      item.classList.toggle('off', this.#hidden.has(String(this.scales.color?.domain[i])))
    })
  }

  /** @param {any} hit */
  #tooltipFor(hit) {
    const spec = /** @type {ReturnType<typeof normalise>} */ (this.#spec)
    const row = hit.datum
    if (!row) return null
    const link = this.#mark?.tooltipRows?.(hit) === 'link'
    const list = /** @type {any} */ (link ? spec.link.tooltip : spec.tooltip)
    if (typeof list === 'function') return list(row, hit)
    if (link && (!list || !list.length)) {
      const s = spec.options.source ?? 'source', t = spec.options.target ?? 'target'
      return { title: `${row[s]} → ${row[t]}`, rows: Object.fromEntries(Object.entries(spec.link).filter(([k, c]) => k !== 'tooltip' && c.field).map(([, c]) => [c.title, formatValue(c, c.get(row))])) }
    }
    if (!list || !list.length) return null
    // the first category names the row; the rest are name/value pairs
    const head = list.find((/** @type {Channel} */ c) => c.type === 'nominal' || c.type === 'ordinal')
    const rows = Object.fromEntries(list.filter((/** @type {Channel} */ c) => c !== head).map((/** @type {Channel} */ c) => [c.title, formatValue(c, c.get(row))]))
    return head ? { title: formatValue(head, head.get(row)), rows } : { rows }
  }

  // move to a new target: straight there, or by a tween from what is drawn now
  /** @param {Target} target @param {boolean} animate */
  #show(target, animate) {
    const mark = /** @type {Mark} */ (this.#mark)
    const now = this.#shown, cur = this.#current
    if (!animate) return this.#draw(target.state, target, target)
    const { stride } = target
    let from, to, frame = target
    // a mark that builds its own tween, from what is drawn and where it was heading
    const own = mark.tween && now && cur ? mark.tween({ shown: now, state: cur, goal: this.#tween?.to ?? cur, final: this.#tween?.final ?? now, scales: this.#was }, target) : null
    if (own) {
      this.#tween = { from: own.from, to: own.to, t: 0, frame: own.frame, final: target, pace: this.#takePace() }
      return this.#draw(own.from, own.frame, own.frame)
    }
    if (target.keys && mark.enter) {
      // keyed: match items by key; new ones enter from nothing, missing ones leave to nothing
      // (a list of keys: only a line's, which makes its own tween, are a typed array)
      const keys = /** @type {any[]} */ (target.keys), had = /** @type {any[] | null | undefined} */ (now?.keys)
      const before = new Map(had?.map((k, i) => [k, i]) ?? [])
      const keep = new Set(keys)
      // rows the interrupted animation was already taking away go now, rather than leaving all
      // over again - or under a steady stream of changes they would never be gone
      const going = new Set(/** @type {any[] | null | undefined} */ (this.#tween?.final.keys) ?? had)
      const leaving = had ? had.map((_, i) => i).filter((i) => !keep.has(had[i]) && going.has(had[i])) : []
      const n = keys.length + leaving.length
      from = new Float32Array(n * stride)
      to = new Float32Array(n * stride)
      to.set(target.state)
      keys.forEach((key, i) => {
        const j = before.get(key)
        const slot = from.subarray(i * stride, (i + 1) * stride)
        if (j !== undefined && cur && now?.stride === stride) slot.set(cur.subarray(j * stride, (j + 1) * stride))
        else {
          slot.set(target.state.subarray(i * stride, (i + 1) * stride))
          mark.enter(slot)
        }
      })
      leaving.forEach((j, e) => {
        const i = keys.length + e
        from.set(/** @type {Float32Array} */ (cur).subarray(j * stride, (j + 1) * stride), i * stride)
        to.set(/** @type {Float32Array} */ (cur).subarray(j * stride, (j + 1) * stride), i * stride)
        mark.enter(to.subarray(i * stride, (i + 1) * stride))
      })
      frame = { ...target, rows: [...target.rows, ...leaving.map((j) => /** @type {Target} */ (now).rows[j])],
        // leaving is empty unless there were keys before
        keys: [...keys, ...leaving.map((j) => /** @type {any[]} */ (had)[j])], state: to }
    } else if (now && cur && cur.length === target.state.length && now.stride === stride && sameShape(now.shape, target.shape)) {
      from = cur.slice()
      to = target.state
    } else {
      return this.#draw(target.state, target, target)
    }
    this.#tween = { from, to, t: 0, frame, final: target, pace: this.#takePace() }
    this.#draw(from, frame, frame)
  }

  /** The pace an append set for the tween it starts, once. */
  #takePace() {
    const pace = this.#live.pace
    this.#live.pace = null
    return pace
  }

  /**
   * @param {Float32Array} state @param {Target} frame @param {Target} shown
   * @param {boolean} [mine] the state is the chart's own to keep (a tween's frame): no copy is made
   */
  #draw(state, frame, shown, mine = false) {
    /** @type {Mark} */ (this.#mark).apply(state, frame)
    this.#current = mine ? state : state.slice()
    this.#shown = shown
  }

  /** @param {number} dt */
  #step(dt) {
    this.#clock += dt
    // with motion reduced (the View's reducedMotion), flows stand still and a change shows at once
    const still = /** @type {any} */ (this.root).motionReduced === true
    if (!still) this.#mark?.tick?.(dt)
    // a function of time: sampled again at the new time, and only the mark redrawn - the scales,
    // axes and legend stay as they are (give y a range to pin it, so none of them has to follow
    // the values)
    if (this.#input.time === true && !still && dt > 0 && this.#mark) {
      this.#time += dt
      const sampled = sampleFunction(this.#timed(this.#input))
      // the new normals go with the new rows (the mark reads them from the spec, in the rows' order)
      const spec = /** @type {ReturnType<typeof normalise>} */ (this.#spec)
      spec.normals = sampled.normals
      spec.mesh = sampled.mesh ?? null
      const target = this.#mark.layout(this.#visible(sampled.input.data), sampled.input.data)
      this.#tween = null
      this.#draw(target.state, target, target)
      return
    }
    const tw = this.#tween
    if (!tw) return
    const o = this.#input.transition ?? {}
    const duration = tw.pace?.duration ?? o.duration ?? 0.5
    const ease = EASES[tw.pace?.ease ?? o.ease ?? 'out']
    if (!ease) fail('chart()', `transition ease '${o.ease}' - expected ${Object.keys(EASES).map((e) => `'${e}'`).join(', ')}`)
    tw.t = still ? 1 : Math.min(1, tw.t + dt / duration)
    const k = ease(tw.t)
    if (this.#frame) frameAt(this.#frame, tw.t < 1 ? k : 1)
    // one array a tween, written again each frame - and what is drawn now, as the next tween reads it
    const state = tw.state ??= new Float32Array(tw.from.length), from = tw.from, to = tw.to
    for (let i = 0; i < state.length; i++) state[i] = from[i] + (to[i] - from[i]) * k
    if (tw.t < 1) return this.#draw(state, tw.frame, tw.frame, true)
    this.#tween = null
    this.#draw(tw.final.state, tw.final, tw.final)
  }
}

registerType(Chart)

// the hover tint for marks drawn as one node, tinted whole: a surface lit at the View's usual
// strength turns nearly white
const WHOLE_TINT = /** @type {Record<string, number | undefined>} */ ({ surface: 0.15, curve: 0.25 })

/** Do two layouts have the same shape (series lengths, grid size), so one can tween into the other? */
function sameShape(a, b) {
  const key = (s) => JSON.stringify(s ? { lengths: s.lengths, nx: s.nx, nz: s.nz, count: s.count } : null)
  return key(a) === key(b)
}

/** @param {string} mark @param {MarkContext} ctx */
function makeMark(mark, ctx) {
  if (mark === 'bar') return barMark(ctx)
  if (mark === 'point') return pointMark(ctx)
  if (mark === 'line' || mark === 'area') return lineMark(ctx, mark === 'area')
  if (mark === 'surface') return surfaceMark(ctx)
  if (mark === 'curve') return curveMark(ctx)
  if (mark === 'vector') return vectorMark(ctx)
  if (mark === 'candle') return candleMark(ctx)
  if (mark === 'box') return boxMark(ctx)
  return networkMark(ctx)
}

// live data's y axis shrinks once the data has used under half of it for this long, in seconds
const SHRINK_AFTER = 5

/** append()'s window: rows a series, or { time } - how far back in x. @param {any} w */
function checkWindow(w) {
  if (w === null) return null
  if (typeof w === 'number' && Number.isInteger(w) && w > 0) return w
  if (w && typeof w === 'object' && typeof w.time === 'number' && w.time > 0) return { time: w.time }
  return fail('Chart', `append()'s window is a number of rows a series, or { time } - how far back in x to keep (milliseconds, for dates); null keeps every row. Got ${describe(w)}`)
}

/** @param {ReturnType<typeof normalise>} spec @returns {[number, number, number]} */
function defaultBox(spec) {
  const z = !!spec.channels.z
  if (spec.mark === 'surface') return [10, 4, 10]
  if (spec.mark === 'curve' || spec.mark === 'vector') return [10, 10, 10]
  if (spec.mark === 'network') return spec.options.flat ? [12, 1, 12] : [12, 8, 12]
  if (spec.mark === 'point') return [8, 6, z ? 8 : 1.6]
  return [10, 6, z ? 6 : 1.6]
}

/** @param {any[]} values @returns {[number, number]} */
function extent(values) {
  let lo = Infinity, hi = -Infinity
  for (const v of values) {
    if (missing(v)) continue
    const n = +v
    if (!Number.isFinite(n)) continue
    if (n < lo) lo = n
    if (n > hi) hi = n
  }
  return lo === Infinity ? [0, 1] : [lo, hi]
}

/**
 * The lowest and highest of a channel's values over the rows - with those of another channel (the
 * other end of a range) and any more values - read straight from the rows: no list of them is made.
 * @param {any[]} rows @param {Channel} c @param {Channel | null | undefined} end @param {any[]} more
 * @param {(v: any) => number} number a value as a number
 * @returns {[number, number]}
 */
function span(rows, c, end, more, number) {
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < rows.length; i++) {
    const n = number(c.get(rows[i]))
    if (n < lo) lo = n
    if (n > hi) hi = n
    if (end) {
      const m = number(end.get(rows[i]))
      if (m < lo) lo = m
      if (m > hi) hi = m
    }
  }
  for (const v of more) {
    const n = number(v)
    if (n < lo) lo = n
    if (n > hi) hi = n
  }
  return lo === Infinity || hi === -Infinity ? [0, 1] : [lo, hi]
}

/** A value as a number, or NaN - which no comparison takes for a low or a high. @param {any} v */
const finite = (v) => {
  if (missing(v)) return NaN
  const n = +v
  return Number.isFinite(n) ? n : NaN
}

/** A date - a Date, a timestamp or an ISO string - as its timestamp; a number is its own. @param {any} v */
const stamp = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : missing(v) ? NaN : (v instanceof Date ? v : toDate(v)).getTime())

/** Take one more x into a time window's edge. @param {{ newest: number, ordered: boolean }} edge @param {number} t */
function see(edge, t) {
  if (t < edge.newest) edge.ordered = false
  else edge.newest = t
}

/** @param {Channel} c */
function colorOptions(c) {
  return { scheme: c.scale.scheme, range: c.scale.range }
}

/**
 * A channel's colour scale: its type says ramp or categories - not the shape of its values, which
 * can't tell two nominal years from a numeric range.
 * @param {any} c the channel @param {any[]} values @param {keyof typeof SCHEMES} [scheme] the default scheme
 */
function colorScale(c, values, scheme, order = null) {
  return c.type === 'quantitative'
    ? scaleColor({ kind: 'sequential', domain: c.scale.domain ?? extent(values), ...colorOptions(c), scheme: c.scale.scheme ?? scheme })
    : scaleColor({ kind: 'categorical', domain: c.scale.domain ?? seenOrder(distinct(values), order), ...colorOptions(c) })
}

/**
 * Categories in the order they were first seen over a chart's life (numbers and dates stay sorted),
 * new ones taken in at the end.
 * @param {any[]} list @param {Map<unknown, number> | null} order
 */
function seenOrder(list, order) {
  if (!order || typeof list[0] === 'number' || list[0] instanceof Date) return list
  for (const v of list) if (!order.has(v)) order.set(v, order.size)
  return list.sort((a, b) => /** @type {number} */ (order.get(a)) - /** @type {number} */ (order.get(b)))
}

/** Channels a mark places its rows by - a row missing one of them can't be drawn. */
const PLACED = ['x', 'y', 'z', 'x2', 'y2', 'size', 'open', 'high', 'low', 'close', 'min', 'q1', 'median', 'q3', 'max']
/** Marks that take each row on its own: a surface needs its whole grid, a network its nodes, a curve its samples. */
const ROW_MARKS = new Set(['bar', 'point', 'line', 'area', 'candle', 'box', 'vector'])

/**
 * Whether a row can be placed: every channel it is placed by has a value - a number on a number
 * axis, a category its band axis has. null when the mark doesn't take rows one by one.
 * @param {ReturnType<typeof normalise>} spec @param {Record<string, any>} scales
 * @returns {((row: any) => boolean) | null}
 */
function placeable(spec, scales) {
  if (!ROW_MARKS.has(spec.mark)) return null
  const ch = spec.channels
  /** @type {[Channel, any][]} */
  const checks = []
  for (const name of PLACED) {
    const c = ch[name]
    if (!c?.field) continue
    const scale = scales[name.length === 2 && name[1] === '2' ? name[0] : name]
    checks.push([c, scale?.kind === 'band' ? scale : null])
  }
  if (!checks.length) return null
  return (row) => {
    for (const [c, band] of checks) {
      const v = c.get(row)
      if (missing(v)) return false
      if (band ? Number.isNaN(band(v)) : c.type !== 'nominal' && c.type !== 'ordinal' && !Number.isFinite(+v)) return false
    }
    return true
  }
}

/** The value a row is coloured by: the colour field, or (for surfaces, by default) its height. */
function colorValue(spec, row) {
  const c = spec.channels.color
  return c?.field ? c.get(row) : spec.channels.y.get(row)
}

/**
 * Equal units on x, y and z: each axis's domain - the channel's, or the data's extent - and a box in
 * the same proportions, its largest side the given box's. An axis with no extent (a flat field, a
 * curve in a plane) gets a sliver, so its scale still works.
 * @param {ReturnType<typeof normalise>} spec @param {[number, number, number]} box
 * @returns {{ box: [number, number, number], domains: Record<string, [number, number]> } | null}
 */
function equalFrame(spec, box) {
  const ch = spec.channels
  /** @type {Record<string, [number, number]>} */
  const domains = {}
  for (const name of ['x', 'y', 'z']) {
    const c = ch[name]
    // only numbers on every axis have one unit to share
    if (!c?.field || c.type !== 'quantitative') return null
    domains[name] = /** @type {[number, number]} */ (c.scale.domain ?? extent(spec.rows.map((r) => c.get(r))))
  }
  const span = (name) => domains[name][1] - domains[name][0]
  const largest = Math.max(span('x'), span('y'), span('z')) || 1
  const size = Math.max(...box), unit = size / largest, sliver = size / 50
  for (const name of ['x', 'y', 'z']) {
    if (span(name) * unit >= sliver) continue
    const mid = (domains[name][0] + domains[name][1]) / 2, half = sliver / unit / 2
    domains[name] = [mid - half, mid + half]
  }
  return { box: [span('x') * unit, span('y') * unit, span('z') * unit], domains }
}

/**
 * Scales for the channels, over all the rows (not just those shown), so the axes stay put while a
 * legend entry or filter hides some.
 * @param {ReturnType<typeof normalise>} spec @param {[number, number, number]} box
 * @param {Record<string, [number, number]>} [domains] fixed domains, for equal units - not rounded out
 */
function scalesFor(spec, box, domains, live = null, order = null) {
  const [w, h, d] = box
  const ch = spec.channels, rows = spec.rows, out = {}
  const ranges = { x: [-w / 2, w / 2], y: [0, h], z: [d / 2, -d / 2] }
  // live data's second pass, for y alone: the rest as the first pass made them
  const kept = live?.kept
  for (const name of ['x', 'y', 'z']) {
    const c = ch[name]
    if (!c?.field) continue
    if (kept && name !== 'y') {
      if (kept[name]) out[name] = kept[name]
      continue
    }
    // the values listed as ticks are always on the axis
    const listed = c.axis && c.axis.ticks
    // the other end of a range is on the axis too
    const end = name === 'x' ? ch.x2 : name === 'y' ? ch.y2 : null
    // a rule on y or z is kept in view; one on x - a deploy, say - scrolls out with the data
    const ruled = name === 'x' ? [] : (spec.options.rules ?? []).filter((r) => r.axis === name).flatMap((r) => [r.from, r.to])
    const other = end?.field ? end : null
    const more = [...(Array.isArray(listed) ? listed : []), ...ruled]
    // every value, listed - for bands, and a candle's step; an axis of numbers or dates reads the
    // rows for its ends without one
    const values = () => [...rows.map((r) => c.get(r)), ...(other ? rows.map((r) => other.get(r)) : []), ...more]
    // axis: false has no format of its own, so the scale takes the channel's - the one tooltips use
    const o = { range: ranges[name], format: (c.axis ? c.axis.format : undefined) ?? c.format }
    // bars are in bands along x and z - unless they span x to x2, along a number axis
    const banded = c.type === 'nominal' || c.type === 'ordinal' || (spec.mark === 'bar' && name !== 'y' && !(name === 'x' && ch.x2))
    // candles and boxes along a number or time axis have half a step's room at each end, so the first and
    // last aren't cut by the walls
    const half = (spec.mark === 'candle' || spec.mark === 'box') && name === 'x' && !banded && !c.scale.domain ? halfStep(values()) : 0
    const padded = (/** @type {number[]} */ [a, b]) => /** @type {[number, number]} */ (half ? [a - half, b + half] : [a, b])
    if (banded) {
      // dates in bands: by the day they name, however given - the channel's Dates against a domain of
      // date strings, a rule's date
      const dates = c.type === 'temporal'
      out[name] = scaleBand({ domain: c.scale.domain ?? distinct(values().filter((v) => !missing(v))), padding: 0.2, dates, ...o })
    } else if (c.type === 'temporal') {
      const [a, b] = padded(live?.[name] ?? (c.scale.domain ? [0, 1] : span(rows, c, other, more, stamp)))
      out[name] = scaleTime({ domain: /** @type {any} */ (c.scale.domain ?? [a, b]), ...o })
    } else if (live?.[name] && !c.scale.domain) {
      // live data's own domain (append()): a time window's span on x, y as shown
      out[name] = c.scale.type === 'log' ? scaleLog({ domain: live[name], ...o }) : scaleLinear({ domain: padded(live[name]), ...o })
    } else {
      let domain = domains?.[name] ?? c.scale.domain ?? padded(span(rows, c, other, more, finite))
      // stacked bars and areas reach the totals, not the single values
      if (name === 'y' && spec.options.stack) domain = extent([0, ...stackTotals(spec)])
      if (c.scale.type === 'log') out[name] = scaleLog({ domain, ...o })
      else if (domains) out[name] = scaleLinear({ domain, ...o })
      // a live x isn't rounded to nice ends: it would step rather than slide
      else out[name] = scaleLinear({ domain, nice: c.scale.nice ?? !(live?.stream && name === 'x'), zero: c.scale.zero ?? (name === 'y' && ['bar', 'area'].includes(spec.mark) && !ch.y2), ...o })
    }
  }
  const color = ch.color
  if (kept) {
    if (kept.color) out.color = kept.color
    if (kept.size) out.size = kept.size
    return out
  }
  if (color?.field || spec.mark === 'surface') {
    const c = color?.field ? color : ch.y
    const ticks = spec.options.legend?.ticks
    // as an axis does, a legend for numbers takes in the values listed as its ticks - and a scale
    // whose domain is given needs no values at all
    const values = c.scale.domain ? [] : [...rows.map((r) => c.get(r)), ...(c.type === 'quantitative' && Array.isArray(ticks) ? ticks : [])]
    out.color = colorScale(c, values, spec.mark === 'surface' && !color?.field ? 'viridis' : undefined, order)
  }
  const size = ch.size
  if (size?.field) {
    const unit = Math.min(...box) / 40
    // network nodes stay small beside their links, so the links read as the connections they are
    const range = spec.mark === 'network' ? [unit * 0.6, unit * 1.8] : [unit * 0.5, unit * 2]
    out.size = scaleLinear({ domain: extent(rows.map((r) => size.get(r))), range: /** @type {[number, number]} */ (size.scale.range ?? range) })
  }
  return out
}

/**
 * Half the usual gap between neighbouring x values - the room a candle needs beside it - as a number
 * (milliseconds, for dates). 0 for fewer than two values.
 * @param {any[]} values
 */
function halfStep(values) {
  const xs = [...new Set(values.map((v) => (v instanceof Date ? v.getTime() : typeof v === 'string' ? toDate(v).getTime() : Number(v))))].filter(Number.isFinite).sort((a, b) => a - b)
  if (xs.length < 2) return 0
  const gaps = xs.slice(1).map((x, i) => x - xs[i]).sort((a, b) => a - b)
  return gaps[gaps.length >> 1] / 2
}

/** Running totals per x (and z) for stacked charts. */
function stackTotals(spec) {
  const ch = spec.channels, totals = new Map()
  for (const r of spec.rows) {
    const v = Number(ch.y.get(r)) || 0
    const k = stackKey(ch, r, v)
    totals.set(k, (totals.get(k) ?? 0) + v)
  }
  return [...totals.values()]
}

// an id for each object a legend's key tells apart by identity - a format function, a container element
/** @type {WeakMap<object, number>} */
const objectIds = new WeakMap()
let objectsSeen = 0
/** @param {unknown} o */
const idOf = (o) => {
  if (o === null || (typeof o !== 'object' && typeof o !== 'function')) return o
  let id = objectIds.get(o)
  if (id === undefined) objectIds.set(o, id = ++objectsSeen)
  return `#${id}`
}

/**
 * What a legend shows, as a string: its channel's title and format, the scale's kind, domain and
 * colours, its theme, place, ticks and container. An update that leaves it unchanged keeps the legend.
 * @param {Channel} c @param {ColorScale} scale @param {string} theme @param {any} options the legend option
 */
function legendKey(c, scale, theme, options) {
  const format = typeof c.format === 'function' ? idOf(c.format) : c.format ?? null
  return JSON.stringify([c.field, c.title, format, scale.kind, scale.domain, scale.range, theme, options?.position ?? null, options?.ticks ?? null, idOf(options?.container ?? null)])
}

/** @param {ReturnType<typeof normalise>} spec @param {Chart['scales']} scales */
function axesFor(spec, scales) {
  const axes = {}
  for (const name of ['x', 'y', 'z']) {
    const c = spec.channels[name]
    if (scales[name] && c) axes[name] = { scale: scales[name], channel: c, title: (c.axis && c.axis.title) ?? c.title }
  }
  return axes
}

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const COMPACT = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const DATE = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

/** A value as text, by its channel's format (Intl options or a function). @param {Channel} c @param {any} v */
export function formatValue(c, v) {
  if (v === null || v === undefined) return ''
  const f = c.format
  if (typeof f === 'function') return String(f(v))
  if (v instanceof Date) return f ? formatter(DATE_FORMATS, f, Intl.DateTimeFormat).format(v) : DATE.format(v)
  if (typeof v === 'number') return f ? formatter(NUMBER_FORMATS, f, Intl.NumberFormat).format(v) : (Math.abs(v) >= 1e4 ? COMPACT : NUMBER).format(v)
  return String(v)
}

// A channel's Intl formatter, made once for its format options and kept: making one costs far more
// than using it, and a chart formats a value a label, a tick and a tooltip row.
/** @type {WeakMap<object, Intl.DateTimeFormat>} */
const DATE_FORMATS = new WeakMap()
/** @type {WeakMap<object, Intl.NumberFormat>} */
const NUMBER_FORMATS = new WeakMap()

/**
 * @template T @param {WeakMap<object, T>} kept @param {object} options the channel's format - the
 * object itself is the key, so one changed in place keeps the formatter it had
 * @param {new (locale: undefined, options: any) => T} Format
 * @returns {T}
 */
function formatter(kept, options, Format) {
  let f = kept.get(options)
  if (!f) kept.set(options, f = new Format(undefined, options))
  return f
}

/**
 * A node the chart no longer shows: taken out, and its GPU copies freed - not left for the garbage
 * collector, with the renderer's counts climbing on a live dashboard meanwhile.
 * @param {Node} parent @param {Node} node
 */
function dropNode(parent, node) {
  parent.remove(node)
  node.dispose()
}
