// A chart's frame: grid walls on the far sides of its box and tick labels on the near edges. Every
// candidate wall and label set is in the scene, and per-camera visibility (showFrom) picks which
// ones a frame draws - so orbiting never moves anything, and two views of one chart are each right.
import { Geometry } from '../geometry/Geometry.js'
import { Group } from '../scene/Node.js'
import { Label, Lines, Mesh } from '../scene/drawables.js'
import * as mat4 from '../math/mat4.js'
import { scaleLinear } from './scales.js'

/** @import { Camera } from '../scene/cameras.js' */
/** @import { Scale } from './scales.js' */
/** @import { Channel, Rule } from './spec.js' */

// a direction this close to an axis counts as looking along it (that axis collapses on screen)
const ALONG = 0.97
// walls closer than this to edge-on are left out
const EDGE_ON = 0.08
// a camera this little to one side counts as straight ahead when choosing which edges to label
const LEAN = 0.1

const tmp = new Float32Array(16)

/**
 * The camera's direction from the box centre, in the box's own space.
 * @param {Group} box @param {Camera} camera @param {number} cy the box centre's height
 */
function look(box, camera, cy) {
  const p = camera.worldPosition
  mat4.invert(tmp, box.worldMatrix)
  const x = tmp[0] * p[0] + tmp[4] * p[1] + tmp[8] * p[2] + tmp[12]
  const y = tmp[1] * p[0] + tmp[5] * p[1] + tmp[9] * p[2] + tmp[13] - cy
  const z = tmp[2] * p[0] + tmp[6] * p[1] + tmp[10] * p[2] + tmp[14]
  const len = Math.hypot(x, y, z) || 1
  return [x / len, y / len, z / len]
}

/**
 * @typedef {object} AxisSpec
 * @property {Scale} scale
 * @property {Channel | null} channel
 * @property {string} title
 */

/**
 * A tick of a frame as it moves: where along its axis (world units) and how far shown (0-1) at the
 * start of the frame's move and at its end. A tick is kept from frame to frame by its value and text.
 * @typedef {{ key: string, value: any, p0: number, p1: number, f0: number, f1: number, grid: boolean, labels: Label[] }} Tick
 */

/**
 * A frame's ticks, and how far through its move it is - for the frame made after it, which starts
 * each tick from where it is drawn.
 * @typedef {{ ticks: Record<string, Tick[]>, kinds: Record<string, string | null>, titles: Record<string, Label[]>, rules: RuleMove[], k: number, moving: boolean, set: (k: number) => void }} Motion
 */
/** @type {WeakMap<Group, Motion>} */
const motion = new WeakMap()

/** A tick at k (0-1) through its frame's move: [where along its axis, how far shown]. @param {Tick} t @param {number} k */
const tickAt = (t, k) => [t.p0 + (t.p1 - t.p0) * k, t.f0 + (t.f1 - t.f0) * k]

/**
 * Move a frame made from the one before (chartFrame's from) k of the way, 0-1, as its chart's data
 * tweens. A frame that doesn't move is left alone.
 * @param {Group} frame @param {number} k
 */
export function frameAt(frame, k) {
  const m = motion.get(frame)
  if (m?.moving && m.k !== k) m.set(k)
}

/** Has a frame finished its move (or never had one)? @param {Group} frame */
export function frameSettled(frame) {
  const m = motion.get(frame)
  return !m || !m.moving || m.k >= 1
}

/**
 * Walls, ticks and titles for a chart box spanning x -w/2..w/2, y 0..h, z -d/2..d/2.
 *
 * Made from the frame before (from), with the axes before (was), the ticks move: a tick the axis
 * keeps goes from where it is drawn to its new place, a new one comes in from where the old axis put
 * its value and fades in, and one the axis drops goes where the new axis puts its value and fades
 * out - so a window that slides carries its ticks and gridlines with the data, and a domain that
 * grows squeezes them, rather than the frame jumping. frameAt() moves it; a tick outside the box is
 * not drawn. Without from, the frame is drawn where it ends. Rules - reference lines and bands - are
 * placed by the scales too, and move the same way (ruleParts).
 * @param {{ box: [number, number, number], axes: { x?: AxisSpec, y?: AxisSpec, z?: AxisSpec }, theme: 'dark' | 'light', overlap: 'dim' | 'hide' | 'show',
 *   rules?: Rule[], from?: Group | null, was?: Record<string, any> | null }} options
 * @returns {Group}
 */
export function chartFrame({ box, axes, theme, overlap, rules = [], from = null, was = null }) {
  const [w, h, d] = box
  const frame = new Group({ name: 'axes', pickable: false })
  const dir = (camera) => look(frame, camera, h / 2)
  const wallColor = theme === 'light' ? '#c3c8d2' : '#3a3d47'
  /** @type {Record<string, [number, number]>} */
  const ends = { x: [-w / 2, w / 2], y: [0, h], z: [-d / 2, d / 2] }
  const prev = from ? motion.get(from) ?? null : null
  const prevK = prev ? prev.k : 1

  // each axis's ticks: the new axis's, then any the old one had that still show, on their way out
  /** @type {Record<string, Tick[]>} */
  const ticks = { x: [], y: [], z: [] }
  /** @type {Record<string, string | null>} */
  const kinds = { x: null, y: null, z: null }
  for (const name of ['x', 'y', 'z']) {
    const a = axes[name]
    if (!a || a.channel?.axis === false) continue
    const kind = kinds[name] = a.scale.kind
    const grid = kind !== 'band'
    // ticks of an axis of another kind (numbers before, categories now) aren't carried over
    const before = prev && prev.kinds[name] === kind ? prev.ticks[name] : []
    const old = new Map(before.map((t) => [t.key, t]))
    // a value's place on an axis of numbers or dates, which places values off its ends too
    const along = (/** @type {any} */ s) => (s && s.kind === kind && typeof s.invert === 'function' ? s : null)
    const oldScale = along(was?.[name]), newScale = along(a.scale)
    const list = ticks[name]
    for (const value of tickValues(a)) {
      const text = a.scale.format(value)
      const key = `${value instanceof Date ? value.getTime() : value}\u0001${text}`
      const p1 = a.scale(value), o = old.get(key)
      let p0 = p1, f0 = 1
      if (o) {
        [p0, f0] = tickAt(o, prevK)
        old.delete(key)
      } else if (prev) {
        f0 = 0
        if (oldScale) p0 = oldScale(value)
      }
      list.push({ key, value, p0, p1, f0, f1: 1, grid, labels: o ? o.labels : [] })
    }
    for (const o of old.values()) {
      const [p, f] = tickAt(o, prevK)
      if (f < 0.01) continue
      const q = newScale ? newScale(o.value) : NaN
      list.push({ ...o, p0: p, f0: f, p1: Number.isFinite(q) ? q : p, f1: 0 })
    }
  }
  const moving = Object.values(ticks).some((list) => list.some((t) => t.p0 !== t.p1 || t.f0 !== t.f1))

  // six walls, each in up to three parts: the border and the gridlines staying, those coming in and
  // those going (these two fade). A wall carries the gridlines of the two axes it spans
  /** @type {{ lines: Lines, segs: { seg: (p: number) => number[], tick: Tick, axis: string }[], part: string }[]} */
  const wallParts = []
  const wall = (/** @type {string} */ axis, /** @type {number} */ side) => {
    /** @type {[string, (p: number) => number[]][]} */
    let carries
    /** @type {number[][]} */
    let corners
    if (axis === 'y') {
      const y = side < 0 ? 0 : h
      carries = [['x', (x) => [x, y, -d / 2, x, y, d / 2]], ['z', (z) => [-w / 2, y, z, w / 2, y, z]]]
      corners = [[-w / 2, y, -d / 2], [w / 2, y, -d / 2], [w / 2, y, d / 2], [-w / 2, y, d / 2]]
    } else if (axis === 'x') {
      const x = side < 0 ? -w / 2 : w / 2
      carries = [['y', (y) => [x, y, -d / 2, x, y, d / 2]], ['z', (z) => [x, 0, z, x, h, z]]]
      corners = [[x, 0, -d / 2], [x, h, -d / 2], [x, h, d / 2], [x, 0, d / 2]]
    } else {
      const z = side < 0 ? -d / 2 : d / 2
      carries = [['y', (y) => [-w / 2, y, z, w / 2, y, z]], ['x', (x) => [x, 0, z, x, h, z]]]
      corners = [[-w / 2, 0, z], [w / 2, 0, z], [w / 2, h, z], [-w / 2, h, z]]
    }
    const k = 'xyz'.indexOf(axis)
    // a wall shows when it is on the far side of the box from the camera
    const showFrom = (camera) => -side * dir(camera)[k] > EDGE_ON
    /** @type {Record<string, { seg: (p: number) => number[], tick: Tick, axis: string }[]>} */
    const parts = { stay: [], come: [], go: [] }
    for (const [name, seg] of carries) {
      for (const tick of ticks[name]) {
        if (tick.grid) parts[tick.f1 === 0 ? 'go' : tick.f0 >= 1 ? 'stay' : 'come'].push({ seg, tick, axis: name })
      }
    }
    /** @type {number[]} */
    const rim = []
    rect((p, q) => rim.push(...p, ...q), corners[0], corners[1], corners[2], corners[3])
    for (const part of ['stay', 'come', 'go']) {
      const segs = parts[part]
      if (part !== 'stay' && !segs.length) continue
      const fixed = part === 'stay' ? rim : []
      const positions = new Float32Array(segs.length * 6 + fixed.length)
      positions.set(fixed, segs.length * 6)
      const lines = frame.add(new Lines({ geometry: new Geometry({ positions }), material: { color: wallColor }, pickable: false, showFrom }))
      wallParts.push({ lines, segs, part })
    }
  }
  for (const axis of ['x', 'y', 'z']) for (const side of [-1, 1]) wall(axis, side)

  // tick label sets: one per candidate edge, shown when it is the edge nearest the viewer
  const margin = Math.max(w, h, d) * 0.04
  const cls = (kind) => `phoria-axis-${kind} phoria-${theme}`
  /** @type {Record<string, ((p: number, m: number) => number[])[]>} */
  const edgesOf = { x: [], y: [], z: [] }
  /** @type {Record<string, Label[]>} */
  const titles = { x: [], y: [], z: [] }
  const labels = (name, edges, place) => {
    const a = axes[name]
    if (!a || a.channel?.axis === false) return
    const k = 'xyz'.indexOf(name)
    edges.forEach((edge, e) => {
      const set = frame.add(new Group({
        showFrom: (camera) => {
          const v = dir(camera)
          return Math.abs(v[k]) < ALONG && edge.when(v)
        },
      }))
      edgesOf[name].push(edge.at)
      for (const t of ticks[name]) {
        // the label it had in the frame before, if any, so its element stays on the page; one on
        // its way out gives way to the rest
        const style = { place, className: cls('tick'), priority: t.f1 === 0 ? 0 : 1, overlap }
        let label = t.labels[e]
        if (label) Object.assign(label, style)
        else label = t.labels[e] = new Label({ text: a.scale.format(t.value), ...style })
        set.add(label)
      }
      // an empty title (axis: { title: '' }) leaves the axis untitled
      if (a.title) {
        const style = { text: a.title, position: edge.title(margin), place, className: cls('title'), priority: 2, overlap }
        const title = prev?.titles[name]?.[e]
        titles[name][e] = set.add(title ? Object.assign(title, style) : new Label(style))
      }
    })
  }
  const bottom = (v) => v[1] >= -EDGE_ON
  // which side the camera is on - leaning to + so a view from straight ahead (or nearly) keeps its
  // labels where a front-on chart has them, however framing nudges the camera off centre
  const sign = (n) => (n >= -LEAN ? 1 : -1)
  // x ticks along the bottom edge nearest the viewer
  labels('x', [-1, 1].flatMap((zs) => [0, h].map((y) => ({
    when: (v) => (y === 0) === bottom(v) && sign(v[2]) === zs,
    at: (x, m) => [x, y, zs * (d / 2 + m)],
    title: (m) => [0, y, zs * (d / 2 + m * 3.5)],
  }))), 'below')
  // z ticks along the bottom edge on the viewer's side in x
  labels('z', [-1, 1].flatMap((xs) => [0, h].map((y) => ({
    when: (v) => (y === 0) === bottom(v) && sign(v[0]) === xs,
    at: (z, m) => [xs * (w / 2 + m), y, z],
    title: (m) => [xs * (w / 2 + m * 4), y, 0],
  }))), 'below')
  // y ticks up the outline edge on the screen's left: the far side in x, the near side in z
  labels('y', [-1, 1].flatMap((xs) => [-1, 1].map((zs) => ({
    when: (v) => sign(v[0]) === -xs && sign(v[2]) === zs,
    at: (y, m) => [xs * (w / 2 + m), y, zs * d / 2],
    title: (m) => [xs * (w / 2 + m), h + m * 2, zs * d / 2],
  }))), 'left')

  // everything placed k of the way through the move. A tick outside the box isn't drawn: its
  // gridline folds to a point and its labels fade out
  const eps = Math.max(w, h, d) * 1e-6
  const ruled = ruleParts(frame, { rules, axes, box, ends: [ends.x, ends.y, ends.z], prev, prevK, was, theme, overlap, dir, eps })
  const inside = (/** @type {string} */ name, /** @type {number} */ p) => p >= ends[name][0] - eps && p <= ends[name][1] + eps
  const set = (/** @type {number} */ k) => {
    m.k = k
    for (const name of ['x', 'y', 'z']) {
      for (const t of ticks[name]) {
        const [p, f] = tickAt(t, k)
        const fade = inside(name, p) ? f : 0
        edgesOf[name].forEach((at, e) => {
          const label = t.labels[e]
          if (!label) return
          label.position = at(p, margin)
          label.fade = fade
        })
      }
    }
    for (const { lines, segs, part } of wallParts) {
      const positions = lines.geometry.positions
      let shown = 0
      segs.forEach(({ seg, tick, axis }, i) => {
        const [p, f] = tickAt(tick, k)
        if (inside(axis, p)) {
          shown += f
          positions.set(seg(p), i * 6)
        } else {
          // folded to a point on the box's edge, so the chart's bounds don't take it in
          const s = seg(Math.min(Math.max(p, ends[axis][0]), ends[axis][1]))
          positions.set(s.slice(0, 3), i * 6)
          positions.set(s.slice(0, 3), i * 6 + 3)
        }
      })
      // coming or going, a part fades as one: by how far shown its gridlines are, on average
      if (part !== 'stay') lines.material.opacity = Math.min(1, shown / segs.length)
      lines.geometry.needsUpdate()
    }
    ruled.set(k)
  }
  /** @type {Motion} */
  const m = { ticks, kinds, titles, rules: ruled.moves, k: 1, moving: moving || ruled.moving, set }
  motion.set(frame, m)
  set(m.moving ? 0 : 1)
  return frame
}

// how much a rule's plane and a band's fill show
const PLANE = 0.1
const BAND = 0.14
// a rule's plane is left out when seen closer to edge-on than this: a front-on chart would show it as
// a line poking out of the box
const PLANE_EDGE = 0.25

/**
 * A rule as it moves: its ends along its axis at the start of its frame's move and at its end, and how
 * far shown at the start - kept from frame to frame by its place in the list, so a rule whose value
 * changes slides to it. Its labels are kept with it, one a candidate edge.
 * @typedef {{ key: string, lo0: number, lo1: number, hi0: number, hi1: number, f0: number, labels: Label[] }} RuleMove
 */

/**
 * Where a rule's ends fall on an axis, low then high: a band of categories covers theirs whole.
 * @param {Scale} s @param {Rule} r @returns {[number, number]}
 */
function ruleSpan(s, r) {
  const a = s(r.from), b = s(r.to)
  const half = s.kind === 'band' && r.band ? Math.abs(s.step ?? 0) / 2 : 0
  return [Math.min(a, b) - half, Math.max(a, b) + half]
}

/**
 * A chart frame's rules, added to it: a line is a faint plane across the box at its value (when not seen
 * edge-on), with a line on each wall it crosses; a band is a fill on each wall it crosses, edged with lines. A wall's part
 * shows when the wall does - on the far side of the box - so the rule is drawn behind the data. Its
 * label is at its end: a y rule's at the right, an x or z rule's at the top, on the far side.
 * @param {Group} frame
 * @param {{ rules: Rule[], axes: Record<string, AxisSpec | undefined>, box: [number, number, number], ends: [number, number][],
 *   prev: Motion | null, prevK: number, was: Record<string, any> | null, theme: string, overlap: 'dim' | 'hide' | 'show',
 *   dir: (camera: Camera) => number[], eps: number }} options
 * @returns {{ moves: RuleMove[], moving: boolean, set: (k: number) => void }}
 */
function ruleParts(frame, { rules, axes, box, ends, prev, prevK, was, theme, overlap, dir, eps }) {
  const base = theme === 'light' ? '#2b2f37' : '#c8ccd4'
  const margin = Math.max(...box) * 0.02
  // a rule on a wall sits this far inside it - towards the camera, the wall being a far one - so where
  // it meets the wall's border or a gridline (an SLA at the top of the axis) it is drawn in front of
  // them, not fighting them for the same depth
  const inset = Math.max(...box) * 0.002
  const before = new Map((prev?.rules ?? []).map((r) => [r.key, r]))
  const sign = (/** @type {number} */ n) => (n >= -LEAN ? 1 : -1)
  /** @param {number} A @param {number} a @param {number} N @param {number} n @param {number} T @param {number} t */
  const point = (A, a, N, n, T, t) => {
    const p = [0, 0, 0]
    p[A] = a; p[N] = n; p[T] = t
    return p
  }
  /** @type {RuleMove[]} */
  const moves = []
  /** @type {{ move: RuleMove, A: number, band: boolean, walls: { N: number, T: number, n: number, lines: Lines, fill: Mesh | null }[], plane: Mesh | null, labels: { label: Label, at: (p: number) => number[] }[] }[]} */
  const parts = []
  rules.forEach((r, i) => {
    const a = axes[r.axis]
    if (!a) return
    const A = 'xyz'.indexOf(r.axis)
    const [lo1, hi1] = ruleSpan(a.scale, r)
    if (!Number.isFinite(lo1) || !Number.isFinite(hi1)) return
    const key = `${r.axis}\u0001${i}\u0001${r.band}`
    const o = before.get(key)
    let lo0 = lo1, hi0 = hi1, f0 = 1
    if (o) {
      lo0 = o.lo0 + (o.lo1 - o.lo0) * prevK
      hi0 = o.hi0 + (o.hi1 - o.hi0) * prevK
      f0 = o.f0 + (1 - o.f0) * prevK
    } else if (prev) {
      // new: from where the old axis put it, fading in
      f0 = 0
      const s = was?.[r.axis]
      if (s && s.kind === a.scale.kind && typeof s.invert === 'function') {
        const [p, q] = ruleSpan(s, r)
        if (Number.isFinite(p) && Number.isFinite(q)) [lo0, hi0] = [p, q]
      }
    }
    /** @type {RuleMove} */
    const move = { key, lo0, lo1, hi0, hi1, f0, labels: o ? o.labels : [] }
    moves.push(move)
    const color = r.color ?? base
    const others = [0, 1, 2].filter((k) => k !== A)
    const walls = []
    for (const N of others) {
      for (const side of [-1, 1]) {
        const T = /** @type {number} */ (others.find((k) => k !== N))
        const showFrom = (/** @type {Camera} */ camera) => -side * dir(camera)[N] > EDGE_ON
        const lines = frame.add(new Lines({ name: 'rule-line', geometry: new Geometry({ positions: new Float32Array(r.band ? 12 : 6) }), material: { color, width: r.band ? 1 : 2 }, pickable: false, showFrom }))
        const fill = r.band
          ? frame.add(new Mesh({ name: 'rule-fill', geometry: new Geometry({ positions: new Float32Array(12), indices: [0, 1, 2, 0, 2, 3] }), material: { color, opacity: BAND, doubleSided: true, unlit: true }, pickable: false, showFrom }))
          : null
        walls.push({ N, T, n: side < 0 ? ends[N][0] + inset : ends[N][1] - inset, lines, fill })
      }
    }
    const plane = r.band
      ? null
      : frame.add(new Mesh({ name: 'rule-plane', geometry: new Geometry({ positions: new Float32Array(12), indices: [0, 1, 2, 0, 2, 3] }), material: { color, opacity: PLANE, doubleSided: true, unlit: true }, pickable: false, showFrom: (camera) => Math.abs(dir(camera)[A]) > PLANE_EDGE }))
    // its label at its end, on the far side: one set a side, shown from the other
    const labels = []
    if (r.label) {
      const [E, e, F, place] = A === 1 ? [0, ends[0][1], 2, 'right'] : [1, ends[1][1], A === 0 ? 2 : 0, 'above']
      ;[-1, 1].forEach((fs, c) => {
        const set = frame.add(new Group({ name: 'rule-labels', showFrom: (camera) => sign(dir(camera)[F]) === -fs }))
        const style = { text: /** @type {string} */ (r.label), place: /** @type {any} */ (place), className: `phoria-rule phoria-${theme}`, priority: 2, overlap }
        let label = move.labels[c]
        if (label) Object.assign(label, style)
        else label = move.labels[c] = new Label(style)
        set.add(label)
        const f = ends[F][fs < 0 ? 0 : 1]
        labels.push({ label, at: (/** @type {number} */ p) => point(A, p, E, e + (place === 'right' ? 0 : margin), F, f) })
      })
    }
    parts.push({ move, A, band: r.band, walls, plane, labels })
  })

  /** @param {number} k */
  const set = (k) => {
    for (const { move: m, A, band, walls, plane, labels } of parts) {
      const [e0, e1] = ends[A]
      let lo = m.lo0 + (m.lo1 - m.lo0) * k, hi = m.hi0 + (m.hi1 - m.hi0) * k
      const f = m.f0 + (1 - m.f0) * k
      // a line outside the box isn't drawn; a band is cut at its ends
      const shown = band ? hi >= e0 - eps && lo <= e1 + eps : lo >= e0 - eps && lo <= e1 + eps
      if (band) {
        lo = Math.max(lo, e0)
        hi = Math.min(hi, e1)
      }
      for (const { N, T, n, lines, fill } of walls) {
        lines.visible = shown
        if (fill) fill.visible = shown
        if (!shown) continue
        const [t0, t1] = ends[T]
        const p = lines.geometry.positions
        p.set(point(A, lo, N, n, T, t0), 0)
        p.set(point(A, lo, N, n, T, t1), 3)
        if (band) {
          p.set(point(A, hi, N, n, T, t0), 6)
          p.set(point(A, hi, N, n, T, t1), 9)
        }
        lines.material.opacity = f
        lines.geometry.needsUpdate()
        if (fill) {
          const q = fill.geometry.positions
          q.set(point(A, lo, N, n, T, t0), 0)
          q.set(point(A, hi, N, n, T, t0), 3)
          q.set(point(A, hi, N, n, T, t1), 6)
          q.set(point(A, lo, N, n, T, t1), 9)
          fill.material.opacity = BAND * f
          fill.geometry.needsUpdate()
        }
      }
      if (plane) {
        plane.visible = shown
        if (shown) {
          const [B, C] = [0, 1, 2].filter((j) => j !== A)
          const [b0, b1] = ends[B], [c0, c1] = ends[C]
          const q = plane.geometry.positions
          q.set(point(A, lo, B, b0, C, c0), 0)
          q.set(point(A, lo, B, b1, C, c0), 3)
          q.set(point(A, lo, B, b1, C, c1), 6)
          q.set(point(A, lo, B, b0, C, c1), 9)
          plane.material.opacity = PLANE * f
          plane.geometry.needsUpdate()
        }
      }
      for (const { label, at } of labels) {
        label.position = at((lo + hi) / 2)
        label.fade = shown ? f : 0
      }
    }
  }
  const moving = moves.some((m) => m.lo0 !== m.lo1 || m.hi0 !== m.hi1 || m.f0 !== 1)
  return { moves, moving, set }
}

/**
 * Everything a frame shows, as a string: its kind, box, theme and overlap rule, and for each axis its
 * scale's kind, range and domain, its title, whether it is drawn, and each tick's place and text. Two
 * frames with the same key look the same - so an update that leaves the axes alone keeps its frame
 * rather than making its walls, lines and labels again.
 * @param {'chart' | 'origin'} kind
 * @param {{ box: [number, number, number], axes: { x?: AxisSpec, y?: AxisSpec, z?: AxisSpec }, theme: string, overlap: string, rules?: Rule[] }} options
 * @returns {string}
 */
export function frameKey(kind, { box, axes, theme, overlap, rules = [] }) {
  const axis = (/** @type {AxisSpec | undefined} */ a) => a && [a.scale.kind, a.scale.range, a.scale.domain, a.title, a.channel?.axis === false,
    tickValues(a).map((t) => [a.scale(t), a.scale.format(t)])]
  const ruled = rules.map((r) => {
    const a = axes[r.axis]
    return a ? [r.axis, r.band, ruleSpan(a.scale, r), r.label, r.color] : null
  })
  return JSON.stringify([kind, box, theme, overlap, axis(axes.x), axis(axes.y), axis(axes.z), ruled])
}

/**
 * The values an axis marks: those it lists, or about as many as it asks for (five unless it says).
 * @param {AxisSpec} a
 */
function tickValues(a) {
  const axis = a.channel?.axis, ticks = axis ? axis.ticks : undefined
  if (!Array.isArray(ticks)) return a.scale.kind === 'band' ? a.scale.ticks() : a.scale.ticks(ticks ?? 5)
  const [r0, r1] = a.scale.range, lo = Math.min(r0, r1), hi = Math.max(r0, r1)
  return ticks.filter((t) => a.scale(t) >= lo - 1e-9 && a.scale(t) <= hi + 1e-9)
}

/**
 * Axes as on a blackboard (frame: 'origin'): a line through zero for each, an arrowhead at its
 * positive end and its name there, small ticks across it with their values - in place of the walls
 * chartFrame boxes a chart in with. An axis whose domain doesn't reach zero crosses the others at
 * its start. Ticks at zero are left unlabelled, where the axes meet.
 * @param {{ box: [number, number, number], axes: Partial<Record<'x' | 'y' | 'z', AxisSpec>>, theme: 'dark' | 'light', overlap: 'dim' | 'hide' | 'show' }} options
 * @returns {Group}
 */
export function originFrame({ box, axes, theme, overlap }) {
  const frame = new Group({ name: 'axes', pickable: false })
  const color = theme === 'light' ? '#5a606c' : '#9aa0ad'
  const cls = (kind) => `phoria-axis-${kind} phoria-${theme}`
  const size = Math.max(...box), tick = size * 0.012, margin = size * 0.03, overshoot = size * 0.04
  // where each axis crosses the others: at zero, or its start when zero is out of its range
  const zero = (name) => {
    const a = axes[name]
    if (!a) return 0
    if (a.scale.kind === 'band') return Math.min(...a.scale.range)
    const [d0, d1] = a.scale.domain
    return a.scale(Math.min(Math.max(0, Math.min(d0, d1)), Math.max(d0, d1)))
  }
  const origin = { x: zero('x'), y: zero('y'), z: zero('z') }
  const shown = (/** @type {'x' | 'y' | 'z'} */ name) => axes[name] && axes[name].channel?.axis !== false
  for (const name of /** @type {('x' | 'y' | 'z')[]} */ (['x', 'y', 'z'])) {
    if (!shown(name)) continue
    const a = /** @type {AxisSpec} */ (axes[name]), k = 'xyz'.indexOf(name)
    const at = (/** @type {number} */ v) => {
      const p = [origin.x, origin.y, origin.z]
      p[k] = v
      return p
    }
    const [r0, r1] = a.scale.range
    // z's range runs from the front of the box to the back (z: [d / 2, -d / 2]), so its positive end,
    // where the arrow goes, is the low end of the range
    const lo = Math.min(r0, r1), hi = Math.max(r0, r1), ahead = name === 'z' ? r0 >= r1 ? lo : hi : hi
    const behind = ahead === hi ? lo : hi, sign = ahead === hi ? 1 : -1
    frame.add(new Lines({ geometry: new Geometry({ positions: [...at(behind), ...at(ahead + sign * overshoot)] }), material: { color, width: 1.5 }, arrows: 'end', pickable: false }))
    // ticks: across the axis, in the plane of the next one (x and z ticks stand up, y's run along x)
    const across = name === 'y' ? 0 : 1, p = []
    const values = a.scale.kind === 'band' ? [] : tickValues(a)
    for (const t of values) {
      const c = at(a.scale(t))
      const u = [...c], v = [...c]
      u[across] -= tick
      v[across] += tick
      p.push(...u, ...v)
      if (Math.abs(t) < 1e-12) continue
      const label = [...c]
      if (name === 'y') label[0] -= margin
      else label[1] -= margin
      frame.add(new Label({ text: a.scale.format(t), position: label, place: name === 'y' ? 'left' : 'below', className: cls('tick'), priority: 1, overlap }))
    }
    if (p.length) frame.add(new Lines({ geometry: new Geometry({ positions: p }), material: { color, width: 1.5 }, pickable: false }))
    const end = at(ahead + sign * (overshoot + margin))
    frame.add(new Label({ text: a.title || name, position: end, place: name === 'y' ? 'above' : 'right', className: cls('title'), priority: 2, overlap }))
  }
  return frame
}

/**
 * Rings around the origin for curved coordinates (with frame: 'origin'), as polar graph paper - faint,
 * under the axes. A polar curve's rings stand upright with it, with spokes every 30°; a polar
 * surface's lie on the floor, with spokes; a cylinder's lie under it, its outermost repeated at its
 * top; a sphere's lie round its equator, with two upright circles through its poles at the outermost.
 * The rings are at round radii out to how far the shape reaches. When labelled - for a polar plot,
 * or for data - each ring says its radius, counted from the value at the centre (a dB floor, say),
 * and the angles are marked round the outermost every 30°, with spokes out to them. The angles start
 * where theta 0 points and turn the way theta does (angles: { zero, clockwise }).
 * @param {{ coords: string, upright: boolean, rows: any[], scales: { x?: Scale, y?: Scale, z?: Scale },
 *   theme: 'dark' | 'light', overlap?: 'dim' | 'hide' | 'show', rings?: import('./functions.js').Rings | null }} options
 * @returns {Group | null}
 */
export function curvedGuides({ coords, upright, rows, scales, theme, overlap = 'dim', rings = null }) {
  const { x, y, z } = scales
  if (!x || !y || !z) return null
  // the origin - or, for an axis that doesn't reach it, that axis's nearest end
  const zero = (/** @type {Scale} */ s) => {
    const [d0, d1] = s.domain
    return Math.min(Math.max(0, Math.min(d0, d1)), Math.max(d0, d1))
  }
  const o = [zero(x), zero(y), zero(z)]
  // how far the shape reaches from the axis the rings turn about (from the origin, for a sphere) -
  // or as far as r's domain pins it
  let reach = 0, low = Infinity, high = -Infinity
  for (const r of rows) {
    reach = Math.max(reach, coords === 'spherical' ? Math.hypot(r.x, r.y, r.z) : upright ? Math.hypot(r.x, r.y) : Math.hypot(r.x, r.z))
    low = Math.min(low, r.y)
    high = Math.max(high, r.y)
  }
  if (rings?.reach) reach = rings.reach
  if (!(reach > 0)) return null
  // round values out from the one at the centre, each ring at its distance from there
  const offset = rings?.offset ?? 0
  const values = scaleLinear({ domain: [offset, offset + reach] })
  const ticks = values.ticks(4).filter((t) => t - offset > reach * 1e-6)
  const radii = ticks.map((t) => t - offset)
  const outer = /** @type {number} */ (radii.at(-1) ?? reach)
  const labelled = !!rings?.labelled
  // where theta 0 points, and which way theta turns - where each angle's label goes
  const zeroAt = rings?.zero ?? 0, sign = rings?.sign ?? 1
  const angleAt = (/** @type {number} */ a) => zeroAt + sign * a
  const positions = /** @type {number[]} */ ([])
  const put = (/** @type {number[]} */ p) => positions.push(x(p[0]), y(p[1]), z(p[2]))
  const SIDES = 96
  /** A circle, from the point at each angle round it. @param {(a: number) => number[]} at */
  const circle = (at) => {
    for (let i = 0; i < SIDES; i++) {
      put(at(i / SIDES * 2 * Math.PI))
      put(at((i + 1) / SIDES * 2 * Math.PI))
    }
  }
  // on the floor at a height: theta turning from +x towards +z, as the surfaces are sampled
  const flat = (/** @type {number} */ r, /** @type {number} */ h) => (/** @type {number} */ a) => [o[0] + r * Math.cos(a), h, o[2] + r * Math.sin(a)]
  const standing = (/** @type {number} */ r) => (/** @type {number} */ a) => [o[0] + r * Math.cos(a), o[1] + r * Math.sin(a), o[2]]
  // the plane the rings are read in: upright for a polar curve, else on the floor - under a
  // cylinder, through a sphere's middle
  const base = upright ? standing : (/** @type {number} */ r) => flat(r, coords === 'cylindrical' ? low : o[1])
  // from the centre out to the outermost ring, every 30°
  const spokes = () => {
    const centre = base(0)(0)
    for (let i = 0; i < 12; i++) {
      put(centre)
      put(base(outer)(i * Math.PI / 6))
    }
  }
  for (const r of radii) circle(base(r))
  if (upright || coords === 'polar' || labelled) spokes()
  if (coords === 'cylindrical') circle(flat(outer, high))
  if (coords === 'spherical') {
    circle((a) => [o[0] + outer * Math.cos(a), o[1] + outer * Math.sin(a), o[2]])
    circle((a) => [o[0], o[1] + outer * Math.sin(a), o[2] + outer * Math.cos(a)])
  }
  const color = theme === 'light' ? '#5a606c' : '#9aa0ad'
  const group = new Group({ name: 'guides', pickable: false })
  group.add(new Lines({ geometry: new Geometry({ positions }), material: { color, opacity: 0.3, width: 1 }, pickable: false }))
  if (!labelled) return group
  const world = (/** @type {number[]} */ p) => /** @type {[number, number, number]} */ ([x(p[0]), y(p[1]), z(p[2])])
  const cls = (/** @type {string} */ kind) => `phoria-axis-${kind} phoria-${theme}`
  // each ring's value, between the spokes at 0° and 30° - clear of both
  ticks.forEach((t, i) => {
    group.add(new Label({ text: values.format(t), position: world(base(radii[i])(angleAt(Math.PI / 12))), className: cls('tick'), priority: 1, overlap }))
  })
  // the angles round the outside
  for (let i = 0; i < 12; i++) {
    group.add(new Label({ text: `${i * 30}°`, position: world(base(outer * 1.12)(angleAt(i * Math.PI / 6))), className: cls('tick'), priority: 1, overlap }))
  }
  return group
}

/** Four edges of a rectangle as segments. */
function rect(seg, a, b, c, e) {
  seg(a, b)
  seg(b, c)
  seg(c, e)
  seg(e, a)
}
