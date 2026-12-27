// Public entry. An editor-emitted module subclasses FXEffect, joins an FXWorld and is driven by one
// FXWorld.update per frame. Also exports the artifact contracts and the core layout the editor
// imports.

export type {
  FXAttributeDecl,
  FXBehaviorArtifact,
  FXBehaviorInterface,
  FXBufferLayout,
  FXEmitterTransform,
  FXFragmentStageSource,
  FXGeometryLease,
  FXGeometrySource,
  FXInheritLayout,
  FXKernelDrawInputs,
  FXKernelResourceField,
  FXKernelResourceNames,
  FXKernelUniformValue,
  FXParticleKernelArtifact,
  FXParticleReads,
  FXRenderArtifact,
  FXRenderProgram,
  FXShaderStageSource,
  FXSignalReporter,
  FXSimulationSpace,
  FXSurfaceReads,
  FXUniformInit,
  FXValueSlot,
  FXVariantGeometryAcquire,
  FXVaryingDecl,
} from "./artifact/FXArtifact.js";
export type { FXGeometryPrimitive } from "./artifact/FXArtifact.js";
export {
  FX_TRANSFORM_FEEDBACK_BIRTH_AGE_COUNT_UNIFORM,
  FX_TRANSFORM_FEEDBACK_BIRTH_AGES_UNIFORM,
  FX_TRANSFORM_FEEDBACK_CAPACITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_DELTA_TIME_UNIFORM,
  FX_TRANSFORM_FEEDBACK_INHERITED_UNIFORM,
  FX_TRANSFORM_FEEDBACK_INVERSE_VIEW_PROJECTION_UNIFORM,
  FX_TRANSFORM_FEEDBACK_MODEL_MATRIX_UNIFORM,
  FX_TRANSFORM_FEEDBACK_OBJECT_ANGULAR_VELOCITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_OBJECT_VELOCITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_QUALITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_RAND_SEED_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_FRAME_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SIMULATION_MATRIX_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SIMULATION_MOTION_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_ID_BASE_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_COUNT_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_START_UNIFORM,
  FX_TRANSFORM_FEEDBACK_VIEW_PROJECTION_UNIFORM,
} from "./behaviorTransformFeedbackLayout.js";
export {
  FX_AGE,
  FX_CORE_BUFFERS,
  FX_CORE_LIFECYCLE,
  FX_CORE_LIFECYCLE_STRIDE,
  FX_CORE_LIFECYCLE_VARYING,
  FX_CORE_PARTICLE_DEFINES,
  FX_CORE_POSITION,
  FX_CORE_POSITION_STRIDE,
  FX_CORE_POSITION_VARYING,
  FX_ID,
  FX_LIFETIME,
  FX_PARTICLE_ID_RANGE,
  FX_POSITION_X,
  FX_POSITION_Y,
  FX_POSITION_Z,
} from "./coreLayout.js";
export type { FXDrawInputs } from "./render/FXDrawInputs.js";
export type {
  FXGraphLambertMaterialOptions,
  FXGraphUnlitMaterialOptions,
  FXRenderMode,
} from "./render/FXMaterialOptions.js";
export {
  FX_BONE_TEXELS,
  FX_OBJECT_ENTRIES,
  FX_OBJECT_FRAME,
  FX_OBJECT_MOTION,
  FX_OBJECT_NORMAL_FRAME,
  FX_OBJECT_PREVIOUS_FRAME,
  FX_SKINNED_SURFACE_TEXELS_PER_TRIANGLE,
  FX_SURFACE_HEADER_TEXELS,
  FX_SURFACE_NORMAL_A,
  FX_SURFACE_NORMAL_B,
  FX_SURFACE_NORMAL_C,
  FX_SURFACE_SKIN_INDEX_A,
  FX_SURFACE_SKIN_INDEX_B,
  FX_SURFACE_SKIN_INDEX_C,
  FX_SURFACE_SKIN_WEIGHT_A,
  FX_SURFACE_SKIN_WEIGHT_B,
  FX_SURFACE_SKIN_WEIGHT_C,
  FX_SURFACE_TEXEL_FLOATS,
  FX_SURFACE_TEXELS_PER_TRIANGLE,
  FX_SURFACE_VERTEX_A,
  FX_SURFACE_VERTEX_B,
  FX_SURFACE_VERTEX_C,
  fxObjectInputNames,
} from "./surfaceTableLayout.js";
export { FX_VOLUME_HEADER_FLOATS } from "./volumeTableLayout.js";

// Whole-project playback: the generic runtime behind every editor-emitted project module (base
// class + scene specification). An emitted module supplies only its `FXEffectSpec` data and a thin subclass.
export { FXEffect } from "./effect/FXEffect.js";
export type {
  FXEffectEvent,
  FXEffectEventMap,
  FXEffectOptions,
  FXEffectPlayOptions,
  FXEffectReaction,
  FXEffectRibbonSpec,
  FXEffectSpawnOrigin,
  FXEffectSpec,
  FXEffectTrailSpec,
  FXKeyEase,
} from "./effect/FXEffectSpec.js";
export type { FXSpawnAction } from "./effect/FXSpawnAction.js";
export type { FXInheritCopies } from "./emitter/FXInheritance.js";
export type { FXRateCurve } from "./emitter/FXRateCurve.js";

// Type-only: the return type of `FXEffect.getEmitter`. Exported so an emitted module can name it in
// a typed `getEmitter` override; the emitter cannot be constructed from the main surface (its
// factory lives in the `sparcoon/editor` entry).
export type {
  FXEmissionBasis,
  FXEmitterBurstOptions,
  FXEmitterPlayOptions,
  FXEmitterSort,
  FXParticleEvent,
  FXParticleEventKind,
  FXParticleEventListener,
  FXParticleEventType,
  FXParticleSignal,
  FXSpawnOrigin,
} from "./emitter/FXEmitter.Internal.js";
export type { FXEmitter } from "./emitter/FXEmitter.js";
export type { FXDataTextureOptions } from "./miscellaneous/texture/fxDataTexture.js";
export { fxDataTexture } from "./miscellaneous/texture/fxDataTexture.js";
// The tick domain: an effect joins one on construction; a single FXWorld.update per frame drives
// every effect's timeline and the shared particle pool.
export { FXWorld } from "./world/FXWorld.js";

// The quality level every effect plays at: thinner spawns, rarer sorts, no shadows at "low", and
// the emitters and meshes shown only from a higher level not built.
export type { FXQualityLevel } from "./quality/FXQuality.js";
export { FX_QUALITY_LEVELS, fxGetQuality, fxSetQuality } from "./quality/FXQuality.js";

// External textures: a slot binds a whole Texture or a region (a window) of one; fxAtlasRegion builds
// the region of a packed atlas sprite from its frame values (parsing the atlas file is the app's job).
export type {
  FXAtlasRect,
  FXAtlasSize,
  FXAtlasSprite,
} from "./miscellaneous/texture/fxAtlasRegion.js";
export { fxAtlasRegion } from "./miscellaneous/texture/fxAtlasRegion.js";
export type {
  FXExternalTexture,
  FXTextureRegion,
  FXUniformValue,
} from "./render/FXExternalTexture.js";

// Scene depth is the camera's, not the world's or the effect's: give each camera the depth of what
// it sees, and every graph with Depth Fade it draws fades against it (hard without one).
export { fxSetCameraDepth } from "./render/FXCameraDepth.js";

// This runtime's version - the one an exported effect module is checked against.
export { FX_RUNTIME_VERSION } from "./version.js";
