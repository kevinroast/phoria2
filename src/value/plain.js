// The value classes - Vec3, Quat, Color, Mat4 - are Float32Arrays of a fixed length, made with their
// own arguments (new Vec3(x, y, z)). Four of a typed array's methods make a new array "of the same
// kind" by calling the receiver's constructor with a length or a buffer, which these constructors
// don't take: slice(), subarray(), map() and filter(). On a value they answer with a plain
// Float32Array instead.
//
// A `static get [Symbol.species]` on each class says the same in one line - and was how it was said.
// But V8 then takes a slow path every time one is made: a new Vec3 cost 70 ns to a plain subclass's
// 16, and in the frame's label pass (a Vec3 a label) took nine tenths of the time and made over a
// kilobyte of garbage each. So the four methods are given here, and the constructors left alone.

const METHODS = /** @type {const} */ (['slice', 'subarray', 'map', 'filter'])

/**
 * Make a value class's slice(), subarray(), map() and filter() answer with plain Float32Arrays:
 * each is Float32Array's own, asked of a plain view of the same numbers (subarray()'s answer still
 * shares them).
 * @param {{ prototype: Float32Array }} Class
 */
export function plainResults(Class) {
  for (const name of METHODS) {
    const method = /** @type {(...args: any[]) => any} */ (Float32Array.prototype[name])
    Object.defineProperty(Class.prototype, name, {
      /** @this {Float32Array} @param {any[]} args */
      value(...args) {
        return method.apply(new Float32Array(this.buffer, this.byteOffset, this.length), args)
      },
      writable: true,
      configurable: true,
    })
  }
}
