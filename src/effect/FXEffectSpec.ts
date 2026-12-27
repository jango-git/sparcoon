import type { Camera, Object3DEventMap, WebGLRenderer } from "three";

import type {
  FXBehaviorArtifact,
  FXBehaviorInterface,
  FXParticleKernelArtifact,
  FXRenderArtifactsByGLSLTier,
} from "../artifact/FXArtifact.js";
import type { FXParticleEventType, FXSpawnOrigin } from "../emitter/FXEmitter.Internal.js";
import type { FXInheritCopies } from "../emitter/FXInheritance.js";
import type { FXQualityLevel } from "../quality/FXQuality.js";
import type { FXStripKind, FXStripOptions } from "../strip/FXStripOptions.js";
import type { FXWorld } from "../world/FXWorld.js";
import type { FXSpawnAction } from "./FXSpawnAction.js";

/**
 * Plain JSON-serializable data for {@link FXEffect}: a whole exported project (emitters, VFX
 * meshes, timeline, transforms). The editor emits an `FXEffectSpec` literal into every project
 * module.
 *
 * Everything is `readonly` so the editor's own track and transform types match structurally, and
 * the sampling functions in {@link FXEffectSampling.Internal.ts} serve both.
 */

export type FXVec3 = readonly [number, number, number];
export type FXQuat = readonly [number, number, number, number];

export interface FXTransform {
  readonly position: FXVec3;
  readonly rotation: FXQuat;
  readonly scale: FXVec3;
}

/**
 * How a value moves from a key to the next one: at a constant rate (`"linear"`), easing in
 * (starting slow), out (arriving slow) or both - cubic curves, as animation tools usually offer -
 * or not at all (`"step"`): held at this key's value until the next key, then jumping to it.
 */
export type FXKeyEase = "linear" | "in" | "out" | "inOut" | "step";

export interface FXKeyframe {
  readonly time: number;
  readonly value: number | readonly number[];
  /** The curve from this key to the next; `"linear"` when absent. */
  readonly ease?: FXKeyEase;
}

/** A named value track (drives a render uniform / behavior binding by parameter name). */
export interface FXTrack {
  readonly name: string;
  readonly keys: readonly FXKeyframe[];
}

export type FXTransformChannel = "position" | "rotation" | "scale";

export interface FXTransformTrack {
  readonly channel: FXTransformChannel;
  readonly keys: readonly FXKeyframe[];
}

/** A timeline event: a spawn action fired as the timeline crosses `time`. */
export type FXEffectEvent = FXSpawnAction & { readonly time: number };

/**
 * A reaction: a spawn action fired at every birth, death or signal of the `source` emitter's
 * particles, from where the particle was then (see `FXEmitter.onParticleEvent`). A play here has a
 * finite duration.
 */
export type FXEffectReaction = FXSpawnAction & {
  /** The index of the source in {@link FXEffectSpec.emitters}. */
  readonly source: number;
  /** Which of the source's particle events fires it, a signal by its name in the source's
   *  `behavior.signals`. default "death" */
  readonly on?: FXParticleEventType;
  /** What its births inherit of the source's particle (see `FXInheritCopies`); omitted when
   *  nothing. */
  readonly copies?: FXInheritCopies;
};

/** One emitter's precompiled artifacts, transform, and timeline. */
export interface FXEffectEmitterSpec {
  /** The editor-authored name, addressing this emitter through {@link FXEffect.getEmitter} etc. */
  readonly name: string;
  /** What its particles are drawn with; absent when they are not drawn (the emitter shows only
   *  its trail or ribbon). */
  readonly render?: FXRenderArtifactsByGLSLTier;
  /** The JS behavior artifact, or in an effect exported for WebGL2 only its interface alone where
   *  {@link gpuBehavior} simulates the emitter. */
  readonly behavior: FXBehaviorArtifact | FXBehaviorInterface;
  /**
   * The GPU (WebGL2, transform-feedback) behavior artifact, present only when the spawn node had
   * "Try GPU simulation" on and the graph compiled to GLSL. {@link FXEffect} passes this on only
   * when the renderer negotiated WebGL2. If the GPU cannot run it, the emitter falls back to
   * `behavior`, and without one the effect throws.
   */
  readonly gpuBehavior?: FXParticleKernelArtifact;
  readonly expectedCapacity: number;
  /** See `FXEmitterOptions.maxLifetime`; absent when the editor could not bound the lifetime. */
  readonly maxLifetime?: number;
  readonly sortInterval: number;
  /**
   * A trail behind every particle (the emitter's trail graph), absent when the emitter has none.
   * Its Timeline Values share the emitter's parameter names: one name drives every graph that
   * declares it. Never exported together with a `sortInterval` above zero.
   */
  readonly trail?: FXEffectTrailSpec;
  /** A ribbon through the particles (the emitter's ribbon graph), as {@link trail} for a trail. */
  readonly ribbon?: FXEffectRibbonSpec;
  /** Casts a shape-aware shadow. Absent means false. */
  readonly castShadow?: boolean;
  /** Receives shadows. Absent means false. */
  readonly receiveShadow?: boolean;
  /**
   * The external texture slots this emitter binds from the effect's `assets` - those of its render
   * graph and of its trail and ribbon graphs when it has them: every material is built from this
   * one list.
   */
  readonly externalSlots: readonly string[];
  readonly transform: FXTransform;
  readonly transformTracks: readonly FXTransformTrack[];
  readonly tracks: readonly FXTrack[];
  readonly events: readonly FXEffectEvent[];
  /**
   * What this emitter spawns when other emitters' particles are born or die; omitted when nothing.
   * A source is built on the CPU whatever its `gpuBehavior` - only the CPU simulation sees its
   * particles' births and deaths.
   */
  readonly reactions?: readonly FXEffectReaction[];
  /** Transform channels the editor marked "fake": never sampled from `transformTracks`, left for
   * {@link FXEffect.getEmitter} to drive directly. */
  readonly liveChannels: readonly FXTransformChannel[];
  /** Timeline Value names the editor marked "fake": excluded from `tracks`, driven only through
   * {@link FXEffect.setEmitterParam}. */
  readonly liveParams: readonly string[];
  /**
   * The lowest quality level the emitter is shown at (see `FXEmitter.minQuality`). An effect
   * created below it does not build the emitter at all. Absent means every level.
   */
  readonly minQuality?: FXQualityLevel;
}

/** An emitter's strip of `K`: its options (see `FXStripOptions`), its render artifact per GLSL
 *  tier. */
export type FXEffectStripSpec<K extends FXStripKind> = Omit<FXStripOptions[K], "render"> & {
  readonly render: FXRenderArtifactsByGLSLTier;
};

/** An emitter's trail: its render artifact per GLSL tier and how much path it keeps. */
export type FXEffectTrailSpec = FXEffectStripSpec<"trail">;

/** An emitter's ribbon: its render artifact per GLSL tier and how `p_uv.x` runs along it. */
export type FXEffectRibbonSpec = FXEffectStripSpec<"ribbon">;

/** One VFX mesh's precompiled render artifact, transform, and value tracks (no behavior/events). */
export interface FXEffectMeshSpec {
  /** The editor-authored name, addressing this mesh through {@link FXEffect.getMesh} etc. */
  readonly name: string;
  /** What it is drawn with, its geometry included. */
  readonly render: FXRenderArtifactsByGLSLTier;
  /** See {@link FXEffectEmitterSpec.castShadow}. */
  readonly castShadow?: boolean;
  /** See {@link FXEffectEmitterSpec.receiveShadow}. */
  readonly receiveShadow?: boolean;
  readonly externalSlots: readonly string[];
  readonly transform: FXTransform;
  readonly transformTracks: readonly FXTransformTrack[];
  readonly tracks: readonly FXTrack[];
  /** See {@link FXEffectEmitterSpec.liveChannels}. */
  readonly liveChannels: readonly FXTransformChannel[];
  /** See {@link FXEffectEmitterSpec.liveParams}. */
  readonly liveParams: readonly string[];
  /** See {@link FXEffectEmitterSpec.minQuality} and `FXMesh.minQuality`. */
  readonly minQuality?: FXQualityLevel;
}

/** A whole exported project: duration/fps, root transform, and every emitter + mesh. */
export interface FXEffectSpec {
  /** The sparcoon version the editor compiled this module against; `FXEffect` warns in
   *  development when this runtime is of another minor (below 1.0) - patches never warn. */
  readonly runtime: string;
  readonly duration: number;
  readonly fps: number;
  /**
   * Whether the timeline loops (default) or plays once and holds its last frame. `FXEffect.play`
   * can override it per playback.
   */
  readonly loop?: boolean;
  readonly transform: FXTransform;
  /**
   * Always empty: the editor forces every root transform channel "fake", so the root pose is
   * never sampled after construction (see {@link FXEffect}) - the consumer poses the effect
   * instance itself through the inherited `Object3D` position/quaternion/scale, like any other
   * `Group` added to a scene.
   */
  readonly transformTracks: readonly FXTransformTrack[];
  readonly emitters: readonly FXEffectEmitterSpec[];
  readonly meshes: readonly FXEffectMeshSpec[];
}

/** How one {@link FXEffect.play} plays the timeline. */
export interface FXEffectPlayOptions {
  /** Overrides the authored {@link FXEffectSpec.loop} for this playback. */
  readonly loop?: boolean;
}

/** The events an {@link FXEffect} dispatches, on top of three's own `Object3D` ones. */
export interface FXEffectEventMap extends Object3DEventMap {
  /**
   * A timeline that does not loop reached its end: every event has fired and the last frame is
   * posed. Particles already alive keep flying until their lifetimes run out - the effect is not
   * cleared, so hide or dispose it when they are done. Never dispatched by a looping timeline, or
   * by one of zero duration.
   */
  finished: object;
  /**
   * After `"finished"`: every particle and trail is gone and every emitter settled, so the effect
   * can be stopped and reused. Comes only when every emitter has a `maxLifetime` - one without it
   * never settles by itself. VFX meshes stay drawn.
   */
  drained: object;
}

/** Options shared by every {@link FXEffect}. */
export interface FXEffectOptions {
  /** The camera the emitters sort from and read the scene depth of (see
   *  `FXEmitterOptions.camera`); required when an emitter sorts or, on WebGL2, reads it. */
  readonly camera?: Camera;
  /**
   * The tick domain this effect joins. Omit to join the lazily created default world, which the
   * static {@link FXWorld.update} advances. Pass an {@link FXWorld} to isolate the effect in its
   * own clock and particle pool (an independent time scale, or a group you tick separately).
   */
  readonly world?: FXWorld;
  /**
   * The renderer the effect draws through. `renderer.capabilities.isWebGL2` picks each emitter's
   * and mesh's `"standard"` or `"baseline"` artifact (see {@link FXRenderArtifactsByGLSLTier}).
   * Without it the `"baseline"` artifact is used. Required, on WebGL2, by an effect exported for
   * WebGL2 only.
   */
  readonly renderer?: WebGLRenderer;
  /**
   * How many spawns of the effect overlap at most, for an effect spawned at many points
   * ({@link FXEffect.spawnAt}): every emitter holds that many times the particles the editor sized
   * it for. An integer >= 1. default 1
   */
  readonly overlap?: number;
}

/**
 * Where {@link FXEffect.spawnAt} spawns the effect from: as if the effect stood at `position`,
 * turned to `quaternion` and scaled to `scale`, and moved at `velocity`. Values are copied at the
 * call.
 */
export interface FXEffectSpawnOrigin extends Omit<
  FXSpawnOrigin,
  "quaternion" | "scale" | "inherited"
> {
  /** `[x, y, z, w]` in world space. default the effect's world rotation */
  readonly quaternion?: readonly number[];
  /** `[x, y, z]` in world space. default the effect's world scale */
  readonly scale?: readonly number[];
  /** What the births of each emitter inherit, by its name (see `FXSpawnOrigin.inherited`). */
  readonly inherited?: Readonly<Record<string, ArrayLike<number>>>;
}
