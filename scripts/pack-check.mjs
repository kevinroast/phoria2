// Release check: the package as npm would ship it. Packs it (npm pack), installs the tarball into an
// empty folder, and uses it from there as a user would - by name, through package.json's exports.
// The tests and demos run on the source, and check-dist reads the built files where they lie: neither
// sees a file left out of the tarball, an export pointing at nothing, or a name the source exports
// and the build doesn't.
//
//   npm run pack-check        (builds first; node scripts/pack-check.mjs alone uses dist as it is)
//
// Run before a release (RELEASING.md), and by the publish workflow before anything is uploaded. Not
// part of npm test: it builds, packs and installs, half a minute.
import { execSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const work = mkdtempSync(join(tmpdir(), 'phoria2-pack-'))
/** @type {string[]} */
const problems = []
/** @param {string} command @param {string} cwd */
const run = (command, cwd) => execSync(command, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

try {
  // 1. pack, and install the tarball where nothing else is. --ignore-scripts on both: packing mustn't
  // rebuild, and a package that needed an install script would be a finding in itself
  const [{ filename, files }] = JSON.parse(run(`npm pack --json --ignore-scripts --pack-destination "${work}"`, root))
  writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'pack-check', private: true, type: 'module' }))
  run(`npm install "${join(work, filename)}" --ignore-scripts --no-audit --no-fund --loglevel=error`, work)
  const installed = join(work, 'node_modules', pkg.name)
  console.log(`pack-check: ${filename} - ${files.length} files, installed`)

  // 2. every file the exports name is in the package, the types beside the code
  for (const [entry, target] of Object.entries(pkg.exports)) {
    for (const file of typeof target === 'string' ? [target] : Object.values(target)) {
      if (!existsSync(join(installed, file))) problems.push(`exports["${entry}"] names ${file}, which isn't in the package`)
    }
  }
  for (const file of ['llms.txt', 'llms-full.txt', 'README.md', 'LICENSE']) if (!existsSync(join(installed, file))) problems.push(`${file} isn't in the package`)

  // 3. each entry, as the source exports it: imported here for its names...
  /** @type {Record<string, string[]>} */
  const expected = {}
  for (const [entry, target] of Object.entries(pkg.exports)) {
    if (typeof target === 'string') continue
    const source = join(root, 'src', entry === '.' ? '' : entry, 'index.js')
    expected[entry === '.' ? pkg.name : `${pkg.name}/${entry.slice(2)}`] = Object.keys(await import(pathToFileURL(source).href)).sort()
  }
  // ...and the rest in a process of its own, in the folder it was installed into: there the package's
  // name finds the tarball's copy, and nothing of this repo's is in reach
  writeFileSync(join(work, 'use.mjs'), `
const expected = ${JSON.stringify(expected)}
const problems = []
const isClass = (v) => typeof v === 'function' && /^class\\b/.test(Function.prototype.toString.call(v))
for (const [name, names] of Object.entries(expected)) {
  let module
  try { module = await import(name) } catch (e) { problems.push(name + " doesn't import: " + e.message); continue }
  const missing = names.filter((n) => !(n in module)), extra = Object.keys(module).filter((n) => !names.includes(n))
  if (missing.length) problems.push(name + ' is missing ' + missing.join(', '))
  if (extra.length) problems.push(name + ' exports what the source does not: ' + extra.join(', '))
  // error messages and view.explain() name things by their class
  for (const [key, value] of Object.entries(module)) if (isClass(value) && value.name !== key) problems.push(name + ': class ' + key + ' is named ' + value.name)
}
// the schemas, as a tool would load them
for (const name of ${JSON.stringify(Object.keys(pkg.exports).filter((e) => e.endsWith('.json')).map((e) => `${pkg.name}/${e.slice(2)}`))}) {
  try { const { default: schema } = await import(name, { with: { type: 'json' } }); if (!schema.$schema && !schema.type && !schema.$defs) problems.push(name + " doesn't look like a schema") }
  catch (e) { problems.push(name + " doesn't load: " + e.message) }
}
try {
  const P = await import(${JSON.stringify(pkg.name)})
  // a scene, as far as it goes with no canvas: built, placed and written out
  const scene = new P.Scene()
  const mesh = scene.add(new P.Mesh({ geometry: P.box(1), material: { color: '#c33', roughness: 0.4 }, position: [1, 2, 3] }))
  scene.add(new P.DirectionalLight({ direction: [-1, -2, -1], castShadow: true }))
  mesh.rotateY(0.5)
  mesh.updateWorldMatrix?.()
  const json = JSON.stringify(scene.toJSON())
  if (scene.children.length !== 2 || !json.includes('"type":"mesh"')) problems.push('a scene of a mesh and a light did not build and write out: ' + json.slice(0, 120))
  // and a mistake comes back as an error that names the class and the fix
  let message = ''
  try { new P.Material({ colour: 'red' }) } catch (e) { message = e.message }
  if (!/^Material\\b/.test(message) || !message.includes("'color'")) problems.push("a misspelt option's error should name Material and 'color', got: " + (message || 'no error'))
} catch (e) { problems.push('using the package failed: ' + e.message) }
console.log(JSON.stringify(problems))
`)
  const out = run('node use.mjs', work).trim().split('\n').pop() ?? '[]'
  problems.push(...JSON.parse(out))
  if (!problems.length) console.log(`pack-check: ${Object.keys(expected).length} entry points import by name with the source's exports, classes keep their names, a scene builds, an error reads right`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
if (problems.length) {
  console.error(`pack-check: the package isn't fit to publish:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}
