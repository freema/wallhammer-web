// Layer 6, runtime: the mediator (`createEngine`, `createHeadlessEngine`: init order, the frame, dispose), the wiring of
// environment → renderer and the precipitation.

export { EnvironmentLink } from './environment-link.ts';
export type { EnvironmentLinkOptions } from './environment-link.ts';
export { PrecipitationLayer, precipitationNeedsDepth } from './precipitation.ts';
export type { PrecipitationOptions } from './precipitation.ts';
export { PRECIP_DROP_FS, PRECIP_DROP_VS, PRECIP_FS, PRECIP_IMPACT_FS, PRECIP_VS } from './precipitation-glsl.ts';
export { CLOUD_SHELL_FS, CLOUD_SHELL_VS, CloudShellLayer } from './cloud-shell.ts';
export { SKY_FS, SKY_VS, SkyLayer } from './sky.ts';
export { ATMOSPHERE_FS, ATMOSPHERE_SKY_TABLE, ATMOSPHERE_TABLE_FS, AtmosphereLayer } from './atmosphere.ts';
export { Engine, HeadlessEngine, createEngine, createHeadlessEngine } from './engine.ts';
export type { AddLayerOptions, EngineOptions, EngineView, HeadlessEngineOptions, LayerStage, SettleOptions, SettleWorld } from './engine.ts';
export { WorldRegistry } from './world-registry.ts';
export type { WorldRegistration, WorldArchetypeOptions } from './world-registry.ts';
export { StreamedWorld, materialDrawOrder, preloadTickets, viewTickets, viewerTickets } from './streaming.ts';
export { WorkerCellProvider, serveCellGenerator } from './worker-cells.ts';
export type { CellJobMessage } from './worker-cells.ts';
export { shareCellKeys } from './cell-share.ts';
export type { CellShareKeys } from './cell-share.ts';
export type { CellErrorListener, CellRetryOptions, FailingCell } from './cell-retry.ts';
/** Kept here for older imports; it lives in base. */
export { boxInVolume } from '../base/view.ts';
export type { PreloadPose, StreamArchetype, StreamFadeStats, StreamedCellListener, StreamedWorldOptions, StreamedWorldStats } from './streaming.ts';
// Of the fade's bookkeeping only the bands are for callers (a layer of their own drawn with the same bands).
export { formBands } from './cell-fade.ts';
export type { FormBand, StreamFadeOptions } from './cell-fade.ts';
export { streamSolids } from './solids.ts';
export type { StreamSolidsOptions } from './solids.ts';
export { CloudShadowLayer, CloudWeatherMap } from './cloud-shadows.ts';
export type { CloudShadowOptions, CloudShadowSource, CloudWeatherMapOptions } from './cloud-shadows.ts';
export { CLOUD_VOLUME_LIGHT_GLSL, CloudVolumeLayer, DEFAULT_CLOUD_VOLUME_STYLE, cloudVolumeLightUniforms } from './cloud-volume.ts';
export type { CloudFarLayer, CloudVolumeOptions, CloudVolumeStyle } from './cloud-volume.ts';
export { LIQUID_SCENE_UNIT, LiquidBackdropLayer, LiquidLensLayer, LiquidNearLayer, LiquidShaftsLayer } from './liquid.ts';
export type { LiquidLayerOptions, LiquidLensOptions, LiquidShaftsLayerOptions } from './liquid.ts';
export { NearDetailStream } from './near-details.ts';
export type { NearDetailFrame, NearDetailGroup, NearDetailReply, NearDetailStats, NearDetailStreamOptions } from './near-details.ts';
export { collisionPick, engineMarkHost, gapPick, heightPick, installEngineMarking, restoreRigView, rigViewText } from './marks.ts';
export type { CollisionPickOptions, EngineMarkingOptions, GapPickOptions, HeightPickOptions, MarkEngine, MarkPick, MarkRig } from './marks.ts';
