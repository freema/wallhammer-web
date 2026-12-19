// Layer 7, tools: debugging aids. The data view (flat class colours, outlines), the frame profile, the wireframe of a collision world,
// checks of built geometry without a browser (parts hanging in the air, route clearance from solids, the soundness
// of a generated mesh as findings) and the script interface of a page for tools and agents (script/).

export type { DataViewLayersMask, DataViewLayersSetup } from './debug-view.ts';
export { DataViewLayers } from './data-view-layers.ts';
export type { DataViewLayersOptions } from './data-view-layers.ts';
export { DATA_TERRAIN_FS, LINE_FS, LINE_VS } from './data-view-glsl.ts';
export { formatProfile, profileFrame } from './profile.ts';
export type { FrameProfile, FrameTiming, LayerProfile, PassCost, ProfileOptions } from './profile.ts';
export { collisionLines } from './collision-lines.ts';
export type { CollisionLinesOptions } from './collision-lines.ts';
export { floatingParts, meshParts, routeClearance } from './mesh-checks.ts';
export type { FloatingOptions, MeshPart, MeshPartsOptions, RouteClearance, RouteClearanceOptions } from './mesh-checks.ts';
export { compareMeshSilhouettes } from './mesh-silhouette.ts';
export type { SilhouetteDifference, SilhouetteView } from './mesh-silhouette.ts';
export { meshSoundness } from './mesh-soundness.ts';
export type { MeshFinding, MeshFindingKind, MeshSoundness, MeshSoundnessOptions } from './mesh-soundness.ts';
export { SCRIPT_API_CONTRACT, exposeScriptApi } from './script/api.ts';
export type { ScriptApi, ScriptApiOptions, ScriptApiWith, ScriptCommand, ScriptKind, ScriptMember, ScriptStats, ScriptView, ViewPreset } from './script/types.ts';
