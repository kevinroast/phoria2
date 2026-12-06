// A glTF material as a phoria2 Material: the metal-rough basics, and each KHR_materials_* extension's
// factors and textures into the settings and slots that read the same thing.
import { Material } from '../material/Material.js'

/** @import { Texture } from '../material/Texture.js' */

/**
 * The Material a glTF material describes.
 * @param {Record<string, any>} m the material, as the file has it
 * @param {number} index its place in the file, for a name when it has none
 * @param {(info: Record<string, any>, colorSpace: 'srgb' | 'linear') => Texture} texture the texture a textureInfo names, in the colour space its slot holds
 * @returns {Material}
 */
export function materialFrom(m, index, texture) {
  const pbr = m.pbrMetallicRoughness ?? {}
  const material = new Material({ name: m.name ?? `material ${index}` })
  const base = pbr.baseColorFactor ?? [1, 1, 1, 1]
  material.color.setLinear(base[0], base[1], base[2])
  material.metalness = pbr.metallicFactor ?? 1
  material.roughness = pbr.roughnessFactor ?? 1
  if (pbr.baseColorTexture) material.map = texture(pbr.baseColorTexture, 'srgb')
  if (pbr.metallicRoughnessTexture) {
    // one texture: roughness in green, metalness in blue - exactly what the two slots read
    material.roughnessMap = material.metalnessMap = texture(pbr.metallicRoughnessTexture, 'linear')
  }
  if (m.normalTexture) {
    material.normalMap = texture(m.normalTexture, 'linear')
    material.normalScale = m.normalTexture.scale ?? 1
  }
  if (m.occlusionTexture) {
    material.aoMap = texture(m.occlusionTexture, 'linear')
    material.aoMapIntensity = Math.min(Math.max(m.occlusionTexture.strength ?? 1, 0), 1)
  }
  // the map times the factor, which is black unless given (as the spec has it): a map alone doesn't glow
  if (m.emissiveFactor) material.emissive.setLinear(m.emissiveFactor[0], m.emissiveFactor[1], m.emissiveFactor[2])
  if (m.emissiveTexture) material.emissiveMap = texture(m.emissiveTexture, 'srgb')
  material.emissiveIntensity = m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1
  if (m.extensions?.KHR_materials_unlit) material.unlit = true
  // glass, its body and dispersion, clear coat, cloth, reflectance, brushed metal, thin films and
  // translucency: their factors, and their textures - each into the slot that reads the same channel,
  // colours as sRGB
  const clamp = (/** @type {number} */ v) => Math.min(Math.max(v, 0), 1)
  const x = m.extensions ?? {}
  /** An extension's texture, when it has one. @param {Record<string, any> | undefined} info @param {'srgb' | 'linear'} space */
  const map = (info, space) => (info ? texture(info, space) : null)
  const transmission = x.KHR_materials_transmission, coat = x.KHR_materials_clearcoat, sheen = x.KHR_materials_sheen
  if (transmission) {
    material.transmission = clamp(transmission.transmissionFactor ?? 0)
    material.transmissionMap = map(transmission.transmissionTexture, 'linear')
  }
  const volume = x.KHR_materials_volume
  if (volume) {
    // its thickness in the mesh's own units, as phoria2's is, scaled across it by its map's green
    material.thickness = Math.max(0, volume.thicknessFactor ?? 0)
    if (volume.thicknessTexture) material.thicknessMap = texture(volume.thicknessTexture, 'linear')
    const c = volume.attenuationColor ?? [1, 1, 1]
    material.attenuationColor.setLinear(c[0], c[1], c[2])
    if (volume.attenuationDistance > 0) material.attenuationDistance = volume.attenuationDistance
  }
  // dispersion - how far the glass splits colours - the measure phoria2 uses too: 20 over the Abbe number
  if (x.KHR_materials_dispersion) material.dispersion = Math.max(0, x.KHR_materials_dispersion.dispersion ?? 0)
  if (coat) {
    material.clearcoat = clamp(coat.clearcoatFactor ?? 0)
    material.clearcoatRoughness = clamp(coat.clearcoatRoughnessFactor ?? 0)
    material.clearcoatMap = map(coat.clearcoatTexture, 'linear')
    material.clearcoatRoughnessMap = map(coat.clearcoatRoughnessTexture, 'linear')
    material.clearcoatNormalMap = map(coat.clearcoatNormalTexture, 'linear')
    if (coat.clearcoatNormalTexture) material.clearcoatNormalScale = coat.clearcoatNormalTexture.scale ?? 1
  }
  if (sheen) {
    const c = sheen.sheenColorFactor ?? [0, 0, 0]
    // glTF's sheen is its colour alone: black is none
    if (Math.max(c[0], c[1], c[2]) > 0) {
      material.sheen = 1
      material.sheenColor.setLinear(c[0], c[1], c[2])
    }
    material.sheenRoughness = clamp(sheen.sheenRoughnessFactor ?? 0)
    material.sheenColorMap = map(sheen.sheenColorTexture, 'srgb')
    material.sheenRoughnessMap = map(sheen.sheenRoughnessTexture, 'linear')
  }
  if (x.KHR_materials_ior?.ior >= 1) material.ior = x.KHR_materials_ior.ior
  const specular = x.KHR_materials_specular
  if (specular) {
    material.specularIntensity = clamp(specular.specularFactor ?? 1)
    const c = specular.specularColorFactor ?? [1, 1, 1]
    material.specularColor.setLinear(c[0], c[1], c[2])
    material.specularIntensityMap = map(specular.specularTexture, 'linear')
    material.specularColorMap = map(specular.specularColorTexture, 'srgb')
  }
  const brushed = x.KHR_materials_anisotropy
  if (brushed) {
    material.anisotropy = clamp(brushed.anisotropyStrength ?? 0)
    material.anisotropyRotation = brushed.anisotropyRotation ?? 0
    material.anisotropyMap = map(brushed.anisotropyTexture, 'linear')
  }
  const film = x.KHR_materials_iridescence
  if (film) {
    material.iridescence = clamp(film.iridescenceFactor ?? 0)
    if (film.iridescenceIor >= 1) material.iridescenceIor = film.iridescenceIor
    material.iridescenceThicknessMin = Math.max(0, film.iridescenceThicknessMinimum ?? 100)
    material.iridescenceThickness = Math.max(0, film.iridescenceThicknessMaximum ?? 400)
    // the film's thickness, which makes its bands
    if (film.iridescenceThicknessTexture) material.iridescenceThicknessMap = texture(film.iridescenceThicknessTexture, 'linear')
    material.iridescenceMap = map(film.iridescenceTexture, 'linear')
  }
  const translucent = x.KHR_materials_diffuse_transmission
  if (translucent) {
    material.translucency = clamp(translucent.diffuseTransmissionFactor ?? 0)
    const c = translucent.diffuseTransmissionColorFactor ?? [1, 1, 1]
    material.translucencyColor.setLinear(c[0], c[1], c[2])
    material.translucencyMap = map(translucent.diffuseTransmissionTexture, 'linear')
    material.translucencyColorMap = map(translucent.diffuseTransmissionColorTexture, 'srgb')
  }
  if (m.alphaMode === 'BLEND') {
    material.opacity = base[3]
    material.transparent = true
    material.depthWrite = false
  } else if (m.alphaMode === 'MASK') {
    // the cut-out compares the base colour's alpha - its factor times its map's - with the cutoff. The
    // factor goes into the threshold instead of the opacity, which would make it see-through: the map's
    // alpha against cutoff / factor. Under the cutoff all over, nothing is left
    const cutoff = m.alphaCutoff ?? 0.5, factor = base[3]
    if (factor >= cutoff) material.alphaTest = factor > 0 ? cutoff / factor : 0
    else material.opacity = 0
  }
  material.doubleSided = !!m.doubleSided
  return material
}
