import * as mat3 from './math/mat3.js'
import * as mat4 from './math/mat4.js'
import { Ray } from './value/Ray.js'
import { Vec3 } from './value/Vec3.js'
import { clipOwner, worldPlane } from './clip.js'
import { BVH_MIN_TRIANGLES, bvhOf, walk } from './geometry/bvh.js'
import { isInstanced } from './scene/kinds.js'
import { deformedBounds, isDeformed, posedPositions } from './scene/deform.js'
import { Box3 } from './value/Box3.js'

/** @import { Camera } from './scene/cameras.js' */
/** @import { Node } from './scene/Node.js' */
/** @import { InstancedMesh, Lines, Mesh, Points } from './scene/drawables.js' */

/** The section plane cutting what is being tested: world plane, and whether its cut faces are filled. @typedef {{ plane: Float32Array, cap: boolean }} Cut */
/**
 * @internal Surfaces ready for many rays: a mesh, or every instance of an instanced one, with each
 * one's bounding sphere - x, y, z and radius, four numbers each in `spheres`. An instance's world
 * matrix (the node's times its own, at instance x 16 in `matrices`) is worked out only for a ray that
 * meets its sphere, so thousands of instances cost four numbers each, not a matrix and an object.
 * @typedef {{ node: any, world: Float32Array, matrices: Float32Array | null, spheres: Float32Array, cut: Cut | null }} Solid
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
    camera.updateWorld()
    this.camera = camera
    if (/** @type {any} */ (camera.constructor).type === 'orthographic-camera') {
      // parallel rays: from the near plane, straight through to the far one
      const inv = mat4.invert(new Float32Array(16), mat4.multiply(new Float32Array(16), camera.projectionMatrix, camera.viewMatrix))
      if (!inv) return this
      const near = new Vec3(ndc[0], ndc[1], -1).applyMatrix4(inv)
      this.ray.origin.copy(near)
      this.ray.direction.copy(new Vec3(ndc[0], ndc[1], 1).applyMatrix4(inv)).sub(near).normalize()
      return this
    }
    // from the camera along the pixel's line of sight, worked out in the camera's own space and
    // turned to the world - exact whatever the near and far planes (far: Infinity included)
    const p = camera.projectionMatrix, m = camera.worldMatrix
    const x = (ndc[0] + p[8]) / p[0], y = (ndc[1] + p[9]) / p[5]
    this.ray.origin.copy(camera.worldPosition)
    this.ray.direction.set(m[0] * x + m[4] * y - m[8], m[1] * x + m[5] * y - m[9], m[2] * x + m[6] * y - m[10]).normalize()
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
   * @param {{ node: Node, worldMatrix: Float32Array, instances: { count: number, instanceMatrices: Float32Array } | null, clip: { plane: Float32Array, cap: unknown } | null }[]} items
   * @returns {Solid[]}
   */
  static solids(items) {
    /** @type {Solid[]} */
    const out = []
    for (const item of items) {
      const n = /** @type {any} */ (item.node)
      if (n.drawMode !== 'triangles' || !n.geometry.vertexCount) continue
      // as it is posed now: a skinned character walked off its bind pose still hides what is behind it
      const box = isDeformed(n) ? deformedBounds(n, POSED_BOX) : n.geometry.bounds, [cx, cy, cz] = box.getCenter(), radius = box.getRadius()
      const cut = item.clip ? { plane: item.clip.plane, cap: !!item.clip.cap } : null
      const world = Float32Array.from(item.worldMatrix)
      const matrices = item.instances ? item.instances.instanceMatrices : null
      const count = item.instances ? item.instances.count : 1
      const spheres = new Float32Array(count * 4)
      for (let i = 0; i < count; i++) {
        const m = matrices ? mat4.multiply(SCRATCH_WORLD, world, matrices, i * 16) : world, o = i * 4
        spheres[o] = m[0] * cx + m[4] * cy + m[8] * cz + m[12]
        spheres[o + 1] = m[1] * cx + m[5] * cy + m[9] * cz + m[13]
        spheres[o + 2] = m[2] * cx + m[6] * cy + m[10] * cz + m[14]
        spheres[o + 3] = radius * Math.max(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10]))
      }
      out.push({ node: n, world, matrices, spheres, cut })
    }
    return out
  }

  /** @internal
   * Whether the ray meets any of these solids nearer than `distance` - the first one found settles it,
   * so nothing is sorted. One node, or one instance of it, can be left out: what a label is on.
   * @param {Solid[]} solids from Raycaster.solids() @param {number} distance
   * @param {Node | null} [skip] @param {number | null} [skipInstance] null for the whole node
   * @returns {boolean}
   */
  blocked(solids, distance, skip = null, skipInstance = null) {
    const o = this.ray.origin, d = this.ray.direction
    /** @type {Hit[]} */
    const hits = []
    for (const s of solids) {
      // what the label is on: the whole node, or just the one instance
      if (s.node === skip && (skipInstance === null || !s.matrices)) continue
      const spheres = s.spheres
      for (let i = 0; i < spheres.length / 4; i++) {
        if (s.node === skip && i === skipInstance) continue
        // its bounding sphere first: missed, or wholly beyond the distance or behind the ray, it can't block
        const ox = spheres[i * 4] - o[0], oy = spheres[i * 4 + 1] - o[1], oz = spheres[i * 4 + 2] - o[2], r = spheres[i * 4 + 3]
        const along = ox * d[0] + oy * d[1] + oz * d[2]
        const off = ox * ox + oy * oy + oz * oz - along * along, r2 = r * r
        if (off > r2) continue
        const half = Math.sqrt(r2 - off)
        if (along - half > distance || along + half < 0) continue
        hits.length = 0
        const instance = s.matrices ? i : null
        const world = s.matrices ? mat4.multiply(SCRATCH_WORLD, s.world, s.matrices, i * 16) : s.world
        this.#mesh(s.node, world, instance, hits, s.cut)
        if (hits.length && hits[0].distance < distance) return true
      }
    }
    return false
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
   * @param {Cut | null} [cut] what is past it isn't there; with a cap, the faces behind the cut are
   */
  #mesh(mesh, world, instance, hits, cut = null) {
    const g = mesh.geometry
    if (!g.vertexCount) return
    // a skinned or morphed mesh is hit where it is posed now, not as it was modelled
    const deformed = isDeformed(mesh)
    // cheap rejection first
    const box = deformed ? deformedBounds(/** @type {any} */ (mesh), POSED_BOX) : g.bounds
    const center = box.getCenter().applyMatrix4(world)
    const scale = Math.max(Math.hypot(world[0], world[1], world[2]), Math.hypot(world[4], world[5], world[6]), Math.hypot(world[8], world[9], world[10]))
    if (this.ray.intersectSphere(center, box.getRadius() * scale) === null) return
    if (!mat4.invert(inverse, world)) return

    // test in the mesh's own space, then report in world space
    const local = this.ray.clone().applyMatrix4(inverse)
    const p = deformed ? posedPositions(/** @type {any} */ (mesh)) : g.positions, idx = g.indices
    // a cap shows the backs of faces through the cut, so they can be hit too
    const cullBack = !mesh.material.doubleSided && !cut?.cap
    // the plane in the mesh's own space: [n, d] times the world matrix
    if (cut) for (let j = 0; j < 4; j++) localPlane[j] = cut.plane[0] * world[j * 4] + cut.plane[1] * world[j * 4 + 1] + cut.plane[2] * world[j * 4 + 2] + cut.plane[3] * world[j * 4 + 3]
    const o = local.origin, d = local.direction
    let best = null, bestT = Infinity, bestFace = -1
    /** @param {number} f a triangle @returns {number} the nearest hit so far */
    const test = (f) => {
      const i0 = idx ? idx[f * 3] : f * 3, i1 = idx ? idx[f * 3 + 1] : f * 3 + 1, i2 = idx ? idx[f * 3 + 2] : f * 3 + 2
      a.set(p[i0 * 3], p[i0 * 3 + 1], p[i0 * 3 + 2])
      b.set(p[i1 * 3], p[i1 * 3 + 1], p[i1 * 3 + 2])
      c.set(p[i2 * 3], p[i2 * 3 + 1], p[i2 * 3 + 2])
      const hit = local.intersectTriangle(a, b, c, cullBack)
      // a hit on the cut-away side isn't there
      if (hit && cut && localPlane[0] * (o[0] + d[0] * hit.t) + localPlane[1] * (o[1] + d[1] * hit.t) + localPlane[2] * (o[2] + d[2] * hit.t) + localPlane[3] > 0) return bestT
      if (hit && (hit.t < bestT || (hit.t === bestT && f < bestFace))) {
        best = { ...hit, i0, i1, i2 }
        bestT = hit.t
        bestFace = f
      }
      return bestT
    }
    const triangles = Math.floor(g.drawnCount / 3)
    // big meshes through their tree - built from the modelled shape, so not a posed one; small ones,
    // and posed ones, a triangle at a time
    if (triangles >= BVH_MIN_TRIANGLES && !deformed) walk(bvhOf(g, triangles), o, d, test)
    else for (let f = 0; f < triangles; f++) test(f)
    if (!best) return

    let point = local.at(best.t).applyMatrix4(world)
    // face normal from the local triangle, into world space with the normal matrix
    a.set(p[best.i0 * 3], p[best.i0 * 3 + 1], p[best.i0 * 3 + 2])
    b.set(p[best.i1 * 3], p[best.i1 * 3 + 1], p[best.i1 * 3 + 2]).sub(a)
    c.set(p[best.i2 * 3], p[best.i2 * 3 + 1], p[best.i2 * 3 + 2]).sub(a)
    const n = b.clone().cross(c)
    const normalMatrix = mat3.normalFromMat4(new Float32Array(9), world)
    let normal = normalMatrix ? new Vec3(
      normalMatrix[0] * n[0] + normalMatrix[3] * n[1] + normalMatrix[6] * n[2],
      normalMatrix[1] * n[0] + normalMatrix[4] * n[1] + normalMatrix[7] * n[2],
      normalMatrix[2] * n[0] + normalMatrix[5] * n[1] + normalMatrix[8] * n[2]).normalize() : null
    // a face seen from behind through a capped cut: what was hit is the cut face, on the plane
    if (cut?.cap && normal && normal.dot(this.ray.direction) > 0) {
      const P = cut.plane, { origin, direction } = this.ray
      const across = P[0] * direction[0] + P[1] * direction[1] + P[2] * direction[2]
      if (across < 0) point = this.ray.at(-(P[0] * origin[0] + P[1] * origin[1] + P[2] * origin[2] + P[3]) / across)
      normal = new Vec3(P[0], P[1], P[2])
    }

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
    hits.push({ node: mesh, point, distance: point.distanceTo(this.ray.origin), normal, face: bestFace, instance, uv, datum })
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
