import { HemisphereLight, Mesh, PointLight, RectAreaLight, ReflectionProbe, View, box, cylinder, plane, roundedBox, sphere, torusKnot } from 'phoria2'

// A small gallery, and three shiny things on plinths in it. Shiny things reflect the scene's
// environment - a picture of somewhere else - and not the room they stand in, so indoors they look
// cut out and pasted on. A ReflectionProbe is the room as seen from its middle: with one, everything
// lit takes its reflections and its ambient light from that picture. Given the room's box as its
// bounds, the walls are reflected where they stand - orbit, and the reflections slide over the chrome
// as they would. 'live' takes the picture every frame, so the lamp that circles the room shows in the
// reflections as it goes; without, it is taken once.

/** The room: half its width and depth, and its height, in metres. */
const WIDE = 5, DEEP = 4, HIGH = 3.6

export default async function run({ canvas, gui }) {
  // kept out of sight until its first whole picture: shaders compile for a moment, and until they
  // have, what isn't ready is left out - a room arriving a wall at a time. The page says 'Loading'
  canvas.style.opacity = '0'
  const view = new View({
    canvas, background: '#0c0d10',
    bloom: { strength: 0.35, radius: 0.5, threshold: 1.2 },
    orbit: { minDistance: 2.5, maxDistance: 16, minPitch: 0.02, maxPitch: 1.45 },
    camera: { position: [0.38, 2.49, 15.41], target: [0.19, 2.17, -0.59], fov: 40 },
  })
  const scene = view.scene

  // the room. Its walls face inwards and are seen through from outside, so the view can stand back
  const wall = { color: '#e9e4da', roughness: 0.85 }
  const room = [
    { geometry: plane({ width: WIDE * 2, depth: DEEP * 2 }), material: { color: '#3a2c22', roughness: 0.22 } },                                  // a polished floor
    { geometry: plane({ width: WIDE * 2, depth: DEEP * 2 }), position: [0, HIGH, 0], rotation: [Math.PI, 0, 0], material: wall },                 // ceiling
    { geometry: plane({ width: WIDE * 2, depth: HIGH }), position: [0, HIGH / 2, -DEEP], rotation: [Math.PI / 2, 0, 0], material: wall },         // back
    { geometry: plane({ width: WIDE * 2, depth: HIGH }), position: [0, HIGH / 2, DEEP], rotation: [-Math.PI / 2, 0, 0], material: wall },         // front
    { geometry: plane({ width: HIGH, depth: DEEP * 2 }), position: [-WIDE, HIGH / 2, 0], rotation: [0, 0, -Math.PI / 2], material: { color: '#b7412f', roughness: 0.8 } },
    { geometry: plane({ width: HIGH, depth: DEEP * 2 }), position: [WIDE, HIGH / 2, 0], rotation: [0, 0, Math.PI / 2], material: { color: '#2f6f8f', roughness: 0.8 } },
  ]
  for (const part of room) scene.add(new Mesh({ ...part, receiveShadow: true }))
  // pictures on the back wall, and a strip of windows on the front one: bright things to find in the reflections
  const hung = [['#ffcf3f', -3], ['#ff5a4a', -1], ['#4fd1a5', 1], ['#5a8cff', 3]]
  for (const [colour, x] of hung) {
    scene.add(new Mesh({ geometry: box({ width: 1.3, height: 1.7, depth: 0.06 }), position: [/** @type {number} */ (x), 1.9, -DEEP + 0.04], material: { color: colour, emissive: colour, emissiveIntensity: 0.55, roughness: 0.6 } }))
  }
  for (const x of [-3.2, 0, 3.2]) {
    // facing in, as the walls do: seen from the room and in its reflections, not from outside
    scene.add(new Mesh({ geometry: plane({ width: 2.2, depth: 1.4 }), position: [x, 2.1, DEEP - 0.02], rotation: [-Math.PI / 2, 0, 0], material: { color: '#dfeaff', emissive: '#dfeaff', emissiveIntensity: 1.6 } }))
  }

  // light: a panel in the ceiling, a little from all round, and a lamp that circles the room
  scene.add(new HemisphereLight({ sky: '#fff4e2', ground: '#3a2c22', intensity: 0.25 }))
  scene.add(new RectAreaLight({ position: [0, HIGH - 0.02, 0], direction: [0, -1, 0], width: 3.2, height: 1.6, intensity: 26, color: '#fff1dc', castShadow: true }))
  scene.add(new Mesh({ geometry: box({ width: 3.2, height: 0.04, depth: 1.6 }), position: [0, HIGH - 0.02, 0], material: { color: '#fff1dc', emissive: '#fff1dc', emissiveIntensity: 3 } }))
  const lamp = scene.add(new PointLight({ color: '#ff8a3c', intensity: 5, range: 6 }))
  const bulb = lamp.add(new Mesh({ geometry: sphere({ radius: 0.12, segments: 20 }), material: { color: '#ff8a3c', emissive: '#ff8a3c', emissiveIntensity: 6 } }))

  // three shiny things, a plinth each
  const settings = { probe: true, live: true, roughness: 0.04 }
  const shiny = [
    new Mesh({ geometry: sphere({ radius: 0.62, segments: 72 }), position: [-2.6, 1.52, 0.4], material: { color: '#ffffff', metalness: 1, roughness: settings.roughness } }),
    new Mesh({ geometry: torusKnot({ radius: 0.42, tube: 0.15, segments: 220, tubeSegments: 28 }), position: [0, 1.62, -0.3], material: { color: '#ffc24a', metalness: 1, roughness: settings.roughness } }),
    new Mesh({ geometry: roundedBox({ size: 1, radius: 0.16, segments: 8 }), position: [2.6, 1.4, 0.4], rotation: [0, 0.6, 0], material: { color: '#10131a', roughness: 0.5, clearcoat: 1, clearcoatRoughness: settings.roughness } }),
  ]
  for (const thing of shiny) {
    thing.castShadow = true
    scene.add(thing)
    const [x, , z] = thing.position
    scene.add(new Mesh({ geometry: cylinder({ radius: 0.5, height: 0.9, segments: 40 }), position: [x, 0.45, z], material: { color: '#f1efea', roughness: 0.7 }, castShadow: true, receiveShadow: true }))
  }

  // the probe: in the middle of the room at eye height, its bounds the room, so the walls are
  // reflected where they stand. The shiny things are left out of its picture - it sees from among
  // them - and so is the lamp's bulb unless it is live
  const bounds = { min: [-WIDE, 0, -DEEP], max: [WIDE, HIGH, DEEP] }
  const probe = scene.add(new ReflectionProbe({ position: [0, 1.5, 0.2], bounds, update: 'frame', exclude: shiny }))

  gui.add(settings, 'probe').onChange((/** @type {boolean} */ on) => { probe.visible = on })
  gui.add(settings, 'live').onChange((/** @type {boolean} */ on) => {
    // live, the lamp's bulb is in the picture; taken once, it would be frozen in one place
    probe.update = on ? 'frame' : 'manual'
    probe.exclude = on ? shiny : [...shiny, bulb]
    probe.needsUpdate()
  })
  gui.add(settings, 'roughness', 0, 0.6, 0.01).onChange((/** @type {number} */ v) => {
    shiny[0].material.roughness = shiny[1].material.roughness = v
    shiny[2].material.clearcoatRoughness = v
  })

  let time = 0
  view.start((dt) => {
    time += dt
    lamp.position.set(Math.cos(time * 0.5) * 3.6, 2.5 + Math.sin(time * 0.9) * 0.4, Math.sin(time * 0.5) * 2.7)
    shiny[1].rotation.y = time * 0.3
  })
  await view.whenComplete()
  canvas.style.transition = 'opacity 0.4s'
  canvas.style.opacity = '1'
  return view
}
