// Long line and area series drawn as the highest and lowest point in each bucket of x - a pixel or two
// of the axis - so a series of a hundred thousand points costs about as much to draw, tween and upload
// as one of a thousand, and a spike still reaches its height. The buckets are pinned to x values, not
// to the points' order, so a series that scrolls keeps the same points in each bucket from one append
// to the next and the line doesn't shimmer.
import { toDate } from './scales.js'

/** A series of more points than this is decimated. */
export const DECIMATE_OVER = 3000
// about this many buckets across the axis; a width once chosen is kept while it gives between FEWEST
// and MOST, so a window whose span wavers a little doesn't flip between two widths
const BUCKETS = 500, FEWEST = 350, MOST = 1000

/**
 * A point's place along a linear measure of x, to bucket it by: a date's time, a log scale's power.
 * @param {string} kind the x scale's kind @param {any} v
 */
export function along(kind, v) {
  const u = kind === 'time' ? toDate(v).getTime() : Number(v)
  return kind === 'log' ? Math.log10(u) : u
}

/**
 * The width of a bucket, in along() units: a power of two giving about BUCKETS across a span - or the
 * last width, while it still gives between FEWEST and MOST. 0 when the span is empty.
 * @param {number} span @param {number} [last]
 */
export function bucketWidth(span, last = 0) {
  if (!(span > 0) || !Number.isFinite(span)) return 0
  if (last > 0 && span / last >= FEWEST && span / last <= MOST) return last
  return 2 ** Math.round(Math.log2(span / BUCKETS))
}

/**
 * Which points to draw, series by series: all of a series of DECIMATE_OVER points or fewer; of a
 * longer one its first and last, and in each bucket of x its lowest and highest, in x order. Null when
 * every point is drawn.
 * @param {number[]} lengths each series' count, the points series by series and each in x order
 * @param {(i: number) => number} at point i's place along x
 * @param {ArrayLike<number>} state the points, stride values each, y second
 * @param {number} stride
 * @param {number} width a bucket's width, from bucketWidth
 * @returns {{ keep: Uint32Array, lengths: number[] } | null}
 */
export function decimate(lengths, at, state, stride, width) {
  if (!(width > 0) || !lengths.some((n) => n > DECIMATE_OVER)) return null
  const out = []
  const counts = []
  let i = 0
  for (const len of lengths) {
    const start = out.length, end = i + len
    if (len <= DECIMATE_OVER) {
      for (; i < end; i++) out.push(i)
    } else {
      let last = i
      out.push(i)
      /** @param {number} j */
      const add = (j) => {
        if (j > last) out.push((last = j))
      }
      let bucket = NaN, lo = -1, hi = -1
      for (let j = i + 1; j < end - 1; j++) {
        const b = Math.floor(at(j) / width)
        if (b !== bucket) {
          if (lo >= 0) {
            add(Math.min(lo, hi))
            add(Math.max(lo, hi))
          }
          bucket = b
          lo = hi = j
          continue
        }
        const y = state[j * stride + 1]
        if (y < state[lo * stride + 1]) lo = j
        if (y > state[hi * stride + 1]) hi = j
      }
      if (lo >= 0) {
        add(Math.min(lo, hi))
        add(Math.max(lo, hi))
      }
      add(end - 1)
      i = end
    }
    counts.push(out.length - start)
  }
  return { keep: Uint32Array.from(out), lengths: counts }
}
