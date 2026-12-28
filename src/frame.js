// The renderer contract: what to draw this frame, as plain data. The scene never talks to WebGL -
// a renderer draws a FrameDescription, so renderers are replaceable and frames testable without a GPU.
import { Mat4 } from './value/Mat4.js'
import { Vec3 } from './value/Vec3.js'
import { Box3 } from './value/Box3.js'
import { warnOnce } from './validate.js'
import { fitPointShadow, fitShadow, fitSpotShadow, SOFT_SPREAD, softnessOf, SPOT_ATLAS_SIZE, SPOT_TILES } from './shadow.js'
import { worldPlane } from './clip.js'
import { sampleLight } from './refine.js'
import { hiddenInstance } from './scene/drawables.js'
import { frameMask, isGlass, nextStamp, variantOfMask } from './material/features.js'
import { drawKind, isInstanced } from './scene/kinds.js'
import { localBounds } from './scene/deform.js'

/** @import { Scene } from './scene/Scene.js' */
/** @import { Camera } from './scene/cameras.js' */
/** @import { Node } from './scene/Node.js' */
/** @import { Color } from './value/Color.js' */
/** @import { Texture } from './material/Texture.js' */
/** @import { Geometry } from './geometry/Geometry.js' */
/** @import { Material } from './material/Material.js' */
/** @import { Drawable, InstancedMesh, Label, LabelPlacement } from './scene/drawables.js' */
/** @import { Light, HemisphereLight, DirectionalLight, PointLight, SpotLight } from './scene/lights.js' */

// Nodes are told apart by markers (isDrawable, isLabel, lightKind) rather than instanceof, so
// collecting a frame doesn't pull every node class into an app's bundle.

/**
 * Per-scene light limits for the WebGL 2 renderer; extras are dropped with a warning. `ranged` is how
 * many point and spot lights there can be beyond the first `punctual`, each with a range: they light
 * only what is within it, and cast no shadows.
 */
export const LIGHT_LIMITS = { punctual: 4, directional: 2, rect: 4, ranged: 64 }
// the warning for each group when it is over its limit
const OVER_LIMIT = {
  directional: `more than ${LIGHT_LIMITS.directional} directional lights - the extras are ignored; use scene.environment for more light`,
  punctual: `more than ${LIGHT_LIMITS.punctual} point and spot lights, and the extras have no range - they are ignored; give a light a range and a scene can have ${LIGHT_LIMITS.ranged} more`,
  ranged: `more than ${LIGHT_LIMITS.punctual + LIGHT_LIMITS.ranged} point and spot lights - the extras are ignored`,
  rect: `more than ${LIGHT_LIMITS.rect} rect-area lights - the extras are ignored`,
}

/**
 * @typedef {object} FrameLight
 * @property {'ambient' | 'hemisphere' | 'directional' | 'point' | 'spot' | 'rect'} kind
 * @property {'directional' | 'punctual' | 'rect' | 'ranged' | null} group the lit shaders' light array it takes a slot in
 *   (limited by LIGHT_LIMITS), or null for light from all round. 'ranged' is a point or spot light past the
 *   punctual limit that has a range: one of many, lighting only what is within it, with no shadow
 * @property {Node} node
 * @property {Color} color
 * @property {number} intensity
 * @property {Color} [ground] hemisphere
 * @property {Vec3} [position] point, spot, rect (world; a rect light's middle)
 * @property {Vec3} [direction] directional, spot, rect (world, the way the light travels)
 * @property {Vec3} [halfWidth] rect: half its width, along its width (world)
 * @property {Vec3} [halfHeight] rect: half its height, along its height (world)
 * @property {number} [range] point, spot (0 = unlimited)
 * @property {number} [angle] spot
 * @property {number} [penumbra] spot
 * @property {boolean} [castShadow] directional, spot, point, rect
 * @property {number} [shadowSoftness] directional, spot, point: contact-hardening soft shadows, 0 for the plain edge
 * @property {number} [shadowStrength] directional, spot, point, rect: how dark its shadows are, 0-1 (1)
 * @property {boolean} [caustics] directional, spot, rect: glass bends this light into caustics
 * @property {number} [shadowTile] spot, rect: which spot shadow is its, or -1
 * @property {Vec3} [shadowFrom] rect, in a refine sample: where its shadow is drawn from - a point
 *   on it - rather than its middle
 * @property {boolean} [hardShadow] rect, in a refine sample: a sharp shadow, not contact-hardening
 */

// A rect-area light's shadow is a spot light's from its middle, its cone just wide enough for what
// casts in front of it - up to this far off straight ahead (radians, about 66 degrees), as a wider
// view spreads the map too thin to be worth it.
const RECT_SHADOW_ANGLE = 1.15

/**
 * The half-angle of the cone from `at`, looking along `direction`, that takes in every corner of
 * these boxes in front of it - at least a little, at most RECT_SHADOW_ANGLE.
 * @param {ArrayLike<number>} at @param {ArrayLike<number>} direction @param {Box3[]} boxes
 */
function coneOver(at, direction, boxes) {
  let widest = 0.2
  for (const b of boxes) {
    if (b.isEmpty()) continue
    for (let i = 0; i < 8; i++) {
      const x = (i & 1 ? b.max[0] : b.min[0]) - at[0], y = (i & 2 ? b.max[1] : b.min[1]) - at[1], z = (i & 4 ? b.max[2] : b.min[2]) - at[2]
      const along = x * direction[0] + y * direction[1] + z * direction[2]
      if (along <= 0) continue
      widest = Math.max(widest, Math.acos(Math.min(1, along / Math.hypot(x, y, z))))
    }
  }
  return Math.min(widest, RECT_SHADOW_ANGLE)
}

const aim = [0, 0, 0]
/**
 * Which way a rect light's shadow looks: at the middle of what casts in front of it, so its cone is
 * no wider than they need - a softbox off to one side, aimed at the middle of a table, would open as
 * wide as its furthest piece on both sides. The middle of the narrowest cone round their boxes'
 * corners, near enough: from their mean, a few steps towards whichever is furthest off.
 * @param {ArrayLike<number>} at @param {ArrayLike<number>} direction the light's own @param {Box3[]} boxes
 * @returns {number[]} a unit vector - kept until the next call
 */
function aimOver(at, direction, boxes) {
  /** Each corner in front of the light, as a unit vector from it. @param {(x: number, y: number, z: number) => void} each */
  const corners = (each) => {
    for (const b of boxes) {
      if (b.isEmpty()) continue
      for (let i = 0; i < 8; i++) {
        const x = (i & 1 ? b.max[0] : b.min[0]) - at[0], y = (i & 2 ? b.max[1] : b.min[1]) - at[1], z = (i & 4 ? b.max[2] : b.min[2]) - at[2]
        const length = Math.hypot(x, y, z)
        if (x * direction[0] + y * direction[1] + z * direction[2] > 0 && length > 0) each(x / length, y / length, z / length)
      }
    }
  }
  const unit = () => {
    const length = Math.hypot(aim[0], aim[1], aim[2])
    if (length > 1e-6) { aim[0] /= length; aim[1] /= length; aim[2] /= length }
    return length > 1e-6
  }
  aim[0] = aim[1] = aim[2] = 0
  corners((x, y, z) => { aim[0] += x; aim[1] += y; aim[2] += z })
  if (!unit()) return [direction[0], direction[1], direction[2]]
  for (let step = 2; step < 10; step++) {
    let least = 2, fx = 0, fy = 0, fz = 0
    corners((x, y, z) => {
      const d = x * aim[0] + y * aim[1] + z * aim[2]
      if (d < least) { least = d; fx = x; fy = y; fz = z }
    })
    aim[0] += (fx - aim[0]) / step; aim[1] += (fy - aim[1]) / step; aim[2] += (fz - aim[2]) / step
    if (!unit()) break
  }
  return aim
}

/** Shadow fitting's world boxes, reused each frame. @type {Box3[]} */
const WORLD_BOXES = []

/** The i-th of them, emptied. @param {number} i */
function worldBox(i) {
  return (WORLD_BOXES[i] ??= new Box3()).makeEmpty()
}

/**
 * The section plane cutting a drawable, from the nearest clip above it.
 * @typedef {object} FrameClip
 * @property {Float32Array} plane [nx, ny, nz, d] in world space, unit normal: cut away where n.p + d > 0
 * @property {Color | null} cap fill colour for cut faces (linear), or null for none
 */

/**
 * A subtree shown through what is in front of it (Node.silhouette): its meshes, tinted as one shape.
 * @typedef {object} FrameSilhouette
 * @property {Color} color linear
 * @property {number} opacity how strongly the tint lies over what hides it
 * @property {DrawItem[]} items
 */

/**
 * A subtree to outline: the meshes in it, drawn together, so the line runs round their joint silhouette.
 * @typedef {object} FrameOutline
 * @property {Color} color linear
 * @property {number} width CSS pixels
 * @property {boolean} occlude hidden where the edge it runs along is behind something
 * @property {DrawItem[]} items
 */

/**
 * A section plane's cap: the cut faces of the solids under one clip, filled in its colour. The
 * renderer finds where the plane passes through solid by counting each pixel's faces into the
 * stencil buffer, then fills those pixels with the plane - drawn where it is, so nothing in the
 * same plane fights it, and what is inside the solids stays hidden.
 * @typedef {object} FrameCap
 * @property {Float32Array} plane [nx, ny, nz, d], as the clip's
 * @property {Color} color linear
 * @property {DrawItem[]} items the opaque meshes under the clip, as drawn
 * @property {Vec3} center a point on the plane in the middle of the cut
 * @property {number} radius how far from center the cut reaches, at most
 */

/**
 * @typedef {object} DrawItem
 * @property {Drawable} node
 * @property {Geometry} geometry
 * @property {Material} material
 * @property {Mat4} worldMatrix
 * @property {InstancedMesh | null} instances
 * @property {number} depth view-space distance of the bounds centre, for sorting
 * @property {FrameClip | null} clip the plane cutting it, if any
 * @property {number} [dissolve] how much of it has faded away, 0-1, from the nodes above it (Node.dissolve): absent or 0 for all there
 * @property {number} [x] its bounding sphere's middle in the world, as culling found it
 * @property {number} [y]
 * @property {number} [z]
 * @property {number} [reach] that sphere's radius in the world (a vertex hook's bounds added); -1 when its
 *   bounds can't cull it - instances, frustumCulled: false, a vertex hook that doesn't say how far it moves
 * @property {boolean} [holds] glass with something solid inside it, this frame (sortDraws): it bends what
 *   is behind by its thickness, not by its back surface, which what it holds is in front of
 * @property {FrameProbe | null} [probe] the reflection probe whose box it stands in, where a frame has probes: its
 *   reflections and ambient light, in place of the scene's environment
 * @property {DrawGroup | null} [group] @internal an opaque draw's place in the order, with its material's
 *   other draws (sortDraws)
 */

/**
 * The sort keys that place a material's opaque draws among other materials': one set of keys, shared
 * by all its draws of a kind.
 * @typedef {object} DrawGroup
 * @property {number} stamp the frame it was last set up for: it is kept on its material, and set up
 *   again by each frame's sort
 * @property {string} kind mesh, points or lines
 * @property {number} variant its shader variant's number
 * @property {number} material its number
 * @property {number} near its nearest draw's depth
 * @property {Record<string, DrawGroup> | null} others the same material drawn as other kinds
 */

/**
 * @typedef {object} FrameLabel
 * @property {any} key stable identity across frames: the Label node, or a key per instance or point
 * @property {Node} node the Label, or the InstancedMesh or Points it labels
 * @property {number | null} index the instance or point, for labels made from `labels`
 * @property {string} text
 * @property {Element | null} [content] an element shown in place of the text (Label's content)
 * @property {Required<LabelPlacement>} style
 * @property {Vec3} position world
 * @property {[number, number]} ndc [x, y] in -1..1
 * @property {number} depth
 * @property {boolean} visible in front of the camera and inside the view
 * @property {number} [fade] how far shown, 0-1 (a Label's fade): 0 leaves it out
 * @property {number} scale how far zoomed in at the point: half the view's height, in world units, is 1 / scale -
 *   the layer turns it into pixels to one world unit, for minScale
 */

/**
 * The shadow-casting directional light's view of the scene: what to draw into its depth map.
 * @typedef {object} ShadowFrame
 * @property {FrameLight} light
 * @property {Mat4} viewProjection world to the light's clip space
 * @property {number} texelSize world units per shadow map texel
 * @property {DrawItem[]} casters drawn into the map, whether or not the camera sees them
 */

/**
 * A spot light's view of the scene for its shadow: its tile in the spot shadow map.
 * @typedef {object} SpotShadowFrame
 * @property {FrameLight} light
 * @property {number} tile 0 - 3
 * @property {boolean} whole the only one: its shadow has the whole map, not a tile
 * @property {Mat4} viewProjection world to the light's clip space
 * @property {number} texelAngle a shadow map texel's size at a distance of 1, for the bias
 * @property {number} near its view's near plane
 * @property {number} far its view's far plane
 * @property {DrawItem[]} casters what it draws, culled to the light's view
 */

/**
 * The light glass bends into caustics, and what bends it: one light's, fitted round its glass and
 * as far again round it, where the bent light lands.
 * @typedef {object} CausticFrame
 * @property {FrameLight} light
 * @property {number} tile its spot shadow tile, or -1 for the sun's shadow
 * @property {Mat4} viewProjection world to the caustics' clip space
 * @property {Vec3 | null} from where the light comes from (spot, rect - a refine sample's point on it), or null for the sun
 * @property {Vec3} direction the way it travels (the sun's, or the spot's or rect's middle)
 * @property {number} reach how far bent light is followed, world units
 * @property {number} tolerance how near, along the light, bent light must land to a surface to light it -
 *   a few texels, as wide as the blur spreads it
 * @property {number} blur how far the light's size spreads its caustics, in caustic texels - a big
 *   light's are soft; a refine sample, drawn from a point on the light, a little only
 * @property {DrawItem[]} glass the glass with thickness that bends it
 * @property {DrawItem[]} surfaces the solids it lands on, casting or only receiving
 */

/**
 * A point light's view of the scene for its shadow: six faces of a cube round it.
 * @typedef {object} PointShadowFrame
 * @property {FrameLight} light
 * @property {{ viewProjection: Mat4, casters: DrawItem[] }[]} faces +X, -X, +Y, -Y, +Z, -Z, each with what it sees
 * @property {number} near
 * @property {number} far
 * @property {number} texelAngle a texel's size at a distance of 1, for the bias
 */

/**
 * The hovered thing to tint: a whole node, or one of its instances or points - or, under a node with
 * highlightWhole, every drawable in that subtree.
 * @typedef {object} FrameHighlight
 * @property {Node} node
 * @property {number | null} index instance (InstancedMesh) or point (Points); null for the whole node
 * @property {Set<Node> | null} [nodes] every drawable tinted, when a highlightWhole subtree is tinted as one
 * @property {Color} color linear
 * @property {number} amount 0-1, how far the colour moves towards it
 */

/**
 * A reflection probe as a frame has it: where it is, and its box in the world - null for a probe of
 * the whole scene.
 * @typedef {object} FrameProbe
 * @property {import('./scene/ReflectionProbe.js').ReflectionProbe} probe
 * @property {[number, number, number]} position
 * @property {[number, number, number] | null} min
 * @property {[number, number, number] | null} max
 * @property {Set<any> | null} [serves] the nodes that use it, where the probe names them: those and all under them
 */

/**
 * @typedef {object} FrameDescription
 * @property {{ view: Mat4, projection: Mat4, viewProjection: Mat4, position: Vec3, near: number, far: number, camera: Camera }} camera
 * @property {FrameLight[]} lights
 * @property {DrawItem[]} opaque sorted by renderOrder, then material variant, then front to back
 * @property {DrawItem[]} transparent sorted by renderOrder, then back to front
 * @property {FrameLabel[]} labels
 * @property {Color | Texture | null} background
 * @property {Scene['environment']} environment
 * @property {number} environmentIntensity
 * @property {number} [environmentRotation] radians about the vertical
 * @property {FrameProbe[]} [probes] the scene's reflection probes, smallest box first - none in a probe's own picture
 * @property {number} backgroundBlur 0-1
 * @property {import('./fog.js').Fog | null} fog distance fog
 * @property {ShadowFrame | null} shadow the shadow-casting light's view, when there is one and something casts
 * @property {SpotShadowFrame[]} spotShadows spot lights' shadows, up to four
 * @property {PointShadowFrame | null} pointShadow a point light's shadow, all round it
 * @property {CausticFrame | null} [caustics] the light glass bends, for the light that asks for it
 * @property {FrameCap[]} caps section planes' caps to fill, after the opaque pass
 * @property {{ drawn: number, culled: number }} stats
 * @property {number} [time] the View's clock in seconds, for shader hooks that read uTime
 * @property {FrameHighlight | null} highlight set by the View for hover highlighting
 * @property {boolean} [shadowTexels] set by the View for debug.shadows: 'texels' - shadow map texels drawn over what receives them
 * @property {[number, number]} [noiseShift] a refine sample's shift of soft shadows' blue-noise tile, in texels
 * @property {number} [spectrum] a refine sample's share of glass's dispersion, 0-2 (1 when not refining)
 * @property {any[]} overlays HTML elements carried by the nodes drawn (node.overlay)
 * @property {boolean} interactive some node has a tooltip, highlight or pointer handler
 * @property {boolean} [wantsText] a Text is waiting for the code that lays text out
 * @property {boolean} draggable some node has an onDrag handler
 * @property {FrameOutline[]} outlines subtrees to draw an outline round, last of all
 * @property {FrameSilhouette[]} silhouettes subtrees to show through what is in front of them, over the picture
 * @property {boolean} tooltips some node has its own tooltip
 * @property {Scene} scene what was collected - for render textures that draw the view's own scene
 * @property {any[]} solids opaque meshes that cast a ground shadow, seen or not - all but those that only
 *   receive shadows (floors); made into draw items by solidItems() when wanted
 * @property {any[]} glassy glass (transmission) meshes that cast a ground shadow - more lightly than solids,
 *   as most of the light goes through them
 * @property {Map<any, [FrameClip | null, number]>} cuts of the solids and the glassy, those a clip cuts or that
 *   are dissolving: the clip, and how far dissolved. Most are neither, and thousands of them need nothing kept
 * @property {DrawItem[]} [records] internal: every draw item collect() made for this frame, when it was
 *   asked to keep them for the next frame to take over (its `reuse` option) - see RECORDS below
 * @property {number} [used] internal: how many of `records` this frame filled in
 * @property {boolean} [stale] internal: a later frame has taken this one's draw items over: its lists are
 *   empty, and nothing may be drawn or picked from it
 * @property {number} [held] internal: how many are still reading this frame after it was drawn (holdFrame):
 *   while any is, no later frame takes its draw items over
 * @property {boolean} [passed] internal: a later frame was collected in this one's place while it was held -
 *   so it is no longer the latest, and gives its draw items up when let go
 * @property {{ spare: FrameLists[] }} [chain] internal:
 *   shared by the frames that take each other over: the draw items held frames gave up when let go, for
 *   later frames to use
 * @property {number} [stamp] @internal this frame's number: its materials' features (frameMask) are
 *   found once for it - by the sort here, and read again by the renderer
 */

// RECORDS - how draw items are reused, and the rule that keeps it safe.
//
// A frame of thousands of meshes makes thousands of draw items, and made afresh every frame they are
// most of what a frame leaves for the garbage collector. So a frame can take over the items of the
// frame before it: collect()'s `reuse` option. Taken over, an item is written over in place - what
// was the tank is now a tree - so nothing may read the old frame afterwards. Three things hold that:
//
// 1. One caller. Only View's own picture (#render) passes `reuse`, and only the frame it is about to
//    replace as lastFrame. Every other frame - a refine sample, prepare()'s rehearsals, a render
//    texture's, WebGLRenderer.render()'s - makes its own items, as collect() does when not asked.
// 2. Holds. Whatever reads a frame after the call that drew it has returned - a hover pick whose
//    answer comes back from the GPU later, explain() across its awaits - holds it (holdFrame) until
//    it is done. A held frame is never taken over: the next frame makes its own items (or takes the
//    spare ones below), and the held frame is marked `passed`. Let go of by its last holder, a
//    passed frame goes stale and its items become the chain's spare, for the frame after - so a
//    pointer that moves all the time, a pick out every frame, still makes no new items. A frame let
//    go of that was never passed is still the latest, and is left whole.
// 3. Stale frames are empty, and say so. A frame taken over is marked `stale` and its lists of draw
//    items are emptied and frozen: read by mistake it has nothing in it, rather than another frame's
//    things - and the read warns in the console, once (STALE_READ). The renderer refuses to draw or
//    pick a stale frame; the View picks on the CPU instead. An app that keeps what view.render()
//    gave it past the next draw is told the same way.
//
// Adding something that keeps a frame, or a draw item from one, past the next draw? Hold the frame.

/** What reading a stale frame's lists says, once. */
export const STALE_READ = "a frame was read after the view drew again: its draw lists are empty now - a frame from view.render(), view.step() or view.lastFrame is good until the next draw, so read it before then"
/** How many times a stale frame's lists have been read - for the tests that nothing in the library does. */
export const staleReads = { count: 0 }
const EMPTY = Object.freeze([])
/**
 * A stale frame's lists: empty, not to be added to - and reading one says so, once, so a frame kept
 * too long is heard of rather than quietly found empty. Nothing in the library reads a stale frame's
 * lists: it asks `frame.stale` first.
 * @type {any[]}
 */
const GONE = /** @type {any[]} */ (new Proxy(EMPTY, {
  get(target, key, receiver) {
    staleReads.count++
    warnOnce(EMPTY, STALE_READ)
    return Reflect.get(target, key, receiver)
  },
}))

/**
 * Keep a frame's draw items from being taken over by a later frame, while something reads it after
 * the call that drew it has returned. Call what it returns when done - once.
 * @param {FrameDescription} frame
 * @returns {() => void}
 */
export function holdFrame(frame) {
  frame.held = (frame.held ?? 0) + 1
  let let_go = false
  return () => {
    if (let_go) return
    let_go = true
    frame.held = (frame.held ?? 1) - 1
    // no longer the latest, and no one reading it: its items go to the frame after next
    if (!frame.held && frame.passed && !frame.stale && frame.records && frame.chain) {
      const used = frame.used ?? 0, lists = retire(frame)
      for (let i = 0; i < used; i++) blank(lists.records[i])
      // kept aside, perhaps for long: nothing it listed is held on to
      lists.opaque.length = lists.transparent.length = lists.solids.length = lists.glassy.length = 0
      // (a few sets at most are kept: as many as frames are ever held at once)
      if (frame.chain.spare.length < SPARE_SETS) frame.chain.spare.push(lists)
    }
  }
}

/** How many sets of draw items given up by held frames are kept for later frames. */
const SPARE_SETS = 4

/** The draw items the frame being collected takes over and adds to, and how many it has taken; null: each is made anew. @type {DrawItem[] | null} */
let pool = null
let taken = 0

/**
 * What to draw: everything visible, culled to the camera's view, sorted for drawing. Expects world
 * matrices to be current (scene.update() or scene.updateWorld()); the camera is brought up to date
 * here, since it often isn't in the scene. A frame drawn off screen - into a render texture - takes
 * `display: false`: no labels, overlays, outlines or interaction, only what is drawn; `labels: false`
 * leaves out only the labels. A refine sample takes that: its picture has outlines, but its labels
 * are the ones the plain frame placed. A refine sample also takes `lightSample`, a point in the unit
 * square: each casting light is moved there across its size, its shadow sharp (refine.js sampleLight).
 * @param {Scene} scene
 * @param {Camera} camera
 * @param {{ display?: boolean, labels?: boolean, lightSample?: [number, number] | null, without?: Node[] | null, rehearse?: { dissolve?: boolean | Set<any> } | null, reuse?: FrameDescription | null }} [options]
 *   `without`: nodes left out with all under them, and no reflection probes used - a probe's own picture
 *   `reuse`: the frame this one replaces, whose draw items it takes over (see RECORDS above) - or null for
 *   the first of such frames, which keeps its own for the next. Left out, nothing is kept or taken
 *   `rehearse`: a frame of everything the scene could come to draw, for View.prepare() - hidden drawables
 *   and those a showFrom turns away too, nothing culled, an InstancedMesh with no instances yet; with
 *   `dissolve`, all of it part dissolved - or, given a set of nodes, only what is under those. Lights stay as they are: how many there are is compiled in
 * @returns {FrameDescription}
 */
export function collect(scene, camera, { display = true, labels = display, lightSample = null, without = null, rehearse = null, reuse } = {}) {
  // the draw items to take over: the old frame's, unless something still reads it (or it has gone already)
  const wasPool = pool, wasTaken = taken
  const old = reuse && !reuse.stale && !reuse.held && reuse.records ? reuse : null
  const before = old?.used ?? 0
  const chain = reuse === undefined ? undefined : reuse?.chain ?? { spare: [] }
  // held, so left as it is: this frame takes its place as the latest
  if (reuse && !old && !reuse.stale) reuse.passed = true
  // the old frame's own items; or, that one held or gone, those a held frame before it gave up
  const lists = old ? retire(old) : chain?.spare.pop() ?? null
  pool = reuse === undefined ? null : lists ? lists.records : []
  taken = 0
  // put back after: a frame collected while another is (a handler that draws) mustn't change this one's
  const wasRehearsing = rehearsing
  rehearsing = !!rehearse
  // a rehearsal of only some nodes dissolving: those
  const dissolving = rehearse?.dissolve instanceof Set ? rehearse.dissolve : null
  // how many nodes above the one being visited aren't shown: a rehearsal goes on into them
  let unseen = 0
  camera.updateWorld()
  const view = camera.viewMatrix
  const projection = camera.projectionMatrix
  const viewProjection = new Mat4().multiplyMatrices(projection, view)
  const planes = frustumPlanes(viewProjection)

  /** @type {FrameDescription} */
  const frame = {
    camera: { view, projection, viewProjection, position: camera.worldPosition, near: camera.near, far: camera.far, camera },
    lights: [],
    opaque: lists ? lists.opaque : [],
    transparent: lists ? lists.transparent : [],
    labels: [],
    background: scene.background,
    environment: scene.environment,
    environmentIntensity: scene.environmentIntensity,
    environmentRotation: scene.environmentRotation,
    backgroundBlur: scene.backgroundBlur,
    fog: scene.fog,
    stamp: nextStamp(),
    shadow: null,
    spotShadows: [],
    pointShadow: null,
    caustics: null,
    caps: [],
    stats: { drawn: 0, culled: 0 },
    time: 0,
    highlight: null,
    overlays: [],
    interactive: false,
    draggable: false,
    outlines: [],
    silhouettes: [],
    tooltips: false,
    solids: lists ? lists.solids : [],
    glassy: lists ? lists.glassy : [],
    cuts: new Map(),
    scene,
    stale: false,
    held: 0,
    passed: false,
    chain,
  }
  // lights in each limited group so far
  const inGroup = { directional: 0, punctual: 0, rect: 0 }
  // and those past the punctual limit that have a range
  let ranged = 0
  // what casts and receives shadows, found on the way - only looked at further when a light casts
  const found = candidates()
  // the solids under each capped clip
  /** @type {Map<FrameClip, DrawItem[]>} */
  const capped = new Map()

  /**
   * @param {any} node @param {FrameClip | null} clip the plane cutting this subtree, from above
   * @param {FrameOutline | null} outline the outline drawn round this subtree, from above
   * @param {number} left how much of this subtree is left, 1-0, by the dissolve of the nodes above
   * @param {FrameSilhouette | null} through the silhouette this subtree is shown through cover by, from above
   */
  // The lists taken over are filled from their start and cut to length once the scene is walked
  // (lengths): emptied first, an array gives its room up and grows again push by push - 150 KB of
  // garbage a frame for 5,000 meshes.
  const opaque = frame.opaque, transparent = frame.transparent, solids = frame.solids, glassy = frame.glassy
  let nOpaque = 0, nTransparent = 0, nSolids = 0, nGlassy = 0
  const lengths = () => {
    opaque.length = nOpaque
    transparent.length = nTransparent
    solids.length = nSolids
    glassy.length = nGlassy
  }
  const visit = (node, clip, outline, left, through) => {
    if (without && without.includes(node)) return
    // per-camera visibility decides what this frame draws, without touching the scene
    const shown = node.shownTo(camera)
    if (!shown) {
      if (!rehearsing) return
      unseen++
    }
    // the nearest clip cuts this subtree
    if (node.clip) clip = { plane: worldPlane(node), cap: node.clip.cap }
    // a dissolving node takes its share of what those above have left - but a rehearsal draws one that
    // has gone altogether as it will be when it comes back
    if (node.dissolve && !(rehearsing && node.dissolve >= 1)) left *= 1 - node.dissolve
    if (dissolving?.has(node)) left *= 0.5
    // what the view shows on top of the picture - outlines, overlays, interaction - only on screen
    if (display) {
      // an outline goes round everything under the node that asks for it
      if (node.outline) {
        outline = { color: node.outline.color, width: node.outline.width, occlude: node.outline.occlude, items: [] }
        frame.outlines.push(outline)
      }
      // and the nearest silhouette above shows everything under it through cover
      if (node.silhouette) frame.silhouettes.push(through = { color: node.silhouette.color, opacity: node.silhouette.opacity, items: [] })
      if (node.overlay) frame.overlays.push(node.overlay)
      if (node.onDrag) frame.interactive = frame.draggable = true
      if (node.tooltip) frame.interactive = frame.tooltips = true
      else if (node.highlight || node.pointerBits & 3) frame.interactive = true
    }
    // Text lays its glyphs out first - once its code is here; until then the frame asks for it
    if (node.isText && !node.prepare(camera)) frame.wantsText = true
    if (node.isDrawable) {
      const item = drawItem(node, view, planes, clip, 1 - left)
      const casts = node.castShadow && node.drawMode !== 'points' && node.drawMode !== 'lines'
      if (casts) {
        const c = found.casting++
        found.casters[c] = node
        found.clips[c] = clip
        found.dissolves[c] = 1 - left
        found.seen[c] = item
      }
      // what a ground shadow is of: solid meshes, not floors that only receive shadows
      if (node.drawMode === 'triangles' && (node.castShadow || !node.receiveShadow)) {
        const solid = !node.material.transparent
        // glass casts one too, if lighter: a glass on a table is seen to stand on it
        if (solid || node.material.transmission > 0) {
          if (solid) solids[nSolids++] = node
          else glassy[nGlassy++] = node
          if (clip || left < 1) frame.cuts.set(node, [clip, 1 - left])
        }
      }
      if (node.receiveShadow) {
        const r = found.receiving++
        found.receivers[r] = node
        found.receiverCaster[r] = casts ? found.casting - 1 : -1
      }
      if (item) {
        // point sprites with a map nearly always have soft alpha edges, so they blend too
        const blended = node.material.transparent || (node.drawMode === 'points' && node.material.map)
        if (blended) transparent[nTransparent++] = item
        else opaque[nOpaque++] = item
        if (outline && node.drawMode === 'triangles') outline.items.push(item)
        if (through && node.drawMode === 'triangles') through.items.push(item)
        if (item.clip?.cap && !blended) {
          const solids = capped.get(item.clip)
          if (solids) solids.push(item)
          else capped.set(item.clip, [item])
        }
        frame.stats.drawn++
        if (labels && node.labels) instanceLabels(node, viewProjection, view, projection[5], frame.labels)
      } else {
        frame.stats.culled++
      }
    } else if (node.isLabel) {
      if (!labels) {
        if (!shown) unseen--
        return
      }
      const position = node.worldPosition
      // a label under a dissolving node fades with it
      frame.labels.push({ key: node, node, index: null, text: node.text, content: node.content, style: node, fade: left < 1 ? (node.fade ?? 1) * left : node.fade, position, ...project(position, viewProjection, view, projection[5]) })
    } else if (node.lightKind) {
      // a light that isn't shown gives no light, rehearsal or not
      if (!unseen) addLight(/** @type {Light} */ (node))
    } else if (node.isReflectionProbe) {
      if (!unseen && !without) (frame.probes ??= []).push(frameProbe(node))
    }
    for (const child of node.children) visit(child, clip, outline, left, through)
    if (!shown) unseen--
  }

  /** A light, as its frame entry - unless its group is full. @param {any} node */
  const addLight = (node) => {
    const group = /** @type {'directional' | 'punctual' | 'rect' | null} */ (node.lightGroup)
    if (group && ++inGroup[group] > LIGHT_LIMITS[group]) {
      // a point or spot light too many, with a range: one of the many small ones, without a shadow
      if (group !== 'punctual' || !(node.range > 0)) return warnOnce(scene, OVER_LIMIT[group])
      if (++ranged > LIGHT_LIMITS.ranged) return warnOnce(scene, OVER_LIMIT.ranged)
      frame.lights.push({ ...node.toFrameLight(), group: 'ranged', castShadow: false, caustics: false })
      return
    }
    frame.lights.push(node.toFrameLight())
  }
  try {
    try {
      visit(scene, null, null, rehearse?.dissolve === true ? 0.5 : 1, null)
    } finally {
      rehearsing = wasRehearsing
      lengths()
    }
    if (frame.probes) placeInProbes(frame, frame.probes)
    frame.outlines = frame.outlines.filter((o) => o.items.length)
    frame.silhouettes = frame.silhouettes.filter((s) => s.items.length)
    for (const [clip, items] of capped) frame.caps.push(capOf(clip, items))
    // the shadows' casters the camera doesn't see are draw items too: made here, while the pool is this frame's
    shadowsOf(frame, found, view, scene, lightSample)
    if (pool) {
      frame.records = pool
      frame.used = taken
      // those the frame before filled in and this one didn't need: kept for a later frame, pointing at nothing
      for (let i = taken; i < before; i++) blank(pool[i])
    }
  } finally {
    // whatever happened, a draw item made after this - a ground shadow's, by the renderer - is its own
    pool = wasPool
    taken = wasTaken
  }

  release(found)
  sortDraws(frame)
  return frame
}

/**
 * @param {import('./scene/ReflectionProbe.js').ReflectionProbe} probe @returns {FrameProbe}
 */
function frameProbe(probe) {
  const p = probe.worldPosition, box = probe.bounds
  return { probe, position: [p.x, p.y, p.z], min: box ? [box.min.x, box.min.y, box.min.z] : null, max: box ? [box.max.x, box.max.y, box.max.z] : null }
}

/**
 * Each lit mesh's probe: the smallest box its middle is in, else a probe of the whole scene - of
 * those that serve it.
 * @param {FrameDescription} frame @param {FrameProbe[]} probes
 */
function placeInProbes(frame, probes) {
  const volume = (/** @type {FrameProbe} */ p) => (p.min && p.max ? (p.max[0] - p.min[0]) * (p.max[1] - p.min[1]) * (p.max[2] - p.min[2]) : Infinity)
  probes.sort((a, b) => volume(a) - volume(b))
  for (const p of probes) {
    if (!p.probe.serves) continue
    const serves = p.serves = new Set()
    for (const node of p.probe.serves) node.traverse((/** @type {any} */ n) => serves.add(n))
  }
  for (const list of [frame.opaque, frame.transparent]) {
    for (const item of list) {
      if (item.node.drawMode !== 'triangles' || item.material.unlit) continue
      // its bounding sphere's middle, where culling found one; else where it is placed
      const m = item.worldMatrix, known = item.reach !== undefined && item.reach >= 0
      const x = known ? /** @type {number} */ (item.x) : m[12], y = known ? /** @type {number} */ (item.y) : m[13], z = known ? /** @type {number} */ (item.z) : m[14]
      for (const p of probes) {
        if (p.serves && !p.serves.has(item.node)) continue
        if (!p.min || !p.max || (x >= p.min[0] && x <= p.max[0] && y >= p.min[1] && y <= p.max[1] && z >= p.min[2] && z <= p.max[2])) {
          item.probe = p
          break
        }
      }
    }
  }
}

/**
 * What casts and receives shadows, as the walk found them. There are thousands in a big scene, so
 * they are held as lists side by side, kept from frame to frame and written over, not as a list of
 * small objects made each frame.
 * @typedef {object} ShadowCandidates
 * @property {any[]} casters the nodes that cast
 * @property {(FrameClip | null)[]} clips each caster's clip
 * @property {number[]} dissolves how far each caster has dissolved
 * @property {(DrawItem | null)[]} seen each caster's draw item when the camera sees it, else null -
 *   shadowsOf then makes one for the shadow, without culling
 * @property {number} casting how many cast
 * @property {any[]} receivers the nodes that receive
 * @property {number[]} receiverCaster each receiver's place among the casters when it casts too (most
 *   solids do) - its box is the caster's - else -1
 * @property {number} receiving how many receive
 * @property {Box3[]} boxes shadowsOf's own: the world boxes of the casters drawn
 * @property {Box3[]} casterBoxes every caster's world box
 * @property {Box3[]} receiverBoxes every receiver's
 * @property {Box3[]} onlyBoxes those of the receivers that don't cast
 */

/** A rehearsal frame is being collected (collect's `rehearse`): drawItem culls nothing. */
let rehearsing = false

/** Candidates' lists not in use: one, unless a frame is collected while another is. @type {ShadowCandidates[]} */
const CANDIDATES = []

/** Lists for a walk to fill. @returns {ShadowCandidates} */
function candidates() {
  const found = CANDIDATES.pop() ?? { casters: [], clips: [], dissolves: [], seen: [], casting: 0, receivers: [], receiverCaster: [], receiving: 0, boxes: [], casterBoxes: [], receiverBoxes: [], onlyBoxes: [] }
  found.casting = found.receiving = 0
  return found
}

/** Hand a walk's lists back: they let go of the scene's nodes and are kept for the next walk. @param {ShadowCandidates} found */
function release(found) {
  const { casters, clips, seen, receivers } = found
  for (let i = 0; i < found.casting; i++) casters[i] = clips[i] = seen[i] = null
  for (let i = 0; i < found.receiving; i++) receivers[i] = null
  CANDIDATES.push(found)
}

/**
 * The frame's shadows - the sun's map, the spot and rect lights' tiles, a point light's cube - each
 * fitted round what casts into it and what receives, and the caustics glass throws in a light's
 * shadow. A refine sample's lights are moved to its point on them first (lightSample).
 * @param {FrameDescription} frame @param {ShadowCandidates} found @param {Mat4} view @param {Scene} scene
 * @param {[number, number] | null} lightSample
 */
function shadowsOf(frame, found, view, scene, lightSample) {
  const { casters, clips, dissolves, seen, casting, receivers, receiverCaster, boxes, casterBoxes, receiverBoxes, onlyBoxes } = found
  // one shadow map, for the first directional light that casts; it goes first, so the shader
  // knows which light the map belongs to
  const sun = frame.lights.findIndex((l) => l.kind === 'directional' && l.castShadow)
  // spot and rect lights share the spot shadows' tiles
  const spots = frame.lights.filter((l) => (l.kind === 'spot' || l.kind === 'rect') && l.castShadow)
  const points = frame.lights.filter((l) => l.kind === 'point' && l.castShadow)
  // what casts, with its world box - found once for every light fitted round it, into boxes kept from
  // frame to frame, as there can be thousands; nothing holds on to them
  // the lists of boxes are the walk's own, written over: each as long as what this frame put in it
  let drawn = 0
  if (sun >= 0 || spots.length || points.length) {
    for (let i = 0; i < casting; i++) {
      const n = casters[i]
      const box = casterBoxes[i] = n.expandBounds(worldBox(i))
      const item = seen[i] ?? drawItem(n, view, null, clips[i], dissolves[i])
      if (item) {
        SEEN[drawn] = item
        boxes[drawn++] = box
      }
    }
  }
  /** @type {DrawItem[]} */
  const items = firstOf(SEEN, drawn)
  if (boxes.length !== drawn) boxes.length = drawn
  if (lightSample && items.length) for (const light of [...(sun >= 0 ? [frame.lights[sun]] : []), ...spots]) sampleLight(light, lightSample)
  if (spots.length > SPOT_TILES) warnOnce(scene, `more than ${SPOT_TILES} spot and rect-area lights cast shadows - the extras don't`)
  if (points.length > 1) warnOnce(scene, 'more than one point light casts shadows - only the first does')
  // the receivers' world boxes, as two lists: all of them, and only those that don't cast (a receiver
  // that casts too shares its caster's box). A fit round every caster - the sun's, a point light's -
  // takes the second list, as a receiver that casts adds nothing to it; a spot light leaves its own
  // fitting out of its casters, so its fit takes the first
  const receiving = receiverBoxes, receivingOnly = onlyBoxes
  let all = 0, only = 0
  if (items.length) {
    for (let i = 0; i < found.receiving; i++) {
      const caster = receiverCaster[i]
      const box = receiving[all++] = caster >= 0 ? casterBoxes[caster] : receivers[i].expandBounds(worldBox(casting + i))
      if (caster < 0) receivingOnly[only++] = box
    }
  }
  if (receiving.length !== all) receiving.length = all
  if (receivingOnly.length !== only) receivingOnly.length = only
  if (items.length && points.length) {
    const light = points[0]
    const fit = fitPointShadow(/** @type {Vec3} */ (light.position), light.range ?? 0, boxes, receivingOnly)
    if (fit) {
      // each face draws only what it can see
      const faces = fit.viewProjections.map((viewProjection) => {
        const planes = frustumPlanes(viewProjection, SHADOW_PLANES)
        let n = 0
        for (let i = 0; i < items.length; i++) if (boxInFrustum(planes, boxes[i])) SEEN[n++] = items[i]
        return { viewProjection, casters: firstOf(SEEN, n) }
      })
      frame.pointShadow = { light, faces, near: fit.near, far: fit.far, texelAngle: fit.texelAngle }
    }
  }
  if (items.length && spots.length) {
    for (const light of spots.slice(0, SPOT_TILES)) {
      const at = /** @type {Vec3} */ (light.shadowFrom ?? light.position)
      // the light's own fitting - a lamp round it - doesn't shadow it. Not an instanced mesh: its box
      // is round all its instances (a city's, with a searchlight on one roof), and one instance can't
      // be left out of the map anyway
      const own = OWN, casting = CASTING
      let others = 0
      for (let i = 0; i < boxes.length; i++) {
        own[i] = !items[i].instances && boxes[i].containsPoint(at)
        if (!own[i]) casting[others++] = boxes[i]
      }
      casting.length = others
      // a spot's shadow looks along its cone; a rect light's, at what casts in front of it
      const direction = light.kind === 'rect' ? aimOver(at, /** @type {Vec3} */ (light.direction), casting) : /** @type {Vec3} */ (light.direction)
      const angle = light.kind === 'rect' ? coneOver(at, direction, casting) : /** @type {number} */ (light.angle)
      // a light alone has the whole map: twice the texels across
      const whole = spots.length === 1
      const fit = fitSpotShadow(at, direction, angle, light.range ?? 0, casting, receiving, whole ? SPOT_ATLAS_SIZE : SPOT_ATLAS_SIZE / 2)
      if (!fit) continue
      const planes = frustumPlanes(fit.viewProjection, SHADOW_PLANES)
      let n = 0
      for (let i = 0; i < items.length; i++) if (!own[i] && boxInFrustum(planes, boxes[i])) SEEN[n++] = items[i]
      light.shadowTile = frame.spotShadows.length
      frame.spotShadows.push({ light, tile: light.shadowTile, whole, viewProjection: fit.viewProjection, texelAngle: fit.texelAngle, near: fit.near, far: fit.far, casters: firstOf(SEEN, n) })
    }
  }
  if (items.length && sun >= 0) {
    const light = frame.lights[sun]
    const fit = fitShadow(/** @type {Vec3} */ (light.direction), boxes, receivingOnly, undefined, /** @type {any} */ (light.node).shadowBounds)
    if (fit) {
      frame.lights.splice(sun, 1)
      frame.lights.unshift(light)
      frame.shadow = { light, ...fit, casters: items }
    }
  }

  frame.caustics = items.length ? causticsOf(frame, items, boxes, found, view, scene) : null
}

/**
 * Sort the frame's draws: the opaque ones by renderOrder, then material variant, then each material's
 * draws together, front to back; the see-through ones by renderOrder, then back to front.
 * @param {FrameDescription} frame
 */
function sortDraws(frame) {
  // opaque: front to back lets the depth test reject hidden pixels early; grouping by material
  // variant keeps shader switches down. A material's features are found once for each kind it is
  // drawn as, however many items share it - as a number, kept for the frame (frameMask) and read
  // again by the renderer
  const stamp = /** @type {number} */ (frame.stamp)
  const variantOfItem = (/** @type {DrawItem} */ item) => {
    const kind = kindOf(item.node), m = item.material
    return variantOfMask(frameMask(m, kind, stamp), kind, !!m.shader)
  }
  // Within a variant, a material's draws go together: switching materials rebinds every map and sets
  // its uniforms again, and three materials of 1,000 boxes interleaved by depth bind 4,000 textures
  // a frame. Each material's group is placed by its nearest draw, and is front to back within. When
  // every draw has its own material the order is plain front to back.
  // Each material's keys are worked out once - its variant (for the kind it's first drawn as), its
  // number and its nearest draw - however many items share it. They are kept on a record of the
  // material's own (GROUPS) and set up again here each frame: a scene of a material a mesh would
  // otherwise make a table and a record a mesh, every frame
  const opaque = frame.opaque
  for (let i = 0; i < opaque.length; i++) {
    const item = opaque[i]
    let m = GROUPS.get(item.material)
    if (!m) GROUPS.set(item.material, m = { stamp: -1, kind: 'mesh', variant: 0, material: materialNumber(item.material), near: 0, others: null })
    if (m.stamp !== stamp) {
      m.stamp = stamp
      m.kind = kindOf(item.node)
      m.variant = variantNumber(variantOfItem(item))
      m.near = item.depth
      m.others = null
    } else if (item.depth < m.near) m.near = item.depth
    item.group = m
  }
  // each item pointed at its material's keys, then sorted where it is - no lookups while sorting, and
  // nothing made for each item
  for (let i = 0; i < opaque.length; i++) {
    const item = opaque[i], m = /** @type {DrawGroup} */ (item.group), kind = kindOf(item.node)
    if (m.kind === kind) continue
    // a material drawn as more than one kind (a mesh's and a points' both) has a variant for each
    const others = m.others ??= {}
    item.group = others[kind] ??= { stamp, kind, variant: variantNumber(variantOfItem(item)), material: m.material, near: m.near, others: null }
  }
  // the comparison answers -1, 0 or 1, not a difference of depths: a difference is a number made for
  // every comparison - tens of thousands a frame
  opaque.sort((x, y) => {
    const ox = x.node.renderOrder, oy = y.node.renderOrder
    if (ox !== oy) return ox < oy ? -1 : 1
    const a = /** @type {DrawGroup} */ (x.group), b = /** @type {DrawGroup} */ (y.group)
    if (a !== b) {
      if (a.variant !== b.variant) return a.variant < b.variant ? -1 : 1
      if (a.near !== b.near) return a.near < b.near ? -1 : 1
      if (a.material !== b.material) return a.material < b.material ? -1 : 1
    }
    return x.depth < y.depth ? -1 : x.depth > y.depth ? 1 : 0
  })
  // transparent: back to front so blending composes correctly
  frame.transparent.sort((x, y) => {
    const ox = x.node.renderOrder, oy = y.node.renderOrder
    if (ox !== oy) return ox < oy ? -1 : 1
    return x.depth > y.depth ? -1 : x.depth < y.depth ? 1 : 0
  })
  insideGlassFirst(frame.transparent, frame.opaque)
}

const corner = new Vec3(), glassBox = new Box3()
/** @type {DrawItem[]} */
const ordered = []
/** @type {Map<DrawItem, DrawItem[]>} */
const within = new Map()
/** A piece of glass's box in the world, into glassBox. @param {DrawItem} glass */
function boxOf(glass) {
  glassBox.makeEmpty()
  const b = glass.geometry.bounds, m = glass.worldMatrix
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? b.max.x : b.min.x, y = c & 2 ? b.max.y : b.min.y, z = c & 4 ? b.max.z : b.min.z
    glassBox.expandByXYZ(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14])
  }
}
/**
 * Is a draw inside the glass whose box is in glassBox: its middle in the box, and it the smaller?
 * @param {DrawItem} inner @param {DrawItem} glass
 */
function insideGlass(inner, glass) {
  const r = inner.reach ?? -1, reach = /** @type {number} */ (glass.reach)
  if (r <= 0 || r >= reach || inner.x === undefined) return false
  return glassBox.containsPoint(corner.set(inner.x, /** @type {number} */ (inner.y), /** @type {number} */ (inner.z)))
}
/**
 * Glass seen through glass, in the order that shows it (the renderer takes the picture behind again
 * for glass over glass). Back to front alone can't say: a drink's middle and its tumbler's are about
 * as far away. What is inside a shell - double-sided glass, a tumbler's wall - is drawn before it,
 * and the shell's near side bends it with the rest. What is inside a solid piece - ice in a drink -
 * is drawn after it, bending the piece in its turn: the piece's bend carries what is behind it right
 * through itself, and would carry what it holds out of place. Inside: its middle in the glass's box,
 * the smaller of the two, the same renderOrder - which still decides first.
 *
 * And each solid piece is marked with whether something not see-through is inside it (holds).
 * @param {DrawItem[]} items sorted @param {DrawItem[]} opaque
 */
function insideGlassFirst(items, opaque) {
  /** @type {DrawItem[] | null} */
  let glasses = null
  for (const item of items) {
    item.holds = false
    if ((item.reach ?? -1) > 0 && item.node.drawMode === 'triangles' && isGlass(item.material)) (glasses ??= []).push(item)
  }
  if (!glasses) return
  // the smallest glass each thing is inside
  /** @type {Map<DrawItem, DrawItem> | null} */
  let parents = null
  for (const glass of glasses) {
    boxOf(glass)
    if (!glass.material.doubleSided) glass.holds = opaque.some((o) => insideGlass(o, glass))
    if (items.length < 2) continue
    for (const inner of items) {
      if (inner === glass || inner.node.renderOrder !== glass.node.renderOrder || !insideGlass(inner, glass)) continue
      const has = (parents ??= new Map()).get(inner)
      if (!has || /** @type {number} */ (has.reach) > /** @type {number} */ (glass.reach)) parents.set(inner, glass)
    }
  }
  if (!parents) return
  for (const [inner, glass] of parents) {
    const list = within.get(glass)
    if (list) list.push(inner)
    else within.set(glass, [inner])
  }
  /** @param {DrawItem} item */
  const place = (item) => {
    const inner = within.get(item)
    // in the order they were sorted into: items is walked in it, and so were these gathered
    if (inner && item.material.doubleSided) inner.forEach(place)
    ordered.push(item)
    if (inner && !item.material.doubleSided) inner.forEach(place)
  }
  // gathered by walking the map, not items: put each glass's back in sorted order
  const at = new Map(items.map((item, i) => [item, i]))
  for (const list of within.values()) list.sort((x, y) => /** @type {number} */ (at.get(x)) - /** @type {number} */ (at.get(y)))
  for (const item of items) if (!parents.has(item)) place(item)
  for (let i = 0; i < ordered.length; i++) items[i] = ordered[i]
  ordered.length = 0
  within.clear()
}

/** Caustics are this many texels square. */
export const CAUSTIC_SIZE = 1024

/**
 * The caustic light's view, when a light asks for caustics and glass with thickness casts in its
 * shadow - fitted round that glass and as far again each way, where the bent light lands, and deep
 * enough for what receives it. Null otherwise.
 * @param {FrameDescription} frame @param {DrawItem[]} items what casts @param {Box3[]} boxes their world boxes
 * @param {ShadowCandidates} found what receives, each with its place among the casters, or -1 @param {Mat4} view @param {Scene} scene
 * @returns {CausticFrame | null}
 */
function causticsOf(frame, items, boxes, found, view, scene) {
  const asking = frame.lights.filter((l) => l.caustics && l.castShadow && (l.kind === 'directional' || l.kind === 'spot' || l.kind === 'rect'))
  if (!asking.length) return null
  if (asking.length > 1) warnOnce(scene, 'more than one light asks for caustics - only the first has them')
  const light = asking[0]
  // its shadow: the sun's map, or a spot tile
  const sun = light.kind === 'directional'
  if (sun ? frame.shadow?.light !== light : !((light.shadowTile ?? -1) >= 0)) return null
  // glass with thickness bends it; thin walls only tint its shadow
  // the region is each piece's box, grown each way by twice how far its light falls past it (a prism
  // throws it well past itself). Each piece is grown by its own reach, so glass spread over a room
  // covers that room, not as far again round all of it
  const region = new Box3()
  /** @type {DrawItem[]} */
  const glass = []
  // the biggest piece, for how far its light is followed and softened
  let grow = 0
  for (let i = 0; i < items.length; i++) {
    const m = items[i].material, b = boxes[i]
    if (!isGlass(m) || !(m.thickness > 0) || m.thinWalled || items[i].node.drawMode !== 'triangles' || b.isEmpty()) continue
    glass.push(items[i])
    // as far as its light can fall past it and spread: about its height, or half its thickness - a
    // pool's surface is flat but its light goes down to its floor - and a tenth of its width at least
    const w = items[i].worldMatrix
    const g = Math.max(b.max[1] - b.min[1], 0.5 * m.thickness * Math.hypot(w[0], w[1], w[2]), 0.1 * Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2]))
    grow = Math.max(grow, g)
    region.expandByXYZ(b.min[0] - 2 * g, b.min[1] - 2 * g, b.min[2] - 2 * g)
    region.expandByXYZ(b.max[0] + 2 * g, b.max[1] + 2 * g, b.max[2] + 2 * g)
  }
  if (!glass.length || region.isEmpty()) return null
  const size = region.getSize()
  // what it lands on: the solids, casting or only receiving
  /** @type {DrawItem[]} */
  const surfaces = items.filter((item) => !item.material.transparent)
  /** @type {Box3[]} */
  const landing = []
  for (let i = 0; i < found.receiving; i++) {
    const node = found.receivers[i]
    if (node.material.transparent || node.drawMode !== 'triangles') continue
    landing.push(node.expandBounds(new Box3()))
    if (found.receiverCaster[i] >= 0) continue
    const item = drawItem(node, view, null, null, 0)
    if (item) surfaces.push(item)
  }
  const direction = /** @type {Vec3} */ (light.direction)
  // the light's size spreads its caustics as it softens its shadow: by about its size times how far
  // the light falls past the glass over how far it came - in texels across the region
  const across = Math.max(size[0], size[1], size[2])
  const texel = across / CAUSTIC_SIZE
  const blurOf = (/** @type {number} */ world) => Math.min(24, Math.max(1.5, world / texel))
  // where bent light landed is blurred too, so a surface counts it a little way off, along the light
  const toleranceOf = (/** @type {number} */ blur) => (blur + 3) * texel
  if (sun) {
    const fit = fitShadow(direction, [region], landing, CAUSTIC_SIZE)
    if (!fit) return null
    // a sun's softness is an angle (SOFT_SPREAD at 1)
    const blur = blurOf(SOFT_SPREAD * softnessOf(light) * grow)
    return { light, tile: -1, viewProjection: fit.viewProjection, from: null, direction, reach: grow * 4, blur, tolerance: toleranceOf(blur), glass, surfaces }
  }
  const from = /** @type {Vec3} */ (light.shadowFrom ?? light.position)
  const fit = fitSpotShadow(from, direction, coneOver(from, direction, [region]), light.range ?? 0, [region], landing)
  if (!fit) return null
  const distance = Math.max(Math.hypot(...region.getCenter().sub(from)), 1e-3)
  // a rect light's size; a spot's softness, as its shadow's (SOFT_SPREAD of the gap at 1); a refine
  // sample's point on the light, none - the samples spread it
  const extent = light.hardShadow ? 0
    : light.kind === 'rect' ? 2 * Math.max(/** @type {Vec3} */ (light.halfWidth).len(), /** @type {Vec3} */ (light.halfHeight).len()) * grow / distance
      : 2 * SOFT_SPREAD * softnessOf(light) * grow
  const blur = blurOf(extent)
  return { light, tile: /** @type {number} */ (light.shadowTile), viewProjection: fit.viewProjection, from, direction, reach: grow * 4, blur, tolerance: toleranceOf(blur), glass, surfaces }
}

/** A drawable's kind of program. @param {any} node @returns {'mesh' | 'points' | 'lines'} */
const kindOf = drawKind

/**
 * A frame's solids (or another of its lists of them, such as its glass) as draw items, none culled -
 * for passes that see more than the camera does.
 * @param {FrameDescription} frame @param {any[]} [list] (default frame.solids)
 * @returns {DrawItem[]}
 */
export function solidItems(frame, list = frame.solids) {
  const items = []
  for (const node of list) {
    const cut = frame.cuts.size ? frame.cuts.get(node) : undefined
    const item = drawItem(node, frame.camera.view, null, cut ? cut[0] : null, cut ? cut[1] : 0)
    if (item) items.push(item)
  }
  return items
}

// a drawable's bounds' middle in the world, for drawItem
const CENTER = new Vec3()
const POSED = new Box3()
// each material variant a number, in the order first seen - drawn grouped by it
/** @type {Map<string, number>} */
const VARIANTS = new Map()
/** @param {string} variant */
const variantNumber = (variant) => {
  let n = VARIANTS.get(variant)
  if (n === undefined) VARIANTS.set(variant, n = VARIANTS.size)
  return n
}
// each material's place in the opaque order, kept and set up again by each frame's sort (sortDraws)
/** @type {WeakMap<object, DrawGroup>} */
const GROUPS = new WeakMap()
// each material a number, in the order first seen - its draws kept together
/** @type {WeakMap<object, number>} */
const MATERIALS = new WeakMap()
let materialsSeen = 0
/** @param {object} material */
const materialNumber = (material) => {
  let n = MATERIALS.get(material)
  if (n === undefined) MATERIALS.set(material, n = materialsSeen++)
  return n
}

/**
 * @param {Drawable} node @param {Mat4} view @param {Float32Array[] | null} planes null: no culling
 * @param {FrameClip | null} clip the plane cutting it
 * @param {number} dissolve how much of it has faded away, 0-1
 * @returns {DrawItem | null} null when culled, cut away whole, or dissolved right away
 */
function drawItem(node, view, planes, clip, dissolve) {
  if (dissolve >= 1) return null
  const { geometry, material, worldMatrix } = node
  const instances = isInstanced(node) ? /** @type {InstancedMesh} */ (node) : null
  if (instances && instances.count === 0 && !rehearsing) return null
  if (!geometry.vertexCount) return null

  // its local bounds - a skinned or morphed mesh's are those of its current pose
  const box = localBounds(node, POSED), lo = box.min, hi = box.max
  // the bounds' middle and reach, into a scratch vector - every drawable, every frame
  const center = CENTER.set((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2).applyMatrix4(worldMatrix)
  // lengths by hand: Math.hypot is slow, and makes a number each call - four a drawable, every frame
  const dx = hi[0] - lo[0], dy = hi[1] - lo[1], dz = hi[2] - lo[2]
  const radius = Math.sqrt(dx * dx + dy * dy + dz * dz) / 2
  const w = worldMatrix
  const scale = Math.sqrt(Math.max(w[0] * w[0] + w[1] * w[1] + w[2] * w[2], w[4] * w[4] + w[5] * w[5] + w[6] * w[6], w[8] * w[8] + w[9] * w[9] + w[10] * w[10]))
  // instanced meshes spread their copies anywhere, so they aren't culled as a whole; a shader hook
  // that moves vertices is culled by its padded bounds, or - without them - not at all
  const hooks = material.shader?.vertex ? material.shader : null
  const pad = hooks ? hooks.bounds : 0
  if (planes && !rehearsing && node.frustumCulled && !instances && pad !== null && !sphereInFrustum(planes, center, radius * scale + pad)) return null
  // all of it on the cut-away side of a clip - points and lines aren't cut, so they stay; Gaussian
  // splats are, by their centres
  const cuts = clip && (node.drawMode === 'triangles' || /** @type {any} */ (node).isSplats) ? clip : null
  if (cuts && !instances) {
    const p = cuts.plane
    if (p[0] * center[0] + p[1] * center[1] + p[2] * center[2] + p[3] > radius * scale) return null
  }

  // distance in front of the camera, along its view direction
  const depth = -(view[2] * center[0] + view[6] * center[1] + view[10] * center[2] + view[14])
  // its bounding sphere, kept for later culls - picking culls round the pointer
  const reach = !rehearsing && !instances && node.frustumCulled && typeof pad === 'number' ? radius * scale + pad : -1
  if (!pool) return { node, geometry, material, worldMatrix, instances, depth, clip: cuts, dissolve, x: center[0], y: center[1], z: center[2], reach, group: null }
  // one taken over from the frame before, every field written again - or a new one, kept for the next
  if (taken === pool.length) pool.push({ node, geometry, material, worldMatrix, instances, depth, clip: cuts, dissolve, x: center[0], y: center[1], z: center[2], reach, group: null })
  const item = pool[taken++]
  item.node = node
  item.geometry = geometry
  item.material = material
  item.worldMatrix = worldMatrix
  item.instances = instances
  item.depth = depth
  item.clip = cuts
  item.dissolve = dissolve
  item.x = center[0]
  item.y = center[1]
  item.z = center[2]
  item.reach = reach
  item.group = null
  item.probe = null
  return item
}

/** @typedef {{ records: DrawItem[], opaque: DrawItem[], transparent: DrawItem[], solids: any[], glassy: any[] }} FrameLists a frame's lists, handed to the next */

/**
 * A frame given up to the one that replaces it: marked stale, its lists of draw items emptied and
 * frozen, and those lists - with every item it made - handed over.
 * @param {FrameDescription} old
 * The lists keep what they held - and so their room: the frame that takes them writes over it from
 * the start and cuts them to length (collect's lengths).
 * @returns {FrameLists}
 */
function retire(old) {
  /** @type {FrameLists} */
  const lists = { records: /** @type {DrawItem[]} */ (old.records), opaque: old.opaque, transparent: old.transparent, solids: old.solids, glassy: old.glassy }
  // a list that isn't the frame's own to give - frozen, or swapped for another - isn't taken
  if (Object.isFrozen(lists.opaque)) lists.opaque = []
  if (Object.isFrozen(lists.transparent)) lists.transparent = []
  if (Object.isFrozen(lists.solids)) lists.solids = []
  if (Object.isFrozen(lists.glassy)) lists.glassy = []
  old.stale = true
  old.records = old.opaque = old.transparent = old.solids = old.glassy = old.spotShadows = old.outlines = old.silhouettes = old.caps = GONE
  old.shadow = old.pointShadow = old.caustics = null
  return lists
}

/** A draw item no frame is using: what it pointed at let go of, so a node taken out of the scene isn't kept by it. @param {any} item */
function blank(item) {
  item.node = item.geometry = item.material = item.worldMatrix = item.instances = item.clip = item.group = null
}

/**
 * Where a clip's cap goes: the middle of its solids' bounds, brought onto the plane, and how far
 * the cut can reach from there.
 * @param {FrameClip} clip @param {DrawItem[]} items
 * @returns {FrameCap}
 */
function capOf(clip, items) {
  const box = new Box3()
  for (const item of items) item.node.expandBounds(box)
  const c = box.getCenter(), p = clip.plane
  const off = p[0] * c[0] + p[1] * c[1] + p[2] * c[2] + p[3]
  const center = new Vec3(c[0] - p[0] * off, c[1] - p[1] * off, c[2] - p[2] * off)
  return { plane: clip.plane, color: /** @type {Color} */ (clip.cap), items, center, radius: box.getRadius() }
}

// a stable key per labelled node, so label elements survive from frame to frame
/** @type {WeakMap<object, number>} */
const ids = new WeakMap()
let nextId = 1
// each instance label's key, kept by node then set: the same string every frame, not one made again
/** @type {WeakMap<object, string[][]>} */
const LABEL_KEYS = new WeakMap()

/**
 * Labels for every instance or point that has text, from the node's `labels` option.
 * @param {any} node InstancedMesh or Points @param {Mat4} viewProjection @param {Mat4} view
 * @param {number} yScale the projection's vertical scale @param {FrameLabel[]} out
 */
function instanceLabels(node, viewProjection, view, yScale, out) {
  // several labels per instance: the first keeps the plain key, so a single set's labels don't change identity
  if (Array.isArray(node.labels)) {
    node.labels.forEach((labels, layer) => instanceLabelSet(node, labels, layer, viewProjection, view, yScale, out))
  } else instanceLabelSet(node, node.labels, 0, viewProjection, view, yScale, out)
}

/**
 * @param {any} node @param {any} labels one set of instance labels @param {number} layer its place in the list
 * @param {Mat4} viewProjection @param {Mat4} view @param {number} yScale @param {FrameLabel[]} out
 */
function instanceLabelSet(node, labels, layer, viewProjection, view, yScale, out) {
  const { worldMatrix: w } = node
  let id = ids.get(node)
  if (id === undefined) ids.set(node, id = nextId++)
  const instanced = isInstanced(node)
  const n = instanced ? node.count : node.geometry.drawnVertices
  let px = 0, py = 0, pz = 0
  if (instanced) {
    // where on each instance: the top centre or the centre of its geometry
    const box = node.geometry.bounds, c = box.getCenter()
    px = c[0]; py = labels.at === 'top' ? box.max[1] : c[1]; pz = c[2]
  }
  const data = Array.isArray(node.data) ? node.data : null
  const byRow = typeof labels.priority === 'function'
  let sets = LABEL_KEYS.get(node)
  if (!sets) LABEL_KEYS.set(node, sets = [])
  const keys = sets[layer] ??= []
  const m4 = viewProjection
  for (let i = 0; i < n; i++) {
    // an instance scaled to nothing is hidden, and so is its label
    if (instanced && hiddenInstance(node.instanceMatrices, i)) continue
    const row = data ? data[i] : null
    const text = labels.text(row, i)
    if (text === null || text === undefined || text === '') continue
    let x, y, z
    if (instanced) {
      const m = node.instanceMatrices, o = i * 16
      x = m[o] * px + m[o + 4] * py + m[o + 8] * pz + m[o + 12]
      y = m[o + 1] * px + m[o + 5] * py + m[o + 9] * pz + m[o + 13]
      z = m[o + 2] * px + m[o + 6] * py + m[o + 10] * pz + m[o + 14]
    } else {
      const p = node.geometry.positions
      x = p[i * 3]; y = p[i * 3 + 1]; z = p[i * 3 + 2]
    }
    const wx = w[0] * x + w[4] * y + w[8] * z + w[12], wy = w[1] * x + w[5] * y + w[9] * z + w[13], wz = w[2] * x + w[6] * y + w[10] * z + w[14]
    const position = new Vec3(wx, wy, wz)
    const style = byRow ? { ...labels, priority: labels.priority(row, i) } : labels
    // where it is on screen, as project() works it out - here in plain numbers: a label an instance,
    // every frame
    const cw = m4[3] * wx + m4[7] * wy + m4[11] * wz + m4[15]
    const nx = (m4[0] * wx + m4[4] * wy + m4[8] * wz + m4[12]) / cw, ny = (m4[1] * wx + m4[5] * wy + m4[9] * wz + m4[13]) / cw
    const nz = (m4[2] * wx + m4[6] * wy + m4[10] * wz + m4[14]) / cw
    const key = keys[i] ??= layer ? `${id}:${i}:${layer}` : `${id}:${i}`
    out.push({
      key, node, index: i, text: typeof text === 'string' ? text : String(text), style, position,
      ndc: /** @type {[number, number]} */ ([nx, ny]),
      depth: -(view[2] * wx + view[6] * wy + view[10] * wz + view[14]),
      visible: cw > 0 && Math.abs(nx) <= 1 && Math.abs(ny) <= 1 && Math.abs(nz) <= 1,
      scale: cw > 0 ? yScale / cw : 0,
    })
  }
}

/**
 * A label waiting to be zoomed in to: one with a minScale, smaller on screen than it.
 * @internal @param {{ scale: number, style: { minScale?: number | null } }} label
 * @param {number} halfHeight half the view's height, CSS pixels
 */
export function zoomedOut(label, halfHeight) {
  return !!label.style.minScale && label.scale * halfHeight < label.style.minScale
}

/**
 * Where a world position lands in normalised device coordinates (x, y and z, -1 to 1), and whether it
 * is in view: inside the edges, and between the near and far planes. Labels and view.project() both
 * place things with it.
 * @param {ArrayLike<number>} position @param {ArrayLike<number>} viewProjection
 * @returns {{ ndc: [number, number, number], visible: boolean }}
 */
export function toScreen(position, viewProjection) {
  const m = viewProjection
  const x = m[0] * position[0] + m[4] * position[1] + m[8] * position[2] + m[12]
  const y = m[1] * position[0] + m[5] * position[1] + m[9] * position[2] + m[13]
  const z = m[2] * position[0] + m[6] * position[1] + m[10] * position[2] + m[14]
  const w = m[3] * position[0] + m[7] * position[1] + m[11] * position[2] + m[15]
  const ndc = /** @type {[number, number, number]} */ ([x / w, y / w, z / w])
  return { ndc, visible: w > 0 && Math.abs(ndc[0]) <= 1 && Math.abs(ndc[1]) <= 1 && Math.abs(ndc[2]) <= 1 }
}

/**
 * A label's place on screen, and how far in front of the camera it is - along the view, in world
 * units, for both kinds of camera (an orthographic one's clip w is always 1).
 * @param {Vec3} position @param {Mat4} viewProjection @param {Mat4} view
 */
function project(position, viewProjection, view, yScale) {
  const { ndc, visible } = toScreen(position, viewProjection)
  const depth = -(view[2] * position[0] + view[6] * position[1] + view[10] * position[2] + view[14])
  // clip w at the point: its depth for a perspective camera, 1 for an orthographic one
  const m = viewProjection
  const w = m[3] * position[0] + m[7] * position[1] + m[11] * position[2] + m[15]
  return { ndc: /** @type {[number, number]} */ ([ndc[0], ndc[1]]), depth, visible, scale: w > 0 ? yScale / w : 0 }
}

/**
 * @internal The six planes of a view-projection matrix's frustum, each as a, b, c, d with its normal
 * pointing inwards. @param {ArrayLike<number>} m @param {Float32Array[]} [out] six planes to write over, for a set nothing keeps
 */
export function frustumPlanes(m, out) {
  const planes = out ?? [new Float32Array(4), new Float32Array(4), new Float32Array(4), new Float32Array(4), new Float32Array(4), new Float32Array(4)]
  // row 3 plus and minus rows 0, 1 and 2 - nothing made on the way: a shadowed frame asks for a set
  // for the camera, each spot light and each face of a point light's cube
  for (let i = 0; i < 6; i++) {
    const row = i >> 1, sign = i & 1 ? -1 : 1
    const x = m[3] + sign * m[row], y = m[7] + sign * m[4 + row], z = m[11] + sign * m[8 + row], w = m[15] + sign * m[12 + row]
    const len = Math.sqrt(x * x + y * y + z * z) || 1
    const p = planes[i]
    p[0] = x / len
    p[1] = y / len
    p[2] = z / len
    p[3] = w / len
  }
  return planes
}
// a set of planes for the shadows' culls, which nothing keeps
const SHADOW_PLANES = frustumPlanes(new Float32Array(16))
// and lists the shadows' fitting fills and drops: which casters are a light's own fitting, the boxes
// of the rest, and the casters a map draws - copied out at its true length (taken)
/** @type {boolean[]} */ const OWN = []
/** @type {Box3[]} */ const CASTING = []
/** @type {DrawItem[]} */ const SEEN = []
/** The first n of a list, as a list of its own: one array made, where pushing makes several as it grows. @template T @param {T[]} list @param {number} n @returns {T[]} */
const firstOf = (list, n) => list.slice(0, n)

/** @internal Is a sphere at least partly inside them? @param {Float32Array[]} planes @param {ArrayLike<number>} c @param {number} radius */
export function sphereInFrustum(planes, c, radius) {
  for (const p of planes) {
    if (p[0] * c[0] + p[1] * c[1] + p[2] * c[2] + p[3] < -radius) return false
  }
  return true
}

/**
 * Might a box be seen in a frustum - the sphere round it, as sphereInFrustum asks of
 * box.getCenter() and getRadius(), but worked out in plain numbers: no vector is made, for each
 * caster of each shadowing light, every frame.
 * @param {Float32Array[]} planes @param {Box3} box
 */
function boxInFrustum(planes, box) {
  let x = 0, y = 0, z = 0, radius = 0
  if (!box.isEmpty()) {
    const lo = box.min, hi = box.max
    x = (lo[0] + hi[0]) / 2
    y = (lo[1] + hi[1]) / 2
    z = (lo[2] + hi[2]) / 2
    const dx = hi[0] - lo[0], dy = hi[1] - lo[1], dz = hi[2] - lo[2]
    radius = Math.sqrt(dx * dx + dy * dy + dz * dz) / 2
  }
  for (let i = 0; i < planes.length; i++) {
    const p = planes[i]
    if (p[0] * x + p[1] * y + p[2] * z + p[3] < -radius) return false
  }
  return true
}

/**
 * A renderer that records frames instead of drawing them - for tests, doc-tests and server-side
 * checks. Same render() contract as the WebGL renderer.
 */
export class NullRenderer {
  /** @type {FrameDescription | null} */
  lastFrame = null
  frameCount = 0

  /**
   * Bring world matrices up to date and record what would be drawn. Doesn't run update handlers -
   * the View's loop (or your own) does that with scene.update(dt, t).
   * @param {Scene} scene @param {Camera} camera
   * @returns {FrameDescription}
   */
  render(scene, camera) {
    scene.updateWorldTree()
    return this.renderFrame(collect(scene, camera))
  }

  /** @internal @param {FrameDescription} frame @returns {FrameDescription} */
  renderFrame(frame) {
    this.lastFrame = frame
    this.frameCount++
    return frame
  }

  dispose() {}
}

