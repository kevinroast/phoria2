// Gaussian splats drawn: each splat a quad on the screen, shaped to the ellipse its ellipsoid makes
// there, with a gaussian falloff, blended back to front. A capture's splats are sent once, packed two
// texels a splat into an unsigned-integer texture - and, for a capture with view-dependent colour, its
// harmonics a byte each into a second, read only by the shaders that add them. A frame sends only the
// order to draw them in, sorted again when the view has turned enough to change it. Loaded the first
// time a frame has splats.

import { warnOnce } from '../validate.js'

/** @import { Programs } from './programs.js' */
/** @import { GLState } from './glstate.js' */
/** @import { SplatData } from '../splat/data.js' */
/** @import { Geometry } from '../geometry/Geometry.js' */

/**
 * How a capture is drawn this time.
 * @typedef {object} SplatDraw
 * @property {Geometry} geometry its centres - its GPU copies are freed when this is disposed
 * @property {object} key whose drawing this is - a node, as one renderer draws it: each keeps an order
 *   of its own, so copies of a capture, each seen from its own side, don't take turns at one
 * @property {Float32Array | number[]} modelView @property {Float32Array | number[]} projection
 * @property {number} width @property {number} height the target's size, in device pixels
 * @property {boolean} linear the target takes linear light
 * @property {number} opacity
 * @property {ArrayLike<number>} worldMatrix the node's
 * @property {ArrayLike<number> | null} clip its section plane in world space, [nx, ny, nz, d]: cut away where n.p + d > 0
 */

/** No section plane: nothing is past it. */
const NO_CLIP = new Float32Array([0, 0, 0, -1])

/**
 * A world-space plane ([n, d], cut away where n.p + d > 0) in a node's own space, through its world matrix.
 * @param {ArrayLike<number>} plane @param {ArrayLike<number>} m @param {Float32Array} [out]
 */
export function planeInModel(plane, m, out = new Float32Array(4)) {
  const x = plane[0], y = plane[1], z = plane[2], d = plane[3]
  out[0] = x * m[0] + y * m[1] + z * m[2]
  out[1] = x * m[4] + y * m[5] + z * m[6]
  out[2] = x * m[8] + y * m[9] + z * m[10]
  out[3] = x * m[12] + y * m[13] + z * m[14] + d
  return out
}

/** Splats a texture row holds (two texels each in the first texture, up to three in the second). */
const ROW = 1024

/** Texels a splat's harmonics take, by degree: 9, 24 or 45 bytes, in 16-byte texels. */
const SH_TEXELS = [0, 1, 2, 3]

const VERTEX = /* glsl */ `
precision highp float;
precision highp int;
precision highp usampler2D;
layout(location = 0) in uint aIndex;
uniform usampler2D uSplats;
uniform mat4 uModelView;
uniform mat4 uProjection;
uniform vec2 uViewport;     // device pixels
uniform float uOpacity;
uniform bool uAntialiased;  // trained with the mip-splatting filter: its opacity is kept as the filter widens it
uniform vec4 uClip;         // a section plane in the capture's space: a splat whose centre is past it isn't drawn
out vec4 vColor;
#if SH_DEGREE > 0
uniform usampler2D uSH;     // its higher harmonics, a byte each r, g, b: (byte - 128) / 128
uniform vec3 uEye;          // the camera, in the capture's space
uniform vec3 uLook;         // which way an orthographic camera looks there - from everywhere
uniform bool uOrtho;

// a coefficient's byte k, and coefficient c's r, g, b, from the words fetched
#define SH_BYTE(k) (float((w[(k) >> 2] >> uint(((k) & 3) * 8)) & 255u) / 128.0 - 1.0)
#define SH(c) vec3(SH_BYTE((c) * 3), SH_BYTE((c) * 3 + 1), SH_BYTE((c) * 3 + 2))

// the colour the higher harmonics add, seen along dir (a unit vector from the camera to the splat):
// the bands the training fitted, in its own constants and order
vec3 viewColour(int i, vec3 dir) {
  ivec2 at = ivec2((i % ${ROW}) * SH_TEXELS, i / ${ROW});
  uint w[SH_TEXELS * 4];
  uvec4 t = texelFetch(uSH, at, 0);
  w[0] = t.x; w[1] = t.y; w[2] = t.z; w[3] = t.w;
#if SH_DEGREE > 1
  t = texelFetch(uSH, at + ivec2(1, 0), 0);
  w[4] = t.x; w[5] = t.y; w[6] = t.z; w[7] = t.w;
#endif
#if SH_DEGREE > 2
  t = texelFetch(uSH, at + ivec2(2, 0), 0);
  w[8] = t.x; w[9] = t.y; w[10] = t.z; w[11] = t.w;
#endif
  float x = dir.x, y = dir.y, z = dir.z;
  vec3 c = 0.48860251 * (-y * SH(0) + z * SH(1) - x * SH(2));
#if SH_DEGREE > 1
  float xx = x * x, yy = y * y, zz = z * z, xy = x * y, yz = y * z, xz = x * z;
  c += 1.09254843 * xy * SH(3) - 1.09254843 * yz * SH(4) + 0.31539157 * (2.0 * zz - xx - yy) * SH(5)
     - 1.09254843 * xz * SH(6) + 0.54627422 * (xx - yy) * SH(7);
#endif
#if SH_DEGREE > 2
  c += -0.59004359 * y * (3.0 * xx - yy) * SH(8) + 2.89061144 * xy * z * SH(9)
     - 0.45704580 * y * (4.0 * zz - xx - yy) * SH(10) + 0.37317633 * z * (2.0 * zz - 3.0 * xx - 3.0 * yy) * SH(11)
     - 0.45704580 * x * (4.0 * zz - xx - yy) * SH(12) + 1.44530572 * z * (xx - yy) * SH(13)
     - 0.59004359 * x * (xx - 3.0 * yy) * SH(14);
#endif
  return c;
}
#endif
out vec2 vPosition;         // where in the gaussian, in standard deviations along its axes
#ifdef PICK
flat out uint vIndex;
#endif

// the quad reaches this many standard deviations: where a splat has faded to under a fiftieth of its
// opacity (e^-4) - the cut the viewers it follows make
const float REACH = 2.8284271;

void main() {
  int i = int(aIndex);
  ivec2 at = ivec2((i % ${ROW}) * 2, i / ${ROW});
  uvec4 a = texelFetch(uSplats, at, 0);
  uvec4 b = texelFetch(uSplats, at + ivec2(1, 0), 0);
  vec3 centre = uintBitsToFloat(a.xyz);
  if (dot(uClip.xyz, centre) + uClip.w > 0.0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  vec4 view = uModelView * vec4(centre, 1.0);
  vec4 clip = uProjection * view;
  // behind the camera, past the near or far plane - or, in a picture, well outside it: no quad
  bool outside = clip.w <= 0.0 || clip.z < -clip.w || clip.z > clip.w;
#ifndef PICK
  // (a pick's view is a few pixels round the pointer: a big splat centred outside them may still
  // cover it, so there every splat ahead keeps its quad)
  float edge = 1.2 * clip.w;
  outside = outside || clip.x < -edge || clip.x > edge || clip.y < -edge || clip.y > edge;
#endif
  if (outside) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  vec4 q = vec4(unpackHalf2x16(b.x), unpackHalf2x16(b.y));
  vec3 s = vec3(unpackHalf2x16(b.z), unpackHalf2x16(b.w).x);
  // its axes, turned and sized - then into the view: the covariance there is M Mᵀ
  float x = q.x, y = q.y, z = q.z, w = q.w;
  mat3 turn = mat3(
    1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + w * z), 2.0 * (x * z - w * y),
    2.0 * (x * y - w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + w * x),
    2.0 * (x * z + w * y), 2.0 * (y * z - w * x), 1.0 - 2.0 * (x * x + y * y));
  mat3 m = mat3(uModelView) * turn * mat3(s.x, 0.0, 0.0, 0.0, s.y, 0.0, 0.0, 0.0, s.z);
  mat3 cov = m * transpose(m);
  // onto the screen, in device pixels: the projection's slope at the centre (perspective divides by
  // depth; an orthographic projection, whose w row is 0 0 0 1, doesn't)
  vec2 focal = vec2(uProjection[0][0], uProjection[1][1]) * uViewport * 0.5;
  mat3 j;
  if (uProjection[3][3] == 1.0) {
    j = mat3(focal.x, 0.0, 0.0, 0.0, focal.y, 0.0, 0.0, 0.0, 0.0);
  } else {
    float d = -view.z;
    j = mat3(focal.x / d, 0.0, 0.0, 0.0, focal.y / d, 0.0, focal.x * view.x / (d * d), focal.y * view.y / (d * d), 0.0);
  }
  mat3 screen = j * cov * transpose(j);
  float c00 = screen[0][0], c01 = screen[0][1], c11 = screen[1][1];
  // a third of a pixel more each way, so the smallest splats still cover a pixel's centre
  float det0 = c00 * c11 - c01 * c01;
  c00 += 0.3;
  c11 += 0.3;
  float det = c00 * c11 - c01 * c01;
  float opacity = uOpacity * float((b.w >> 16u) & 255u) / 255.0;
  if (uAntialiased) opacity *= sqrt(max(det0 / det, 0.0));
  // the ellipse's axes: the eigenvectors and the square roots of the eigenvalues
  float mid = 0.5 * (c00 + c11), radius = length(vec2(0.5 * (c00 - c11), c01));
  float l1 = mid + radius, l2 = max(mid - radius, 0.0);
  vec2 major = abs(c01) > 1e-12 ? normalize(vec2(c01, l1 - c00)) : (c00 >= c11 ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  vec2 minor = vec2(-major.y, major.x);
  major *= min(sqrt(l1), 2048.0);
  minor *= min(sqrt(l2), 2048.0);
  // two triangles as a strip: the corners from the vertex's number
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vPosition = corner * REACH;
  vec2 offset = (vPosition.x * major + vPosition.y * minor) * 2.0 / uViewport;
  gl_Position = vec4(clip.xy / clip.w + offset, clip.z / clip.w, 1.0);
  // its base colour, ten bits a channel from -1 in steps of 1/255: training leaves it outside 0-1 where
  // the harmonics bring it back, so it is held to what shows only once they are added
  uint rgb = a.w;
  vColor = vec4(vec3(float(rgb & 1023u), float((rgb >> 10u) & 1023u), float((rgb >> 20u) & 1023u)) / 255.0 - 1.0, 1.0);
#if SH_DEGREE > 0
  vColor.rgb = max(vColor.rgb + viewColour(i, uOrtho ? uLook : normalize(centre - uEye)), 0.0);
#else
  vColor.rgb = clamp(vColor.rgb, 0.0, 1.0);
#endif
  vColor.a = opacity;
#ifdef PICK
  vIndex = aIndex;
#endif
}
`

const FRAGMENT = /* glsl */ `
precision highp float;
precision highp int;
in vec4 vColor;
in vec2 vPosition;
#ifdef PICK
flat in uint vIndex;
uniform uint uPickId;
layout(location = 0) out uvec4 pickOut;
#else
out vec4 fragColor;
#endif
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
void main() {
  float alpha = vColor.a * exp(-0.5 * dot(vPosition, vPosition));
#ifdef PICK
  // picked where it looks solid enough: a faint haze, or a splat's soft edge, lets the pointer through
  if (alpha < PICK_ALPHA) discard;
  pickOut = uvec4(uPickId, vIndex, floatBitsToUint(gl_FragCoord.z), 1u);
  return;
#else
  if (alpha < 1.0 / 255.0) discard;
#endif
  // splats are trained blending sRGB values - which the plain picture does; a linear one gets their
  // light, blended as light (near, not the same)
#if defined(LINEAR_OUTPUT) && !defined(PICK)
  fragColor = vec4(srgbToLinear(vColor.rgb) * alpha, alpha);
#elif !defined(PICK)
  fragColor = vec4(vColor.rgb * alpha, alpha);
#endif
}
`

/**
 * The order a capture's splats are drawn in, for one drawing of it (a SplatDraw's key): what depends
 * on where it is seen from.
 * @typedef {object} Order
 * @property {number} id @property {WebGLVertexArrayObject} vao @property {WebGLBuffer} buffer
 * @property {Uint32Array} indices
 * @property {Float64Array} row the depth row last sorted by, or asked to be
 * @property {boolean} sorted
 * @property {boolean} pending a sort asked of the worker, not back yet
 * @property {Uint32Array | null} fresh its answer, to upload at the next draw
 * @property {Uint32Array | null} spare the order before it, sent back to the worker to sort into
 */

/**
 * A capture's GPU copies - the splats themselves, shared by everything that draws them - and each
 * drawing's order. It holds nothing of the capture's own, so the capture can be collected.
 * @typedef {object} Copies
 * @property {number} count
 * @property {WebGLTexture} texture @property {WebGLTexture | null} sh its harmonics, where it has them
 * @property {Float32Array} depths @property {Uint32Array} counts the main-thread sort's scratch
 * @property {WeakMap<object, Order>} orderOf @property {Map<number, Order>} orders every order, by id
 * @property {number} nextId
 * @property {Worker | null} worker sorting a big capture off the main thread, once made - for all its orders
 * @property {boolean} freed
 * @property {() => void} unwatch stop listening for its geometry's disposal
 */

/** How solid a splat must look where the pointer is to be picked there. */
const PICK_ALPHA = 0.3

/** A capture this big is sorted in a worker - below it, sorting is quicker than asking. */
const WORKER_FROM = 50000

/**
 * A float's 16-bit half, rounded to nearest, from the float's own bits - so nothing goes by way of
 * memory to get at them.
 * @param {number} x a float32's bits
 */
function half(x) {
  const sign = (x >>> 16) & 0x8000, exp = ((x >>> 23) & 0xff) - 112, mant = x & 0x7fffff
  if (exp >= 31) return sign | 0x7c00
  if (exp <= 0) {
    if (exp < -10) return sign
    const shift = 14 - exp
    return sign | (((mant | 0x800000) + (1 << (shift - 1))) >>> shift)
  }
  // round: a carry into the exponent is right
  return (sign | (exp << 10) | (mant >>> 13)) + ((mant >>> 12) & 1)
}
/** 0-1 as a byte. @param {number} v */
const byte = (v) => (v >= 1 ? 255 : v > 0 ? (v * 255 + 0.5) | 0 : 0)
/** A colour as ten bits: 255 steps to 1, from -1 up to 3. @param {number} v */
const ten = (v) => (v >= 3 ? 1023 : v > -1 ? ((v + 1) * 255 + 0.5) | 0 : 0)
/** A float array's bits. @param {Float32Array} a */
const bitsOf = (a) => (a instanceof Float32Array ? new Uint32Array(a.buffer, a.byteOffset, a.length) : new Uint32Array(Float32Array.from(a).buffer))

/**
 * The splats packed, two texels a splat: x, y, z as float bits and r, g, b in ten bits each - 255 steps
 * to 1, from -1 up to 3, so a colour of whole bytes is kept exactly and one outside 0-1 isn't cut short
 * before its harmonics are added; then the turn as four halves, the radii as three, and the opacity
 * as a byte.
 * @param {SplatData} d @returns {Uint32Array}
 */
export function pack(d) {
  const count = d.count
  const out = new Uint32Array(Math.ceil(count / ROW) * ROW * 8)
  const p = bitsOf(d.positions), q = bitsOf(d.rotations), s = bitsOf(d.scales), c = d.colors, opacities = d.opacities
  for (let i = 0, o = 0, i3 = 0, i4 = 0; i < count; i++, o += 8, i3 += 3, i4 += 4) {
    out[o] = p[i3]
    out[o + 1] = p[i3 + 1]
    out[o + 2] = p[i3 + 2]
    out[o + 3] = ten(c[i3]) | (ten(c[i3 + 1]) << 10) | (ten(c[i3 + 2]) << 20)
    out[o + 4] = half(q[i4]) | (half(q[i4 + 1]) << 16)
    out[o + 5] = half(q[i4 + 2]) | (half(q[i4 + 3]) << 16)
    out[o + 6] = half(s[i3]) | (half(s[i3 + 1]) << 16)
    out[o + 7] = half(s[i3 + 2]) | (byte(opacities[i]) << 16)
  }
  return out
}

/**
 * The higher harmonics packed for the GPU: each splat's bytes as they are, in its own run of 16-byte
 * texels (the last part-filled). Null for a capture without them.
 * @param {SplatData} d @returns {Uint32Array | null}
 */
export function packSH(d) {
  if (!d.sh || !d.shDegree) return null
  const sh = d.sh, count = d.count, texels = SH_TEXELS[d.shDegree], bytes = sh.length / count, wide = texels * 16
  const out = new Uint32Array(Math.ceil(count / ROW) * ROW * texels * 4)
  const u8 = new Uint8Array(out.buffer)
  if (bytes < 24) {
    // a few bytes each (degree 1's nine): quicker a byte at a time than through a view of each splat's
    for (let i = 0, from = 0, to = 0; i < count; i++, to += wide) {
      for (let k = 0; k < bytes; k++) u8[to + k] = sh[from++]
    }
  } else {
    for (let i = 0; i < count; i++) u8.set(sh.subarray(i * bytes, (i + 1) * bytes), i * wide)
  }
  return out
}

/**
 * Where the camera is, in a node's own space - and which way it looks there, for an orthographic one -
 * from its model-view matrix (the inverse of its upper 3x3, applied to the way back from the view).
 * @param {ArrayLike<number>} m @param {Float32Array} eye @param {Float32Array} look
 */
export function eyeIn(m, eye, look) {
  const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], k = m[10]
  // the inverse's rows, by cofactors (column-major m: column j is m[4j..4j+2])
  const A = e * k - f * h, B = -(b * k - c * h), C = b * f - c * e
  const D = -(d * k - f * g), E = a * k - c * g, F = -(a * f - c * d)
  const G = d * h - e * g, H = -(a * h - b * g), K = a * e - b * d
  const det = a * A + d * B + g * C || 1
  const tx = m[12], ty = m[13], tz = m[14]
  eye[0] = -(A * tx + D * ty + G * tz) / det
  eye[1] = -(B * tx + E * ty + H * tz) / det
  eye[2] = -(C * tx + F * ty + K * tz) / det
  // the view's -z, back in the node's space
  const lx = -G / det, ly = -H / det, lz = -K / det, len = Math.hypot(lx, ly, lz) || 1
  look[0] = lx / len
  look[1] = ly / len
  look[2] = lz / len
}

/**
 * The splats' order back to front - furthest first - by their depth along a model-view matrix's z row,
 * in a 16-bit counting sort.
 * @param {Float32Array} positions @param {number} count @param {ArrayLike<number>} row the z row: m[2], m[6], m[10], m[14]
 * @param {Uint32Array} out @param {Float32Array} depths scratch, a float a splat @param {Uint32Array} counts scratch, 65536
 */
export function sortSplats(positions, count, row, out, depths, counts) {
  const r0 = row[0], r1 = row[1], r2 = row[2], r3 = row[3]
  let min = Infinity, max = -Infinity
  for (let i = 0; i < count; i++) {
    const z = r0 * positions[i * 3] + r1 * positions[i * 3 + 1] + r2 * positions[i * 3 + 2] + r3
    depths[i] = z
    if (z < min) min = z
    if (z > max) max = z
  }
  // view-space z is negative ahead: the smallest is the furthest, drawn first
  const k = max > min ? 65535 / (max - min) : 0
  counts.fill(0)
  for (let i = 0; i < count; i++) {
    const b = ((depths[i] - min) * k) | 0
    depths[i] = b
    counts[b]++
  }
  for (let b = 1; b < 65536; b++) counts[b] += counts[b - 1]
  for (let i = count - 1; i >= 0; i--) out[--counts[depths[i]]] = i
}

// the worker's code: the sort above, from its own source - so it needs no file of its own
const WORKER = () => `const sortSplats = ${sortSplats.toString()}
let positions, count, depths, counts = new Uint32Array(65536)
onmessage = ({ data }) => {
  if (data.positions) { positions = data.positions; count = data.count; depths = new Float32Array(count); return }
  const out = data.out && data.out.length === count ? data.out : new Uint32Array(count)
  sortSplats(positions, count, data.row, out, depths, counts)
  postMessage({ id: data.id, out }, [out.buffer])
}`
/** @type {string | null} */
let workerUrl = null
// workers that can't be made from a blob (a content security policy): sorted on the main thread
const WORKERS_FAIL = { failed: false }
function workersFail() {
  WORKERS_FAIL.failed = true
  warnOnce(WORKERS_FAIL, "Gaussian splats are sorted on the main thread - a worker couldn't be made from a blob: url (a content security policy may need worker-src blob:)")
}

export class SplatDrawer {
  /**
   * @param {WebGL2RenderingContext} gl @param {Programs} programs
   * @param {() => void} [onSorted] a worker's sort is back: draw again
   */
  constructor(gl, programs, onSorted = () => {}) {
    this.gl = gl
    this.programs = programs
    this.onSorted = onSorted
    this.plane = new Float32Array(4)
    this.eye = new Float32Array(3)
    this.look = new Float32Array(3)
    /** @type {WeakMap<SplatData, Copies>} */
    this.copies = new WeakMap()
    /** Every capture's copies, for dispose(). @type {Set<Copies>} */
    this.all = new Set()
    /** The most splats a capture can have here: a texture row holds 1,024, and a texture so many rows. */
    this.most = (gl.getParameter(gl.MAX_TEXTURE_SIZE) || Infinity) * ROW
    /** Whose order a pick draws in, for a capture nothing has drawn yet. */
    this.pickKey = {}
    // a capture - or a node drawing one - dropped without dispose(): what was made for it is freed
    // once it is collected. What frees it holds neither, or they never would be
    this.collected = typeof FinalizationRegistry === 'undefined' ? null : new FinalizationRegistry((/** @type {() => void} */ free) => free())
  }

  /**
   * Draw a capture into what is bound, blended over it - depth tested, not written.
   * @param {SplatData} data @param {SplatDraw} how @param {GLState} gs
   * @returns {number} draw calls
   */
  draw(data, how, gs) {
    if (!data.count || this.#tooMany(data)) return 0
    const gl = this.gl
    const { linear, opacity } = how
    const c = this.#copiesOf(data, how.geometry)
    const o = this.#orderOf(c, how.key)
    // a worker's order, back: drawn from now (its old buffer goes back to it, to sort into next)
    if (o.fresh) {
      const fresh = o.fresh
      o.fresh = null
      o.spare = o.indices
      o.indices = fresh
      gl.bindBuffer(gl.ARRAY_BUFFER, o.buffer)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, fresh)
    }
    // sorted again when the view turns: the depth row is all the order depends on. The first sort is
    // here and now, so the first frame is right; after that a big capture's are the worker's, a frame
    // or two behind the view while it turns
    const modelView = how.modelView
    const row = [modelView[2], modelView[6], modelView[10], modelView[14]]
    if (!o.sorted || (!o.pending && row.some((v, k) => Math.abs(v - o.row[k]) > 1e-4 * (k === 3 ? Math.max(1, Math.abs(o.row[3])) : 1)))) {
      o.row.set(row)
      const worker = o.sorted ? this.#workerFor(data, c) : null
      if (worker) {
        o.pending = true
        const out = o.spare
        o.spare = null
        worker.postMessage({ id: o.id, row, out }, out ? [out.buffer] : [])
      } else {
        sortSplats(data.positions, data.count, row, o.indices, c.depths, c.counts)
        o.sorted = true
        gl.bindBuffer(gl.ARRAY_BUFFER, o.buffer)
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, o.indices)
      }
    }
    // with its view-dependent colour: a shader of its own for each degree
    const defines = [`SH_DEGREE ${c.sh ? data.shDegree : 0}`, `SH_TEXELS ${SH_TEXELS[c.sh ? data.shDegree : 0]}`]
    if (linear) defines.push('LINEAR_OUTPUT')
    const program = this.programs.ready('splats', defines, [VERTEX, FRAGMENT])
    if (program.failed) throw new Error(`phoria2: ${program.failed}`)
    gs.useProgram(program.program)
    this.#setUniforms(program, data, c, how, opacity)
    if (c.sh) {
      eyeIn(modelView, this.eye, this.look)
      program.set('uSH', c.sh)
      program.set('uEye', this.eye)
      program.set('uLook', this.look)
      program.set('uOrtho', how.projection[15] === 1 ? 1 : 0)
    }
    gs.depthMask(false)
    gs.set(gl.DEPTH_TEST, true)
    gs.set(gl.CULL_FACE, false)
    gs.set(gl.BLEND, true)
    gs.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    this.programs.bound.bindVertexArray(o.vao)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, data.count)
    this.programs.bound.bindVertexArray(null)
    return 1
  }

  /**
   * Draw a capture into the pick target - bound, depth tested and written, not blended - each splat
   * that looks solid enough as its number, so the nearest under the pointer is the one read back.
   * @param {SplatData} data @param {Omit<SplatDraw, 'key'>} how @param {number} id the pick's number for the capture
   */
  pick(data, how, id) {
    if (!data.count || this.#tooMany(data)) return
    const gl = this.gl
    const c = this.#copiesOf(data, how.geometry)
    // depth tested, so any order does: one a draw has made - else its own, the splats as they come
    let o = c.orders.values().next().value
    if (!o) {
      o = this.#orderOf(c, this.pickKey)
      for (let i = 0; i < data.count; i++) o.indices[i] = i
      gl.bindBuffer(gl.ARRAY_BUFFER, o.buffer)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, o.indices)
    }
    // its colour doesn't matter: never its harmonics
    const program = this.programs.ready('splats-pick', ['PICK', `PICK_ALPHA ${PICK_ALPHA.toFixed(3)}`, 'SH_DEGREE 0', 'SH_TEXELS 0'], [VERTEX, FRAGMENT])
    if (program.failed) return
    this.programs.bound.useProgram(program.program)
    this.#setUniforms(program, data, c, how, how.opacity)
    program.set('uPickId', id)
    gl.disable(gl.CULL_FACE)
    this.programs.bound.bindVertexArray(o.vao)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, data.count)
    this.programs.bound.bindVertexArray(null)
  }

  /**
   * More splats than this GPU's textures hold: left out, saying how many it can take.
   * @param {SplatData} data
   */
  #tooMany(data) {
    if (data.count <= this.most) return false
    warnOnce(data, `a capture of ${data.count.toLocaleString('en')} splats is more than this GPU can hold (${this.most.toLocaleString('en')}) - it isn't drawn; load it with maxSplats: ${this.most}`)
    return true
  }

  /**
   * @param {import('./programs.js').Program} program @param {SplatData} data @param {Copies} c
   * @param {Omit<SplatDraw, 'key'>} how @param {number} opacity
   */
  #setUniforms(program, data, c, how, opacity) {
    program.set('uSplats', c.texture)
    program.set('uModelView', how.modelView)
    program.set('uProjection', how.projection)
    program.set('uViewport', [how.width, how.height])
    program.set('uOpacity', opacity)
    program.set('uAntialiased', data.antialiased ? 1 : 0)
    program.set('uClip', how.clip ? planeInModel(how.clip, how.worldMatrix, this.plane) : NO_CLIP)
  }

  /**
   * The worker sorting a big capture - for every order of it, one after another - made the first time
   * it's wanted: none for a small one, or where there are no workers (or none may be made from a blob).
   * @param {SplatData} data @param {Copies} c @returns {Worker | null}
   */
  #workerFor(data, c) {
    if (c.worker || data.count < WORKER_FROM || typeof Worker === 'undefined' || WORKERS_FAIL.failed) return c.worker
    try {
      workerUrl ??= URL.createObjectURL(new Blob([WORKER()], { type: 'text/javascript' }))
      const worker = new Worker(workerUrl)
      // its own copy of the centres: the capture's stay where they are
      const positions = data.positions.slice(0, data.count * 3)
      worker.postMessage({ positions, count: data.count }, [positions.buffer])
      worker.onmessage = ({ data: { id, out } }) => {
        // (an order freed while its sort was out has nothing to take it)
        const o = c.orders.get(id)
        if (!o) return
        o.pending = false
        o.fresh = out
        this.onSorted()
      }
      worker.onerror = () => {
        // sorted here from now - drawn again, so what was asked of it is
        worker.terminate()
        c.worker = null
        for (const o of c.orders.values()) o.pending = false
        workersFail()
        this.onSorted()
      }
      c.worker = worker
    } catch {
      workersFail()
    }
    return c.worker
  }

  /** @param {SplatData} data @param {Geometry} geometry @returns {Copies} */
  #copiesOf(data, geometry) {
    let c = this.copies.get(data)
    if (c && !c.freed) return c
    const gl = this.gl
    const rows = Math.ceil(data.count / ROW)
    const texture = /** @type {WebGLTexture} */ (gl.createTexture())
    gl.activeTexture(gl.TEXTURE15)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, ROW * 2, rows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, pack(data))
    // its harmonics, only where it has them
    const shPacked = packSH(data)
    /** @type {WebGLTexture | null} */
    let sh = null
    if (shPacked) {
      sh = /** @type {WebGLTexture} */ (gl.createTexture())
      gl.bindTexture(gl.TEXTURE_2D, sh)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, ROW * SH_TEXELS[data.shDegree], rows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, shPacked)
    }
    gl.bindTexture(gl.TEXTURE_2D, null)
    c = { count: data.count, texture, sh, depths: new Float32Array(data.count), counts: new Uint32Array(65536), orderOf: new WeakMap(), orders: new Map(), nextId: 1, worker: null, freed: false, unwatch: () => {} }
    const copies = c
    // freed with its geometry - node.dispose() - or once the capture is collected
    const free = () => this.#free(copies)
    c.unwatch = geometry.onDispose(free)
    this.collected?.register(data, free, c)
    this.copies.set(data, c)
    this.all.add(c)
    return c
  }

  /**
   * A drawing's order of a capture, made when first drawn: a buffer of the splats' numbers, an
   * instance each.
   * @param {Copies} c @param {object} key @returns {Order}
   */
  #orderOf(c, key) {
    const known = c.orderOf.get(key)
    if (known) return known
    const gl = this.gl
    const buffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
    const vao = /** @type {WebGLVertexArrayObject} */ (gl.createVertexArray())
    this.programs.bound.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, c.count * 4, gl.DYNAMIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 4, 0)
    gl.vertexAttribDivisor(0, 1)
    this.programs.bound.bindVertexArray(null)
    /** @type {Order} */
    const order = { id: c.nextId++, vao, buffer, indices: new Uint32Array(c.count), row: new Float64Array(4), sorted: false, pending: false, fresh: null, spare: null }
    c.orderOf.set(key, order)
    c.orders.set(order.id, order)
    // a copy of the node dropped without dispose(): its order freed once it is collected
    if (key !== this.pickKey) this.collected?.register(key, () => this.#freeOrder(c, order), order)
    return order
  }

  /** @param {Copies} c @param {Order} o */
  #freeOrder(c, o) {
    if (!c.orders.delete(o.id)) return
    this.collected?.unregister(o)
    this.programs.bound.forget(o.vao)
    this.gl.deleteBuffer(o.buffer)
    this.gl.deleteVertexArray(o.vao)
  }

  /** A capture's GPU copies, orders and worker, freed. @param {Copies} c */
  #free(c) {
    if (!this.all.delete(c)) return
    const gl = this.gl
    c.freed = true
    c.unwatch()
    this.collected?.unregister(c)
    c.worker?.terminate()
    for (const o of [...c.orders.values()]) this.#freeOrder(c, o)
    gl.deleteTexture(c.texture)
    if (c.sh) gl.deleteTexture(c.sh)
  }

  /** A lost context restored: the copies are gone with it. */
  reset() {
    for (const c of this.all) {
      c.freed = true
      c.worker?.terminate()
      c.unwatch()
      this.collected?.unregister(c)
      for (const o of c.orders.values()) this.collected?.unregister(o)
    }
    this.copies = new WeakMap()
    this.all = new Set()
  }

  /** Free every copy. */
  dispose() {
    for (const c of [...this.all]) this.#free(c)
    this.reset()
  }
}
