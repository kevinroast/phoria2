import { checkNumber, checkOneOf, checkOptions, describe, fail } from '../validate.js'

/**
 * Raw pixels, RGBA, top row first: bytes for ordinary images, floats for HDR (linear radiance).
 * @typedef {{ data: Uint8Array | Float32Array, width: number, height: number }} DataImage
 */
/**
 * A GPU-compressed image, as a KTX2 file transcodes to: each mip level's blocks, largest first, in a
 * format the GPU draws from directly - no mipmaps made for it, and no flip.
 * @typedef {{ compressed: 'astc' | 'bc7' | 'bc3' | 'bc1' | 'etc2' | 'etc2-rgb', width: number, height: number, levels: Uint8Array[] }} CompressedImage
 */
/** @typedef {HTMLImageElement | HTMLCanvasElement | HTMLVideoElement | ImageBitmap | OffscreenCanvas | DataImage | CompressedImage} TextureImage */

/**
 * @typedef {object} TextureOptions
 * @property {TextureImage} [image] the pixels; omit and give a url to load them
 * @property {string} [url] image to load (starts loading immediately in a browser); a .hdr file loads as
 *   linear HDR radiance, for scene.environment; a .ktx2 file (Basis Universal) is transcoded to a format
 *   the GPU draws compressed, its transcoder fetched the first time (see useDecoders); a video (.mp4, .webm, .ogv, .mov, .m4v) plays muted and on a
 *   loop, and texture.image is its <video> to pause, seek or unmute
 * @property {'srgb' | 'linear'} [colorSpace] 'srgb' for colour maps (default), 'linear' for data
 *   maps such as normal and roughness maps
 * @property {Wrap | [Wrap, Wrap]} [wrap] (default 'repeat'); [u, v] for each direction its own -
 *   ['repeat', 'clamp'] repeats across and stops at the top and bottom
 * @property {number[]} [repeat] [u, v] (default [1, 1])
 * @property {number[]} [offset] [u, v] (default [0, 0])
 * @property {number} [rotation] turns the image on the surface, in radians, about `center` (default 0)
 * @property {number[]} [center] [u, v] the point rotation turns about, in repeated UVs (default [0, 0], the
 *   corner, as glTF has it; [0.5, 0.5] for the middle of an unrepeated image)
 * @property {0 | 1} [uvSet] which UV set to read: 0 the first, 1 the second (Geometry uvs2) - baked occlusion
 *   and light maps usually come on the second (default 0)
 * @property {'linear' | 'nearest'} [filter] (default 'linear')
 * @property {boolean} [mipmaps] (default true; false for a video, which would make them every frame)
 * @property {number} [anisotropy] samples along a surface seen at a glancing angle - floors and roads
 *   stay sharp into the distance. Up to what the GPU allows; 1 is off (default 8)
 * @property {boolean} [flipY] flip on upload; false for glTF-style UVs (default false)
 */

/** How a map carries on past its edges. @typedef {'repeat' | 'clamp' | 'mirror'} Wrap */
const WRAPS = ['repeat', 'clamp', 'mirror']

const OPTIONS = ['image', 'url', 'colorSpace', 'wrap', 'repeat', 'offset', 'rotation', 'center', 'uvSet', 'filter', 'mipmaps', 'anisotropy', 'flipY']
const DEFAULTS = { colorSpace: 'srgb', wrap: 'repeat', repeat: [1, 1], offset: [0, 0], rotation: 0, center: [0, 0], uvSet: 0, filter: 'linear',
  mipmaps: true, anisotropy: 8, flipY: false }

const HINTS = {
  src: "use 'url' for the image address",
  encoding: "use colorSpace: 'srgb' | 'linear'",
  wrapS: "use wrap: 'repeat' | 'clamp' | 'mirror' for both directions, or [u, v] for each",
  wrapT: "use wrap: 'repeat' | 'clamp' | 'mirror' for both directions, or [u, v] for each",
  maxAnisotropy: "use 'anisotropy' - samples along glancing angles, 1 for off",
  channel: "use 'uvSet' - 0 for the first UV set, 1 for the second",
  texCoord: "use 'uvSet' - 0 for the first UV set, 1 for the second",
  scale: "use 'repeat' - [u, v] times across",
}

/**
 * Part of an image, in its pixels from the top left, as needsUpdate() takes it.
 * @typedef {{ x: number, y: number, width: number, height: number }} TextureRegion
 */

// how many updates a texture remembers the region of, for a renderer catching up on several - a
// frame of paint can make a hundred or so
const CHANGES_KEPT = 256

/**
 * An image for a material map. A video's frames upload by themselves as it plays; after drawing on
 * a canvas, call `needsUpdate()` - with the rectangle drawn in, to send only that.
 */
export class Texture {
  /** The options it takes, and hints for names people reach for instead. */
  static OPTIONS = OPTIONS
  static HINTS = HINTS
  /** @type {TextureImage | null} */
  #image = null
  /** @type {string | null} */
  url = null
  /** @type {'srgb' | 'linear'} */
  #colorSpace = 'srgb'
  /** set by the app, rather than left to its default - a material's data slot leaves it alone then */
  #colorSpaceSet = false
  /** One for both directions, or [u, v]. Call needsUpdate() after changing it. @type {Wrap | [Wrap, Wrap]} */
  wrap = 'repeat'
  repeat = [1, 1]
  offset = [0, 0]
  /** Turns the image on the surface, in radians, about `center`. */
  rotation = 0
  /** [u, v] the point rotation turns about, in repeated UVs. */
  center = [0, 0]
  /** Which UV set it reads: 0 the first, 1 the second (Geometry uvs2). @type {0 | 1} */
  uvSet = 0
  /** @type {'linear' | 'nearest'} */
  filter = 'linear'
  mipmaps = true
  /** Samples along glancing angles, up to the GPU's limit; 1 is off. Call needsUpdate() after changing it. */
  anisotropy = 8
  flipY = false
  /** @internal Bumped by needsUpdate() so renderers re-upload. */
  version = 0
  /** What each recent update changed - its region, or null for all of it. @type {{ version: number, region: TextureRegion | null }[]} */
  #changes = []
  /** Resolves when the image is available (immediately when one was given). @type {Promise<Texture>} */
  ready

  /** @type {Set<() => void>} */
  #onDispose = new Set()
  /** Stops following a video's frames, while one is followed. @type {(() => void) | null} */
  #unfollow = null

  /** @param {TextureOptions | string} [options] options, or just a url */
  constructor(options = {}) {
    if (typeof options === 'string') options = { url: options }
    checkOptions('Texture', options, OPTIONS, HINTS)
    const o = { ...DEFAULTS, ...options }
    this.#colorSpace = checkOneOf('Texture', 'colorSpace', o.colorSpace, ['srgb', 'linear'])
    this.#colorSpaceSet = options.colorSpace !== undefined
    this.wrap = wrapOption(o.wrap)
    this.filter = checkOneOf('Texture', 'filter', o.filter, ['linear', 'nearest'])
    this.repeat = pair('repeat', o.repeat)
    this.offset = pair('offset', o.offset)
    this.rotation = checkNumber('Texture', 'rotation', o.rotation)
    this.center = pair('center', o.center)
    if (o.uvSet !== 0 && o.uvSet !== 1) fail('Texture', `'uvSet' is 0 (the first UV set) or 1 (the second), got ${describe(o.uvSet)}`)
    this.uvSet = o.uvSet
    // a video would make mipmaps every frame: off unless asked for
    this.mipmaps = options.mipmaps !== undefined ? !!options.mipmaps : !(isVideo(o.image) || (!o.image && VIDEO.test(o.url ?? '')))
    this.anisotropy = checkNumber('Texture', 'anisotropy', o.anisotropy)
    if (!(this.anisotropy >= 1)) fail('Texture', `'anisotropy' is how many samples along a glancing angle - 1 (off) or more, got ${this.anisotropy}`)
    this.flipY = !!o.flipY
    this.url = o.url ?? null

    if (o.image) {
      this.image = o.image
      this.ready = isVideo(o.image) ? loaded(/** @type {HTMLVideoElement} */ (o.image)).then(() => this) : Promise.resolve(this)
      this.ready.catch(() => {})
    } else if (this.url) {
      this.ready = this.#load(this.url)
      // a failed load is reported by whoever awaits `ready`; don't also raise an unhandled rejection
      this.ready.catch(() => {})
    } else {
      fail('Texture', "needs an 'image' or a 'url'")
    }
  }

  /**
   * The pixels: null until loaded. A <video>'s frames upload by themselves while it plays.
   * @returns {TextureImage | null}
   */
  get image() { return this.#image }
  /** @param {TextureImage | null} v */
  set image(v) {
    this.#unfollow?.()
    this.#image = v
    this.needsUpdate()
    this.#unfollow = isVideo(v) ? this.#follow(/** @type {HTMLVideoElement} */ (v)) : null
  }

  // Each new frame of a playing video marks the texture changed, so views redraw with it: the
  // browser's own per-frame callback where there is one, otherwise a check every animation frame
  // while it plays. Returns what stops it - called when the image is set again (even to the same
  // video) and on dispose(), so the video lets go of the texture and no second chain runs.
  /**
   * @param {HTMLVideoElement} video
   * @returns {() => void}
   */
  #follow(video) {
    let live = true
    if (typeof video.requestVideoFrameCallback === 'function') {
      /** @type {number} */
      let pending
      const frame = () => {
        if (!live) return
        this.needsUpdate()
        pending = video.requestVideoFrameCallback(frame)
      }
      pending = video.requestVideoFrameCallback(frame)
      return () => {
        live = false
        video.cancelVideoFrameCallback?.(pending)
      }
    }
    const listening = new AbortController()
    let last = -1, running = false
    const tick = () => {
      if (!live || video.paused || video.ended) {
        running = false
        return
      }
      if (video.currentTime !== last) {
        last = video.currentTime
        this.needsUpdate()
      }
      requestAnimationFrame(tick)
    }
    const start = () => {
      if (running || !live) return
      running = true
      requestAnimationFrame(tick)
    }
    video.addEventListener('play', start, { signal: listening.signal })
    // a seek while paused shows a new frame too
    video.addEventListener('seeked', () => this.needsUpdate(), { signal: listening.signal })
    if (!video.paused) start()
    return () => {
      live = false
      listening.abort()
    }
  }

  /** 'srgb' for colour (decoded to linear by the GPU), 'linear' for data such as normals and roughness. Call needsUpdate() after changing it. @returns {'srgb' | 'linear'} */
  get colorSpace() { return this.#colorSpace }
  set colorSpace(v) {
    this.#colorSpace = checkOneOf('Texture', 'colorSpace', v, ['srgb', 'linear'])
    this.#colorSpaceSet = true
  }

  /** @internal Whether the app chose the colour space, rather than leaving the default. @returns {boolean} */
  get colorSpaceSet() { return this.#colorSpaceSet }

  /**
   * Upload the image again, after drawing on it (a canvas) or changing its pixels. Give the
   * rectangle that changed - in the image's pixels, from its top left - and only that is sent: for a
   * big canvas drawn on a little at a time, far less to send each frame.
   *
   *     ctx.fillRect(x, y, 20, 20)
   *     texture.needsUpdate({ x, y, width: 20, height: 20 })
   * @param {TextureRegion} [region]
   * @returns {this}
   */
  needsUpdate(region) {
    /** @type {TextureRegion | null} */
    let changed = null
    if (region !== undefined) {
      const { x, y, width, height } = region ?? /** @type {any} */ ({})
      if (![x, y, width, height].every((v) => typeof v === 'number' && Number.isFinite(v)) || width < 0 || height < 0) {
        fail('Texture', `needsUpdate() takes the region changed, { x, y, width, height } in the image's pixels, got ${describe(region)}`)
      }
      // whole pixels, covering every one the region touches
      const x0 = Math.floor(x), y0 = Math.floor(y)
      changed = { x: x0, y: y0, width: Math.ceil(x + width) - x0, height: Math.ceil(y + height) - y0 }
    }
    this.version++
    this.#changes.push({ version: this.version, region: changed })
    if (this.#changes.length > CHANGES_KEPT) this.#changes.shift()
    return this
  }

  /**
   * @internal What changed since a version a renderer uploaded: each update's region since, or null
   * when that's all of it - an update without a region, or one too long ago to know.
   * @param {number} version
   * @returns {TextureRegion[] | null}
   */
  changedSince(version) {
    const first = this.#changes[0]
    if (!first || first.version > version + 1) return null
    /** @type {TextureRegion[]} */
    const regions = []
    for (const { version: v, region } of this.#changes) {
      if (v <= version) continue
      if (!region) return null
      regions.push(region)
    }
    return regions.length ? regions : null
  }

  /** Release the GPU copy, and stop following a video's frames (setting image again starts again). @returns {void} */
  dispose() {
    this.#unfollow?.()
    this.#unfollow = null
    for (const fn of this.#onDispose) fn()
  }

  /** @internal For renderers. Returns an unsubscribe function. @param {() => void} fn */
  onDispose(fn) {
    this.#onDispose.add(fn)
    return () => this.#onDispose.delete(fn)
  }

  /** A description (url plus options that differ from the defaults), or null for an in-memory image. */
  toJSON() {
    if (!this.url) return null
    /** @type {Record<string, unknown>} */
    const json = { url: this.url }
    for (const [key, value] of Object.entries(DEFAULTS)) {
      const current = this[/** @type {keyof typeof DEFAULTS} */ (key)]
      if (JSON.stringify(current) !== JSON.stringify(value)) json[key] = current
    }
    return json
  }

  /** HDR radiance rather than display colours - floats, tone mapped when drawn. @returns {boolean} */
  get isHDR() {
    return !!this.image && 'data' in this.image && this.image.data instanceof Float32Array
  }

  /** @param {string} url @returns {Promise<Texture>} */
  async #load(url) {
    if (VIDEO.test(url)) {
      if (typeof document === 'undefined') throw new Error(`Texture: can't load '${url}' - no video support in this environment`)
      const video = document.createElement('video')
      // muted, so browsers let it play by itself; inline, so phones don't take it full screen
      Object.assign(video, { crossOrigin: 'anonymous', muted: true, loop: true, playsInline: true, autoplay: true, src: url })
      try {
        await loaded(video)
      } catch {
        throw new Error(`Texture: failed to load '${url}'`)
      }
      // a browser that won't autoplay leaves it paused on its first frame: video.play() on a click starts it
      video.play()?.catch(() => {})
      this.image = video
      return this
    }
    if (/\.ktx2($|[?#])/i.test(url)) {
      const [{ transcodeKTX2 }, response] = await Promise.all([import('../ktx2.js'), fetch(url)])
      if (!response.ok) throw new Error(`Texture: failed to load '${url}' (${response.status})`)
      try {
        this.image = await transcodeKTX2(await response.arrayBuffer())
      } catch (e) {
        throw new Error(`Texture: couldn't transcode '${url}' - ${/** @type {Error} */ (e).message}`, { cause: e })
      }
      return this
    }
    if (/\.hdr($|[?#])/i.test(url)) {
      const [{ parseHDR }, response] = await Promise.all([import('../hdr.js'), fetch(url)])
      if (!response.ok) throw new Error(`Texture: failed to load '${url}' (${response.status})`)
      this.image = parseHDR(await response.arrayBuffer())
      this.colorSpace = 'linear'
      return this
    }
    if (typeof Image === 'undefined') {
      throw new Error(`Texture: can't load '${url}' - no Image support in this environment`)
    }
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = url
    try {
      await img.decode()
    } catch {
      throw new Error(`Texture: failed to load '${url}'`)
    }
    this.image = img
    return this
  }
}

const VIDEO = /\.(mp4|webm|ogv|mov|m4v)($|[?#])/i

/** @internal A <video>, whose frames change as it plays. @param {unknown} image @returns {boolean} */
export function isVideo(image) {
  return typeof HTMLVideoElement !== 'undefined' && image instanceof HTMLVideoElement
}

/** Resolves once a video has a frame to show. @param {HTMLVideoElement} video @returns {Promise<void>} */
function loaded(video) {
  if (video.readyState >= 2) return Promise.resolve()
  return new Promise((resolve, reject) => {
    video.addEventListener('loadeddata', () => resolve(), { once: true })
    video.addEventListener('error', () => reject(new Error('Texture: the video failed to load')), { once: true })
  })
}

/**
 * Load an image as a texture; resolves once it has decoded.
 * @param {string} url
 * @param {Omit<TextureOptions, 'url' | 'image'>} [options]
 * @returns {Promise<Texture>}
 */
export function loadTexture(url, options = {}) {
  return new Texture({ ...options, url }).ready
}

/**
 * A texture's wrap as [u, v].
 * @param {{ wrap: Wrap | [Wrap, Wrap] }} texture @returns {[Wrap, Wrap]}
 */
export const wrapsOf = (texture) => (typeof texture.wrap === 'string' ? [texture.wrap, texture.wrap] : texture.wrap)

/** The wrap option: one for both, or [u, v] - one when they're the same. @param {unknown} v @returns {Wrap | [Wrap, Wrap]} */
function wrapOption(v) {
  if (!Array.isArray(v)) return /** @type {Wrap} */ (checkOneOf('Texture', 'wrap', v, WRAPS))
  if (v.length !== 2) fail('Texture', `'wrap' is 'repeat', 'clamp' or 'mirror', or [u, v] of them, got ${describe(v)}`)
  const u = /** @type {Wrap} */ (checkOneOf('Texture', 'wrap', v[0], WRAPS)), w = /** @type {Wrap} */ (checkOneOf('Texture', 'wrap', v[1], WRAPS))
  return u === w ? u : [u, w]
}

/** @param {string} name @param {unknown} v @returns {number[]} */
function pair(name, v) {
  if (!Array.isArray(v) || v.length !== 2 || v.some((n) => typeof n !== 'number')) {
    fail('Texture', `'${name}' must be [u, v], got ${describe(v)}`)
  }
  return [v[0], v[1]]
}
