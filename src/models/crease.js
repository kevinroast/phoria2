// Triangle soup - STL's, 3MF's - as a mesh with sensible normals. Corners at the same place are
// welded into one vertex, then each corner's normal is the average of the faces round its vertex
// that meet its own face at under the crease angle - each weighted by its angle at the vertex, so
// how a surface happens to be cut into triangles doesn't tilt it: a machined part's faces stay
// sharp, a curved one looks round. Corners that come out alike (same vertex, normal, colour, uv) share a vertex.
import { Geometry } from '../geometry/Geometry.js'

/**
 * @typedef {object} CornerData
 * @property {Float32Array} [colors] 3 a corner, sRGB 0-1
 * @property {Float32Array} [uvs] 2 a corner
 */

/**
 * Triangles given corner by corner as an indexed Geometry with crease normals.
 * @param {Float32Array} positions 9 numbers a triangle - each corner's x, y, z
 * @param {number} angle degrees: 0 every face flat, 180 smooth everywhere
 * @param {CornerData} [data] per-corner colours and uvs, kept with the corners
 * @returns {Geometry}
 */
export function creaseGeometry(positions, angle, data = {}) {
  const corners = positions.length / 3
  const { colors, uvs } = data
  const vertexOf = weld(positions)
  const triangles = corners / 3

  // each face's unit normal, and its angle at each corner, for weighting; faces with no area are left out
  const unit = new Float32Array(triangles * 3), area = new Float32Array(triangles), angles = new Float32Array(corners)
  let kept = 0
  for (let t = 0; t < triangles; t++) {
    const o = t * 9
    const ax = positions[o + 3] - positions[o], ay = positions[o + 4] - positions[o + 1], az = positions[o + 5] - positions[o + 2]
    const bx = positions[o + 6] - positions[o], by = positions[o + 7] - positions[o + 1], bz = positions[o + 8] - positions[o + 2]
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (!(len > 0)) continue
    unit[t * 3] = nx / len
    unit[t * 3 + 1] = ny / len
    unit[t * 3 + 2] = nz / len
    area[t] = len
    // the angle at each corner: its two edges' cross product is this same length at all three (twice
    // the triangle's area), so each angle is atan2 of it and those edges' dot - and the dots at the
    // second and third corners come from the first's edges, a and b: (b - a).(-a) and (-b).(a - b)
    const ab = ax * bx + ay * by + az * bz
    angles[t * 3] = Math.atan2(len, ab)
    angles[t * 3 + 1] = Math.atan2(len, ax * ax + ay * ay + az * az - ab)
    angles[t * 3 + 2] = Math.atan2(len, bx * bx + by * by + bz * bz - ab)
    kept++
  }

  // the faces round each welded vertex (compressed rows)
  const vertices = vertexOf.count
  const start = new Uint32Array(vertices + 1)
  for (let c = 0; c < corners; c++) if (area[(c / 3) | 0] > 0) start[vertexOf.ids[c] + 1]++
  for (let v = 0; v < vertices; v++) start[v + 1] += start[v]
  const faces = new Uint32Array(start[vertices]), fill = start.slice(0, vertices)
  for (let c = 0; c < corners; c++) {
    const t = (c / 3) | 0
    if (area[t] > 0) faces[fill[vertexOf.ids[c]]++] = c
  }

  const cos = angle >= 180 ? -2 : angle <= 0 ? 2 : Math.cos((angle * Math.PI) / 180)
  // each vertex's normal from all its faces - and whether every face there is within half the crease
  // of it, so every pair of them is within the crease and every corner there takes it: one pass, not
  // a pass a corner over the vertex's faces, which a fan of thousands (a turned part's centre) makes slow
  const whole = new Float32Array(vertices * 3), within = new Uint8Array(vertices)
  const half = angle >= 180 ? -2 : Math.cos((Math.min(angle, 180) * Math.PI) / 360)
  if (cos <= 1) {
    for (let v = 0; v < vertices; v++) {
      let x = 0, y = 0, z = 0
      for (let i = start[v]; i < start[v + 1]; i++) {
        const corner = faces[i], f = (corner / 3) | 0, w = angles[corner]
        x += unit[f * 3] * w
        y += unit[f * 3 + 1] * w
        z += unit[f * 3 + 2] * w
      }
      const len = Math.sqrt(x * x + y * y + z * z)
      if (!(len > 0)) continue
      x /= len
      y /= len
      z /= len
      let all = 1
      for (let i = start[v]; i < start[v + 1] && all; i++) {
        const f = (faces[i] / 3) | 0
        if (x * unit[f * 3] + y * unit[f * 3 + 1] + z * unit[f * 3 + 2] < half) all = 0
      }
      whole[v * 3] = x
      whole[v * 3 + 1] = y
      whole[v * 3 + 2] = z
      within[v] = all
    }
  }
  // the vertices made: position, normal and any colour and uv, with the corners that share them
  // found through a chain per welded vertex
  const outPositions = new Float32Array(kept * 9), outNormals = new Float32Array(kept * 9)
  const outColors = colors ? new Float32Array(kept * 9) : null, outUvs = uvs ? new Float32Array(kept * 6) : null
  const head = new Int32Array(vertices).fill(-1), next = new Int32Array(kept * 3)
  const indices = new Uint32Array(kept * 3)
  let made = 0, at = 0
  const n = [0, 0, 0]
  for (let t = 0; t < triangles; t++) {
    if (!(area[t] > 0)) continue
    const ux = unit[t * 3], uy = unit[t * 3 + 1], uz = unit[t * 3 + 2]
    for (let k = 0; k < 3; k++) {
      const c = t * 3 + k, v = vertexOf.ids[c]
      // the faces round it within the crease, weighted by their angle there; flat: its own face only
      n[0] = n[1] = n[2] = 0
      if (cos > 1) {
        n[0] = ux
        n[1] = uy
        n[2] = uz
      } else if (within[v]) {
        n[0] = whole[v * 3]
        n[1] = whole[v * 3 + 1]
        n[2] = whole[v * 3 + 2]
      } else {
        for (let i = start[v]; i < start[v + 1]; i++) {
          const corner = faces[i], f = (corner / 3) | 0, w = angles[corner]
          if (f !== t && ux * unit[f * 3] + uy * unit[f * 3 + 1] + uz * unit[f * 3 + 2] < cos) continue
          n[0] += unit[f * 3] * w
          n[1] += unit[f * 3 + 1] * w
          n[2] += unit[f * 3 + 2] * w
        }
        const len = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) || 1
        n[0] /= len
        n[1] /= len
        n[2] /= len
      }
      // a vertex already made at this place with this normal, colour and uv
      let found = -1
      for (let o = head[v]; o >= 0; o = next[o]) {
        if (Math.fround(n[0]) !== outNormals[o * 3] || Math.fround(n[1]) !== outNormals[o * 3 + 1] || Math.fround(n[2]) !== outNormals[o * 3 + 2]) continue
        if (colors && (colors[c * 3] !== outColors?.[o * 3] || colors[c * 3 + 1] !== outColors?.[o * 3 + 1] || colors[c * 3 + 2] !== outColors?.[o * 3 + 2])) continue
        if (uvs && (uvs[c * 2] !== outUvs?.[o * 2] || uvs[c * 2 + 1] !== outUvs?.[o * 2 + 1])) continue
        found = o
        break
      }
      if (found < 0) {
        found = made++
        outPositions[found * 3] = positions[c * 3]
        outPositions[found * 3 + 1] = positions[c * 3 + 1]
        outPositions[found * 3 + 2] = positions[c * 3 + 2]
        outNormals[found * 3] = n[0]
        outNormals[found * 3 + 1] = n[1]
        outNormals[found * 3 + 2] = n[2]
        if (outColors && colors) outColors.set(colors.subarray(c * 3, c * 3 + 3), found * 3)
        if (outUvs && uvs) outUvs.set(uvs.subarray(c * 2, c * 2 + 2), found * 2)
        next[found] = head[v]
        head[v] = found
      }
      indices[at++] = found
    }
  }
  return new Geometry({
    positions: outPositions.subarray(0, made * 3),
    normals: outNormals.subarray(0, made * 3),
    colors: outColors ? outColors.subarray(0, made * 3) : undefined,
    uvs: outUvs ? outUvs.subarray(0, made * 2) : undefined,
    indices,
  })
}

/**
 * Corners at the same place as one vertex: each corner's vertex id. "The same place" is within a
 * millionth of the model's size, so the rounding in a file's decimals doesn't split an edge.
 * @param {Float32Array} positions @returns {{ ids: Uint32Array, count: number }}
 */
export function weld(positions) {
  const corners = positions.length / 3
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  const step = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-30) * 1e-6
  // open addressing on the rounded position: a table at least twice the corners
  let size = 1
  while (size < corners * 2) size <<= 1
  const mask = size - 1
  const slots = new Int32Array(size).fill(-1)
  const qx = new Int32Array(corners), qy = new Int32Array(corners), qz = new Int32Array(corners)
  const ids = new Uint32Array(corners)
  let count = 0
  for (let c = 0; c < corners; c++) {
    // rounded to the nearest step: none is negative or past a million, so adding a half and
    // dropping the fraction rounds it
    const x = ((positions[c * 3] - minX) / step + 0.5) | 0, y = ((positions[c * 3 + 1] - minY) / step + 0.5) | 0, z = ((positions[c * 3 + 2] - minZ) / step + 0.5) | 0
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask
    for (;;) {
      const id = slots[h]
      if (id < 0) {
        slots[h] = count
        qx[count] = x
        qy[count] = y
        qz[count] = z
        ids[c] = count++
        break
      }
      if (qx[id] === x && qy[id] === y && qz[id] === z) {
        ids[c] = id
        break
      }
      h = (h + 1) & mask
    }
  }
  return { ids, count }
}
