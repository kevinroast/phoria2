// Every test file starts with all the GLSL parts registered (src/webgl/parts.js), as if each had
// loaded, and the labels' code in place (labelSlot.js): the tests check the shaders, what a frame
// draws and the labels it shows, not when code arrives - which lazy-parts.test.js does.
import { SHADOW_PARTS } from '../src/webgl/parts-shadows.js'
import { RECT_PARTS } from '../src/webgl/parts-rect.js'
import { MATERIAL_PARTS } from '../src/webgl/parts-materials.js'
import { HOOK_PARTS } from '../src/webgl/parts-hooks.js'
import { addParts } from '../src/webgl/parts.js'
import { LabelLayer } from '../src/labels.js'
import { labelSlot } from '../src/labelSlot.js'
import { forgetModules } from '../src/webgl/context.js'
import { beforeEach } from 'vitest'

addParts('shadows', SHADOW_PARTS)
addParts('rect', RECT_PARTS)
addParts('materials', MATERIAL_PARTS)
addParts('hooks', HOOK_PARTS)
labelSlot.module = { LabelLayer }

// Each test starts as a page does: no renderer module's code loaded yet (src/webgl/context.js), so a
// renderer's first frame asks for its passes, picking and effects and is told when they arrive - the
// order the tests wait on. A second context on a page gets them at once: context-modules in
// lazy-parts.test.js.
beforeEach(() => forgetModules())
