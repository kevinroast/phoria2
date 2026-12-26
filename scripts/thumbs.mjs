// npm run thumbs: open each demo in headless Chrome (the one installed - nothing is downloaded), let
// it run a few seconds, and save a small picture of it to demos/thumbs/<name>.webp for the
// gallery's cards. The picture is the demo's view.toImage() - the canvas with its labels painted in -
// except for demos made of several views, which are captured from the page with its panels hidden.
// Run it after changing how a demo looks; `npm run thumbs -- galaxy fireworks` redoes only those. Set
// CHROME to the browser's path if it isn't found.
import { createServer } from 'vite'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DEMOS, slug } from '../demos/registry.js'

const WIDTH = 960, HEIGHT = 600, SCALE = 0.5
// seconds to let a demo run first - longer for those that load models or build up to something
const WAIT = { watch: 7, viewer: 7, 'guided-tour': 4, 'point-lights': 7, 'fog-shadows': 5, fireworks: 6, paint: 7, particles: 5, textures: 5, lights: 5, artemis: 4, cpu: 4, volcano: 5, engine: 4.5, skull: 5, 'advanced-materials': 5, glass: 6, vase: 6, 'viewer-passes': 5, 'render-textures': 4, 'custom-element': 5, maths: 5, science: 5, 'live-ops': 5, 'model-files': 6 }
// several views on one page: captured from the page, not one view's toImage() - for cells, the
// whole poster: both cells, their titles and the paper behind them
const PAGE = ['dashboard', 'live-ops', 'chartlab', 'cells', 'colour', 'cad', 'schematic', 'custom-element', 'maths', 'science']
// set a demo up for its picture first - scene-json aims off-centre to clear its editor panel, which
// the picture leaves out: its turntable goes back to the start, with the objects side by side, and it
// is framed in the middle from a little to the right and above; artemis stops on its way home, with
// the whole route drawn; cpu is running, its traces alight; volcano is erupting, its lava running;
// cells loses the room it leaves for the title, as the tile grids do, and its scrollbar; carbide is
// seen from a little closer than its framing, which leaves room for the blade's whole sweep; the
// planner has its meeting table selected - outline, handle and distances to the walls - and is
// framed close, filling the card; the viewer's turntable stops with the model facing front, the
// camera back on the line it opens on
// a grid of tiles fills the picture: the room it leaves for the title and the readout - both hidden
// for the picture - goes to the tiles, and its scrollbar is hidden
const TILES = `const grid = document.querySelector('.demo-dashboard')
  Object.assign(grid.style, { inset: '12px', scrollbarWidth: 'none' })`
const PREPARE = {
  // the watch closed up after its opening, stopped, from close enough that the movement fills the
  // card - without its part names, which are too small to read there
  watch: `(async () => {
    const boxes = [...document.querySelectorAll('.panel input[type=checkbox], input[type=checkbox]')]
    const named = (text) => boxes.find((b) => b.closest('label, div')?.textContent.toLowerCase().includes(text))
    for (const text of ['part names', 'running']) { const b = named(text); if (b?.checked) b.click() }
    view.controls.autoRotate = 0
    view.camera.target.set(0, 0.42, 0.1)
    view.controls.spherical = { yaw: 0.19, pitch: 0.8, distance: 5.1 }
    await new Promise((r) => setTimeout(r, 400))
  })()`,
  // the guided tour from its cold aisle, between the walls of server lights
  'guided-tour': `(async () => {
    go(1)
    await new Promise((r) => setTimeout(r, 2200))
  })()`,
  dashboard: TILES,
  // its keys crowd the axis titles at card size; three columns, as on a wide screen, so its five
  // tiles are two rows rather than three thin ones
  'live-ops': `${TILES}
    grid.style.gridTemplateColumns = 'repeat(3, 1fr)'
    for (const key of document.querySelectorAll('.phoria-legend')) key.style.display = 'none'`,
  // the maths plots alone, three across and two down - no titles, notes, sliders or code - given a
  // moment to draw at their new sizes
  maths: `(async () => {
    document.querySelectorAll('.demo-cards-card > :not(canvas)').forEach((el) => { el.style.display = 'none' })
    Object.assign(document.querySelector('.demo-maths').style, { inset: '10px', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '10px', scrollbarWidth: 'none' })
    document.querySelectorAll('.demo-cards-card').forEach((c) => { c.style.padding = '0' })
    document.querySelectorAll('.demo-maths-canvas').forEach((c) => { c.style.height = '285px' })
    await new Promise((r) => setTimeout(r, 1200))
  })()`,
  // the tag's cards two to a row, with no scrollbar: the script tag across the top, the chair and the
  // chart side by side under it
  'custom-element': "Object.assign(document.querySelector('.demo-cards').style, { gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', scrollbarWidth: 'none' })",
  // in the dashboard's denser grid, so the picture shows more than two tiles
  chartlab: `${TILES}
    grid.classList.remove('demo-chartlab')`,
  // the chess plate, its turntable stopped with the camera back on the line it opens on
  'model-files': `view.controls.autoRotate = false
    const { position: p, target: t } = view.camera, d = p.distanceTo(t), l = Math.hypot(2.4, 1.8, 3.2)
    p.set(t[0] + 2.4 / l * d, t[1] + 1.8 / l * d, t[2] + 3.2 / l * d)
    view.invalidate()`,
  // the horned lizard, its polished steel shining with its view-dependent colour - loaded, and its
  // turntable stopped on the line it opens on
  captured: `(async () => {
    ;[...document.querySelectorAll('.viewer-buttons button')].find((b) => b.textContent.includes('horned lizard')).click()
    for (let i = 0; i < 150 && !/horned lizard - [\\d,]+ splats/.test(document.querySelector('.viewer-caption')?.textContent ?? ''); i++) await new Promise((r) => setTimeout(r, 200))
    view.controls.autoRotate = false
    await new Promise((r) => setTimeout(r, 2500))
    view.invalidate()
  })()`,
  viewer: `view.controls.autoRotate = false
    const { position: p, target: t } = view.camera, d = p.distanceTo(t), l = Math.hypot(2.4, 1.6, 3.2)
    p.set(t[0] + 2.4 / l * d, t[1] + 1.6 / l * d, t[2] + 3.2 / l * d)
    // and on 10 degrees, as the turntable turns - with the backdrop more blurred, so the studio's
    // dark corner reads as a soft shade rather than a blob behind the model
    view.controls.rotate(-10 * Math.PI / 180, 0)
    view.scene.backgroundBlur = 0.5
    view.invalidate()`,
  // the shadows demo by its lamp post's spot light, at dusk - its shaders compiled at load, so it shows at once
  shadows: `(async () => {
    document.querySelector('[data-light="spot"]').click()
    await new Promise((r) => setTimeout(r, 1500))
  })()`,
  planner: `const table = furniture.children.find((n) => n.userData.kind === 'meeting')
    select(table)
    handle.onChange(table, 'move')
    view.frame(view.scene, { padding: 0.02 })`,
  carbide: `const { position: p, target: t } = view.camera
    p.set(t[0] + (p[0] - t[0]) * 0.7, t[1] + (p[1] - t[1]) * 0.7, t[2] + (p[2] - t[2]) * 0.7)
    view.invalidate()`,
  // the gallery from nearer and to one side, the room filling the card and the reflections in view
  reflections: `view.camera.position.set(4.4, 2.2, 6.9)
    view.camera.target.set(0.3, 1.55, -0.6)
    view.invalidate()`,
  // the prism and its rainbow seen closer
  prism: `const { position: p, target: t } = view.camera
    p.set(t[0] + (p[0] - t[0]) * 0.55, t[1] + (p[1] - t[1]) * 0.55, t[2] + (p[2] - t[2]) * 0.55)
    view.invalidate()`,
  // the pool seen closer, its water and caustics filling the card
  water: `const { position: p, target: t } = view.camera
    p.set(t[0] + (p[0] - t[0]) * 0.62, t[1] + (p[1] - t[1]) * 0.62, t[2] + (p[2] - t[2]) * 0.62)
    view.invalidate()`,
  // the vase seen closer, filling the card's height - looking a little lower, so its foot stays in
  vase: `const { position: p, target: t } = view.camera
    p.set(t[0] + (p[0] - t[0]) * 0.8, t[1] + (p[1] - t[1]) * 0.8 - 0.3, t[2] + (p[2] - t[2]) * 0.8)
    t.set(t[0], t[1] - 0.3, t[2])
    view.invalidate()`,
  cells: `Object.assign(document.querySelector('.cells-poster').style, { paddingTop: '16px', scrollbarWidth: 'none' })`,
  // the colour poster two by two on shorter rows - the picture is narrow enough for its one-column
  // layout - its notes left out, so the picture shows all four views
  // the drawing sheet's four views two by two, without its parts list and title block
  cad: `Object.assign(document.querySelector('.cad-sheet').style, { padding: '10px', scrollbarWidth: 'none' })
    document.querySelector('.cad-footer').style.display = 'none'
    Object.assign(document.querySelector('.cad-views').style, { gridTemplateColumns: '1fr 1fr', gridTemplateRows: '245px 245px' })
    document.querySelectorAll('.cad-views section').forEach((s, i) => { s.style.borderRight = i % 2 ? '0' : '1px solid #1d1d22'; s.style.borderBottom = i < 2 ? '1px solid #1d1d22' : '0' })`,
  // the exploded pistol filling the picture: no controls, and no legend, which is too small to read there
  schematic: `(async () => {
    Object.assign(document.querySelector('.gun-poster').style, { padding: '14px', scrollbarWidth: 'none' })
    document.querySelector('.gun-sheet').style.gridTemplateColumns = '1fr'
    document.querySelectorAll('.gun-legend, .gun-controls').forEach((el) => { el.style.display = 'none' })
    await new Promise((r) => setTimeout(r, 300))
    view.frame(parts[0].part.parent, { padding: 0.04 })
  })()`,
  colour: `Object.assign(document.querySelector('.colour-poster').style, { paddingTop: '12px', scrollbarWidth: 'none' })
    document.querySelectorAll('.colour-poster p').forEach((p) => { p.style.display = 'none' })
    Object.assign(document.querySelector('.colour-grid').style, { gridTemplateColumns: '3fr 2fr', gridTemplateRows: '205px 290px', gridTemplateAreas: "'hsl rgb' 'swatches mix'" })`,
  // played for a moment, so the fountain's sparks have built up
  volcano: `(async () => {
    story.seekStep(4)
    story.seek(story.time + 0.8)
    story.play()
    await new Promise((r) => setTimeout(r, 1200))
    story.pause()
  })()`,
  cpu: `story.pause()
    story.seekStep(6)
    story.seek(story.time + 3.2)`,
  artemis: `story.pause()
    story.seekStep(15)
    story.seek(story.time + 3.6)`,
  // every row, centred - the demo's framing leaves room on the right for its controls - with no
  // labels and no striped wall behind, just the samples on the floor
  'advanced-materials': `view.scene.traverse((n) => { if (n.className?.includes('demo-label')) n.visible = false })
    view.scene.find('backdrop').visible = false
    const Box3 = view.scene.bounds.constructor
    view.frame(new Box3([-12.5, 0, -7.5], [12.5, 2.6, 8.2]), { direction: [0, 1.3, 1], padding: 0.01 })`,
  // the three rows centred, with no labels, as advanced materials
  'stylised-materials': `view.scene.traverse((n) => { if (n.className?.includes('demo-label')) n.visible = false })
    const Box3 = view.scene.bounds.constructor
    view.frame(new Box3([-5.6, 0, -5.4], [5.6, 2.2, 6.2]), { direction: [0, 0.8, 1], padding: 0 })`,
  // the tower filling the picture, two balls through it, caught as it breaks apart
  physics: `(async () => {
    const Box3 = view.scene.bounds.constructor
    view.frame(new Box3([-2.6, 0, -2.6], [2.6, 7, 2.6]), { direction: [1.3, 0.75, 1.6], padding: 0.06 })
    await new Promise((r) => setTimeout(r, 100))
    fire(view.rayAt(480, 330))
    await new Promise((r) => setTimeout(r, 1600))
    // a second, higher, so its callout is fresh as the first breach falls in
    fire(view.rayAt(450, 190))
    await new Promise((r) => setTimeout(r, 500))
  })()`,
  // the carved block and its cutters filling the picture
  csg: `const Box3 = view.scene.bounds.constructor
    view.frame(new Box3([-1.9, 0, -1.4], [1.9, 2.3, 1.4]), { direction: [1.1, 1, 1.5], padding: 0.02 })`,
  // the wall sprayed in a zigzag across it, the rainbow palette cycling fast - paint and drips all
  // over, the stream still flying
  paint: `(async () => {
    document.querySelector('[data-palette="rainbow"]').click()
    document.querySelector('[data-speed="Fast"]').click()
    const c = view.canvas, rect = c.getBoundingClientRect()
    const at = (y, z) => view.project([6, y, z])
    const send = (type, p, buttons) => c.dispatchEvent(new PointerEvent(type, { clientX: rect.left + p.x, clientY: rect.top + p.y, buttons, button: 0, pointerId: 1, pointerType: 'mouse', bubbles: true }))
    send('pointerdown', at(7.5, -6.5), 1)
    for (let i = 0; i <= 120; i++) {
      const t = i / 120
      send('pointermove', at(5 + Math.sin(t * Math.PI * 5) * 2.6, -6.5 + t * 13), 1)
      await new Promise((r) => setTimeout(r, 30))
    }
    await new Promise((r) => setTimeout(r, 400))
  })()`,
  // the explosion a moment after the fuel caught: the fireball turning from yellow to orange, soot
  // starting in its folds, fragments and sparks still in the air - stepped there, so it is the same
  // picture every time
  explosion: `view.stop()
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    for (let i = 0; i < 100; i++) view.step(1 / 60)`,
  // the shader hooks a little before the ring is whole again: partly dissolved, its edge glowing,
  // the flag mid-wave - stepped to the same moment of the hooks' clock every time
  'shader-hooks': `view.stop()
    const Box3 = view.scene.bounds.constructor
    view.frame(new Box3([-9.2, 0, -7], [7.8, 4.6, 6.2]), { padding: 0 })
    while (view.time < 8.3) view.step(1 / 60)`,
  // the second hooks demo at a moment the column is well twisted and the meter part way up
  'shader-hooks-2': `view.stop()
    while (view.time < 8.4) view.step(1 / 60)`,
  // the passes demo with FXAA on: the demo starts without it - and without multisampling - so the
  // switch shows; the card wants smooth edges
  'viewer-passes': 'view.fxaa = true',
  // the office with its navigation mesh showing, the people part way along their walks
  'path-finding': `(async () => {
    document.querySelector('[data-mesh]').click()
    await new Promise((r) => setTimeout(r, 1500))
  })()`,
  'scene-json': `view.scene.find('turntable').rotation.set(0, 0, 0)
    view.camera.position.set(2.5, 4, 9)
    view.camera.target.set(0, 0.9, 0)
    view.frame(view.scene, { padding: 0.1 })`,
}
// the science page is a page of plot cards as the maths one is: the same picture of its first six
PREPARE.science = PREPARE.maths

const root = resolve(import.meta.dirname, '..')
const CANDIDATES = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
]
const chrome = CANDIDATES.find((p) => p && existsSync(p))
if (!chrome) {
  console.error('No Chrome found - set CHROME to its path')
  process.exit(1)
}
const asked = process.argv.slice(2)
const names = DEMOS.map((d) => slug(d.name)).filter((n) => !asked.length || asked.includes(n))
const out = join(root, 'demos', 'thumbs')
mkdirSync(out, { recursive: true })

const server = await createServer({ root, configFile: join(root, 'vite.config.js'), logLevel: 'error', server: { port: 0 } })
await server.listen()
const base = server.resolvedUrls?.local[0]
const profile = mkdtempSync(join(tmpdir(), 'phoria2-thumbs-'))
const browser = spawn(chrome, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--ignore-gpu-blocklist', '--enable-gpu', `--window-size=${WIDTH},${HEIGHT}`, 'about:blank',
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
try {
  // Chrome writes the port it chose into the profile
  let port = 0
  for (let i = 0; i < 100 && !port; i++) {
    const file = join(profile, 'DevToolsActivePort')
    if (existsSync(file)) port = Number(readFileSync(file, 'utf8').split('\n')[0])
    else await sleep(100)
  }
  if (!port) throw new Error('Chrome did not open its debugging port')
  const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((p) => p.type === 'page')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => {
    socket.onopen = r
    socket.onerror = j
  })
  let id = 0
  /** @type {Map<number, (msg: any) => void>} */
  const waiting = new Map()
  socket.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    waiting.get(msg.id)?.(msg)
    waiting.delete(msg.id)
  }
  const send = (method, params = {}) => new Promise((r) => {
    waiting.set(++id, r)
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'page error')
    return result?.result?.value
  }
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false })

  for (const name of names) {
    await send('Page.navigate', { url: `${base}demo.html?name=${name}` })
    await sleep((WAIT[name] ?? 3.5) * 1000)
    if (PREPARE[name]) {
      await evaluate(PREPARE[name])
      await sleep(300)
    }
    let data
    if (!PAGE.includes(name) && await evaluate('!!window.view?.toImage')) {
      // the view's own picture, scaled down and re-encoded in the page - refined, as the view shows it
      // when still, where it refines (its own samples)
      data = await evaluate(`(async () => {
        const refine = window.view.refine
        const bitmap = await createImageBitmap(await window.view.toImage(refine ? { samples: refine.samples ?? 64 } : {}))
        const small = new OffscreenCanvas(${WIDTH * SCALE}, ${HEIGHT * SCALE})
        small.getContext('2d').drawImage(bitmap, 0, 0, small.width, small.height)
        const bytes = new Uint8Array(await (await small.convertToBlob({ type: 'image/webp', quality: 0.8 })).arrayBuffer())
        let s = ''
        for (const b of bytes) s += String.fromCharCode(b)
        return btoa(s)
      })()`)
    } else {
      await evaluate(`document.querySelectorAll('.hud, .panel, .demo-legend').forEach((el) => { el.style.display = 'none' })`)
      await sleep(200)
      const { result } = await send('Page.captureScreenshot', { format: 'webp', quality: 80, clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT, scale: SCALE } })
      data = result.data
    }
    const bytes = Buffer.from(data, 'base64')
    writeFileSync(join(out, `${name}.webp`), bytes)
    console.log(`${name.padEnd(12)} ${(bytes.length / 1024).toFixed(1)} KB`)
  }
  socket.close()
} finally {
  browser.kill()
  await server.close()
  // Chrome may hold the profile a moment after it exits
  await sleep(500)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* left for the OS to clean */ }
}
