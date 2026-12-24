// Fits sheenEnvironment() in src/webgl/parts-materials.js: how much of the light from all round
// cloth's sheen sends back - the integral of phoria2's own sheen lobe (sheenShade: the Charlie
// distribution with Neubelt's visibility, a = roughness squared) over the hemisphere, by sheen
// roughness 0.07 - 1 (the shader's clamp) and NoV 0.02 - 1. Fitted as exp of a quadratic in NoV whose
// three coefficients are each 1, r, r^2 and 1 / (r + 0.1) weighted - least squares on the log,
// weighted by the value so the error is small where there is sheen to see. Prints the GLSL to paste
// (--table: the integral and the fit side by side).
//   node scripts/sheen-fit.mjs
const ROUGH = 40, VIEW = 40, MIN_ROUGHNESS = 0.07, MIN_NOV = 0.02
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi)

/** The lobe as sheenShade has it, without the tint and the light. */
function lobe(NoL, NoV, NoH, a) {
  const inv = 1 / a, sin2h = Math.max(1 - NoH * NoH, 0.0078125)
  return (2 + inv) * Math.pow(sin2h, inv * 0.5) / (2 * Math.PI) * clamp(1 / (4 * (NoL + NoV - NoL * NoV)), 0, 1)
}

/** The lobe times NoL over the hemisphere of light directions. @param {number} NoV @param {number} roughness */
export function sheenAlbedo(NoV, roughness) {
  const a = roughness * roughness, vx = Math.sqrt(1 - NoV * NoV), N = 256, M = 256
  let sum = 0
  for (let i = 0; i < N; i++) {
    const z = (i + 0.5) / N, s = Math.sqrt(1 - z * z)
    for (let j = 0; j < M; j++) {
      const phi = (j + 0.5) / M * Math.PI, x = s * Math.cos(phi), y = s * Math.sin(phi)
      const hx = x + vx, hz = z + NoV
      sum += lobe(z, NoV, hz / Math.hypot(hx, y, hz), a) * z
    }
  }
  return sum * 2 * Math.PI / (N * M)
}

const basisR = (r) => [1, r, r * r, 1 / (r + 0.1)]
const basis = (nv, r) => basisR(r).flatMap((b) => [b, b * nv, b * nv * nv])
/** Least squares by the normal equations and Gaussian elimination. */
function solve(rows, ys, ws) {
  const n = rows[0].length, A = Array.from({ length: n }, () => new Float64Array(n + 1))
  rows.forEach((row, k) => { for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) A[i][j] += ws[k] * row[i] * row[j]; A[i][n] += ws[k] * row[i] * ys[k] } })
  for (let i = 0; i < n; i++) {
    let p = i
    for (let k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k
    ;[A[i], A[p]] = [A[p], A[i]]
    for (let k = 0; k < n; k++) if (k !== i) { const f = A[k][i] / A[i][i]; for (let j = i; j <= n; j++) A[k][j] -= f * A[i][j] }
  }
  return A.map((row, i) => row[n] / row[i])
}

const samples = []
for (let i = 0; i < ROUGH; i++) for (let j = 0; j < VIEW; j++) {
  const r = MIN_ROUGHNESS + (1 - MIN_ROUGHNESS) * i / (ROUGH - 1), nv = MIN_NOV + (1 - MIN_NOV) * j / (VIEW - 1)
  samples.push({ r, nv, value: sheenAlbedo(nv, r) })
}
const rows = samples.map((s) => basis(s.nv, s.r)), logs = samples.map((s) => Math.log(Math.max(s.value, 1e-6)))
// the log's error times the value is the value's own: weighted so, and again on its own result
let c = solve(rows, logs, samples.map((s) => s.value * s.value + 1e-6))
const fit = (nv, r) => Math.min(Math.exp(basis(nv, r).reduce((sum, b, k) => sum + b * c[k], 0)), 1)
let worst = 0, mean = 0
// (a narrow lobe seen along the surface sends back more than arrives: capped at all of it)
for (const s of samples) { const e = Math.abs(fit(s.nv, s.r) - Math.min(s.value, 1)); worst = Math.max(worst, e); mean += e / samples.length }
const f = (x) => { const t = x.toPrecision(5); return t.includes('.') || t.includes('e') ? t : t + '.0' }
const vec = (k) => `vec4(${[0, 1, 2, 3].map((b) => f(c[b * 3 + k])).join(', ')})`
console.log(`// within ${worst.toFixed(3)} of the integral, ${mean.toFixed(4)} on average (scripts/sheen-fit.mjs)
float sheenEnvironment(float NoV, float r) {
  vec4 rs = vec4(1.0, r, r * r, 1.0 / (r + 0.1));
  return min(exp(dot(rs, ${vec(0)}) + NoV * (dot(rs, ${vec(1)}) + NoV * dot(rs, ${vec(2)}))), 1.0);
}`)
if (process.argv.includes('--table')) for (const r of [0.07, 0.2, 0.3, 0.5, 0.8, 1]) console.log('rough', r, [0.02, 0.1, 0.3, 0.6, 1].map((nv) => `${nv}: ${sheenAlbedo(nv, r).toFixed(3)}/${fit(nv, r).toFixed(3)}`).join('  '))
