// Every texture slot a material has, in one table - Material's options and colour spaces, the feature
// table's maps, the lit shader's samplers, texture sharing and the maps left out on a device short of
// texture units all come from it. Each slot's sampler and define follow from its name:
// roughnessMap is read through uRoughnessMap, switched on by ROUGHNESS_MAP.
//
// The order here is the order of Material's options and of the feature table, where each map is a
// feature and takes the next bit. The base map is first: when two slots hold one texture, the first
// reads it for both (sharedSamplers), so the base map always reads through its own sampler - which the
// cut-out code declares too. The matcap is last: it takes no UVs.

/**
 * - `lit`: only lit materials read it
 * - `needs`: the effect it scales, read only while that is on - a coat's map without a coat reads nothing
 * - `linear`: it holds numbers, not colours - read as they are, not decoded from sRGB
 * - `extension`: one of glTF's KHR_materials_* maps - what a lit mesh is drawn without first, when a
 *   draw is short of texture units
 */
const SLOTS = /** @type {const} */ ([
  { slot: 'map', lit: false, linear: false },
  { slot: 'roughnessMap', lit: true, linear: true },
  { slot: 'metalnessMap', lit: true, linear: true },
  { slot: 'normalMap', lit: true, linear: true },
  { slot: 'bumpMap', lit: true, linear: true },
  { slot: 'aoMap', lit: true, linear: true },
  { slot: 'emissiveMap', lit: false, linear: false },
  { slot: 'lightMap', lit: true, linear: false },
  { slot: 'iridescenceThicknessMap', lit: true, linear: true },
  { slot: 'thicknessMap', lit: true, linear: true },
  // the extensions' maps: each scales or tints its effect across the surface
  { slot: 'transmissionMap', lit: true, linear: true, needs: 'transmission', extension: true },
  { slot: 'clearcoatMap', lit: true, linear: true, needs: 'clearcoat', extension: true },
  { slot: 'clearcoatRoughnessMap', lit: true, linear: true, needs: 'clearcoat', extension: true },
  { slot: 'clearcoatNormalMap', lit: true, linear: true, needs: 'clearcoat', extension: true },
  { slot: 'sheenColorMap', lit: true, linear: false, needs: 'sheen', extension: true },
  { slot: 'sheenRoughnessMap', lit: true, linear: true, needs: 'sheen', extension: true },
  { slot: 'iridescenceMap', lit: true, linear: true, needs: 'iridescence', extension: true },
  { slot: 'specularIntensityMap', lit: true, linear: true, extension: true },
  { slot: 'specularColorMap', lit: true, linear: false, extension: true },
  { slot: 'anisotropyMap', lit: true, linear: true, needs: 'anisotropy', extension: true },
  { slot: 'translucencyMap', lit: true, linear: true, needs: 'translucency', extension: true },
  { slot: 'translucencyColorMap', lit: true, linear: false, needs: 'translucency', extension: true },
  { slot: 'matcap', lit: true, linear: false },
])

/** A slot's sampler: roughnessMap -> uRoughnessMap. @param {string} slot */
const uniformOf = (slot) => `u${slot[0].toUpperCase()}${slot.slice(1)}`
/** A slot's define: roughnessMap -> ROUGHNESS_MAP. @param {string} slot */
const defineOf = (slot) => slot.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()

/** Every map slot, with its sampler and define. */
export const MAP_SLOTS = SLOTS.map((s) => ({ ...s, uniform: uniformOf(s.slot), define: defineOf(s.slot) }))

/** The slot a map's define switches on: ROUGHNESS_MAP -> roughnessMap. @type {Record<string, string>} */
export const SLOT_OF_DEFINE = Object.fromEntries(MAP_SLOTS.map((m) => [m.define, m.slot]))
