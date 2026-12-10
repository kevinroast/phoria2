// A loaded glTF scene: its parts as a group, with the file's animations, cameras and material
// variants - what it does once loaded: playing its clips, switching variants, being cloned. Building
// one from a file is load.js's.
import { Group } from '../scene/Node.js'
import { Drawable } from '../scene/drawables.js'
import { Skin } from '../scene/deform.js'
import { checkNumber, checkOptions, describe, warnOnce } from '../validate.js'
import { copyAnimations, mix } from './Animation.js'

/** @import { Node } from '../scene/Node.js' */
/** @import { Camera } from '../scene/cameras.js' */
/** @import { Material } from '../material/Material.js' */
/** @import { Animation } from './Animation.js' */

/**
 * The parts a model's material variants change: each drawable, the material it was made with, and
 * its material in each variant that names it (by the variant's index).
 * @typedef {{ node: Drawable, base: Material, materials: Map<number, Material> }} VariantPart
 */
/** @type {WeakMap<Model, VariantPart[]>} */
export const VARIANT_PARTS = new WeakMap()
/** A model's rest pose: each animated property as loaded, for mixing (Animation.js restPose). @type {WeakMap<Model, Map<object, Float32Array>>} */
export const REST_POSES = new WeakMap()

/** A loaded glTF scene: a Group, plus the file's animations, cameras and material variants. */
export class Model extends Group {
  static type = 'model'
  /** @type {Animation[]} */ animations = []
  /** @type {Camera[]} */ cameras = []
  /**
   * The names of the file's material variants (KHR_materials_variants) - its colourways, a
   * configurator's choices: ['Red leather', 'Blue suede']. Empty when it has none.
   * @type {string[]}
   */
  variants = []
  /**
   * The file's length units, where it says (3MF does: 'millimeter', 'inch' ...) - null otherwise. The
   * model is in them, times any 'scale' it was loaded with.
   * @type {string | null}
   */
  units = null
  /** @type {string | null} */ #variant = null

  /**
   * The material variant shown, by name - null (the default) for the materials the model was made
   * with. Setting it swaps the materials of every part the variant names, at once; their textures
   * loaded with the model.
   *
   *     model.variants          // ['Midnight', 'Beach', 'Street']
   *     model.variant = 'Beach'
   *
   * @returns {string | null}
   */
  get variant() {
    return this.#variant
  }

  set variant(name) {
    const index = name === null || name === undefined ? -1 : this.variants.indexOf(name)
    if (index < 0 && name !== null && name !== undefined) {
      const names = this.variants.map((v) => `'${v}'`).join(', ')
      warnOnce(this, `no material variant ${describe(name)} - this model has ${names || 'none'}`)
      return
    }
    for (const part of VARIANT_PARTS.get(this) ?? []) part.node.material = part.materials.get(index) ?? part.base
    this.#variant = index < 0 ? null : /** @type {string} */ (name)
  }

  /**
   * Every mesh, point set and line set in the model - to change them together:
   * `for (const m of model.meshes) m.castShadow = true`.
   * @returns {Drawable[]}
   */
  get meshes() {
    return /** @type {Drawable[]} */ (this.findAll((n) => n instanceof Drawable))
  }

  /**
   * Play an animation by name or index (the first when not given). On its own it starts that clip
   * and leaves any others playing - clips that move different parts run together. With
   * `{ fade }` it switches to it: the clips playing ease out over that many seconds as this one eases
   * in, then stop - a character going from a walk to a run without a jump. `{ fade: 0 }` cuts at once.
   *
   *     model.play('Walk')
   *     model.play('Run', { fade: 0.3 })
   *
   * @param {string | number} [which]
   * @param {{ fade?: number }} [options]
   * @returns {Animation | null}
   */
  play(which = 0, options) {
    const a = typeof which === 'number' ? this.animations[which] : this.animations.find((x) => x.name === which)
    if (!a) {
      const names = this.animations.map((x) => `'${x.name}'`).join(', ')
      warnOnce(this, `no animation ${typeof which === 'number' ? which : `'${which}'`} - this model has ${names || 'none'}`)
      return null
    }
    if (options !== undefined) checkOptions('Model.play', options, ['fade'], { crossFade: "use 'fade'", duration: "use 'fade'", blend: "use 'fade'" })
    // a fade switches to it; without one - no options, or none in them - it plays beside the others
    if (options?.fade === undefined) return a.play()
    const fade = Math.max(0, checkNumber('Model.play', 'fade', options.fade))
    for (const other of this.animations) if (other !== a && other.playing) other.fadeTo(0, fade, true)
    // from nothing when it wasn't playing; from where it is when it was fading out
    if (!a.playing) a.weight = fade > 0 ? 0 : 1
    a.fadeTo(1, fade)
    return a.play()
  }

  /**
   * A copy, with its own animations, skins, blend shapes and variants, each moving the copy's parts -
   * two of a character, each playing its own clip. Geometry, materials and textures are shared, as
   * a clone's are. Without `deep`, the group alone: none of those.
   * @param {{ deep?: boolean }} [options]
   * @returns {this}
   */
  clone({ deep = true } = {}) {
    const copy = super.clone({ deep })
    copy.units = this.units
    if (!deep) return copy
    // each node and its copy: clone() copies the children in order
    /** @type {Map<Node, Node>} */
    const nodes = new Map()
    /** @param {Node} a @param {Node} b */
    const pair = (a, b) => {
      nodes.set(a, b)
      a.children.forEach((child, i) => pair(child, b.children[i]))
    }
    pair(this, copy)
    const nodeOf = (/** @type {Node} */ n) => nodes.get(n) ?? n
    // the blend shapes' weights: one array per glTF mesh, shared by its parts - so one copy of it,
    // shared by the copy's parts
    /** @type {Map<Float32Array, Float32Array>} */
    const weights = new Map()
    const weightsOf = (/** @type {Float32Array} */ w) => {
      let c = weights.get(w)
      if (!c) weights.set(w, c = Float32Array.from(w))
      return c
    }
    // the skins: one each, on the copy's joints
    /** @type {Map<Skin, Skin>} */
    const skins = new Map()
    for (const [node, twin] of nodes) {
      const from = /** @type {any} */ (node), to = /** @type {any} */ (twin)
      if (from.skin) {
        let skin = skins.get(from.skin)
        if (!skin) skins.set(from.skin, skin = new Skin(from.skin.joints.map(nodeOf), from.skin.inverseBind))
        to.skin = skin
      }
      if (from.morphWeights) {
        to.morphWeights = weightsOf(from.morphWeights)
        to.morphNames = from.morphNames
      }
    }
    copy.cameras = /** @type {Camera[]} */ (this.cameras.map(nodeOf))
    copy.variants = [...this.variants]
    copy.#variant = this.#variant
    VARIANT_PARTS.set(copy, (VARIANT_PARTS.get(this) ?? []).map((p) => ({ ...p, node: /** @type {Drawable} */ (nodeOf(p.node)) })))
    const rest = REST_POSES.get(this)
    if (rest) {
      const moved = copyAnimations(this.animations, rest, nodeOf, weightsOf)
      copy.animations = moved.animations
      REST_POSES.set(copy, moved.rest)
    }
    return copy
  }

  /** @internal Its clips step and pose it, before its own update handlers run. @param {number} dt @param {number} t */
  runHandlers(dt, t) {
    const rest = REST_POSES.get(this)
    if (rest && this.animations.length) {
      for (const a of this.animations) a.step(dt)
      mix(this.animations, rest)
    }
    super.runHandlers(dt, t)
  }

  /** @internal @returns {boolean} */
  get hasHandlers() {
    return (this.animations.length > 0 && REST_POSES.has(this)) || super.hasHandlers
  }

  /**
   * A plain group of its parts, so create() can build it back without phoria2/gltf - with their
   * vertex data, but not the animations, or textures embedded in a .glb (they have no url).
   * @returns {Record<string, any>}
   */
  toJSON() {
    return { ...super.toJSON(), type: 'group' }
  }
}
