// Label placement and overlap resolution, as plain arithmetic on boxes - no DOM, so it is testable
// and the label layer stays a thin writer of styles.

/** @import { LabelPlace, LabelPlacement } from './scene/drawables.js' */

// gap between a point and a label placed beside it, in CSS pixels
const GAP = 6
// how far labels set at an edge of the view sit in from it, in CSS pixels
const EDGE = 16
// grid cell size for finding neighbours quickly
const CELL = 64
// how much room labels need, as shares of the smaller line height. A label newly showing needs clear
// space beside those placed, so two names side by side never read as one, and may run into another
// above or below only by a little (a line box has empty leading). One already showing holds on
// through less room - until it comes almost to touching one beside it, or runs further into one above
// or below - so labels don't flicker in and out as the view moves, nor stay touching once it stops
const NEW_ROOM = { beside: 0.5, above: 0.1 }
const KEEP_ROOM = { beside: 0.15, above: 0.2 }

/**
 * Top-left corner of a label box placed relative to its point.
 * @param {number} x @param {number} y the point, in pixels
 * @param {number} width @param {number} height the label's size
 * @param {LabelPlace} place where the label goes relative to the point
 * @param {[number, number]} offset extra shift in pixels
 * @param {'left' | 'right' | null} [edge] set at that edge of the view instead, level with the point
 * @param {number} [viewWidth] the view's width, for edge: 'right'
 * @returns {[number, number]}
 */
export function placeBox(x, y, width, height, place, offset, edge = null, viewWidth = 0) {
  // at an edge of the view, level with the point: offset moves it in from the edge, and up or down
  if (edge) return [edge === 'left' ? EDGE + offset[0] : viewWidth - EDGE - width - offset[0], y - height / 2 + offset[1]]
  let left = x - width / 2, top = y - height / 2
  if (place === 'above') top = y - height - GAP
  else if (place === 'below') top = y + GAP
  else if (place === 'left') left = x - width - GAP
  else if (place === 'right') left = x + GAP
  return [left + offset[0], top + offset[1]]
}

/**
 * Space out the labels in a column at an edge of the view, so callouts never overlap: in each
 * column they keep the order of their points, top to bottom, at least `gap` apart. Labels that would
 * run into each other move as a group, centred where they wanted to be on average - so each stays
 * as near its point as it can - and the group is kept inside the view. Changes each box's top.
 * @param {{ top: number, height: number, edge?: 'left' | 'right' | null }[]} boxes
 * @param {number} height the view's height
 * @param {number} [gap]
 */
export function stackColumns(boxes, height, gap = 4) {
  for (const side of ['left', 'right']) {
    const column = boxes.filter((b) => b.edge === side).sort((a, b) => a.top - b.top)
    /** @type {{ items: typeof column, wants: number[], top: number, height: number }[]} */
    const groups = []
    for (const box of column) {
      let group = { items: [box], wants: [box.top], top: box.top, height: box.height }
      // merge with the group above while they would overlap
      while (groups.length) {
        const above = groups[groups.length - 1]
        if (above.top + above.height + gap <= group.top) break
        groups.pop()
        const items = [...above.items, ...group.items], wants = [...above.wants, ...group.wants]
        let offset = 0, shift = 0
        for (let i = 0; i < items.length; i++) {
          shift += wants[i] - offset
          offset += items[i].height + gap
        }
        const total = offset - gap
        group = { items, wants, top: Math.min(Math.max(shift / items.length, 0), Math.max(0, height - total)), height: total }
      }
      groups.push(group)
    }
    for (const group of groups) {
      let top = group.top
      for (const box of group.items) {
        box.top = top
        top += box.height + gap
      }
    }
  }
}

/**
 * Line up each column of labels at an edge of the view: every label in it as wide as the widest, the
 * right column's moved in to keep its right side at the edge - so their leaders all start from the
 * same line and none runs under a neighbour. Changes each box's width (and left, on the right).
 * @param {{ left: number, width: number, edge?: 'left' | 'right' | null }[]} boxes
 */
export function alignColumns(boxes) {
  for (const side of ['left', 'right']) {
    const column = boxes.filter((b) => b.edge === side)
    const widest = Math.max(0, ...column.map((b) => b.width))
    for (const b of column) {
      if (side === 'right') b.left -= widest - b.width
      b.width = widest
    }
  }
}

/**
 * Where a leader line from a label's point meets its box: the nearest point of the box, or null
 * when the point is in (or touching) the box and needs no line. A callout in a column at an edge is
 * met at the inner end of its bottom edge, where an underline ends - and always gets its line.
 * @param {number} x @param {number} y the point
 * @param {{ left: number, top: number, width: number, height: number }} box
 * @param {'left' | 'right' | null} [edge]
 * @param {number} [rule] the thickness of its underline (its bottom border), whose middle the line meets
 * @returns {[number, number] | null}
 */
export function leaderEnd(x, y, box, edge = null, rule = 0) {
  if (edge) return [edge === 'left' ? box.left + box.width : box.left, box.top + box.height - rule / 2]
  const tx = Math.min(Math.max(x, box.left), box.left + box.width)
  const ty = Math.min(Math.max(y, box.top), box.top + box.height)
  return Math.hypot(tx - x, ty - y) < 2 ? null : [tx, ty]
}

/**
 * @typedef {object} LabelBox
 * @property {number} left
 * @property {number} top
 * @property {number} width
 * @property {number} height
 * @property {number} priority higher is kept first
 * @property {'hide' | 'dim' | 'show'} overlap what to do when it loses: hide, dim, or never lose
 * @property {number} depth nearer is kept first among equal priorities
 * @property {boolean} [sticky] it was showing last frame, so it holds its place more firmly
 * @property {boolean} [covered] geometry is in front of it, so it loses to every label
 */

/** @typedef {'show' | 'dim' | 'hide'} LabelState */

/**
 * A label's box as arranged, with its point (CSS pixels) and the edge column it is in, if any.
 * @typedef {LabelBox & { x: number, y: number, edge: 'left' | 'right' | null }} PlacedBox
 */

/**
 * A label to arrange: where its point is on screen, its size, how it is placed and how it competes.
 * @typedef {object} Arrangeable
 * @property {[number, number]} ndc its point, -1 to 1
 * @property {number} width @property {number} height CSS pixels
 * @property {Required<LabelPlacement>} style
 * @property {number} depth
 * @property {boolean} sticky it showed last frame
 * @property {boolean} covered geometry is in front of its point
 */

/**
 * Every label's box, and which to show, dim or hide - HTML labels and GPU labels together, so they
 * give way to each other: each placed by its point, columns at the edges lined up and spaced out,
 * then the overlaps resolved.
 * @param {Arrangeable[]} items
 * @param {number} width @param {number} height the view, CSS pixels
 * @returns {{ boxes: PlacedBox[], states: LabelState[] }}
 */
export function arrange(items, width, height) {
  const boxes = items.map((item) => {
    const x = (item.ndc[0] * 0.5 + 0.5) * width
    const y = (0.5 - item.ndc[1] * 0.5) * height
    const s = item.style
    const [left, top] = placeBox(x, y, item.width, item.height, s.place, s.offset, s.edge, width)
    // a label showing last frame holds its place more firmly, so labels don't flicker as the view moves
    return { left, top, width: item.width, height: item.height, priority: s.priority, overlap: s.overlap,
      depth: item.depth, sticky: item.sticky, covered: item.covered, x, y, edge: s.edge }
  })
  // callouts in a column at an edge are lined up, and spaced out in order, never on top of each other
  alignColumns(boxes)
  stackColumns(boxes, height)
  return { boxes, states: layoutLabels(boxes) }
}

/**
 * Which labels to show, dim or hide. 'show' labels go first, then higher priorities, then labels
 * already showing, then nearer ones. A label that crowds one already placed loses - a new one
 * without half its line height of space beside it, one showing last frame once it comes almost
 * to touching it: hidden, or dimmed if its overlap is 'dim'. A covered label always loses, unless its overlap is 'show'. Dimmed labels
 * don't block others. Greedy and stable, so the same view always gives the same answer.
 * @param {LabelBox[]} boxes
 * @returns {LabelState[]} by index
 */
export function layoutLabels(boxes) {
  const n = boxes.length
  /** @type {LabelState[]} */
  const states = new Array(n).fill('hide')
  // every label shown whatever it meets: nothing to work out
  let contested = false
  for (let i = 0; i < n && !contested; i++) contested = boxes[i].overlap !== 'show'
  if (!contested) return states.fill('show')
  const order = placingOrder(boxes)

  // the boxes placed so far, by the grid cells they cover: each cell the head of a list of entries,
  // each entry a box and the next entry - typed arrays, so thousands of labels make no garbage. The
  // grid covers the boxes, its cells larger when they are spread wide
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let i = 0; i < n; i++) {
    const b = boxes[i]
    if (b.left < x0) x0 = b.left
    if (b.top < y0) y0 = b.top
    if (b.left + b.width > x1) x1 = b.left + b.width
    if (b.top + b.height > y1) y1 = b.top + b.height
  }
  const size = Math.max(CELL, (x1 - x0) / 512, (y1 - y0) / 512)
  const cols = Math.floor((x1 - x0) / size) + 1, rows = Math.floor((y1 - y0) / size) + 1
  const head = grow('head', cols * rows).fill(-1, 0, cols * rows)
  let entries = 0
  for (let k = 0; k < n; k++) {
    const i = order[k], box = boxes[i]
    const cx0 = Math.floor((box.left - x0) / size), cx1 = Math.floor((box.left + box.width - x0) / size)
    const cy0 = Math.floor((box.top - y0) / size), cy1 = Math.floor((box.top + box.height - y0) / size)
    if (box.overlap !== 'show') {
      let blocked = !!box.covered
      // a new label looks in the cells its space beside it reaches too
      const room = box.sticky ? KEEP_ROOM : NEW_ROOM
      const space = Math.max(0, box.height * room.beside)
      const sx0 = Math.max(0, Math.floor((box.left - space - x0) / size))
      const sx1 = Math.min(cols - 1, Math.floor((box.left + box.width + space - x0) / size))
      for (let cy = cy0; cy <= cy1 && !blocked; cy++) {
        for (let cx = sx0; cx <= sx1 && !blocked; cx++) {
          for (let e = head[cy * cols + cx]; e >= 0; e = pool.next[e]) {
            const other = boxes[pool.box[e]]
            if (crowds(box, other, room)) {
              blocked = true
              break
            }
          }
        }
      }
      if (blocked) {
        states[i] = box.overlap === 'dim' ? 'dim' : 'hide'
        continue
      }
    }
    states[i] = 'show'
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        if (entries >= pool.box.length) {
          grow('box', entries + 1)
          grow('next', entries + 1)
        }
        const c = cy * cols + cx
        pool.box[entries] = i
        pool.next[entries] = head[c]
        head[c] = entries++
      }
    }
  }
  return states
}

/**
 * Whether a label crowds one placed: closer beside it than the room it needs, and running into it
 * above or below by more than it may - both shares of the smaller line height.
 * @param {LabelBox} a @param {LabelBox} b @param {{ beside: number, above: number }} room
 */
function crowds(a, b, room) {
  const line = Math.min(a.height, b.height)
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) + line * room.beside
  const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)
  return w > 0 && h > line * room.above
}

// the grid's lists, kept from frame to frame and grown as needed
const pool = { head: new Int32Array(1024), box: new Int32Array(1024), next: new Int32Array(1024) }

/** One of the pool's arrays, at least this long. @param {'head' | 'box' | 'next'} name @param {number} length */
function grow(name, length) {
  if (pool[name].length < length) {
    const bigger = new Int32Array(Math.max(length, pool[name].length * 2))
    bigger.set(pool[name])
    pool[name] = bigger
  }
  return pool[name]
}

/**
 * The order labels are placed in: 'show' labels first, then higher priorities, then labels already
 * showing, then nearer ones, then as given. Labels fall into a few groups by the first three; each
 * group is sorted by depth as numbers - its depth, quantised, and its index packed into one - which
 * sorts natively, with no comparing function called for every pair of thousands.
 * @param {LabelBox[]} boxes
 * @returns {Uint32Array}
 */
function placingOrder(boxes) {
  const n = boxes.length
  const order = new Uint32Array(n)
  for (let i = 0; i < n; i++) order[i] = i
  const show = (/** @type {LabelBox} */ b) => (b.overlap === 'show' ? 1 : 0)
  // more than the packing holds (a million): compared pair by pair
  if (n >= 1048576) {
    return order.sort((a, b) => show(boxes[b]) - show(boxes[a]) || boxes[b].priority - boxes[a].priority ||
      (boxes[b].sticky ? 1 : 0) - (boxes[a].sticky ? 1 : 0) || boxes[a].depth - boxes[b].depth || a - b)
  }
  // by priority, then four ways by show and sticky - number keys, and the last group tried first, as
  // neighbours mostly share one
  /** @typedef {{ show: number, priority: number, sticky: number, members: number[] }} Group */
  /** @type {Map<number, (Group | undefined)[]>} */
  const byPriority = new Map()
  /** @type {Group[]} */
  const groups = []
  /** @type {Group | null} */
  let last = null
  for (let i = 0; i < n; i++) {
    const b = boxes[i], sh = show(b), sticky = b.sticky ? 1 : 0
    if (last && last.priority === b.priority && last.show === sh && last.sticky === sticky) {
      last.members.push(i)
      continue
    }
    let four = byPriority.get(b.priority)
    if (!four) byPriority.set(b.priority, four = [undefined, undefined, undefined, undefined])
    let g = four[sh * 2 + sticky]
    if (!g) groups.push(g = four[sh * 2 + sticky] = { show: sh, priority: b.priority, sticky, members: [] })
    g.members.push(i)
    last = g
  }
  const sorted = groups.sort((a, b) => b.show - a.show || b.priority - a.priority || b.sticky - a.sticky)
  let at = 0
  for (const { members } of sorted) {
    let near = Infinity, far = -Infinity
    for (const i of members) {
      const d = boxes[i].depth
      if (d < near) near = d
      if (d > far) far = d
    }
    // depth to 2^32 steps, the index (under 2^20) below it: exact in a double
    const scale = far > near ? 4294967295 / (far - near) : 0
    const packed = new Float64Array(members.length)
    for (let j = 0; j < members.length; j++) {
      const i = members[j]
      packed[j] = Math.floor((boxes[i].depth - near) * scale) * 1048576 + i
    }
    packed.sort()
    for (let j = 0; j < packed.length; j++) order[at++] = packed[j] % 1048576
  }
  return order
}
