import { Box3, DirectionalLight, Group, Label, Mesh, View, Clip, plane } from 'phoria2'
import { loadSplats } from 'phoria2/splat'
import { slug } from './registry.js'

// Gaussian splat captures - real things photographed all round and trained into hundreds of thousands
// of soft, see-through ellipsoids - shown with phoria2/splat in a modelled studio: stood on its floor,
// with hotspots pinned to their parts and a crop plane rising from below. Then whole places, from each
// of the formats it reads (.splat, .spz, .sog): a sculpture and a carved stump in their gardens, a
// community hall of nearly two million splats seen from the air, and a train yard looked round from
// inside.

/** Where most captures are fetched from: the set antimatter15's splat viewer shows, on Hugging Face. */
const HF = 'https://huggingface.co/cakewalk/splat-data/resolve/main/'
const CREDIT = "cakewalk/splat-data on Hugging Face"
/** Niantic's own .spz samples, in the spz repository on GitHub. */
const NIANTIC = 'https://raw.githubusercontent.com/nianticlabs/spz/main/samples/'
/** PlayCanvas's samples, in its engine repository on GitHub. */
const PLAYCANVAS = 'https://raw.githubusercontent.com/playcanvas/engine/main/examples/assets/splats/'

/**
 * @typedef {object} Hotspot
 * @property {string} text
 * @property {[number, number, number]} at where, in the capture's own space (picked off it)
 * @property {[number, number, number]} facing which way its part faces, stood level: it is shown
 *   while that side is towards the camera
 * @property {[number, number]} [offset] the label's place from its point, in pixels
 */
/**
 * @typedef {object} Capture
 * @property {string} name @property {string} file @property {string} size
 * @property {[number, number, number]} turn degrees about x, y and z that stand it level - captures
 *   come at whatever angle the phone that took them was held
 * @property {string} about
 * @property {string} [url] where it is fetched from, when not from {@link HF}
 * @property {string} [credit] who made it and its licence, when not {@link CREDIT}
 * @property {number} [length] its longest side across, stood on the floor
 * @property {number} [padding] the margin round it when framed, as a fraction of its size (0.32)
 * @property {Hotspot[]} [hotspots]
 * @property {{ position: [number, number, number], target: [number, number, number], crop: number, floor?: number, reach?: number }} [place]
 *   a whole place rather than an object: no studio, the camera put inside it, where the photos were
 *   taken from (away from there it is blurred - nothing was seen from there), the crop's reach, its
 *   ground where the crop starts, and how far out it may be orbited (9 otherwise)
 */
/** @type {Capture[]} */
const CAPTURES = [
  {
    name: 'moose on a sledge', file: 'plush.splat', size: '9.0 MB', turn: [-30, 0, 0], length: 1.15, padding: 0.056,
    about: 'felt, knitted wool and frayed rope - soft, fine detail',
    hotspots: [
      { text: 'felt antlers', at: [-0.493, -1.874, -0.45], facing: [-0.6, 0.3, 0.8], offset: [-30, 36] },
      { text: 'knitted jumper', at: [0.082, -1.682, -0.563], facing: [0.2, 0.4, 1] },
      { text: 'wool scarf', at: [-0.387, -1.552, -0.499], facing: [0, 0.8, 0.8], offset: [-20, -40] },
      { text: 'rope reins', at: [0.677, -1.551, -1.111], facing: [0.4, 1, 0.4] },
      { text: 'wooden sledge', at: [0.431, -1.98, -1.395], facing: [0.3, 0, 1], offset: [30, 34] },
    ],
  },
  {
    name: 'horned lizard', file: 'hornedlizard.spz', size: '18.1 MB', turn: [0, 0, 0],
    url: NIANTIC + 'hornedlizard.spz',
    about: 'a metal sculpture on its pedestal in a garden - from an .spz file',
    credit: "MIT licence, © 2024 Niantic Labs",
    // its ground is at y -0.6, the sculpture's top a little above 0.2
    place: { position: [-1.4, 1.5, 2.4], target: [0, -0.2, 0], crop: 1, floor: -0.62 },
  },
  {
    name: 'racoon family', file: 'racoonfamily.spz', size: '24.2 MB', turn: [0, 0, 0],
    url: NIANTIC + 'racoonfamily.spz',
    about: 'racoons carved into a hollow tree stump - bark, wood grain and grass blades',
    credit: "MIT licence, © 2024 Niantic Labs",
    // the stump stands at about (0, -0.9, -1), on ground at y -1.08
    place: { position: [1.48, 0.2, 1.09], target: [0.1, -0.7, -0.95], crop: 1.6, floor: -1.08 },
  },
  {
    name: 'community hall', file: 'knock-community-hall.sog', size: '27.8 MB', turn: [0, 0, 0],
    url: PLAYCANVAS + 'knock-community-hall.sog',
    about: 'brick, slate, a bell tower and the trees round it - nearly two million splats, from a SOG file',
    credit: 'Knock Community Hall by scbenoit on SuperSplat, CC BY 4.0',
    // its ground at about y 0.57; seen from above and outside, so it may be orbited further out
    place: { position: [12.9, 10.1, 16.2], target: [-1.5, 1.2, -0.5], crop: 8, floor: 0.5, reach: 30 },
  },
  {
    name: 'train yard', file: 'train.splat', size: '32.8 MB', turn: [18, 0, 0],
    about: 'a million splats - locomotive, track, yard and the sky - drawn back to front',
    place: { position: [6.2, 1.9, 0.6], target: [0, 0.95, 0.3], crop: 6 },
  },
]

const BG = '#17181c'
const TURN = 0.18
const FRONT = [2.3, 1.35, 2.9]
const REACH = 9

export default function run({ canvas, gui }) {
  const view = new View({ canvas, orbit: { autoRotate: TURN, minDistance: 0.6, maxDistance: REACH, maxPitch: 1.35 }, background: BG, camera: { position: FRONT, fov: 35 } })
  const scene = view.scene
  scene.environment = 'studio'
  scene.environmentIntensity = 0.55
  // the floor's far edge lost in the background: fog past the capture (splats aren't fogged - nor near enough to be)
  scene.fog = { color: BG, near: 5, far: 13 }
  scene.add(new DirectionalLight({ direction: [-0.5, -1, -0.35], intensity: 1.5 }))

  // the studio: a floor going off into the dark, a pool of light round what stands on it, and darker
  // under it - splats are drawn, not lit, and cast no shadow of their own - in an ellipse the shape
  // of its footprint
  const spot = { uSpot: [0, 0, 0.4, 0.2], uDark: 0.7 }
  const floor = scene.add(new Mesh({
    geometry: plane({ width: 40, depth: 40 }),
    material: {
      color: '#2a2b30', roughness: 0.9,
      shader: { uniforms: spot, fragment: 'base.rgb *= 1.0 + 1.6 * smoothstep(2.4, 0.0, length(vWorldPosition.xz)); vec2 d = (vWorldPosition.xz - uSpot.xy) / uSpot.zw; base.rgb *= 1.0 - uDark * smoothstep(1.2, 0.2, length(d));' },
    },
  }))

  // what is shown stands in a holder: levelled and centred inside it, the holder scaled to size on
  // the floor. The crop is the holder's clip, so its plane stays level as the capture turns
  const holder = scene.add(new Group({ name: 'capture' }))
  const settings = { crop: 0, hotspots: true, turntable: true }
  /** @type {Map<string, { node: import('phoria2/splat').Splats, labels: Label[], height: number, took: number }>} */
  const loaded = new Map()
  /** @type {{ capture: Capture, node: import('phoria2/splat').Splats, labels: Label[], height: number } | null} */
  let shown = null
  let loading = 0

  const el = (/** @type {string} */ tag, /** @type {string} */ className, /** @type {string} */ text = '') => Object.assign(document.createElement(tag), { className, textContent: text })
  const bar = el('div', 'viewer-models captured-bar'), caption = el('div', 'viewer-caption'), row = el('div', 'viewer-buttons')
  const buttons = CAPTURES.map((c, i) => {
    const button = Object.assign(el('button', ''), { type: 'button' })
    button.append(c.name, el('small', '', `${c.file} · ${c.size}`))
    button.addEventListener('click', () => {
      button.blur()
      show(i)
    })
    row.append(button)
    return button
  })
  bar.append(caption, row)
  document.body.append(bar)
  /** @param {string} name @param {string} state @param {string} small */
  // the first line - name, count, size, time - kept on one line, the panel as wide as it needs
  const say = (name, state, small) => {
    const line = el('div', 'captured-line')
    line.append(el('strong', '', name), el('span', '', state))
    caption.replaceChildren(line, el('small', '', small))
  }

  /**
   * A capture loaded (once - kept for coming back to), levelled, centred, and its hotspots pinned on.
   * @param {Capture} c
   */
  const load = async (c) => {
    const have = loaded.get(c.file)
    if (have) return have
    const start = performance.now()
    const node = await loadSplats(c.url ?? HF + c.file)
    const took = performance.now() - start
    const [rx, ry, rz] = c.turn.map((d) => (d * Math.PI) / 180)
    node.rotation.set(rx, ry, rz)
    node.pickable = false
    // its box once levelled, measured on its own - in the holder's space, whatever the holder has
    // been scaled and moved to for the capture shown before it
    const box = node.bounds, centre = box.getCenter()
    // an object centred, its lowest part on the floor; a place left where it was captured
    if (!c.place) node.position.set(-centre[0], -box.min[1], -centre[2])
    const labels = (c.hotspots ?? []).map((h) => node.add(new Label({
      text: h.text, position: h.at, leader: true, place: 'above', offset: h.offset ?? [0, -36],
      className: 'splat-hotspot', overlap: 'show',
      onClick: () => visit(h),
    })))
    const entry = { node, labels, height: box.max[1] - box.min[1], took }
    loaded.set(c.file, entry)
    return entry
  }

  /** @param {number} index */
  const show = async (index) => {
    const c = CAPTURES[index]
    const address = new URL(location.href)
    address.searchParams.set('capture', slug(c.name))
    history.replaceState(history.state, '', address)
    for (const b of buttons) b.setAttribute('aria-pressed', String(b === buttons[index]))
    const id = ++loading
    const credit = c.credit ?? CREDIT
    if (!loaded.has(c.file)) say(c.name, ` - loading ${c.size}...`, credit)
    let entry
    try {
      entry = await load(c)
    } catch (e) {
      if (id === loading) say(c.name, ` - couldn't load: ${/** @type {Error} */ (e).message}`, credit)
      return
    }
    if (id !== loading) return
    if (shown) holder.remove(shown.node)
    holder.add(entry.node)
    shown = { capture: c, ...entry }
    const box = entry.node.bounds
    const size = box.getSize()
    if (c.place) {
      // a place: life size, no studio, the camera where the photos were taken
      holder.scale.set(1, 1, 1)
      holder.position.set(0, 0, 0)
      floor.visible = false
      view.controls.maxDistance = c.place.reach ?? REACH
      view.camera.position.set(...c.place.position)
      view.camera.target.set(...c.place.target)
    } else {
      const s = /** @type {number} */ (c.length) / Math.max(size[0], size[2])
      holder.scale.set(s, s, s)
      holder.position.set(0, 0, 0)
      floor.visible = true
      view.controls.maxDistance = REACH
      // the shadow under it: its footprint, a little wider
      spot.uSpot = [0, 0, (size[0] * s) / 2 + 0.06, (size[2] * s) / 2 + 0.06]
      floor.material.shader.uniforms.uSpot = spot.uSpot
      overview()
    }
    view.controls.autoRotate = settings.turntable ? TURN : false
    crop()
    hotspots()
    gui.updateDisplay()
    const count = entry.node.count.toLocaleString()
    say(c.name, ` - ${count} splats · ${c.size} · loaded and read in ${(entry.took / 1000).toFixed(1)} s`, `${c.about} · ${credit}`)
  }

  // the capture and the floor round it, framed from the front, to the right and above - the box
  // reaching down past them, so they sit above the bar along the bottom
  const whole = () => {
    const box = new Box3().union(/** @type {any} */ (shown).node.bounds)
    box.min[1] = -0.12
    box.min[1] -= 0.3 * (box.max[1] - box.min[1])
    return box
  }
  const overview = () => {
    if (!shown || shown.capture.place) return
    view.frame(whole(), { padding: shown.capture.padding ?? 0.32, direction: FRONT })
  }

  // the crop: a level plane rising from just under the capture's lowest part - at 0 it trims the
  // table it was photographed on; higher, it slices the capture open from below
  const cropAt = () => {
    if (!shown) return 0
    const place = shown.capture.place
    const reach = place ? place.crop : shown.height
    // from a place's own ground where it says, else just under the lowest part
    return (place?.floor ?? -0.01 * shown.height) + settings.crop * reach
  }
  const crop = () => {
    if (shown) holder.clip = new Clip({ normal: [0, -1, 0], offset: -cropAt() })
  }

  // hotspots shown, each only from its own side: splats write no depth, so a label can't be hidden
  // by what is in front of it - which way its part faces says instead
  const hotspots = () => {
    for (const [, e] of loaded) for (const l of e.labels) l.visible = false
    if (!shown || !settings.hotspots) return
    for (const l of shown.labels) l.visible = true
  }
  holder.onUpdate(() => {
    if (!shown || !settings.hotspots || !shown.labels.length) return
    const cam = view.camera.position, spots = shown.capture.hotspots ?? []
    // the crop's height in the world: what it has cut away has no hotspot
    const cut = holder.position[1] + cropAt() * holder.scale[1]
    shown.labels.forEach((l, i) => {
      const p = l.worldPosition, f = spots[i].facing
      const to = [cam[0] - p[0], cam[1] - p[1], cam[2] - p[2]]
      // a little past side-on still counts: a part seen at a glancing angle is still seen
      l.visible = p[1] > cut && (f[0] * to[0] + f[1] * to[1] + f[2] * to[2]) / (Math.hypot(...f) * Math.hypot(...to)) > -0.15
    })
  })

  /**
   * The camera flown to a hotspot: close in, from its side of the capture.
   * @param {Hotspot} h
   */
  const visit = (h) => {
    if (!shown) return
    const node = shown.node
    node.updateWorld()
    const label = shown.labels[(shown.capture.hotspots ?? []).indexOf(h)]
    const p = label.worldPosition, c = node.bounds.getCenter()
    const r = 0.25
    const box = new Box3()
    box.min.set(p[0] - r, p[1] - r, p[2] - r)
    box.max.set(p[0] + r, p[1] + r, p[2] + r)
    settings.turntable = false
    view.controls.autoRotate = false
    gui.updateDisplay()
    // from the way its part faces, leaning towards the front view and kept off straight down
    const f = h.facing, n = Math.hypot(...f)
    const out = [f[0] / n + (p[0] - c[0]) * 0.6 + FRONT[0] * 0.15, Math.min(f[1] / n, 0.7) + 0.25, f[2] / n + (p[2] - c[2]) * 0.6 + FRONT[2] * 0.15]
    view.frame(box, { direction: out, duration: 1.2, padding: 0.3 })
  }

  gui.add(settings, 'crop', 0, 1, 0.01).name('crop from below').onChange(crop)
  gui.add(settings, 'hotspots').onChange(hotspots)
  const turntable = (/** @type {boolean} */ on) => { view.controls.autoRotate = on ? TURN : false }
  gui.add(settings, 'turntable').onChange(turntable)
  // space turns the turntable on and off - not while typing in a field
  window.addEventListener('keydown', (e) => {
    if (e.key !== ' ' || /^(INPUT|TEXTAREA|SELECT)$/.test(/** @type {HTMLElement} */ (e.target).tagName ?? '')) return
    e.preventDefault()
    settings.turntable = !settings.turntable
    turntable(settings.turntable)
    gui.updateDisplay()
  })

  const asked = new URLSearchParams(location.search).get('capture')?.toLowerCase()
  show(Math.max(0, CAPTURES.findIndex((c) => slug(c.name) === asked)))
  return view
}
