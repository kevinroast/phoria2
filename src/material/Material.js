import { Color } from '../value/Color.js'
import { checkNumber, checkOneOf, checkOptions, describe, fail, warnOnce } from '../validate.js'
import { Texture } from './Texture.js'
import { MAP_SLOTS } from './maps.js'

/** @import { ColorInput } from '../types.js' */
/** @import { TextureOptions } from './Texture.js' */

/** A map: a Texture, its options, or just a url. @typedef {Texture | TextureOptions | string} MapInput */

/**
 * A shader uniform's value: a number (float), two to four numbers (vec2-vec4), a colour - a colour
 * string or Color, sent linear as the shader works (vec3) - or a Texture (sampler2D).
 * @typedef {number | number[] | ColorInput | Texture} ShaderUniform
 */

/**
 * Small pieces of GLSL run inside phoria2's own shader, so lighting, shadows, fog, clipping,
 * picking and outlines keep working. Every hook can read `uTime` (the View's clock, in seconds)
 * and the uniforms given. It can call these, where p is a vec2 or vec3 and every result is 0-1:
 * `hash(x)` (the same on every GPU for the same bits), `vnoise(p)` (value noise), `snoise(p)` (simplex
 * noise; `snoised(p)` with its gradient), `vfbm(p)` / `sfbm(p)` / `sfbmd(p)` (octaves of either, five
 * unless given: `sfbm(p, 8)`) and `voronoi(p)` (cellular noise: vec3 of the nearest and second nearest
 * distances and a random 0-1 for the nearest cell). It can also call `srgb(c)` (a colour as picked,
 * converted to linear), `hsv2rgb`, `palette` (cosine palettes, linear),
 * `fresnel(normal, position, power)` (rim light - `cameraPosition` is there too),
 * `rotate2(a)` / `rotate3(axis, a)` matrices, `remap` and `saturate`.
 * @typedef {object} ShaderHooks
 * @property {string} [vertex] runs on each vertex before it is placed: change `local` (vec3, the
 *   geometry's own space) - and for meshes `n`, its normal; reads `uv` (meshes), `index` (the
 *   instance, point or segment), `size` (points: change it too) and `along` (lines: 0 at a
 *   segment's start, 1 at its end)
 * @property {string} [fragment] runs on each pixel before lighting: change `base` (vec4: linear
 *   colour and alpha) and, on meshes, `emissive` and `normal` (the shading normal, world space - bend it for
 *   relief lit per pixel); `discard` cuts the pixel away - shadows and
 *   picking too. Reads `vUv`, `vWorldPosition`, `vNormal` (meshes), `pointUv` and `index`
 *   (points), `distance` along the line and `index` the segment (lines)
 * @property {string} [lit] runs after lighting: change `color` (vec3, linear) and `base.a` - glows,
 *   scanlines and fades the light doesn't touch
 * @property {Record<string, ShaderUniform>} [uniforms] values the hooks read, by name; change them on
 *   `material.shader.uniforms` and the View redraws
 * @property {number} [bounds] how far, in world units, the vertex hook can move a vertex: bounds are
 *   padded by it for culling, framing and shadows. Without it a vertex hook turns frustum culling off
 */

/**
 * @typedef {object} MaterialOptions
 * @property {string} [name]
 * @property {ColorInput} [color] base colour (default white)
 * @property {MapInput | null} [map] colour texture
 * @property {number} [opacity] 0-1; below 1 renders in the transparent pass (default 1)
 * @property {boolean} [transparent] blend at any opacity - for maps with soft alpha edges (default: opacity below 1)
 * @property {number} [alphaTest] 0-1: drop pixels whose alpha is below it - cut-outs such as leaves (default 0)
 * @property {number} [roughness] 0 = mirror, 1 = matte (default 0.5)
 * @property {number} [metalness] 0-1 (default 0)
 * @property {MapInput | null} [roughnessMap] multiplies roughness by its green channel (glTF)
 * @property {MapInput | null} [metalnessMap] multiplies metalness by its blue channel (glTF)
 * @property {MapInput | null} [normalMap] tangent-space normals, +Y up (glTF/OpenGL convention)
 * @property {number} [normalScale] strength of the normal map (default 1)
 * @property {MapInput | null} [bumpMap] heights in its red channel, shown as bumps - for height textures and ones
 *   drawn in code, with no need to make a normal map
 * @property {number} [bumpScale] how high a height of 1 stands, in the mesh's own units (default 1)
 * @property {number} [triplanar] project the maps onto the mesh from its three axes instead of using UVs -
 *   for scans and CAD models, which have none. The number is how many times a map repeats per unit of the
 *   mesh's own space; the maps stay on the mesh as it moves. 0 (the default) uses the UVs
 * @property {MapInput | null} [aoMap] ambient occlusion in its red channel; darkens environment and ambient light
 * @property {number} [aoMapIntensity] 0-1 (default 1)
 * @property {MapInput | null} [emissiveMap] multiplies the emissive colour
 * @property {MapInput | null} [lightMap] light baked into a texture, added as light from all round - usually on
 *   the second UV set (uvSet: 1)
 * @property {number} [lightMapIntensity] (default 1)
 * @property {number} [environmentIntensity] this material's share of the environment's light and reflections:
 *   lower for a matte floor in a shiny showroom, higher to make one thing catch the light (default 1)
 * @property {ColorInput} [emissive] glow colour (default black)
 * @property {number} [emissiveIntensity] (default 1)
 * @property {number} [transmission] 0-1: how much light passes through, as through glass (default 0). Unlike
 *   opacity, which fades the whole surface, glass keeps its reflections, and shows less of what is behind it
 *   towards its edges. Its colour tints what shows through, as coloured glass does
 * @property {MapInput | null} [transmissionMap] how much passes through across the surface, in its red channel,
 *   scaling `transmission` - glass panes in their lead, a window in its frame
 * @property {number} [thickness] how thick glass is, in its own units - what is behind it is bent by its ior over
 *   this distance, as through a solid lens or a bottle's wall; 0 is a thin shell, which doesn't bend it (default 0)
 * @property {MapInput | null} [thicknessMap] glass's thickness across the surface, in its green channel, scaling
 *   `thickness` - a vase's thin walls and thick foot, as glTF's KHR_materials_volume has it
 * @property {boolean} [thinWalled] glass as a wall `thickness` thick - a window, a bottle's or a glass's side, a
 *   lamp's shade - not a solid piece: what is behind shifts a little, as through a pane, rather than bending
 *   as through a lens, and its body tints deeper where the wall is seen edge-on (default false)
 * @property {ColorInput} [attenuationColor] the colour glass's body turns light that has come through attenuationDistance
 *   of it - deeper the thicker it is, as tinted bottle glass or a coloured liquid (default white)
 * @property {number} [attenuationDistance] how far light goes through glass's body to come out attenuationColor, in its
 *   own units, as thickness is (default Infinity: the body doesn't tint)
 * @property {number} [dispersion] how much glass with a thickness splits light into its colours - rainbow fringes
 *   where it bends what is behind it: 20 over the glass's Abbe number, so 0.3-0.5 for crown glass, about 1 for
 *   flint glass, 2 or more for a showy prism (default 0)
 * @property {number} [clearcoat] 0-1: a clear glossy layer over the surface - car paint, lacquer, varnish (default 0)
 * @property {number} [clearcoatRoughness] 0-1: how glossy the coat is, 0 a mirror (default 0)
 * @property {MapInput | null} [clearcoatMap] the coat across the surface, in its red channel, scaling `clearcoat` -
 *   lacquered panels, bare trim
 * @property {MapInput | null} [clearcoatRoughnessMap] the coat's roughness across the surface, in its green channel,
 *   scaling `clearcoatRoughness`
 * @property {MapInput | null} [clearcoatNormalMap] the coat's own normal map (tangent space, +Y up) - an orange-peel
 *   coat over a smooth base, or a smooth coat over a textured one
 * @property {number} [clearcoatNormalScale] strength of the coat's normal map (default 1)
 * @property {number} [sheen] 0-1: the soft bright rim of cloth at grazing angles - velvet, felt, upholstery (default 0)
 * @property {ColorInput} [sheenColor] the sheen's colour (default white)
 * @property {number} [sheenRoughness] 0-1: a thin bright rim at 0, a broad soft glow at 1 (default 0.5)
 * @property {MapInput | null} [sheenColorMap] the sheen's colour across the surface, multiplying `sheenColor` - a
 *   fabric's woven pattern
 * @property {MapInput | null} [sheenRoughnessMap] the sheen's roughness across the surface, in its alpha channel,
 *   scaling `sheenRoughness`
 * @property {number} [iridescence] 0-1: a thin film over the surface whose colours shift with the angle it is seen
 *   at - soap bubbles, oil on water, beetle shells, anodised metal, dichroic glass (default 0)
 * @property {number} [iridescenceIor] the film's index of refraction, 1 or more: soap 1.33 (default 1.3)
 * @property {number} [iridescenceThickness] the film's thickness in nanometres - about 200-800 shows colours, thinner
 *   fades to clear; with a thickness map, the thickest (default 400)
 * @property {number} [iridescenceThicknessMin] with a thickness map, the thinnest, where the map is 0 (default 100)
 * @property {MapInput | null} [iridescenceMap] where the film is, in its red channel, scaling `iridescence`
 * @property {MapInput | null} [iridescenceThicknessMap] the film's thickness across the surface in its green channel,
 *   from iridescenceThicknessMin at 0 to iridescenceThickness at 1 - the swirling bands of a soap bubble
 * @property {number} [ior] index of refraction, 1 or more: how strongly a non-metal reflects - water 1.33, glass and
 *   plastic 1.5 (the default), diamond 2.4
 * @property {number} [specularIntensity] 0-1: scales a non-metal's reflections, 0 for none - chalk, clay (default 1)
 * @property {ColorInput} [specularColor] tints a non-metal's reflections face on (default white)
 * @property {MapInput | null} [specularIntensityMap] a non-metal's reflections across the surface, in its alpha
 *   channel, scaling `specularIntensity` - dull patches on a glossy surface
 * @property {MapInput | null} [specularColorMap] the tint of a non-metal's reflections across the surface,
 *   multiplying `specularColor`
 * @property {number} [anisotropy] 0-1: brushed metal - highlights drawn out along the brushing, which runs along
 *   the UVs' u (around the mesh where it has no UVs) (default 0)
 * @property {number} [anisotropyRotation] turns the brushing from the UVs' u, in radians (default 0)
 * @property {MapInput | null} [anisotropyMap] the brushing across the surface: its direction in the red and green
 *   channels (a direction along the UVs, 0-1 for -1-1, before anisotropyRotation turns it) and its strength in
 *   blue, scaling `anisotropy` - a spun disc's circles, as glTF's KHR_materials_anisotropy has it
 * @property {number} [translucency] 0-1: light through thin surfaces, lighting them from behind - leaves, paper,
 *   lampshades, curtains (default 0)
 * @property {ColorInput} [translucencyColor] tints the light that comes through (default white)
 * @property {MapInput | null} [translucencyMap] how much comes through across the surface, in its alpha channel,
 *   scaling `translucency` - a leaf's thin parts and its veins
 * @property {MapInput | null} [translucencyColorMap] the colour of what comes through across the surface,
 *   multiplying `translucencyColor`
 * @property {MapInput | null} [matcap] a picture of a lit sphere that gives the whole look - clay, wax, chrome,
 *   a painted ball - picked by which way the surface faces the camera. Lights, shadows and the environment are
 *   ignored; the colour and colour map multiply it
 * @property {number} [toon] cartoon shading in this many flat tones (2 or more) with a hard-edged highlight;
 *   0 (the default) is smooth
 * @property {boolean} [unlit] flat colour that ignores lights (default false)
 * @property {boolean} [flatShading] faceted look from face normals (default false)
 * @property {boolean} [doubleSided] draw back faces too (default false)
 * @property {boolean} [vertexColors] multiply by the geometry's colors (default false)
 * @property {boolean} [fog] fade into the scene's fog with distance (default true) - false for a sky or a far backdrop
 * @property {'normal' | 'additive' | 'multiply'} [blending] how it combines with what is behind it: 'additive' adds
 *   light (glows, sparks), 'multiply' darkens it as a filter does - cyan over magenta is blue (default 'normal')
 * @property {boolean} [depthWrite] (default true)
 * @property {boolean} [depthTest] (default true)
 * @property {number} [size] Points: diameter in the node's own units - scaled as the node and its parents
 *   are - or pixels when sizeAttenuation is off (default 1)
 * @property {boolean} [sizeAttenuation] Points: sized in the world, so smaller with distance (default true)
 * @property {ShaderHooks | null} [shader] GLSL of your own, run at fixed points in the shader - waves,
 *   dissolves, glows (default none)
 * @property {number} [width] Lines: width in pixels (default 1)
 * @property {number} [dash] Lines: dashed, with dashes this long in the model's units; 0 is solid (default 0)
 * @property {number} [gap] Lines: the gaps between dashes; 0 is as long as the dashes (default 0)
 * @property {number} [dashOffset] Lines: moves the dashes along the lines - animate it for flow (default 0)
 */

// the map slots, in the order of maps.js. The matcap is last because the first map's repeat and offset
// apply to every map, and a matcap has none
/** @type {string[]} */
const MAPS = MAP_SLOTS.map((m) => m.slot)
// data maps hold numbers, not colours
/** @type {Set<string>} */
const LINEAR_MAPS = new Set(MAP_SLOTS.filter((m) => m.linear).map((m) => m.slot))
/** Textures in a colour slot somewhere, and those a data slot switched to linear: a texture is one GL texture, in one colour space. */
const AS_COLOUR = new WeakSet(), SWITCHED = new WeakSet()
const FLAGS = ['unlit', 'flatShading', 'doubleSided', 'vertexColors', 'depthWrite', 'depthTest', 'sizeAttenuation', 'transparent', 'fog', 'thinWalled']
const NUMBERS = { opacity: [0, 1], roughness: [0, 1], metalness: [0, 1], emissiveIntensity: [0, Infinity], size: [0, Infinity], width: [0, Infinity],
  alphaTest: [0, 1], normalScale: [-Infinity, Infinity], aoMapIntensity: [0, 1], triplanar: [0, Infinity], bumpScale: [-Infinity, Infinity],
  transmission: [0, 1], thickness: [0, Infinity], attenuationDistance: [0, Infinity], dispersion: [0, Infinity], clearcoat: [0, 1], clearcoatRoughness: [0, 1], clearcoatNormalScale: [-Infinity, Infinity], sheen: [0, 1], sheenRoughness: [0, 1], ior: [1, Infinity],
  iridescence: [0, 1], iridescenceIor: [1, Infinity], iridescenceThickness: [0, Infinity], iridescenceThicknessMin: [0, Infinity],
  specularIntensity: [0, 1], anisotropy: [0, 1], anisotropyRotation: [-Infinity, Infinity], translucency: [0, 1], toon: [0, 16],
  lightMapIntensity: [0, Infinity], environmentIntensity: [0, Infinity], dash: [0, Infinity], gap: [0, Infinity],
  dashOffset: [-Infinity, Infinity] }
// colours, and their defaults
const COLORS = { color: 0xffffff, emissive: 0x000000, sheenColor: 0xffffff, specularColor: 0xffffff, translucencyColor: 0xffffff, attenuationColor: 0xffffff }
const DEFAULTS = {
  name: '', opacity: 1, alphaTest: 0, roughness: 0.5, metalness: 0, normalScale: 1, bumpScale: 1, aoMapIntensity: 1, triplanar: 0, emissiveIntensity: 1,
  transmission: 0, thickness: 0, attenuationDistance: Infinity, dispersion: 0, clearcoat: 0, clearcoatRoughness: 0, clearcoatNormalScale: 1, sheen: 0, sheenRoughness: 0.5, ior: 1.5, specularIntensity: 1, anisotropy: 0,
  iridescence: 0, iridescenceIor: 1.3, iridescenceThickness: 400, iridescenceThicknessMin: 100,
  anisotropyRotation: 0, translucency: 0, toon: 0, lightMapIntensity: 1, environmentIntensity: 1, unlit: false, flatShading: false,
  doubleSided: false, thinWalled: false, vertexColors: false, blending: 'normal', depthWrite: true, depthTest: true, fog: true,
  size: 1, sizeAttenuation: true, width: 1, dash: 0, gap: 0, dashOffset: 0,
}
const OPTIONS = ['name', ...Object.keys(COLORS), ...MAPS, ...FLAGS, ...Object.keys(NUMBERS), 'blending', 'shader']
const HOOKS = ['vertex', 'fragment', 'lit', 'uniforms', 'bounds']
// the functions hooks can call
const HELPERS = ['hash', 'vnoise', 'snoise', 'snoised', 'vfbm', 'sfbm', 'sfbmd', 'voronoi', 'srgb', 'hsv2rgb', 'palette', 'fresnel', 'rotate2', 'rotate3', 'remap', 'saturate']
// names the shader keeps for itself, which a hook's uniform can't take
const RESERVED = new RegExp(`^(gl_|phoria)|^(uTime|cameraPosition|${HELPERS.join('|')})$`)

// what agents (and three.js habits) will reach for
const HINTS = {
  type: "phoria2 has one material - drop 'type' and set 'unlit: true' for a flat colour",
  side: "use 'doubleSided: true'",
  wireframe: 'use new Lines({ geometry: edges(geometry) }) for a wireframe',
  shininess: "use 'roughness' (0 = mirror, 1 = matte)",
  envMapIntensity: "use 'environmentIntensity'",
  reflectivityScale: "use 'environmentIntensity'",
  matcapMap: "use 'matcap'",
  gradientMap: "use 'toon' - the number of flat tones",
  cel: "use 'toon' - the number of flat tones",
  celShading: "use 'toon' - the number of flat tones",
  specular: "use 'specularIntensity' and 'specularColor' for a non-metal's reflections, or 'roughness' and 'metalness'",
  reflectivity: "use 'ior' (1.5 by default) or 'specularIntensity'",
  anisotropyStrength: "use 'anisotropy'",
  diffuseTransmission: "use 'translucency'",
  subsurface: "use 'translucency' for light through thin surfaces",
  colour: "use 'color'",
  iridescenceIOR: "use 'iridescenceIor'",
  iridescenceThicknessRange: "use 'iridescenceThicknessMin' and 'iridescenceThickness' (the thickest), in nanometres",
  iridescenceThicknessTexture: "use 'iridescenceThicknessMap'",
  thicknessTexture: "use 'thicknessMap'",
  // glTF's names for the extensions' maps
  transmissionTexture: "use 'transmissionMap'",
  clearcoatTexture: "use 'clearcoatMap'",
  clearcoatRoughnessTexture: "use 'clearcoatRoughnessMap'",
  clearcoatNormalTexture: "use 'clearcoatNormalMap' (and 'clearcoatNormalScale')",
  sheenColorTexture: "use 'sheenColorMap'",
  sheenRoughnessTexture: "use 'sheenRoughnessMap'",
  iridescenceTexture: "use 'iridescenceMap'",
  specularTexture: "use 'specularIntensityMap'",
  specularMap: "use 'specularIntensityMap' (alpha) and 'specularColorMap'",
  specularColorTexture: "use 'specularColorMap'",
  anisotropyTexture: "use 'anisotropyMap'",
  diffuseTransmissionTexture: "use 'translucencyMap'",
  diffuseTransmissionColorTexture: "use 'translucencyColorMap'",
  sheenMap: "use 'sheenColorMap'",
  thinFilm: "use 'iridescence' - a thin film's shifting colours",
  emissiveColor: "use 'emissive'",
  alpha: "use 'opacity'",
  onBeforeCompile: "use 'shader': { vertex, fragment, lit, uniforms } - GLSL run inside phoria2's own shader",
  vertexShader: "use 'shader': { vertex: 'local.y += sin(local.x + uTime);' } - a hook, not a whole shader",
  fragmentShader: "use 'shader': { fragment: 'base.rgb *= 0.5;' } - a hook, not a whole shader",
  uniforms: "use 'shader': { uniforms: { uAmount: 1 } }",
}

/**
 * The one material: what a surface looks like. Plain objects passed as a `material` become
 * Materials; construct one to share it between nodes. The renderer compiles a shader variant
 * from what is actually used, so an unlit colour costs no lighting maths.
 */
export class Material {
  /** The options it takes, and hints for names people reach for instead. */
  static OPTIONS = OPTIONS
  static HINTS = HINTS
  // these fields take their values from DEFAULTS in the constructor - the same list tells toJSON
  // which values to leave out
  /** @type {string} */ name
  /** @type {number} */ opacity
  /** Drop pixels with less alpha than this - hard-edged cut-outs, drawn with the opaque pass. @type {number} */ alphaTest
  /** @type {number} */ normalScale
  /** How high a bump map's height of 1 stands, in the mesh's own units. @type {number} */ bumpScale
  /** @type {number} */ aoMapIntensity
  /** Maps projected from the mesh's three axes, this many repeats per unit; 0 uses the UVs. @type {number} */ triplanar
  /** @type {number} */ roughness
  /** @type {number} */ metalness
  /** @type {number} */ emissiveIntensity
  /** How much light passes through, as through glass: 0-1. @type {number} */ transmission
  /** How thick glass is, in its own units: what is behind it bends over this distance; 0 a thin shell. @type {number} */ thickness
  /** How far light goes through glass's body to come out attenuationColor (Infinity: no tint). @type {number} */ attenuationDistance
  /** How much glass with a thickness splits light into its colours: 20 over its Abbe number. @type {number} */ dispersion
  /** A clear glossy layer over the surface: 0-1. @type {number} */ clearcoat
  /** How glossy the coat is, 0 a mirror. @type {number} */ clearcoatRoughness
  /** Strength of the coat's normal map (1). @type {number} */ clearcoatNormalScale
  /** The soft bright rim of cloth: 0-1. @type {number} */ sheen
  /** A thin bright rim at 0, a broad soft glow at 1. @type {number} */ sheenRoughness
  /** A thin film's shifting colours over the surface: 0-1. @type {number} */ iridescence
  /** The film's index of refraction (1.3). @type {number} */ iridescenceIor
  /** The film's thickness in nanometres - with a thickness map, the thickest (400). @type {number} */ iridescenceThickness
  /** With a thickness map, the film's thinnest, in nanometres (100). @type {number} */ iridescenceThicknessMin
  /** Index of refraction: how strongly a non-metal reflects (1.5). @type {number} */ ior
  /** Scales a non-metal's reflections, 0-1. @type {number} */ specularIntensity
  /** Brushed metal: 0-1. @type {number} */ anisotropy
  /** Turns the brushing from the UVs' u, in radians. @type {number} */ anisotropyRotation
  /** Light through thin surfaces: 0-1. @type {number} */ translucency
  /** Cartoon shading in this many flat tones; 0 is smooth. @type {number} */ toon
  /** @type {number} */ lightMapIntensity
  /** This material's share of the environment's light and reflections. @type {number} */ environmentIntensity
  /** @type {boolean} */ unlit
  /** @type {boolean} */ flatShading
  /** @type {boolean} */ doubleSided
  /** Glass as a wall `thickness` thick, not a solid piece: what is behind shifts rather than bends. @type {boolean} */ thinWalled
  /** @type {boolean} */ vertexColors
  /** Fades into the scene's fog with distance. @type {boolean} */ fog
  /** @type {'normal' | 'additive' | 'multiply'} */ blending
  /** @type {boolean} */ depthWrite
  /** @type {boolean} */ depthTest
  /** @type {number} */ size
  /** @type {boolean} */ sizeAttenuation
  /** @type {number} */ width
  /** Lines: dash length in the model's units; 0 is solid. @type {number} */ dash
  /** Lines: gap length; 0 is the dash's. @type {number} */ gap
  /** Lines: how far the dashes have moved along. @type {number} */ dashOffset

  /** @type {Record<string, Color>} */
  #colors = Object.fromEntries(Object.entries(COLORS).map(([key, hex]) => [key, new Color(hex)]))
  #transparent = false
  /** @type {Record<string, Texture | null>} */
  #maps = Object.fromEntries(MAPS.map((m) => [m, null]))
  /** The maps that are set, made again only after setMap() - read for every drawable every frame. @type {[string, Texture][] | null} */
  #setMaps = null
  /** @type {Set<() => void>} */
  #onDispose = new Set()
  /** @type {Required<Omit<ShaderHooks, 'bounds'>> & { bounds: number | null } | null} */
  #shader = null

  /** @param {MaterialOptions} [options] */
  constructor(options = {}) {
    checkOptions('Material', options, OPTIONS, HINTS)
    Object.assign(this, DEFAULTS)
    for (const [key, value] of /** @type {[string, any][]} */ (Object.entries(options))) {
      if (value === undefined) continue
      if (key in COLORS) this.#colors[key].set(value, 'Material')
      else if (MAPS.includes(key)) this.setMap(key, value)
      else if (FLAGS.includes(key)) this[key] = bool(key, value)
      else if (key in NUMBERS) this[key] = range(key, value, NUMBERS[key])
      else if (key === 'blending') this.blending = checkOneOf('Material', 'blending', value, ['normal', 'additive', 'multiply'])
      else if (key === 'name') this.name = String(value)
      else if (key === 'shader') this.shader = value
    }
  }

  /**
   * GLSL hooks run inside the shader, or null. Change its uniforms in place
   * (`material.shader.uniforms.uAmount = 2`); assign a new object to change the code.
   * @returns {Required<Omit<ShaderHooks, 'bounds'>> & { bounds: number | null } | null}
   */
  get shader() { return this.#shader }
  /** @param {ShaderHooks | null} v */
  set shader(v) { this.#shader = shaderHooks(v) }

  /** @internal Every texture the material reads: its maps, then its shader's uniform textures. Shared - don't change it. @returns {[string, Texture][]} */
  get allTextures() {
    const maps = this.mapEntries
    const u = this.#shader?.uniforms
    if (!u) return maps
    return [...maps, ...Object.entries(u).filter(([, v]) => v instanceof Texture).map(([k, v]) => /** @type {[string, Texture]} */ ([`shader.${k}`, v]))]
  }

  /** @internal
   * A Material from a Material (returned as is) or options.
   * @param {Material | MaterialOptions} input
   * @returns {Material}
   */
  static fromInput(input) {
    if (input instanceof Material) return input
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      fail('Material', `expected material options such as { color: 'orange' }, got ${describe(input)}`)
    }
    return new Material(input)
  }

  /** Base colour; assign any colour input. @returns {Color} */
  get color() { return this.#colors.color }
  /** @param {ColorInput} v */
  set color(v) { this.#colors.color.set(v, 'Material') }

  /** Glow colour; assign any colour input. @returns {Color} */
  get emissive() { return this.#colors.emissive }
  /** @param {ColorInput} v */
  set emissive(v) { this.#colors.emissive.set(v, 'Material') }

  /** The sheen's colour; assign any colour input. @returns {Color} */
  get sheenColor() { return this.#colors.sheenColor }
  /** @param {ColorInput} v */
  set sheenColor(v) { this.#colors.sheenColor.set(v, 'Material') }

  /** Tints a non-metal's reflections face on; assign any colour input. @returns {Color} */
  get specularColor() { return this.#colors.specularColor }
  /** @param {ColorInput} v */
  set specularColor(v) { this.#colors.specularColor.set(v, 'Material') }

  /** Tints the light that comes through a translucent surface; assign any colour input. @returns {Color} */
  get translucencyColor() { return this.#colors.translucencyColor }
  /** @param {ColorInput} v */
  set translucencyColor(v) { this.#colors.translucencyColor.set(v, 'Material') }

  /** The colour glass's body turns light that has come through attenuationDistance of it; assign any colour input. @returns {Color} */
  get attenuationColor() { return this.#colors.attenuationColor }
  /** @param {ColorInput} v */
  set attenuationColor(v) { this.#colors.attenuationColor.set(v, 'Material') }

  /** @returns {Texture | null} */
  get map() { return this.#maps.map }
  /** @param {MapInput | null} v */
  set map(v) { this.setMap('map', v) }
  /** @returns {Texture | null} */
  get roughnessMap() { return this.#maps.roughnessMap }
  /** @param {MapInput | null} v */
  set roughnessMap(v) { this.setMap('roughnessMap', v) }
  /** @returns {Texture | null} */
  get metalnessMap() { return this.#maps.metalnessMap }
  /** @param {MapInput | null} v */
  set metalnessMap(v) { this.setMap('metalnessMap', v) }
  /** @returns {Texture | null} */
  get normalMap() { return this.#maps.normalMap }
  /** @param {MapInput | null} v */
  set normalMap(v) { this.setMap('normalMap', v) }
  /** @returns {Texture | null} */
  get bumpMap() { return this.#maps.bumpMap }
  /** @param {MapInput | null} v */
  set bumpMap(v) { this.setMap('bumpMap', v) }
  /** @returns {Texture | null} */
  get aoMap() { return this.#maps.aoMap }
  /** @param {MapInput | null} v */
  set aoMap(v) { this.setMap('aoMap', v) }
  /** @returns {Texture | null} */
  get emissiveMap() { return this.#maps.emissiveMap }
  /** @param {MapInput | null} v */
  set emissiveMap(v) { this.setMap('emissiveMap', v) }
  /** Light baked into a texture. @returns {Texture | null} */
  get lightMap() { return this.#maps.lightMap }
  /** @param {MapInput | null} v */
  set lightMap(v) { this.setMap('lightMap', v) }
  /** The iridescent film's thickness across the surface, in its green channel. @returns {Texture | null} */
  get iridescenceThicknessMap() { return this.#maps.iridescenceThicknessMap }
  /** @param {MapInput | null} v */
  set iridescenceThicknessMap(v) { this.setMap('iridescenceThicknessMap', v) }
  /** Glass's thickness across the surface, in its green channel, scaling `thickness`. @returns {Texture | null} */
  get thicknessMap() { return this.#maps.thicknessMap }
  /** @param {MapInput | null} v */
  set thicknessMap(v) { this.setMap('thicknessMap', v) }
  /** How much passes through across the surface, in its red channel, scaling `transmission`. @returns {Texture | null} */
  get transmissionMap() { return this.#maps.transmissionMap }
  /** @param {MapInput | null} v */
  set transmissionMap(v) { this.setMap('transmissionMap', v) }
  /** The coat across the surface, in its red channel, scaling `clearcoat`. @returns {Texture | null} */
  get clearcoatMap() { return this.#maps.clearcoatMap }
  /** @param {MapInput | null} v */
  set clearcoatMap(v) { this.setMap('clearcoatMap', v) }
  /** The coat's roughness across the surface, in its green channel, scaling `clearcoatRoughness`. @returns {Texture | null} */
  get clearcoatRoughnessMap() { return this.#maps.clearcoatRoughnessMap }
  /** @param {MapInput | null} v */
  set clearcoatRoughnessMap(v) { this.setMap('clearcoatRoughnessMap', v) }
  /** The coat's own normal map (tangent space, +Y up), as strong as `clearcoatNormalScale`. @returns {Texture | null} */
  get clearcoatNormalMap() { return this.#maps.clearcoatNormalMap }
  /** @param {MapInput | null} v */
  set clearcoatNormalMap(v) { this.setMap('clearcoatNormalMap', v) }
  /** The sheen's colour across the surface, multiplying `sheenColor`. @returns {Texture | null} */
  get sheenColorMap() { return this.#maps.sheenColorMap }
  /** @param {MapInput | null} v */
  set sheenColorMap(v) { this.setMap('sheenColorMap', v) }
  /** The sheen's roughness across the surface, in its alpha channel, scaling `sheenRoughness`. @returns {Texture | null} */
  get sheenRoughnessMap() { return this.#maps.sheenRoughnessMap }
  /** @param {MapInput | null} v */
  set sheenRoughnessMap(v) { this.setMap('sheenRoughnessMap', v) }
  /** Where the film is, in its red channel, scaling `iridescence`. @returns {Texture | null} */
  get iridescenceMap() { return this.#maps.iridescenceMap }
  /** @param {MapInput | null} v */
  set iridescenceMap(v) { this.setMap('iridescenceMap', v) }
  /** A non-metal's reflections across the surface, in its alpha channel, scaling `specularIntensity`. @returns {Texture | null} */
  get specularIntensityMap() { return this.#maps.specularIntensityMap }
  /** @param {MapInput | null} v */
  set specularIntensityMap(v) { this.setMap('specularIntensityMap', v) }
  /** The tint of a non-metal's reflections across the surface, multiplying `specularColor`. @returns {Texture | null} */
  get specularColorMap() { return this.#maps.specularColorMap }
  /** @param {MapInput | null} v */
  set specularColorMap(v) { this.setMap('specularColorMap', v) }
  /** The brushing's direction (red and green) and strength (blue, scaling `anisotropy`) across the surface. @returns {Texture | null} */
  get anisotropyMap() { return this.#maps.anisotropyMap }
  /** @param {MapInput | null} v */
  set anisotropyMap(v) { this.setMap('anisotropyMap', v) }
  /** How much comes through across the surface, in its alpha channel, scaling `translucency`. @returns {Texture | null} */
  get translucencyMap() { return this.#maps.translucencyMap }
  /** @param {MapInput | null} v */
  set translucencyMap(v) { this.setMap('translucencyMap', v) }
  /** The colour of what comes through across the surface, multiplying `translucencyColor`. @returns {Texture | null} */
  get translucencyColorMap() { return this.#maps.translucencyColorMap }
  /** @param {MapInput | null} v */
  set translucencyColorMap(v) { this.setMap('translucencyColorMap', v) }
  /** A picture of a lit sphere that gives the whole look. @returns {Texture | null} */
  get matcap() { return this.#maps.matcap }
  /** @param {MapInput | null} v */
  set matcap(v) { this.setMap('matcap', v) }

  /** @internal
   * @param {string} slot one of map, roughnessMap, metalnessMap, normalMap, bumpMap, aoMap, emissiveMap, lightMap,
   *   iridescenceThicknessMap, thicknessMap, the extensions' maps (transmissionMap, clearcoatMap, clearcoatRoughnessMap,
   *   clearcoatNormalMap, sheenColorMap, sheenRoughnessMap, iridescenceMap, specularIntensityMap, specularColorMap,
   *   anisotropyMap, translucencyMap, translucencyColorMap), matcap
   * @param {MapInput | null} value
   */
  setMap(slot, value) {
    this.#setMaps = null
    if (value == null) {
      this.#maps[slot] = null
      return
    }
    if (value instanceof Texture) {
      // a data slot reads its texture as numbers, not colour: one left at the default colour space
      // (loadTexture('n.png'), say) is switched; one set to srgb on purpose is kept, with a warning.
      // The switch is the texture's own, so for one that is also a colour map somewhere (an albedo as
      // a bump map) colour wins: kept sRGB - or put back - with a warning
      if (LINEAR_MAPS.has(slot)) {
        if (value.colorSpace === 'srgb') {
          if (!value.colorSpaceSet && !AS_COLOUR.has(value)) {
            value.colorSpace = 'linear'
            SWITCHED.add(value)
            value.needsUpdate()
          } else warnOnce(value, `'${slot}' holds data, not colour, so its texture should be colorSpace: 'linear' - this one is 'srgb'${AS_COLOUR.has(value) ? ' as it is a colour map as well' : ''}, and will be decoded as colour`)
        }
      } else {
        AS_COLOUR.add(value)
        if (SWITCHED.has(value) && value.colorSpace === 'linear') {
          SWITCHED.delete(value)
          value.colorSpace = 'srgb'
          value.needsUpdate()
          warnOnce(value, `'${slot}' is colour, and this texture was switched to linear for a data slot - it is sRGB again, and will be decoded as colour there`)
        }
      }
      this.#maps[slot] = value
      return
    }
    // descriptions and urls take the colour space the slot needs
    const options = typeof value === 'string' ? { url: value } : value
    if (typeof options !== 'object' || Array.isArray(options)) fail('Material', `'${slot}' must be a Texture, a url or texture options, got ${describe(value)}`)
    this.#maps[slot] = new Texture({ colorSpace: LINEAR_MAPS.has(slot) ? 'linear' : 'srgb', ...options })
  }

  /** The maps that are set, by slot. @returns {[string, Texture][]} */
  get textures() {
    return [...this.mapEntries]
  }

  /** @internal The maps that are set, by slot - kept between calls. Shared - don't change it. @returns {[string, Texture][]} */
  get mapEntries() {
    return this.#setMaps ??= /** @type {[string, Texture][]} */ (Object.entries(this.#maps).filter(([, t]) => t))
  }

  /** Rendered in the transparent pass: an opacity below 1, additive or multiply blending, or set for maps with soft alpha. @returns {boolean} */
  get transparent() {
    return this.#transparent || this.opacity < 1 || this.transmission > 0 || this.blending !== 'normal'
  }
  /** @param {boolean} v */
  set transparent(v) { this.#transparent = !!v }

  /** Resolves when every texture has loaded. @returns {Promise<void>} */
  async ready() {
    await Promise.all(this.allTextures.map(([, t]) => t.ready))
  }

  /** @returns {Material} */
  clone() {
    const copy = new Material(this.toJSON(true))
    // the colours exactly: a description rounds them to 8-bit sRGB and can't hold values past 1
    for (const [key, c] of Object.entries(this.#colors)) copy.#colors[key].set(c)
    return copy
  }

  /** Release GPU resources for this material (programs are shared and kept). */
  dispose() {
    for (const fn of this.#onDispose) fn()
  }

  /** @internal For renderers. Returns an unsubscribe function. @param {() => void} fn */
  onDispose(fn) {
    this.#onDispose.add(fn)
    return () => this.#onDispose.delete(fn)
  }

  /**
   * Options that differ from the defaults, ready for JSON.
   * @param {boolean} [keepTextures] keep Texture objects instead of their descriptions (for clone)
   * @returns {MaterialOptions}
   */
  toJSON(keepTextures = false) {
    /** @type {Record<string, unknown>} */
    const json = {}
    for (const [key, value] of Object.entries(DEFAULTS)) {
      if (this[key] !== value) json[key] = this[key]
    }
    if (this.#transparent) json.transparent = true
    for (const [key, c] of Object.entries(this.#colors)) if (c.getHex() !== COLORS[key]) json[key] = c.getStyle()
    for (const [slot, t] of this.mapEntries) {
      const desc = keepTextures ? t : t.toJSON()
      if (desc) json[slot] = desc
    }
    const s = this.#shader
    if (s) {
      /** @type {Record<string, unknown>} */
      const hooks = {}
      for (const part of ['vertex', 'fragment', 'lit']) if (s[part]) hooks[part] = s[part]
      const uniforms = Object.entries(s.uniforms).map(([k, v]) => [k, v instanceof Texture ? (keepTextures ? v : v.toJSON())
        : v instanceof Color ? v.getStyle() : Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(/** @type {ArrayLike<number>} */ (v)) : v])
      if (uniforms.length) hooks.uniforms = Object.fromEntries(uniforms.filter(([, v]) => v != null))
      if (s.bounds !== null) hooks.bounds = s.bounds
      json.shader = hooks
    }
    return json
  }
}

/** @param {string} name @param {unknown} v */
function bool(name, v) {
  if (typeof v !== 'boolean') fail('Material', `'${name}' must be true or false, got ${describe(v)}`)
  return v
}

/** @param {string} name @param {unknown} v @param {number[]} limits */
function range(name, v, [min, max]) {
  checkNumber('Material', name, v)
  const n = /** @type {number} */ (v)
  if (n < min || n > max) fail('Material', `'${name}' must be ${max === Infinity ? `${min} or more` : `${min}-${max}`}, got ${n}`)
  return n
}

/**
 * Shader hooks checked and copied: each piece of code a string, the uniforms by valid names, their
 * values numbers, two to four numbers, colours or textures.
 * @param {ShaderHooks | null | undefined} v
 */
function shaderHooks(v) {
  if (v == null) return null
  if (typeof v !== 'object' || Array.isArray(v)) fail('Material', `'shader' is { vertex, fragment, lit, uniforms, bounds } - GLSL hooks - got ${describe(v)}`)
  checkOptions('Material shader', v, HOOKS, {
    vertexShader: "use 'vertex' - a few lines run on each vertex, not a whole shader",
    fragmentShader: "use 'fragment' (before lighting) or 'lit' (after) - a few lines, not a whole shader",
  })
  for (const part of ['vertex', 'fragment', 'lit']) {
    if (v[part] !== undefined && typeof v[part] !== 'string') fail('Material', `shader '${part}' is GLSL as a string, got ${describe(v[part])}`)
  }
  if (!v.vertex && !v.fragment && !v.lit) fail('Material', "'shader' needs at least one of 'vertex', 'fragment' or 'lit'")
  const uniforms = v.uniforms ?? {}
  if (typeof uniforms !== 'object' || Array.isArray(uniforms)) fail('Material', `shader 'uniforms' is an object of name: value, got ${describe(uniforms)}`)
  /** @type {Record<string, ShaderUniform>} */
  const own = {}
  for (const [name, value] of Object.entries(uniforms)) {
    checkUniformName(name)
    own[name] = uniformValue(name, value)
  }
  const bounds = v.bounds === undefined || v.bounds === null ? null : Math.max(0, checkNumber('Material', 'shader bounds', v.bounds))
  // a uniform assigned later (`shader.uniforms.uTint = '#f80'`) gets the same check and conversion as
  // one given here, so a colour string becomes a Color - left as a string, its type would be guessed
  // wrong
  const live = new Proxy(own, {
    set(target, name, value) {
      if (typeof name !== 'string') return Reflect.set(target, name, value)
      checkUniformName(name)
      target[name] = uniformValue(name, value)
      return true
    },
  })
  return { vertex: v.vertex ?? '', fragment: v.fragment ?? '', lit: v.lit ?? '', uniforms: live, bounds }
}

/** Checks a shader uniform's name: a valid GLSL name, and not one phoria2 keeps for itself. @param {string} name */
function checkUniformName(name) {
  if (!/^[A-Za-z_]\w*$/.test(name)) fail('Material', `shader uniform '${name}' isn't a GLSL name - letters, digits and _, not starting with a digit`)
  if (RESERVED.test(name)) fail('Material', `shader uniform '${name}' is a name phoria2 keeps${name === 'uTime' ? " - uTime is there already, the View's clock in seconds" : name === 'cameraPosition' ? " - cameraPosition is there already, the camera's world position" : HELPERS.includes(name) ? ` - ${name}() is a function every hook can call` : ''}`)
}

/** A uniform's value as kept: numbers and arrays as given, colours as Colors, textures as Textures. @param {string} name @param {unknown} v @returns {ShaderUniform} */
function uniformValue(name, v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if ((Array.isArray(v) || ArrayBuffer.isView(v)) && /** @type {ArrayLike<unknown>} */ (v).length >= 2 && /** @type {ArrayLike<unknown>} */ (v).length <= 4 && Array.from(/** @type {ArrayLike<unknown>} */ (v)).every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return Array.from(/** @type {ArrayLike<number>} */ (v))
  }
  if (v instanceof Texture) return v
  if (v instanceof Color) return v
  if (v && typeof v === 'object' && 'url' in v) return new Texture(/** @type {any} */ (v))
  if (typeof v === 'string') return Color.fromInput(v, 'Material')
  return fail('Material', `shader uniform '${name}' is a number, two to four numbers, a colour or a Texture, got ${describe(v)}`)
}
