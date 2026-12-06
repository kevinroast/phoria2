import { Box3, Group, InstancedMesh, Mesh, Text, View, box, plane } from 'phoria2'
import { random } from './kit.js'

// how many racks: four halls of rows of racks
const SIZES = {
  '1,000 racks': { rows: 8, racks: 32 },
  '2,500 racks': { rows: 16, racks: 40 },
  '10,000 racks': { rows: 25, racks: 100 },
}
const PITCH = 0.7, ROW = 2.4, GAP = 6
const ALARMS = ['high inlet temp', 'PDU overload', 'fan failure', 'door open']
const STATUS = { ok: '#4a5a72', warm: '#c98a2b', alarm: '#d64545' }

// A data centre's halls, every rack named: thousands of labels, one per instance, drawn by the GPU -
// or by the browser, to compare. Alarms win the space and say what's wrong; racks' names fill in as
// you come closer, and their power closer still. The halls and aisles are named in Text on the floor. Racks change
// state as you watch. Click a rack to fly to it; Escape goes back.
export default function run({ canvas, gui, info }) {
  const settings = { racks: '2,500 racks', labels: 'gpu', live: true }
  const view = new View({
    canvas, orbit: true, background: '#12151b', highlight: '#ffffff',
    camera: { position: [0, 70, 80], target: [0, 0, 0] },
    tooltip: (hit) => hit.datum?.id && {
      title: `Rack ${hit.datum.id}`,
      rows: { Power: `${hit.datum.kw} kW`, Status: hit.datum.alarm ?? hit.datum.status },
    },
  })
  view.scene.environment = 'studio'
  const rand = random(7)

  /** @type {Group | null} */
  let site = null
  /** @type {InstancedMesh | null} */
  let mesh = null
  /** @type {{ id: string, kw: number, status: 'ok' | 'warm' | 'alarm', alarm: string | null }[]} */
  let racks = []
  /** @type {[number, number, number][]} */
  let places = []

  // a glide to a rack and its neighbours, from in front of its aisle and above the row before it
  const focus = (/** @type {number} */ i) => {
    const [x, , z] = places[i]
    view.frame(new Box3([x - 2.8, 0, z - 1.2], [x + 2.8, 2.4, z + 1.2]), { direction: [0.3, 0.8, 1], padding: 0.1, duration: 1.2 })
  }
  // and back over the whole site
  const overview = () => site && view.frame(site, { direction: [0, 70, 80], duration: 1.2 })

  const build = () => {
    if (site) view.scene.remove(site)
    site = view.scene.add(new Group())
    const { rows, racks: perRow } = SIZES[settings.racks]
    const width = perRow * PITCH, depth = rows * ROW
    const halls = ['A', 'B', 'C', 'D'].map((name, h) => ({ name, x: (h % 2 - 0.5) * (width + GAP), z: (Math.floor(h / 2) - 0.5) * (depth + GAP) }))
    racks = []
    const at = places = []
    for (const hall of halls) {
      // the hall's floor, its name on it in front of the racks, and each aisle's at its end
      site.add(new Mesh({ geometry: plane({ width: width + 3, depth: depth + 4 }), position: [hall.x, 0, hall.z], material: { color: '#1d232d', roughness: 0.9 }, pickable: false }))
      site.add(new Text({ text: `Hall ${hall.name}`, size: Math.max(1.2, depth / 10), font: '600 system-ui, sans-serif', color: '#7f8ea6',
        position: [hall.x, 0.02, hall.z + depth / 2 + 1], rotation: [-Math.PI / 2, 0, 0] }))
      for (let r = 0; r < rows; r++) {
        const z = hall.z + (r - (rows - 1) / 2) * ROW
        site.add(new Text({ text: `${hall.name}${r + 1}`, size: 0.5, color: '#55627a', align: 'right',
          position: [hall.x - width / 2 - 0.4, 0.02, z], rotation: [-Math.PI / 2, 0, 0] }))
        for (let i = 0; i < perRow; i++) {
          const roll = rand()
          const status = roll < 0.01 ? 'alarm' : roll < 0.05 ? 'warm' : 'ok'
          racks.push({ id: `${hall.name}${r + 1}-${String(i + 1).padStart(3, '0')}`, kw: +(2 + rand() * 9).toFixed(1), status,
            alarm: status === 'alarm' ? ALARMS[Math.floor(rand() * ALARMS.length)] : null })
          at.push([hall.x + (i - (perRow - 1) / 2) * PITCH, 1, z])
        }
      }
    }
    const render = /** @type {'gpu' | 'html'} */ (settings.labels)
    mesh = site.add(new InstancedMesh({
      geometry: box(1), material: { roughness: 0.6 }, data: racks,
      onClick: (hit) => { if (hit.instance !== null) focus(hit.instance) },
      instances: at.map((p) => ({ position: p, scale: [0.55, 2, 0.9] })),
      labels: [
        // every rack's name once you're near enough to read them - alarms first, then warm racks, when they collide
        { text: (d) => d.id, place: 'above', className: 'hall-rack', priority: (d) => (d.alarm ? 2 : d.status === 'warm' ? 1 : 0), minScale: 12, render },
        // what's wrong, over an alarmed rack - before anything else, and giving way only to another alarm
        { text: (d) => d.alarm, place: 'above', offset: [0, -16], className: 'hall-alarm', priority: 3, render },
        // its power, once you're close
        { text: (d) => `${d.kw} kW`, place: 'below', className: 'hall-detail', minScale: 45, render },
      ],
    }))
    racks.forEach((d, i) => mesh?.setColor(i, STATUS[d.status]))
    view.frame(site)
  }
  build()

  gui.add(settings, 'racks', Object.keys(SIZES)).onChange(build)
  gui.add(settings, 'labels', ['gpu', 'html']).name('labels drawn by').onChange(build)
  gui.add(settings, 'live').name('live alarms')
  gui.add({ overview }, 'overview').name('back to the overview')
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') overview() })

  let fps = 60, sinceChange = 0, sinceInfo = 0
  return view.start((dt) => {
    fps += (1 / Math.max(dt, 1e-3) - fps) * 0.05
    // now and then a rack raises an alarm, and another clears
    if (settings.live && (sinceChange += dt) > 1.5 && mesh) {
      sinceChange = 0
      const i = Math.floor(rand() * racks.length), d = racks[i]
      d.status = d.alarm ? 'ok' : 'alarm'
      d.alarm = d.alarm ? null : ALARMS[Math.floor(rand() * ALARMS.length)]
      mesh.setColor(i, STATUS[d.status])
      const cleared = racks.findIndex((r, k) => r.alarm && k !== i && rand() < 0.3)
      if (cleared >= 0) {
        racks[cleared].alarm = null
        racks[cleared].status = 'ok'
        mesh.setColor(cleared, STATUS.ok)
      }
      view.invalidate()
    }
    if ((sinceInfo += dt) > 0.5) {
      sinceInfo = 0
      const alarms = racks.filter((r) => r.alarm).length
      const by = settings.labels === 'gpu' ? `the GPU (${view.renderer.info.glyphs.toLocaleString()} letters)` : 'the browser, as HTML'
      info.textContent = `${racks.length.toLocaleString()} racks, ${alarms} in alarm - labels drawn by ${by} - ${Math.round(fps)} fps`
    }
  })
}
