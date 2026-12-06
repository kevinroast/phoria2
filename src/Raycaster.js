import * as mat3 from './math/mat3.js'
import * as mat4 from './math/mat4.js'
import { Ray } from './value/Ray.js'
import { Vec3 } from './value/Vec3.js'
import { clipOwner, worldPlane } from './clip.js'
import { BVH_MIN_TRIANGLES, bvhOf, walk } from './geometry/bvh.js'
import { isInstanced } from './scene/kinds.js'
import { isDeformed, localBounds, posedPositions } from './scene/deform.js'
import { Box3 } from './value/Box3.js'

/** @import { Camera } from './scene/cameras.js' */
/** @import { Node } from './scene/Node.js' */
/** @import { InstancedMesh, Lines, Mesh, Points } from './scene/drawables.js' */

/** The section plane cutting what is being tested: world plane, and whether its cut faces are filled. @typedef {{ plane: Float32Array, cap: boolean }} Cut */
/** @internal What solids() reads of a drawn item. @typedef {{ node: Node, worldMatrix: Float32Array, instances: { count: number, instanceMatrices: Float32Array } | null, clip: { plane: Float32Array, cap: unknown } | null }} SolidItem */
/**
 * @internal Surfaces ready for many rays: a mesh, or every instance of an instanced one, with each
 * one's bounding sphere - x, y, z and radius, four numbers each in `spheres`. An instance's world
 * matrix (the node's times its own, at instance x 16 in `matrices`) is worked out only for a ray that
 * meets its sphere, so thousands of instances cost four numbers each, not a matrix and an object.
 * The spheres of every solid of one solids() call are in one array: this one's are `count` of them
 * from sphere `start`.
 * @typedef {{ node: any, world: Float32Array, matrices: Float32Array | null, spheres: Float32Array, start: number, count: number, cut: Cut | null }} Solid
 */

// Nodes are told apart by markers (drawMode, instanceMatrices) rather than instanceof, so picking
// doesn't pull every node class into an app's bundle.

/**
 * A pick result.
 * @typedef {object} Hit
 * @property {Node} node what was hit
 * @property {Vec3} point world position of the hit
 * @property {number} distance from the ray origin, world units
 * @property {Vec3 | null} normal world space face normal (meshes)
 * @property {number | null} face triangle index (meshes), vertex index (points), segment index (lines)
 * @property {number | null} instance instance index (InstancedMesh)
 * @property {[number, number] | null} uv texture coordinate at the hit (meshes with uvs)
 * @property {any} datum the node's data for what was hit: its row for an instance or point, or the
 *   node's own data (null when it has none)
 */

const inverse = new Float32Array(16)
const instanceWorld = new Float32Array(16)
// a solid instance's world matrix, worked out where a ray needs it (solids(), blocked())
const SCRATCH_WORLD = new Float32Array(16)
const a = new Vec3(), b = new Vec3(), c = new Vec3()
const localPlane = new Float32Array(4)
// a posed mesh's bounds, for the cheap rejection
const POSED_BOX = new Box3()

// The mesh test's working values, kept here so testing a mesh makes nothing - label occlusion tests
// thousands a frame. (Rays are cast one at a time: nothing here is in use by two tests at once.)
// The ray in the mesh's own space, and one triangle's answer:
const LOCAL = new Ray(), TRIANGLE = { t: 0, u: 0, v: 0 }
// what is being tested - its positions and index, and how:
// and the stretch of LOCAL that counts: the raycaster's near to far, in the mesh's own units
const TESTING = { p: /** @type {ArrayLike<number>} */ ([]), idx: /** @type {ArrayLike<number> | null} */ (null), cullBack: true, cut: false, tMin: 0, tMax: Infinity }
// the nearest triangle hit so far: how far along LOCAL, where on it, which, and its corners
const FOUND = { t: Infinity, u: 0, v: 0, face: -1, i0: 0, i1: 0, i2: 0 }
// where that is in the world, and the face's normal there (PLACED.normal: whether there is one)
const POINT = new Vec3(), NORMAL = new Vec3(), NORMAL_MATRIX = new Float32Array(9), PLACED = { normal: false }
// the camera's view-projection and its inverse, for an orthographic camera's rays
const VIEW_PROJECTION = new Float32Array(16)

/** Test triangle f of what TESTING names against LOCAL, for the tree's walk. @param {number} f @returns {number} the nearest hit so far */
function testTriangle(f) {
  tryTriangle(f)
  return FOUND.t
}

/**
 * Test triangle f of what TESTING names against LOCAL: FOUND is the nearest hit so far. It hands
 * nothing back - a distance returned from a function that isn't inlined is a number made at every
 * call, and a mesh's triangles tested one by one want none.
 * @param {number} f
 */
function tryTriangle(f) {
  const p = TESTING.p, idx = TESTING.idx
  const i0 = idx ? idx[f * 3] : f * 3, i1 = idx ? idx[f * 3 + 1] : f * 3 + 1, i2 = idx ? idx[f * 3 + 2] : f * 3 + 2
  a.set(p[i0 * 3], p[i0 * 3 + 1], p[i0 * 3 + 2])
  b.set(p[i1 * 3], p[i1 * 3 + 1], p[i1 * 3 + 2])
  c.set(p[i2 * 3], p[i2 * 3 + 1], p[i2 * 3 + 2])
  if (!LOCAL.hitTriangle(a, b, c, TESTING.cullBack, TRIANGLE)) return
  const t = TRIANGLE.t
  // nearer than near or past far isn't there: a further face of the same mesh may still be
  if (t < TESTING.tMin || t > TESTING.tMax) return
  // a hit on the cut-away side isn't there
  if (TESTING.cut) {
    const o = LOCAL.origin, d = LOCAL.direction
    if (localPlane[0] * (o[0] + d[0] * t) + localPlane[1] * (o[1] + d[1] * t) + localPlane[2] * (o[2] + d[2] * t) + localPlane[3] > 0) return
  }
  if (t < FOUND.t || (t === FOUND.t && f < FOUND.face)) {
    FOUND.t = t
    FOUND.u = TRIANGLE.u
    FOUND.v = TRIANGLE.v
    FOUND.face = f
    FOUND.i0 = i0
    FOUND.i1 = i1
    FOUND.i2 = i2
  }
}

/**
 * Does LOCAL miss a box - a mesh's bounds, in its own space? The slab test, with a hair of room so a
 * face lying in the box's side isn't lost to rounding. A bounding sphere fits a long thin shape (a
 * tall bar) badly: most rays through the sphere miss the shape, and this says so before its
 * triangles are tried.
 * @param {Box3} box
 */
function missesBox(box) {
  const o = LOCAL.origin, d = LOCAL.direction, lo = box.min, hi = box.max
  const room = 1e-5 * (hi[0] - lo[0] + hi[1] - lo[1] + hi[2] - lo[2]) + 1e-9
  let near = 0, far = Infinity
  for (let k = 0; k < 3; k++) {
    const inv = 1 / d[k]
    let t0 = (lo[k] - room - o[k]) * inv, t1 = (hi[k] + room - o[k]) * inv
    if (t0 > t1) {
      const t = t0
      t0 = t1
      t1 = t
    }
    // a ray along a slab's face gives NaN: neither test passes, and the slab narrows nothing
    if (t0 > near) near = t0
    if (t1 < far) far = t1
    if (near > far) return true
  }
  return false
}

// The grid across the screen that sortForScreen() sorts a solids() list's spheres into: for each
// cell, the spheres whose picture could cover any of it - so a ray through a point on screen is
// tested against the few in that point's cell, not all of them. GRID cells each way.
const GRID = 32
// where each cell's spheres start in CELL_SPHERES (one more than the cells: the last one's end)
const CELL_START = new Int32Array(GRID * GRID + 1)
let CELL_SPHERES = new Int32Array(1024)
// spheres that could be anywhere on screen: round the camera, or wider than half the grid
let EVERYWHERE = new Int32Array(64)
// each sphere's solid (its place in the list), and the cells it covers: x0, y0, x1, y1 - or x0 -1 for
// off screen, -2 for everywhere
let OWNER = new Int32Array(256), COVERS = new Int16Array(256 * 4)
// which raycaster's aim the grid is for, and how many spheres are everywhere; null when solids() has
// been called since
const SORTED = { by: /** @type {Raycaster | null} */ (null), everywhere: 0 }
const VIEW = new Float32Array(16)

// solids()' records and their spheres, kept between calls: a frame's solids are asked for every frame
/** @type {Solid[]} */
const SOLIDS = []
let SPHERES = new Float32Array(256 * 4)

/** The cut a node's nearest clip makes, or null. @param {Node | null} owner @returns {Cut | null} */
const cutBy = (owner) => (owner?.clip ? { plane: worldPlane(owner), cap: !!owner.clip.cap } : null)

/**
 * Finds what a ray hits, on the CPU - no GPU read-back, so it also works in tests. Meshes are
 * tested against their triangles after a bounding sphere check; points and lines within a
 * tolerance in world units.
 */
export class Raycaster {
  ray = new Ray()
  near = 0
  far = Infinity
  /** How close (world units) a ray must pass to a point or line to hit it. */
  threshold = 0.1
  /** The camera it was aimed from (setFromCamera): what showFrom hides from it can't be hit. @type {Camera | null} */
  camera = null

  /**
   * Aim the ray through a position on screen.
   * @param {ArrayLike<number>} ndc [x, y] in normalised device coordinates, -1 to 1 (y up)
   * @param {Camera} camera
   * @returns {this}
   */
  setFromCamera(ndc, camera) {
    return this.from(camera).through(ndc)
  }

  // the camera aimed from, as through() needs it: its world matrix; for a perspective one the four
  // numbers of its projection a ray's direction comes from, for an orthographic one the inverse of
  // its view-projection (and whether that could be found)
  #eye = new Float32Array(16)
  #lens = new Float32Array(4)
  #unproject = new Float32Array(16)
  #orthographic = false
  #aimed = false

  /**
   * @internal Aim from a camera, for many rays through it: the camera is brought up to date and its
   * matrices read once, here - through() then makes nothing. setFromCamera() is the two together.
   * @param {Camera} camera
   * @returns {this}
   */
  from(camera) {
    camera.updateWorld()
    this.camera = camera
    this.#orthographic = camera.isOrthographic
    this.#eye.set(camera.worldMatrix)
    const p = camera.projectionMatrix
    this.#lens[0] = p[0]
    this.#lens[1] = p[5]
    if (this.#orthographic) {
      this.#lens[2] = p[12]
      this.#lens[3] = p[13]
      mat4.multiply(VIEW_PROJECTION, p, camera.viewMatrix)
      this.#aimed = !!mat4.invert(this.#unproject, VIEW_PROJECTION)
    } else {
      this.#lens[2] = p[8]
      this.#lens[3] = p[9]
      this.#aimed = true
    }
    return this
  }

  /**
   * @internal Sort a solids() list's spheres into a grid across the screen as the camera from() aimed
   * from sees them, for blocked() given where on screen its ray goes: it then tests only the spheres
   * that could cover that point. Worth it for many rays - a label each on hundreds of bars is
   * hundreds of rays against hundreds of spheres. Each sphere's place on screen is taken with room
   * to spare: never smaller than its picture, so no sphere a ray could meet is left out.
   * @param {Solid[]} solids from Raycaster.solids(), not since called again
   * @returns {this}
   */
  sortForScreen(solids) {
    SORTED.by = null
    if (!this.#aimed || !mat4.invert(VIEW, this.#eye)) return this
    let total = 0
    for (let k = 0; k < solids.length; k++) total = Math.max(total, solids[k].start + solids[k].count)
    if (OWNER.length < total) {
      OWNER = new Int32Array(Math.max(total, OWNER.length * 2))
      COVERS = new Int16Array(OWNER.length * 4)
    }
    const l = this.#lens, orthographic = this.#orthographic
    CELL_START.fill(0)
    let everywhere = 0
    // first: where each sphere is on screen, and how many each cell will hold
    for (let k = 0; k < solids.length; k++) {
      const s = solids[k], spheres = s.spheres
      for (let i = 0, g = s.start, at = g * 4; i < s.count; i++, g++, at += 4) {
        OWNER[g] = k
        const cx = spheres[at], cy = spheres[at + 1], cz = spheres[at + 2], r = spheres[at + 3]
        // its centre as the camera sees it: x right, y up, and how far in front
        const x = VIEW[0] * cx + VIEW[4] * cy + VIEW[8] * cz + VIEW[12]
        const y = VIEW[1] * cx + VIEW[5] * cy + VIEW[9] * cz + VIEW[13]
        const depth = -(VIEW[2] * cx + VIEW[6] * cy + VIEW[10] * cz + VIEW[14])
        let x0, x1, y0, y1
        if (orthographic) {
          x0 = l[0] * (x - r) + l[2]
          x1 = l[0] * (x + r) + l[2]
          y0 = l[1] * (y - r) + l[3]
          y1 = l[1] * (y + r) + l[3]
        } else if (depth - r <= 1e-6) {
          // round the camera, or reaching back past it: it could be anywhere
          COVERS[at] = -2
          everywhere++
          continue
        } else {
          // the furthest left and right any of it can show: its edge over the depth that spreads it most
          const near = depth - r, far = depth + r
          x0 = l[0] * (x - r) / (x - r >= 0 ? far : near) - l[2]
          x1 = l[0] * (x + r) / (x + r >= 0 ? near : far) - l[2]
          y0 = l[1] * (y - r) / (y - r >= 0 ? far : near) - l[3]
          y1 = l[1] * (y + r) / (y + r >= 0 ? near : far) - l[3]
        }
        if (!(x1 >= -1 && x0 <= 1 && y1 >= -1 && y0 <= 1)) {
          // off screen (or not a number: counted as everywhere, to be safe)
          const lost = Number.isNaN(x0 + x1 + y0 + y1)
          COVERS[at] = lost ? -2 : -1
          if (lost) everywhere++
          continue
        }
        const c0 = Math.max(0, Math.floor((x0 * 0.5 + 0.5) * GRID)), c1 = Math.min(GRID - 1, Math.floor((x1 * 0.5 + 0.5) * GRID))
        const r0 = Math.max(0, Math.floor((y0 * 0.5 + 0.5) * GRID)), r1 = Math.min(GRID - 1, Math.floor((y1 * 0.5 + 0.5) * GRID))
        if ((c1 - c0 + 1) * (r1 - r0 + 1) > GRID * GRID / 2) {
          COVERS[at] = -2
          everywhere++
          continue
        }
        COVERS[at] = c0
        COVERS[at + 1] = r0
        COVERS[at + 2] = c1
        COVERS[at + 3] = r1
        for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) CELL_START[row * GRID + col + 1]++
      }
    }
    // each cell's start: the running total
    for (let cell = 0; cell < GRID * GRID; cell++) CELL_START[cell + 1] += CELL_START[cell]
    const entries = CELL_START[GRID * GRID]
    if (CELL_SPHERES.length < entries) CELL_SPHERES = new Int32Array(Math.max(entries, CELL_SPHERES.length * 2))
    if (EVERYWHERE.length < everywhere) EVERYWHERE = new Int32Array(Math.max(everywhere, EVERYWHERE.length * 2))
    // then each sphere into its cells - filled from each cell's start, which is put back after
    let wide = 0
    for (let g = 0, at = 0; g < total; g++, at += 4) {
      const c0 = COVERS[at]
      if (c0 === -1) continue
      if (c0 === -2) {
        EVERYWHERE[wide++] = g
        continue
      }
      const r0 = COVERS[at + 1], c1 = COVERS[at + 2], r1 = COVERS[at + 3]
      for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) CELL_SPHERES[CELL_START[row * GRID + col]++] = g
    }
    for (let cell = GRID * GRID; cell > 0; cell--) CELL_START[cell] = CELL_START[cell - 1]
    CELL_START[0] = 0
    SORTED.by = this
    SORTED.everywhere = everywhere
    return this
  }

  /**
   * @internal The ray through a position on screen, from the camera from() aimed from.
   * @param {ArrayLike<number>} ndc [x, y] in normalised device coordinates, -1 to 1 (y up)
   * @returns {this}
   */
  through(ndc) {
    if (!this.#aimed) return this
    const { origin, direction } = this.ray
    if (this.#orthographic) {
      // parallel rays: from the near plane, straight through to the far one
      const inv = this.#unproject
      origin.set(ndc[0], ndc[1], -1).applyMatrix4(inv)
      direction.set(ndc[0], ndc[1], 1).applyMatrix4(inv).sub(origin).normalize()
      return this
    }
    // from the camera along the pixel's line of sight, worked out in the camera's own space and
    // turned to the world - exact whatever the near and far planes (far: Infinity included)
    const l = this.#lens, m = this.#eye
    const x = (ndc[0] + l[2]) / l[0], y = (ndc[1] + l[3]) / l[1]
    origin.set(m[12], m[13], m[14])
    direction.set(m[0] * x + m[4] * y - m[8], m[1] * x + m[5] * y - m[9], m[2] * x + m[6] * y - m[10]).normalize()
    return this
  }

  /**
   * Everything the ray hits, nearest first. Invisible and unpickable nodes (and their children)
   * are skipped, and so are those showFrom hides from the camera it was aimed from - only what is
   * drawn is hit. World matrices are brought up to date first.
   * @param {Node | Node[]} targets
   * @returns {Hit[]}
   */
  intersect(targets) {
    /** @type {Hit[]} */
    const hits = []
    for (const target of [targets].flat()) {
      target.updateWorld()
      // a clip above the target cuts it too
      this.#visit(target, hits, cutBy(clipOwner(target.parent)))
    }
    return hits.filter((h) => h.distance >= this.near && h.distance <= this.far).sort((x, y) => x.distance - y.distance)
  }

  /** @internal
   * The surfaces among what a frame drew that the ray meets, nearest first - its triangles, instanced
   * or not, cut as they were drawn. For questions about the picture just drawn, such as whether a
   * label is hidden behind something: what was drawn is the answer, pickable or not.
   * @param {import('./frame.js').DrawItem[]} items
   * @returns {Hit[]}
   */
  intersectDrawn(items) {
    /** @type {Hit[]} */
    const hits = []
    for (const item of items) {
      const n = /** @type {any} */ (item.node)
      if (n.drawMode !== 'triangles') continue
      const cut = item.clip ? { plane: item.clip.plane, cap: !!item.clip.cap } : null
      if (item.instances) {
        for (let i = 0; i < item.instances.count; i++) {
          mat4.multiply(instanceWorld, item.worldMatrix, item.instances.instanceMatrices.subarray(i * 16, i * 16 + 16))
          this.#mesh(n, instanceWorld, i, hits, cut)
        }
      } else this.#mesh(n, item.worldMatrix, null, hits, cut)
    }
    return hits.filter((h) => h.distance >= this.near && h.distance <= this.far).sort((x, y) => x.distance - y.distance)
  }

  /** @internal
   * The solid surfaces of a frame's draw list, ready for many rays: each mesh's and each instance's
   * bounding sphere worked out once, rather than once per ray - for label occlusion, which casts a ray
   * per label.
   * The list and its records are kept and used again by the next call: read it before then. Each
   * item's world matrix is the item's own, not a copy - for a frame just drawn, as it was drawn.
   * @param {SolidItem[]} items @param {SolidItem[]} [more] a second list, as a frame has its see-through things
   * @returns {Solid[]}
   */
  static solids(items, more) {
    SORTED.by = null
    let n = 0, spheres = 0
    for (let list = 0; list < 2; list++) {
      const from = list ? more : items
      if (!from) continue
      for (let k = 0; k < from.length; k++) {
        const item = from[k], node = /** @type {any} */ (item.node)
        if (node.drawMode !== 'triangles' || !node.geometry.vertexCount) continue
        // as it is posed now: a skinned character walked off its bind pose still hides what is behind it
        const box = localBounds(node, POSED_BOX), empty = box.isEmpty(), lo = box.min, hi = box.max
        const cx = empty ? 0 : (lo[0] + hi[0]) / 2, cy = empty ? 0 : (lo[1] + hi[1]) / 2, cz = empty ? 0 : (lo[2] + hi[2]) / 2
        const dx = hi[0] - lo[0], dy = hi[1] - lo[1], dz = hi[2] - lo[2]
        const radius = empty ? 0 : Math.sqrt(dx * dx + dy * dy + dz * dz) / 2
        const world = item.worldMatrix
        const matrices = item.instances ? item.instances.instanceMatrices : null
        const count = item.instances ? item.instances.count : 1
        if ((spheres + count) * 4 > SPHERES.length) {
          const grown = new Float32Array(Math.max((spheres + count) * 4, SPHERES.length * 2))
          grown.set(SPHERES)
          SPHERES = grown
        }
        for (let i = 0; i < count; i++) {
          const m = matrices ? mat4.multiply(SCRATCH_WORLD, world, matrices, i * 16) : world, o = (spheres + i) * 4
          SPHERES[o] = m[0] * cx + m[4] * cy + m[8] * cz + m[12]
          SPHERES[o + 1] = m[1] * cx + m[5] * cy + m[9] * cz + m[13]
          SPHERES[o + 2] = m[2] * cx + m[6] * cy + m[10] * cz + m[14]
          SPHERES[o + 3] = radius * Math.sqrt(Math.max(m[0] * m[0] + m[1] * m[1] + m[2] * m[2], m[4] * m[4] + m[5] * m[5] + m[6] * m[6], m[8] * m[8] + m[9] * m[9] + m[10] * m[10]))
        }
        const solid = SOLIDS[n] ??= { node, world, matrices, spheres: SPHERES, start: 0, count: 0, cut: null }
        solid.node = node
        solid.world = world
        solid.matrices = matrices
        solid.start = spheres
        solid.count = count
        // a cut is rare: its record is made when there is one
        solid.cut = item.clip ? { plane: item.clip.plane, cap: !!item.clip.cap } : null
        spheres += count
        n++
      }
    }
    // the records beyond this call's let go of what they held; every one reads the array as it is now
    for (let k = n; k < SOLIDS.length; k++) {
      SOLIDS[k].node = null
      SOLIDS[k].matrices = null
      SOLIDS[k].cut = null
    }
    SOLIDS.length = n
    for (let k = 0; k < n; k++) SOLIDS[k].spheres = SPHERES
    return SOLIDS
  }

  /** @internal
   * Whether the ray meets any of these solids nearer than `distance` - the first one found settles it,
   * so nothing is sorted. One node, or one instance of it, can be left out: what a label is on.
   * @param {Solid[]} solids from Raycaster.solids() @param {number} distance
   * @param {Node | null} [skip] @param {number | null} [skipInstance] null for the whole node
   * @param {ArrayLike<number> | null} [ndc] where on screen the ray goes (as through() took it): with
   *   the solids sorted for the screen (sortForScreen), only those that could be there are tested
   * @returns {boolean}
   */
  blocked(solids, distance, skip = null, skipInstance = null, ndc = null) {
    if (ndc && SORTED.by === this && ndc[0] >= -1 && ndc[0] <= 1 && ndc[1] >= -1 && ndc[1] <= 1) {
      for (let e = 0; e < SORTED.everywhere; e++) {
        const g = EVERYWHERE[e], s = solids[OWNER[g]]
        if (this.#blocks(s, g - s.start, distance, skip, skipInstance)) return true
      }
      const col = Math.min(GRID - 1, Math.floor((ndc[0] * 0.5 + 0.5) * GRID)), row = Math.min(GRID - 1, Math.floor((ndc[1] * 0.5 + 0.5) * GRID))
      const cell = row * GRID + col
      for (let e = CELL_START[cell], end = CELL_START[cell + 1]; e < end; e++) {
        const g = CELL_SPHERES[e], s = solids[OWNER[g]]
        if (this.#blocks(s, g - s.start, distance, skip, skipInstance)) return true
      }
      return false
    }
    for (let k = 0; k < solids.length; k++) {
      const s = solids[k]
      // what the label is on, when that is the whole node
      if (s.node === skip && (skipInstance === null || !s.matrices)) continue
      for (let i = 0; i < s.count; i++) if (this.#blocks(s, i, distance, skip, skipInstance)) return true
    }
    return false
  }

  /**
   * Does one sphere's solid - a mesh, or instance i of one - block the ray nearer than a distance?
   * @param {Solid} s @param {number} i @param {number} distance
   * @param {Node | null} skip @param {number | null} skipInstance
   */
  #blocks(s, i, distance, skip, skipInstance) {
    // what the label is on: the whole node, or just the one instance
    if (s.node === skip && (skipInstance === null || !s.matrices || i === skipInstance)) return false
    // its bounding sphere first: missed, or wholly beyond the distance or behind the ray, it can't block
    const o = this.ray.origin, d = this.ray.direction, spheres = s.spheres, at = (s.start + i) * 4
    const x = spheres[at] - o[0], y = spheres[at + 1] - o[1], z = spheres[at + 2] - o[2], r = spheres[at + 3]
    const along = x * d[0] + y * d[1] + z * d[2]
    const off = x * x + y * y + z * z - along * along, r2 = r * r
    if (off > r2) return false
    const half = Math.sqrt(r2 - off)
    if (along - half > distance || along + half < 0) return false
    // then its triangles - the sphere already tested, and only how far the nearest hit is wanted:
    // no record of the hit is made
    const world = s.matrices ? mat4.multiply(SCRATCH_WORLD, s.world, s.matrices, i * 16) : s.world
    return this.#nearest(s.node, world, s.cut, true) && this.#place(world, s.cut) < distance
  }

  /** @internal
   * Where the ray meets one instance, point or segment of a drawable - the CPU half of GPU picking,
   * which finds what is under the pointer and leaves the exact point, face and uv to this.
   * @param {Node} node a Mesh, InstancedMesh, Points or Lines
   * @param {number} element the instance, point or segment (ignored for a plain Mesh)
   * @returns {Hit | null}
   */
  intersectElement(node, element) {
    node.updateWorld()
    const n = /** @type {any} */ (node)
    /** @type {Hit[]} */
    const hits = []
    const cut = cutBy(clipOwner(node))
    if (n.drawMode === 'triangles' && isInstanced(n)) {
      if (element >= n.count) return null
      mat4.multiply(instanceWorld, n.worldMatrix, n.instanceMatrices.subarray(element * 16, element * 16 + 16))
      this.#mesh(n, instanceWorld, element, hits, cut)
    } else if (n.drawMode === 'triangles') {
      this.#mesh(n, n.worldMatrix, null, hits, cut)
    } else if (n.drawMode === 'points') {
      const p = n.geometry.positions
      if (element >= n.geometry.drawnVertices) return null
      const point = new Vec3(p[element * 3], p[element * 3 + 1], p[element * 3 + 2]).applyMatrix4(n.worldMatrix)
      hits.push({ node: n, point, distance: point.distanceTo(this.ray.origin), normal: null, face: element, instance: null, uv: null, datum: n.datumAt(element) })
    } else if (n.drawMode === 'lines') {
      const g = n.geometry, p = g.positions, idx = g.indices
      const i0 = idx ? idx[element * 2] : element * 2, i1 = idx ? idx[element * 2 + 1] : element * 2 + 1
      if (i1 >= g.vertexCount) return null
      a.set(p[i0 * 3], p[i0 * 3 + 1], p[i0 * 3 + 2]).applyMatrix4(n.worldMatrix)
      b.set(p[i1 * 3], p[i1 * 3 + 1], p[i1 * 3 + 2]).applyMatrix4(n.worldMatrix)
      const { t } = this.ray.distanceSqToSegment(a, b)
      hits.push({ node: n, point: this.ray.at(t), distance: t, normal: null, face: element, instance: null, uv: null, datum: n.datumAt(element) })
    }
    return hits[0] ?? null
  }

  /** @param {Node} node @param {Hit[]} hits @param {Cut | null} cut the plane cutting this subtree, from above */
  #visit(node, hits, cut) {
    if (!(this.camera ? node.shownTo(this.camera) : node.visible) || !node.pickable) return
    if (node.clip) cut = cutBy(node)
    const n = /** @type {any} */ (node)
    if (n.drawMode === 'triangles' && isInstanced(n)) {
      for (let i = 0; i < n.count; i++) {
        mat4.multiply(instanceWorld, n.worldMatrix, n.instanceMatrices.subarray(i * 16, i * 16 + 16))
        this.#mesh(n, instanceWorld, i, hits, cut)
      }
    } else if (n.drawMode === 'triangles') {
      this.#mesh(n, n.worldMatrix, null, hits, cut)
    } else if (n.drawMode === 'points') {
      this.#points(n, hits)
    } else if (n.drawMode === 'lines') {
      this.#lines(n, hits)
    }
    for (const child of node.children) this.#visit(child, hits, cut)
  }

  /**
   * @param {Mesh} mesh @param {Float32Array} world @param {number | null} instance @param {Hit[]} hits
   * @param {Cut | null} [cut] a hit on the cut-away side doesn't count; with a cap, the backs of faces
   *   seen through the cut can be hit
   */
  #mesh(mesh, world, instance, hits, cut = null) {
    if (!this.#nearest(mesh, world, cut, false)) return
    const distance = this.#place(world, cut)
    const g = mesh.geometry, best = FOUND, bestFace = FOUND.face
    const point = POINT.clone(), normal = PLACED.normal ? NORMAL.clone() : null

    /** @type {[number, number] | null} */
    let uv = null
    if (g.uvs) {
      const w = 1 - best.u - best.v, t = g.uvs
      uv = [
        w * t[best.i0 * 2] + best.u * t[best.i1 * 2] + best.v * t[best.i2 * 2],
        w * t[best.i0 * 2 + 1] + best.u * t[best.i1 * 2 + 1] + best.v * t[best.i2 * 2 + 1],
      ]
    }
    // a row per vertex (a surface): the row of the hit triangle's nearest corner
    let datum = mesh.datumAt(instance)
    if (instance === null && Array.isArray(mesh.data) && mesh.data.length === g.vertexCount) {
      const w0 = 1 - best.u - best.v
      datum = mesh.data[w0 >= best.u && w0 >= best.v ? best.i0 : best.u >= best.v ? best.i1 : best.i2] ?? null
    }
    hits.push({ node: mesh, point, distance, normal, face: bestFace, instance, uv, datum })
  }

  /**
   * The nearest of a mesh's triangles the ray meets, into FOUND - and LOCAL and TESTING left as the
   * test had them, for #place. Nothing is made: every working value is this module's.
   * @param {Mesh} mesh @param {Float32Array} world its world matrix, or an instance's
   * @param {Cut | null} cut a hit on the cut-away side doesn't count; with a cap, the backs of faces
   *   seen through the cut can be hit
   * @param {boolean} sphereTested the ray is already known to meet its bounding sphere
   * @returns {boolean} whether it met one
   */
  #nearest(mesh, world, cut, sphereTested) {
    const g = mesh.geometry
    if (!g.vertexCount) return false
    // a skinned or morphed mesh is hit where it is posed now, not as it was modelled
    const deformed = isDeformed(mesh)
    const box = localBounds(mesh, POSED_BOX), empty = box.isEmpty()
    if (!sphereTested) {
      // cheap rejection first: the sphere round its bounds
      const lo = box.min, hi = box.max
      if (empty) a.set(0, 0, 0)
      else a.set((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2)
      a.applyMatrix4(world)
      const dx = hi[0] - lo[0], dy = hi[1] - lo[1], dz = hi[2] - lo[2]
      const radius = empty ? 0 : Math.sqrt(dx * dx + dy * dy + dz * dz) / 2
      const scale = Math.sqrt(Math.max(world[0] * world[0] + world[1] * world[1] + world[2] * world[2], world[4] * world[4] + world[5] * world[5] + world[6] * world[6], world[8] * world[8] + world[9] * world[9] + world[10] * world[10]))
      if (this.ray.intersectSphere(a, radius * scale) === null) return false
    }
    if (!mat4.invert(inverse, world)) return false

    // test in the mesh's own space: the ray taken there, as Ray.applyMatrix4 takes one - its direction
    // made a unit again, so a distance along it is the mesh's, not the world's
    const o = this.ray.origin, d = this.ray.direction
    LOCAL.origin.set(o[0], o[1], o[2]).applyMatrix4(inverse)
    LOCAL.direction.set(o[0] + d[0], o[1] + d[1], o[2] + d[2]).applyMatrix4(inverse).sub(LOCAL.origin).normalize()
    // near and far along it: a unit of LOCAL is this long in the world
    const ld = LOCAL.direction
    const k = Math.hypot(world[0] * ld[0] + world[4] * ld[1] + world[8] * ld[2], world[1] * ld[0] + world[5] * ld[1] + world[9] * ld[2], world[2] * ld[0] + world[6] * ld[1] + world[10] * ld[2]) || 1
    TESTING.tMin = this.near / k
    TESTING.tMax = this.far / k
    // its box next: a ray through the sphere of a long thin shape mostly misses the shape
    if (!empty && missesBox(box)) return false
    TESTING.p = deformed ? posedPositions(/** @type {any} */ (mesh)) : g.positions
    TESTING.idx = g.indices
    // a cap shows the backs of faces through the cut, so they can be hit too
    TESTING.cullBack = !mesh.material.doubleSided && !cut?.cap
    TESTING.cut = !!cut
    // the plane in the mesh's own space: [n, d] times the world matrix
    if (cut) for (let j = 0; j < 4; j++) localPlane[j] = cut.plane[0] * world[j * 4] + cut.plane[1] * world[j * 4 + 1] + cut.plane[2] * world[j * 4 + 2] + cut.plane[3] * world[j * 4 + 3]
    FOUND.t = Infinity
    FOUND.face = -1
    const triangles = Math.floor(g.drawnCount / 3)
    // big meshes through their tree - built from the modelled shape, so not a posed one; small ones,
    // and posed ones, a triangle at a time
    if (triangles >= BVH_MIN_TRIANGLES && !deformed) walk(bvhOf(g, triangles), LOCAL.origin, LOCAL.direction, testTriangle)
    else for (let f = 0; f < triangles; f++) tryTriangle(f)
    return FOUND.t !== Infinity
  }

  /**
   * Where the hit #nearest found is in the world, into POINT, and the face's normal there into NORMAL
   * (PLACED.normal: whether it has one) - and how far from the ray's origin that is.
   * @param {Float32Array} world @param {Cut | null} cut
   * @returns {number}
   */
  #place(world, cut) {
    const p = TESTING.p, best = FOUND
    LOCAL.at(best.t, POINT).applyMatrix4(world)
    // face normal from the local triangle, into world space with the normal matrix
    a.set(p[best.i0 * 3], p[best.i0 * 3 + 1], p[best.i0 * 3 + 2])
    b.set(p[best.i1 * 3], p[best.i1 * 3 + 1], p[best.i1 * 3 + 2]).sub(a)
    c.set(p[best.i2 * 3], p[best.i2 * 3 + 1], p[best.i2 * 3 + 2]).sub(a)
    b.cross(c)
    const m = mat3.normalFromMat4(NORMAL_MATRIX, world)
    PLACED.normal = !!m
    if (m) NORMAL.set(m[0] * b[0] + m[3] * b[1] + m[6] * b[2], m[1] * b[0] + m[4] * b[1] + m[7] * b[2], m[2] * b[0] + m[5] * b[1] + m[8] * b[2]).normalize()
    // a face seen from behind through a capped cut: what was hit is the cut face, on the plane
    if (cut?.cap && m && NORMAL.dot(this.ray.direction) > 0) {
      const P = cut.plane, { origin, direction } = this.ray
      const across = P[0] * direction[0] + P[1] * direction[1] + P[2] * direction[2]
      if (across < 0) this.ray.at(-(P[0] * origin[0] + P[1] * origin[1] + P[2] * origin[2] + P[3]) / across, POINT)
      NORMAL.set(P[0], P[1], P[2])
    }
    return POINT.distanceTo(this.ray.origin)
  }

  /** @param {Points} node @param {Hit[]} hits */
  #points(node, hits) {
    const p = node.geometry.positions, w = node.worldMatrix
    const limit = this.threshold * this.threshold
    let best = null
    for (let i = 0, n = node.geometry.drawnVertices; i < n; i++) {
      a.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]).applyMatrix4(w)
      const { distanceSq } = this.ray.distanceSqToPoint(a)
      if (distanceSq > limit) continue
      const distance = a.distanceTo(this.ray.origin)
      if (!best || distance < best.distance) best = { node, point: a.clone(), distance, normal: null, face: i, instance: null, uv: null, datum: node.datumAt(i) }
    }
    if (best) hits.push(best)
  }

  /** @param {Lines} node @param {Hit[]} hits */
  #lines(node, hits) {
    const g = node.geometry, p = g.positions, idx = g.indices, w = node.worldMatrix
    const limit = this.threshold * this.threshold
    let best = null
    for (let s = 0, n = Math.floor(g.drawnCount / 2); s < n; s++) {
      const i0 = idx ? idx[s * 2] : s * 2, i1 = idx ? idx[s * 2 + 1] : s * 2 + 1
      a.set(p[i0 * 3], p[i0 * 3 + 1], p[i0 * 3 + 2]).applyMatrix4(w)
      b.set(p[i1 * 3], p[i1 * 3 + 1], p[i1 * 3 + 2]).applyMatrix4(w)
      const { distanceSq, t } = this.ray.distanceSqToSegment(a, b)
      if (distanceSq > limit) continue
      if (!best || t < best.distance) best = { node, point: this.ray.at(t), distance: t, normal: null, face: s, instance: null, uv: null, datum: node.datumAt(s) }
    }
    if (best) hits.push(best)
  }
}
