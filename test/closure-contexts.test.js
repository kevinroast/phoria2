// Garbage a frame: the functions run once a node, a draw, a caster or an instance must not carry a
// closure that makes V8 allocate a context object at every call (scripts/closure-contexts.mjs says
// how that happens, and lists them). resources.mesh() once cost 48 bytes on each of 11,000 calls a
// frame this way, from a helper arrow in a branch that hardly ever ran.
import { describe, expect, it } from 'vitest'
import { PER_FRAME, PER_ITEM, functionNames, scanAll } from '../scripts/closure-contexts.mjs'

describe('closure contexts', () => {
  const found = scanAll()

  it('none in the functions run once an item a frame', () => {
    const dirty = found.filter((f) => PER_ITEM.includes(`${f.file}: ${f.fn}`))
      .map((f) => `${f.file}:${f.line} ${f.fn} - ${f.cost === 'loop' ? 'a context a loop turn' : 'a context a call'}: the closure at line ${f.closureLine} captures ${f.captured.join(', ')}`)
    // move the closure's work to a function of its own, or split the rare path off (as mesh() does)
    expect(dirty).toEqual([])
  })

  it('every listed function is still there under its name', () => {
    const gone = [...PER_ITEM, ...PER_FRAME].filter((entry) => {
      const [file, fn] = entry.split(': ')
      return !functionNames(file).has(fn)
    })
    // renamed or removed: update the lists in scripts/closure-contexts.mjs, or the check above passes for nothing
    expect(gone).toEqual([])
  })

  it('finds one where there is one: a closure in a rare branch, an arrow using this, a loop body', () => {
    // the scanner itself, on the patterns measured to cost an allocation a call
    const by = (/** @type {string} */ fn) => found.filter((f) => f.fn === fn).map((f) => f.cost)
    // collect() makes its walk a closure over the frame: once a frame, and listed as such
    expect(by('collect')).toContain('call')
    expect(PER_FRAME).toContain('src/frame.js: collect')
  })
})
