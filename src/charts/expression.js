// A formula written as text - "sin(a * x) * cos(z)" - made into a function. For a chart of a function
// given as JSON (fn: a string where a function would be), and for a page with a box to type one in.
//
//     const f = expression('a * sin(x) + z^2', ['x', 'z'])
//     f(1, 2, { a: 3 })      // its arguments in order, then an object of its parameters
//     f.params               // ['a'] - the names it needs, for a slider each
//
// Read by a parser that knows arithmetic and nothing else: numbers, names, + - * / % ^, comparisons,
// and / or / not, c ? a : b, and the functions listed below. There is no eval and no new Function, so
// text from anywhere - a saved spec, a link, a stranger - can only ever be sums, and it runs on pages
// whose content security policy forbids eval.
import { describe, didYouMean, fail } from '../validate.js'

/** @typedef {(env: Float64Array) => number} Step a part of a formula, worked out from the values of its names */

/**
 * A formula as a function: called with its arguments in order, then an object of its parameters.
 * @typedef {((...values: any[]) => number) & { params: string[], source: string }} Expression
 */

// the longest formula read, and the deepest its brackets nest - text can come from anywhere
const MAX_LENGTH = 2000
const MAX_DEPTH = 64

const { PI } = Math
/** @type {Record<string, number>} */
export const CONSTANTS = { pi: PI, tau: 2 * PI, e: Math.E, inf: Infinity }

const clamp = (/** @type {number} */ x, /** @type {number} */ lo, /** @type {number} */ hi) => Math.min(Math.max(x, lo), hi)
/**
 * The functions a formula can call: how many arguments each takes (least and most), and what it does.
 * log is the natural logarithm, as in JavaScript and GLSL - ln is another name for it.
 * @type {Record<string, [number, number, (...v: number[]) => number]>}
 */
export const FUNCTIONS = {
  sin: [1, 1, Math.sin], cos: [1, 1, Math.cos], tan: [1, 1, Math.tan],
  asin: [1, 1, Math.asin], acos: [1, 1, Math.acos], atan: [1, 2, (a, b) => (b === undefined ? Math.atan(a) : Math.atan2(a, b))], atan2: [2, 2, Math.atan2],
  sinh: [1, 1, Math.sinh], cosh: [1, 1, Math.cosh], tanh: [1, 1, Math.tanh],
  exp: [1, 1, Math.exp], log: [1, 1, Math.log], ln: [1, 1, Math.log], log10: [1, 1, Math.log10], log2: [1, 1, Math.log2],
  sqrt: [1, 1, Math.sqrt], cbrt: [1, 1, Math.cbrt], pow: [2, 2, Math.pow],
  abs: [1, 1, Math.abs], sign: [1, 1, Math.sign],
  floor: [1, 1, Math.floor], ceil: [1, 1, Math.ceil], round: [1, 1, Math.round], trunc: [1, 1, Math.trunc],
  fract: [1, 1, (x) => x - Math.floor(x)],
  // the remainder that is never negative for a positive divisor, as GLSL's mod - % is JavaScript's
  mod: [2, 2, (a, b) => a - b * Math.floor(a / b)],
  min: [1, 16, Math.min], max: [1, 16, Math.max],
  // not Math.hypot: it is slow, and makes garbage on each call
  hypot: [2, 3, (a, b, c = 0) => Math.sqrt(a * a + b * b + c * c)],
  clamp: [3, 3, clamp],
  mix: [3, 3, (a, b, t) => a + (b - a) * t], lerp: [3, 3, (a, b, t) => a + (b - a) * t],
  step: [2, 2, (edge, x) => (x < edge ? 0 : 1)],
  smoothstep: [3, 3, (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }],
  // if(test, then, otherwise): the same as test ? then : otherwise
  if: [3, 3, (c, a, b) => (c ? a : b)],
}

// what people write from other places, and what to write here
/** @type {Record<string, string>} */
const HINTS = {
  Math: "write sin(x), not Math.sin(x) - the functions need no 'Math.'",
  PI: "write pi", π: "write pi", TAU: "write tau", E: "write e", Infinity: "write inf",
  arcsin: "write asin", arccos: "write acos", arctan: "write atan", lg: "write log10", sgn: "write sign",
  ceiling: "write ceil", int: "write floor or trunc", saturate: "write clamp(x, 0, 1)", fmod: "write mod(a, b)",
  true: "write 1", false: "write 0",
}

/** @typedef {{ kind: 'number', value: number, at: number } | { kind: 'name', name: string, at: number } | { kind: 'op', op: string, at: number } | { kind: 'end', at: number }} Token */

/**
 * @typedef {{ type: 'number', value: number }
 *   | { type: 'name', name: string, at: number }
 *   | { type: 'call', name: string, at: number, args: Tree[] }
 *   | { type: 'unary', op: string, arg: Tree }
 *   | { type: 'binary', op: string, left: Tree, right: Tree }
 *   | { type: 'if', test: Tree, then: Tree, otherwise: Tree }} Tree
 */

const OPS = ['**', '<=', '>=', '==', '!=', '&&', '||', '+', '-', '*', '/', '%', '^', '<', '>', '!', '?', ':', '(', ')', ',']
const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/
const NAME = /^[A-Za-z_\u03c0][A-Za-z_0-9]*/

/**
 * A formula's text as its tree. Fails, saying where and what was expected.
 * @param {string} source @param {string} owner whose error it is: 'expression()', or 'chart()'
 * @returns {Tree}
 */
function parse(source, owner) {
  /** @param {number} at @param {string} problem @returns {never} */
  const wrong = (at, problem) => fail(owner, `formula "${source}" at ${at + 1}${at >= source.length ? ' (the end)' : ''}: ${problem}`)
  /** @type {Token[]} */
  const tokens = []
  for (let i = 0; i < source.length;) {
    const rest = source.slice(i)
    const space = /^\s+/.exec(rest)
    if (space) { i += space[0].length; continue }
    const number = NUMBER.exec(rest)
    if (number) {
      tokens.push({ kind: 'number', value: Number(number[0]), at: i })
      i += number[0].length
      continue
    }
    const name = NAME.exec(rest)
    if (name) {
      tokens.push({ kind: 'name', name: name[0], at: i })
      i += name[0].length
      continue
    }
    const op = OPS.find((o) => rest.startsWith(o))
    if (!op) {
      const hint = rest[0] === '.' ? " - names have no dots: write sin(x), not Math.sin(x)" : rest[0] === '=' ? " - a formula is a value, not an assignment; '==' compares" : rest[0] === '|' ? ' - write abs(x) for |x|' : ''
      wrong(i, `'${rest[0]}' isn't part of a formula${hint}`)
    }
    tokens.push({ kind: 'op', op: /** @type {string} */ (op), at: i })
    i += /** @type {string} */ (op).length
  }
  tokens.push({ kind: 'end', at: source.length })

  let next = 0, depth = 0
  const peek = () => tokens[next]
  /** @param {string} op */
  const is = (op) => { const t = tokens[next]; return t.kind === 'op' && t.op === op }
  /** A word that is an operator - and, or, not. @param {string} word */
  const word = (word) => { const t = tokens[next]; return t.kind === 'name' && t.name === word }
  /** @param {string} op @param {string} after */
  const expect = (op, after) => {
    if (!is(op)) wrong(peek().at, `expected '${op}' ${after}`)
    next++
  }
  /** @template T @param {() => T} read @returns {T} */
  const nested = (read) => {
    if (++depth > MAX_DEPTH) wrong(peek().at, `nested more than ${MAX_DEPTH} deep`)
    const tree = read()
    depth--
    return tree
  }

  /** @returns {Tree} */
  const conditional = () => nested(() => {
    const test = either()
    if (!is('?')) return test
    next++
    const then = conditional()
    expect(':', "after the value for when it's true - test ? a : b")
    return { type: 'if', test, then, otherwise: conditional() }
  })
  /** One level of left-to-right operators. @param {() => Tree} operand @param {string[]} ops @param {string} [named] a word that means the first @returns {() => Tree} */
  const level = (operand, ops, named) => () => {
    let left = operand()
    for (;;) {
      const t = peek()
      const op = t.kind === 'op' && ops.includes(t.op) ? t.op : named && word(named) ? ops[0] : null
      if (!op) return left
      next++
      left = { type: 'binary', op, left, right: operand() }
    }
  }
  /** @returns {Tree} */
  const unary = () => nested(() => {
    const t = peek()
    if (t.kind === 'op' && (t.op === '-' || t.op === '+' || t.op === '!')) {
      next++
      const arg = unary()
      return t.op === '+' ? arg : { type: 'unary', op: t.op, arg }
    }
    if (word('not')) {
      next++
      return { type: 'unary', op: '!', arg: unary() }
    }
    // -x^2 is -(x^2), and 2^-x and 2^3^2 (2^9) read as they do in maths
    const base = primary()
    if (!is('^') && !is('**')) return base
    next++
    return { type: 'binary', op: '^', left: base, right: unary() }
  })
  /** @returns {Tree} */
  const primary = () => {
    const t = tokens[next++]
    if (t.kind === 'number') {
      /** @type {Tree} */
      const number = { type: 'number', value: t.value }
      // 2x, 2pi, 2(x + 1), 2sin(x): a number against a name or a bracket multiplies it, binding tighter
      // than what is around it (1/2x is 1/(2x)) - only after a number, so x2 is a name and a(b) a call
      const after = peek()
      if ((after.kind === 'name' && !['and', 'or', 'not'].includes(after.name)) || (after.kind === 'op' && after.op === '(')) {
        const right = primary()
        if (is('^') || is('**')) {
          next++
          return { type: 'binary', op: '*', left: number, right: { type: 'binary', op: '^', left: right, right: unary() } }
        }
        return { type: 'binary', op: '*', left: number, right }
      }
      return number
    }
    if (t.kind === 'name') {
      if (!is('(')) return { type: 'name', name: t.name, at: t.at }
      next++
      /** @type {Tree[]} */
      const args = []
      if (!is(')')) {
        do args.push(conditional())
        while (is(',') && ++next)
      }
      expect(')', `to close ${t.name}(`)
      return { type: 'call', name: t.name, at: t.at, args }
    }
    if (t.kind === 'op' && t.op === '(') {
      const inside = conditional()
      expect(')', "to close '('")
      return inside
    }
    return wrong(t.at, t.kind === 'end' ? 'it stops where a value was expected' : `'${t.op}' where a value was expected`)
  }
  const product = level(unary, ['*', '/', '%'])
  const sum = level(product, ['+', '-'])
  const compared = level(sum, ['<', '<=', '>', '>=', '==', '!='])
  const both = level(compared, ['&&'], 'and')
  const either = level(both, ['||'], 'or')

  const tree = conditional()
  const left = peek()
  if (left.kind !== 'end') {
    wrong(left.at, left.kind === 'op' && left.op === ',' ? "',' outside a function's brackets - several values are several formulas, a list of strings" : `'${left.kind === 'op' ? left.op : left.kind === 'name' ? left.name : left.value}' where the formula should end or an operator was expected`)
  }
  return tree
}

/** @type {Record<string, (a: number, b: number) => number>} */
const BINARY = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b, '^': Math.pow,
  '<': (a, b) => +(a < b), '<=': (a, b) => +(a <= b), '>': (a, b) => +(a > b), '>=': (a, b) => +(a >= b), '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b),
}

/**
 * A tree as a step: closures over closures, each reading its names' values from one array of numbers.
 * A part made of numbers alone is worked out here, once.
 * @param {Tree} tree
 * @param {(name: string, at: number) => number} slot where a name's value is in that array - it fails for a name it doesn't know
 * @param {(at: number, problem: string) => never} wrong
 * @param {(i: number) => number | undefined} [fixed] the value of a name that won't change while the
 *   step is in use (a chart's params while it samples): read here, once, as a number is
 * @returns {{ step: Step, constant: boolean, value?: number, slot?: number }} value: what a constant
 *   part comes to; slot: the place of a part that is one name alone
 */
function compile(tree, slot, wrong, fixed) {
  /** @param {Step} step @param {boolean} constant @returns {{ step: Step, constant: boolean, value?: number }} */
  const made = (step, constant) => {
    if (!constant) return { step, constant }
    const value = step(NONE)
    return { step: () => value, constant, value }
  }
  switch (tree.type) {
    case 'number': {
      const { value } = tree
      return { step: () => value, constant: true, value }
    }
    case 'name': {
      const i = slot(tree.name, tree.at)
      if (i < 0) {
        const value = CONSTANTS[tree.name]
        return { step: () => value, constant: true, value }
      }
      const value = fixed?.(i)
      if (value !== undefined) return { step: () => value, constant: true, value }
      return { step: (env) => env[i], constant: false, slot: i }
    }
    case 'unary': {
      const { step: arg, constant } = compile(tree.arg, slot, wrong, fixed)
      return made(tree.op === '-' ? (env) => -arg(env) : (env) => +!arg(env), constant)
    }
    case 'binary': {
      const left = compile(tree.left, slot, wrong, fixed), right = compile(tree.right, slot, wrong, fixed)
      const { step: a, constant: ca } = left, { step: b, constant: cb } = right
      const constant = ca && cb
      // a formula is sampled thousands of times a frame, a call for every part each time: the commonest
      // shapes - a part and a number, a part and a name, a small whole power - are one call, not two or three
      if (!constant) {
        const quick = quickly(tree.op, left, right)
        if (quick) return { step: quick, constant: false }
      }
      // and, or: 1 or 0, the right side only worked out if it is needed
      if (tree.op === '&&') return made((env) => +(a(env) !== 0 && b(env) !== 0), constant)
      if (tree.op === '||') return made((env) => +(a(env) !== 0 || b(env) !== 0), constant)
      // the common ones written out, so that each is one call and not two
      if (tree.op === '+') return made((env) => a(env) + b(env), constant)
      if (tree.op === '-') return made((env) => a(env) - b(env), constant)
      if (tree.op === '*') return made((env) => a(env) * b(env), constant)
      if (tree.op === '/') return made((env) => a(env) / b(env), constant)
      const op = BINARY[tree.op]
      return made((env) => op(a(env), b(env)), constant)
    }
    case 'if': {
      const test = compile(tree.test, slot, wrong, fixed), then = compile(tree.then, slot, wrong, fixed), otherwise = compile(tree.otherwise, slot, wrong, fixed)
      const t = test.step, a = then.step, b = otherwise.step
      return made((env) => (t(env) !== 0 ? a(env) : b(env)), test.constant && then.constant && otherwise.constant)
    }
    case 'call': {
      const entry = Object.hasOwn(FUNCTIONS, tree.name) ? FUNCTIONS[tree.name] : null
      if (!entry) {
        const hint = Object.hasOwn(HINTS, tree.name) ? ` - ${HINTS[tree.name]}` : didYouMean(tree.name, Object.keys(FUNCTIONS))
        return wrong(tree.at, `'${tree.name}' isn't a function it knows${hint || ` - it knows ${Object.keys(FUNCTIONS).join(', ')}`}`)
      }
      const [least, most, fn] = entry
      const n = tree.args.length
      if (n < least || n > most) wrong(tree.at, `${tree.name}() takes ${least === most ? least : `${least} to ${most}`} value${most === 1 ? '' : 's'}, got ${n}`)
      const parts = tree.args.map((arg) => compile(arg, slot, wrong, fixed))
      const constant = parts.every((p) => p.constant)
      const [a, b, c] = parts.map((p) => p.step)
      // if() works out only the side it takes, as ? : does
      if (tree.name === 'if') return made((env) => (a(env) !== 0 ? b(env) : c(env)), constant)
      if (n === 1) return made((env) => fn(a(env)), constant)
      if (n === 2) return made((env) => fn(a(env), b(env)), constant)
      if (n === 3) return made((env) => fn(a(env), b(env), c(env)), constant)
      const steps = parts.map((p) => p.step), values = /** @type {number[]} */ (Array(n).fill(0))
      return made((env) => {
        for (let i = 0; i < n; i++) values[i] = steps[i](env)
        return fn(...values)
      }, constant)
    }
  }
}
const NONE = new Float64Array(0)

/**
 * One step for a + - * / or ^ whose side is a number or a single name, where there is one - else null.
 * @param {string} op
 * @param {{ step: Step, constant: boolean, value?: number, slot?: number }} left
 * @param {{ step: Step, constant: boolean, value?: number, slot?: number }} right
 * @returns {Step | null}
 */
function quickly(op, left, right) {
  const a = left.step, b = right.step
  if (op === '^') {
    if (!right.constant) return null
    const k = /** @type {number} */ (right.value)
    if (k === 2) return left.slot !== undefined ? ((i) => (/** @type {Float64Array} */ env) => env[i] * env[i])(left.slot) : (env) => { const v = a(env); return v * v }
    if (k === 3) return (env) => { const v = a(env); return v * v * v }
    if (k === 4) return (env) => { const v = a(env), w = v * v; return w * w }
    return (env) => Math.pow(a(env), k)
  }
  if (op !== '+' && op !== '-' && op !== '*' && op !== '/') return null
  if (right.constant) {
    const k = /** @type {number} */ (right.value)
    return op === '+' ? (env) => a(env) + k : op === '-' ? (env) => a(env) - k : op === '*' ? (env) => a(env) * k : (env) => a(env) / k
  }
  if (left.constant) {
    const k = /** @type {number} */ (left.value)
    return op === '+' ? (env) => k + b(env) : op === '-' ? (env) => k - b(env) : op === '*' ? (env) => k * b(env) : (env) => k / b(env)
  }
  if (right.slot !== undefined) {
    const i = right.slot
    return op === '+' ? (env) => a(env) + env[i] : op === '-' ? (env) => a(env) - env[i] : op === '*' ? (env) => a(env) * env[i] : (env) => a(env) / env[i]
  }
  if (left.slot !== undefined) {
    const i = left.slot
    return op === '+' ? (env) => env[i] + b(env) : op === '-' ? (env) => env[i] - b(env) : op === '*' ? (env) => env[i] * b(env) : (env) => env[i] / b(env)
  }
  return null
}

// trees already read, by their text: a chart that moves with time asks for its formula again every
// frame. Emptied when it fills, which a page's handful of formulas never reaches - text typed into a
// box, a new one at each key, does
/** @type {Map<string, Tree>} */
const TREES = new Map()
const MAX_TREES = 200

/**
 * A formula's step over names in a fixed order - the charts' way in: the names are fn's arguments and
 * then the chart's params, whose values it puts into one array before it samples.
 * @internal
 * @param {string} source
 * @param {string[]} names what the formula can use, in the order of the values it is called with; a
 *   name here hides a constant of the same name (e, pi)
 * @param {string} owner whose error it is
 * @param {string} [about] what the names are, for the error on one it doesn't know: 'x and z, and the chart's params'
 * @param {(i: number) => number | undefined} [fixed] the value of the i-th name, where it is a number
 *   that won't change while the step is used - a chart's params, set before it samples. Every part
 *   made of those and numbers is then worked out once, here, and not at each sample
 * @returns {{ step: Step, used: boolean[] }} used: which of the names the formula reads
 */
export function formula(source, names, owner, about, fixed) {
  if (typeof source !== 'string') fail(owner, `a formula is a string, such as "sin(x) * cos(z)", got ${describe(source)}`)
  if (source.length > MAX_LENGTH) fail(owner, `a formula is at most ${MAX_LENGTH} characters, got ${source.length}`)
  if (!source.trim()) fail(owner, 'a formula is empty - give it a value, such as "sin(x)"')
  let tree = TREES.get(source)
  if (!tree) {
    tree = parse(source, owner)
    if (TREES.size >= MAX_TREES) TREES.clear()
    TREES.set(source, tree)
  }
  /** @param {number} at @param {string} problem @returns {never} */
  const wrong = (at, problem) => fail(owner, `formula "${source}" at ${at + 1}: ${problem}`)
  const used = names.map(() => false)
  const { step } = compile(tree, (name, at) => {
    const i = names.indexOf(name)
    if (i >= 0) {
      used[i] = true
      return i
    }
    if (Object.hasOwn(CONSTANTS, name)) return -1
    const known = [...names, ...Object.keys(CONSTANTS)]
    const hint = Object.hasOwn(HINTS, name) ? ` - ${HINTS[name]}`
      : Object.hasOwn(FUNCTIONS, name) ? ` - ${name} is a function: ${name}(${names[0] ?? 'x'})`
        : name.length > 2 ? didYouMean(name, known) : ''
    return wrong(at, `'${name}' isn't a name it knows${hint || ` - it knows ${about ?? known.join(', ')}`}`)
  }, wrong, fixed)
  return { step, used }
}

/**
 * A formula written as text, as a function: `expression('a * sin(x) + z^2', ['x', 'z'])` is called
 * with x, then z, then an object of its parameters - `f(1, 2, { a: 3 })`. Any name in the text that
 * isn't one of `args`, a constant (pi, tau, e, inf) or a function is a parameter, listed in
 * `f.params` in the order they come in the text.
 *
 * It knows + - * / %, ^ (or **) for powers, 2x for 2 * x, comparisons (1 or 0), and / or / not,
 * `test ? a : b`, and sin cos tan asin acos atan atan2 sinh cosh tanh exp log (natural; ln the same)
 * log10 log2 sqrt cbrt pow abs sign floor ceil round trunc fract mod min max hypot clamp mix step
 * smoothstep if. Nothing else: the text is read, never run as code, so it is safe from any source.
 * A mistake fails with where it is and what to write.
 * @param {string} source
 * @param {string[]} [args] the names of its arguments, in the order it is called with them (default ['x'])
 * @returns {Expression}
 */
export function expression(source, args = ['x']) {
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string' || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(a))) {
    fail('expression()', `its second argument is the names of the formula's arguments, such as ['x', 'z'], got ${describe(args)}`)
  }
  // a first pass to find the names that are none of the arguments: they are its parameters
  /** @type {string[]} */
  const params = []
  if (typeof source === 'string' && source.length <= MAX_LENGTH && source.trim()) {
    const tree = TREES.get(source) ?? parse(source, 'expression()')
    /** @param {Tree} t */
    const walk = (t) => {
      if (t.type === 'name') {
        if (!args.includes(t.name) && !Object.hasOwn(CONSTANTS, t.name) && !Object.hasOwn(HINTS, t.name) && !Object.hasOwn(FUNCTIONS, t.name) && !params.includes(t.name)) params.push(t.name)
      } else if (t.type === 'call') t.args.forEach(walk)
      else if (t.type === 'unary') walk(t.arg)
      else if (t.type === 'binary') { walk(t.left); walk(t.right) } else if (t.type === 'if') { walk(t.test); walk(t.then); walk(t.otherwise) }
    }
    walk(tree)
  }
  const { step } = formula(source, [...args, ...params], 'expression()')
  const n = args.length, env = new Float64Array(n + params.length)
  const f = /** @type {Expression} */ ((...values) => {
    for (let i = 0; i < n; i++) env[i] = values[i]
    if (params.length) {
      const given = values[n]
      for (let i = 0; i < params.length; i++) {
        const v = given?.[params[i]]
        if (typeof v !== 'number') fail('expression()', `formula "${source}" needs a number for '${params[i]}' - call it with { ${params[i]}: 1 } after its ${n} argument${n === 1 ? '' : 's'}, got ${describe(v)}`)
        env[n + i] = v
      }
    }
    return step(env)
  })
  f.params = params
  f.source = source
  return f
}
