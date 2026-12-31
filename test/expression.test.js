import { describe, expect, it } from 'vitest'
import { expression } from '../src/charts/index.js'
import { sampleFunction } from '../src/charts/functions.js'
import { chart } from '../src/charts/index.js'
import { normalise } from '../src/charts/spec.js'
import { create } from '../src/index.js'

/** @param {string} source @param {Record<string, number>} [values] */
const value = (source, values = {}) => expression(source, Object.keys(values))(...Object.values(values))

describe('expression()', () => {
  it('does arithmetic in the order maths does', () => {
    expect(value('1 + 2 * 3')).toBe(7)
    expect(value('(1 + 2) * 3')).toBe(9)
    expect(value('10 - 4 - 3')).toBe(3)
    expect(value('2 ^ 3 ^ 2')).toBe(512)
    expect(value('-2 ^ 2')).toBe(-4)
    expect(value('2 ^ -1')).toBe(0.5)
    expect(value('2 ** 3')).toBe(8)
    expect(value('7 % 4')).toBe(3)
    expect(value('1.5e2 + .5')).toBe(150.5)
    expect(value('--3')).toBe(3)
  })

  it('multiplies a number against a name or a bracket', () => {
    expect(value('2x', { x: 4 })).toBe(8)
    expect(value('2x^2', { x: 3 })).toBe(18)
    expect(value('3(x + 1)', { x: 1 })).toBe(6)
    expect(value('2pi')).toBeCloseTo(2 * Math.PI, 12)
    expect(value('2sin(x)', { x: Math.PI / 2 })).toBeCloseTo(2, 12)
    expect(value('1/2x', { x: 4 })).toBe(0.125)
    expect(value('x2', { x2: 5 })).toBe(5)
  })

  it('knows its functions and constants', () => {
    expect(value('sin(pi / 2) + cos(0)')).toBeCloseTo(2, 12)
    expect(value('tau')).toBeCloseTo(2 * Math.PI, 12)
    expect(value('log(e)')).toBeCloseTo(1, 12)
    expect(value('ln(e) + log10(1000) + log2(8)')).toBeCloseTo(7, 12)
    expect(value('sqrt(16) + cbrt(27) + abs(-2) + pow(2, 3)')).toBe(17)
    expect(value('min(3, 1, 2) + max(3, 1, 2, 9, 4)')).toBe(10)
    expect(value('hypot(3, 4) + hypot(1, 2, 2)')).toBe(8)
    expect(value('atan2(1, 1) - atan(1) + atan(1, 1)')).toBeCloseTo(Math.PI / 4, 12)
    expect(value('mod(-1, 3)')).toBe(2)
    expect(value('-1 % 3')).toBe(-1)
    expect(value('fract(2.25) + floor(2.7) + ceil(2.1) + round(2.5) + trunc(-2.7) + sign(-3)')).toBe(5.25)
    expect(value('clamp(5, 0, 1) + mix(10, 20, 0.5) + step(1, 2) + smoothstep(0, 1, 0.5)')).toBe(17.5)
  })

  it('compares and chooses, 1 for true and 0 for false', () => {
    expect(value('2 > 1')).toBe(1)
    expect(value('2 <= 1')).toBe(0)
    expect(value('1 == 1 and 2 != 2')).toBe(0)
    expect(value('0 || 3')).toBe(1)
    expect(value('not 0')).toBe(1)
    expect(value('!5')).toBe(0)
    expect(value('x > 0 ? x : -x', { x: -3 })).toBe(3)
    expect(value('x > 0 ? 1 : x < 0 ? -1 : 0', { x: 0 })).toBe(0)
    expect(value('if(x > 1, 10, 20)', { x: 2 })).toBe(10)
    // only the side taken is worked out
    expect(value('x == 0 ? 0 : 1 / x', { x: 0 })).toBe(0)
  })

  it('takes its arguments in order, then its parameters by name', () => {
    const f = expression('a * sin(x) + z ^ 2 + b', ['x', 'z'])
    expect(f.params).toEqual(['a', 'b'])
    expect(f.source).toBe('a * sin(x) + z ^ 2 + b')
    expect(f(Math.PI / 2, 2, { a: 3, b: 1 })).toBeCloseTo(8, 12)
    expect(f(0, 1, { a: 3, b: 5 })).toBe(6)
    expect(expression('x * 2')(4)).toBe(8)
    expect(() => f(0, 0, { a: 1 })).toThrow(/needs a number for 'b' - call it with \{ b: 1 \} after its 2 arguments/)
    expect(() => f(0, 0)).toThrow(/needs a number for 'a'/)
  })

  it("lets an argument or a parameter hide a constant of its name", () => {
    expect(expression('e * 2', ['e'])(5)).toBe(10)
    expect(expression('e').params).toEqual([])
  })

  it('says where a mistake is, and what to write', () => {
    expect(() => expression('sin(x')).toThrow(/expression\(\): formula "sin\(x" at 6 \(the end\): expected '\)' to close sin\(/)
    expect(() => expression('1 +')).toThrow(/at 4 \(the end\): it stops where a value was expected/)
    expect(() => expression('1 + * 2')).toThrow(/at 5: '\*' where a value was expected/)
    expect(() => expression('sine(x)')).toThrow(/'sine' isn't a function it knows.*sin/)
    expect(() => expression('Math.sin(x)')).toThrow(/at 5: '\.' isn't part of a formula - names have no dots: write sin\(x\), not Math\.sin\(x\)/)
    expect(() => expression('arctan(x)')).toThrow(/write atan/)
    expect(() => expression('x = 2')).toThrow(/a formula is a value, not an assignment/)
    expect(() => expression('|x|')).toThrow(/write abs\(x\)/)
    expect(() => expression('sin(1, 2)')).toThrow(/at 1: sin\(\) takes 1 value, got 2/)
    expect(() => expression('clamp(x)')).toThrow(/clamp\(\) takes 3 values, got 1/)
    expect(() => expression('1, 2')).toThrow(/several values are several formulas/)
    expect(() => expression('x y')).toThrow(/at 3: 'y' where the formula should end or an operator was expected/)
    expect(() => expression('x ? 1')).toThrow(/expected ':' after the value for when it's true/)
    expect(() => expression('2 * sin')).toThrow(/'sin' isn't a name it knows - sin is a function: sin\(x\)/)
    expect(() => expression('PI * 2')).toThrow(/write pi/)
    expect(() => expression('')).toThrow(/a formula is empty/)
    expect(() => expression(/** @type {any} */ (5))).toThrow(/a formula is a string/)
    expect(() => expression('x', /** @type {any} */ ('x'))).toThrow(/the names of the formula's arguments/)
  })

  it('is only ever sums: nothing of the page can be reached or run', () => {
    // names are values looked up by the caller, never the page's own
    for (const source of ['window', 'globalThis', 'constructor', '__proto__', 'toString', 'process']) {
      const f = expression(source)
      expect(f.params).toEqual([source])
      expect(f(0, { [source]: 7 })).toBe(7)
    }
    // and only the listed functions can be called - not what every object has
    for (const source of ['constructor(1)', 'toString(1)', 'eval(1)', 'Function(1)', 'hasOwnProperty(1)', 'fetch(1)']) {
      expect(() => expression(source)).toThrow(/isn't a function it knows/)
    }
    for (const source of ['x.constructor', 'x["a"]', 'x`a`', '"a"', 'x; y', 'x => x', '{}', 'new x', 'a\\u0041']) {
      expect(() => expression(source)).toThrow(/expression\(\)/)
    }
  })

  it('stops at text too long or too deep', () => {
    expect(() => expression('1+'.repeat(1500) + '1')).toThrow(/at most 2000 characters/)
    expect(() => expression('('.repeat(100) + '1' + ')'.repeat(100))).toThrow(/nested more than 64 deep/)
    expect(value('('.repeat(20) + '1' + ')'.repeat(20))).toBe(1)
  })
})

describe('a chart of a function given as text', () => {
  /** @param {Record<string, any>} a @param {Record<string, any>} b */
  const same = (a, b) => {
    const text = sampleFunction(a), code = sampleFunction(b)
    expect(text.input.data.length).toBe(code.input.data.length)
    expect(text.input.data).toEqual(code.input.data)
    if (code.normals) expect([...(text.normals ?? [])]).toEqual([...code.normals])
    expect(text.grid).toEqual(code.grid)
  }
  const { sin, cos, PI } = Math

  it('samples the same rows as the function it stands for', () => {
    same({ mark: 'surface', fn: 'sin(a * x) * cos(z)', x: [-3, 3], z: [-3, 3], samples: 8, params: { a: 2 } },
      { mark: 'surface', fn: (/** @type {number} */ x, /** @type {number} */ z, /** @type {any} */ { a }) => sin(a * x) * cos(z), x: [-3, 3], z: [-3, 3], samples: 8, params: { a: 2 } })
    same({ mark: 'surface', fn: ['cos(u) * sin(v)', 'cos(v)', 'sin(u) * sin(v)'], u: [0, '2 * pi'], v: [0, 'pi'], samples: 6 },
      { mark: 'surface', fn: (/** @type {number} */ u, /** @type {number} */ v) => [cos(u) * sin(v), cos(v), sin(u) * sin(v)], u: [0, 2 * PI], v: [0, PI], samples: 6 })
    same({ mark: 'curve', fn: ['cos(t)', 't / 4', 'sin(t)'], t: [0, '12pi'], samples: 20 },
      { mark: 'curve', fn: (/** @type {number} */ t) => [cos(t), t / 4, sin(t)], t: [0, 12 * PI], samples: 20 })
    same({ mark: 'vector', fn: ['-z', '0', 'x'], x: [-2, 2], z: [-2, 2], samples: 4 },
      { mark: 'vector', fn: (/** @type {number} */ x, /** @type {number} */ _y, /** @type {number} */ z) => [-z, 0, x], x: [-2, 2], z: [-2, 2], samples: 4 })
    same({ mark: 'area', fn: ['sqrt(x)', 'x^2'], x: [0, 1], samples: 9 },
      { mark: 'area', fn: (/** @type {number} */ x) => [Math.sqrt(x), x * x], x: [0, 1], samples: 9 })
    same({ mark: 'bar', fn: 'x^2', x: [0, 2], samples: 8, rule: 'left' },
      { mark: 'bar', fn: (/** @type {number} */ x) => x * x, x: [0, 2], samples: 8, rule: 'left' })
    same({ mark: 'surface', fn: { y: 'hypot(x, z)', phase: 'atan2(z, x)' }, x: [-2, 2], z: [-2, 2], samples: 5 },
      { mark: 'surface', fn: (/** @type {number} */ x, /** @type {number} */ z) => ({ y: Math.sqrt(x * x + z * z), phase: Math.atan2(z, x) }), x: [-2, 2], z: [-2, 2], samples: 5 })
    same({ mark: 'surface', coords: 'spherical', fn: '1 + 0.2 * cos(5 * theta) * sin(phi)', samples: 6 },
      { mark: 'surface', coords: 'spherical', fn: (/** @type {number} */ theta, /** @type {number} */ phi) => 1 + 0.2 * cos(5 * theta) * sin(phi), samples: 6 })
    same({ mark: 'curve', coords: 'polar', fn: 'cos(3 * theta)', samples: 12 },
      { mark: 'curve', coords: 'polar', fn: (/** @type {number} */ theta) => cos(3 * theta), samples: 12 })
  })

  it("has the clock of time: true as t, and as 'time' where a curve's own t hides it", () => {
    same({ mark: 'surface', fn: 'sin(hypot(x, z) * 3 - t * 2)', x: [-3, 3], z: [-3, 3], samples: 5, params: { t: 0.7 } },
      { mark: 'surface', fn: (/** @type {number} */ x, /** @type {number} */ z, /** @type {any} */ { t }) => sin(Math.sqrt(x * x + z * z) * 3 - t * 2), x: [-3, 3], z: [-3, 3], samples: 5, params: { t: 0.7 } })
    same({ mark: 'curve', fn: ['cos(t + time)', 't', 'sin(t + time)'], t: [0, 6], samples: 7, params: { t: 0.7 } },
      { mark: 'curve', fn: (/** @type {number} */ t, /** @type {any} */ p) => [cos(t + p.t), t, sin(t + p.t)], t: [0, 6], samples: 7, params: { t: 0.7 } })
  })

  it('names what a formula can use, when it uses something else', () => {
    expect(() => sampleFunction({ mark: 'surface', fn: 'sin(x) * cos(y)', x: [-3, 3], z: [-3, 3] }))
      .toThrow(/chart\(\): formula "sin\(x\) \* cos\(y\)" at 14: 'y' isn't a name it knows - it knows x, z \(and no params - give others in params: \{ a: 2 \}\), the constants pi, tau and e/)
    expect(() => sampleFunction({ mark: 'surface', fn: 'amp * x', x: [-3, 3], z: [-3, 3], params: { amplitude: 2 } })).toThrow(/'amp' isn't a name it knows - did you mean 'amplitude'\?/)
    expect(() => sampleFunction({ mark: 'surface', fn: 'a * x', x: [-3, 3], z: [-3, 3], params: { a: 'two' } })).toThrow(/uses the param 'a' as a number, got/)
    expect(() => sampleFunction({ mark: 'curve', fn: ['cos(t)', 'sin(t'], t: [0, 6] })).toThrow(/formula "sin\(t" at 6 \(the end\): expected '\)'/)
    expect(() => sampleFunction({ mark: 'curve', fn: 'cos(t)', t: [0, 'tau * k'] })).toThrow(/'k' isn't a name it knows - it knows numbers and the constants pi, tau and e, in t's range/)
    // a param nobody reads needn't be a number
    expect(sampleFunction({ mark: 'bar', fn: 'x', x: [0, 1], params: { label: 'a' } }).input.data.length).toBeGreaterThan(0)
    // and what isn't text or a function still says what fn is
    expect(() => sampleFunction({ mark: 'surface', fn: 5, x: [-3, 3], z: [-3, 3] })).toThrow(/'fn' is a function to plot.*or its formula as text/)
    expect(() => sampleFunction({ mark: 'surface', fn: ['x', 2], x: [-3, 3], z: [-3, 3] })).toThrow(/'fn' is a function to plot/)
    expect(() => sampleFunction({ mark: 'point', fn: 'x', x: [0, 1] })).toThrow(/'fn' is plotted as mark:/)
  })

  it('is a chart from JSON alone, and writes itself back out as it came', () => {
    const spec = { mark: 'surface', fn: 'sin(a * x) * cos(z)', x: [-3, '3'], z: [0, 'pi'], samples: 6, params: { a: 2 } }
    const { rows } = normalise(JSON.parse(JSON.stringify(spec)))
    expect(rows.length).toBe(36)
    expect(rows[35]).toMatchObject({ x: 3, z: Math.PI })
    expect(rows[7].y).toBeCloseTo(Math.sin(2 * rows[7].x) * Math.cos(rows[7].z), 12)
    const made = /** @type {any} */ (create({ type: 'chart', ...JSON.parse(JSON.stringify(spec)) }))
    expect(JSON.parse(JSON.stringify(made.toJSON()))).toMatchObject({ type: 'chart', fn: 'sin(a * x) * cos(z)', z: [0, 'pi'], params: { a: 2 } })
    // a change of params, or of the formula, is a change of the chart
    const plot = chart({ mark: 'bar', fn: 'a * x', x: [0, 2], samples: 4, rule: 'right', params: { a: 1 } })
    plot.update({ params: { a: 2 } })
    plot.update({ fn: 'x^2' })
    expect(plot.toJSON()).toMatchObject({ fn: 'x^2', params: { a: 2 } })
    expect(() => plot.update({ fn: 'x^' })).toThrow(/formula "x\^" at 3 \(the end\)/)
  })
})

describe('a formula sampled fast', () => {
  it('gives the same numbers by its quick steps as by the plain ones', async () => {
    const { formula } = await import('../src/charts/expression.js')
    const names = ['x', 'y', 'a']
    const cases = ['x^2', 'x^3', 'x^4', 'x^2.5', '(x + y)^2', '(x - y)^3', 'x + 2', '2 + x', 'x - 2', '2 - x', 'x * 3', '3 * x', 'x / 4', '4 / x',
      'sin(x) + y', 'y + sin(x)', 'sin(x) - y', 'y - sin(x)', 'sin(x) * y', 'y * sin(x)', 'sin(x) / y', 'y / sin(x)',
      'a * sin(x) + a^2 * y', '1 / ((x - a * sin(a))^2 + y^2) - a', '-x^2', '2^x', '(x > y) + a']
    const js = [(x) => x * x, (x) => x * x * x, (x) => x * x * x * x, (x) => Math.pow(x, 2.5), (x, y) => (x + y) ** 2, (x, y) => (x - y) ** 3, (x) => x + 2, (x) => 2 + x, (x) => x - 2,
      (x) => 2 - x, (x) => x * 3, (x) => 3 * x, (x) => x / 4, (x) => 4 / x,
      (x, y) => Math.sin(x) + y, (x, y) => y + Math.sin(x), (x, y) => Math.sin(x) - y, (x, y) => y - Math.sin(x), (x, y) => Math.sin(x) * y, (x, y) => y * Math.sin(x),
      (x, y) => Math.sin(x) / y, (x, y) => y / Math.sin(x),
      (x, y, a) => a * Math.sin(x) + a * a * y, (x, y, a) => 1 / ((x - a * Math.sin(a)) ** 2 + y * y) - a, (x) => -(x * x), (x) => 2 ** x, (x, y, a) => +(x > y) + a]
    for (const [n, source] of cases.entries()) {
      // the param read each time, and fixed ahead as a chart's are: the same either way
      const free = formula(source, names, 'test').step, held = formula(source, names, 'test', undefined, (i) => (i === 2 ? 1.7 : undefined)).step
      for (const [x, y] of [[0.3, 1.9], [-2.5, 0.4], [7, -3], [1.1, 1.1]]) {
        const env = Float64Array.of(x, y, 1.7), want = js[n](x, y, 1.7)
        // no value (a negative number to a fractional power) is no value both ways
        if (Number.isNaN(want)) {
          expect([free(env), held(env)], source).toEqual([NaN, NaN])
          continue
        }
        expect(free(env), source).toBeCloseTo(want, 10)
        expect(held(env), source).toBeCloseTo(want, 10)
      }
    }
  })

  it('reads a fixed param once: a later change to the array is not seen, and one not fixed still is', async () => {
    const { formula } = await import('../src/charts/expression.js')
    const { step } = formula('a * x + b', ['x', 'a', 'b'], 'test', undefined, (i) => (i === 1 ? 3 : undefined))
    const env = Float64Array.of(2, 100, 5)
    expect(step(env)).toBe(11)
    env[2] = 6
    expect(step(env)).toBe(12)
  })
})
