// Numbers read straight from a text file's bytes. A text model is mostly numbers - millions of
// them - and making a string of each to hand to Number() is most of what reading one costs.

// the powers of ten a double holds exactly
// prettier-ignore
const TEN = [1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22]
const UTF8 = new TextDecoder()
/** The first 15 digits make a whole number a double holds exactly; up to four more are kept beside it. */
const FIRST = 1e14
/** How far off the longer numbers' sums can be, as a share of the answer - with thousands of times to spare. */
const SLACK = 2 ** -80

/** What a x b lost in the rounding to p, exactly (Dekker's product). @param {number} a @param {number} b @param {number} p */
function lost(a, b, p) {
  const s = 134217729 * a, ah = s - (s - a), al = a - ah
  const t = 134217729 * b, bh = t - (t - b), bl = b - bh
  return ((ah * bh - p) + ah * bl + al * bh) + al * bl
}

/**
 * A number of 16 to 19 digits, `first` then `more` (`count` of them), times ten to the `power` - as
 * the nearest double, or NaN where that can't be told from here.
 *
 * The digits are held exactly as two doubles, a sum and what it lost; scaling by the power of ten is
 * done the same way, to about a hundred bits. The answer is that rounded to a double - sure unless
 * it lies so near half way between two doubles that the last of those bits would decide it: found by
 * rounding it nudged down and nudged up, which then disagree.
 * @param {number} first @param {number} more @param {number} count @param {number} power
 */
function long(first, more, count, power) {
  const ten = TEN[count], shifted = first * ten, low = lost(first, ten, shifted)
  const high = shifted + more, part = high - shifted
  const rest = low + ((shifted - (high - part)) + (more - part))
  // the digits themselves: two exact numbers added, rounded once
  if (power === 0) return high + rest
  if (power > 0) {
    const by = TEN[power], a = high * by, c = lost(high, by, a) + rest * by, nudge = a * SLACK
    const down = a + (c - nudge)
    return down === a + (c + nudge) ? down : NaN
  }
  const by = TEN[-power], a = high / by, back = a * by
  const c = (((high - back) - lost(a, by, back)) + rest) / by, nudge = a * SLACK
  const down = a + (c - nudge)
  return down === a + (c + nudge) ? down : NaN
}

/**
 * A place in a text file's bytes, and the number written there.
 */
export class Scan {
  /**
   * @param {Uint8Array} bytes @param {number} [at] where to start @param {number} [end]
   * @param {number} [stop] a byte that ends a number as a space does - a quote's, for one in quotes
   */
  constructor(bytes, at = 0, end = bytes.length, stop = 0) {
    this.bytes = bytes
    this.at = at
    this.end = end
    this.stop = stop
  }

  /** Past any spaces, tabs and line ends. @returns {boolean} whether anything is left */
  skip() {
    const b = this.bytes, end = this.end
    let i = this.at
    while (i < end && b[i] <= 32) i++
    this.at = i
    return i < end
  }

  /**
   * The number written here - what Number() makes of the word, to the bit, NaN where it isn't one -
   * and on past it. A word runs to a space, a line end, the file's end or the `stop` byte.
   *
   * Digits, a point and an exponent are read as they come: up to 15 digits as a whole number, then
   * scaled by a power of ten a double holds exactly - one exact number times or over another, rounded
   * once, which is the nearest double to what was written. Up to 19 digits - all a double written out
   * in full has, as a script writes them - go through long(). Anything longer or stranger (hex,
   * Infinity, 25 digits) is left to Number().
   * @returns {number}
   */
  number() {
    const b = this.bytes, end = this.end, start = this.at
    let i = start, c = i < end ? b[i] : 0
    const negative = c === 45
    if (negative || c === 43) c = ++i < end ? b[i] : 0
    let whole = 0, more = 0, extra = 0, digits = 0, after = 0
    while (c >= 48 && c <= 57) {
      if (whole < FIRST) whole = whole * 10 + (c - 48)
      else if (extra < 5) (more = more * 10 + (c - 48)), extra++
      digits++
      c = ++i < end ? b[i] : 0
    }
    if (c === 46) {
      c = ++i < end ? b[i] : 0
      while (c >= 48 && c <= 57) {
        if (whole < FIRST) whole = whole * 10 + (c - 48)
        else if (extra < 5) (more = more * 10 + (c - 48)), extra++
        digits++
        after++
        c = ++i < end ? b[i] : 0
      }
    }
    let power = 0
    if (digits > 0 && (c === 101 || c === 69)) {
      c = ++i < end ? b[i] : 0
      const down = c === 45
      if (down || c === 43) c = ++i < end ? b[i] : 0
      // an exponent with no digits isn't a number: no digit read is marked by a power too big to use
      if (!(c >= 48 && c <= 57)) power = 1e9
      while (c >= 48 && c <= 57) {
        if (power < 1e6) power = power * 10 + (c - 48)
        c = ++i < end ? b[i] : 0
      }
      if (down) power = -power
    }
    power -= after
    // (a fifth digit past the first 15 is one too many; trailing digits past those were not counted
    // into the power, so they can't be dropped either)
    if (digits === 0 || extra > 4 || power > 22 || power < -22 || (i < end && c > 32 && c !== this.stop)) return this.#spelt(start)
    let value
    if (extra === 0) value = power < 0 ? whole / TEN[-power] : whole * TEN[power]
    else {
      value = long(whole, more, extra, power)
      if (value !== value) return this.#spelt(start)
    }
    this.at = i
    return negative ? -value : value
  }

  /** The word from `start` as Number() reads it, and on past it. @param {number} start */
  #spelt(start) {
    const b = this.bytes, end = this.end
    let i = start
    while (i < end && b[i] > 32 && b[i] !== this.stop) i++
    this.at = i
    return i === start ? NaN : Number(String.fromCharCode.apply(null, /** @type {any} */ (b.subarray(start, i))))
  }

  /** Whether the bytes from `from` spell this word (plain letters). @param {string} word @param {number} [from] */
  starts(word, from = this.at) {
    if (from + word.length > this.end) return false
    for (let i = 0; i < word.length; i++) if (this.bytes[from + i] !== word.charCodeAt(i)) return false
    return true
  }

  /** The text between two places, for a name or a message. @param {number} from @param {number} to */
  text(from, to) {
    return UTF8.decode(this.bytes.subarray(from, to))
  }

  /** The word that starts at `from`, for saying what it was. @param {number} from */
  word(from) {
    let to = from
    while (to < this.end && this.bytes[to] > 32 && this.bytes[to] !== this.stop) to++
    return this.text(from, to)
  }
}

/**
 * Numbers added one after another to a typed array that grows to hold them.
 * @template {Float32Array | Float64Array | Int32Array} T
 */
export class Growing {
  /** @param {new (length: number) => T} Type @param {number} [room] */
  constructor(Type, room = 4096) {
    this.Type = Type
    this.data = new Type(room)
    this.length = 0
  }

  /** Room for `n` more: the array to write them to, from `length` on (the caller moves `length` on). @param {number} n */
  room(n) {
    if (this.length + n > this.data.length) {
      const grown = new this.Type(Math.max(this.data.length * 2, this.length + n))
      grown.set(this.data.subarray(0, this.length))
      this.data = grown
    }
    return this.data
  }

  /** @param {number} a @param {number} b @param {number} c */
  push3(a, b, c) {
    const d = this.room(3), o = this.length
    d[o] = a
    d[o + 1] = b
    d[o + 2] = c
    this.length = o + 3
  }

  /** What has been added so far, where it is - a view, not a copy. @returns {T} */
  filled() {
    return /** @type {T} */ (this.data.subarray(0, this.length))
  }

  /** What was added, in an array of its own length. @returns {T} */
  done() {
    return /** @type {T} */ (this.data.slice(0, this.length))
  }
}
