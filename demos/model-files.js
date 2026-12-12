import { DirectionalLight, Mesh, Points, View, plane } from 'phoria2'
import { loadModel, parseModel } from 'phoria2/models'
import { slug } from './registry.js'

// STL, 3MF, OBJ and PLY - the files 3D printers, CAD, scanners and older tools write - read by
// phoria2/models, on a print bed whose squares are a round number of the file's own units. Drop a
// file of your own on the page (or open one) to see it the same way: what format it is, its units,
// which way was up, its size and how long it took to read. The normals setting reads it again with
// smooth, creased or flat normals, for the formats that don't store their own. A Gaussian splat
// capture (.splat, .spz, .sog, or a .ply from training) dropped here is handed to phoria2/splat.

/**
 * The samples, from public/models. The bracket, the chess set and the lamp are written by
 * scripts/model-samples.mjs; the bunny is Stanford's (see CREDITS.md).
 * @type {{ name: string, url: string, format: string, about: string, credit?: string }[]}
 */
const SAMPLES = [
  { name: 'chess plate', url: 'models/chess.3mf', format: '3MF',
    about: 'base materials, a colour group for the squares, a rook built from two components, pawns duplicated from one object' },
  { name: 'angle bracket', url: 'models/bracket.stl', format: 'STL',
    about: 'binary STL, a triangle soup - its normals worked out, smooth but for edges sharper than 60°' },
  { name: 'desk lamp', url: 'models/lamp.obj', format: 'OBJ + MTL',
    about: 'an object per part, its materials from lamp.mtl - PBR roughness and metalness, a glowing bulb' },
  { name: 'bunny', url: 'models/bunny.ply', format: 'PLY',
    about: 'the Stanford Bunny, joined from ten range scans',
    credit: 'Stanford Bunny - Stanford University Computer Graphics Laboratory - non-commercial use' },
  { name: 'bunny scans', url: 'models/bunny-scans.ply', format: 'PLY points',
    about: 'the ten range scans the bunny was constructed from',
    credit: 'Stanford Bunny - Stanford University Computer Graphics Laboratory - non-commercial use' },
]
// what each format reads, by extension
const FORMATS = { stl: 'STL', '3mf': '3MF', obj: 'OBJ', ply: 'PLY', glb: 'glTF', gltf: 'glTF', splat: '.splat', spz: 'SPZ', sog: 'SOG' }
const UNITS = { micron: 'µm', millimeter: 'mm', centimeter: 'cm', inch: 'in', foot: 'ft', meter: 'm' }
/** @type {Record<string, number | 'flat' | 'smooth'>} */
const NORMALS = { 'creased at 60°': 60, 'creased at 30°': 30, smooth: 'smooth', flat: 'flat' }
const TURN = 0.2
const FRONT = [2.4, 1.8, 3.2]
// the model shown at about this size
const SIZE = 2

export default function run({ canvas, gui }) {
  const view = new View({ canvas, orbit: { autoRotate: TURN }, background: '#1c1e22', camera: { position: FRONT, fov: 35 } })
  const scene = view.scene
  scene.environment = 'studio'
  scene.environmentIntensity = 0.65
  const sun = scene.add(new DirectionalLight({ direction: [-0.45, -1, -0.35], intensity: 1.4, castShadow: true, shadowSoftness: 0.12 }))
  sun.shadowBounds = { min: [-2.5, -0.1, -2.5], max: [2.5, 3, 2.5] }

  // the print bed: its squares drawn in its shader from where each pixel is on it (a line a pixel
  // and a bit wide at any distance), every tenth line heavier; uCell is a square's size in the scene
  const bed = scene.add(new Mesh({
    geometry: plane({ width: 4.4, depth: 4.4 }),
    material: {
      color: '#2b2f36', roughness: 0.8,
      shader: {
        uniforms: { uCell: 0.1, uRule: [0.55, 0.6, 0.68] },
        fragment: `vec2 p = vWorldPosition.xz / uCell;
vec2 w = max(fwidth(p), vec2(1e-5));
vec2 d = abs(fract(p - 0.5) - 0.5) / w;
float line = clamp(1.1 - min(d.x, d.y), 0.0, 1.0);
vec2 d10 = abs(fract(p / 10.0 - 0.5) - 0.5) * 10.0 / w;
float major = clamp(1.6 - min(d10.x, d10.y), 0.0, 1.0);
float shown = smoothstep(3.0, 8.0, 1.0 / max(w.x, w.y));
base.rgb = mix(base.rgb, uRule, max(line * shown * 0.22, major * 0.45));`,
      },
    },
    receiveShadow: true,
  }))

  const settings = { normals: 'creased at 60°', up: 'from file format', turntable: true, 'point size': 1 }
  /** @type {import('phoria2/gltf').Model | null} */
  let model = null
  // what is shown: its bytes kept, to read again when a setting changes
  /** @type {{ name: string, bytes: ArrayBuffer, ext: string, about: string, credit: string } | null} */
  let current = null
  let loading = 0

  const el = (/** @type {string} */ tag, /** @type {string} */ className, /** @type {string} */ text = '') => Object.assign(document.createElement(tag), { className, textContent: text })
  const bar = el('div', 'viewer-models'), caption = el('div', 'viewer-caption'), row = el('div', 'viewer-buttons')
  const buttons = SAMPLES.map((m, i) => {
    const button = Object.assign(el('button', ''), { type: 'button' })
    button.append(m.name, el('small', '', m.format))
    button.addEventListener('click', () => {
      button.blur()
      sample(i)
    })
    row.append(button)
    return button
  })
  // a file of your own: opened, or dropped anywhere on the page
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.stl,.3mf,.obj,.ply,.glb,.splat,.spz,.sog', hidden: true })
  const open = Object.assign(el('button', ''), { type: 'button' })
  open.append('your file', el('small', '', 'open or drop'))
  open.addEventListener('click', () => {
    open.blur()
    input.click()
  })
  input.addEventListener('change', () => {
    if (input.files?.[0]) dropped(input.files[0])
    input.value = ''
  })
  row.append(open, input)
  bar.append(caption, row)
  document.body.append(bar)
  const over = (/** @type {DragEvent} */ e) => {
    e.preventDefault()
    document.body.classList.toggle('model-files-over', e.type === 'dragover')
  }
  window.addEventListener('dragover', over)
  window.addEventListener('dragleave', over)
  window.addEventListener('drop', (e) => {
    over(e)
    const file = e.dataTransfer?.files[0]
    if (file) dropped(file)
  })

  /** @param {number} index */
  const sample = async (index) => {
    const m = SAMPLES[index]
    const address = new URL(location.href)
    address.searchParams.set('model', slug(m.name))
    history.replaceState(history.state, '', address)
    press(buttons[index])
    const id = ++loading
    say(m.name, ' - loading...', m.credit ?? '')
    try {
      const response = await fetch(m.url)
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
      const bytes = await response.arrayBuffer()
      if (id !== loading) return
      current = { name: m.name, bytes, ext: m.url.slice(m.url.lastIndexOf('.') + 1), about: m.about, credit: m.credit ?? '' }
      // an OBJ's .mtl, and anything it names, load from beside it
      await read(id, m.url.slice(0, m.url.lastIndexOf('/') + 1))
    } catch (e) {
      if (id === loading) say(m.name, ` - couldn't load: ${/** @type {Error} */ (e).message}`, m.credit ?? '')
    }
  }

  /** @param {File} file */
  const dropped = async (file) => {
    const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
    press(open)
    const id = ++loading
    if (!(ext in FORMATS)) {
      say(file.name, ext === 'json'
        ? " - an unbundled SOG's meta.json names images beside it that aren't here - drop the bundled .sog"
        : " - phoria2/models reads STL, 3MF, OBJ, PLY, glTF (.glb) and Gaussian splats (.splat, .spz, .sog) - that isn't one of them", '')
      return
    }
    const about = ext === 'obj' ? 'dropped on its own: any .mtl it names isn\'t here, so it\'s drawn plain' : ext === 'gltf' ? 'a .gltf names files beside it that aren\'t here - drop a .glb' : 'your file'
    current = { name: file.name, bytes: await file.arrayBuffer(), ext, about, credit: '' }
    try {
      await read(id, '')
    } catch (e) {
      if (id === loading) say(file.name, ` - couldn't read it: ${/** @type {Error} */ (e).message}`, '')
    }
  }

  /**
   * Read what is current with the settings, and show it: stood on the bed at about SIZE across, the
   * bed's squares a round number of its own units.
   * @param {number} id @param {string} baseUrl
   */
  const read = async (id, baseUrl) => {
    if (!current) return
    const { name, bytes, ext, about, credit } = current
    const options = {
      ...(settings.up !== 'from file format' && { up: /** @type {'y' | 'z'} */ (settings.up === 'Y' ? 'y' : 'z') }),
      // (the reader's own default unless asked: a splat capture, which has none, isn't told of it)
      ...(settings.normals !== 'creased at 60°' && { normals: NORMALS[settings.normals] }),
      baseUrl,
    }
    const start = performance.now()
    let next
    if (ext === 'glb' || ext === 'gltf') {
      // glTF through the same door: from an object url, its own up and units
      const url = URL.createObjectURL(new Blob([bytes]))
      try {
        next = await loadModel(url, { format: 'gltf' })
      } finally {
        URL.revokeObjectURL(url)
      }
    } else {
      next = await parseModel(bytes, { ...options, format: /** @type {'stl' | '3mf' | 'obj' | 'ply' | 'splat' | 'spz' | 'sog'} */ (ext) })
    }
    const took = performance.now() - start
    if (id !== loading) {
      next.dispose()
      return
    }
    if (model) {
      scene.remove(model)
      model.dispose()
    }
    model = next
    // its size in its own units, before it is scaled to show
    const box = model.bounds, size = box.getSize(), c = box.getCenter()
    const longest = Math.max(size[0], size[1], size[2]) || 1, s = SIZE / longest
    model.scale.set(s, s, s)
    model.position.set(-c[0] * s, -box.min[1] * s + 0.002, -c[2] * s)
    let triangles = 0, points = 0, splats = 0
    model.traverse((n) => {
      // a capture: its own colours and light - no point size, no shadow
      if (/** @type {any} */ (n).isSplats) splats += /** @type {any} */ (n).count
      else if (n instanceof Points) {
        points += n.geometry.vertexCount
        // a point's size is in the model's units, so it scales with the model; the setting enlarges it
        n.material.size *= settings['point size']
      } else if (n instanceof Mesh) {
        triangles += (n.geometry.indices?.length ?? n.geometry.vertexCount) / 3
        n.castShadow = n.receiveShadow = true
      }
    })
    scene.add(model)
    // the bed's squares: a power of ten of its units, twenty or so across the model
    const cell = 10 ** Math.round(Math.log10(longest / 20))
    bed.material.shader.uniforms.uCell = cell * s
    // a 3MF says its units; glTF is in metres by its spec; the rest don't say
    const units = model.units ? UNITS[/** @type {keyof typeof UNITS} */ (model.units)] ?? model.units : ext === 'glb' || ext === 'gltf' ? 'm' : ''
    const kind = FORMATS[/** @type {keyof typeof FORMATS} */ (ext)], format = kind + (splats && ext === 'ply' ? ' splats' : '')
    const up = ext === 'glb' || ext === 'gltf' ? 'Y up' : options.up ? `${options.up.toUpperCase()} up, as asked` : ext === 'stl' || ext === '3mf' ? 'Z up, turned Y up'
      : splats && ext !== 'spz' ? 'Y down, turned Y up' : 'Y up'
    const count = splats ? `${splats.toLocaleString()} splats` : points ? `${points.toLocaleString()} points` : `${Math.round(triangles).toLocaleString()} triangles`
    const dims = `${[size[0], size[2], size[1]].map((x) => +x.toPrecision(3)).join(' × ')}${units ? ` ${units}` : ` (${kind} has no units)`}`
    const grid = `squares ${+cell.toPrecision(3)}${units ? ` ${units}` : ''}`
    const capture = splats ? 'a Gaussian splat capture' : ''
    say(name, ` - ${format} · ${count} · ${dims} · ${up} · read in ${took.toFixed(0)} ms`, [about, capture, grid, credit].filter(Boolean).join(' · '))
    frameAbove()
  }

  /** The caption: a name, what it is, and a line under them. @param {string} name @param {string} state @param {string} small */
  const say = (name, state, small) => caption.replaceChildren(el('strong', '', name), el('span', '', state), el('small', '', small))
  /** @param {HTMLElement} button */
  const press = (button) => {
    for (const b of [...buttons, open]) b.setAttribute('aria-pressed', String(b === button))
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  // the model framed in the picture above the bar along the bottom, from the front, to the right
  // and above, turning about its own middle
  const frameAbove = () => {
    if (!model) return
    view.frame(model.bounds, { padding: 0.15, direction: FRONT })
    const { position: p, target: t } = view.camera
    p.set(p[0] - t[0], p[1], p[2] - t[2])
    t.set(0, t[1], 0)
    const height = canvas.clientHeight || 1, below = row.getBoundingClientRect().height + 70 + 24
    const back = (height / Math.max(height - below, height * 0.4)) * 0.75
    p.set(p[0] * back, t[1] + (p[1] - t[1]) * back, p[2] * back)
    const d = Math.hypot(p[0], p[1] - t[1], p[2]), level = Math.hypot(p[0], p[2]) / d
    const perPixel = (2 * d * Math.tan((/** @type {any} */ (view.camera).fov * Math.PI) / 360)) / height
    const drop = (below * 0.33 * perPixel) / Math.max(level, 0.2)
    p.set(p[0], p[1] - drop, p[2])
    t.set(0, t[1] - drop, 0)
  }

  // a setting changed: the same file read again with it
  const again = () => {
    if (!current) return
    const id = ++loading
    const m = SAMPLES.find((x) => x.name === current?.name)
    read(id, m ? m.url.slice(0, m.url.lastIndexOf('/') + 1) : '').catch((e) => say(current?.name ?? '', ` - couldn't read it: ${e.message}`, ''))
  }
  gui.add(settings, 'normals', Object.keys(NORMALS)).name('normals (if not in the file)').onChange(again)
  gui.add(settings, 'up', ['from file format', 'Y', 'Z']).name('up axis').onChange(again)
  gui.add(settings, 'point size', 0.25, 4, 0.05).onChange(again)
  const turntable = (/** @type {boolean} */ on) => { view.controls.autoRotate = on ? TURN : false }
  gui.add(settings, 'turntable').onChange(turntable)
  window.addEventListener('keydown', (e) => {
    if (e.key !== ' ' || /^(INPUT|TEXTAREA|SELECT)$/.test(/** @type {HTMLElement} */ (e.target).tagName ?? '')) return
    e.preventDefault()
    settings.turntable = !settings.turntable
    turntable(settings.turntable)
    gui.updateDisplay()
  })
  const panel = /** @type {any} */ (gui).panel
  panel?.classList.add('collapsed')

  const asked = new URLSearchParams(location.search).get('model')?.toLowerCase()
  sample(Math.max(0, SAMPLES.findIndex((m) => slug(m.name) === asked)))
  return view
}
