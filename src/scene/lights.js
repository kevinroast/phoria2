import { Color } from '../value/Color.js'
import { Vec3 } from '../value/Vec3.js'
import { Box3 } from '../value/Box3.js'
import { checkNumber, describe, fail } from '../validate.js'
import { NODE_OPTIONS, Node, inParentSpace, setPoint } from './Node.js'

/** @import { NodeOptions } from './Node.js' */
/** @import { Box3Input, ColorInput, Vec3Input } from '../types.js' */

/** @typedef {NodeOptions & { color?: ColorInput, intensity?: number }} LightOptions */
/** @typedef {'ambient' | 'hemisphere' | 'directional' | 'point' | 'spot' | 'rect'} LightKind */
/**
 * Which of the lit shaders' light arrays a kind takes a slot in - each limited (LIGHT_LIMITS) - or
 * null for light from all round, which adds to one sum.
 * @typedef {'directional' | 'punctual' | 'rect' | null} LightGroup a frame may move a point or spot light past
 *   the punctual limit, with a range, to 'ranged' (frame.js)
 */
/** @import { FrameLight } from '../frame.js' */

const LIGHT_OPTIONS = [...NODE_OPTIONS, 'color', 'intensity']
const LIGHT_HINTS = {
  distance: "use 'range' (0 = infinite)",
  decay: 'falloff is physical (inverse square), as in glTF - limit it with range',
  attenuation: "use 'range' - falloff is physical (inverse square)",
  shadow: "use 'castShadow: true' (directional, spot and point lights)",
  shadowRadius: "use 'shadowSoftness' - 0-1: 0 is the plain edge, 1 a large, soft light",
  shadowBlur: "use 'shadowSoftness' - 0-1: 0 is the plain edge, 1 a large, soft light",
  softShadows: "use 'shadowSoftness' (0-1) - contact-hardening soft shadows",
  lightSize: "use 'shadowSoftness' - how soft the shadow's edge grows away from the caster",
  shadowIntensity: "use 'shadowStrength' - 0-1: how dark its shadows are (1)",
  shadowOpacity: "use 'shadowStrength' - 0-1: how dark its shadows are (1)",
  shadowDarkness: "use 'shadowStrength' - 0-1: how dark its shadows are (1)",
}

/**
 * Base for lights. Colour and intensity follow glTF's KHR_lights_punctual, so loaded scenes light
 * the same; colours are ordinary colour inputs, the same as materials.
 */
export class Light extends Node {
  static OPTIONS = LIGHT_OPTIONS
  static HINTS = LIGHT_HINTS
  /** @internal What kind of light, for renderers - read without importing every light class. @type {LightKind} */
  static kind = 'ambient'
  /** @internal Which light array it takes a slot in. @type {LightGroup} */
  static group = null

  /** @internal @returns {LightKind} */
  get lightKind() {
    return /** @type {typeof Light} */ (this.constructor).kind
  }

  /** @internal @returns {LightGroup} */
  get lightGroup() {
    return /** @type {typeof Light} */ (this.constructor).group
  }

  /**
   * @internal This light as a frame has it: its kind and group, colour and intensity - and what each
   * kind adds (where it is, which way it shines, how far, its cone) - in world space, as of now.
   * @returns {FrameLight}
   */
  toFrameLight() {
    return { kind: this.lightKind, group: this.lightGroup, node: this, color: this.color, intensity: this.intensity }
  }

  #color = new Color(0xffffff)
  intensity = 1

  /** @param {LightOptions} [options] */
  constructor(options = {}) {
    super(options)
    const owner = this.constructor.name
    if (options.color !== undefined) this.#color.set(options.color, owner)
    if (options.intensity !== undefined) {
      this.intensity = checkNumber(owner, 'intensity', options.intensity)
      if (this.intensity < 0) fail(owner, `'intensity' can't be negative, got ${this.intensity}`)
    }
  }

  /** @returns {Color} */
  get color() { return this.#color }
  /** @param {ColorInput} v */
  set color(v) { this.#color.set(v, this.constructor.name) }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), color: this.#color.clone(), intensity: this.intensity }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    /** @type {Record<string, unknown>} */
    const json = {}
    if (this.#color.getHex() !== 0xffffff) json.color = this.#color.getStyle()
    if (this.intensity !== 1) json.intensity = this.intensity
    return json
  }
}

/** Light from everywhere equally: lifts the shadows. */
export class AmbientLight extends Light {
  static type = 'ambient-light'
  /** @internal @type {LightKind} */
  static kind = 'ambient'
}

/** Cheap outdoor fill: sky colour from above blending to ground colour from below. */
export class HemisphereLight extends Light {
  static type = 'hemisphere-light'
  /** @internal @type {LightKind} */
  static kind = 'hemisphere'
  // 'color' is accepted too: the constructor passes 'sky' on as the base light colour
  static get OPTIONS() { return [...NODE_OPTIONS, 'sky', 'ground', 'intensity', 'color'] }

  #ground = new Color(0x444444)

  /** @param {NodeOptions & { sky?: ColorInput, ground?: ColorInput, intensity?: number }} [options] */
  constructor(options = {}) {
    const { sky, ground, ...rest } = options
    super(sky !== undefined ? { ...rest, color: sky } : rest)
    if (ground !== undefined) this.#ground.set(ground, 'HemisphereLight')
  }

  /** The colour from above (same as `color`). @returns {Color} */
  get sky() { return this.color }
  /** @param {ColorInput} v */
  set sky(v) { this.color.set(v, 'HemisphereLight') }
  /** The colour from below. @returns {Color} */
  get ground() { return this.#ground }
  /** @param {ColorInput} v */
  set ground(v) { this.#ground.set(v, 'HemisphereLight') }

  /** @internal @returns {FrameLight} */
  toFrameLight() {
    return { ...super.toFrameLight(), ground: this.#ground }
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    const { color, ...rest } = super.cloneOptions()
    return { ...rest, sky: color, ground: this.#ground.clone() }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    const { color, ...rest } = super.jsonOptions()
    return { ...rest, ...(color ? { sky: color } : {}), ...(this.#ground.getHex() !== 0x444444 ? { ground: this.#ground.getStyle() } : {}) }
  }
}

/**
 * @typedef {LightOptions & { direction?: Vec3Input, target?: Vec3Input }} AimedLightOptions
 * direction: the way the light travels; target: a point it shines towards, in the same space as
 * position. Give one or the other.
 */

/** Shared by lights that point somewhere. */
class AimedLight extends Light {
  #direction = new Vec3(0, -1, 0)
  /** @type {Vec3 | null} */ #target = null

  /** The way the light travels, in the parent's space; ignored when `target` is set. Assigning copies, normalised. @returns {Vec3} */
  get direction() { return this.#direction }
  /** @param {Vec3Input} v */
  set direction(v) {
    const owner = this.constructor.name
    this.#direction.copy(v, owner)
    if (this.#direction.len() === 0) fail(owner, "'direction' can't be [0, 0, 0]")
    this.#direction.normalize()
  }
  /** A point to shine towards, in the same space as position; assigning copies, null goes back to direction. @returns {Vec3 | null} */
  get target() { return this.#target }
  /** @param {Vec3Input | null} v */
  set target(v) { this.#target = setPoint(this.#target, v, this.constructor.name) }

  /** @param {AimedLightOptions} [options] */
  constructor(options = {}) {
    super(options)
    const owner = this.constructor.name
    if (options.direction !== undefined && options.target !== undefined) {
      fail(owner, "give 'direction' or 'target', not both")
    }
    if (options.direction !== undefined) this.direction = options.direction
    if (options.target !== undefined) this.target = options.target
  }

  /**
   * Shine at a world position or node: the target moves there, or the direction turns to it. (A
   * light's own rotation doesn't aim it - its direction or target does.)
   * @param {Vec3Input | Node} target
   * @returns {this}
   */
  lookAt(target) {
    const at = inParentSpace(this, target)
    if (this.target) this.target.copy(at)
    else if (!at.equals(this.position, 1e-9)) this.direction.copy(at.sub(this.position).normalize())
    return this
  }

  /** The light's direction in world space, as of the last update. @returns {Vec3} */
  get worldDirection() {
    const local = this.target ? this.target.clone().sub(this.position) : this.direction.clone()
    const m = this.parent ? this.parent.worldMatrix : null
    if (m) {
      // directions transform without translation
      const [x, y, z] = local
      local.set(m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z)
    }
    return local.normalize()
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), ...(this.target ? { target: this.target.toArray() } : { direction: this.direction.toArray() }) }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    return { ...super.jsonOptions(), ...(this.target ? { target: this.target.toArray() } : { direction: this.direction.toArray() }) }
  }
}

/** Parallel light from far away, like the sun. Position only matters for its shadow. */
export class DirectionalLight extends AimedLight {
  static type = 'directional-light'
  /** @internal @type {LightKind} */
  static kind = 'directional'
  /** @internal @type {LightGroup} */
  static group = 'directional'
  static get OPTIONS() { return [...LIGHT_OPTIONS, 'direction', 'target', 'castShadow', 'shadowBounds', 'shadowSoftness', 'shadowStrength', 'caustics'] }

  castShadow = false
  /**
   * Caustics: the light glass bends on its way through, focused into bright lines and pools on what
   * is behind it - the bright spot under a glass, a prism's rainbow, the net of light on a pool's
   * floor. Needs castShadow; one light a scene, the first that asks. Bent by glass with
   * `thickness` (thin walls only tint its shadow), from this light's view only - what is behind the glass from here. Drawn again only when the light or the
   * glass changes (every frame with a shader hook); needs a device that can draw to float textures.
   */
  caustics = false
  /**
   * Contact-hardening shadows: sharp where its shadow meets what casts it, softening further away, as
   * under a large light. 0-1: 0 (the default) keeps the plain filtered edge; at 1, the most, the edge
   * widens by about four tenths of the distance from the caster to the surface - a large studio light.
   * For a sun, 0.1-0.2: crisp where things touch, gently softer further off; from about 0.3 it reads
   * as a large soft light - an overcast sky, a softbox. Costs more per pixel near shadow edges - most
   * on phones.
   */
  shadowSoftness = 0
  /**
   * How dark its shadows are, 0-1. 1 (the default) is a true shadow: none of this light reaches what
   * is in it. Less lets that share of the light through - a lighter shadow than the lighting alone
   * gives, for a chart or a diagram where shadows place things without hiding them. 0 is none.
   */
  shadowStrength = 1
  /** @type {Box3 | null} */
  #shadowBounds = null

  /** @param {AimedLightOptions & { castShadow?: boolean, shadowBounds?: Box3Input | null, shadowSoftness?: number, shadowStrength?: number, caustics?: boolean }} [options] */
  constructor(options = {}) {
    super(options)
    if (options.castShadow !== undefined) this.castShadow = !!options.castShadow
    if (options.caustics !== undefined) this.caustics = !!options.caustics
    if (options.shadowBounds !== undefined) this.#setShadowBounds(options.shadowBounds)
    if (options.shadowSoftness !== undefined) this.shadowSoftness = softnessOf(this.constructor.name, options.shadowSoftness)
    if (options.shadowStrength !== undefined) this.shadowStrength = strengthOf(this.constructor.name, options.shadowStrength)
  }

  /**
   * The part of the world, in world units, that has shadows - or null (the default) to follow
   * whatever casts them. The shadow map is fitted to what casts every frame, so one caster flung far
   * off spreads its texels over everything and every shadow blurs; set the area where things happen
   * and its shadows stay sharp. Casters outside it still shadow it, from wherever they stand.
   * Assigning copies.
   * @returns {Box3 | null}
   */
  get shadowBounds() { return this.#shadowBounds }

  /** @param {Box3Input | null} v */
  set shadowBounds(v) { this.#setShadowBounds(v) }

  /** @internal @returns {FrameLight} */
  toFrameLight() {
    return { ...super.toFrameLight(), direction: this.worldDirection, castShadow: this.castShadow, shadowSoftness: this.shadowSoftness, shadowStrength: this.shadowStrength, caustics: this.caustics }
  }

  /** @param {Box3Input | null} v */
  #setShadowBounds(v) {
    if (v === null) {
      this.#shadowBounds = null
      return
    }
    const b = /** @type {any} */ (v)
    if (!b || typeof b !== 'object' || !b.min || !b.max) {
      fail(this.constructor.name, `'shadowBounds' is a box - { min: [x, y, z], max: [x, y, z] } or a Box3 - or null, got ${describe(v)}`)
    }
    const box = new Box3(Vec3.fromInput(b.min, this.constructor.name), Vec3.fromInput(b.max, this.constructor.name))
    if (box.isEmpty()) fail(this.constructor.name, `'shadowBounds' min must not be above max on any axis, got ${describe(v)}`)
    this.#shadowBounds = box
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), castShadow: this.castShadow, shadowBounds: this.#shadowBounds, shadowSoftness: this.shadowSoftness, shadowStrength: this.shadowStrength, caustics: this.caustics }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    const b = this.#shadowBounds
    return { ...super.jsonOptions(), ...(this.castShadow ? { castShadow: true } : {}),
      ...(b ? { shadowBounds: { min: Array.from(b.min), max: Array.from(b.max) } } : {}),
      ...(this.shadowSoftness ? { shadowSoftness: this.shadowSoftness } : {}), ...(this.shadowStrength !== 1 ? { shadowStrength: this.shadowStrength } : {}), ...(this.caustics ? { caustics: true } : {}) }
  }
}

/** Light from a point in all directions, falling off with the square of the distance. */
export class PointLight extends Light {
  static type = 'point-light'
  /** @internal @type {LightKind} */
  static kind = 'point'
  /** @internal @type {LightGroup} */
  static group = 'punctual'
  static get OPTIONS() { return [...LIGHT_OPTIONS, 'range', 'castShadow', 'shadowSoftness', 'shadowStrength'] }

  /** Distance where the light fades to nothing; 0 for unlimited. */
  range = 0
  /**
   * Cast shadows all round: one point light a scene can. Everything that casts blocks it, round
   * it too - a lantern's walls, a pumpkin's shell - so light leaves only through the openings; give
   * a bulb or flame drawn at the light castShadow: false.
   */
  castShadow = false
  /**
   * Contact-hardening shadows: sharp where its shadow meets what casts it, softening further away, as
   * under a large light. 0-1: 0 (the default) keeps the plain filtered edge; at 1, the most, the edge
   * widens by about four tenths of the distance from the caster to the surface - a large studio light;
   * 0.2-0.5 is subtler. Costs more per pixel near shadow edges - most on phones.
   */
  shadowSoftness = 0
  /**
   * How dark its shadows are, 0-1. 1 (the default) is a true shadow: none of this light reaches what
   * is in it. Less lets that share of the light through - a lighter shadow than the lighting alone
   * gives, for a chart or a diagram where shadows place things without hiding them. 0 is none.
   */
  shadowStrength = 1

  /** @param {LightOptions & { range?: number, castShadow?: boolean, shadowSoftness?: number, shadowStrength?: number }} [options] */
  constructor(options = {}) {
    super(options)
    if (options.range !== undefined) this.range = rangeOf(this.constructor.name, options.range)
    if (options.castShadow !== undefined) this.castShadow = !!options.castShadow
    if (options.shadowSoftness !== undefined) this.shadowSoftness = softnessOf(this.constructor.name, options.shadowSoftness)
    if (options.shadowStrength !== undefined) this.shadowStrength = strengthOf(this.constructor.name, options.shadowStrength)
  }

  /** @internal @returns {FrameLight} */
  toFrameLight() {
    return { ...super.toFrameLight(), position: this.worldPosition, range: this.range, castShadow: this.castShadow, shadowSoftness: this.shadowSoftness, shadowStrength: this.shadowStrength }
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), range: this.range, castShadow: this.castShadow, shadowSoftness: this.shadowSoftness, shadowStrength: this.shadowStrength }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    return { ...super.jsonOptions(), ...(this.range ? { range: this.range } : {}), ...(this.castShadow ? { castShadow: true } : {}),
      ...(this.shadowSoftness ? { shadowSoftness: this.shadowSoftness } : {}), ...(this.shadowStrength !== 1 ? { shadowStrength: this.shadowStrength } : {}) }
  }
}

/** A cone of light from a point. */
export class SpotLight extends AimedLight {
  static type = 'spot-light'
  /** @internal @type {LightKind} */
  static kind = 'spot'
  /** @internal @type {LightGroup} */
  static group = 'punctual'
  static get OPTIONS() { return [...LIGHT_OPTIONS, 'direction', 'target', 'range', 'angle', 'penumbra', 'castShadow', 'shadowSoftness', 'shadowStrength', 'caustics'] }

  range = 0
  /** Cast shadows: up to four spot lights a scene can. Anything round the light itself - its own lamp - doesn't block it. */
  castShadow = false
  /** Half-angle of the cone in radians. */
  angle = Math.PI / 6
  /** Softness of the cone's edge, 0 (hard) to 1. */
  penumbra = 0.1
  /**
   * Contact-hardening shadows: sharp where its shadow meets what casts it, softening further away, as
   * under a large light. 0-1: 0 (the default) keeps the plain filtered edge; at 1, the most, the edge
   * widens by about four tenths of the distance from the caster to the surface - a large studio light;
   * 0.2-0.5 is subtler. Costs more per pixel near shadow edges - most on phones.
   */
  shadowSoftness = 0
  /**
   * How dark its shadows are, 0-1. 1 (the default) is a true shadow: none of this light reaches what
   * is in it. Less lets that share of the light through - a lighter shadow than the lighting alone
   * gives, for a chart or a diagram where shadows place things without hiding them. 0 is none.
   */
  shadowStrength = 1
  /**
   * Caustics: the light glass bends on its way through, focused into bright lines and pools on what
   * is behind it - the bright spot under a glass, a prism's rainbow, the net of light on a pool's
   * floor. Needs castShadow; one light a scene, the first that asks. Bent by glass with
   * `thickness` (thin walls only tint its shadow), from this light's view only - what is behind the glass from here. Drawn again only when the light or the
   * glass changes (every frame with a shader hook); needs a device that can draw to float textures.
   */
  caustics = false

  /** @param {AimedLightOptions & { range?: number, angle?: number, penumbra?: number, castShadow?: boolean, shadowSoftness?: number, shadowStrength?: number, caustics?: boolean }} [options] */
  constructor(options = {}) {
    super(options)
    if (options.castShadow !== undefined) this.castShadow = !!options.castShadow
    if (options.caustics !== undefined) this.caustics = !!options.caustics
    if (options.shadowSoftness !== undefined) this.shadowSoftness = softnessOf('SpotLight', options.shadowSoftness)
    if (options.shadowStrength !== undefined) this.shadowStrength = strengthOf('SpotLight', options.shadowStrength)
    if (options.range !== undefined) this.range = rangeOf('SpotLight', options.range)
    if (options.angle !== undefined) {
      this.angle = checkNumber('SpotLight', 'angle', options.angle)
      if (this.angle <= 0 || this.angle > Math.PI / 2) fail('SpotLight', `'angle' is the cone's half-angle in radians, above 0 and up to PI/2, got ${this.angle}`)
    }
    if (options.penumbra !== undefined) {
      this.penumbra = checkNumber('SpotLight', 'penumbra', options.penumbra)
      if (this.penumbra < 0 || this.penumbra > 1) fail('SpotLight', `'penumbra' must be 0-1, got ${this.penumbra}`)
    }
  }

  /** @internal @returns {FrameLight} */
  toFrameLight() {
    return { ...super.toFrameLight(), position: this.worldPosition, direction: this.worldDirection, range: this.range,
      angle: this.angle, penumbra: this.penumbra, castShadow: this.castShadow, shadowSoftness: this.shadowSoftness, shadowStrength: this.shadowStrength, caustics: this.caustics, shadowTile: -1 }
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), range: this.range, angle: this.angle, penumbra: this.penumbra, castShadow: this.castShadow, shadowSoftness: this.shadowSoftness, shadowStrength: this.shadowStrength, caustics: this.caustics }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    /** @type {Record<string, unknown>} */
    const json = super.jsonOptions()
    if (this.range) json.range = this.range
    if (this.angle !== Math.PI / 6) json.angle = this.angle
    if (this.penumbra !== 0.1) json.penumbra = this.penumbra
    if (this.castShadow) json.castShadow = true
    if (this.shadowSoftness) json.shadowSoftness = this.shadowSoftness
    if (this.shadowStrength !== 1) json.shadowStrength = this.shadowStrength
    if (this.caustics) json.caustics = true
    return json
  }
}

/**
 * A glowing rectangle - a softbox, a ceiling panel, a window, a screen: light from its whole face,
 * so shiny things reflect its shape and its shadows soften away from what casts them. It shines
 * from its front face only, the way `direction` (or towards `target`) says. `width` runs across,
 * level with the ground (along x when it shines straight up or down), `height` the other way.
 *
 * `intensity` is a point light's: face on, from a distance, it lights as a point light of the same
 * intensity would - so a bigger light is softer, not brighter. Up to four a scene (LIGHT_LIMITS).
 */
export class RectAreaLight extends AimedLight {
  static type = 'rect-area-light'
  /** @internal @type {LightKind} */
  static kind = 'rect'
  /** @internal @type {LightGroup} */
  static group = 'rect'
  static get OPTIONS() { return [...LIGHT_OPTIONS, 'direction', 'target', 'width', 'height', 'castShadow', 'shadowStrength', 'caustics'] }
  static HINTS = {
    ...LIGHT_HINTS,
    size: "use 'width' and 'height'",
    shadowSoftness: "a rect light's shadow is as soft as the light is big - set 'width' and 'height'",
    range: "a rect light has no range - it fades with distance as a point light does",
    angle: "a rect light shines over everything in front of it - size it with 'width' and 'height'",
  }

  /** Across, level with the ground, in world units. */
  width = 1
  /** The other way, in world units. */
  height = 1
  /**
   * Cast shadows: shares the four shadows spot lights have (SpotLight.castShadow). Taken from the
   * light's middle, softened by its size - sharp where a shadow meets what casts it, wider away from
   * it - over what is within about 66 degrees of straight ahead. Anything round the light itself -
   * its own panel - doesn't block it.
   */
  castShadow = false
  /**
   * How dark its shadows are, 0-1. 1 (the default) is a true shadow: none of this light reaches what
   * is in it. Less lets that share of the light through - a lighter shadow than the lighting alone
   * gives, for a chart or a diagram where shadows place things without hiding them. 0 is none.
   */
  shadowStrength = 1
  /**
   * Caustics: the light glass bends on its way through, focused into bright lines and pools on what
   * is behind it - the bright spot under a glass, a prism's rainbow, the net of light on a pool's
   * floor. Needs castShadow; one light a scene, the first that asks. Bent by glass with
   * `thickness` (thin walls only tint its shadow), from the light's middle and its view only - with
   * the view's `refine`, from all over the light, so a big light's caustics soften. Drawn again only
   * when the light or the glass changes (every frame with a shader hook); needs a device that can
   * draw to float textures.
   */
  caustics = false

  /** @param {AimedLightOptions & { width?: number, height?: number, castShadow?: boolean, shadowStrength?: number, caustics?: boolean }} [options] */
  constructor(options = {}) {
    super(options)
    if (options.width !== undefined) this.width = sizeOf('width', options.width)
    if (options.height !== undefined) this.height = sizeOf('height', options.height)
    if (options.castShadow !== undefined) this.castShadow = !!options.castShadow
    if (options.shadowStrength !== undefined) this.shadowStrength = strengthOf('RectAreaLight', options.shadowStrength)
    if (options.caustics !== undefined) this.caustics = !!options.caustics
  }

  /**
   * Its edges, half its width and half its height long, in world space as of the last update: width
   * level with the parent's ground (its x when it shines straight up or down), height across it,
   * turned so the rectangle faces the way it shines.
   * @returns {[Vec3, Vec3]}
   */
  get worldEdges() {
    const d = this.worldDirection
    const m = this.parent ? this.parent.worldMatrix : null
    // the parent's up, and its x for a light shining along it
    const pick = (/** @type {number} */ i) => m ? new Vec3(m[i], m[i + 1], m[i + 2]).normalize() : new Vec3(i === 4 ? 0 : 1, i === 4 ? 1 : 0, 0)
    const up = pick(4)
    let across = d.clone().cross(up)
    if (across.len() < 1e-3) across = pick(0).cross(d).cross(d).negate()
    across.normalize()
    // across x along is against the way it shines: the corner order the shader integrates round
    const along = across.clone().cross(d)
    return [across.multiplyScalar(this.width / 2), along.multiplyScalar(this.height / 2)]
  }

  /** @internal @returns {FrameLight} */
  toFrameLight() {
    const [halfWidth, halfHeight] = this.worldEdges
    return { ...super.toFrameLight(), position: this.worldPosition, direction: this.worldDirection, halfWidth, halfHeight,
      castShadow: this.castShadow, shadowStrength: this.shadowStrength, caustics: this.caustics, shadowTile: -1 }
  }

  /** @internal @returns {Record<string, unknown>} */
  cloneOptions() {
    return { ...super.cloneOptions(), width: this.width, height: this.height, castShadow: this.castShadow, shadowStrength: this.shadowStrength, caustics: this.caustics }
  }

  /** @internal @returns {Record<string, unknown>} */
  jsonOptions() {
    /** @type {Record<string, unknown>} */
    const json = super.jsonOptions()
    if (this.width !== 1) json.width = this.width
    if (this.height !== 1) json.height = this.height
    if (this.castShadow) json.castShadow = true
    if (this.shadowStrength !== 1) json.shadowStrength = this.shadowStrength
    if (this.caustics) json.caustics = true
    return json
  }
}

/** @param {string} owner @param {unknown} v */
function strengthOf(owner, v) {
  const s = checkNumber(owner, 'shadowStrength', v)
  if (s < 0 || s > 1) fail(owner, `'shadowStrength' must be 0-1 (1 a true shadow, 0 none), got ${s}`)
  return s
}

/** @param {'width' | 'height'} key @param {unknown} v */
function sizeOf(key, v) {
  const s = checkNumber('RectAreaLight', key, v)
  if (s <= 0) fail('RectAreaLight', `'${key}' must be above 0, got ${s}`)
  return s
}

/** @param {string} owner @param {unknown} v */
function softnessOf(owner, v) {
  const s = checkNumber(owner, 'shadowSoftness', v)
  if (s < 0 || s > 1) fail(owner, `'shadowSoftness' must be 0-1 (0 the plain edge, 1 a large studio light), got ${s}`)
  return s
}

/** @param {string} owner @param {unknown} v */
function rangeOf(owner, v) {
  const r = checkNumber(owner, 'range', v)
  if (r < 0) fail(owner, `'range' can't be negative (0 means unlimited), got ${r}`)
  return r
}
