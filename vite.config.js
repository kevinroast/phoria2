import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const root = import.meta.dirname

// The package entry points: 'phoria2' (the core), 'phoria2/particles', 'phoria2/charts', 'phoria2/gltf',
// 'phoria2/motion', 'phoria2/edit', 'phoria2/element', 'phoria2/models' and 'phoria2/splat'.
// The library build emits one ES module per entry (dist/phoria2.js, dist/particles.js, ...).
const ENTRIES = {
  phoria2: 'src/index.js',
  particles: 'src/particles/index.js',
  charts: 'src/charts/index.js',
  gltf: 'src/gltf/index.js',
  motion: 'src/motion/index.js',
  edit: 'src/edit/index.js',
  element: 'src/element/index.js',
  models: 'src/models/index.js',
  splat: 'src/splat/index.js',
}

/**
 * Shaders ship as source text, which the JS minifier leaves alone: strip their comments and
 * indentation in builds (strings tagged \/* glsl *\/). Lines stay lines, for the preprocessor.
 * `//@hook` lines are kept: they are where shader hooks are spliced in, not comments.
 * @returns {import('vite').Plugin}
 */
export function minifyGlsl() {
  return {
    name: 'phoria2-minify-glsl',
    apply: 'build',
    transform(code, id) {
      if (!/[\\/]src[\\/].*\.js$/.test(id) || !code.includes('/* glsl */')) return null
      return minifyGlslSource(code)
    },
  }
}

/**
 * The plugin's transform, on a module's source (exported for the tests).
 * @param {string} code
 */
export function minifyGlslSource(code) {
  return code.replace(/\/\* glsl \*\/ `([\s\S]*?)`/g, (_, body) =>
    `/* glsl */ \`${body.split('\n').map((line) => (/^\s*\/\/@hook /.test(line) ? line : line.replace(/\/\/.*$/, '')).trim()).filter(Boolean).join('\n')}\n\``)
}

// The agent reference (llms.txt, and llms-full.txt with the whole API) lives at the package root, so
// it ships in the npm package; the demo site serves it too, from its own root.
const AGENT_DOCS = ['llms.txt', 'llms-full.txt']

/** @param {boolean} emit write them into the build @returns {import('vite').Plugin} */
function agentDocs(emit) {
  return {
    name: 'phoria2-agent-docs',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.slice(1)
        if (!name || !AGENT_DOCS.includes(name)) return next()
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end(readFileSync(resolve(root, name)))
      })
    },
    generateBundle() {
      if (emit) for (const name of AGENT_DOCS) this.emitFile({ type: 'asset', fileName: name, source: readFileSync(resolve(root, name), 'utf8') })
    },
  }
}

/**
 * The tutorial's steps run for what they do and export nothing - and the package says its modules
 * have no side effects, so a build would empty them. Keep them whole.
 * @returns {import('vite').Plugin}
 */
function tutorialSteps() {
  return {
    name: 'phoria2-tutorial-steps',
    transform(code, id) {
      if (/[\\/]demos[\\/]tutorial[\\/]steps[\\/][^?]*\.js$/.test(id)) return { code, map: null, moduleSideEffects: true }
      return null
    },
  }
}

// Default build is the library. `--mode demos` builds the demo gallery as a static site instead.
// In dev, demos import 'phoria2' and its sub-paths straight from src/.
export default defineConfig(({ mode }) => ({
  // relative base so the demo site works from any folder on a static host
  base: mode === 'demos' ? './' : '/',
  plugins: [minifyGlsl(), agentDocs(mode === 'demos'), tutorialSteps()],
  resolve: {
    alias: [
      { find: /^phoria2$/, replacement: resolve(root, ENTRIES.phoria2) },
      { find: /^phoria2\/particles$/, replacement: resolve(root, ENTRIES.particles) },
      { find: /^phoria2\/charts$/, replacement: resolve(root, ENTRIES.charts) },
      { find: /^phoria2\/gltf$/, replacement: resolve(root, ENTRIES.gltf) },
      { find: /^phoria2\/motion$/, replacement: resolve(root, ENTRIES.motion) },
      { find: /^phoria2\/edit$/, replacement: resolve(root, ENTRIES.edit) },
      { find: /^phoria2\/element$/, replacement: resolve(root, ENTRIES.element) },
      { find: /^phoria2\/models$/, replacement: resolve(root, ENTRIES.models) },
      { find: /^phoria2\/splat$/, replacement: resolve(root, ENTRIES.splat) },
    ],
  },
  build: mode === 'demos'
    ? {
        outDir: 'dist-demos',
        // the physics demo's chunk carries Rapier's WebAssembly inline (@dimforge/rapier3d-compat),
        // about 4.3 MB - loaded only on that demo's page, so its size is expected, not a warning
        chunkSizeWarningLimit: 5000,
        rollupOptions: {
          input: {
            index: resolve(root, 'index.html'),
            demo: resolve(root, 'demo.html'),
            tutorial: resolve(root, 'tutorial.html'),
            'tutorial-2': resolve(root, 'tutorial-2.html'),
            'tutorial-3': resolve(root, 'tutorial-3.html'),
            'tutorial-run': resolve(root, 'tutorial-run.html'),
          },
        },
      }
    : {
        lib: {
          entry: Object.fromEntries(Object.entries(ENTRIES).map(([name, file]) => [name, resolve(root, file)])),
          formats: ['es'],
          fileName: (format, name) => `${name}.js`,
        },
        sourcemap: true,
        copyPublicDir: false,
        rollupOptions: {
          output: {
            // everything the sub-paths share with the core goes in one predictable chunk; modules
            // loaded on demand (explain, toImage, the tooltip, keyboard use, the .hdr parser, the
            // renderer's environment and shadow passes, bloom, caustics, KTX2 transcoding, the product viewer's effects, GPU
            // picking, the GLSL parts loaded on their own - webgl/parts-*.js - GPU text (text/, webgl/text.js), Gaussian
            // splats' drawing (webgl/splat-gpu.js) and HTML labels, which
            // charts bring up front) keep chunks of their own - a new one must be named here too, or
            // it is bundled into core
            manualChunks: (id) => (/[\\/]src[\\/](?!particles|charts|gltf|motion|edit|element|models|splat[\\/]|explain|snapshot|tooltip|keyboard|debug|hdr|ktx2|irradiance|labels\.|labelLayout|text[\\/]|webgl[\\/](?:passes|picking|bloom|effects|ltc|caustics|blue-noise|parts-|text\.|splat-gpu\.))/.test(id) ? 'core' : undefined),
            chunkFileNames: '[name].js',
            // class names kept through minifying: error messages and explain() name a class by its
            // constructor's name - 'Mesh: ...', not 'Gn: ...'
            minify: { compress: { keepNames: { function: false, class: true } }, mangle: { keepNames: { function: false, class: true } } },
            // licence comments (/*! ... */) kept: vendored code's notices ship with it (src/splat/zstd.js)
            comments: { legal: true, annotation: true, jsdoc: false },
          },
        },
      },
  test: {
    include: ['test/**/*.test.js'],
    // every GLSL part registered, as if loaded (lazy-parts.test.js checks the loading)
    setupFiles: ['test/setup.js'],
    // the console notes and warnings scenes give - autoLight's, option hints - only for a failing
    // test, where they help; tests that check a warning spy on the console themselves
    silent: 'passed-only',
  },
}))
