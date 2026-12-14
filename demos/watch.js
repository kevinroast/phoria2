import { Geometry, Group, HemisphereLight, Label, Mesh, RectAreaLight, Texture, View, curve, cylinder, extrude, lathe } from 'phoria2'

// The inside of a mechanical watch, close up: a going train from the mainspring barrel through the
// centre, third and fourth wheels to the escape wheel, a pallet fork and a balance swinging on its
// hairspring - every part made here from outlines, nothing loaded but the studio's light. The tooth
// counts set the speeds: each wheel turns its neighbour's pinion the other way, faster by their
// ratio, and the whole train moves only when the balance lets a tooth of the escape wheel past, twice
// a swing - so it ticks. The ratios are gentler than a real calibre's, so the slow wheels are seen
// to move.
// The metals are brushed by the material's anisotropy - round the wheels, out across the winding
// wheels, straight along the bridges - which draws the light out across them as real graining
// does. The bridges' Geneva stripes are a few lines of shader hook, in the part's own flat
// coordinates (its uvs), and the bevelled edges are left polished.
// Paused, the picture refines: soft shadows exact, and the lens out of focus off the balance.

const TAU = Math.PI * 2
/** @typedef {[number, number]} P2 */
/** @typedef {{ positions: ArrayLike<number>, normals: ArrayLike<number>, uvs: ArrayLike<number> | null, indices: ArrayLike<number> | null }} Raw */
/** @typedef {{ x?: number, y?: number, z?: number, turn?: number }} At */

// ---- outlines

/** A circle's outline. @param {number} r @param {number} [n] @param {number} [cx] @param {number} [cy] @returns {P2[]} */
const ring = (r, n = 64, cx = 0, cy = 0) => Array.from({ length: n }, (_, i) => /** @type {P2} */ ([cx + r * Math.cos(i / n * TAU), cy + r * Math.sin(i / n * TAU)]))

/** An outline's area: positive when it runs anticlockwise. @param {P2[]} pts */
function area(pts) {
  let a = 0
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length]
    a += x0 * y1 - x1 * y0
  }
  return a / 2
}
/** An outline running anticlockwise (or clockwise). @param {P2[]} pts @param {boolean} anticlockwise */
const wound = (pts, anticlockwise) => ((area(pts) > 0) === anticlockwise ? pts : [...pts].reverse())

/** Each edge's normal, to the right of the way it runs: out of the solid. @param {P2[]} pts @returns {P2[]} */
const edgeNormals = (pts) => pts.map(([ax, ay], i) => {
  const [bx, by] = pts[(i + 1) % pts.length], l = Math.hypot(bx - ax, by - ay) || 1
  return [(by - ay) / l, -(bx - ax) / l]
})

/** An outline moved into its solid by d, corner by corner. @param {P2[]} pts @param {number} d @returns {P2[]} */
function inset(pts, d) {
  const en = edgeNormals(pts), n = pts.length
  return pts.map(([x, y], i) => {
    const a = en[(i + n - 1) % n], b = en[i]
    let nx = a[0] + b[0], ny = a[1] + b[1]
    const l = Math.hypot(nx, ny) || 1
    nx /= l
    ny /= l
    const k = d / Math.max(0.5, nx * b[0] + ny * b[1])
    return [x - nx * k, y - ny * k]
  })
}

/**
 * A wheel's toothed outline: slim teeth with rounded tips, as watch wheels have, one centred on
 * angle 0. The pitch radius is where it meets its neighbour; m is the tooth module (pitch / teeth).
 * @param {number} teeth @param {number} pitch @param {number} m @returns {P2[]}
 */
function toothed(teeth, pitch, m) {
  const root = pitch - 1.25 * m, step = TAU / teeth
  const tooth = [[-0.27, root], [-0.23, pitch], [-0.17, pitch + 0.62 * m], [-0.08, pitch + 0.93 * m], [0, pitch + m],
    [0.08, pitch + 0.93 * m], [0.17, pitch + 0.62 * m], [0.23, pitch], [0.27, root], [0.5, root]]
  /** @type {P2[]} */
  const out = []
  for (let i = 0; i < teeth; i++) for (const [f, r] of tooth) out.push([r * Math.cos((i + f) * step), r * Math.sin((i + f) * step)])
  return out
}

/** The escape wheel's outline: long hooked teeth, leaning the way it turns. @param {number} teeth @param {number} tip @param {number} root @returns {P2[]} */
function clubToothed(teeth, tip, root) {
  const step = TAU / teeth
  const tooth = [[0, root], [0.5, tip * 0.965], [0.68, tip], [0.74, tip * 0.94], [0.44, root + (tip - root) * 0.22], [0.62, root]]
  /** @type {P2[]} */
  const out = []
  for (let i = 0; i < teeth; i++) for (const [f, r] of tooth) out.push([r * Math.cos((i + f) * step), r * Math.sin((i + f) * step)])
  return out
}

/**
 * The windows between a wheel's spokes: each from the hub out to the rim, its sides a spoke's half
 * width from the spoke's line - so the spokes are straight, the same width all the way.
 * @param {number} spokes @param {number} hub @param {number} rim @param {number} width @returns {P2[][]}
 */
function windows(spokes, hub, rim, width) {
  const out = []
  for (let k = 0; k < spokes; k++) {
    const a0 = k * TAU / spokes, a1 = (k + 1) * TAU / spokes
    const outer = Math.asin(width / 2 / rim), inner = Math.asin(width / 2 / hub)
    /** @type {P2[]} */
    const w = []
    const no = Math.max(6, Math.round(48 / spokes)), ni = Math.max(3, Math.round(18 / spokes))
    for (let i = 0; i <= no; i++) {
      const a = a0 + outer + (a1 - a0 - 2 * outer) * i / no
      w.push([rim * Math.cos(a), rim * Math.sin(a)])
    }
    for (let i = ni; i >= 0; i--) {
      const a = a0 + inner + (a1 - a0 - 2 * inner) * i / ni
      w.push([hub * Math.cos(a), hub * Math.sin(a)])
    }
    out.push(w)
  }
  return out
}

/**
 * A finger's outline: a smooth line through points given as [x, y, width], as wide as they say at
 * each, its ends rounded - bridges, cocks and levers.
 * @param {number[][]} path @param {number} [n] @returns {P2[]}
 */
function finger(path, n = 40) {
  const line = curve(/** @type {[number, number, number][]} */ (path)).points(n)
  /** @type {P2[]} */
  const right = [], left = []
  const cap = (/** @type {number} */ i, /** @type {number} */ tx, /** @type {number} */ ty, /** @type {P2[]} */ to) => {
    const turn = Math.atan2(ty, tx), r = line[i][2] / 2
    for (let k = 1; k < 10; k++) {
      const a = turn - Math.PI / 2 + k * Math.PI / 10
      to.push([line[i][0] + r * Math.cos(a), line[i][1] + r * Math.sin(a)])
    }
  }
  /** @type {P2[]} */
  const end = [], start = []
  for (let i = 0; i < n; i++) {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(n - 1, i + 1)]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, ty = (b[1] - a[1]) / l, h = line[i][2] / 2
    right.push([line[i][0] + ty * h, line[i][1] - tx * h])
    left.push([line[i][0] - ty * h, line[i][1] + tx * h])
    if (i === n - 1) cap(i, tx, ty, end)
    if (i === 0) cap(i, -tx, -ty, start)
  }
  return [...right, ...end, ...left.reverse(), ...start]
}

// ---- solids

/** @returns {{ positions: number[], normals: number[], uvs: number[], indices: number[] }} */
const raw = () => ({ positions: [], normals: [], uvs: [], indices: [] })

// corners turning less than this are shaded smooth, as extrude() has them
const CREASE = Math.cos(Math.PI / 6)

/**
 * A band of faces between two copies of an outline at two heights - a wall, or a bevel when they
 * differ. Its normals lean nz up or down; its uvs are the outline's own points, the same at both
 * heights - so they don't change across the band, and the finishes (below) leave it polished.
 * @param {ReturnType<typeof raw>} out @param {P2[]} upper @param {number} zu @param {P2[]} lower @param {number} zl @param {number} nz @param {P2[]} outline
 */
function band(out, upper, zu, lower, zl, nz, outline) {
  const en = edgeNormals(outline), n = outline.length
  const lean = (/** @type {P2} */ a, /** @type {P2} */ own) => {
    let [x, y] = own
    if (a[0] * own[0] + a[1] * own[1] > CREASE) {
      x += a[0]
      y += a[1]
    }
    const l = Math.hypot(x, y) || 1, k = Math.hypot(1, nz)
    return [x / l / k, y / l / k, nz / k]
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, na = lean(en[(i + n - 1) % n], en[i]), nb = lean(en[j], en[i])
    const first = out.positions.length / 3
    out.positions.push(upper[i][0], upper[i][1], zu, lower[i][0], lower[i][1], zl, lower[j][0], lower[j][1], zl, upper[j][0], upper[j][1], zu)
    out.normals.push(...na, ...na, ...nb, ...nb)
    out.uvs.push(...outline[i], ...outline[i], ...outline[j], ...outline[j])
    out.indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
  }
}

/** A geometry's arrays, its uvs its own x and y - what the finishes are cut by. @param {Geometry} g @returns {Raw} */
function flat(g) {
  const p = g.positions, uvs = new Float32Array(p.length / 3 * 2)
  for (let i = 0; i < p.length / 3; i++) {
    uvs[i * 2] = p[i * 3]
    uvs[i * 2 + 1] = p[i * 3 + 1]
  }
  return { positions: p, normals: g.normals, uvs, indices: g.indices }
}

/**
 * An outline with holes pushed out along z, centred, its edges bevelled - the polished chamfer that
 * catches the light round every watch part. `outer: false` leaves the outline itself sharp (teeth).
 * @param {P2[]} shape @param {P2[][]} holes @param {number} depth @param {number} [bevel] @param {boolean} [outer] @returns {Raw}
 */
function solid(shape, holes, depth, bevel = 0, outer = true) {
  const rings = [wound(shape, true), ...holes.map((h) => wound(h, false))]
  if (!bevel) return flat(extrude({ shape: rings[0], holes: rings.slice(1), depth }))
  const cut = rings.map((r, i) => (i === 0 && !outer ? r : inset(r, bevel)))
  const core = flat(extrude({ shape: cut[0], holes: cut.slice(1), depth }))
  const out = raw(), top = depth / 2
  rings.forEach((r, i) => {
    if (i === 0 && !outer) return
    band(out, cut[i], top, r, top - bevel, 1, r)
    band(out, r, top - bevel, r, bevel - top, 0, r)
    band(out, r, bevel - top, cut[i], -top, -1, r)
  })
  return merge([core, out])
}

/** A shape turned about z from a profile of [radius, z] pairs. @param {number[][]} points @param {number} [segments] @returns {Raw} */
const turned = (points, segments = 48) => flat(lathe({ points, segments, axis: 'z' }))

/** Arrays moved: turned about z, then shifted. Their uvs stay, so a finish stays centred on its part. @param {Raw} g @param {At} at @returns {Raw} */
function placed(g, { x = 0, y = 0, z = 0, turn = 0 }) {
  const c = Math.cos(turn), s = Math.sin(turn), n = g.positions.length
  const positions = new Float32Array(n), normals = new Float32Array(n)
  for (let i = 0; i < n; i += 3) {
    positions[i] = g.positions[i] * c - g.positions[i + 1] * s + x
    positions[i + 1] = g.positions[i] * s + g.positions[i + 1] * c + y
    positions[i + 2] = g.positions[i + 2] + z
    normals[i] = g.normals[i] * c - g.normals[i + 1] * s
    normals[i + 1] = g.normals[i] * s + g.normals[i + 1] * c
    normals[i + 2] = g.normals[i + 2]
  }
  return { positions, normals, uvs: g.uvs, indices: g.indices }
}

/** Several sets of arrays as one. @param {Raw[]} parts @returns {Raw} */
function merge(parts) {
  const out = raw()
  for (const g of parts) {
    const first = out.positions.length / 3, count = g.positions.length / 3
    for (let i = 0; i < count * 3; i++) {
      out.positions.push(g.positions[i])
      out.normals.push(g.normals[i])
    }
    for (let i = 0; i < count * 2; i++) out.uvs.push(g.uvs ? g.uvs[i] : 0)
    if (g.indices) for (let i = 0; i < g.indices.length; i++) out.indices.push(first + g.indices[i])
    else for (let i = 0; i < count; i++) out.indices.push(first + i)
  }
  return out
}

/**
 * Parts gathered by material and drawn as one mesh each, under a node.
 * @param {Group} parent
 */
function batch(parent) {
  /** @type {Map<object, Raw[]>} */
  const lists = new Map()
  return {
    /** @param {object} material @param {Raw} g @param {At} [at] */
    add(material, g, at) {
      if (!lists.has(material)) lists.set(material, [])
      lists.get(material)?.push(at ? placed(g, at) : g)
    },
    build() {
      for (const [material, list] of lists) {
        const g = merge(list)
        parent.add(new Mesh({ geometry: new Geometry({ positions: g.positions, normals: g.normals, uvs: g.uvs, indices: g.indices }), material, castShadow: true, receiveShadow: true, pickable: false }))
      }
      lists.clear()
    },
  }
}

// ---- finishes. Brushed metal is the material's own anisotropy - the highlight drawn out across the
// brushing, with nothing drawn on the surface to shimmer as it moves. Which way the brushing runs
// comes from a small map over the part's own flat x, y (its uvs): round the middle for a wheel's
// circular graining, out from it for a sunburst; a bridge's runs straight, along its stripes.

/** A map of brushing directions about the middle of a part, for anisotropyMap: red and green the direction along x and y, blue full strength. It covers 2 units each way, whatever the part's size - a direction doesn't change with distance. @param {boolean} round rings round the middle, rather than rays out of it */
function brushing(round) {
  const N = 256, canvas = document.createElement('canvas')
  canvas.width = canvas.height = N
  const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d')), image = g.createImageData(N, N)
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const x = i + 0.5 - N / 2, y = j + 0.5 - N / 2, l = Math.hypot(x, y), k = (j * N + i) * 4
      const dx = round ? -y / l : x / l, dy = round ? x / l : y / l
      image.data[k] = Math.round(127.5 + 127.5 * dx)
      image.data[k + 1] = Math.round(127.5 + 127.5 * dy)
      image.data[k + 2] = image.data[k + 3] = 255
    }
  }
  g.putImageData(image, 0, 0)
  return new Texture({ image: canvas, wrap: 'clamp', repeat: [0.25, 0.25], offset: [0.5, 0.5], mipmaps: false })
}

// The one finish with a shape to it - the bridges' stripes - is a few lines of shader hook, bending
// the shading normal by a slope in the part's flat x, y. The part's x and y directions in the world
// come from how the uvs and the position change across the pixel. Where the uvs don't change across
// a face - walls, bevels - it is left alone. The bands are broad and smooth, and fade out before
// they get as small as a pixel: nothing to flicker.
const finish = (/** @type {string} */ body, /** @type {Record<string, number | number[]>} */ uniforms) => ({
  uniforms,
  fragment: `
vec2 fUdx = dFdx(vUv), fUdy = dFdy(vUv);
float fDet = fUdx.x * fUdy.y - fUdx.y * fUdy.x;
if (abs(fDet) > 0.03 * (dot(fUdx, fUdx) + dot(fUdy, fUdy))) {
  vec3 fWdx = dFdx(vWorldPosition), fWdy = dFdy(vWorldPosition);
  vec3 fT = normalize(fWdx * fUdy.y - fWdy * fUdx.y) * sign(fDet);
  vec3 fB = normalize(fWdy * fUdx.x - fWdx * fUdy.x) * sign(fDet);
  float fPx = max(length(fUdx), length(fUdy));
  vec2 fP = vUv, fSlope = vec2(0.0);
  float fShade = 1.0;
  ${body}
  normal = normalize(normal + fT * fSlope.x + fB * fSlope.y);
  base.rgb *= fShade;
}`,
})

// Geneva stripes: broad bands, each tilted a touch so it takes the light on its own, flat again at
// its edges so one band runs into the next
const STRIPES = `
vec2 e = vec2(-uDir.y, uDir.x);
float t = fract(dot(fP, e) / uBand) - 0.5, px = fPx / uBand;
float show = 1.0 - smoothstep(0.08, 0.25, px), soft = max(3.0 * px, 0.04);
fSlope = e * t * smoothstep(0.5, 0.5 - soft, abs(t)) * uRidge * show;
fShade = 1.0 - 0.06 * smoothstep(0.5 - soft, 0.5, abs(t)) * show;`

/**
 * The grain of a blasted surface, as a normal map: soft pits and pimples scattered over a square,
 * their slopes worked out here. Each is a smooth dome several pixels across - nothing in the picture
 * as fine as a pixel - so its mipmaps carry it down to a flat surface without sparkling on the way.
 * It repeats without a seam (the domes wrap round its edges), a few times across the plate.
 */
function grain() {
  const N = 512, heights = new Float32Array(N * N)
  for (let i = 0; i < 9000; i++) {
    const cx = Math.random() * N, cy = Math.random() * N, r = 3 + Math.random() * 4, up = Math.random() < 0.5 ? 1 : -1
    for (let y = Math.floor(cy - r); y <= cy + r; y++) {
      for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        const d = Math.hypot(x - cx, y - cy) / r
        if (d < 1) heights[((y + N) % N) * N + (x + N) % N] += up * (1 - d * d) ** 2
      }
    }
  }
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = N
  const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d')), image = g.createImageData(N, N)
  const at = (/** @type {number} */ x, /** @type {number} */ y) => heights[((y + N) % N) * N + (x + N) % N]
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 1.5, dy = (at(x, y + 1) - at(x, y - 1)) * 1.5, l = Math.hypot(dx, dy, 1), o = (y * N + x) * 4
      image.data[o] = 127.5 - 127.5 * dx / l
      image.data[o + 1] = 127.5 - 127.5 * dy / l
      image.data[o + 2] = 127.5 + 127.5 / l
      image.data[o + 3] = 255
    }
  }
  g.putImageData(image, 0, 0)
  return new Texture({ image: canvas, wrap: 'repeat', repeat: [1.6, 1.6], anisotropy: 16 })
}

const RINGS = brushing(true), RAYS = brushing(false), GRAIN = grain()
const METALS = {
  // the wheels: brass, grained in circles
  brass: { color: '#e9c26e', metalness: 1, roughness: 0.3, anisotropy: 0.75, anisotropyMap: RINGS },
  // the balance: a paler, harder gold alloy
  balance: { color: '#f0cd84', metalness: 1, roughness: 0.22, anisotropy: 0.6, anisotropyMap: RINGS },
  // the bridges: rhodium-plated, brushed along their stripes
  bridge: { color: '#d3d6db', metalness: 1, roughness: 0.3, anisotropy: 0.6, anisotropyRotation: Math.atan2(0.57, 0.82), shader: finish(STRIPES, { uDir: [0.82, 0.57], uBand: 0.17, uRidge: 0.16 }) },
  // the plate under everything: plain grey metal, satin
  plate: { color: '#7b7b7b', metalness: 1, roughness: 0.36 },
  // the winding wheels and the barrel's lid: brushed out from the middle, a sunburst
  sunburst: { color: '#cfd3d9', metalness: 1, roughness: 0.3, anisotropy: 0.8, anisotropyMap: RAYS },
  barrel: { color: '#e4bd6a', metalness: 1, roughness: 0.3, anisotropy: 0.8, anisotropyMap: RAYS },
  // the case's floor: blackened and blasted
  frosted: { color: '#2a2b30', metalness: 1, roughness: 0.6 },
  steel: { color: '#e6e8ec', metalness: 1, roughness: 0.07 },
  pillar: { color: '#c9ccd2', metalness: 1, roughness: 0.3 },
  bronze: { color: '#c8894f', metalness: 1, roughness: 0.16 },
  gold: { color: '#f3c876', metalness: 1, roughness: 0.1 },
  rose: { color: '#f4c3ae', metalness: 1, roughness: 0.11 },
  // jewels: clear cut stones. A diamond's brightness is the light it throws back from inside, each
  // facet a different piece of the room - so they are drawn as flat mirrors, facet by facet, with a
  // thin film's colours for the fire. As glass they only showed the bridge under them
  jewel: { color: '#f6f9ff', metalness: 1, roughness: 0.03, flatShading: true, iridescence: 0.45, iridescenceThickness: 420 },
  slot: { color: '#0c0c0e', metalness: 1, roughness: 0.5 },
  // the panels over the plate: blackened and blasted to a pebbled grain, with a satin sheen
  blasted: { color: '#26272b', metalness: 0.6, roughness: 0.55, normalMap: GRAIN, normalScale: 1.3 },
}

// ---- the movement, in centimetres across a plate lying in x, y with z up off it

// the balance swings 2.5 times a second - 18,000 beats an hour, the classic rate
const BEAT = 2.5, SWING = 3.9
// how far the balance turns the fork's notch each way, and the fork with it
const LOCK = 0.34, FORK = 0.15
const ESCAPE_TEETH = 15

// where each arbor stands. The barrel drives the centre pinion, the centre wheel the third pinion and
// so on to the escape wheel; each pair's distance is their pitch radii added, so the teeth meet
const MODULE = { barrel: 0.01, centre: 0.0095, third: 0.0075, fourth: 0.007 }
const TEETH = { barrel: 60, centrePinion: 12, centre: 48, thirdPinion: 10, third: 50, fourthPinion: 10, fourth: 48, escapePinion: 8 }
/** @param {P2} from @param {number} distance @param {number} degrees @returns {P2} */
const off = (from, distance, degrees) => [from[0] + distance * Math.cos(degrees * Math.PI / 180), from[1] + distance * Math.sin(degrees * Math.PI / 180)]
/** @type {P2} */
const CENTRE = [0, 0]
const BARREL = off(CENTRE, MODULE.barrel * (TEETH.barrel + TEETH.centrePinion), 40)
const THIRD = off(CENTRE, MODULE.centre * (TEETH.centre + TEETH.thirdPinion), 145)
const FOURTH = off(THIRD, MODULE.third * (TEETH.third + TEETH.fourthPinion), -100)
// an intermediate wheel, turned by the third wheel's own teeth: it drives nothing, but it runs
const IDLER_TEETH = 20
const IDLER = off(THIRD, MODULE.third * (TEETH.third + IDLER_TEETH), 110)
const ESCAPE = off(FOURTH, MODULE.fourth * (TEETH.fourth + TEETH.escapePinion), -75)
const PALLET = off(ESCAPE, 0.27, -20)
const BALANCE = off(PALLET, 0.34, -20)
// the winding wheels, on top of the barrel's bridge
const RATCHET = { teeth: 48, m: 0.0075 }, CROWN_WHEEL = { teeth: 23, m: 0.0075 }
const WINDER = off(BARREL, (RATCHET.teeth + CROWN_WHEEL.teeth) * RATCHET.m, -20)

// heights off the plate
const Z = { barrel: 0.04, third: 0.085, fourth: 0.125, centre: 0.165, escape: 0.205, bridge: 0.235, bridgeTop: 0.295, balance: 0.36, spring: 0.425, cock: 0.49, cockTop: 0.55 }
const PLATE_R = 1.42

// the finger bridges' lines, each from its foot at the plate's edge to its jewel, as [x, y, width] -
// the bridges are made from them, and the panels on the plate are cut to run beside them
const FINGERS = {
  train: [[-1.1, 0.47, 0.3], [-0.82, 0.42, 0.15], [THIRD[0], THIRD[1], 0.2], [-0.2, 0.13, 0.12], [0, 0, 0.21]],
  fourth: [[-1.17, -0.27, 0.3], [-0.88, -0.2, 0.13], [FOURTH[0], FOURTH[1], 0.2]],
  escape: [[-0.85, -0.88, 0.3], [-0.66, -0.71, 0.12], [ESCAPE[0], ESCAPE[1], 0.19]],
  pallet: [[-0.4, -1.13, 0.28], [-0.33, -0.9, 0.11], [PALLET[0], PALLET[1], 0.17]],
  cock: [[0.8, -0.93, 0.32], [0.5, -0.85, 0.16], [BALANCE[0], BALANCE[1], 0.22]],
  idler: [[-0.86, 0.9, 0.2], [-0.76, 0.86, 0.11], [IDLER[0], IDLER[1], 0.17]],
}
// the barrel bridge lies along the plate's edge between these angles (degrees); its inner edge runs
// from the end of that arc back to its start, through these points
const BARREL_BRIDGE = { from: -12, to: 105, radius: PLATE_R - 0.07 }
const BARREL_EDGE = (() => {
  const end = (/** @type {number} */ degrees) => [BARREL_BRIDGE.radius * Math.cos(degrees * Math.PI / 180), BARREL_BRIDGE.radius * Math.sin(degrees * Math.PI / 180), 0]
  return [end(BARREL_BRIDGE.to), [-0.15, 0.95, 0], [0.05, 0.55, 0], [0.3, 0.1, 0], [0.75, -0.15, 0], [1.1, -0.28, 0], end(BARREL_BRIDGE.from)]
})()

/**
 * The line beside a finger: its points from foot to jewel, moved out to one side by half its width
 * and a gap more - the edge of whatever lies next to it.
 * @param {number[][]} path as finger() takes it @param {1 | -1} side 1 to the right of the way it runs, -1 the left @param {number} gap @param {number} [n] @returns {P2[]}
 */
function beside(path, side, gap, n = 48) {
  const line = curve(/** @type {[number, number, number][]} */ (path)).points(n)
  return line.map((q, i) => {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(n - 1, i + 1)]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, d = side * (q[2] / 2 + gap)
    return /** @type {P2} */ ([q[0] + (b[1] - a[1]) / l * d, q[1] - (b[0] - a[0]) / l * d])
  })
}

/**
 * The angle a wheel takes from the one driving it, so their teeth mesh: a tooth of the driver on
 * the line between them meets a gap of the driven, and it turns the other way by their ratio.
 * @param {number} driver its angle @param {number} n its teeth @param {number} teeth the driven's @param {P2} from @param {P2} to
 */
function meshed(driver, n, teeth, from, to) {
  const line = Math.atan2(to[1] - from[1], to[0] - from[0])
  return line + Math.PI - Math.PI / teeth - (driver - line) * n / teeth
}

/** A spoked wheel. @param {number} teeth @param {number} m @param {number} spokes @param {number} [thick] */
function wheel(teeth, m, spokes, thick = 0.028) {
  const pitch = teeth * m, rim = pitch - 1.25 * m - Math.max(0.035, pitch * 0.11)
  return solid(toothed(teeth, pitch, m), windows(spokes, Math.max(0.05, pitch * 0.17), rim, Math.max(0.03, pitch * 0.1)), thick, 0.006, false)
}
/** A pinion: a small steel wheel with few leaves, tall enough to stay in mesh. @param {number} teeth @param {number} m */
const pinion = (teeth, m) => solid(toothed(teeth, teeth * m, m), [], 0.07)

/** A screw's head: two polished halves either side of its slot, over a dark floor. @param {number} r @returns {{ head: Raw, slot: Raw }} */
function screw(r) {
  const gap = Math.asin(0.16), half = /** @type {P2[]} */ ([])
  for (let i = 0; i <= 14; i++) {
    const a = gap + (Math.PI - 2 * gap) * i / 14
    half.push([r * Math.cos(a), r * Math.sin(a)])
  }
  const piece = solid(half, [], r * 0.42, r * 0.11)
  return { head: merge([piece, placed(piece, { turn: Math.PI })]), slot: flat(cylinder({ radius: r * 0.96, height: r * 0.2, segments: 24, axis: 'z' })) }
}

/** A jewel in its setting: a gold chaton pressed into the bridge, a clear stone cut with a table and two rings of facets in it. */
const CHATON = turned([[0.048, 0], [0.082, 0], [0.082, 0.008], [0.073, 0.017], [0.058, 0.017], [0.048, 0.008]], 32)
const STONE = turned([[0.05, 0], [0.05, 0.006], [0.04, 0.016], [0.025, 0.023], [0, 0.023]], 8)

export default function run({ canvas, gui }) {
  const view = new View({
    canvas, background: '#06070c', fxaa: true, refine: true,
    camera: { position: [0.82, 6.74, 4.42], target: [0, 0.42, 0.15], fov: 30, near: 1, far: 90 },
    orbit: { minDistance: 3.2, maxDistance: 18, minPitch: 0.1, maxPitch: 1.5, autoRotate: 0.05 },
    // the glints off polished steel and the bevels glow a little; the lit metal doesn't
    bloom: { strength: 0.3, radius: 0.6, threshold: 1.5 },
    // shade under the wheels and bridges, where the studio's light all round doesn't reach
    ambientOcclusion: { strength: 1.1, radius: 0.14 },
  })
  const scene = view.scene
  scene.environment = 'hdr/studio_small_09_1k.hdr'
  scene.environmentIntensity = 0.75
  // the table melts into the dark behind
  scene.fog = { color: '#06070c', near: 14, far: 42 }

  // the studio: a soft key high to the left, a warm strip low behind for the rims, a cool fill.
  // Only the key casts shadows - soft ones, as wide as the light is
  scene.add(new HemisphereLight({ sky: '#aab4cc', ground: '#1a1a1e', intensity: 0.1 }))
  const aim = [0, 0.42, 0]
  scene.add(new RectAreaLight({ position: [-3.6, 6.2, 2.4], target: aim, width: 2, height: 2, intensity: 26, color: '#fff3e2', castShadow: true }))
  scene.add(new RectAreaLight({ position: [4.2, 2.6, -5.2], target: aim, width: 1.2, height: 4.5, intensity: 30, color: '#ffdcb8' }))
  scene.add(new RectAreaLight({ position: [3.4, 5, 4.4], target: aim, width: 2.4, height: 2.4, intensity: 9, color: '#bcd0ff' }))

  // a dark table under it all
  scene.add(new Mesh({ geometry: cylinder({ radius: 45, height: 0.2, segments: 96 }), position: [0, -0.1, 0], material: { color: '#0a0b10', roughness: 0.55 }, receiveShadow: true, pickable: false }))

  // the watch lies on its back: its x across, its y away from the front, its z up
  const watch = scene.add(new Group({ rotation: [-Math.PI / 2, 0, 0], position: [0, 0.22, 0] }))
  // the layers the exploded view lifts apart, each with how far it rises
  /** @type {{ group: Group, lift: number }[]} */
  const layers = []
  const layer = (/** @type {number} */ lift) => {
    const group = watch.add(new Group())
    layers.push({ group, lift })
    return group
  }
  const L = { case: layer(0), plate: layer(0.55), train: layer(1.25), escapement: layer(1.9), bridges: layer(2.6), winding: layer(3.05), balance: layer(3.35), cock: layer(4), crystal: layer(5.1) }
  /** @type {ReturnType<typeof batch>[]} */
  const batches = []
  const parts = (/** @type {Group} */ parent) => {
    const b = batch(parent)
    batches.push(b)
    return b
  }
  /** A group that turns on an arbor. @param {Group} parent @param {P2} at */
  const arbor = (parent, at) => parent.add(new Group({ position: [at[0], at[1], 0] }))

  // ---- the case: rose gold, turned from one profile - back, flanks, bezel and the seat for the
  // crystal - with a brass ring of teeth round the inside and a fluted crown on its stem
  const cased = parts(L.case)
  const W = PLATE_R + 0.04
  /** A smooth run through a few points of the profile. @param {number[][]} through @param {number} n */
  const run = (through, n) => curve(through.map(([r, z]) => /** @type {[number, number, number]} */ ([r, z, 0]))).points(n).map((q) => [q[0], q[1]])
  cased.add(METALS.rose, turned([
    [0, -0.22], [W - 0.1, -0.22],
    // the back's edge rounding up into the flank, out to its widest and in again under the bezel
    ...run([[W - 0.1, -0.22], [W + 0.08, -0.2], [W + 0.22, -0.11], [W + 0.31, 0.03], [W + 0.335, 0.17], [W + 0.325, 0.31]], 28).slice(1),
    // a step, then the bezel: a rounded ring up and over to the crystal's seat
    [W + 0.295, 0.35], [W + 0.295, 0.4],
    ...run([[W + 0.295, 0.4], [W + 0.283, 0.51], [W + 0.235, 0.6], [W + 0.16, 0.64], [W + 0.1, 0.635], [W + 0.075, 0.6]], 24).slice(1),
    [W + 0.04, 0.6], [W + 0.02, 0.56], [W, -0.14],
  ], 160))
  cased.add(METALS.frosted, turned([[W, -0.14], [0, -0.14]], 96))
  cased.add(METALS.gold, solid(ring(W, 160), [toothed(110, W - 0.09, 0.012)], 0.05, 0.008, false), { z: 0.4 })
  // the crown: a stem out of the case's flank at three o'clock, a fluted button on it
  const crown = L.case.add(new Group({ position: [PLATE_R + 0.36, 0, 0.12], rotation: [0, Math.PI / 2, 0] }))
  const crowned = parts(crown)
  crowned.add(METALS.rose, flat(cylinder({ radius: 0.1, height: 0.14, segments: 32, axis: 'z' })), { z: 0.04 })
  crowned.add(METALS.rose, solid(toothed(40, 0.27, 0.013), [], 0.24, 0.02, false), { z: 0.2 })
  crowned.add(METALS.rose, turned([[0.254, 0.32], [0.22, 0.355], [0.14, 0.378], [0, 0.383]], 40))
  crowned.add(METALS.rose, turned([[0.254, 0.08], [0.18, 0.06], [0.1, 0.06]].reverse(), 40))

  // ---- the plate everything stands on, with pillars under the bridges' feet
  const plated = parts(L.plate)
  plated.add(METALS.plate, solid(ring(PLATE_R, 128), [], 0.12, 0.012), { z: -0.06 })
  // dark blasted panels riveted over the plate: each has a bridge's outline for a side, a channel of
  // bare plate left beside that bridge, and runs out to the plate's edge. They are low enough for the wheels to turn over them
  const PANEL = 0.034, CHANNEL = 0.04, EDGE = PLATE_R - 0.07
  const rivet = turned([[0.032, 0], [0.032, 0.005], [0.025, 0.013], [0.012, 0.018], [0, 0.019]], 16)
  const degrees = (/** @type {P2} */ q) => Math.atan2(q[1], q[0]) * 180 / Math.PI
  const polar = (/** @type {number} */ r, /** @type {number} */ deg) => /** @type {P2} */ ([r * Math.cos(deg * Math.PI / 180), r * Math.sin(deg * Math.PI / 180)])
  /** Is a point inside an outline? @param {P2} q @param {P2[]} shape */
  const inside = (q, shape) => {
    let odd = false
    for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
      const [xi, yi] = shape[i], [xj, yj] = shape[j]
      if ((yi > q[1]) !== (yj > q[1]) && q[0] < (xj - xi) * (q[1] - yi) / (yj - yi) + xi) odd = !odd
    }
    return odd
  }
  /**
   * A panel between two sides, each a line of points from the plate's edge inwards: the first on its
   * clockwise side, the second on its anticlockwise one. It is the plate between them, from the edge
   * in as far as `inner`, with rivets along its outer edge.
   * @param {P2[]} first @param {P2[]} second @param {number} inner
   */
  const panel = (first, second, inner) => {
    const reach = (/** @type {P2[]} */ side) => {
      const kept = []
      for (const q of side) {
        if (Math.hypot(q[0], q[1]) < inner) break
        if (Math.hypot(q[0], q[1]) <= EDGE) kept.push(q)
      }
      return kept
    }
    const a = reach(first), b = reach(second)
    const from = degrees(a[0])
    let to = degrees(b[0])
    while (to < from) to += 360
    /** @type {P2[]} */
    const shape = [...a].reverse()
    // round the plate's edge to the second side, in along it, and back across the inner end
    for (let k = 0, n = Math.ceil((to - from) / 2); k <= n; k++) shape.push(polar(EDGE, from + (to - from) * k / n))
    shape.push(...b)
    const [ia, ib] = [a[a.length - 1], b[b.length - 1]], ra = Math.hypot(ia[0], ia[1]), rb = Math.hypot(ib[0], ib[1])
    const da = degrees(ia)
    let db = degrees(ib)
    while (db < da) db += 360
    for (let k = 1, n = Math.ceil((db - da) / 3); k < n; k++) shape.push(polar(rb + (ra - rb) * k / n, db + (da - db) * k / n))
    plated.add(METALS.blasted, solid(shape, [], PANEL, 0.006), { z: PANEL / 2 })
    const set = 0.075, turn = set / EDGE * 180 / Math.PI, count = Math.max(1, Math.round((to - from) / 14))
    const rivets = Array.from({ length: count + 1 }, (_, k) => polar(EDGE - set, from + turn + (to - from - 2 * turn) * k / count))
    rivets.push(polar((ra + rb) / 2 + set, (da + db) / 2))
    // none where a bridge's foot stands
    const clear = (/** @type {P2} */ q) => Object.values(FINGERS).every(([foot]) => Math.hypot(q[0] - foot[0], q[1] - foot[1]) > foot[2] / 2 + 0.06)
    for (const q of rivets) if (inside(q, shape) && clear(q)) plated.add(METALS.steel, rivet, { x: q[0], y: q[1], z: PANEL })
  }
  const barrelEdge = beside(BARREL_EDGE, 1, CHANNEL, 96)
  // three large pieces: each runs on under the bridges within it, their pillars coming up through it
  panel(barrelEdge, beside(FINGERS.fourth, -1, CHANNEL), 0.72)
  panel(beside(FINGERS.fourth, 1, CHANNEL), beside(FINGERS.pallet, -1, CHANNEL), 0.76)
  panel(beside(FINGERS.pallet, 1, CHANNEL), [...barrelEdge].reverse(), 0.95)

  plated.add(METALS.steel, solid(finger([[-1.15, -0.56, 0.1], [-1.12, -0.64, 0.055], [-1.07, -0.72, 0.04]], 16), [], 0.03, 0.006), { z: PANEL + 0.015 })

  // the setting lever and its spring by the crown, screwed down on the panel there
  plated.add(METALS.steel, solid(finger([[1.1, -0.4, 0.1], [1.04, -0.52, 0.13], [0.93, -0.64, 0.09]], 24), [], 0.03, 0.006), { z: PANEL + 0.015 })
  plated.add(METALS.steel, solid(finger([[1.0, -0.42, 0.05], [0.95, -0.5, 0.022], [0.9, -0.56, 0.018]], 16), [], 0.02, 0.004), { z: PANEL + 0.01 })
  // posts standing on the plate between the wheels, as a movement's pillars and stops do
  const post = turned([[0.03, 0], [0.03, 0.012], [0.018, 0.016], [0.018, 0.085], [0.012, 0.092], [0, 0.092]], 16)
  for (const [x, y] of [[-0.96, 0.08], [-0.93, -0.45], [-0.6, -0.97], [-0.36, 1]]) plated.add(METALS.gold, post, { x, y, z: PANEL })

  // ---- the going train. Each arbor is a group that turns: its wheel, its pinion and its steel staff
  const staff = (/** @type {number} */ from, /** @type {number} */ to, r = 0.02) => placed(flat(cylinder({ radius: r, height: to - from, segments: 16, axis: 'z' })), { z: (from + to) / 2 })
  const collet = turned([[0, 0], [0.05, 0], [0.05, 0.012], [0.035, 0.022], [0, 0.022]], 24)
  const turning = {
    barrel: arbor(L.train, BARREL), centre: arbor(L.train, CENTRE), third: arbor(L.train, THIRD), fourth: arbor(L.train, FOURTH),
    escape: arbor(L.escapement, ESCAPE), fork: arbor(L.escapement, PALLET), balance: arbor(L.balance, BALANCE), idler: arbor(L.train, IDLER),
  }
  // the barrel: a toothed drum with the mainspring inside, its lid grained from the middle
  let made = parts(turning.barrel)
  made.add(METALS.brass, solid(toothed(TEETH.barrel, MODULE.barrel * TEETH.barrel, MODULE.barrel), [], 0.035), { z: Z.barrel })
  made.add(METALS.barrel, turned([[0.52, 0.02], [0.52, 0.115], [0.505, 0.13], [0.11, 0.13], [0.11, 0.145], [0, 0.145]], 96))
  made.add(METALS.steel, staff(0, Z.bridge, 0.045))
  made = parts(turning.centre)
  made.add(METALS.brass, wheel(TEETH.centre, MODULE.centre, 5), { z: Z.centre })
  made.add(METALS.steel, pinion(TEETH.centrePinion, MODULE.barrel), { z: Z.barrel + 0.01 })
  made.add(METALS.steel, staff(0, Z.bridge, 0.028))
  made.add(METALS.gold, collet, { z: Z.centre + 0.014 })
  made = parts(turning.third)
  made.add(METALS.brass, wheel(TEETH.third, MODULE.third, 5), { z: Z.third })
  made.add(METALS.steel, pinion(TEETH.thirdPinion, MODULE.centre), { z: Z.centre })
  made.add(METALS.steel, staff(0, Z.bridge))
  made = parts(turning.fourth)
  made.add(METALS.brass, wheel(TEETH.fourth, MODULE.fourth, 5), { z: Z.fourth })
  made.add(METALS.steel, pinion(TEETH.fourthPinion, MODULE.third), { z: Z.third })
  made.add(METALS.steel, staff(0, Z.bridge))
  made.add(METALS.gold, collet, { z: Z.fourth + 0.014 })

  made = parts(turning.idler)
  made.add(METALS.brass, wheel(IDLER_TEETH, MODULE.third, 3), { z: Z.third })
  made.add(METALS.steel, staff(0, Z.bridge, 0.016))
  made.add(METALS.gold, collet, { z: Z.third + 0.014 })

  // ---- the escapement: the escape wheel, and the fork that lets it past a tooth at a time
  made = parts(turning.escape)
  made.add(METALS.steel, solid(clubToothed(ESCAPE_TEETH, 0.185, 0.125), windows(4, 0.04, 0.1, 0.024), 0.02, 0.004, false), { z: Z.escape })
  made.add(METALS.steel, pinion(TEETH.escapePinion, MODULE.fourth), { z: Z.fourth })
  made.add(METALS.steel, staff(0, Z.bridge, 0.016))
  // the fork, drawn pointing along x at the balance: a lever with a notch for the balance's pin, and
  // two arms holding the pallet stones against the wheel's teeth
  const towards = Math.atan2(BALANCE[1] - PALLET[1], BALANCE[0] - PALLET[0])
  made = parts(turning.fork)
  made.add(METALS.steel, solid(finger([[0.255, 0, 0.034], [0.12, 0, 0.03], [0, 0, 0.075]], 20), [], 0.022, 0.004), { z: Z.escape, turn: towards })
  made.add(METALS.steel, solid(finger([[-0.19, 0.185, 0.036], [-0.08, 0.14, 0.04], [0, 0, 0.07], [-0.08, -0.14, 0.04], [-0.19, -0.185, 0.036]], 32), [], 0.022, 0.004), { z: Z.escape + 0.004, turn: towards })
  for (const side of [1, -1]) {
    made.add(METALS.steel, solid(finger([[0.25, side * 0.022, 0.016], [0.3, side * 0.026, 0.014]], 6), [], 0.022), { z: Z.escape, turn: towards })
    made.add(METALS.jewel, flat(extrude({ shape: [[-0.03, -0.012], [0.03, -0.012], [0.03, 0.012], [-0.03, 0.012]], depth: 0.03 })), { x: -0.19 * Math.cos(towards) - side * 0.165 * Math.sin(towards), y: -0.19 * Math.sin(towards) + side * 0.165 * Math.cos(towards), z: Z.escape, turn: towards + Math.PI + side * 0.5 })
  }
  made.add(METALS.steel, staff(0, Z.bridge, 0.014))

  // the banking pins: a post either side of the lever, which it comes to rest against
  {
    const stops = parts(L.escapement), pin = flat(cylinder({ radius: 0.012, height: Z.escape + 0.02, segments: 12, axis: 'z' }))
    for (const side of [1, -1]) {
      stops.add(METALS.gold, pin, { x: PALLET[0] + 0.17 * Math.cos(towards) - side * 0.052 * Math.sin(towards), y: PALLET[1] + 0.17 * Math.sin(towards) + side * 0.052 * Math.cos(towards), z: (Z.escape + 0.02) / 2 })
    }
  }

  // ---- the balance: a three-armed wheel with timing screws round its rim, on a staff with the
  // roller and its jewel pin below - and the hairspring above, its inner end turning with it
  made = parts(turning.balance)
  made.add(METALS.balance, solid(ring(0.5, 96), windows(3, 0.07, 0.43, 0.06), 0.045, 0.008), { z: Z.balance })
  const timing = turned([[0.016, 0], [0.016, 0.02], [0.026, 0.02], [0.026, 0.038], [0.02, 0.044], [0, 0.044]], 12)
  for (let i = 0; i < 12; i++) {
    // turned to point out from the rim: its own z along the wheel's radius
    const a = (i + 0.5) * TAU / 12, c = Math.cos(a), s = Math.sin(a)
    const n = timing.positions.length, positions = new Float32Array(n), normals = new Float32Array(n)
    for (let k = 0; k < n; k += 3) {
      const out = 0.495 + timing.positions[k + 2], across = timing.positions[k]
      positions[k] = out * c - across * s
      positions[k + 1] = out * s + across * c
      positions[k + 2] = timing.positions[k + 1] + Z.balance
      normals[k] = timing.normals[k + 2] * c - timing.normals[k] * s
      normals[k + 1] = timing.normals[k + 2] * s + timing.normals[k] * c
      normals[k + 2] = timing.normals[k + 1]
    }
    made.add(METALS.gold, { positions, normals, uvs: null, indices: timing.indices })
  }
  made.add(METALS.steel, staff(0.02, Z.cock, 0.016))
  made.add(METALS.steel, turned([[0, 0], [0.075, 0], [0.075, 0.014], [0.03, 0.02], [0.03, 0.05], [0, 0.05]], 32), { z: Z.escape - 0.012 })
  made.add(METALS.jewel, flat(cylinder({ radius: 0.011, height: 0.05, segments: 12, axis: 'z' })), { x: 0.058 * Math.cos(towards + Math.PI), y: 0.058 * Math.sin(towards + Math.PI), z: Z.escape })
  made.add(METALS.gold, turned([[0, 0], [0.065, 0], [0.065, 0.03], [0.05, 0.04], [0, 0.04]], 24), { z: Z.spring - 0.02 })

  // the hairspring: a flat bronze spiral, its outer end held, its inner end on the balance - each coil
  // turned in the vertex hook by its share of the balance's swing, so it winds and breathes
  const spring = (() => {
    const out = raw(), turns = 10.5, r0 = 0.065, r1 = 0.32, n = Math.round(turns * 44), w = 0.0035, h = 0.014
    const corner = (/** @type {number} */ i, /** @type {number} */ side, /** @type {number} */ up) => {
      const a = i / n * turns * TAU, r = r0 + (r1 - r0) * i / n + side * w
      return [r * Math.cos(a), r * Math.sin(a), up * h]
    }
    for (let i = 0; i < n; i++) {
      const a = (i + 0.5) / n * turns * TAU, c = Math.cos(a), s = Math.sin(a)
      // top, bottom, outside, inside: each a face of the strip with its own normal
      for (const [f, nx, ny, nz] of [[[[-1, 1], [1, 1]], 0, 0, 1], [[[1, -1], [-1, -1]], 0, 0, -1], [[[1, 1], [1, -1]], c, s, 0], [[[-1, -1], [-1, 1]], -c, -s, 0]]) {
        const [[s0, u0], [s1, u1]] = /** @type {number[][]} */ (f), first = out.positions.length / 3
        out.positions.push(...corner(i, s0, u0), ...corner(i, s1, u1), ...corner(i + 1, s1, u1), ...corner(i + 1, s0, u0))
        for (let k = 0; k < 4; k++) out.normals.push(/** @type {number} */ (nx), /** @type {number} */ (ny), /** @type {number} */ (nz))
        out.indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
      }
    }
    return L.balance.add(new Mesh({
      geometry: new Geometry({ positions: out.positions, normals: out.normals, indices: out.indices }), position: [BALANCE[0], BALANCE[1], Z.spring],
      castShadow: true, receiveShadow: true, pickable: false,
      material: {
        ...METALS.bronze, doubleSided: true,
        shader: {
          uniforms: { uSwing: 0, uInner: r0, uOuter: r1 }, bounds: 0.05,
          vertex: `
float s = clamp((length(local.xy) - uInner) / (uOuter - uInner), 0.0, 1.0);
mat2 wind = rotate2(uSwing * (1.0 - s));
local.xy = wind * local.xy * (1.0 - 0.035 * uSwing * s * (1.0 - s));
n.xy = wind * n.xy;`,
        },
      },
    }))
  })()

  // ---- the bridges: rhodium fingers over the train, each on a pillar with a screw through its foot
  // and a jewel where an arbor turns in it; a broad one over the barrel carries the winding wheels
  const bridged = parts(L.bridges), cocked = parts(L.cock), winding = parts(L.winding)
  const large = screw(0.075), small = screw(0.05)
  let turnOf = 0.4
  /** A screw, its slot at its own angle. @param {ReturnType<typeof batch>} to @param {ReturnType<typeof screw>} s @param {object} metal @param {number} x @param {number} y @param {number} z @param {number} r */
  const screwed = (to, s, metal, x, y, z, r) => {
    turnOf += 2.4
    to.add(metal, s.head, { x, y, z: z + r * 0.21, turn: turnOf })
    to.add(METALS.slot, s.slot, { x, y, z: z + r * 0.02 })
  }
  /** A jewel in its chaton, on a bridge's top. @param {ReturnType<typeof batch>} to @param {P2} at @param {number} z */
  const jewel = (to, at, z) => {
    to.add(METALS.gold, CHATON, { x: at[0], y: at[1], z })
    to.add(METALS.jewel, STONE, { x: at[0], y: at[1], z: z + 0.004 })
  }
  const thick = Z.bridgeTop - Z.bridge, mid = (Z.bridge + Z.bridgeTop) / 2
  const steady = turned([[0.02, 0], [0.02, 0.006], [0.012, 0.013], [0, 0.014]], 12)
  /** A finger bridge from its foot to its jewel. @param {number[][]} path @param {P2} over */
  const bridge = (path, over) => {
    bridged.add(METALS.bridge, solid(finger(path), [], thick, 0.014), { z: mid })
    bridged.add(METALS.pillar, flat(cylinder({ radius: 0.075, height: Z.bridge, segments: 24, axis: 'z' })), { x: path[0][0], y: path[0][1], z: Z.bridge / 2 })
    screwed(bridged, large, METALS.steel, path[0][0], path[0][1], Z.bridgeTop, 0.075)
    // a steady pin either side of the screw, across the foot
    const along = Math.atan2(path[1][1] - path[0][1], path[1][0] - path[0][0])
    for (const side of [1, -1]) bridged.add(METALS.gold, steady, { x: path[0][0] - side * 0.108 * Math.sin(along), y: path[0][1] + side * 0.108 * Math.cos(along), z: Z.bridgeTop })
    jewel(bridged, over, Z.bridgeTop)
  }
  bridge(FINGERS.train, THIRD)
  jewel(bridged, CENTRE, Z.bridgeTop)
  bridge(FINGERS.fourth, FOURTH)
  bridge(FINGERS.escape, ESCAPE)
  bridge(FINGERS.pallet, PALLET)
  bridge(FINGERS.idler, IDLER)
  // the barrel's bridge: along the plate's edge on the crown's side, its inner edge a curve the
  // barrel's teeth show past
  {
    /** @type {P2[]} */
    const outer = []
    for (let i = 0; i <= 40; i++) {
      const a = (BARREL_BRIDGE.from + (BARREL_BRIDGE.to - BARREL_BRIDGE.from) * i / 40) * Math.PI / 180
      outer.push([BARREL_BRIDGE.radius * Math.cos(a), BARREL_BRIDGE.radius * Math.sin(a)])
    }
    const inner = curve(/** @type {[number, number, number][]} */ (BARREL_EDGE)).points(48)
    bridged.add(METALS.bridge, solid([...outer, ...inner.slice(1, -1).map((p) => /** @type {P2} */ ([p[0], p[1]]))], [], thick, 0.014), { z: mid })
    for (const [x, y, clear] of [[1.17, -0.1, 1], [1.02, 0.72, 0], [0.3, 1.2, 1], [-0.2, 1.17, 1]]) {
      // a pillar under each screw, but for the one over the barrel
      if (clear) bridged.add(METALS.pillar, flat(cylinder({ radius: 0.075, height: Z.bridge, segments: 24, axis: 'z' })), { x, y, z: Z.bridge / 2 })
      screwed(bridged, large, METALS.steel, x, y, Z.bridgeTop, 0.075)
    }
    // the winding wheels: the ratchet on the barrel's arbor, the crown wheel beside it
    const ratchet = solid(toothed(RATCHET.teeth, RATCHET.teeth * RATCHET.m, RATCHET.m), [ring(0.06, 24)], 0.03, 0.006, false)
    const crownWheel = solid(toothed(CROWN_WHEEL.teeth, CROWN_WHEEL.teeth * CROWN_WHEEL.m, CROWN_WHEEL.m), [ring(0.05, 24)], 0.03, 0.006, false)
    const line = Math.atan2(WINDER[1] - BARREL[1], WINDER[0] - BARREL[0])
    winding.add(METALS.sunburst, ratchet, { x: BARREL[0], y: BARREL[1], z: Z.bridgeTop + 0.02, turn: line })
    winding.add(METALS.sunburst, crownWheel, { x: WINDER[0], y: WINDER[1], z: Z.bridgeTop + 0.02, turn: line + Math.PI - Math.PI / CROWN_WHEEL.teeth })
    winding.add(METALS.steel, flat(cylinder({ radius: 0.12, height: 0.02, segments: 32, axis: 'z' })), { x: BARREL[0], y: BARREL[1], z: Z.bridgeTop + 0.033 })
    winding.add(METALS.steel, flat(cylinder({ radius: 0.09, height: 0.02, segments: 32, axis: 'z' })), { x: WINDER[0], y: WINDER[1], z: Z.bridgeTop + 0.033 })
    screwed(winding, large, METALS.bronze, BARREL[0], BARREL[1], Z.bridgeTop + 0.043, 0.075)
    screwed(winding, small, METALS.bronze, WINDER[0], WINDER[1], Z.bridgeTop + 0.043, 0.05)
    // the click: a pawl held against the ratchet's teeth by a spring, so the mainspring can't unwind
    const lift = Z.bridgeTop + 0.017
    winding.add(METALS.steel, solid(finger([[0.2, 0.95, 0.11], [0.27, 0.86, 0.06], [0.322, 0.78, 0.024]], 20), [], 0.03, 0.006), { z: lift })
    winding.add(METALS.steel, solid(finger([[0, 1.12, 0.085], [0.07, 1.09, 0.03], [0.13, 1.04, 0.018], [0.17, 1.0, 0.016]], 24), [], 0.022, 0.004), { z: lift - 0.003 })
    screwed(winding, small, METALS.steel, 0.2, 0.95, lift + 0.015, 0.05)
    screwed(winding, small, METALS.bronze, 0, 1.12, lift + 0.008, 0.05)
    jewel(bridged, [0.5, 1.12], Z.bridgeTop)
    // and three bronze screws for show along the bridge
    for (const [x, y] of [[0.68, 1.08], [1.24, 0.3], [0.9, -0.07]]) screwed(bridged, small, METALS.bronze, x, y, Z.bridgeTop, 0.05)
  }
  // the balance cock: an arm over the balance from a tall foot, with its jewel and the regulator
  {
    const foot = /** @type {P2} */ ([FINGERS.cock[0][0], FINGERS.cock[0][1]]), cockThick = Z.cockTop - Z.cock
    cocked.add(METALS.bridge, solid(finger(FINGERS.cock), [], cockThick, 0.014), { z: (Z.cock + Z.cockTop) / 2 })
    cocked.add(METALS.pillar, flat(cylinder({ radius: 0.11, height: Z.cock, segments: 32, axis: 'z' })), { x: foot[0], y: foot[1], z: Z.cock / 2 })
    screwed(cocked, large, METALS.bronze, foot[0], foot[1], Z.cockTop, 0.075)
    const tail = Math.atan2(foot[1] - BALANCE[1], foot[0] - BALANCE[0]) + 0.5
    cocked.add(METALS.steel, solid(finger([[0, 0, 0.19], [0.14, 0, 0.05], [0.34, 0, 0.035]], 16), [ring(0.07, 24)], 0.012, 0.003), { x: BALANCE[0], y: BALANCE[1], z: Z.cockTop + 0.006, turn: tail })
    jewel(cocked, BALANCE, Z.cockTop + 0.004)
    // the stud: the hairspring's outer end is pinned in a post hung from an arm of the cock
    cocked.add(METALS.steel, solid(finger([[0, 0, 0.27], [0.1, 0, 0.25], [0.2, 0, 0.06], [0.32, 0, 0.06]], 24), [ring(0.095, 24)], 0.01, 0.003), { x: BALANCE[0], y: BALANCE[1], z: Z.cockTop + 0.025, turn: Math.PI })
    cocked.add(METALS.steel, flat(cylinder({ radius: 0.017, height: Z.cockTop + 0.02 - (Z.spring - 0.012), segments: 12, axis: 'z' })), { x: BALANCE[0] - 0.32, y: BALANCE[1], z: (Z.cockTop + 0.02 + Z.spring - 0.012) / 2 })
    cocked.add(METALS.gold, steady, { x: BALANCE[0] - 0.32, y: BALANCE[1], z: Z.cockTop + 0.03 })
  }

  // ---- the crystal: a shallow dome of glass in the bezel
  const crystal = (() => {
    const edge = PLATE_R + 0.11, rise = 0.22, R = (edge * edge + rise * rise) / (2 * rise), points = []
    for (let i = 0; i <= 24; i++) {
      const r = edge * (1 - i / 24)
      points.push([r, 0.605 + Math.sqrt(R * R - r * r) - (R - rise)])
    }
    return L.crystal.add(new Mesh({
      geometry: lathe({ points, segments: 128, axis: 'z' }), castShadow: false, pickable: false,
      material: { color: '#ffffff', transmission: 1, roughness: 0, ior: 1.52, thickness: 0.03, thinWalled: true, doubleSided: true },
    }))
  })()

  for (const b of batches) b.build()

  // ---- names for the parts, on leader lines
  /** @type {Label[]} */
  const labels = []
  const name = (/** @type {Group} */ on, /** @type {string} */ text, /** @type {P2} */ at, /** @type {number} */ z, /** @type {P2} */ offset) =>
    labels.push(on.add(new Label({ text, position: [at[0], at[1], z], place: 'above', offset, leader: true, className: 'watch-callout', overlap: 'dim', visible: true })))
  name(L.balance, 'Balance wheel', [BALANCE[0] + 0.3, BALANCE[1] - 0.28], Z.balance, [70, 30])
  name(L.balance, 'Hairspring', [BALANCE[0] - 0.18, BALANCE[1] + 0.05], Z.spring, [-110, 50])
  name(L.cock, 'Balance cock', [0.6, -0.88], Z.cockTop, [120, -20])
  name(L.escapement, 'Escape wheel', [ESCAPE[0] - 0.15, ESCAPE[1] - 0.05], Z.escape, [-120, 30])
  name(L.escapement, 'Pallet fork', [PALLET[0] - 0.06, PALLET[1] - 0.16], Z.escape, [-70, 80])
  name(L.train, 'Fourth wheel', [FOURTH[0] - 0.28, FOURTH[1] + 0.05], Z.fourth, [-120, -10])
  name(L.train, 'Third wheel', [THIRD[0] - 0.1, THIRD[1] + 0.32], Z.third, [-90, -50])
  name(L.train, 'Centre wheel', [0.2, 0.36], Z.centre, [-20, -90])
  name(L.train, 'Mainspring barrel', [BARREL[0] - 0.5, BARREL[1] + 0.3], Z.barrel, [-10, -120])
  name(L.winding, 'Ratchet wheel', [BARREL[0] + 0.1, BARREL[1] + 0.25], Z.bridgeTop + 0.04, [60, -80])
  name(L.winding, 'Crown wheel', [WINDER[0] + 0.1, WINDER[1]], Z.bridgeTop + 0.04, [110, -40])
  name(L.bridges, 'Train bridge', [-0.85, 0.42], Z.bridgeTop, [-110, -30])
  name(L.train, 'Intermediate wheel', [IDLER[0] + 0.02, IDLER[1] + 0.13], Z.third, [-60, -90])
  name(L.winding, 'Click', [0.26, 0.87], Z.bridgeTop + 0.04, [-30, -110])
  name(L.plate, 'Main plate', [-0.1, -1.32], 0, [-40, 90])
  name(L.case, 'Crown', [PLATE_R + 0.6, 0], 0.42, [40, -50])

  // ---- running it
  const settings = { running: true, speed: 1, turntable: true, glass: true, exploded: 1, labels: true, aperture: 0.045 }
  const controls = /** @type {import('phoria2').OrbitControl} */ (view.controls)
  const camera = view.camera
  let time = 0, lifted = -1, back = 1
  // it opens taken apart, holds a moment, then comes together - unless the slider is touched first
  const OPENING = { hold: 0.6, close: 2.2 }
  let opening = 0

  /** Every moving part, at a time. @param {number} t */
  const pose = (t) => {
    const phase = t * BEAT * TAU, swing = SWING * Math.sin(phase)
    // the half-swing this is nearest the middle of, and how far through the fork's notch the pin is
    const beat = Math.round(phase / Math.PI), through = Math.max(-1, Math.min(1, SWING * Math.sin(phase - beat * Math.PI) / LOCK))
    const eased = Math.sin(through * Math.PI / 2)
    turning.balance.rotation.z = swing
    spring.material.shader.uniforms.uSwing = swing
    turning.fork.rotation.z = -FORK * Math.max(-1, Math.min(1, swing / LOCK))
    // the escape wheel goes half a tooth each time the fork lets go, and the train follows it back
    // to the barrel, each wheel by its teeth
    const escape = (beat + 0.5 * eased) * TAU / ESCAPE_TEETH / 2
    const fourth = meshed(escape, TEETH.escapePinion, TEETH.fourth, ESCAPE, FOURTH)
    const third = meshed(fourth, TEETH.fourthPinion, TEETH.third, FOURTH, THIRD)
    const centre = meshed(third, TEETH.thirdPinion, TEETH.centre, THIRD, CENTRE)
    turning.escape.rotation.z = escape
    turning.fourth.rotation.z = fourth
    turning.third.rotation.z = third
    turning.idler.rotation.z = meshed(third, TEETH.third, IDLER_TEETH, THIRD, IDLER)
    turning.centre.rotation.z = centre
    turning.barrel.rotation.z = meshed(centre, TEETH.centrePinion, TEETH.barrel, CENTRE, BARREL)
  }
  pose(0)

  const turn = () => { controls.autoRotate = settings.running && settings.turntable ? 0.05 : 0 }
  camera.aperture = settings.aperture
  gui.add(settings, 'running').name('running (if paused adds depth blur)').onChange(turn)
  gui.add(settings, 'speed', 0.05, 4, 0.05)
  gui.add(settings, 'turntable').onChange(turn)
  gui.add(settings, 'glass').name('crystal').onChange((on) => { crystal.visible = on })
  const explode = gui.add(settings, 'exploded', 0, 1, 0.01).name('exploded view').onChange(() => { opening = Infinity })
  gui.add(settings, 'labels').name('part names').onChange((on) => { for (const l of labels) l.visible = on })
  gui.add(settings, 'aperture', 0, 0.15, 0.005).name('lens DOF blur (when paused)').onChange((v) => { camera.aperture = v })

  return view.start((dt) => {
    if (settings.running) pose(time += dt * settings.speed)
    // (not counted while the shaders are still being made, when nothing can be seen, nor in one long frame)
    if (opening < OPENING.hold + OPENING.close && !view.renderer.info.compiling) {
      opening += Math.min(dt, 0.1)
      // the slider runs down evenly and the layers follow it exactly; the easing below then starts
      // them gently and settles them gently
      const k = Math.max(0, Math.min(1, (opening - OPENING.hold) / OPENING.close))
      settings.exploded = Math.round((1 - k) * 100) / 100
      explode.updateDisplay()
      if (lifted >= 0) lifted = settings.exploded + 1e-6
    }
    // the layers ease apart and back
    const to = settings.exploded
    if (lifted !== to) {
      lifted = Math.abs(to - lifted) < 0.002 || lifted < 0 ? to : lifted + (to - lifted) * Math.min(1, dt * 6)
      const e = lifted * lifted * (3 - 2 * lifted)
      for (const { group, lift } of layers) group.position.z = lift * e
      // the camera looks at the middle of the stack, and steps back to take it in
      // (where it stands round its target is read first: moving the target would change it)
      const { yaw, pitch, distance } = controls.spherical
      camera.target.set(0, 0.42 + e * 2, 0.15)
      controls.spherical = { yaw, pitch, distance: distance / back * (back = 1 + e * 1.1) }
    }
  })
}
