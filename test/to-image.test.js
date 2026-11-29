// view.toImage() at a size other than the canvas's: drawn larger or smaller (scale, width or height),
// read at that size, and the canvas put back as it was.
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { Mesh, View, box } from '../src/index.js'
import { fakePage } from './fakes.js'

const page = fakePage()
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 50))
  page.restore()
})
/** @type {View[]} */
const made = []
afterEach(() => {
  for (const v of made.splice(0)) v.dispose()
  page.frame(0)
})

/** A view of a box, pixel ratio 1, whose canvas records the size it was read at. */
const viewOf = () => {
  const canvas = /** @type {any} */ (page.canvas())
  /** @type {[number, number][]} */
  const read = []
  canvas.toBlob = (/** @type {(b: Blob) => void} */ done) => {
    read.push([canvas.width, canvas.height])
    done(new Blob(['png']))
  }
  const view = new View({ canvas, pixelRatio: 1, camera: { position: [0, 0, 5], target: [0, 0, 0] } })
  view.scene.add(new Mesh({ geometry: box(1) }))
  made.push(view)
  return { view, canvas, read }
}

describe('toImage() at another size', () => {
  it('reads the canvas at its own size by default', async () => {
    const { view, read } = viewOf()
    await view.toImage({ labels: false })
    expect(read).toEqual([[300, 150]])
  })

  it('draws scale times the size, or a width or height with the shape kept - then puts the canvas back', async () => {
    const { view, canvas, read } = viewOf()
    const styled = canvas.style.width
    await view.toImage({ scale: 2, labels: false })
    await view.toImage({ width: 600, labels: false })
    await view.toImage({ height: 75, labels: false })
    await view.toImage({ width: 900, height: 450, labels: false })
    expect(read).toEqual([[600, 300], [600, 300], [150, 75], [900, 450]])
    expect([canvas.width, canvas.height]).toEqual([300, 150])
    // its size on the page is left as it was
    expect(canvas.style.width).toBe(styled)
  })

  it('comes out exactly the width asked for at a fractional pixel ratio', async () => {
    const canvas = /** @type {any} */ (page.canvas())
    canvas.clientWidth = 333
    canvas.clientHeight = 150
    /** @type {[number, number][]} */
    const read = []
    canvas.toBlob = (/** @type {(b: Blob) => void} */ done) => {
      read.push([canvas.width, canvas.height])
      done(new Blob(['png']))
    }
    const view = new View({ canvas, pixelRatio: 1.25, camera: { position: [0, 0, 5], target: [0, 0, 0] } })
    made.push(view)
    // a 416 x 188 buffer (333 x 150 at 1.25, rounded)
    expect([canvas.width, canvas.height]).toEqual([416, 188])
    await view.toImage({ width: 1600, labels: false })
    await view.toImage({ height: 400, labels: false })
    expect(read.map(([w]) => w)[0]).toBe(1600)
    expect(read[1][1]).toBe(400)
  })

  it('makes captures asked for at once one after another, each at its size, the canvas put back after', async () => {
    const { view, canvas, read } = viewOf()
    const styled = [canvas.style.width, canvas.style.height]
    await Promise.all([view.toImage({ scale: 2, labels: false }), view.toImage({ width: 150, labels: false }), view.toImage({ labels: false })])
    expect(read).toEqual([[600, 300], [150, 75], [300, 150]])
    expect([canvas.width, canvas.height]).toEqual([300, 150])
    expect([canvas.style.width, canvas.style.height]).toEqual(styled)
    // one that fails doesn't stop the next
    const bad = view.toImage({ scale: 0 })
    await expect(bad).rejects.toThrow('scale')
    await view.toImage({ scale: 2, labels: false })
    expect(read.at(-1)).toEqual([600, 300])
  })

  it('says what it takes', async () => {
    const { view } = viewOf()
    await expect(view.toImage({ scale: 2, width: 600 })).rejects.toThrow("'scale' or a 'width' / 'height', not both")
    await expect(view.toImage({ width: 600, height: 600 })).rejects.toThrow("draws the canvas's shape (300 x 150)")
    await expect(view.toImage({ scale: 0 })).rejects.toThrow('scale')
  })
})
