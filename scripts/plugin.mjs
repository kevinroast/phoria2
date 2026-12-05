// npm run plugin: copy the reference and the JSON schemas into the Claude Code plugin, and give the
// plugin the package's version. An installed plugin can't read outside its own folder, so it carries
// copies; test/claude-plugin.test.js fails when they fall behind. `npm version` runs this too (the
// "version" script), so a release commits the plugin at the version it publishes - Claude Code updates
// an installed plugin only when its version changes.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..'), refs = resolve(root, 'claude-plugin/skills/phoria2/references')
copyFileSync(resolve(root, 'llms-full.txt'), resolve(refs, 'llms-full.txt'))
copyFileSync(resolve(root, 'schema/chart.schema.json'), resolve(refs, 'chart.schema.json'))
copyFileSync(resolve(root, 'schema/scene.schema.json'), resolve(refs, 'scene.schema.json'))
// the version after the name, where the manifest reference puts it
const manifest = resolve(root, 'claude-plugin/.claude-plugin/plugin.json')
const { version } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const { name, version: was, ...rest } = JSON.parse(readFileSync(manifest, 'utf8'))
writeFileSync(manifest, `${JSON.stringify({ name, version, ...rest }, null, 2)}\n`)
console.log(`claude-plugin references updated${was === version ? '' : `, version ${version}`}`)
