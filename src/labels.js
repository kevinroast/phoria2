// HTML labels over the canvas: one absolutely positioned element per label, moved each frame to its
// projected position. Crisp at any pixel ratio, styleable with CSS, and selectable/accessible like
// any text on the page. Overlapping labels give way by priority (see labelLayout.js).
import { arrange, leaderEnd } from './labelLayout.js'
import { addStyle } from './css.js'
import { zoomedOut } from './frame.js'

/** @import { FrameLabel } from './frame.js' */
/** @import { LabelState, PlacedBox } from './labelLayout.js' */

/**
 * A GPU label taking part in the layout beside the HTML ones (src/text/labels.js): its size in, and
 * how it came out - its state, and its box.
 * @typedef {object} LaidOut
 * @property {FrameLabel & { occluded?: boolean }} label
 * @property {number} width @property {number} height
 * @property {boolean} sticky it showed last frame
 * @property {LabelState} [state] @property {PlacedBox} [box] where it was put
 */

/**
 * What happened to this frame's labels.
 * @typedef {object} LabelStats
 * @property {number} total
 * @property {number} shown
 * @property {number} overlapped hidden because a higher-priority label was in the way
 * @property {number} dimmed drawn faint because a higher-priority label or geometry was in front (overlap: 'dim')
 * @property {number} occluded hidden because geometry was in front (overlap: 'hide')
 * @property {number} offscreen behind the camera or outside the view
 * @property {number} zoomedOut hidden because the view isn't zoomed in to their minScale
 * @property {number} [gpu] of the total, how many are drawn by the GPU (render: 'gpu')
 */

/**
 * A label's element and what is known of it. `drawn` is what its style was last given - display,
 * opacity, place, z-index, column width and alignment - so a frame writes only what changed: a
 * thousand labels standing still write nothing, and moving ones just their place.
 * @typedef {{ el: HTMLDivElement, text: string, content: Element | null, className: string, width: number, height: number, showing: boolean, leader: SVGGElement | null, color: string, rule: number, label: FrameLabel | null, interactive: boolean, look: string,
 *   drawn: { display: string, opacity: string, left: number, top: number, z: number, minWidth: string, textAlign: string } }} Entry
 */

/**
 * What the layer asks of its view: whether a label answers the pointer, and what to do when it does.
 * @typedef {object} LabelPointer
 * @property {(label: FrameLabel) => boolean} interactive
 * @property {(type: 'click' | 'over' | 'out', label: FrameLabel, event: MouseEvent | null) => void} on
 * @property {() => void} [changed] a label's content changed size (its fonts arrived, say) - draw again
 */

/**
 * A leader line as drawn, in CSS pixels over the canvas - for image export.
 * @typedef {{ from: [number, number], to: [number, number], color: string, opacity: number }} Leader
 */

const SVG = 'http://www.w3.org/2000/svg'

/**
 * A halo as a text-shadow: a solid outline of its width - shadows round the text at that distance -
 * softened by its blur; just the blur's glow when it has no width.
 * @param {{ color: string, width: number, blur: number }} halo
 */
export function textShadow({ color, width, blur }) {
  if (!width) return `0 0 ${blur}px ${color}`
  const d = Math.round(width * 0.7071 * 100) / 100
  return [[width, 0], [-width, 0], [0, width], [0, -width], [d, d], [-d, d], [d, -d], [-d, -d]]
    .map(([x, y]) => `${x}px ${y}px ${blur}px ${color}`).join(', ')
}

// how faint a covered label is drawn, with overlap: 'dim'
const DIM_OPACITY = '0.4'

// ---- keeping layers over their canvases as the page moves round them ---------------------------
// A layer is placed at its canvas's offsets each frame its view draws. A view that's idle doesn't
// draw, so when the page moves its canvas - a card above it opening, an image loading - the labels
// would stay behind. One watcher for every layer: after a change to the page that can move things,
// each layer checks where its canvas is, once, the next frame, and follows it - without its view
// drawing again.
/** @type {Set<LabelLayer>} */
const LAYERS = new Set()
/** @type {MutationObserver | null} */
let watcher = null
let pending = 0

function followAll() {
  pending = 0
  for (const layer of LAYERS) layer.follow()
}

function soon() {
  if (!pending) pending = requestAnimationFrame(followAll)
}

/** Show a label's element or hide it ('' or 'none'), if it isn't so already. @param {Entry} entry @param {string} display */
function show(entry, display) {
  if (entry.drawn.display !== display) entry.el.style.display = entry.drawn.display = display
}

/** Did a change happen outside the label layers? Theirs - labels moving each frame - move nothing else. @param {MutationRecord[]} records */
const outsideLayers = (records) => records.some((r) => {
  const el = r.target instanceof Element ? r.target : r.target.parentElement
  return !el?.closest('.phoria-labels')
})

/** @param {LabelLayer} layer */
function watch(layer) {
  LAYERS.add(layer)
  if (watcher || typeof MutationObserver === 'undefined' || typeof requestAnimationFrame === 'undefined') return
  watcher = new MutationObserver((records) => {
    if (outsideLayers(records)) soon()
  })
  watcher.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  addEventListener('resize', soon)
  // images and the like loading (their load events don't bubble, so caught on the way down), and fonts
  document.addEventListener('load', soon, true)
  document.fonts.addEventListener('loadingdone', soon)
}

/** @param {LabelLayer} layer */
function unwatch(layer) {
  LAYERS.delete(layer)
  if (LAYERS.size || !watcher) return
  watcher.disconnect()
  watcher = null
  removeEventListener('resize', soon)
  document.removeEventListener('load', soon, true)
  document.fonts.removeEventListener('loadingdone', soon)
  if (pending) cancelAnimationFrame(pending)
  pending = 0
}

export class LabelLayer {
  /** @type {HTMLDivElement | null} */ #root = null
  /** @type {Map<any, Entry>} */ #elements = new Map()
  /** Elements shown in the last frame, for image export. @type {HTMLDivElement[]} */
  shown = []
  /** Leader lines drawn in the last frame, for image export. @type {Leader[]} */
  leaders = []
  /** The lines from labels' points to callouts, under the labels. @type {SVGSVGElement | null} */ #lines = null
  /** Node overlays mounted in the layer. @type {Set<HTMLElement>} */ #overlays = new Set()
  /** @type {WeakMap<Element, Entry>} */ #byElement = new WeakMap()
  /** The label under the pointer, when it answers the pointer. @type {Entry | null} */ #over = null

  // labels showing content of their own: measured again when it changes size - KaTeX's fonts
  // arriving after it was first laid out, say
  /** @type {ResizeObserver | null} */ #resized = null
  /** Where the layer was last put, to write only when that changes. */ #placed = ''

  /** @param {HTMLCanvasElement} canvas @param {LabelPointer} [pointer] */
  constructor(canvas, pointer) {
    this.canvas = canvas
    this.pointer = pointer
  }

  /** Watch an entry showing content for a change of size, or stop. @param {Entry} entry @param {boolean} on */
  #watchSize(entry, on) {
    if (typeof ResizeObserver === 'undefined') return
    if (on) {
      this.#resized ??= new ResizeObserver((changes) => {
        for (const { target } of changes) {
          const e = this.#byElement.get(target)
          if (e) e.width = e.height = -1
        }
        this.pointer?.changed?.()
      })
      this.#resized.observe(entry.el)
    } else this.#resized?.unobserve(entry.el)
  }

  /** @internal Put the layer back over its canvas, after the page has moved round it. */
  follow() {
    if (this.#root) this.#place(this.#root)
  }

  /** The layer over the canvas: labels, and overlays such as legends. Made on first use. @returns {HTMLDivElement} */
  get root() {
    return this.#ensureRoot()
  }

  /**
   * Position, create, hide and remove label elements for this frame's labels, and mount the
   * overlays of the nodes drawn. GPU labels given as `gpu` are laid out with them - each gets its
   * state and box - and counted in the stats as shown, dimmed or overlapped.
   * @param {(FrameLabel & { occluded?: boolean })[]} labels
   * @param {HTMLElement[]} [overlays]
   * @param {LaidOut[]} [gpu]
   * @returns {LabelStats}
   */
  update(labels, overlays = [], gpu = []) {
    /** @type {LabelStats} */
    const stats = { total: labels.length, shown: 0, overlapped: 0, dimmed: 0, occluded: 0, offscreen: 0, zoomedOut: 0 }
    this.shown = []
    this.leaders = []
    if (!labels.length && !gpu.length && !this.#elements.size && !overlays.length && !this.#overlays.size && !this.#root) return stats
    const root = this.#ensureRoot()
    this.#mount(root, overlays)
    // the canvas's box inside its border - what the label root covers (#place) and GPU labels are drawn
    // across; a border or a transform makes its bounding box larger
    const rect = { width: this.canvas.clientWidth, height: this.canvas.clientHeight }
    this.#place(root)

    // 1. elements and text (writes only)
    const seen = new Set()
    /** @type {{ label: FrameLabel & { occluded?: boolean }, entry: Entry }[]} */
    const active = []
    for (const label of labels) {
      seen.add(label.key)
      if (!label.visible) stats.offscreen++
      // details for closer up: until then they take no part, so they can't push other labels out
      else if (zoomedOut(label, rect.height / 2)) stats.zoomedOut++
      // faded right out (a chart's tick on its way in or out): no part in the layout either
      else if (label.fade !== undefined && label.fade <= 0) continue
      else if (label.occluded && label.style.overlap === 'hide') stats.occluded++
      else active.push({ label, entry: this.#entry(label, root) })
    }
    for (const [key, entry] of this.#elements) {
      if (seen.has(key)) continue
      this.#leave(entry)
      if (entry.content) this.#watchSize(entry, false)
      entry.el.remove()
      entry.leader?.remove()
      this.#elements.delete(key)
    }
    // 2. measure new or changed labels (one layout pass for all of them)
    for (const { entry } of active) if (entry.width < 0) show(entry, '')
    for (const { entry } of active) {
      if (entry.width >= 0) continue
      // its own width, not the column's it was given
      if (entry.drawn.minWidth !== '') entry.el.style.minWidth = entry.drawn.minWidth = ''
      entry.width = entry.el.offsetWidth
      entry.height = entry.el.offsetHeight
    }
    // 3. place, resolve overlaps, and write positions
    const items = active.map(({ label, entry }) => ({ ndc: label.ndc, width: entry.width, height: entry.height, style: label.style, depth: label.depth, sticky: entry.showing, covered: !!label.occluded }))
    for (const g of gpu) items.push({ ndc: g.label.ndc, width: g.width, height: g.height, style: g.label.style, depth: g.label.depth, sticky: g.sticky, covered: !!g.label.occluded })
    const { boxes, states } = arrange(items, rect.width, rect.height)
    gpu.forEach((g, j) => {
      const i = active.length + j, state = states[i]
      g.state = state
      g.box = boxes[i]
      if (state === 'hide') stats.overlapped++
      else if (state === 'dim') stats.dimmed++
      else stats.shown++
    })
    // remember what shows this frame, for next frame's stickiness
    for (const entry of this.#elements.values()) entry.showing = false
    const hidden = new Set(this.#elements.values())
    active.forEach(({ label, entry }, i) => {
      const state = states[i]
      entry.showing = state === 'show'
      if (state === 'hide') {
        stats.overlapped++
        return
      }
      hidden.delete(entry)
      // a label of something with click or hover handlers is part of it: it takes the pointer
      entry.label = label
      const interactive = !!this.pointer?.interactive(label)
      if (interactive !== entry.interactive) {
        entry.interactive = interactive
        entry.el.style.pointerEvents = interactive ? 'auto' : ''
        if (interactive) entry.el.dataset.interactive = ''
        else {
          delete entry.el.dataset.interactive
          this.#leave(entry)
        }
      }
      if (state === 'dim') stats.dimmed++
      else stats.shown++
      this.shown.push(entry.el)
      // each style written only when it isn't what the element has already (entry.drawn)
      const el = entry.el, box = boxes[i], drawn = entry.drawn
      show(entry, '')
      const fade = label.fade ?? 1
      const opacity = state === 'dim' ? fade < 1 ? String(+DIM_OPACITY * fade) : DIM_OPACITY : fade < 1 ? String(Math.round(fade * 100) / 100) : ''
      if (drawn.opacity !== opacity) el.style.opacity = drawn.opacity = opacity
      // whole pixels keep text crisp - and the box is rounded too, so a leader meets the label where it is drawn
      box.left = Math.round(box.left)
      box.top = Math.round(box.top)
      if (drawn.left !== box.left || drawn.top !== box.top) {
        drawn.left = box.left
        drawn.top = box.top
        el.style.transform = `translate(${box.left}px, ${box.top}px)`
      }
      // a column's labels share its width; the right column's text keeps to the edge
      const edge = label.style.edge
      const minWidth = edge && entry.width !== box.width ? `${box.width}px` : '', textAlign = edge === 'right' ? 'right' : ''
      if (drawn.minWidth !== minWidth || drawn.textAlign !== textAlign) {
        drawn.minWidth = minWidth
        drawn.textAlign = textAlign
        Object.assign(el.style, { minWidth, textAlign, boxSizing: minWidth ? 'border-box' : '' })
      }
      // nearer labels stack above further ones, and every dimmed label sits under every shown one
      const near = Math.max(0, Math.round(100000 - label.depth * 100))
      const z = state === 'dim' ? Math.min(near, 99999) : 100000 + near
      if (drawn.z !== z) {
        drawn.z = z
        el.style.zIndex = String(z)
      }
      if (label.style.leader) this.#leader(entry, box, state === 'dim' ? +DIM_OPACITY : 1)
      else if (entry.leader) {
        entry.leader.remove()
        entry.leader = null
      }
    })
    for (const entry of hidden) {
      this.#leave(entry)
      if (entry.drawn.display === 'none') continue
      show(entry, 'none')
      if (entry.leader) entry.leader.style.display = 'none'
    }
    return stats
  }

  /** @param {HTMLDivElement} root @param {HTMLElement[]} overlays */
  #mount(root, overlays) {
    const now = new Set(overlays)
    for (const el of now) {
      if (el.parentElement !== root) root.append(el)
      this.#overlays.add(el)
    }
    // overlays whose node is no longer drawn come off the page
    for (const el of this.#overlays) {
      if (now.has(el)) continue
      el.remove()
      this.#overlays.delete(el)
    }
  }

  /**
   * Draw a label's leader: from its point to the nearest point of its box, with a dot on the point.
   * @param {Entry} entry
   * @param {{ left: number, top: number, width: number, height: number, x: number, y: number, edge?: 'left' | 'right' | null }} box
   * @param {number} opacity
   */
  #leader(entry, box, opacity) {
    const { x, y } = box
    // the label's own text colour and underline - read once, and again when its text, content or class
    // changes - unless CSS on .phoria-leader says otherwise
    if (!entry.color) {
      const cs = getComputedStyle(entry.el)
      entry.color = cs.color
      entry.rule = cs.borderBottomStyle === 'none' ? 0 : parseFloat(cs.borderBottomWidth) || 0
    }
    const end = leaderEnd(x, y, box, box.edge, entry.rule)
    let g = entry.leader
    if (!g) {
      g = /** @type {SVGGElement} */ (document.createElementNS(SVG, 'g'))
      g.append(document.createElementNS(SVG, 'line'), document.createElementNS(SVG, 'circle'))
      this.#ensureLines().append(g)
      entry.leader = g
    }
    const color = entry.color
    g.setAttribute('class', `phoria-leader${entry.className.slice('phoria-label'.length)}`)
    g.setAttribute('stroke', color)
    g.setAttribute('fill', color)
    g.style.display = ''
    g.style.opacity = String(opacity)
    const [line, dot] = /** @type {[SVGLineElement, SVGCircleElement]} */ (/** @type {unknown} */ ([...g.children]))
    // a point inside its own label needs no line
    line.style.display = end ? '' : 'none'
    if (end) {
      line.setAttribute('x1', String(x))
      line.setAttribute('y1', String(y))
      line.setAttribute('x2', String(end[0]))
      line.setAttribute('y2', String(end[1]))
      line.setAttribute('stroke-width', '1')
    }
    dot.setAttribute('cx', String(x))
    dot.setAttribute('cy', String(y))
    dot.setAttribute('r', '2.5')
    dot.setAttribute('stroke', 'none')
    if (end) this.leaders.push({ from: [x, y], to: end, color, opacity })
  }

  /** The SVG the leader lines go in, under every label. @returns {SVGSVGElement} */
  #ensureLines() {
    if (this.#lines) return this.#lines
    const svg = /** @type {SVGSVGElement} */ (document.createElementNS(SVG, 'svg'))
    svg.setAttribute('class', 'phoria-leaders')
    Object.assign(svg.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', overflow: 'visible', zIndex: '0' })
    this.#ensureRoot().prepend(svg)
    this.#lines = svg
    return svg
  }

  /** The pointer is no longer on this label - it went, or stopped answering. @param {Entry} entry */
  #leave(entry) {
    if (this.#over !== entry) return
    this.#over = null
    if (entry.label) this.pointer?.on('out', entry.label, null)
  }

  dispose() {
    unwatch(this)
    this.#over = null
    this.#resized?.disconnect()
    this.#resized = null
    for (const el of this.#overlays) el.remove()
    this.#overlays.clear()
    this.#root?.remove()
    this.#root = null
    this.#placed = ''
    this.#lines = null
    this.#elements.clear()
    this.shown = []
    this.leaders = []
  }

  /** @param {FrameLabel} label @param {HTMLDivElement} root @returns {Entry} */
  #entry(label, root) {
    let entry = this.#elements.get(label.key)
    if (!entry) {
      const el = document.createElement('div')
      // opacity eases, so dimming and brightening don't flash
      Object.assign(el.style, { position: 'absolute', left: '0', top: '0', willChange: 'transform', transition: 'opacity 0.15s' })
      root.append(el)
      entry = { el, text: '', content: null, className: '', width: -1, height: -1, showing: false, leader: null, color: '', rule: 0, label: null, interactive: false, look: '||',
        drawn: { display: '', opacity: '', left: NaN, top: NaN, z: -1, minWidth: '', textAlign: '' } }
      this.#elements.set(label.key, entry)
      this.#byElement.set(el, entry)
    }
    const className = `phoria-label${label.style.className ? ` ${label.style.className}` : ''}`
    const content = label.content ?? null
    if (entry.text !== label.text || entry.content !== content || entry.className !== className) {
      // an element of the label's own in place of its text; the text is what an exported image shows
      if (content) entry.el.replaceChildren(content)
      else entry.el.textContent = label.text
      if (content) entry.el.dataset.text = label.text
      else delete entry.el.dataset.text
      if (!!content !== !!entry.content) this.#watchSize(entry, !!content)
      entry.text = label.text
      entry.content = content
      entry.el.className = entry.className = className
      entry.width = entry.height = -1
      entry.color = ''
    }
    // the font, colour and halo options over its class's, as inline styles
    const s = label.style
    const halo = /** @type {{ color: string, width: number, blur: number } | false | null} */ (s.halo)
    const shadow = halo === false ? 'none' : halo ? textShadow(halo) : ''
    const look = `${s.font}|${s.color ?? ''}|${shadow}`
    if (entry.look !== look) {
      Object.assign(entry.el.style, { font: s.font, color: s.color ?? '', textShadow: shadow })
      entry.look = look
      entry.width = entry.height = -1
      entry.color = ''
    }
    return entry
  }

  #ensureRoot() {
    if (this.#root) return this.#root
    // labels keep to one line unless the page's CSS says otherwise: a rule that any other wins over,
    // where an inline style would win over every rule
    addStyle('phoria-labels-style', ':where(.phoria-label) { white-space: nowrap } :where(.phoria-label[data-interactive]) { cursor: pointer }')
    const root = document.createElement('div')
    root.className = 'phoria-labels'
    // its own stacking context, so labels' depth ordering stays below the page's floating UI
    Object.assign(root.style, { position: 'absolute', pointerEvents: 'none', overflow: 'hidden', zIndex: '0', isolation: 'isolate' })
    // beside the canvas, in the same container: when that scrolls or moves, the labels go with it,
    // even while the view is idle and not redrawing
    this.canvas.after(root)
    this.#root = root
    this.#listen(root)
    this.#place(root)
    watch(this)
    return root
  }

  /** Pass clicks and hovers on labels that answer the pointer to the view. @param {HTMLDivElement} root */
  #listen(root) {
    /** The label an event happened in - on the label, or on something inside its content. @param {Event} e */
    const entryOf = (e) => {
      let entry
      for (let n = /** @type {Element | null} */ (e.target); n && n !== root && !entry; n = n.parentElement) entry = this.#byElement.get(n)
      return entry?.interactive && entry.label ? entry : null
    }
    root.addEventListener('click', (e) => {
      const entry = entryOf(e)
      if (entry?.label) this.pointer?.on('click', entry.label, e)
    })
    root.addEventListener('pointerover', (e) => {
      const entry = entryOf(e)
      if (!entry?.label || entry === this.#over) return
      this.#over = entry
      this.pointer?.on('over', entry.label, e)
    })
    root.addEventListener('pointerout', (e) => {
      const entry = entryOf(e)
      // moving between the parts of a label's content isn't leaving it
      const to = /** @type {Node | null} */ (/** @type {PointerEvent} */ (e).relatedTarget ?? null)
      if (entry && entry === this.#over && !(to && entry.el.contains(to))) this.#leave(entry)
    })
  }

  // cover the canvas: same offset parent, so the same offsets; fixed if the canvas is
  /** @param {HTMLDivElement} root */
  #place(root) {
    const c = this.canvas
    const position = getComputedStyle(c).position === 'fixed' ? 'fixed' : 'absolute'
    const left = c.offsetLeft + c.clientLeft, top = c.offsetTop + c.clientTop, width = c.clientWidth, height = c.clientHeight
    const placed = `${position} ${left} ${top} ${width} ${height}`
    // written only when it moves: unchanged, it's no change to the page
    if (placed === this.#placed) return
    this.#placed = placed
    Object.assign(root.style, { position, left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })
  }
}


