import { View } from 'phoria2'
import { chart, expression } from 'phoria2/charts'
import { showSpec } from './kit.js'

// A chart of a function typed as text: fn is a formula - 'sin(a * x) * cos(z)' - in place of a
// JavaScript function, so the whole chart is JSON (press "show spec"). The text is parsed, never run
// as code. Any name in it that isn't one of the kind's own (x and z for a surface) becomes a param,
// and gets a slider: expression(text, args).params lists them. t is the clock ('time' on a curve,
// where t is the curve's own).

/**
 * The kinds of plot: the names fn is called with, what each formula is, the ranges sampled (their
 * ends formulas too), the rest of the spec, and formulas to start from - each with its params. A
 * shape that moves with time pins its axes (pin: as far as it reaches), so that it moves in a box
 * that stays put rather than one fitted to where it was at the start.
 */
const KINDS = {
  surface: {
    args: ['x', 'z'], parts: ['y'], clock: 't',
    ranges: { x: ['-3', '3'], z: ['-3', '3'] },
    spec: { mark: 'surface', y: [-1.5, 1.5], samples: 64, color: { field: 'y', scale: { scheme: 'viridis' } } },
    presets: {
      ripple: { fn: ['sin(hypot(x, z) * a - t * 2) / (1 + hypot(x, z) / 2)'], params: { a: 3 } },
      'egg box': { fn: ['sin(a * x) * cos(b * z)'], params: { a: 2, b: 2 } },
      bell: { fn: ['a * exp(-(x^2 + z^2) / b)'], params: { a: 1.4, b: 2 } },
      saddle: { fn: ['(x^2 - z^2) / a'], params: { a: 6 } },
      steps: { fn: ['floor(a * sin(x) * cos(z)) / a'], params: { a: 4 } },
      plateau: { fn: ['abs(x) < a and abs(z) < a ? 1 : -1 + smoothstep(a, 3, hypot(x, z))'], params: { a: 1 } },
    },
  },
  'parametric surface': {
    args: ['u', 'v'], parts: ['x', 'y', 'z'], clock: 't',
    ranges: { u: ['0', '2 * pi'], v: ['0', '2 * pi'] },
    spec: { mark: 'surface', samples: 72, frame: false, color: { field: 'y', scale: { scheme: 'cool' } } },
    presets: {
      torus: { fn: ['(a + cos(v)) * cos(u)', 'sin(v)', '(a + cos(v)) * sin(u)'], params: { a: 2 } },
      sphere: { fn: ['cos(u) * sin(v)', 'cos(v)', 'sin(u) * sin(v)'], params: {}, ranges: { v: ['0', 'pi'] } },
      shell: { fn: ['a^(u / tau) * cos(u) * (1 + cos(v))', '-a^(u / tau) * (2 + sin(v))', 'a^(u / tau) * sin(u) * (1 + cos(v))'], params: { a: 1.6 }, ranges: { u: ['0', '6 * pi'] } },
      'twisted band': { fn: ['(2 + v * cos(a * u / 2)) * cos(u)', 'v * sin(a * u / 2)', '(2 + v * cos(a * u / 2)) * sin(u)'], params: { a: 1 }, ranges: { v: ['-0.6', '0.6'] } },
      breathing: { fn: ['(1 + a * sin(3u + t)) * cos(u) * sin(v)', '(1 + a * sin(3u + t)) * cos(v)', '(1 + a * sin(3u + t)) * sin(u) * sin(v)'], params: { a: 0.2 }, ranges: { v: ['0', 'pi'] }, pin: 1.3 },
    },
  },
  curve: {
    args: ['t'], parts: ['x', 'y', 'z'], clock: 'time',
    ranges: { t: ['0', '2 * pi'] },
    spec: { mark: 'curve', samples: 600, frame: false },
    presets: {
      lissajous: { fn: ['sin(a * t)', 'sin(b * t + time / 2)', 'sin(c * t)'], params: { a: 3, b: 2, c: 5 }, pin: 1 },
      helix: { fn: ['cos(t)', 't / a', 'sin(t)'], params: { a: 8 }, ranges: { t: ['0', '12 * pi'] } },
      trefoil: { fn: ['sin(t) + 2sin(2t)', 'cos(t) - 2cos(2t)', '-sin(3t)'], params: {} },
      'torus knot': { fn: ['(2 + cos(b * t)) * cos(a * t)', 'sin(b * t)', '(2 + cos(b * t)) * sin(a * t)'], params: { a: 2, b: 7 } },
    },
  },
  isosurface: {
    // the surface where the formula is 0: x's range is the box, a cube
    args: ['x', 'y', 'z'], parts: ['0'], clock: 't',
    ranges: { x: ['-2', '2'] },
    spec: { mark: 'surface', level: 0, samples: 44, frame: false, color: { field: 'y', scale: { scheme: 'cool' } } },
    presets: {
      blobs: { fn: ['1 / ((x - a * sin(t))^2 + y^2 + z^2) + 1 / ((x + a * sin(t))^2 + (y - cos(t * 0.7) / 2)^2 + z^2) + 1 / (x^2 + (y + 0.8)^2 + (z - a * cos(t * 1.3))^2) - 4'], params: { a: 1 }, spec: { samples: 30 } },
      gyroid: { fn: ['sin(a * x) * cos(a * y) + sin(a * y) * cos(a * z) + sin(a * z) * cos(a * x)'], params: { a: 2 }, ranges: { x: ['-pi', 'pi'] } },
      ring: { fn: ['(hypot(x, z) - a)^2 + y^2 - b^2'], params: { a: 1.2, b: 0.45 } },
      heart: { fn: ['(x^2 + 2.25z^2 + y^2 - 1)^3 - x^2 * y^3 - 0.1125z^2 * y^3'], params: {}, ranges: { x: ['-1.5', '1.5'] }, spec: { samples: 56 } },
      tangle: { fn: ['x^4 - 5x^2 + y^4 - 5y^2 + z^4 - 5z^2 + a'], params: { a: 11.8 }, ranges: { x: ['-3', '3'] } },
      'rounded cube': { fn: ['abs(x)^a + abs(y)^a + abs(z)^a - 1'], params: { a: 6 }, ranges: { x: ['-1.3', '1.3'] } },
    },
  },
  'spherical surface': {
    args: ['theta', 'phi'], parts: ['r'], clock: 't',
    ranges: {},
    spec: { mark: 'surface', coords: 'spherical', samples: 72, frame: false, color: { field: 'r', scale: { scheme: 'heat' } } },
    presets: {
      lobes: { fn: ['1 + a * cos(k * theta) * sin(phi)'], params: { a: 0.3, k: 5 } },
      pulse: { fn: ['1 + a * sin(k * phi + t * 2)'], params: { a: 0.15, k: 6 } },
      dipole: { fn: ['abs(sin(phi))^a'], params: { a: 2 } },
    },
  },
}

export default function run({ canvas, gui, info }) {
  const view = new View({ canvas, orbit: true, background: '#16171c', camera: 'perspective', keyboard: true })
  const state = { kind: 'surface', preset: 'ripple' }
  /** @type {Record<string, number>} */
  let params = {}
  /** @type {any} */
  let plot = null
  let shown = ''
  /** @type {Record<string, [number, number]>} the axes pinned, for a shape that moves */
  let pinned = {}
  /** @type {Record<string, any>} a preset's own options, over its kind's */
  let extra = {}

  // the box: a line for each formula, one for each range, and what is wrong with them, if anything
  const box = document.createElement('form')
  // as the page's own panels: the same fill, border, corners and title - in the middle, above the hint
  box.style.cssText = 'position:fixed;left:50%;bottom:60px;transform:translateX(-50%);z-index:10;width:min(600px,calc(100vw - 32px));background:var(--float);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid var(--border);border-radius:16px;box-shadow:var(--float-shadow);color:var(--text);font-size:13px'
  box.addEventListener('submit', (e) => e.preventDefault())
  const header = document.createElement('div'), title = document.createElement('span'), body = document.createElement('div')
  header.className = 'panel-header'
  header.style.cursor = 'default'
  header.style.padding = '10px 18px'
  title.className = 'panel-title'
  title.textContent = 'Formula'
  header.append(title)
  body.style.cssText = 'padding:8px 18px 14px'
  const lines = document.createElement('div'), ranges = document.createElement('div'), problem = document.createElement('div')
  ranges.style.cssText = 'display:flex;flex-wrap:wrap;gap:0 18px'
  problem.style.cssText = 'margin-top:8px;color:#ff9b8a;font-size:12px;white-space:pre-wrap'
  problem.hidden = true
  body.append(lines, ranges, problem)
  box.append(header, body)
  document.body.append(box)
  // the controls' own look for a field, in a fixed-width face: a formula is read character by character
  const FIELD = 'background:var(--field);color:var(--text);border:1px solid var(--border-strong);border-radius:14px;padding:6px 12px;font:600 13px ui-monospace,SFMono-Regular,Consolas,monospace;opacity:.85;outline-offset:1px'
  /** @param {string} label @param {string} value @param {string} style @param {HTMLElement} into @returns {HTMLInputElement} */
  const field = (label, value, style, into) => {
    const row = document.createElement('label'), input = document.createElement('input')
    row.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:8px'
    const name = document.createElement('span')
    name.textContent = label
    name.style.cssText = 'min-width:1.8em;text-align:right;color:var(--text-dim)'
    Object.assign(input, { type: 'text', value, spellcheck: false, autocomplete: 'off' })
    input.style.cssText = `${FIELD};${style}`
    input.addEventListener('input', draw)
    row.append(name, input)
    into.append(row)
    return input
  }
  /** @type {HTMLInputElement[]} */
  let formulas = []
  /** @type {Record<string, [HTMLInputElement, HTMLInputElement]>} */
  let ends = {}

  const sliders = gui.addFolder('params')
  /** A slider for each param the formulas use - new ones start at 1. @param {string[]} names */
  function showParams(names) {
    for (const c of sliders.children.splice(0)) c.root.remove()
    const next = /** @type {Record<string, number>} */ ({})
    for (const name of names) {
      next[name] = params[name] ?? 1
      const reach = Math.max(4, Math.ceil(Math.abs(next[name]) * 2))
      sliders.add(next, name, -reach, reach, 0.05).onChange(() => plot?.update({ params: { ...params } }))
    }
    params = next
  }

  // look at all of the plot from where the camera is - once it has grown to its shape (the transition)
  let fitting = 0
  const fit = () => {
    clearTimeout(fitting)
    fitting = setTimeout(() => {
      if (!plot) return
      // the formula's panel covers the foot of the page: frame the plot with as much empty space under
      // it as the panel takes of the page's height, and the plot sits in what is left above
      const around = plot.bounds, covered = Math.min(0.6, Math.max(0, 1 - box.getBoundingClientRect().top / innerHeight))
      around.min.y -= (around.max.y - around.min.y) * covered / (1 - covered)
      view.frame(around, { padding: 0.3, duration: 0.6 })
    }, 600)
  }

  /** Read the box, and draw what it says - or say what is wrong, and leave the last plot up. */
  function draw() {
    const kind = KINDS[state.kind]
    try {
      const fn = formulas.map((f) => f.value)
      // each formula read on its own first: its mistakes, and the names that are its params
      const names = [...new Set(fn.flatMap((text) => expression(text, kind.args).params))]
      const time = names.includes(kind.clock)
      const wanted = names.filter((n) => n !== kind.clock)
      if (wanted.join() !== Object.keys(params).join()) showParams(wanted)
      const spec = {
        ...kind.spec, ...extra, ...pinned, time,
        fn: fn.length === 1 ? fn[0] : fn,
        params: { ...params },
        ...Object.fromEntries(Object.entries(ends).map(([name, [from, to]]) => [name, [from.value, to.value]])),
      }
      // a new kind of plot is a new chart; a new formula on the same one tweens to its shape
      const key = `${state.kind} ${Object.keys(pinned)} ${JSON.stringify(extra)}`
      if (plot && shown === key) plot.update(spec)
      else {
        const made = chart({ ...spec, transition: { duration: 0.5 } })
        if (plot) view.scene.remove(plot)
        plot = view.scene.add(made)
        // a new kind of shape: look at all of it, from where the camera is
        if (shown) fit()
        shown = key
      }
      problem.hidden = true
    } catch (e) {
      problem.textContent = /** @type {Error} */ (e).message.replace(/^(expression|chart)\(\): /, '')
      problem.hidden = false
    }
  }

  /** Fill the box from a preset of the kind chosen. */
  function load() {
    const kind = KINDS[state.kind], preset = kind.presets[state.preset]
    lines.replaceChildren()
    ranges.replaceChildren()
    formulas = preset.fn.map((text, i) => field(`${kind.parts[i]} =`, text, 'flex:1;min-width:0', lines))
    ends = {}
    for (const [name, range] of Object.entries({ ...kind.ranges, ...(preset.ranges ?? {}) })) {
      const row = document.createElement('div')
      row.style.cssText = 'display:flex;align-items:center;gap:0 4px'
      const from = field(name, range[0], 'width:6.5em', row), to = field('to', range[1], 'width:6.5em', row)
      ranges.append(row)
      ends[name] = [from, to]
    }
    params = { ...preset.params }
    showParams(Object.keys(preset.params))
    pinned = preset.pin ? { x: [-preset.pin, preset.pin], y: [-preset.pin, preset.pin], z: [-preset.pin, preset.pin] } : {}
    extra = preset.spec ?? {}
    const was = plot
    draw()
    if (was === plot) fit()
  }

  const kinds = gui.add(state, 'kind', Object.keys(KINDS))
  const presets = gui.add(state, 'preset', Object.keys(KINDS[state.kind].presets)).name('start from')
  kinds.onChange(() => {
    state.preset = Object.keys(KINDS[state.kind].presets)[0]
    presets.options(Object.keys(KINDS[state.kind].presets))
    presets.updateDisplay()
    load()
  })
  presets.onChange(load)
  // the spec of whichever chart is up
  showSpec(gui, { toJSON: () => plot.toJSON() })
  info.textContent = 'Type a formula · a var name adds a slider · t is time'
  load()
  return view
}
