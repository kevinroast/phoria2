// Finds functions that pay for a closure on every call. V8 keeps the variables a closure captures in
// a context object, made when the scope that declares them is entered - the whole function, or one
// turn of a loop - whether or not the closure is ever created. So a small helper arrow in a branch
// that hardly ever runs costs an allocation on every call of the function round it (measured: the
// same as an object a call; resources.mesh() made ~48 bytes on each of 11,000 calls a frame).
//
// For every function in src/ this lists the closures inside it that capture one of its own
// parameters or top-level variables, or (an arrow) its `this` - and loop bodies whose variables a
// closure captures, which pay a context a turn. It can't tell which functions are hot: read the list
// with the frame's path in mind.
//   node scripts/closure-contexts.mjs [path under src ...]     all of src by default
//   node scripts/closure-contexts.mjs --hot                    only the functions named in HOT below
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import * as espree from 'espree'
import { analyze } from 'eslint-scope'

const root = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const hotOnly = args.includes('--hot')
const paths = args.filter((a) => !a.startsWith('--'))

// The functions run once a node, a draw, a caster, an instance or a call an app makes thousands of
// times a frame. A closure context in one of these is garbage on that scale, every frame:
// test/closure-contexts.test.js keeps them free of one.
export const PER_ITEM = [
  'src/webgl/resources.js: mesh', 'src/webgl/resources.js: drawTriangles', 'src/webgl/resources.js: texture', 'src/webgl/resources.js: lines',
  'src/webgl/resources.js: sprites', 'src/webgl/resources.js: jointTexture', 'src/webgl/resources.js: morphTexture',
  'src/webgl/WebGLRenderer.js: #draw',
  'src/webgl/selection.js: materialMemo', 'src/webgl/selection.js: chooseProgram', 'src/webgl/selection.js: drawSignature',
  'src/webgl/passes.js: drawDepth',
  'src/webgl/shape.js: shapeDefines', 'src/webgl/shape.js: shapePlacement', 'src/webgl/shape.js: setShapeUniforms', 'src/webgl/shape.js: setPlacementUniforms',
  'src/webgl/shape.js: placementDefines', 'src/webgl/shape.js: glassMapDefines',
  'src/webgl/hooks.js: hookFor', 'src/webgl/hooks.js: setHookUniforms',
  'src/webgl/drawn.js: casters',
  'src/frame.js: visit', 'src/frame.js: drawItem',
  'src/watch.js: #node', 'src/watch.js: #drawable',
  'src/scene/Node.js: updateWorldTree', 'src/scene/Node.js: updateMatrix', 'src/scene/Node.js: translate', 'src/scene/Node.js: rotate',
  'src/scene/Node.js: rotateX', 'src/scene/Node.js: rotateY', 'src/scene/Node.js: rotateZ', 'src/scene/Node.js: #turn',
  'src/scene/drawables.js: setInstance', 'src/scene/drawables.js: setColor',
  'src/scene/deform.js: localBounds', 'src/scene/deform.js: deformedBounds',
  'src/material/features.js: featureMask',
]
// And those run once a frame, or once a light or a cap: a context each is nothing, but they are
// where to look when a frame's garbage is being counted. --hot lists both.
export const PER_FRAME = [
  'src/frame.js: collect', 'src/frame.js: shadowsOf', 'src/frame.js: sortDraws',
  'src/webgl/WebGLRenderer.js: #cap', 'src/material/features.js: secondUvDefines',
  'src/watch.js: changed', 'src/labels.js: update',
  'src/View.js: #tick', 'src/View.js: #render', 'src/View.js: #collect', 'src/View.js: #occlude', 'src/View.js: #updateHover', 'src/View.js: #updateControls',
]
export const HOT = [...PER_ITEM, ...PER_FRAME]

/**
 * The names of every function in a file - to check a listed one is still there under that name.
 * @param {string} file relative to the repo, as the lists have it @returns {Set<string>}
 */
export function functionNames(file) {
  const ast = espree.parse(readFileSync(join(root, file), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' })
  const names = new Set()
  const walk = (node, parent) => {
    if (!node || typeof node.type !== 'string') return
    node.parent = parent
    if (isFunction(node)) names.add(nameOf(node))
    for (const key in node) {
      if (key === 'parent') continue
      const v = node[key]
      if (Array.isArray(v)) v.forEach((c) => walk(c, node))
      else if (v && typeof v.type === 'string') walk(v, node)
    }
  }
  walk(ast, null)
  return names
}

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.js') ? [p] : []
  })
}

/** A function node's name, as code reads: a method's, a declaration's, or what it is assigned to. */
function nameOf(node) {
  if (node.id?.name) return node.id.name
  const p = node.parent
  if (!p) return '(anonymous)'
  if (p.type === 'MethodDefinition' || p.type === 'PropertyDefinition' || p.type === 'Property') {
    const k = p.key
    return k.type === 'PrivateIdentifier' ? `#${k.name}` : k.name ?? k.value ?? '(computed)'
  }
  if (p.type === 'VariableDeclarator' && p.id.type === 'Identifier') return p.id.name
  if (p.type === 'AssignmentExpression' && p.left.type === 'MemberExpression') return p.left.property.name ?? '(member)'
  return '(anonymous)'
}

const isFunction = (n) => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression'
const LOOPS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement'])

/**
 * The findings in one file: for each function, what its closures make it pay for.
 * @param {string} file @returns {{ file: string, fn: string, line: number, cost: 'call' | 'loop', closureLine: number, captured: string[] }[]}
 */
export function scan(file) {
  const code = readFileSync(file, 'utf8')
  const ast = espree.parse(code, { ecmaVersion: 'latest', sourceType: 'module', loc: true, range: true })
  // parents, for names and for finding the function an arrow's `this` belongs to
  const walk = (node, parent) => {
    if (!node || typeof node.type !== 'string') return
    node.parent = parent
    for (const key in node) {
      if (key === 'parent') continue
      const v = node[key]
      if (Array.isArray(v)) v.forEach((c) => walk(c, node))
      else if (v && typeof v.type === 'string') walk(v, node)
    }
  }
  walk(ast, null)
  const manager = analyze(ast, { ecmaVersion: 2022, sourceType: 'module' })
  const rel = relative(root, file).replaceAll('\\', '/')
  const found = new Map()
  const note = (ownerFn, cost, closure, name) => {
    const key = `${ownerFn.range[0]}|${cost}|${closure.range[0]}`
    let f = found.get(key)
    if (!f) found.set(key, f = { file: rel, fn: nameOf(ownerFn), line: ownerFn.loc.start.line, cost, closureLine: closure.loc.start.line, captured: [] })
    if (!f.captured.includes(name)) f.captured.push(name)
  }
  /** The function a scope's code runs in. */
  const functionOf = (scope) => {
    let s = scope
    while (s && s.type !== 'function') s = s.upper
    return s?.block ?? null
  }
  /** Is this block scope a loop's body (or its head: `for (let i...)`)? */
  const loopOf = (scope) => {
    const b = scope.block
    if (LOOPS.has(b.type)) return b
    if (b.type === 'BlockStatement' && b.parent && LOOPS.has(b.parent.type) && b.parent.body === b) return b.parent
    return null
  }
  for (const scope of manager.scopes) {
    if (scope.type !== 'function') continue
    const closure = scope.block
    const outer = functionOf(scope.upper)
    if (!outer) continue // a module-level function: what it captures is the module's, made once
    // variables it reads from outside itself
    for (const ref of scope.through) {
      const v = ref.resolved
      if (!v) continue
      const home = v.scope
      // only what belongs to the functions round it - not the module's own variables
      const homeFn = functionOf(home)
      if (!homeFn) continue
      if (home.type === 'function') note(homeFn, 'call', closure, v.name)
      else {
        const loop = loopOf(home)
        if (loop) note(homeFn, 'loop', closure, v.name)
      }
    }
  }
  // arrows that use `this`: the nearest non-arrow function round them keeps it in a context
  const visitThis = (node) => {
    if (!node || typeof node.type !== 'string') return
    if (node.type === 'ThisExpression') {
      let n = node.parent, arrow = null
      while (n && !(isFunction(n) && n.type !== 'ArrowFunctionExpression')) {
        if (n.type === 'ArrowFunctionExpression') arrow = n
        // a class field's initialiser has its own `this`, made once an object
        if (n.type === 'PropertyDefinition' || n.type === 'StaticBlock') return
        n = n.parent
      }
      if (n && arrow) {
        // the outermost arrow between here and the function: the closure the function makes
        note(n, 'call', arrow, 'this')
      }
    }
    for (const key in node) {
      if (key === 'parent') continue
      const v = node[key]
      if (Array.isArray(v)) v.forEach(visitThis)
      else if (v && typeof v.type === 'string') visitThis(v)
    }
  }
  visitThis(ast)
  return [...found.values()]
}

/** Every finding under the given paths (all of src by default). @param {string[]} [under] */
export function scanAll(under = []) {
  const all = files(join(root, 'src')).filter((f) => !f.includes('meshopt-decoder'))
  const chosen = under.length ? all.filter((f) => under.some((p) => relative(root, f).replaceAll('\\', '/').includes(p))) : all
  return chosen.flatMap(scan)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  let list = scanAll(paths)
  if (hotOnly) list = list.filter((f) => HOT.includes(`${f.file}: ${f.fn}`))
  // one line a function and cost, its closures gathered
  const by = new Map()
  for (const f of list) {
    const key = `${f.file}:${f.line} ${f.fn}|${f.cost}`
    if (!by.has(key)) by.set(key, [])
    by.get(key).push(`${f.closureLine} (${f.captured.join(', ')})`)
  }
  for (const [key, closures] of [...by].sort()) {
    const [where, cost] = key.split('|')
    console.log(`${cost === 'loop' ? 'a loop turn' : 'every call '}  ${where}  - closures at ${closures.join('; ')}`)
  }
  console.log(`\n${by.size} function${by.size === 1 ? '' : 's'} with a closure context${hotOnly ? ' among the frame-path functions' : ''}`)
}
