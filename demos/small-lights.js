import { DirectionalLight, HemisphereLight, InstancedMesh, LIGHT_LIMITS, Mesh, PointLight, View, box, cylinder, plane, sphere } from 'phoria2'

// A courtyard at night, lit by paper lanterns adrift on the air. Each lantern is a point light with
// a range: a scene's first four point lights are its full ones, and past them every light that has
// a range is still drawn, as one of up to 64 small lights - a pixel checks its distance from each
// and takes the light of only those that reach it. So short ranges keep a crowd of lights cheap:
// widen the range and every lantern lights more of the yard, and costs more.

/** How many lanterns there can be: the four full lights and every small one. */
const MOST = LIGHT_LIMITS.punctual + LIGHT_LIMITS.ranged
/** The yard's half width, in metres. */
const YARD = 11
/** Mostly candle colours, with a few festival ones among them. */
const COLOURS = ['#ffb060', '#ff8a4a', '#ffd27a', '#ffb060', '#ff9a5a', '#6fd6ff', '#ff6fb1', '#9dff8a']

export default function run({ canvas, gui, info }) {
  const NIGHT = '#070a14'
  const view = new View({
    canvas, background: NIGHT,
    bloom: { strength: 0.7, radius: 0.6, threshold: 0.8 },
    orbit: { minDistance: 4, maxDistance: 34, minPitch: 0.08, maxPitch: 1.4 },
    camera: { position: [13.71, 20.48, 18.7], target: [0.36, 0.84, -0.6], fov: 38 },
  })
  const scene = view.scene
  scene.fog = { color: NIGHT, density: 0.018 }

  // the yard by moonlight: flagstones, a ring of columns, a well in the middle, crates about
  scene.add(new HemisphereLight({ sky: '#27365e', ground: '#0c0d12', intensity: 0.35 }))
  scene.add(new DirectionalLight({ direction: [0.5, -0.8, -0.4], color: '#9fb6ff', intensity: 0.35, castShadow: true, shadowSoftness: 0.3 }))
  scene.add(new Mesh({ geometry: plane(YARD * 2.6), material: { color: '#8f8a84', roughness: 0.85 }, receiveShadow: true }))
  const stone = { color: '#b9b2a6', roughness: 0.8 }
  const columns = []
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2
    columns.push({ position: [Math.cos(a) * 7.5, 1.6, Math.sin(a) * 7.5] })
  }
  scene.add(new InstancedMesh({ geometry: cylinder({ radius: 0.28, height: 3.2, segments: 20 }), material: stone, instances: columns, castShadow: true, receiveShadow: true }))
  scene.add(new InstancedMesh({ geometry: box({ width: 0.9, height: 0.18, depth: 0.9 }), material: stone, instances: columns.flatMap(({ position: [x, , z] }) => [{ position: [x, 0.09, z] }, { position: [x, 3.29, z] }]), castShadow: true, receiveShadow: true }))
  scene.add(new Mesh({ geometry: cylinder({ radius: 1.1, height: 0.7, segments: 28 }), position: [0, 0.35, 0], material: { color: '#a39c90', roughness: 0.9 }, castShadow: true, receiveShadow: true }))
  let seed = 7
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const crates = []
  for (let i = 0; i < 26; i++) {
    const a = rand() * Math.PI * 2, d = 2.2 + rand() * 8, s = 0.4 + rand() * 0.5
    crates.push({ position: [Math.cos(a) * d, s / 2, Math.sin(a) * d], rotation: [0, rand() * 3, 0], scale: s })
  }
  scene.add(new InstancedMesh({ geometry: box(1), material: { color: '#8a6a48', roughness: 0.8 }, instances: crates, castShadow: true, receiveShadow: true }))

  // the lanterns: a light each, and a glowing bead to show where it is. Each drifts round a place of
  // its own, spread over the yard
  const settings = { lanterns: 40, range: 2.5, brightness: 4, drift: 1.5 }
  const lanterns = Array.from({ length: MOST }, (_, i) => {
    const a = i * 2.39996, d = YARD * Math.sqrt((i + 0.5) / MOST)
    const colour = COLOURS[i % COLOURS.length]
    const light = scene.add(new PointLight({ color: colour, intensity: settings.brightness, range: settings.range }))
    return { light, colour, home: [Math.cos(a) * d, 0.9 + rand() * 0.9, Math.sin(a) * d], phase: rand() * 6.3, pace: 0.25 + rand() * 0.35, reach: 0.6 + rand() * 1.1 }
  })
  const beads = scene.add(new InstancedMesh({
    geometry: sphere({ radius: 0.09, segments: 12 }), material: { unlit: true, fog: false }, count: MOST,
    instances: lanterns.map(({ colour }) => ({ color: colour })),
  }))

  const say = () => {
    const small = Math.max(0, settings.lanterns - LIGHT_LIMITS.punctual)
    info.textContent = `${settings.lanterns} lanterns, each a point light: ${Math.min(settings.lanterns, LIGHT_LIMITS.punctual)} full lights and ${small} small ones that reach ${settings.range} m`
  }
  const show = () => {
    lanterns.forEach(({ light }, i) => { light.visible = i < settings.lanterns })
    beads.count = settings.lanterns
    say()
  }
  gui.add(settings, 'lanterns', 1, MOST, 1).onChange(show)
  gui.add(settings, 'range', 1, 8, 0.25).name('range (m)').onChange((/** @type {number} */ v) => {
    for (const { light } of lanterns) light.range = v
    say()
  })
  gui.add(settings, 'brightness', 0.5, 6, 0.1).onChange((/** @type {number} */ v) => { for (const { light } of lanterns) light.intensity = v })
  gui.add(settings, 'drift', 0, 3, 0.1)
  show()

  let time = 0
  return view.start((dt) => {
    time += dt * settings.drift
    for (let i = 0; i < settings.lanterns; i++) {
      const { light, home, phase, pace, reach } = lanterns[i]
      const t = time * pace + phase
      // round and about, bobbing a little: two rates that never quite line up
      const x = home[0] + Math.sin(t) * reach + Math.sin(t * 0.37 + 1) * 0.5
      const y = home[1] + Math.sin(t * 1.7) * 0.18
      const z = home[2] + Math.cos(t * 0.83) * reach + Math.cos(t * 0.29 + 2) * 0.5
      light.position.set(x, y, z)
      beads.setInstance(i, { position: [x, y, z] })
    }
  })
}
