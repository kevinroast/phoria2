# phoria2

Small, friendly 3D for the web. A WebGL 2 renderer with PBR materials, shadows, instancing, points,
lines, labels, picking, glTF models and particles, behind an API small enough to learn in an
afternoon - aimed at business apps: charts, labelled scenes, diagrams, dashboards, floor plans and
product viewers. The [demo gallery](https://kevs3d.co.uk/phoria2/).

- **Small**: about 90 KB gzipped for a lit, interactive scene. Charts, particles, glTF, motion and
  editing are separate imports, and the heavier parts - shadows, HDR environments, area lights,
  glass and advanced materials, labels, bloom, GPU picking - load only when a scene uses them.
- **Interaction built in**: tooltips, hover highlights, click and drag handlers, and HTML labels
  that hide when they overlap or go behind something - each an option or a line of code, not a
  layer to build.
- **Idle when nothing changes**: a view draws only when something in it changed, so a dashboard of
  many views only updates when needed.
- **Any number of views on a page**: browsers allow about 16 WebGL contexts per page, so most
  libraries need one big canvas and scissoring for a dashboard of tiles. phoria2 gives the first four
  views their own context and draws the rest with one shared context, each still an ordinary canvas
  in your layout. The chart lab demo runs over 100 live chart views.
- **Tells you what to write**: every option is checked, and a mistake throws an error that names
  the fix - pass `colour` and you get `Material: use 'color'`. Written to be easy for coding
  agents too.
- **Small shader hooks, not full shaders**: a line or two of GLSL in `material.shader` waves a flag,
  dissolves a part or pulses a line, and lighting, shadows, picking and outlines keep working - the
  hook runs inside phoria2's own shader. A hook that doesn't compile says which of its lines is wrong.
- **Product viewer polish as options**: `ambientOcclusion` shades the creases, `groundShadow` sets
  a soft shadow under the model with no light needed, and `fxaa` smooths edges - each one option,
  loaded only when turned on.
- **Studio quality if you need it**: glass that refracts, dispersion, coloured shadows and caustics; clearcoat,
  sheen, iridescence, brushed metal and translucency; rect-area lights with soft, contact-hardening
  shadows; HDR environments, bloom and fog. `refine: true` keeps drawing while nothing moves to
  increase quality further and allow depth of field.
- **Real-world glTF**: models load as exporters and optimisers write them - Draco and meshopt
  geometry, KTX2 textures transcoded to the GPU's own compressed formats, WebP and AVIF, and instanced
  meshes - with their materials (their KHR_materials extensions' textures too), variants, skins, morph targets and animations. The decoders load only for the files that
  need them.
- **Gaussian splats**: captures of real things and places - .ply, .splat, .spz and .sog files - drawn
  in the scene beside meshes, charts and labels. Their code loads only when a scene has one.
- **Render textures**: a `RenderTexture` is what a camera sees, as any material's texture - live
  camera feeds on monitors, a minimap, a second view beside a product.
- **Accessible**: `keyboard: true` lets users step through bars, points and parts with the
  arrow keys while a screen reader says what each one is; motion follows the system's
  reduced-motion setting.
- **Integrates well**: physics, solid modelling and path finding can be added using libraries best
  for them - the gallery shows phoria2 rendering with Rapier, Manifold and recast-navigation.
- **No runtime dependencies.** ES modules, with TypeScript types.

**New to phoria2?** The [getting started tutorial](https://kevs3d.co.uk/phoria2/tutorial.html)
builds a first 3D scene and then a live dashboard of 3D charts, step by step - each step running
beside its code, ready to copy as one HTML file.

**Using a coding agent?** Point it at [llms-full.txt](https://kevs3d.co.uk/phoria2/llms-full.txt) - the whole API
in one page ([llms.txt](https://kevs3d.co.uk/phoria2/llms.txt) is the short index). Both ship in the
package too, at `node_modules/phoria2/llms-full.txt`.

**Claude Code**: install the phoria2 plugin, and Claude reaches for phoria2 when asked for 3D charts,
diagrams, explainers or dashboards - with the reference to hand and a check that loads the page in
Chrome and reports what's wrong:

```text
/plugin marketplace add kevinroast/phoria2
/plugin install phoria2@phoria2
```

The skill inside it ([claude-plugin/skills/phoria2](claude-plugin/skills/phoria2)) follows the Agent
Skills standard, so other agents that read skills can use the folder as it is.

## Install

```sh
npm install phoria2
```

Or straight from a CDN, with no build step (the latest version):

```html
<script type="module">
  import { View, Mesh, box } from 'https://cdn.jsdelivr.net/npm/phoria2/+esm'
</script>
```

To use more than the core - charts, particles, glTF, model files, motion or editing - map each import to the package's own
files, so they share one copy of the core (the CDN's ready-made `+esm` builds each bundle their
own). Pin the version so a new release can't change your page:

```html
<script type="importmap">
{
  "imports": {
    "phoria2": "https://cdn.jsdelivr.net/npm/phoria2@1.15.0/dist/phoria2.js",
    "phoria2/charts": "https://cdn.jsdelivr.net/npm/phoria2@1.15.0/dist/charts.js",
    "phoria2/particles": "https://cdn.jsdelivr.net/npm/phoria2@1.15.0/dist/particles.js",
    "phoria2/gltf": "https://cdn.jsdelivr.net/npm/phoria2@1.15.0/dist/gltf.js",
    "phoria2/models": "https://cdn.jsdelivr.net/npm/phoria2@1.15.0/dist/models.js",
    "phoria2/splat": "https://cdn.jsdelivr.net/npm/phoria2@1.15.0/dist/splat.js",
    "phoria2/motion": "https://cdn.jsdelivr.net/npm/phoria2@1.15.0/dist/motion.js",
    "phoria2/edit": "https://cdn.jsdelivr.net/npm/phoria2@1.15.0/dist/edit.js"
  }
}
</script>
<script type="module">
  import { View } from 'phoria2'
  import { chart } from 'phoria2/charts'
</script>
```

## A first scene

```html
<canvas id="c" style="width: 100%; height: 100vh; display: block"></canvas>
<script type="module" src="./main.js"></script>
```

```js
import { View, Mesh, box, DirectionalLight } from 'phoria2'

const view = new View({ canvas: '#c', orbit: true, background: '#1c1c20' })
const cube = view.scene.add(new Mesh({ geometry: box(2), material: { color: 'orange' } }))
view.scene.add(new DirectionalLight({ direction: [-1, -2, -1] }))
view.start((dt) => cube.rotateY(0.6 * dt))
```

The canvas takes its size from CSS; the view matches its drawing buffer to it and follows resizes.
The camera starts fitted to the scene, and `orbit: true` lets the user turn, pan and zoom it. The
[tutorial](https://kevs3d.co.uk/phoria2/tutorial.html) takes it on from here: materials, shadows,
labels, hover and click.

## Interaction

```js
const view = new View({ canvas: '#c', orbit: true, highlight: '#ffffff',
  tooltip: (hit) => ({ title: hit.datum.name, rows: { Sales: hit.datum.sales } }) })
view.on('click', (hit) => hit && select(hit.datum))             // hit is null for empty space
chair.onDrag = (drag) => drag.point && chair.position.copy(drag.point)
```

A hit carries the node, the instance and its row of `data`, so a chart of 10,000 bars is one mesh
with one handler. Labels are HTML, styled with your CSS - text, or an element of your own (KaTeX
maths, an icon, a badge) - or drawn by the GPU from the same CSS (`render: 'gpu'`), for thousands of
them. `Text` puts text in the world itself: on a floor, a wall, or facing the camera.

## Charts

```js
import { View } from 'phoria2'
import { chart } from 'phoria2/charts'

const view = new View({ canvas: '#c', orbit: true })
view.scene.add(chart({
  mark: 'bar',
  data: rows,                         // [{ month: 'Jan', region: 'North', sales: 41 }, ...]
  x: 'month', z: 'region', y: 'sales',
  color: 'region',
  tooltip: true,
}))
```

Marks: `bar`, `point`, `line`, `area`, `surface`, `curve`, `vector`, `network`, `candle` and `box`, with axes, legends,
labels, tooltips and animated updates (`chart.update(newRows)`). A JSON schema for specs ships as
`phoria2/charts/schema.json`.

Live data streams in with `chart.append(rows, { window: { time: 60_000 } })`: lines scroll and
their axes move with them, long series are decimated so hours of points stay smooth, and `rules`
mark an SLA, a target band or a deploy:

```js
const latency = view.scene.add(chart({ mark: 'line', data: rows, x: 'time', y: 'ms', color: 'percentile', rules: [{ y: 300, label: 'SLA' }] }))
latency.append(newRows, { window: 120 })   // keeps the last 120 rows of each series
```

Or plot a function - surfaces, parametric shapes, curves, vector fields, areas and Riemann sums, in
cartesian, polar, cylindrical or spherical coordinates - with parameters that tween as they change:

```js
const plot = chart({ mark: 'surface', fn: (x, z, { a }) => Math.sin(a * x) * Math.cos(z), x: [-3, 3], z: [-3, 3], params: { a: 1 } })
plot.update({ params: { a: 2 } })
```

`x2` and `y2` give histograms and bands; data measured by angle draws antenna and microphone
patterns; `scheme: 'hue'` colours a phase round the colour wheel.

## Models

```js
import { loadGLTF } from 'phoria2/gltf'

const model = await loadGLTF('models/chair.glb')   // .glb or .gltf
view.scene.add(model)
view.frame(model)
model.play()                                        // its first animation
model.variant = 'Peacock Velvet'                    // one of model.variants - its colourways
```

Characters and blend shapes animate as they were made - skinned meshes follow their joints, morph
targets mix by weight (`mesh.morphs = { smile: 0.7 }`) - and `model.play('Run', { fade: 0.3 })` crossfades
from one clip to the next.

Compressed files - Draco, meshopt, KTX2, WebP, instanced meshes - load the same way.

STL, 3MF, OBJ and PLY files - from 3D printers, CAD, scanners and older tools - load through
`phoria2/models`, turned the scene's way up, in the file's own units:

```js
import { loadModel } from 'phoria2/models'

const part = await loadModel('bracket.stl')         // or .3mf, .obj (with its .mtl), .ply, .glb
view.scene.add(part)
view.frame(part)
```

Gaussian splat captures - real things and places, photographed and trained into a cloud of soft
coloured blobs - load through `phoria2/splat` and sit in the scene beside everything else, with
picking, clipping and the shine that moves as they turn:

```js
import { loadSplats } from 'phoria2/splat'

const shoe = await loadSplats('shoe.spz')           // or .ply, .splat, .sog
view.scene.add(shoe)
view.frame(shoe)
```

## As an HTML tag

No script of your own: load `phoria2/element` once (here the latest version; pin it as above for a
page that must not change), and `<phoria-view>` shows a model, a chart or a scene. Attributes are
View options, kebab-cased.

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/phoria2/dist/element.js"></script>

<phoria-view src="models/chair.glb" environment="studio" orbit auto-rotate ground-shadow></phoria-view>

<phoria-view orbit>
  <script type="application/json">
    { "type": "chart", "mark": "bar", "data": [{ "m": "Jan", "v": 3 }, { "m": "Feb", "v": 5 }], "x": "m", "y": "v" }
  </script>
</phoria-view>
```

`autoplay` and `variant` pick a model's animation and colourway. `el.view` is the View for anything
else; `pick`, `hover`, `load` and `error` are events, and attributes change it live.

## With other libraries

phoria2 draws; a library built for the job does the rest. Physics engines hand back positions and
`{ x, y, z, w }` rotations, which instances take as they are:

```js
// each frame: Rapier moves the bricks, phoria2 draws them - one mesh, one draw call
world.step()
bodies.forEach((body, i) => bricks.setInstance(i, { position: body.translation(), quaternion: body.rotation() }))
```

The gallery's Integrations section has four, each with its source: a brick tower knocked down with
[Rapier](https://rapier.rs), a tablecloth simulated by Rapier's soft bodies, a block cut and joined with
[Manifold](https://github.com/elalish/manifold), and people finding their way round an office with
[recast-navigation](https://github.com/isaac-mason/recast-navigation-js).

## Accessibility

```js
const view = new View({ canvas: '#c', keyboard: true })
```

The canvas joins the page's tab order. The arrow keys step through whatever can be hovered or
clicked - each bar, point, link or part - showing its highlight and tooltip, and Enter clicks it. A
screen reader hears each one ("North, Sales: 26. 1 of 48") and a description of the view, which
charts write for themselves. Glides, auto-rotation and chart transitions follow the system's
reduced-motion setting (`reducedMotion` to choose).

## With React

React owns the canvas; phoria2 draws on it. Make the view once, dispose of it on unmount, and
change the scene in place when props change:

```jsx
import { useEffect, useRef } from 'react'
import { View, Mesh, box } from 'phoria2'

export function SpinningBox({ color }) {
  const canvas = useRef(null)
  const mesh = useRef(null)

  useEffect(() => {
    const view = new View({ canvas: canvas.current, orbit: true })
    mesh.current = view.scene.add(new Mesh({ geometry: box(2) }))
    view.start((dt) => mesh.current.rotateY(0.6 * dt))
    return () => view.dispose()
  }, [])

  useEffect(() => {
    mesh.current.material.color.set(color)
  }, [color])

  return <canvas ref={canvas} style={{ width: '100%', height: 320 }} />
}
```

A full example, with a chart that follows its data, is in
[`examples/react`](https://github.com/kevinroast/phoria2/tree/main/examples/react).

## What's in the package

| Import | |
|---|---|
| `phoria2` | the view, scene graph, cameras, lights, materials, geometry, curves, textures, picking, labels, glass and advanced materials, area lights, bloom, ambient occlusion, ground shadows, FXAA, `refine`, render textures, `create()` from JSON |
| `phoria2/charts` | `chart()` - charts from a spec of mark, data and channels, or of a function in cartesian or curved coordinates, and the scales they use |
| `phoria2/particles` | `Emitter` and `Body` |
| `phoria2/gltf` | `loadGLTF()` - glTF 2.0 models with their materials, material variants, skins, morph targets and animations, compressed ones too (Draco, meshopt, KTX2, WebP, instancing) |
| `phoria2/models` | `loadModel()` - STL, 3MF, OBJ with its MTL, and PLY meshes and point clouds - and glTF and splat captures - through one call, or `parseModel()` for a dropped file's bytes |
| `phoria2/splat` | `loadSplats()` - Gaussian splat captures from .ply, .splat, .spz and .sog files as a `Splats` node, with view-dependent colour, a splat budget, clipping and picking |
| `phoria2/motion` | `Timeline` - named steps played in order, `follow()` along a curve, `reveal()` a path as it's travelled - for explainers and guided tours |
| `phoria2/edit` | `TransformHandle` - a move and turn handle with grid and angle snapping - and `History` for undo, for planners and layout editors |
| `phoria2/element` | `<phoria-view>` - a model (any format above), chart or scene as an HTML tag, its attributes View options; importing it defines the tag |
| `phoria2/schema.json`, `phoria2/charts/schema.json` | JSON Schemas for scene descriptions (`create()`) and chart specs |

## Versioning

phoria2 follows [semver](https://semver.org) from 1.0: no 1.x release breaks code written against
what is documented.

- **Covered:** what the entry points above export, as the [reference](https://kevs3d.co.uk/phoria2/llms-full.txt) and the
  published types describe it - names, options and their defaults, and what they do. The formats
  `create()` reads and `toJSON()` writes, and chart specs, as their JSON Schemas describe them. The
  conventions: +Y up, metres, radians, sRGB colour in, and light intensities - a scene keeps its
  colours and its brightness from one 1.x release to the next.
- **Not covered:** exact pixels, since drawing can get better (smoother edges, softer shadows); the
  wording of errors and warnings (catch `PhoriaError`, not its message); modules imported from
  `phoria2/src/...` directly, members left out of the types, and the shape of
  `NullRenderer.lastFrame`; the demos.
- **Minor releases add:** options, methods, node types, chart marks. A new option's default keeps
  what happened before.
- **Nothing is removed or renamed in 1.x.** What 2.0 will drop is deprecated first: a 1.x release
  keeps it working and warns once in the console, saying exactly what to write instead.

## Browsers

Any browser with WebGL 2: current Chrome, Edge, Firefox and Safari (desktop and iOS 15+).

## Examples

The [getting started tutorial](https://kevs3d.co.uk/phoria2/tutorial.html) walks through a first
scene and a chart dashboard. The [demo gallery](https://kevs3d.co.uk/phoria2/) has charts and
diagrams, a demo for each feature, showcase scenes and integrations with other libraries; its
source, and the tutorial's, is in [`demos/`](https://github.com/kevinroast/phoria2/tree/main/demos).

## Licence

MIT - see [LICENSE](LICENSE). phoria2 is a rewrite of phoria, a 2013 library that drew 3D on the
canvas 2D context.
