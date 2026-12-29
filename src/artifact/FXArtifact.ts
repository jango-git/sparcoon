import type { BufferGeometry, Texture } from "three";

import type { FXDrawInputs } from "../render/FXDrawInputs.js";
import type { FXUniformValue } from "../render/FXExternalTexture.js";
import type {
  FXGraphLambertMaterialOptions,
  FXGraphUnlitMaterialOptions,
} from "../render/FXMaterialOptions.js";

/**
 * The editor-runtime boundary. The editor compiles a graph to an ESM module exporting an {@link
 * FXRenderArtifact}, an {@link FXBehaviorArtifact} and, for GPU simulation, an {@link
 * FXParticleKernelArtifact}. The runtime only executes them. A value scrub with an unknown name
 * must do nothing, so a name drift never corrupts values.
 */

/** One state buffer - a field of the particle slot: name + per-particle width in floats. */
export interface FXBufferLayout {
  readonly name: string;
  readonly stride: number;
}

/** An attribute declaration (width in components). */
export interface FXAttributeDecl {
  readonly name: string;
  readonly components: 1 | 2 | 3 | 4;
}

/**
 * Where an emitter's particles live, and every value its graphs compute: `"world"` is world space,
 * `"emitter"` the emitter's own frame, so its particles move, turn and scale with it.
 */
export type FXSimulationSpace = "world" | "emitter";

/**
 * The emitter's pose and motion passed to spawn/update, in its {@link FXSimulationSpace}:
 * `worldMatrix` (column-major mat4, 16 floats, read through the shared `world-matrix` node) takes
 * the emitter's frame into the simulation space - its `matrixWorld` in a world-space emitter, and in
 * an emitter-space one the pose the call spawns from relative to the emitter's current pose (the
 * identity for a birth at that pose). `velocity`/`angularVelocity` are the linear/angular velocity
 * (units and radians per second) of that pose in the simulation space, read through the
 * `object-velocity`/`object-angular-velocity` nodes: the emitter's own in a world-space emitter,
 * and in an emitter-space one how the pose moves against the emitter, zero for a birth at its
 * pose. `simulationMatrix` takes the simulation space into the world: the identity in a
 * world-space emitter, its current `matrixWorld` in an emitter-space one. `simulationMotion`
 * (column-major mat4) is how the simulation space itself moves through the world, in its own axes:
 * `(simulationMotion * vec4(point, 1)).xyz` is the velocity of its point `point`, zero in a
 * world-space emitter. A velocity measured in the world is that much less in the simulation space.
 * The whole argument is optional - a graph reading none of these never touches it - but each
 * field, once passed, is always fully populated.
 */
export interface FXEmitterTransform {
  readonly worldMatrix: readonly number[];
  readonly velocity: readonly number[];
  readonly angularVelocity: readonly number[];
  readonly simulationMatrix: readonly number[];
  readonly simulationMotion: readonly number[];
}

/**
 * What a behavior's newborns can take from the particle whose birth or death spawned them: `stride`
 * floats, handed to its spawn as `inherited` (see {@link FXBehaviorArtifact.spawn}). A birth no
 * reaction spawned - a timeline's, a host's - gets `defaults`, as does any value the source
 * particle's emitter does not hold. Which float is which is the editor's to lay out; the runtime
 * only copies.
 */
export interface FXInheritLayout {
  readonly stride: number;
  /** `stride` floats. */
  readonly defaults: readonly number[];
}

/** What a GPU kernel's draw stage reads of one simulation pass: its timestep and the emitter's
 *  pose and motion in it ({@link FXParticleKernelArtifact.compute}). */
export interface FXKernelDrawInputs extends FXEmitterTransform {
  readonly deltaTime: number;
  /** The quality level it simulates at, as `FXDrawInputs.quality`. */
  readonly quality: number;
}

/**
 * A value slot (uniform/binding). An artifact's slots are seed values: every instance built from
 * it takes its own copy, which the runtime and the draw stage then write in place.
 */
export interface FXValueSlot<T> {
  value: T;
}

/**
 * Built-in primitive instanced per particle. The vertex program is geometry-agnostic, so `"plane"`
 * + a camera-facing `particleTransform` is the classic billboard while `"box"`/`"sphere"` are true
 * 3D mesh particles. `"octagon"` is `"plane"` with its corners cut, for a texture empty there.
 * Absent => `"plane"`.
 */
export type FXGeometryPrimitive = "plane" | "octagon" | "box" | "sphere";

/** A geometry an emitter or mesh draws, and how to let go of it. */
export interface FXGeometryLease {
  readonly geometry: BufferGeometry;
  /**
   * Whether {@link release} would dispose the geometry now: one built for this lease, or a shared
   * one no other lease holds. Never for an app-supplied geometry.
   */
  readonly disposesGeometry: boolean;
  /**
   * Disposes a geometry built for this lease, and a shared one once no lease holds it any more. An
   * app-supplied geometry is the app's, never disposed. Called once, when the geometry is no
   * longer drawn.
   */
  release(): void;
}

/**
 * Builds the geometry of a `"variants"` {@link FXGeometrySource} from its meshes in order, an
 * unbound name as `undefined`: `fxAcquireVariantGeometry` of `sparcoon/helpers`, which an exported
 * effect imports only when it draws variants.
 */
export type FXVariantGeometryAcquire = (
  sources: readonly (BufferGeometry | undefined)[],
) => FXGeometryLease;

/**
 * The geometry an emitter/mesh instances: a built-in primitive, an app-supplied `BufferGeometry`
 * bound by name (a custom mesh baked in the editor's content library) - the same external-slot
 * duality as {@link FXUniformInit}'s `sampler2D` case - or several app-supplied geometries by
 * name, of which each particle draws the one its `variant` output names (see
 * {@link FXRenderProgram.outputs}). Absent `FXRenderArtifact.geometry` => `"plane"`.
 */
export type FXGeometrySource =
  | { readonly type: "primitive"; readonly primitive: FXGeometryPrimitive }
  | { readonly type: "custom"; readonly external: string }
  | {
      readonly type: "variants";
      readonly externals: readonly string[];
      readonly acquire: FXVariantGeometryAcquire;
    };

/** A uniform's serialized initial value. */
export type FXUniformInit =
  | { readonly type: string; value: number | readonly number[] } // scalar/vector/color
  | { readonly type: "sampler2D"; value: Texture } // generated (fxDataTexture)
  | { readonly type: "sampler2D"; readonly external: string; value?: Texture }; // app-supplied by slot name

/**
 * What one shader stage's code reads of each particle - recorded by the compiler as it emits the
 * code, so the runtime declares a property (an attribute, a varying) for exactly what the stage
 * names and never has to scan the GLSL for it. Empty for a VFX mesh, which has no particles.
 */
export interface FXParticleReads {
  /** The position (`PARTICLE_POSITION`, `PARTICLE_POSITION_X` / `_Y` / `_Z`). */
  readonly position: boolean;
  /** The age, lifetime or id (`PARTICLE_AGE`, `PARTICLE_LIFETIME`, `PARTICLE_ID`). */
  readonly lifecycle: boolean;
  /** The attributes read (`p_fx_<name>`), by {@link FXAttributeDecl.name}; each one is among
   *  the artifact's {@link FXRenderArtifact.attributeReads}. */
  readonly attributes: readonly string[];
}

/**
 * Which builtins of the world-space surface frame the fragment stage's code reads - recorded by the
 * compiler like {@link FXParticleReads}. The material builds the frame for exactly these: each one
 * costs a varying vector, the scarcest thing a material has after its attributes.
 */
export interface FXSurfaceReads {
  /** `geometryNormal`. */
  readonly normal: boolean;
  /** `geometryTangent`. */
  readonly tangent: boolean;
  /** `worldPosition`. */
  readonly position: boolean;
}

/** A value the graph's vertex stage computes and its fragment stage reads. */
export interface FXVaryingDecl {
  readonly name: string;
  /** Its GLSL type (`float` .. `vec4`, `matN`, `int` / `ivecN`). */
  readonly type: string;
  /** `flat` marks a value the same at all of a primitive's vertices (or an integer, which cannot
   *  interpolate): it rides a `flat` varying where the context's GLSL has one (WebGL2), and an
   *  interpolated one otherwise - which gives such a value back unchanged. A property of the
   *  value, not of the tier, so both tiers' artifacts agree on it. */
  readonly interpolation: "smooth" | "flat";
}

/** One shader stage's spliceable source (matches the compiler's per-stage IR shape). */
export interface FXShaderStageSource {
  /** `uniform <type> <name>;` of each graph uniform this stage's code reads, and only those: a
   *  stage declaring a sampler it never reads would still be charged a texture unit for it. */
  readonly uniformDeclarations: readonly string[];
  readonly helperFunctions: readonly string[];
  readonly body: readonly string[];
  /** What this stage's code - its body and helper functions - reads of each particle. */
  readonly particleReads: FXParticleReads;
}

/** The fragment stage's source: the surface frame is fragment-only, so only this stage records it. */
export interface FXFragmentStageSource extends FXShaderStageSource {
  /** What this stage's code - its body, helper functions and fragment-stage outputs - reads of the
   *  surface frame. */
  readonly surfaceReads: FXSurfaceReads;
}

/**
 * One shader program of a render, spliced into one Three material: its two stages, what it carries
 * between them, and the GLSL expression each of its output slots reads (slot -> expression). The
 * programs of one render share its uniforms and its draw stage ({@link FXRenderArtifact.compute}).
 */
export interface FXRenderProgram {
  /** What the program carries from its vertex stage to its fragment stage, declared in both. */
  readonly varyings: readonly FXVaryingDecl[];
  readonly vertex: FXShaderStageSource;
  readonly fragment: FXFragmentStageSource;
  readonly outputs: Readonly<Record<string, string>>;
}

/** Render half of an emitted effect: compiled GLSL spliced into a Three material, plus live uniforms. */
export interface FXRenderArtifact {
  /** The space the particle data it draws is in; absent => `"world"`. Must be its emitter's
   *  ({@link FXBehaviorArtifact.simulationSpace}). */
  readonly simulationSpace?: FXSimulationSpace;
  /**
   * Lighting capability: the sorted, deduplicated set of `fx_`-ABI shade intrinsics the graph's
   * lighting nodes call (e.g. `["fxLambertShade"]`), derived from the graph (not authored). Empty =>
   * unlit: the runtime builds the flat material. Non-empty => the runtime lights up Three's light
   * infrastructure and defines exactly these functions, throwing on one it does not define. The
   * shaded color is produced inside the graph (the `albedo` output already carries it), so there is
   * no per-model material dispatch.
   */
  readonly lightingIntrinsics: readonly string[];
  /**
   * Depth capability: whether the graph calls the `fx_`-ABI `fxDepthFade(distance)` - the fade, 0
   * to 1, over `distance` world units in front of the opaque scene - derived from the graph like
   * {@link lightingIntrinsics}. The runtime then defines it from the depth of whichever camera
   * draws (see `fxSetCameraDepth`), and 1 where that camera has none. Only a `blending` graph may
   * read it: a depth-writing one would read its own depth.
   */
  readonly sceneDepth: boolean;
  /** Absent => `"plane"`. */
  readonly geometry?: FXGeometrySource;
  readonly options?: FXGraphUnlitMaterialOptions | FXGraphLambertMaterialOptions;
  /**
   * The program drawing the effect. Its outputs: `albedo` (required; already carries the shaded
   * color when lit), the optional fragment-stage compositing slots (`additivity` /
   * `alphaThreshold`, and `intensity`: a multiplier on the color alone, never its alpha, in linear
   * light), the optional vertex-stage `particleTransform` / `vertexTransform` (mat4) and
   * `variant`, and a trail's `width`. `variant` is the index of the mesh of a `"variants"`
   * geometry a particle draws, a whole number within the list. Unwired, a particle draws the first.
   * Another geometry ignores it.
   */
  readonly color: FXRenderProgram;
  /**
   * The program drawing the effect into a shadow map: only what decides which fragments cast -
   * the albedo's alpha and the cutoffs - and where they are. Its outputs: `alpha` (required), the
   * optional `alphaThreshold` / `shadowThreshold` cutoffs, `particleTransform` /
   * `vertexTransform` and `variant`. Absent for a trail, which casts no shadow.
   */
  readonly shadow?: FXRenderProgram;
  readonly uniforms: Record<string, FXUniformInit>;
  /**
   * The attributes the render declares, with their widths (`p_fx_<name>`); the emitter merges these
   * with the sim's write set. What each stage's code actually reads is its `particleReads`.
   */
  readonly attributeReads: readonly FXAttributeDecl[];
  /**
   * The draw stage: what is one for the whole draw, computed once per tick on the CPU instead of
   * per vertex or fragment on the GPU. Reads the tick's `inputs` and the instance's own uniform
   * values (its parameters among them), and writes the draw uniforms (declared and seeded like
   * any other) into the same `uniforms`. Writes every value in place and allocates nothing: it
   * runs every tick. Authored by the editor - absent when the graph has nothing to lift.
   */
  readonly compute?: (
    inputs: FXDrawInputs,
    uniforms: Readonly<Record<string, FXValueSlot<FXUniformValue>>>,
  ) => void;
}

/**
 * The GLSL tier an {@link FXRenderArtifact} was compiled for: `"baseline"` is WebGL1 (GLSL ES
 * 1.00), `"standard"` is WebGL2 only (GLSL ES 3.00, may use int/ivec). Both have the same artifact
 * shape and the same material builders, because three upgrades any material to `#version 300 es` on
 * a WebGL2 context.
 */
export type FXGLSLRenderTier = "baseline" | "standard";

/**
 * One emitter/mesh's render artifact, precompiled once per GLSL tier the effect is exported for.
 * An effect exported for WebGL2 only has no `baseline`.
 */
export interface FXRenderArtifactsByGLSLTier {
  readonly baseline?: FXRenderArtifact;
  readonly standard: FXRenderArtifact;
}

/** A mesh surface a kernel samples, as the tables and inputs of `surfaceTableLayout.ts`. */
export interface FXKernelSurface {
  /** The app's asset it is read from: a geometry (`geometries`), and with a {@link pose} a mesh of
   *  the scene (`meshes`). */
  readonly mesh: string;
  /**
   * What places its points in the world, an object of the scene: `"object"` a mesh, `"skinned"` a
   * skinned mesh by its bones. The runtime sets the inputs of the pose every tick. Absent for a
   * shape, whose points stay in the geometry's own space.
   */
  readonly pose?: "object" | "skinned";
  /** Whether the kernel reads the previous pose, for the velocity of the points. The runtime keeps
   *  one only then. Absent when it does not. */
  readonly moving?: boolean;
  /**
   * The vertex attributes the kernel reads, by their names in the geometry, `position` and the
   * others three knows among them: what the vertex table holds, laid out in this order
   * (`vertexTexels`). The geometry must have each with at least these components, but for `normal`,
   * which is computed when it is missing.
   */
  readonly attributes: readonly FXAttributeDecl[];
}

/**
 * The app's assets a kernel samples, by the binding of the JS kernel or the sampler uniform of the
 * GPU program it reads each through, each field absent when none. The runtime reads each from
 * `FXFromArtifactsOptions` and adds its inputs, none of the artifact's bindings, so no value scrub
 * reaches them:
 *
 * - `surfaces`: the mesh surfaces.
 * - `volumes`: the R8 3D texture named (`volumes`), laid out as `volumeTableLayout.ts` says.
 */
export interface FXKernelResourceNames {
  readonly surfaces?: Readonly<Record<string, FXKernelSurface>>;
  readonly volumes?: Readonly<Record<string, string>>;
}

/** Receives a signal a particle raised in an update: the particle's slot index and the signal's
 *  index in {@link FXBehaviorArtifact.signals}. */
export type FXSignalReporter = (slot: number, signal: number) => void;

/**
 * What an emitter needs to know of its behavior whichever backend simulates it. All that an effect
 * exported for WebGL2 only carries for an emitter its GPU kernel simulates.
 */
export interface FXBehaviorInterface {
  /** The space its particles are simulated in; absent => `"world"`. */
  readonly simulationSpace?: FXSimulationSpace;
  /** number, or Float32Array (a curve LUT). */
  readonly bindings: Record<string, FXValueSlot<number | Float32Array>>;
  /** What its newborns take from a dying particle; absent when nothing (`stride` 0). The emitter's
   *  GPU kernel, when it has one, reads the same layout. */
  readonly inherit?: FXInheritLayout;
}

/**
 * Behavior half of an emitted effect: authored spawn/update functions mutating the particle slots,
 * plus the slot's layout and live bindings. Its math helpers come from `sparcoon/helpers`.
 */
export interface FXBehaviorArtifact extends FXBehaviorInterface, FXKernelResourceNames {
  /**
   * The particle slot: its fields back to back in this order (`slotLayout`), core `position` and
   * `lifecycle` included - the layout `spawn`/`update` index by literal offsets, and every field the
   * behavior simulates. The runtime never reorders it, so the editor declares it in `packingOrder`,
   * the same order as the emitter's GPU kernel's `buffers`.
   */
  readonly buffers: readonly FXBufferLayout[];
  /**
   * The names of the signals its `update` raises, a signal's index in this list being the number
   * `update` hands its `signal` reporter. Absent when it raises none.
   */
  readonly signals?: readonly string[];

  /** Seeds newborns `[start, start+count)` of `slots` (every slot back to back, see {@link buffers}).
   *  Optional (an update-only, non-particle host). A newborn's `age` is already seeded: born that
   *  long before the end of its tick, it spawns from where the emitter stood then - `worldMatrix`
   *  with its translation moved back along `velocity` by that age. `inherited` is the one
   *  {@link inherit} layout's values every newborn of the call shares. `seed` is the one
   *  {@link update} gets: the spawn's random draws hash it (`fxRandom`). `quality` is the level
   *  it simulates at, as `FXDrawInputs.quality`. */
  spawn?(
    slots: Float32Array,
    start: number,
    count: number,
    seed: number,
    bindings: Record<string, FXValueSlot<number | Float32Array>>,
    emitter: FXEmitterTransform,
    inherited: Float32Array,
    quality: number,
  ): void;
  /**
   * Gets every slot `[0, count)`, dead ones too (`age >= lifetime`, including never-born slots
   * with lifetime 0), as the GPU kernel's pass covers every slot. The editor's kernels skip a dead
   * slot, as the GPU pass leaves it untouched. Whatever a kernel computes for one (even a NaN from
   * `age / lifetime`) is never shown - the render and trail hide dead slots - and is discarded when
   * a birth claims the slot, which zero-fills it before seeding. Skipped altogether on a tick when
   * no particle is alive.
   *
   * Writes `age` only to kill: `age = max(age, lifetime)`. `lifetime` stays birth-only.
   *
   * `seed` is another number every update, the same for every run of the simulation: the kernel's
   * random draws hash it with the particle's id (`fxRandom`), so they differ from tick to tick
   * and repeat from run to run.
   *
   * `quality` is the level it simulates at, as `FXDrawInputs.quality`.
   *
   * `signal`, when given, is called once for every signal of {@link signals} a live particle raises
   * in this update, after that particle's update is written.
   */
  update(
    slots: Float32Array,
    count: number,
    deltaTime: number,
    seed: number,
    bindings: Record<string, FXValueSlot<number | Float32Array>>,
    emitter: FXEmitterTransform,
    quality: number,
    signal?: FXSignalReporter,
  ): void;
}

/** @internal Whether `behavior` can simulate on the CPU. */
export function isBehaviorArtifact(behavior: FXBehaviorInterface): behavior is FXBehaviorArtifact {
  return "update" in behavior;
}

/**
 * GPU behavior half of an effect: one fused GLSL ES 3.00 vertex program that spawns and updates in
 * a single draw, branching on the runtime-supplied spawn range (uniform names in
 * `behaviorTransformFeedbackLayout.ts`). Transform feedback cannot read and write one buffer in a
 * pass, so spawn and update are not split. Present only when the graph opted into GPU simulation.
 * An emitter also has the JS {@link FXBehaviorArtifact}, unless the effect is exported for WebGL2
 * only.
 */
export interface FXParticleKernelArtifact extends FXKernelResourceNames {
  readonly vertexSource: string;
  readonly fragmentSource: string;
  /** State buffers this program's `in`/`out` pairs cover, in declaration order - a buffer's index
   *  here IS its `layout(location = N)` attribute index in {@link vertexSource}; the runtime binds
   *  by that index, never by looking an attribute up by name. */
  readonly buffers: readonly FXBufferLayout[];
  /** Varying names for `gl.transformFeedbackVaryings`, one per {@link buffers} entry, same order. */
  readonly transformFeedbackVaryings: readonly string[];
  /**
   * The program's own uniforms with their values: its live-tunable parameters, and the draw
   * uniforms {@link compute} fills (declared and seeded, at zero, like any other). The fixed
   * contract uniforms in `behaviorTransformFeedbackLayout.ts` are the runtime's own to set every
   * pass, not part of this map. Each uploads by the type the program declares it as.
   * A sampler is no binding - the program's resources are listed in its
   * {@link FXKernelResourceNames} fields.
   */
  readonly bindings: Record<string, FXValueSlot<FXKernelUniformValue>>;
  /**
   * Whether the program reads the scene depth through the scene-depth uniforms of
   * `behaviorTransformFeedbackLayout.ts` - the depth of the emitter's camera (see
   * `fxSetCameraDepth`) with the view-projection it was drawn with. The emitter then needs a
   * camera. Absent when it does not.
   */
  readonly sceneDepth?: boolean;
  /**
   * The draw stage, as {@link FXRenderArtifact.compute} is for a render: computes, once per pass
   * on the CPU, the values one for the whole pass from `inputs` and the emitter's own bindings,
   * into its draw uniforms in the same `uniforms` - instead of once per particle on the GPU.
   * Writes every value in place and allocates nothing: it runs every pass.
   */
  readonly compute?: (
    inputs: FXKernelDrawInputs,
    uniforms: Readonly<Record<string, FXValueSlot<FXKernelUniformValue>>>,
  ) => void;
}

/** A GPU kernel uniform's value: a float, or a vector or matrix (column-major) as an array. */
export type FXKernelUniformValue = number | number[] | Float32Array;
