// The product viewer's passes, loaded the first time a view turns one on:
// - ambient occlusion: the solids' depth and normals drawn at half size, the shading in their creases
//   worked out from them, blurred, and read by the lit shader - which dims only the light from all
//   round (ambient, hemisphere, environment), never the lights' direct light;
// - a ground shadow: the solids' depth seen from below the ground, darker the nearer they are to it,
//   blurred and laid on the ground as a soft shadow - no light needed;
// - FXAA: the finished picture smoothed where its edges are jagged - a step of the post chain, after
//   bloom and the encode out of linear light.
import * as mat4 from '../math/mat4.js'
import { FULLSCREEN_VERTEX } from './shaders.js'
import { DrawnFrom } from './drawn.js'

/** @import { Programs } from './programs.js' */
/** @import { Passes } from './passes.js' */
/** @import { FrameDescription, DrawItem } from '../frame.js' */
/** @import { Box3 } from '../value/Box3.js' */
/** @import { TargetPool } from './targets.js' */

/**
 * @typedef {object} Occlusion what the lit shader reads: the occlusion and how to look it up
 * @property {WebGLTexture} texture r: how much light from all round reaches each pixel; g: its depth (with float targets)
 * @property {boolean} depth the texture carries depth, for an upsample that keeps edges
 * @property {[number, number]} scale gl_FragCoord to its coordinates
 * @property {[number, number, number, number]} viewZ the view matrix's third row
 */

/**
 * @typedef {object} Ground a ground shadow, ready to lay on the ground
 * @property {WebGLTexture} texture how dark each texel is: the solids' shadow (r), glass's (g)
 * @property {WebGLTexture | null} glass the glass layer, at full size - where glass rests on the ground,
 *   its own shadow is left off
 * @property {[number, number, number, number]} rect its middle (x, z), half its width, and the ground's height
 * @property {number} opacity
 * @property {boolean} kept as the last frame drew it - the solids and the settings unchanged
 */


// ambient occlusion: samples round each pixel in a spiral (as scalable ambient obscurance, McGuire
// et al.), its start turned from pixel to pixel - an integer hash, as fract(sin()) differs from GPU to
// GPU. Each sample that rises above the surface hides as much of the sky as the cosine of its
// angle up from it, less the further away it is; in units of the radius, so it is the same at any
// scale. At strength 1, an inside corner - a box standing on a floor - is about half in shade
const OCCLUSION_FRAGMENT = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D uDepth;
uniform sampler2D uNormals;
uniform mat4 uInverseProjection;
uniform vec2 uSize;          // this target's pixels
uniform float uRadius;       // world units
uniform float uPixels;       // pixels a world unit spans at a distance of one (perspective) or anywhere (orthographic)
uniform float uPerspective;
uniform float uStrength;
out vec4 fragColor;
const int SAMPLES = 16;
vec3 viewAt(vec2 uv, float d) {
  vec4 p = uInverseProjection * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return x;
}
void main() {
  float d = texture(uDepth, vUv).r;
  if (d >= 1.0) {
    fragColor = vec4(1.0, 1e6, 0.0, 1.0);
    return;
  }
  vec3 p = viewAt(vUv, d);
  vec3 n = normalize(texture(uNormals, vUv).xyz * 2.0 - 1.0);
  // the radius in pixels here; less than one, nothing to find
  float px = min(uRadius * uPixels / (uPerspective > 0.5 ? -p.z : 1.0), uSize.y * 0.25);
  if (px < 1.0) {
    fragColor = vec4(1.0, -p.z, 0.0, 1.0);
    return;
  }
  // the spiral's turn from where the pixel sits in a 4 x 4 tile - sixteen turns spread evenly over
  // any 4 x 4 block, which the blur then takes out whole - nudged by a hash, so the tile doesn't show
  uvec2 at = uvec2(gl_FragCoord.xy);
  uint cell = (at.x & 3u) * 4u + (at.y & 3u);
  cell = ((cell & 1u) << 3) | ((cell & 2u) << 1) | ((cell & 4u) >> 1) | ((cell & 8u) >> 3);
  float spin = (float(cell) + float(hash(at.x + hash(at.y)) >> 24) / 256.0) * (6.2831853 / 16.0);
  float sum = 0.0;
  for (int i = 0; i < SAMPLES; i++) {
    float a = (float(i) + 0.5) / float(SAMPLES);
    float angle = a * 43.982297 + spin;  // seven turns
    vec2 uv = vUv + a * px * vec2(cos(angle), sin(angle)) / uSize;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) continue;
    float dq = texture(uDepth, uv).r;
    if (dq >= 1.0) continue;
    vec3 v = (viewAt(uv, dq) - p) / uRadius;
    float vv = dot(v, v);
    if (vv >= 1.0 || vv < 1e-6) continue;
    // a little off the cosine, so a curved or faceted surface doesn't shade itself
    sum += max(dot(v, n) * inversesqrt(vv) - 0.1, 0.0) * (1.0 - vv);
  }
  fragColor = vec4(clamp(1.0 - sum * uStrength * 4.0 / float(SAMPLES), 0.0, 1.0), -p.z, 0.0, 1.0);
}
`

// the occlusion blurred along one axis, each texel counting less the further its depth is from the
// middle one's - the spiral's noise smoothed out, edges kept
const OCCLUSION_BLUR_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uSource;
uniform ivec2 uStep;
out vec4 fragColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), last = textureSize(uSource, 0) - 1;
  vec2 c = texelFetch(uSource, p, 0).rg;
  float sum = c.r, total = 1.0;
  for (int i = 1; i <= 4; i++) {
    float g = exp(-float(i * i) / 8.0);
    for (int s = -1; s <= 1; s += 2) {
      vec2 t = texelFetch(uSource, clamp(p + uStep * i * s, ivec2(0), last), 0).rg;
#ifdef DEPTH
      float w = g * max(0.0, 1.0 - abs(t.g - c.g) / (c.g * 0.05 + 1e-4));
#else
      float w = g;
#endif
      sum += t.r * w;
      total += w;
    }
  }
  fragColor = vec4(sum / total, c.g, 0.0, 1.0);
}
`

// the ground shadow's darkness from the depth seen from below - darkest where things touch the
// ground, fading to nothing at the shadow's height - at half the depth's size, each texel the mean of
// the four depth texels under it: the solids' (r) and glass's (g)
const GROUND_DARKNESS_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uDepth;
#ifdef GLASS
// glass's layer: the light the glass above lets through (rgb, multiplied) and the lowest one's
// depth (a). Clear glass darkens it uGlassShadow (x), glass that stops all the light uGlassShadow (y)
uniform sampler2D uGlass;
uniform vec2 uGlassShadow;
#endif
out vec4 fragColor;
float dark(sampler2D map, ivec2 p) {
  float d = texelFetch(map, p, 0).r;
  return d < 1.0 ? 1.0 - d : 0.0;
}
// solid, glass
vec2 darkAt(ivec2 p) {
  vec2 c = vec2(dark(uDepth, p), 0.0);
#ifdef GLASS
  vec4 g = texelFetch(uGlass, p, 0);
  float through = dot(g.rgb, vec3(0.2126, 0.7152, 0.0722));
  if (g.a < 1.0) c.y = (1.0 - g.a) * mix(uGlassShadow.y, uGlassShadow.x, through);
#endif
  return c;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * 2;
  vec2 c = (darkAt(p) + darkAt(p + ivec2(1, 0)) + darkAt(p + ivec2(0, 1)) + darkAt(p + ivec2(1, 1))) * 0.25;
  fragColor = vec4(c, 0.0, 1.0);
}
`

// a gaussian along one axis, a tap a texel, as wide as the softness asks - the solids' and glass's
// darkness
const GROUND_BLUR_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uSource;
uniform ivec2 uStep;
uniform int uRadius;
out vec4 fragColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), last = textureSize(uSource, 0) - 1;
  float sigma = max(float(uRadius) * 0.5, 0.5);
  vec2 sum = texelFetch(uSource, p, 0).rg;
  float total = 1.0;
  for (int i = 1; i <= uRadius; i++) {
    float g = exp(-float(i * i) / (2.0 * sigma * sigma));
    sum += (texelFetch(uSource, clamp(p + uStep * i, ivec2(0), last), 0).rg + texelFetch(uSource, clamp(p - uStep * i, ivec2(0), last), 0).rg) * g;
    total += 2.0 * g;
  }
  fragColor = vec4(sum / total, 0.0, 1.0);
}
`

// the shadow laid on the ground: a square, faded towards its edges so it never shows as one
const GROUND_VERTEX = /* glsl */ `
uniform mat4 uViewProjection;
uniform vec4 uRect;          // middle x, middle z, half the width, the ground's height
out vec2 vUv;
void main() {
  vec2 p = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  vUv = p;
  gl_Position = uViewProjection * vec4(uRect.x + (p.x * 2.0 - 1.0) * uRect.z, uRect.w, uRect.y + (p.y * 2.0 - 1.0) * uRect.z, 1.0);
}
`
const GROUND_FRAGMENT = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D uShadow;
uniform float uOpacity;
#ifdef GLASS
// the glass layer at full size: its lowest glass's depth (a), 1 where there is none
uniform sampler2D uGlass;
#endif
out vec4 fragColor;
void main() {
  vec2 edge = smoothstep(0.0, 0.1, min(vUv, 1.0 - vUv));
  vec2 s = texture(uShadow, vUv).rg;
  float dark = s.r;
#ifdef GLASS
  // glass's shadow round it, but not where it rests - touching the ground, its lowest point in the
  // bottom few hundredths of the shadow's height: the ground under its foot is what is seen through
  // it, lit by the light it lets through (the lights' coloured shadows). Not under an overhang - a
  // tumbler flaring out above its foot, or the curve of a rounded foot, which a low view sees under -
  // where the ground is in its shadow. Read at full size, and pulled in a few texels from the foot's
  // edge (the highest of eight taps round it), so the shadow runs just under the rim of the foot
  float a = texture(uGlass, vUv).a;
  vec2 step = 3.0 / vec2(textureSize(uGlass, 0));
  for (int i = 0; i < 8; i++) {
    float t = float(i) * 0.7853982;
    a = max(a, texture(uGlass, vUv + vec2(cos(t), sin(t)) * step).a);
  }
  float resting = 1.0 - smoothstep(0.015, 0.035, a);
  dark = max(dark, s.g * (1.0 - resting));
#endif
  // premultiplied black, as much as the shadow is dark
  fragColor = vec4(0.0, 0.0, 0.0, dark * uOpacity * edge.x * edge.y);
}
`

// FXAA: where the picture's brightness changes sharply, blend along the edge rather than across it
// (Lottes's FXAA, in its small form)
const FXAA_FRAGMENT = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uTexel;
out vec4 fragColor;
float luma(vec4 c) { return dot(c.rgb, vec3(0.299, 0.587, 0.114)); }
void main() {
  vec4 m = texture(uSource, vUv);
  float lm = luma(m);
  float nw = luma(texture(uSource, vUv + vec2(-1.0, -1.0) * uTexel));
  float ne = luma(texture(uSource, vUv + vec2(1.0, -1.0) * uTexel));
  float sw = luma(texture(uSource, vUv + vec2(-1.0, 1.0) * uTexel));
  float se = luma(texture(uSource, vUv + vec2(1.0, 1.0) * uTexel));
  float lo = min(lm, min(min(nw, ne), min(sw, se)));
  float hi = max(lm, max(max(nw, ne), max(sw, se)));
  vec2 dir = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
  float reduce = max((nw + ne + sw + se) * 0.03125, 1.0 / 128.0);
  dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), -8.0, 8.0) * uTexel;
  vec4 a = 0.5 * (texture(uSource, vUv - dir / 6.0) + texture(uSource, vUv + dir / 6.0));
  vec4 b = 0.5 * a + 0.25 * (texture(uSource, vUv - dir * 0.5) + texture(uSource, vUv + dir * 0.5));
  float lb = luma(b);
  fragColor = lb < lo || lb > hi ? a : b;
}
`

const OCCLUSION = /** @type {[string, string]} */ ([FULLSCREEN_VERTEX, OCCLUSION_FRAGMENT])
const OCCLUSION_BLUR = /** @type {[string, string]} */ ([FULLSCREEN_VERTEX, OCCLUSION_BLUR_FRAGMENT])
const GROUND_DARKNESS = /** @type {[string, string]} */ ([FULLSCREEN_VERTEX, GROUND_DARKNESS_FRAGMENT])
const GROUND_BLUR = /** @type {[string, string]} */ ([FULLSCREEN_VERTEX, GROUND_BLUR_FRAGMENT])
const GROUND = /** @type {[string, string]} */ ([GROUND_VERTEX, GROUND_FRAGMENT])
const FXAA = /** @type {[string, string]} */ ([FULLSCREEN_VERTEX, FXAA_FRAGMENT])
const GROUND_SIZE = 512
// the darkness, and its blur, at half that
const GROUND_BLUR_SIZE = GROUND_SIZE / 2
// the widest blur, in texels of that
const GROUND_BLUR_RADIUS = 32
// how dark glass's ground shadow is, against a solid's - a pair: for clear glass, which lets all the
// light through but still bends it away, and for glass that stops it all (a dark drink). The shadow
// lies round the glass, never under it: the ground there is seen through the glass, and darkening it
// turns a glass of whisky nearly black from above
const GLASS_GROUND_SHADOW = [0.7, 1]

export class Effects {
  /** Where the solids were last: the ground shadow keeps its square until they move well out of it. @type {[number, number, number] | null} */ #square = null

  /** @param {WebGL2RenderingContext} gl @param {Programs} programs @param {TargetPool} targets */
  constructor(gl, programs, targets) {
    this.gl = gl
    this.programs = programs
    this.targets = targets
    this.reset()
  }

  /** Forget its GL objects - after a lost context, when they are already gone. */
  reset() {
    this.#square = null
    this.#groundDrawn.forget()
  }

  /** What the ground shadow was last drawn from: while that is the same, it is kept (drawn.js). */
  #groundDrawn = new DrawnFrom()

  /** The ground shadow is drawn afresh next frame: a caster was left out of it, its program still compiling. */
  forgetGround() {
    this.#groundDrawn.forget()
  }

  /**
   * Ambient occlusion for this frame, before the picture is drawn: the solids' depth and normals at
   * half size, the occlusion from them, blurred.
   * @param {FrameDescription} frame @param {Passes} passes
   * @param {{ strength: number, radius: number | null }} settings
   * @param {number} width @param {number} height the picture's pixels
   * @param {number} sceneSize the solids' size, for the default radius
   * @returns {Occlusion}
   */
  occlusion(frame, passes, settings, width, height, sceneSize) {
    const gl = this.gl
    const w = Math.max(1, Math.ceil(width / 2)), h = Math.max(1, Math.ceil(height / 2))
    const format = this.targets.float ? gl.RG16F : gl.RGBA8
    const normals = this.targets.get('ao-normals', { width: w, height: h, filter: 'nearest', depth: 'texture' })
    const found = this.targets.get('ao', { width: w, height: h, color: format })
    const blurred = this.targets.get('ao-blurred', { width: w, height: h, color: format })
    const { view, projection, viewProjection } = frame.camera

    // the solids' depth and view-space normals
    gl.bindFramebuffer(gl.FRAMEBUFFER, normals.framebuffer)
    gl.viewport(0, 0, w, h)
    gl.clearColor(0.5, 0.5, 1, 0)
    gl.depthMask(true)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.disable(gl.BLEND)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    const solids = frame.opaque.filter((item) => item.node.drawMode === 'triangles' && item.material.depthWrite)
    passes.drawDepth(solids, viewProjection, { normals: view })
    gl.disable(gl.CULL_FACE)

    // the occlusion from them
    gl.disable(gl.DEPTH_TEST)
    gl.depthMask(false)
    const radius = settings.radius ?? Math.max(sceneSize, 1e-6) / 20
    const occlusion = this.programs.ready('ssao', [], OCCLUSION)
    this.programs.bound.useProgram(occlusion.program)
    gl.bindFramebuffer(gl.FRAMEBUFFER, found.framebuffer)
    occlusion.set('uDepth', normals.depthTexture)
    occlusion.set('uNormals', normals.texture)
    occlusion.set('uInverseProjection', mat4.invert(new Float32Array(16), projection) ?? mat4.identity(new Float32Array(16)))
    occlusion.set('uSize', [w, h])
    occlusion.set('uRadius', radius)
    occlusion.set('uPixels', (projection[5] * h) / 2)
    occlusion.set('uPerspective', projection[15] === 0 ? 1 : 0)
    occlusion.set('uStrength', settings.strength)
    this.programs.drawFullscreen()

    // blurred across, then down
    const defines = this.targets.float ? ['DEPTH'] : []
    const blur = this.programs.ready('ssao-blur', defines, OCCLUSION_BLUR)
    this.programs.bound.useProgram(blur.program)
    gl.bindFramebuffer(gl.FRAMEBUFFER, blurred.framebuffer)
    blur.set('uSource', found.texture)
    blur.set('uStep', [1, 0])
    this.programs.drawFullscreen()
    gl.bindFramebuffer(gl.FRAMEBUFFER, found.framebuffer)
    blur.set('uSource', blurred.texture)
    blur.set('uStep', [0, 1])
    this.programs.drawFullscreen()

    gl.depthMask(true)
    gl.enable(gl.DEPTH_TEST)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return {
      texture: /** @type {WebGLTexture} */ (found.texture), depth: this.targets.float, scale: [1 / width, 1 / height],
      viewZ: [view[2], view[6], view[10], view[14]],
    }
  }

  /**
   * A ground shadow for this frame, before the picture is drawn: the solids' depth from below the
   * ground, made into darkness and blurred - glass's too, round it but not where it rests, darker the
   * more it stops the light (GLASS_GROUND_SHADOW). Null when there is nothing to cast it.
   * @param {DrawItem[]} solids @param {DrawItem[]} glass @param {Box3} box their world bounds @param {Passes} passes
   * @param {{ opacity: number, softness: number, height: number | null, y: number | null, size: number | null }} settings
   * @returns {Ground | null}
   */
  groundShadow(solids, glass, box, passes, settings) {
    if ((!solids.length && !glass.length) || box.isEmpty()) return null
    const gl = this.gl
    const [x0, y0, z0] = box.min, [x1, y1, z1] = box.max
    const extent = Math.max(x1 - x0, y1 - y0, z1 - z0, 1e-6)
    const ground = settings.y ?? y0
    const height = settings.height ?? extent / 2
    const half = this.#squareFor((x0 + x1) / 2, (z0 + z1) / 2, settings.size !== null ? settings.size / 2 : Math.max(x1 - x0, z1 - z0) * 0.5 + height * 0.75)
    const [cx, cz, h] = half
    const depth = this.targets.get('ground-depth', { width: GROUND_SIZE, height: GROUND_SIZE, color: null, depth: 'texture' })
    // glass's layer: what it lets through, and its depth - more than 8 bits where floats can be drawn to
    const glassLayer = glass.length ? this.targets.get('ground-glass', { width: GROUND_SIZE, height: GROUND_SIZE, color: this.targets.float ? gl.RGBA16F : gl.RGBA8 }) : null
    const a = this.targets.get('ground-a', { width: GROUND_BLUR_SIZE, height: GROUND_BLUR_SIZE })
    const b = this.targets.get('ground-b', { width: GROUND_BLUR_SIZE, height: GROUND_BLUR_SIZE })

    // depth up from the ground: x and z across the square, height up to `height`
    const viewProjection = new Float32Array([1 / h, 0, 0, 0, 0, 0, 2 / height, 0, 0, 1 / h, 0, 0, -cx / h, -cz / h, (-2 * ground) / height - 1, 1])
    const radius = Math.round(1 + settings.softness * (GROUND_BLUR_RADIUS - 1))
    const result = { texture: /** @type {WebGLTexture} */ (a.texture), glass: glassLayer ? /** @type {WebGLTexture} */ (glassLayer.texture) : null, rect: /** @type {[number, number, number, number]} */ ([cx, cz, h, ground]), opacity: settings.opacity, kept: false }
    // like a shadow map, it doesn't depend on the camera: drawn again only when the solids, its
    // square or its blur changed - or the pool handed out new targets
    result.kept = this.#groundDrawn.begin().object(depth).object(a).object(b).numbers(viewProjection).number(radius).casters(solids).object(glassLayer).casters(glass, true).same()
    if (result.kept) return result
    gl.bindFramebuffer(gl.FRAMEBUFFER, depth.framebuffer)
    gl.viewport(0, 0, GROUND_SIZE, GROUND_SIZE)
    gl.depthMask(true)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    passes.drawDepth(solids, viewProjection)
    if (glassLayer) passes.glassLayer(glassLayer, glass, viewProjection)

    // darkness, then blurred across and down
    gl.disable(gl.DEPTH_TEST)
    gl.depthMask(false)
    gl.viewport(0, 0, GROUND_BLUR_SIZE, GROUND_BLUR_SIZE)
    const darkness = this.programs.ready('ground-darkness', glassLayer ? ['GLASS'] : [], GROUND_DARKNESS)
    this.programs.bound.useProgram(darkness.program)
    gl.bindFramebuffer(gl.FRAMEBUFFER, a.framebuffer)
    darkness.set('uDepth', depth.depthTexture)
    if (glassLayer) {
      darkness.set('uGlass', glassLayer.texture)
      darkness.set('uGlassShadow', GLASS_GROUND_SHADOW)
    }
    this.programs.drawFullscreen()
    const blur = this.programs.ready('ground-blur', [], GROUND_BLUR)
    this.programs.bound.useProgram(blur.program)
    blur.set('uRadius', radius)
    gl.bindFramebuffer(gl.FRAMEBUFFER, b.framebuffer)
    blur.set('uSource', a.texture)
    blur.set('uStep', [1, 0])
    this.programs.drawFullscreen()
    gl.bindFramebuffer(gl.FRAMEBUFFER, a.framebuffer)
    blur.set('uSource', b.texture)
    blur.set('uStep', [0, 1])
    this.programs.drawFullscreen()
    gl.depthMask(true)
    gl.enable(gl.DEPTH_TEST)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return result
  }

  /**
   * Lay the ground shadow on the ground, over the opaque things drawn so far - hidden by what is in
   * front of it, over a floor at the same height.
   * @param {Ground} ground @param {FrameDescription} frame
   */
  drawGround(ground, frame) {
    const gl = this.gl
    const program = this.programs.ready('ground', ground.glass ? ['GLASS'] : [], GROUND)
    this.programs.bound.useProgram(program.program)
    program.set('uViewProjection', frame.camera.viewProjection)
    program.set('uRect', ground.rect)
    program.set('uShadow', ground.texture)
    if (ground.glass) program.set('uGlass', ground.glass)
    program.set('uOpacity', ground.opacity)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.depthMask(false)
    gl.disable(gl.CULL_FACE)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.enable(gl.POLYGON_OFFSET_FILL)
    gl.polygonOffset(-1, -4)
    this.programs.drawEmpty(gl.TRIANGLE_STRIP, 4)
    gl.disable(gl.POLYGON_OFFSET_FILL)
    gl.disable(gl.BLEND)
    gl.depthMask(true)
  }

  /**
   * FXAA, a step of the picture's post chain: the picture smoothed into `output`.
   * @param {WebGLTexture} picture @param {WebGLFramebuffer | null} output null: the canvas
   * @param {number} width @param {number} height
   */
  fxaa(picture, output, width, height) {
    const gl = this.gl
    this.programs.fullscreenPasses(() => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, output)
      gl.viewport(0, 0, width, height)
      const program = this.programs.ready('fxaa', [], FXAA)
      this.programs.bound.useProgram(program.program)
      program.set('uSource', picture)
      program.set('uTexel', [1 / width, 1 / height])
      this.programs.drawFullscreen()
    })
  }

  /**
   * The ground shadow's square: kept while the solids stay well inside it, so a turning model's
   * shadow doesn't change scale every frame; otherwise snapped to steps, so it changes seldom.
   * @param {number} x @param {number} z @param {number} half
   * @returns {[number, number, number]}
   */
  #squareFor(x, z, half) {
    const s = this.#square
    if (s && half <= s[2] && half > s[2] * 0.7 && Math.abs(x - s[0]) < s[2] * 0.1 && Math.abs(z - s[1]) < s[2] * 0.1) return s
    const h = 2 ** (Math.ceil(Math.log2(half) * 4) / 4)
    const grid = h / 16
    this.#square = [Math.round(x / grid) * grid, Math.round(z / grid) * grid, h]
    return this.#square
  }
}
