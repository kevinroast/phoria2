// view.explain(): what the View is drawing, in plain text, with warnings for the usual reasons a
// picture is wrong. A coding agent can't see the canvas; this lets it debug without screenshots.

import { Box3 } from './value/Box3.js'
import { drawKind } from './scene/kinds.js'
import { usesTime } from './watch.js'

/** @import { FrameDescription } from './frame.js' */
/** @import { LabelStats } from './labels.js' */

/**
 * @typedef {object} ExplainInfo
 * @property {number} width CSS pixels
 * @property {number} height
 * @property {number} pixelRatio
 * @property {string} renderMode
 * @property {boolean} running
 * @property {FrameDescription} frame
 * @property {LabelStats | null} labels
 * @property {{ texts: number, waiting: number, pages: number, glyphs: number } | null} [text] Text nodes - and those
 *   not yet drawn, waiting for their font or the code that lays them out - and the glyph atlas they and GPU labels share
 * @property {Box3} bounds the world bounds of what the camera draws of the scene
 * @property {{ width: number, height: number } | null} [fills] the share of the view's width and height
 *   that drawn box covers on screen; null when part of it is behind the camera
 * @property {number} nodes
 * @property {boolean} autoLight
 * @property {boolean} contextLost
 * @property {boolean} [sharedContext] drawn with the page's shared WebGL context
 * @property {{ hover: number, click: number, tooltip: boolean, highlight: boolean, keyboard?: boolean, reducedMotion?: boolean, description?: string | null }} interaction
 * @property {string[]} [notes] lines from nodes that describe themselves, such as charts
 * @property {Record<string, unknown> | null} [debug] what debug drawing shows, when it is on
 * @property {{ bloom: Record<string, number> | null, ambientOcclusion: Record<string, number | null> | null,
 *   groundShadow: Record<string, number | null> | null, fxaa: boolean }} [effects] the picture's effects, on or off
 * @property {{ samples: number, supported: boolean } | null} [refine] the view's refine setting (null: off), and
 *   whether this device can refine - draw to float targets
 */

// two decimals, but two significant figures for small numbers - a shadow texel of 0.0034 units isn't
// "0" - and exponents only at the extremes
const fmt = (n) => {
  const a = Math.abs(n)
  if (a >= 1e4 || (n !== 0 && a < 1e-4)) return n.toExponential(2)
  return String(a < 0.1 ? +n.toPrecision(2) : +n.toFixed(2))
}
const vec = (v) => `[${fmt(v[0])}, ${fmt(v[1])}, ${fmt(v[2])}]`
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

/** World bounds of the drawn meshes, or null when there are none. @param {import('./frame.js').DrawItem[]} items */
function solidBounds(items) {
  let box = null
  for (const { node } of items) {
    if (/** @type {any} */ (node).drawMode !== 'triangles') continue
    box = node.expandBounds(box ?? new Box3())
  }
  return box
}

/** @param {ExplainInfo} info @returns {string} */
export function explain(info) {
  const { frame, bounds } = info
  const cam = /** @type {any} */ (frame.camera.camera)
  const ortho = cam.isOrthographic
  const lines = []
  const warnings = []

  lines.push(`View ${info.width} x ${info.height} CSS px at pixel ratio ${fmt(info.pixelRatio)}; ` +
    `draws ${info.renderMode === 'auto' ? 'when something changes' : info.renderMode === 'always' ? 'every frame' : 'only on view.render()'}; ` +
    `loop ${info.running ? 'running' : 'stopped'}${info.sharedContext ? '; shared WebGL context' : ''}`)
  lines.push(`Camera: ${ortho ? `orthographic, ${fmt(cam.height)} units high` : `perspective, fov ${fmt(cam.fov)}`}, ` +
    `at ${vec(cam.position)}${cam.target ? ` looking at ${vec(cam.target)}` : ''}, near ${fmt(cam.near)}, far ${fmt(cam.far)}`)

  // what was drawn, by kind - always in this order, whatever order they were drawn in
  const items = [...frame.opaque, ...frame.transparent]
  const kinds = new Map(['mesh', 'instanced mesh', 'points', 'lines'].map((k) => [k, { n: 0, items: 0 }]))
  for (const { node, instances } of items) {
    const kind = instances ? 'instanced mesh' : drawKind(node)
    const k = kinds.get(kind) ?? { n: 0, items: 0 }
    k.n++
    k.items += instances ? instances.count : kind === 'points' ? node.geometry.drawnVertices : 0
    kinds.set(kind, k)
  }
  const drawn = [...kinds].filter(([, k]) => k.n).map(([kind, k]) => `${k.n} ${kind}${k.items ? ` (${k.items.toLocaleString('en')} ${kind === 'points' ? 'points' : 'instances'})` : ''}`)
  lines.push(`Scene: ${plural(info.nodes, 'node')}; drew ${frame.stats.drawn}${drawn.length ? ` - ${drawn.join(', ')}` : ''}; ` +
    `${frame.stats.culled} outside the view`)
  for (const note of info.notes ?? []) lines.push(note)

  // how much of the view the scene fills
  if (!bounds.isEmpty()) {
    const centre = bounds.getCenter(), radius = bounds.getRadius()
    const distance = Math.hypot(cam.position[0] - centre[0], cam.position[1] - centre[1], cam.position[2] - centre[2])
    // the drawn box as it lands on screen; a sphere's guess when part of it is behind the camera
    const fills = info.fills
    const viewHeight = cam.viewHeightAt(distance)
    const fill = fills ? Math.max(fills.width, fills.height) : (2 * radius) / viewHeight
    const pct = (f) => `${Math.round(f * 100)}%`
    lines.push(`Bounds: ${vec(bounds.min)} to ${vec(bounds.max)}, centre ${vec(centre)}, radius ${fmt(radius)}; ` +
      (fills ? `on screen it spans ${pct(fills.width)} of the view's width and ${pct(fills.height)} of its height`
        : `about ${pct(fill)} of the view's height (part of it is behind the camera)`))
    if (frame.stats.drawn && fill < 0.05) warnings.push(`the scene fills only ${Math.round(fill * 100)}% of the view - call view.frame() to fit the camera to it`)
    // only solid meshes count here: starfields and floor grids are meant to surround the camera
    const solid = solidBounds(items)
    if (!ortho && solid && solid.containsPoint(cam.position)) warnings.push("the camera is inside the solid objects' bounds - call view.frame() to step back")
    if (distance - radius > cam.far) warnings.push(`the scene is beyond camera.far (${fmt(cam.far)}) - raise camera.far or call view.frame()`)
    else if (distance + radius > cam.far) warnings.push(`the far side of the scene is beyond camera.far (${fmt(cam.far)}) and is cut off`)
  }

  // lights
  const lightKinds = new Map()
  for (const l of frame.lights) lightKinds.set(l.kind, (lightKinds.get(l.kind) ?? 0) + 1)
  const env = frame.environment
  const envText = typeof env === 'string' ? (env !== 'none' ? `; environment '${env}'` : '')
    : `; environment ${env.url ? `'${env.url}'` : 'image'} (${!env.image ? 'loading' : env.isHDR ? 'HDR' : 'not HDR - ignored; use a .hdr file'})`
  lines.push(`Lights: ${lightKinds.size ? [...lightKinds].map(([k, n]) => `${n} ${k}`).join(', ') : 'none'}${envText}`)
  // shadows: one directional light casts; things opt in to casting and receiving
  const receivers = items.filter((i) => /** @type {any} */ (i.node).receiveShadow).length
  if (frame.shadow) {
    lines.push(`Shadows: ${plural(frame.shadow.casters.length, 'caster')}, ${plural(receivers, 'receiver')} in view, ` +
      `${fmt(frame.shadow.texelSize)} units per shadow texel`)
    if (!receivers) warnings.push('shadows are cast but nothing in view has receiveShadow: true - set it on the ground and other surfaces')
  } else if (frame.lights.some((l) => l.castShadow) && !frame.spotShadows.length && !frame.pointShadow) {
    warnings.push('a light has castShadow but nothing casts - set castShadow: true on the meshes too')
  }
  // caustics: the light that asks, and why one asking might show none
  const caustic = frame.caustics
  if (caustic) {
    lines.push(`Caustics: from the ${caustic.light.kind} light, bent by ${plural(caustic.glass.length, 'glass object')}, softened ${fmt(caustic.blur)} texels`)
  } else if (frame.lights.some((l) => l.caustics)) {
    const asking = /** @type {any} */ (frame.lights.find((l) => l.caustics))
    warnings.push(!asking.castShadow ? 'a light asks for caustics but has no castShadow - set castShadow: true on it'
      : "a light asks for caustics but no glass with thickness casts in its shadow - give the glass castShadow: true and a 'thickness' (thin walls only tint the light)")
  }
  const lit = items.filter((i) => !i.material.unlit && /** @type {any} */ (i.node).drawMode === 'triangles')
  if (lit.length && !frame.lights.length && frame.environment === 'none' && !info.autoLight) {
    warnings.push(`${plural(lit.length, 'lit object')} but no lights and autoLight is off - they draw black; add a light, set scene.environment = 'studio' or use unlit materials`)
  }

  const invisible = items.filter((i) => i.material.opacity === 0).length
  if (invisible) warnings.push(`${plural(invisible, 'object')} with material opacity 0 - drawn but invisible`)

  // shader hooks: which drawn things have GLSL of their own, and what they read
  // Text's own hook (its glyphs) is how it draws, not the app's
  const hooked = items.filter((i) => i.material.shader && !(/** @type {any} */ (i.node)).isText)
  if (hooked.length) {
    const parts = (/** @type {any} */ s) => ['vertex', 'fragment', 'lit'].filter((p) => s[p]).join(', ')
    lines.push(`Shader hooks: ${hooked.map((i) => {
      const s = /** @type {any} */ (i.material.shader), n = /** @type {any} */ (i.node)
      const reads = [...(usesTime(s) ? ['uTime'] : []), ...Object.keys(s.uniforms)]
      return `${n.constructor.name}${n.name ? ` '${n.name}'` : ''} (${parts(s)}${reads.length ? `; ${reads.join(', ')}` : ''})`
    }).join(', ')}`)
    const unculled = hooked.filter((i) => i.material.shader?.vertex && i.material.shader.bounds === null).length
    if (unculled) lines.push(`  ${plural(unculled, 'object')} moved by a vertex hook without shader.bounds - not frustum culled, and picked on the GPU`)
  }

  if (info.labels && info.labels.total) {
    const s = info.labels
    lines.push(`Labels: ${s.shown} shown, ${s.dimmed ? `${s.dimmed} dimmed (covered by labels or geometry), ` : ''}${s.overlapped} hidden by overlap, ${s.occluded} hidden behind geometry, ${s.offscreen} off screen${s.zoomedOut ? `, ${s.zoomedOut} waiting to be zoomed in to (minScale)` : ''}${s.gpu ? ` - ${s.gpu === s.total ? 'all' : s.gpu} drawn by the GPU` : ''}`)
    if (s.overlapped > s.shown * 3) warnings.push(`${s.overlapped} labels are hidden by overlap - give the important ones a higher priority, label fewer things, or use overlap: 'dim' or 'show'`)
    if (s.offscreen === s.total) warnings.push('every label is off screen - check their positions, or call view.frame()')
  }

  const t = info.text
  if (t) {
    lines.push(`GPU text: ${t.texts ? `${plural(t.texts, 'Text')}${t.waiting ? ` (${t.waiting} not drawn yet - waiting for a web font, or for the code that lays text out)` : ''}, ` : ''}glyph atlas ${plural(t.glyphs, 'glyph')} on ${plural(t.pages, 'page')}`)
    if (t.pages > 4) warnings.push(`the glyph atlas has ${t.pages} pages - Text draws from the first four; fewer fonts or characters keep it small`)
  }

  const ix = info.interaction
  if (ix.hover || ix.click || ix.tooltip || ix.highlight) {
    lines.push(`Interaction: ${[ix.hover && plural(ix.hover, 'hover handler'), ix.click && plural(ix.click, 'click handler'),
      ix.tooltip && 'tooltip', ix.highlight && 'hover highlight'].filter(Boolean).join(', ')}`)
  }
  if (ix.keyboard || ix.reducedMotion || ix.description) {
    lines.push(`Accessibility: ${[ix.keyboard && 'keyboard (arrow keys step through what can be hovered)', ix.reducedMotion && 'reduced motion',
      ix.description && `described as "${ix.description}"`].filter(Boolean).join(', ')}`)
  }

  if (info.width < 2 || info.height < 2) warnings.unshift(`the canvas is ${info.width} x ${info.height} - give it a size in the page (CSS width and height)`)
  if (info.contextLost) warnings.unshift('the WebGL context is lost - nothing draws until the browser restores it')
  if (bounds.isEmpty()) warnings.unshift('the scene has nothing to draw - add a Mesh, InstancedMesh, Points or Lines')
  else if (!frame.stats.drawn && frame.stats.culled) {
    warnings.unshift(`nothing is in view: ${plural(frame.stats.culled, 'object')} are outside the camera's view - call view.frame() to fit the camera to the scene`)
  }

  // render textures the frame shows: each drawn from its own camera before the frame
  /** @type {Set<any>} */
  const renderTextures = new Set()
  for (const { material } of items) for (const [, t] of material.allTextures) if (/** @type {any} */ (t).isRenderTexture) renderTextures.add(t)
  if (renderTextures.size) {
    const every = (/** @type {any} */ rt) => (rt.update === 'frame' ? 'each frame' : rt.update === 'manual' ? 'when asked (needsUpdate)' : `every ${rt.update} frames`)
    const kind = (/** @type {any} */ rt) => (rt.camera.isOrthographic ? 'orthographic' : 'perspective')
    lines.push(`Render textures: ${[...renderTextures].map((rt) => `${rt.width} x ${rt.height} from a ${kind(rt)} camera, drawn ${every(rt)}${rt.scene ? ' (its own scene)' : ''}`).join('; ')}`)
  }

  // the picture's effects, with their settings - and why one that is on might show nothing
  const fx = info.effects
  if (fx && (fx.bloom || fx.ambientOcclusion || fx.groundShadow || fx.fxaa)) {
    const settings = (/** @type {Record<string, number | null>} */ o, /** @type {Record<string, string>} */ auto = {}) =>
      Object.entries(o).filter(([k, v]) => v !== null || auto[k]).map(([k, v]) => `${k} ${v === null ? auto[k] : fmt(v)}`).join(', ')
    const solids = frame.solids.length, glass = frame.glassy?.length ?? 0
    lines.push(`Effects: ${[
      fx.bloom && `bloom (${settings(fx.bloom)})`,
      fx.ambientOcclusion && `ambient occlusion (${settings(fx.ambientOcclusion, { radius: 'auto' })})`,
      fx.groundShadow && `ground shadow under ${plural(solids, 'solid')}${glass ? ` and ${glass} glass` : ''} (${settings(fx.groundShadow, { height: 'auto', y: 'auto', size: 'auto' })})`,
      fx.fxaa && 'FXAA',
    ].filter(Boolean).join(', ')}`)
    if (fx.groundShadow && !solids && !glass) {
      warnings.push("groundShadow is on but nothing casts it - every mesh only receives shadows (receiveShadow on, castShadow off), or is see-through; set castShadow: true on what should cast")
    }
    const fromAllRound = frame.environment !== 'none' || frame.lights.some((l) => !l.group)
    if (fx.ambientOcclusion && !fromAllRound) {
      warnings.push("ambientOcclusion is on but there is no light from all round for it to dim - it leaves direct light alone; add a HemisphereLight or AmbientLight, or set scene.environment")
    }
  }

  // refining a still view, and the camera's depth of field - which only a refined picture shows
  const refine = info.refine
  const aperture = ortho ? 0 : cam.aperture ?? 0
  if (refine || aperture > 0) {
    lines.push(`Refine: ${refine ? `${refine.samples} samples a still view` : 'off'}${aperture > 0 ? `; depth of field, aperture ${fmt(aperture)}, focused ${fmt(cam.focus)} ahead${cam.focusDistance === null ? ' (the orbit pivot)' : ''}` : ''}`)
  }
  // the View's camera is typed with a lens so it can be set without a cast - on an orthographic
  // camera, which has none, that does nothing
  const lens = ortho ? ['fov', 'aperture', 'focusDistance'].filter((k) => k in cam) : []
  if (lens.length) warnings.push(`the camera is orthographic, so ${lens.join(' and ')} ${lens.length > 1 ? 'do' : 'does'} nothing - they're a perspective camera's; zoom it with 'height', or switch with view.camera = 'perspective'`)
  if (aperture > 0 && !refine) warnings.push("the camera has an aperture but refine is off - depth of field shows only in refined pictures; set view.refine = true, or export with view.toImage({ samples })")
  if (refine && !refine.supported) warnings.push("refine is on but this device can't draw to float targets - pictures aren't refined")
  else if (refine && info.renderMode === 'always') warnings.push("refine is on but renderMode is 'always' - the view is never still, so it never refines; use renderMode 'auto'")
  // glass with a dispersion but no thickness: a thin shell doesn't bend, so it doesn't split colours either
  const flatGlass = items.filter((i) => i.material.transmission > 0 && i.material.dispersion > 0 && !(i.material.thickness > 0)).length
  if (flatGlass) warnings.push(`${plural(flatGlass, 'glass object')} with dispersion but thickness 0 - a thin shell doesn't bend light, so it splits no colours; give it a thickness`)

  // debug drawing on: said, so a picture full of lines isn't a mystery
  if (info.debug) {
    const shown = Object.entries(info.debug).filter(([, v]) => v).map(([k, v]) => (v === true ? k : `${k} (${v})`))
    lines.push(`Debug drawing: ${shown.join(', ') || 'nothing'} - helpers aren't part of the scene, picked or counted above`)
  }
  lines.push(warnings.length ? `Warnings:\n${warnings.map((w) => `- ${w}`).join('\n')}` : 'No warnings.')
  return lines.join('\n')
}
