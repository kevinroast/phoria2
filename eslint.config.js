import js from '@eslint/js'
import globals from 'globals'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // eval/runs and eval/full/results hold pages written by agents under test - theirs, not ours
  // src/gltf/meshopt-decoder.js is meshoptimizer's decoder, vendored as is
  // perf/results is what npm run perf builds and saves, and scratch scripts - not in git
  globalIgnores(['dist', 'dist-demos', 'eval/runs', 'eval/full/results', 'perf/results', 'src/gltf/meshopt-decoder.js']),
  {
    files: ['**/*.js'],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    files: ['vite.config.js'],
    languageOptions: { globals: globals.node },
  },
  {
    // build and measurement scripts run in Node
    files: ['scripts/**/*.mjs', 'perf/**/*.mjs', 'eval/**/*.mjs', 'claude-plugin/**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
])
