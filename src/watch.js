import { isInstanced } from './scene/kinds.js'
// Change detection for on-demand rendering. Each frame the View lays out a flat signature of
// everything that affects the picture - transforms, visibility, geometry and instance versions,
// material values, lights, labels, the camera - and draws only when it differs from the last one.
// It costs a few numbers per node, so an idle view does almost no work.

/** @import { Scene } from './scene/Scene.js' */
/** @import { Camera } from './scene/cameras.js' */

// object identity as a number, so swapping a geometry, material or texture counts as a change
/** @type {WeakMap<object, number>} */
const ids = new WeakMap()
let nextId = 1
/** Does a material's shader hook read the clock? @param {{ vertex: string, fragment: string, lit: string }} h */
export const usesTime = (h) => /\buTime\b/.test(h.vertex + h.fragment + h.lit)
/** @param {object} o */
const idOf = (o) => {
  let id = ids.get(o)
  if (id === undefined) ids.set(o, id = nextId++)
  return id
}

// a texture's slot as a number (map, emissiveMap, shader.uTex...), so moving a texture to another
// slot counts as a change
/** @type {Map<string, number>} */
const slots = new Map()
/** @param {string} slot */
const slotOf = (slot) => {
  let n = slots.get(slot)
  if (n === undefined) slots.set(slot, n = slots.size)
  return n
}

// the most numbers a node adds by itself with nothing unusual about it - its id, whether it is shown,
// its overlay, no clip, its dissolve, its pointer bits, no highlight, no outline, no silhouette, its
// position, rotation and scale (3 + 4 + 3) - and the most a drawable adds on top: its geometry (3), order, shadow bits, arrows (2),
// labels, data, instances (2), material
const NODE = 19
const DRAWABLE = 12

export class ChangeWatch {
  #values = new Float64Array(256)
  #previous = new Float64Array(256)
  #count = 0
  #previousCount = -1
  /** @type {string[]} */ #strings = []
  /** @type {string[]} */ #previousStrings = []
  #time = 0
  /** Render textures' own scenes being walked now - two scenes showing each other's are walked once each. @type {Set<object>} */ #walking = new Set()
  /** Materials already laid out in this signature: shared by thousands of parts, each is laid out once. @type {Set<object>} */ #materials = new Set()
  // the last drawable's geometry and material, with their numbers: runs of parts share them (a rack's
  // beams, a stack of cartons), and the next part's are found without looking either up
  /** @type {object | null} */ #geometry = null
  #geometryId = 0
  /** @type {object | null} */ #material = null
  #materialId = 0

  /**
   * Has anything that affects the picture changed since the last call? The first call says yes.
   * @param {Scene} scene
   * @param {Camera} camera
   * @param {number} [time] the View's clock, which shader hooks reading uTime follow
   * @returns {boolean}
   */
  changed(scene, camera, time = 0) {
    this.#time = time
    this.#count = 0
    this.#strings = []
    this.#materials.clear()
    // the last geometry and material start empty. They are cleared after the walk too (below), but a
    // check that threw part way never got that far - and a material left set here would be taken as
    // already laid out in this signature, its values missed
    this.#geometry = this.#material = null
    this.#camera(camera)
    this.#scene(scene, camera)
    // cleared after the walk as well, so nothing of the scene's is held on to between checks
    this.#geometry = this.#material = null

    // the two signatures as locals, not read from private fields at each number: the loop runs to the
    // first difference, which is most of a hundred thousand numbers when what moved was walked last
    const values = this.#values, previous = this.#previous, count = this.#count, strings = this.#strings, previousStrings = this.#previousStrings
    let changed = count !== this.#previousCount || strings.length !== previousStrings.length
    if (!changed) {
      let i = 0
      while (i < count && values[i] === previous[i]) i++
      changed = i < count
    }
    for (let i = 0; !changed && i < strings.length; i++) changed = strings[i] !== previousStrings[i]

    // keep this signature as the one to compare against next time
    ;[this.#previous, this.#values] = [this.#values, this.#previous]
    this.#previousCount = this.#count
    this.#previousStrings = this.#strings
    return changed
  }

  /** Forget the last signature, so the next check reports a change. */
  reset() {
    this.#previousCount = -1
  }

  /** Make room for n more numbers; returns the signature array to write them into. @param {number} n @returns {Float64Array} */
  #reserve(n) {
    if (this.#count + n <= this.#values.length) return this.#values
    let size = this.#values.length * 2
    while (size < this.#count + n) size *= 2
    const grown = new Float64Array(size)
    grown.set(this.#values)
    this.#values = grown
    const previous = new Float64Array(size)
    previous.set(this.#previous)
    this.#previous = previous
    return grown
  }

  /** @param {number} v */
  #push(v) {
    if (this.#count === this.#values.length) this.#reserve(1)
    this.#values[this.#count++] = v
  }

  /** @param {ArrayLike<number>} a */
  #pushAll(a) {
    const n = a.length
    this.#reserve(n)
    const values = this.#values
    let c = this.#count
    for (let i = 0; i < n; i++) values[c++] = a[i]
    this.#count = c
  }

  /** @param {any} camera */
  #camera(camera) {
    this.#push(idOf(camera))
    this.#pushAll(camera.position)
    this.#pushAll(camera.quaternion)
    if (camera.target) this.#pushAll(camera.target)
    this.#push(camera.fov ?? camera.height)
    this.#push(camera.aperture ?? 0)
    this.#push(camera.focusDistance ?? -1)
    this.#push(camera.near)
    this.#push(camera.far)
    this.#push(camera.aspect)
  }

  /** @param {any} scene @param {any} camera */
  #scene(scene, camera) {
    const bg = scene.background
    if (!bg) this.#push(-1)
    else if ('getHex' in bg) this.#pushAll(bg)
    else this.#texture(bg)
    const env = scene.environment
    if (typeof env === 'string') this.#strings.push(env)
    else this.#texture(env)
    this.#push(scene.environmentIntensity)
    this.#push(scene.environmentRotation)
    this.#push(scene.backgroundBlur)
    const fog = scene.fog
    if (fog) {
      this.#pushAll(fog.color)
      this.#push(fog.density)
      this.#push(fog.near)
      this.#push(fog.far)
    } else this.#push(-1)
    this.#node(scene, camera)
  }

  /**
   * A node and its subtree. Every node of the scene comes through here at every check, so its own
   * numbers are written straight into the signature - room made once for the usual run of them - and
   * only what few nodes have (a clip, a highlight, an outline, a matrix of its own) goes the long way.
   * @param {any} node @param {any} camera
   */
  #node(node, camera) {
    let v = this.#reserve(NODE), c = this.#count
    v[c++] = idOf(node)
    const shown = node.shownTo(camera)
    v[c++] = shown ? 1 : 0
    // subtrees this camera doesn't draw don't matter until they show again
    if (!shown) {
      this.#count = c
      return
    }
    v[c++] = node.overlay ? idOf(node.overlay) : 0
    // a section plane moving or changing colour
    const clip = node.clip
    if (clip) {
      this.#count = c
      this.#pushAll(clip.normal)
      this.#push(clip.offset)
      this.#push(clip.cap ? clip.cap.getHex() : -1)
      v = this.#reserve(NODE)
      c = this.#count
    } else v[c++] = -2
    v[c++] = node.dissolve
    // which pointer handlers it has: the frame says whether anything can be clicked or dragged
    v[c++] = node.pointerBits
    // what hovering tints it with - a different colour shows straight away on what is hovered
    const highlight = node.highlight
    if (highlight) {
      this.#count = c
      this.#pushAll(highlight)
      v = this.#reserve(NODE)
      c = this.#count
    } else v[c++] = highlight === false ? -5 : -4
    const outline = node.outline
    if (outline) {
      this.#count = c
      this.#pushAll(outline.color)
      this.#push(outline.width)
      this.#push(outline.occlude ? 1 : 0)
      v = this.#reserve(NODE)
      c = this.#count
    } else v[c++] = -3
    const silhouette = node.silhouette
    if (silhouette) {
      this.#count = c
      this.#pushAll(silhouette.color)
      this.#push(silhouette.opacity)
      v = this.#reserve(NODE)
      c = this.#count
    } else v[c++] = -6
    const p = node.position, q = node.quaternion, s = node.scale
    v[c++] = p[0]
    v[c++] = p[1]
    v[c++] = p[2]
    v[c++] = q[0]
    v[c++] = q[1]
    v[c++] = q[2]
    v[c++] = q[3]
    v[c++] = s[0]
    v[c++] = s[1]
    v[c++] = s[2]
    this.#count = c
    // a node that keeps its own matrix is moved by editing it
    if (!node.matrixAutoUpdate) this.#pushAll(node.matrix)
    // Text's glyphs follow its text and options: a change lays it out again on the next frame
    if (node.isText) this.#strings.push(node.layoutKey(), node.color)
    if (node.isDrawable) this.#drawable(node)
    else if (node.isLabel) this.#label(node)
    else if (node.lightKind) this.#light(node)
    else if (node.isReflectionProbe) this.#probe(node)
    const children = node.children
    for (let i = 0; i < children.length; i++) this.#node(children[i], camera)
  }

  /** @param {any} node */
  #drawable(node) {
    const g = node.geometry, m = node.material
    const v = this.#reserve(DRAWABLE)
    let c = this.#count
    if (g !== this.#geometry) {
      this.#geometry = g
      this.#geometryId = idOf(g)
    }
    v[c++] = this.#geometryId
    v[c++] = g.version
    v[c++] = g.drawCount ?? -1
    v[c++] = node.renderOrder
    v[c++] = (node.castShadow ? 1 : 0) | (node.receiveShadow ? 2 : 0) | (node.sort ? 4 : 0)
    if ('arrowBits' in node) {
      v[c++] = node.arrowBits
      v[c++] = node.arrowSize
    }
    // per-instance labels come from these, so swapping either redraws
    v[c++] = node.labels ? idOf(node.labels) : 0
    const data = node.data
    v[c++] = data && typeof data === 'object' ? idOf(data) : 0
    if (isInstanced(node)) {
      v[c++] = node.count
      v[c++] = node.version
    }
    const same = m === this.#material
    if (!same) {
      this.#material = m
      this.#materialId = idOf(m)
    }
    v[c++] = this.#materialId
    this.#count = c
    // a blend shape's weights - a skin's joints are nodes of their own, watched as any node is
    if (node.morphWeights) this.#pushAll(node.morphWeights)
    // its values where it first appears; later parts with it add only its id
    if (same || this.#materials.has(m)) return
    this.#materials.add(m)
    this.#layOutMaterial(m)
  }

  /** A material's own values. @param {any} m */
  #layOutMaterial(m) {
    this.#pushAll(m.color)
    this.#pushAll(m.emissive)
    this.#push(m.emissiveIntensity)
    this.#push(m.opacity)
    this.#push(m.roughness)
    this.#push(m.metalness)
    this.#push(m.size)
    this.#push(m.width)
    this.#push(m.dash)
    this.#push(m.gap)
    this.#push(m.dashOffset)
    this.#push(m.alphaTest)
    this.#push(m.normalScale)
    this.#push(m.aoMapIntensity)
    this.#push(m.triplanar)
    this.#push(m.bumpScale)
    this.#push(m.transmission)
    this.#push(m.thickness)
    this.#push(m.attenuationDistance)
    this.#push(m.dispersion)
    this.#pushAll(m.attenuationColor)
    this.#push(m.clearcoat)
    this.#push(m.clearcoatRoughness)
    this.#push(m.clearcoatNormalScale)
    this.#push(m.sheen)
    this.#pushAll(m.sheenColor)
    this.#push(m.sheenRoughness)
    this.#push(m.iridescence)
    this.#push(m.iridescenceIor)
    this.#push(m.iridescenceThickness)
    this.#push(m.iridescenceThicknessMin)
    this.#push(m.ior)
    this.#push(m.specularIntensity)
    this.#pushAll(m.specularColor)
    this.#push(m.anisotropy)
    this.#push(m.anisotropyRotation)
    this.#push(m.translucency)
    this.#push(m.toon)
    this.#push(m.lightMapIntensity)
    this.#push(m.environmentIntensity)
    this.#pushAll(m.translucencyColor)
    this.#push((m.unlit ? 1 : 0) | (m.flatShading ? 2 : 0) | (m.doubleSided ? 4 : 0) | (m.vertexColors ? 8 : 0) |
      (m.depthWrite ? 16 : 0) | (m.depthTest ? 32 : 0) | (m.sizeAttenuation ? 64 : 0) | (m.blending === 'additive' ? 128 : m.blending === 'multiply' ? 1024 : 0) | (m.transparent ? 256 : 0) | (m.fog ? 512 : 0) | (m.thinWalled ? 2048 : 0))
    for (const [slot, texture] of m.allTextures) {
      this.#push(slotOf(slot))
      this.#texture(texture)
    }
    const hooks = m.shader
    if (hooks) {
      this.#push(idOf(hooks))
      for (const v of Object.values(hooks.uniforms)) {
        if (typeof v === 'number') this.#push(v)
        // numbers and colours - textures count through their versions, above
        else if (Array.isArray(v) || ArrayBuffer.isView(v)) this.#pushAll(/** @type {ArrayLike<number>} */ (v))
      }
      // a hook that reads the clock moves on its own while time runs
      if (usesTime(hooks)) this.#push(this.#time)
    }
  }

  /** @param {any} texture */
  #texture(texture) {
    this.#push(idOf(texture))
    this.#push(texture.version)
    this.#pushAll(texture.repeat)
    this.#push(texture.rotation)
    this.#pushAll(texture.center)
    this.#push(texture.uvSet)
    this.#pushAll(texture.offset)
    if (texture.isRenderTexture) this.#renderTexture(texture)
  }

  /**
   * What a render texture shows: its camera moving changes the picture, as does its own scene - the
   * view's own is walked already.
   * @param {any} rt
   */
  #renderTexture(rt) {
    this.#push(rt.width)
    this.#push(rt.height)
    this.#push(rt.update === 'frame' ? -1 : rt.update === 'manual' ? -2 : rt.update)
    rt.camera.updateWorld()
    this.#camera(rt.camera)
    this.#pushAll(rt.camera.worldMatrix)
    const scene = rt.scene
    if (!scene || this.#walking.has(scene)) return
    this.#walking.add(scene)
    this.#scene(scene, rt.camera)
    this.#walking.delete(scene)
  }

  /** @param {any} label */
  #label(label) {
    this.#strings.push(label.text, label.className, label.place, label.overlap, label.edge ?? '', label.render, label.font, label.color ?? '',
      label.halo ? `${label.halo.color} ${label.halo.width} ${label.halo.blur}` : String(label.halo))
    // its content, by which element it is: a new one shows on the next frame
    this.#push(label.content ? contentId(label.content) : 0)
    this.#pushAll(label.offset)
    this.#push(label.priority)
    this.#push(label.occlude ? 1 : 0)
    this.#push(label.leader ? 1 : 0)
    this.#push(label.minScale)
  }

  /** A reflection probe: its picture's version, its box, and the nodes it names. @param {any} probe */
  #probe(probe) {
    this.#push(probe.version)
    this.#push(probe.intensity)
    this.#push(probe.near)
    this.#push(probe.far)
    this.#push(probe.update === 'manual' ? 0 : probe.update === 'frame' ? -1 : probe.update)
    if (probe.bounds) {
      this.#pushAll(probe.bounds.min)
      this.#pushAll(probe.bounds.max)
    }
    for (const node of probe.exclude) this.#push(idOf(node))
    this.#push(probe.serves ? probe.serves.length : -1)
    if (probe.serves) for (const node of probe.serves) this.#push(idOf(node))
  }

  /** @param {any} light */
  #light(light) {
    this.#pushAll(light.color)
    this.#push(light.intensity)
    if (light.ground) this.#pushAll(light.ground)
    if (light.direction) this.#pushAll(light.direction)
    if (light.target) this.#pushAll(light.target)
    if (light.castShadow) this.#push(1)
    if (light.caustics) this.#push(2)
    if ('shadowSoftness' in light) this.#push(light.shadowSoftness)
    if ('shadowStrength' in light) this.#push(light.shadowStrength)
    if (light.shadowBounds) {
      this.#pushAll(light.shadowBounds.min)
      this.#pushAll(light.shadowBounds.max)
    }
    if ('range' in light) this.#push(light.range)
    if ('width' in light) {
      this.#push(light.width)
      this.#push(light.height)
    }
    if ('angle' in light) {
      this.#push(light.angle)
      this.#push(light.penumbra)
    }
  }
}

// a number for each element shown as a label's content, so swapping one for another is a change
const contentIds = new WeakMap()
let nextContentId = 1
/** @param {object} el */
function contentId(el) {
  let id = contentIds.get(el)
  if (id === undefined) contentIds.set(el, id = nextContentId++)
  return id
}
