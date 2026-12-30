// Layer 5, render: the renderer (passes, shadow map, layers), materials, texture bakes, shared GLSL pieces, the
// shadow pass shaders, culled mesh pieces, instances in cells with levels of detail, instanced rigs and bloom, shader
// includes that bring what they need, ready lit materials (lit by the pixel and by the vertex).

export { NOISE, PIXEL_SIZE_GLSL, frameBlockFloats, shaderHeader } from './glsl.ts';
export type { FrameSlotSizes, FrameSlotsGlsl, HeaderExtra } from './glsl.ts';
export { DEPTH_FS, DEPTH_VS, SHADOW_AREAS_MAX, SHADOW_HORIZON_UNIT, SHADOW_PREV_UNIT } from './shadow-glsl.ts';
export { InstancedLayer, Material, MeshLayer, Renderer, SHADOW_MAP_UNIT, cullInstances } from './renderer.ts';
export { PieceLayer } from './pieces.ts';
export { checkInclude, expandIncludes } from './includes.ts';
export type { ExpandedSource, IncludeEntry, IncludeOptions } from './includes.ts';
export { litMaterial, slopeShadedMaterial, toonMaterial, vertexLitMaterial } from './lit-material.ts';
export type { FixedLight, LitMaterialOptions, SlopeShadedOptions, VertexLitMaterialOptions } from './lit-material.ts';
export { BloomPass } from './bloom.ts';
export type { BloomStats } from './bloom.ts';
export { TOON_GLSL } from './toon.ts';
export type { ToonMaterialOptions } from './toon.ts';
export { InkPass } from './ink-pass.ts';
export type { InkPassOptions } from './ink-pass.ts';
export { PalettePass } from './palette-pass.ts';
export type { PalettePassOptions } from './palette-pass.ts';
export { BLOOM_MAX_LEVELS, DEFAULT_BLOOM, DOWN_BOXES, DOWN_TAPS, UP_TAPS, bloomBytes, bloomCpu, bloomLevels, compositeCpu, resolveBloom, softThreshold } from './bloom-plan.ts';
export type { BloomOptions, BloomSettings, FloatImage, LevelSize, Tap } from './bloom-plan.ts';
export { BLOOM_DOWN_FS, BLOOM_PREFILTER_FS, BLOOM_UP_FS, EMISSION_GLSL, EMISSION_OFF_GLSL, bloomCompositeFs } from './bloom-glsl.ts';
export type { MeshPiece, PieceLayerOptions } from './pieces.ts';
export { POINT_LIGHTS_BINDING, POINT_LIGHTS_PER_DRAW, PointLightSet, pointLightsGlsl } from './point-lights.ts';
export type { PointLight, PointLightSetOptions } from './point-lights.ts';
export { INSTANCE_SET_FLOATS, INSTANCE_SET_GLSL, INSTANCE_SET_LAYOUT, InstanceSetLayer, instanceSet, instanceSetAttribs, pushInstance, writeInstance } from './instance-sets.ts';
export type { InstanceSet, InstanceSetLayerOptions } from './instance-sets.ts';
export { StandingSetLayer } from './standing-sets.ts';
export type { StandingSetLayerOptions } from './standing-sets.ts';
export { ParticleLayer } from './particles.ts';
export type { ParticleBurstStats, ParticleCounts, ParticleLayerOptions, ParticleSource } from './particles.ts';
export { CONTACT_TRAIL_ATTRIBS, CONTACT_TRAIL_DEFAULT_SHADE, ContactTrailLayer, contactTrailMaterial } from './contact-trail.ts';
export type { ContactTrailLayerOptions, ContactTrailMaterialOptions } from './contact-trail.ts';
export { MeshLodGroup } from './mesh-lod-group.ts';
export { InstanceCellLayer, cellDetail } from './cells.ts';
export type { CellDetail, InstanceCellGroup, InstanceCellLayerOptions } from './cells.ts';
export type {
  BeforeFrameOptions,
  DrawContext,
  FrameStats,
  HeldUnitClash,
  InstanceBatch,
  InstanceBounds,
  InstancedLayerOptions,
  Layer,
  MeshLayerOptions,
  PassName,
  RenderProbe,
  RendererOptions,
  SceneBounds,
  ShadowHorizon,
  ShadowKind,
  ShadowMode,
  ShadowOptions,
  ShadowSettings,
  ShadowState,
} from './renderer.ts';
export { BLOB_SHADOW_FLOATS, BLOB_SHADOW_LIFT_M, BLOB_SHADOW_MATERIAL, BlobShadowLayer, blobShadowCorner, blobShadowsShown, packBlobShadows } from './blob-shadows.ts';
export type { BlobShadow, BlobShadowOptions } from './blob-shadows.ts';
export { DUST_LIFE_S, TransientLayer } from './transient.ts';
export type { TransientBatch, TransientStats } from './transient.ts';
export { RIG_POSE_GLSL, RigLayer } from './rig.ts';
export type { RigCounts, RigLayerOptions } from './rig.ts';
export { BoneInstances } from './bone-instances.ts';
export type { BonePart } from './bone-instances.ts';
export { POINT_VALUE_ATTRIBS, POINT_VALUE_MATERIAL, RASTER_VALUE_MATERIAL, SHAPE_VALUE_MATERIAL, VALUE_GLSL } from './value-glsl.ts';
export { POINT_VALUE_LAYOUT, PointValueLayer, RasterValueLayer, ShapeValueLayer, ValueSteps } from './value-layers.ts';
export type { PointValueOptions, RasterValueOptions, ShapeValueOptions, ValueGrid, ValueSheetTile, ValueStyle } from './value-layers.ts';
export { NEAR_INSTANCE_GLSL, NearInstanceLayer } from './near-instances.ts';
export type { NearInstanceLayerOptions, NearKindDraw, NearPart, NearWind } from './near-instances.ts';
export { deviceNoiseTile } from './noise-tile.ts';
export { NOISE_VOLUME_GLSL, NoiseVolumes } from './noise-volumes.ts';
export type { NoiseVolumesOptions } from './noise-volumes.ts';
