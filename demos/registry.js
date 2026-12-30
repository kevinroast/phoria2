// Every demo, in gallery order. `name` is the module in demos/ and the ?name= of demo.html. A
// `section` starts a new heading in the gallery. `orbit: false` marks demos without mouse orbiting -
// they drive the camera, or use the mouse for something else - so the page doesn't advertise it.
// `hint` replaces the line under the title that says how to use the mouse; '' shows none. A name may
// have spaces - the page shows it as written; its module, its ?name= and its thumbnail use slug(name).
// where the code lives - the demos link to their own source there
export const REPO = 'https://github.com/kevinroast/phoria2'

/** A demo's name as its module, its ?name= and its thumbnail have it: spaces as hyphens. @param {string} name */
export const slug = (name) => name.replaceAll(' ', '-')

export const DEMOS = [
  { section: 'Charts and diagrams', name: 'bars', title: 'a bar chart from a spec - axes, legend, value labels, animated updates' },
  { name: 'live ops', title: 'streaming ops metrics - latency, requests, errors, box plots and p99 candles, SLA rules, hours decimated', hint: 'Drag to orbit a tile · deploy or start an incident from the controls' },
  { name: 'dashboard', title: 'eight chart tiles, each its own view, idle until touched' },
  { name: 'chartlab', title: 'every chart mark, axis and legend option, a view each - live updates, stress test' },
  { name: 'scatter', title: 'a 3D scatter of points from a spec - legend, tooltips, flat projections, selection modes', hint: 'Drag a lasso round points to select · set drag mode to orbit the chart' },
  { name: 'surface', title: 'latency by hour and day as heat-coloured surface, tweens to new data' },
  { name: 'maths', title: 'beautiful function plots - surfaces, contours, gradients, parametric and polar curves, linear maps', hint: 'Drag to orbit any plot · the sliders change them live' },
  { name: 'science', title: 'maths at work - waves, fields, orbitals, antenna and microphone patterns, gradient descent', hint: 'Drag to orbit any plot · the sliders change them live' },
  { name: 'formula', title: 'a function as text - surfaces, parametric shapes and curves from formulas, chart as pure JSON', hint: 'Type a formula · a var name adds a slider · t is time' },
  { name: 'network', title: 'a service dependency map - force or tiered layout, flowing traffic, failures' },
  { name: 'topology', title: 'a network topology - status colours, hover to trace links, live traffic' },
  { name: 'graph', title: 'a memory graph of points and thousands of additive links - hover to light a neighbourhood' },
  { name: 'floorplan', title: 'a data hall floor plan - isometric or plan view, rack heat map, image export' },
  { name: 'data hall', title: 'thousands of racks, each named with a GPU label - Aligned GPU text on the floor' },
  { name: 'planner', title: 'office floor planner - drag furniture in, select, move and turn it with a handle, snapping, undo' },
  { name: 'warehouse', title: 'a distribution centre built from parts - up to 11,000 separate meshes, a dozen shared materials' },
  { name: 'city', title: 'a city as data - up to 40,000 instanced buildings coloured by use type' },
  
  { section: 'Features', name: 'hello', title: 'a minimal scene, with the whole program' },
  { name: 'scene-json', title: 'a scene as plain JSON - edit it, add to it, rebuild it, export it' },
  { name: 'custom element', title: 'the <phoria-view> tag - model scenes in plain HTML - with example markup', hint: 'Drag to orbit, zoom wheel · click a part of the truck' },
  { name: 'materials', title: 'a chart of roughness and metalness - simple objects in an HDR studio environment' },
  { name: 'advanced materials', title: 'glass, clearcoat, cloth sheen, reflectance, brushed metal, translucency and iridescence' },
  { name: 'stylised materials', title: 'matcaps and toon shading - stylised looks' },
  { name: 'lights', title: 'lights in two moods - sunset and neon - and a swinging lamp that carries its spot light' },
  { name: 'debug helpers', title: 'view.debug - lights, shadow cameras, bounds, normals, axis, stats readout', hint: 'Hover a shape for its box and normals · drag to orbit' },
  { name: 'colour', title: 'colour - HSL cylinder, RGB cube, light adding and filters multiplying, harmony swatches', hint: '' },
  { name: 'textures', title: 'photo textures with normal and ARM maps, a live canvas and a video texture, texture filtering' },
  { name: 'shader hooks', title: 'GLSL of your own inside the material shader - waving flag, rippling water, dissolve effects, hash, noise and fbm', hint: 'Click a piece to see its shader hooks · drag to orbit' },
  { name: 'shader hooks 2', title: 'more shader hook functions - edges, rotations, palette transforms and remapping, cellular-noise', hint: 'Click a piece to see its shader hooks · drag to orbit' },
  { name: 'render textures', title: 'live camera feeds - sweeping CCTV, overhead map and a robot camera, each a live RenderTexture' },
  { name: 'particles', title: 'particle emitters in three set pieces - a fountain, a brazier and falling snow' },
  { name: 'fog shadows', title: 'a harbour on a foggy night - lamps and a lighthouse beam casting shadows through mist' },
  { name: 'shadows', title: 'hard or soft shadows - sun, spot and point lights', hint: 'Drag to orbit · pick a light below' },
  { name: 'point lights', title: "jack-o'-lantern - candle inside casting shadows, light escaping through the carved face, bloom" }, 
  { name: 'small lights', title: 'a courtyard of drifting lanterns - dozens of small point lights, lighting only a small range' },
  { name: 'reflections', title: 'a gallery with real-time scene reflection probe' },
  { name: 'area lights', title: 'an area light in a photo studio - softbox light, glossy reflections, soft shadows, bloom' },
  { name: 'glass', title: 'glass items - refraction, caustics, tinted glass, coloured shadows, prism and a gem example' },
  { name: 'water', title: 'swimming pool - caustics, the sun light bent by the waves' },
  { name: 'prism', title: 'prism - a beam of white light split into a rainbow - caustics with dispersion' },
  { name: 'vase', title: 'glass vase of flowers - glTF thickness map, thin glass and a solid part, shadow and caustics' },
  { name: 'viewer', title: 'glTF viewer - material maps, models types (Draco, meshopt, KTX2), glass, HDR, shadows, animation' },
  { name: 'model files', title: 'STL, 3MF, OBJ and PLY files supported - including point clouds - drop in your own!', hint: 'Drop a model file on the page · drag to orbit' },
  { name: 'captured', title: 'Gaussian splats - a photographed scene, AI trained into millions of shaded ellipses', hint: 'Drag to orbit · click a hotspot · space starts or stops the turntable' },
  { name: 'viewer passes', title: 'product viewer passes - ambient occlusion, soft ground shadows, FXAA' },
  { name: 'models', title: 'hand-made models from raw points and polygons - drawn solid, as edges and as points' },
  
  { section: 'Showcase', name: 'guided tour', title: 'a guided tour of a data centre - cards pinned beside each stop, clickable pins, followable inspection robot', hint: 'Next and Back, the arrow keys or a numbered pin · drag to look around' },
  { name: 'solar', title: 'a solar system - nested orbits, planets painted in code, click to follow a planet' },
  { name: 'artemis', title: 'an animated infographic of Artemis IV - the Blue Moon lander mission, step by step timeline' },
  { name: 'cpu', title: 'a processor going into its socket - exploded layers, glowing traces and bloom' },
  { name: 'cells', title: 'an animal and a plant cell, cut open - a labelled science poster, hover a part to light it' },
  { name: 'skull', title: 'human skull as an anatomy plate - bones coloured and named in Latin, click to explode view' },
  { name: 'cad', title: 'a pillow-block bearing as an engineering drawing - four views, dimensions, exploded parts', hint: '' },
  { name: 'schematic', title: 'a pistol as an exploded parts poster - numbered parts and legend, explode and assemble', hint: 'Explode or Assemble · hover a part or the legend' },
  { name: 'periodic table', title: 'the 118 elements - bars by category and atom animation on click', hint: 'Hover an element · click for its atom · zoom in for names' },
  { name: 'volcano', title: 'a volcano erupting, cut away to show the magma inside - callouts with leader lines' },
  { name: 'engine', title: 'an inline four engine, cut away - pistons, valves and crank running inside' },
  { name: 'carbide', title: 'Carbide, the Robot Wars champion 2017 - a double wedge on yellow wheels, steel bar weapon' },
  { name: 'galaxy', title: 'a spiral galaxy - 200,000 additive stars, old and young, round a glowing core' },
  { name: 'fireworks', title: 'fireworks over a city across the water - rockets with physics, four burst shapes, reflections' },
  { name: 'explosion', title: 'a fuel tank blown up - fuel cloud first, then the flame front, a rising fireball, soot and a blast wave', hint: 'Detonate or space · drag to orbit' },
  { name: 'paint', title: 'a paint cannon - spray the wall! paint splats and drips on the canvas texture', hint: 'Drag on the wall to spray · drag floor to orbit' },
  { name: 'watch', title: 'a mechanical watch - ticking gear train and balance, grained metals, glass crystal', hint: 'Drag to orbit, zoom wheel · pause it and the picture refines' },
  { name: 'tumbler', title: 'whisky tumbler - glass over glass, liquid and ice on classic checkerboard, softbox highlights, glass shadow' },
  { name: 'gears', title: 'drawing with gears - roll a toothed wheel round a ring and the pen draws a pattern', orbit: false, hint: 'Drag round the ring to draw · tap a hole to move the pen' },

  { section: 'Integrations', name: 'physics', title: 'a brick tower - integrated with Rapier a WebAssembly physics engine', hint: 'Click to fire a ball, or a bomb · hover a brick' },
  { name: 'cloth', title: 'a tablecloth draped and blown - integrated with Rapier soft bodies', hint: 'Drag the cloth to lift it · drag what is on the table' },
  { name: 'csg', title: 'a carved metal block - integrated with Manifold a WebAssembly solid modelling library', hint: 'Drag a cutter over the block' },
  { name: 'path finding', title: 'meeple in an office - integrated with recast-navigation a WebAssembly pathfinding library', hint: 'Tap a meeple, then the floor location · drag a filing cabinet' },

  // tests of the API on bigger tasks go here with hidden: true - reachable by name
  // (demo.html?name=...), not listed in the gallery
]
