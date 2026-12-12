import type { Mesh } from "three";
import {
  type BufferGeometry,
  type Camera,
  type Data3DTexture,
  Group,
  Matrix4,
  Object3D,
  Quaternion,
  Vector3,
  type WebGLRenderer,
} from "three";

import type {
  FXBehaviorArtifact,
  FXRenderArtifact,
  FXRenderArtifactsByGLSLTier,
} from "../artifact/FXArtifact.js";
import { ownValue } from "../artifact/FXValueSlots.Internal.js";
import type { FXEmitterSortOptions } from "../emitter/FXEmitter.Internal.js";
import {
  asParticleEventType,
  assertValidSpawnPose,
  moveToSpawnPose,
} from "../emitter/FXEmitter.Internal.js";
import { cameraUseOf, FXEmitter, type FXPreparedEmitter } from "../emitter/FXEmitter.js";
import type { FXAppAssets } from "../emitter/FXFromArtifactsOptions.js";
import { assertValidInheritCopies, assertValidInherited } from "../emitter/FXInheritance.js";
import type { FXLinkedProgram } from "../emitter/FXLinkedProgram.Internal.js";
import { particleSlotLayout } from "../instancedParticle/FXParticleSlot.js";
import { warnInDevelopment } from "../miscellaneous/asserts.js";
import { fxGetQuality, type FXQualityLevel, qualityReaches } from "../quality/FXQuality.js";
import { flushStateResets } from "../render/FXDeferredStateReset.Internal.js";
import type { FXExternalTexture } from "../render/FXExternalTexture.js";
import { onFirstDraw } from "../render/FXFirstDraw.Internal.js";
import { FXMesh } from "../render/FXMesh.js";
import { type FXProgramBuild, whenProgramsSettle } from "../render/FXProgramBuild.Internal.js";
import { compilePrograms } from "../render/FXProgramCompile.Internal.js";
import { FX_STRIP_KINDS, type FXStripKind, type FXStripOptions } from "../strip/FXStripOptions.js";
import { FXWorld } from "../world/FXWorld.js";
import {
  frameOfTime,
  normalizeQuaternion,
  sampleTracks,
  sampleTransform,
  timeOfFrame,
} from "./FXEffectSampling.Internal.js";
import type {
  FXEffectEmitterSpec,
  FXEffectEvent,
  FXEffectEventMap,
  FXEffectMeshSpec,
  FXEffectOptions,
  FXEffectPlayOptions,
  FXEffectSpawnOrigin,
  FXEffectSpec,
  FXEffectStripSpec,
  FXTransform,
  FXTransformChannel,
} from "./FXEffectSpec.js";
import { checkRuntimeVersion } from "./FXRuntimeVersion.Internal.js";
import {
  assertPointAction,
  assertValidRateCurveOf,
  connectReaction,
  fireSpawnAction,
} from "./FXSpawnAction.js";

const VECTOR_COMPONENTS: readonly ["x", "y", "z", "w"] = ["x", "y", "z", "w"];
const PARAMETER_UNIFORM_PREFIX = "u_param_";
const PARAMETER_BINDING_PREFIX = "b_param_";

/**
 * Writes `transform` onto `object`, skipping any channel in `liveChannels` - a "fake" channel the
 * editor excludes from the exported keyframe data, left for the consumer to drive directly through
 * the returned runtime object's own `position`/`quaternion`/`scale`.
 */
function applyTransform(
  object: Object3D,
  transform: FXTransform,
  liveChannels?: readonly FXTransformChannel[],
): void {
  if (liveChannels?.includes("position") !== true) {
    object.position.set(transform.position[0], transform.position[1], transform.position[2]);
  }
  if (liveChannels?.includes("rotation") !== true) {
    const quaternion = normalizeQuaternion(transform.rotation);
    object.quaternion.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
  }
  if (liveChannels?.includes("scale") !== true) {
    object.scale.set(transform.scale[0], transform.scale[1], transform.scale[2]);
  }
}

/** Materializes a possibly-readonly keyframe value into the mutable shape the value writers expect. */
function materializeValue(value: number | readonly number[]): number | number[] {
  return typeof value === "number" ? value : [...value];
}

/** Picks one emitter/mesh's compiled artifact by render target (see {@link FXEffectOptions.renderer}). */
function resolveRenderArtifact(
  render: FXRenderArtifactsByGLSLTier,
  isWebGL2: boolean,
): FXRenderArtifact {
  return render[isWebGL2 ? "standard" : "baseline"];
}

/** One asset slot, one of: an external texture (whole, or a region of one), an external geometry (per
 *  {@link FXGeometrySource}, or a mesh surface sampled as a shape), a mesh of the scene a behavior
 *  samples, or a 3D texture, keyed by the same flat `assets` namespace. */
type FXEffectAsset = FXExternalTexture | BufferGeometry | Mesh | Data3DTexture;

/**
 * Where `asset` is looked up from: a texture is none of these. Duck-typed, not `instanceof`: the
 * app's `three` and this package's peer-dep `three` can be two separate module instances (e.g.
 * hoisted differently across a workspace), which would make `instanceof` false for a perfectly
 * good asset. Every `three` object of these kinds carries its own-property flag regardless of which
 * module instance built it.
 */
function namedKindOf(asset: FXEffectAsset): keyof FXAppAssets | undefined {
  const flags = asset as {
    isBufferGeometry?: boolean;
    isMesh?: boolean;
    isData3DTexture?: boolean;
  };
  if (flags.isBufferGeometry === true) {
    return "geometries";
  }
  if (flags.isMesh === true) {
    return "meshes";
  }
  return flags.isData3DTexture === true ? "volumes" : undefined;
}

function texturesForSlots(
  slots: readonly string[],
  assets: Record<string, FXEffectAsset>,
): Record<string, FXExternalTexture> {
  const textures: Record<string, FXExternalTexture> = {};
  for (const name of slots) {
    const asset = assets[name];
    if (namedKindOf(asset) === undefined) {
      textures[PARAMETER_UNIFORM_PREFIX + name] = asset as FXExternalTexture;
    }
  }
  return textures;
}

/** The geometries, meshes and 3D textures of `assets`, each by its name - what a geometry source and
 *  a behavior's resources look up - by a single name, not a per-shader-uniform slot list like
 *  textures. A mesh's geometry is among the geometries under its name. */
function namedAssets(assets: Record<string, FXEffectAsset>): FXAppAssets {
  const named: FXAppAssets = { geometries: {}, meshes: {}, volumes: {} };
  for (const name in assets) {
    const asset = assets[name];
    const kind = namedKindOf(asset);
    if (kind !== undefined) {
      (named[kind] as Record<string, FXEffectAsset>)[name] = asset;
    }
    if (kind === "meshes") {
      named.geometries[name] = (asset as Mesh).geometry;
    }
  }
  return named;
}

/**
 * Writes one parameter's sampled value into whichever render uniforms / behavior bindings declare
 * it - `renders` are every render artifact of one entity (an emitter's particles and trail share
 * its parameter names).
 */
function writeParameterSlots(
  renders: readonly FXRenderArtifact[],
  behavior: FXBehaviorArtifact,
  name: string,
  value: number | number[],
  uniforms: Record<string, number | number[]>,
  bindings: Record<string, number | Float32Array>,
): void {
  const uniformKey = PARAMETER_UNIFORM_PREFIX + name;
  if (renders.some((render) => uniformKey in render.uniforms)) {
    uniforms[uniformKey] = value;
  }
  const bindingKey = PARAMETER_BINDING_PREFIX + name;
  if (bindingKey in behavior.bindings) {
    bindings[bindingKey] = typeof value === "number" ? value : (value[0] ?? 0);
    return;
  }
  const vector = typeof value === "number" ? [value] : value;
  for (let i = 0; i < VECTOR_COMPONENTS.length; i += 1) {
    const key = bindingKey + "_" + VECTOR_COMPONENTS[i];
    if (key in behavior.bindings) {
      bindings[key] = vector[i] ?? 0;
    }
  }
}

/** Restores one parameter's baked baseline (a parameter that stopped being driven this frame). */
function writeParameterBaseline(
  renders: readonly FXRenderArtifact[],
  behavior: FXBehaviorArtifact,
  name: string,
  uniforms: Record<string, number | number[]>,
  bindings: Record<string, number | Float32Array>,
): void {
  const uniformKey = PARAMETER_UNIFORM_PREFIX + name;
  // The first graph declaring the name bakes the baseline - the editor gives every declaration of
  // one name the same type and value.
  for (const render of renders) {
    const uniform = render.uniforms[uniformKey] as (typeof render.uniforms)[string] | undefined;
    // Types say `value` is defined once `"value" in uniform`, but guard the runtime
    // `{ external, value: undefined }` case so we never bake an undefined baseline.
    if (uniform === undefined || !("value" in uniform)) {
      continue;
    }
    const baked: unknown = ownValue(uniform.value);
    if (baked !== undefined) {
      uniforms[uniformKey] = baked as number | number[];
      break;
    }
  }
  const bindingKey = PARAMETER_BINDING_PREFIX + name;
  for (const key in behavior.bindings) {
    if (key === bindingKey || key.startsWith(bindingKey + "_")) {
      bindings[key] = ownValue(behavior.bindings[key].value);
    }
  }
}

// A VFX mesh has no behavior, so its value drive addresses render uniforms only; this stand-in
// makes the shared slot writer a no-op on the binding side.
const NO_BEHAVIOR_BINDINGS = { bindings: {} } as unknown as FXBehaviorArtifact;

// Effects draw with `ShaderMaterial`s and drive raw WebGL2 buffers, which `WebGPURenderer` does not
// run, even on its WebGL2 backend. Refused up front, so the caller gets this message and not a
// TypeError or a blank frame.
function requireWebGLRenderer(renderer: WebGLRenderer): void {
  if ((renderer as { isWebGLRenderer?: unknown }).isWebGLRenderer !== true) {
    throw new Error("FXEffect: needs a WebGLRenderer - WebGPURenderer is not supported");
  }
}

/** An emitter of the effect as built: its spec, its runtime emitter, the render artifacts its
 *  parameters reach (its particles', trail's and ribbon's, each when it has one), and the
 *  parameters its tracks drive now. */
interface FXEffectEmitterEntry {
  readonly specification: FXEffectEmitterSpec;
  readonly emitter: FXEmitter;
  readonly renders: readonly FXRenderArtifact[];
  readonly driven: Set<string>;
}

/** An emitter of the effect as prepared, before it is built: what {@link FXEffectEmitterEntry}
 *  takes from it. */
interface FXPreparedEffectEmitter {
  readonly emitter: FXPreparedEmitter;
  readonly renders: readonly FXRenderArtifact[];
}

/** A timeline event of an emitter as {@link FXEffect.spawnAt} fires it, with the emitter's local
 *  pose in the effect sampled at the event's time. */
interface FXPointEvent {
  readonly event: FXEffectEvent;
  readonly transform: FXTransform;
}

/** What {@link FXEffect.spawnAt} fires on one built emitter. */
interface FXPointSpawn {
  readonly entry: FXEffectEmitterEntry;
  readonly events: readonly FXPointEvent[];
}

/** A VFX mesh of the effect as built, as {@link FXEffectEmitterEntry} for an emitter. */
interface FXEffectMeshEntry {
  readonly specification: FXEffectMeshSpec;
  readonly mesh: FXMesh;
  readonly render: FXRenderArtifact;
  readonly driven: Set<string>;
}

/**
 * A `Group` that builds every emitter and VFX mesh of an exported project and drives the shared
 * timeline. Add it to the scene, call `play()` and `update(deltaSeconds)`. A lit effect needs a
 * light probe and a directional light in the host scene.
 *
 * Burst and play events fire across the swept interval, and transform tracks are sampled at
 * continuous time while playing, so a pose that held still between two frames does not read as no
 * motion and then a jump. Value tracks are stepped onto the `fps` grid.
 *
 * An emitter or mesh shown only from a quality level above the one set when the effect is created
 * (`minQuality`, see `fxSetQuality`) is not built: {@link getEmitter} and {@link getMesh} do not
 * find it, and its reactions are not connected.
 */
export abstract class FXEffect extends Group<FXEffectEventMap> {
  private readonly specification: FXEffectSpec;
  private readonly world: FXWorld;
  private readonly emitters: FXEffectEmitterEntry[] = [];
  private readonly meshes: FXEffectMeshEntry[] = [];
  // By name, for the live-update API (getEmitter/getMesh/setEmitterParam/setMeshParam). A name the
  // editor duplicated across entities resolves to the last one built (Map.set overwrites).
  private readonly emitterByName = new Map<string, FXEffectEmitterEntry>();
  private readonly meshByName = new Map<string, FXEffectMeshEntry>();
  private time = 0;
  private lastTime = 0;
  private lastFrame = -1;
  private meshClock = 0;
  private playing = false;
  // This playback's loop choice (see play()), and whether a once-through timeline has ended: its
  // timeline then holds the last frame while particles and mesh clocks run on.
  private looping = true;
  private ended = false;
  // `"drained"` went out for this playback.
  private drained = false;
  private disposed = false;
  // What spawnAt fires, or why the effect cannot be spawned at a point; read on its first call.
  private pointSpawns: readonly FXPointSpawn[] | Error | undefined;
  /** Takes the first-draw hooks off, set while it warms up (see startWarmUp). */
  private cancelWarmUp: (() => void) | undefined;

  protected constructor(
    specification: FXEffectSpec,
    assets: Record<string, FXEffectAsset>,
    options: FXEffectOptions = {},
  ) {
    super();
    checkRuntimeVersion(specification);
    this.specification = specification;
    this.world = options.world ?? FXWorld.getDefault();
    const overlap = options.overlap ?? 1;
    if (!Number.isInteger(overlap) || overlap < 1) {
      throw new RangeError(
        `FXEffect.options.overlap: expected an integer >= 1, got ${String(overlap)}`,
      );
    }
    applyTransform(this, specification.transform);
    const { geometries, meshes, volumes } = namedAssets(assets);
    if (options.renderer !== undefined) {
      requireWebGLRenderer(options.renderer);
    }
    const isWebGL2 = options.renderer?.capabilities.isWebGL2 ?? false;
    const level = fxGetQuality();
    const built = specification.emitters.map((emitterSpec) =>
      qualityReaches(level, emitterSpec.minQuality ?? "low"),
    );
    // Checked before anything is built: a throw past here would leave emitters registered in
    // the world with no effect to dispose them.
    assertValidEventRateCurves(specification);
    const eventSources = reactionSources(specification, built);
    // The GPU behavior is offered only on WebGL2. FXEmitter decides whether GPU setup succeeds and
    // falls back to `behavior` if not.
    const gpuKernels = specification.emitters.map((emitterSpec, index) =>
      isWebGL2 && !eventSources.has(index) ? emitterSpec.gpuBehavior : undefined,
    );
    const sorts = specification.emitters.map((emitterSpec, index) => {
      if (!built[index]) {
        return undefined;
      }
      const sort = sortOptionsOf(emitterSpec);
      // Checked by the effect, which names its own option, before FXEmitter.prepare would.
      const cameraUse = cameraUseOf({
        sort,
        gpuKernel: gpuKernels[index],
        renderer: options.renderer,
      });
      if (cameraUse !== undefined && options.camera === undefined) {
        throw new Error(
          `FXEffect: emitter "${emitterSpec.name}" ${cameraUse} from a camera - pass options.camera`,
        );
      }
      return sort;
    });

    // Every emitter is prepared before the first is built, so that a missing asset throws while
    // nothing has joined the world. By the emitter's index in the spec; unbuilt ones are undefined.
    const prepared = specification.emitters.map((emitterSpec, index) => {
      if (!built[index]) {
        return undefined;
      }
      const render =
        emitterSpec.render === undefined
          ? undefined
          : resolveRenderArtifact(emitterSpec.render, isWebGL2);
      const strips = stripOptionsOf(emitterSpec, isWebGL2);
      const sort = sorts[index];
      const emitter = FXEmitter.prepare(
        emitterSpec.behavior,
        {
          ...(render === undefined ? {} : { particles: render }),
          textures: texturesForSlots(emitterSpec.externalSlots, assets),
          geometries,
          meshes,
          volumes,
          expectedCapacity: emitterSpec.expectedCapacity * overlap,
          ...(emitterSpec.maxLifetime === undefined
            ? {}
            : { maxLifetime: emitterSpec.maxLifetime }),
          castShadow: emitterSpec.castShadow ?? false,
          receiveShadow: emitterSpec.receiveShadow ?? false,
          minQuality: emitterSpec.minQuality ?? "low",
          gpuKernel: gpuKernels[index],
          renderer: options.renderer,
          ...(options.camera === undefined ? {} : { camera: options.camera }),
          ...strips,
          ...(sort === undefined ? {} : { sort }),
        },
        `FXEffect: emitter "${emitterSpec.name}"`,
      );
      const renders = [render, ...FX_STRIP_KINDS.map((kind) => strips[kind]?.render)].filter(
        (each): each is FXRenderArtifact => each !== undefined,
      );
      return { emitter, renders };
    });

    // What can still throw comes from the spec itself. A throw releases what was built, since no
    // one gets the effect to dispose it.
    try {
      this.buildEmitters(prepared);
      this.buildMeshes(assets, geometries, isWebGL2, level);
      // Pose + value drive at the timeline start, so the effect shows its authored frame-0 state
      // before playback begins.
      this.driveFrame(0);
    } catch (error) {
      this.destroyContents();
      throw error;
    }

    // Self-subscribe: from here the world drives this effect every frame; dispose() unsubscribes.
    this.world.registerEffect(this);
    if (options.renderer === undefined) {
      onFirstDraw(this, "onBeforeRender", requireWebGLRenderer);
    }
  }

  /**
   * Restarts the timeline from the top: clears live particles and begins playback - looping, or
   * once through as authored ({@link FXEffectSpec.loop}) unless `options.loop` says otherwise. A
   * once-through timeline holds its last frame at the end and dispatches `"finished"`.
   */
  public play(options: FXEffectPlayOptions = {}): void {
    if (this.disposed) {
      return;
    }
    this.resetTransport();
    this.looping = options.loop ?? this.specification.loop ?? true;
    this.playing = true;
    this.driveFrame(0);
  }

  /** Halts playback and clears live particles, returning to the authored frame-0 state. */
  public stop(): void {
    if (this.disposed) {
      return;
    }
    this.playing = false;
    this.resetTransport();
    this.driveFrame(0);
  }

  /**
   * Fires every event of the timeline once, as if the effect stood at `origin`: each burst and
   * play on its emitter, after its time on the timeline, from the emitter's pose in the effect at
   * that time. The pose, velocity and inheritance are fixed at the call, so several calls in one
   * frame spawn each from its own point. Neither the timeline nor the effect's objects move: the
   * particles of every call share the effect's emitters, which simulate while they have particles.
   * {@link play} and {@link stop} clear them as well.
   * @throws When the effect cannot be spawned at a point: it has a VFX mesh, a value track, a play
   *   without end or over distance, a play on an emitter that moves on the timeline, or a ribbon
   *   whose bursts are not whole sections (a count that is not a multiple of its `section`, or a
   *   play). Checked against every emitter of the effect, built at this quality level or not. Also
   *   when `origin` is not a whole pose, names an emitter the effect does not have, or hands one
   *   the wrong number of values to inherit.
   */
  public spawnAt(origin: FXEffectSpawnOrigin): void {
    if (this.disposed) {
      return;
    }
    if (this.pointSpawns === undefined) {
      try {
        this.pointSpawns = pointSpawnsOf(this.specification, this.emitters);
      } catch (error) {
        this.pointSpawns = error as Error;
      }
    }
    if (this.pointSpawns instanceof Error) {
      throw this.pointSpawns;
    }
    assertValidSpawnPose(origin, "FXEffect.spawnAt.origin");
    this.assertValidInheritedByName(origin.inherited);

    this.updateWorldMatrix(true, false);
    moveToSpawnPose(spawnMatrix.copy(this.matrixWorld), origin);
    emitterOrigin.velocity = origin.velocity;

    for (const { entry, events } of this.pointSpawns) {
      emitterOrigin.inherited = origin.inherited?.[entry.specification.name];
      for (const { event, transform } of events) {
        this.placeAtEvent(entry, transform);
        pointSpawnOptions.delay = event.time;
        fireSpawnAction(entry.emitter, event, pointSpawnOptions);
      }
    }
  }

  /**
   * @internal Advances this effect one frame; driven by {@link FXWorld.update}. Drives only the
   * timeline and the meshes - the world ticks the shared particle pool separately, exactly once.
   * A stopped effect stays frozen.
   */
  public advanceFrame(deltaSeconds: number): void {
    if (this.disposed) {
      return;
    }
    // Gate the simulation on playback, exactly like the editor's transport: stopped => 0, so live
    // particles and mesh clocks hold instead of drifting while the effect is not playing.
    const simulationDelta = this.playing ? deltaSeconds : 0;
    if (this.playing && !this.ended) {
      this.advance(deltaSeconds);
    }
    // The emitters tick after this, so a drain shows here a frame late.
    if (this.ended && !this.drained && this.emitters.every((entry) => entry.emitter.isSettled)) {
      this.drained = true;
      this.dispatchEvent({ type: "drained" });
    }
    this.meshClock += simulationDelta;
    for (const entry of this.meshes) {
      entry.mesh.advance(simulationDelta, this.meshClock);
    }
  }

  /**
   * The runtime emitter named `name` (its `FXEmitter`, an `Object3D`) - for a live channel the
   * editor marked "fake" (see {@link FXEffectSpec}), pose it directly through its own
   * `position`/`quaternion`/`scale`; `driveFrame` never touches that channel again. `undefined`
   * for an unknown name, one not built at this quality level, or once disposed (matching
   * {@link dispose}'s emptied index).
   */
  public getEmitter(name: string): FXEmitter | undefined {
    if (this.disposed) {
      return undefined;
    }
    return this.emitterByName.get(name)?.emitter;
  }

  /** The runtime mesh named `name` (a `three.Mesh`), for the same live-channel posing as {@link getEmitter}. */
  public getMesh(name: string): Mesh | undefined {
    if (this.disposed) {
      return undefined;
    }
    return this.meshByName.get(name)?.mesh;
  }

  /**
   * Pushes `value` into emitter `name`'s Timeline Value `parameter` (a uniform/binding slot the
   * editor marked "fake", so it is never sampled from baked keyframes). No-op for an unknown
   * emitter, or once disposed - the underlying slot writer already no-ops for an unknown parameter.
   */
  public setEmitterParam(name: string, parameter: string, value: number | readonly number[]): void {
    if (this.disposed) {
      return;
    }
    const entry = this.emitterByName.get(name);
    if (entry === undefined) {
      return;
    }
    const uniforms: Record<string, number | number[]> = {};
    const bindings: Record<string, number | Float32Array> = {};
    writeParameterSlots(
      entry.renders,
      entry.specification.behavior,
      parameter,
      materializeValue(value),
      uniforms,
      bindings,
    );
    if (Object.keys(uniforms).length > 0 || Object.keys(bindings).length > 0) {
      entry.emitter.applyValues({ uniforms, bindings });
    }
  }

  /** Pushes `value` into mesh `name`'s Timeline Value `parameter`. See {@link setEmitterParam}. */
  public setMeshParam(name: string, parameter: string, value: number | readonly number[]): void {
    if (this.disposed) {
      return;
    }
    const entry = this.meshByName.get(name);
    if (entry === undefined) {
      return;
    }
    const uniforms: Record<string, number | number[]> = {};
    const bindings: Record<string, number | Float32Array> = {};
    writeParameterSlots(
      [entry.render],
      NO_BEHAVIOR_BINDINGS,
      parameter,
      materializeValue(value),
      uniforms,
      bindings,
    );
    if (Object.keys(uniforms).length > 0) {
      entry.mesh.applyValues(uniforms);
    }
  }

  /**
   * Compiles this effect's shader programs ahead of its first frame, lit by `scene`'s lights and
   * fog, and waits for its GPU simulation ({@link simulationReady}). Once both are ready it runs
   * each pass of the GPU simulation once and resolves. From then until the first frame that draws
   * the effect has ended, every emitter draws with no particle shown, so that frame builds what a
   * graphics driver builds when a draw first runs. See the README's "Compiling ahead" for what it
   * does not cover and how to keep the programs compiled.
   */
  public compile(renderer: WebGLRenderer, camera: Camera, scene?: Object3D): Promise<void> {
    try {
      requireWebGLRenderer(renderer);
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.disposed) {
      return Promise.resolve();
    }
    let drawPrograms: FXProgramBuild[];
    try {
      drawPrograms = compilePrograms(renderer, this, camera, scene);
    } catch (error) {
      return Promise.reject(error);
    }
    return whenProgramsSettle([...drawPrograms, ...this.simulationPrograms()]).then(() => {
      this.startWarmUp();
    });
  }

  /**
   * Resolves once the programs of its GPU simulation have built: the ones sparcoon builds itself,
   * sent off when the effect was created. The draw programs three builds are not among them -
   * {@link compile} covers both. A program that failed to build resolves it as well, and the
   * failure is logged (see {@link FXEmitter.simulationFailure}).
   */
  public simulationReady(): Promise<void> {
    if (this.disposed) {
      return Promise.resolve();
    }
    return whenProgramsSettle(this.simulationPrograms());
  }

  /**
   * Unsubscribes from its world, destroys every emitter, and disposes mesh resources; the group
   * empties itself from its parent. Idempotent.
   */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.playing = false;
    this.cancelWarmUp?.();
    this.cancelWarmUp = undefined;
    this.world.unregisterEffect(this);
    this.destroyContents();
    this.removeFromParent();
  }

  /**
   * Runs each emitter's own GPU passes once and has every emitter and mesh draw (see
   * `FXEmitter.startWarmUp`) until the first frame that draws one of them has ended. A timer set on
   * the first draw runs after the task that drew it, so after every pass of that frame. Outside
   * the world's tick, it makes the reset of three's state the passes owe. A no-op while it already
   * warms up.
   */
  private startWarmUp(): void {
    if (this.disposed || this.cancelWarmUp !== undefined) {
      return;
    }
    try {
      for (const entry of this.emitters) {
        entry.emitter.startWarmUp();
      }
    } finally {
      flushStateResets();
    }
    for (const entry of this.meshes) {
      entry.mesh.startWarmUp();
    }
    this.cancelWarmUp = onFirstDraw(this, "onAfterRender", () => {
      setTimeout(() => {
        this.finishWarmUp();
      }, 0);
    });
  }

  /** The programs of the GPU simulation and the GPU sort of every emitter, built by sparcoon. */
  private simulationPrograms(): FXLinkedProgram[] {
    return this.emitters.flatMap((entry) => entry.emitter.simulationPrograms);
  }

  private finishWarmUp(): void {
    if (this.disposed) {
      return;
    }
    this.cancelWarmUp = undefined;
    for (const entry of this.emitters) {
      entry.emitter.finishWarmUp();
    }
    for (const entry of this.meshes) {
      entry.mesh.finishWarmUp();
    }
  }

  /** Throws unless every name of `inherited` is an emitter of the effect, handed as many values
   *  as its births inherit. */
  private assertValidInheritedByName(inherited: FXEffectSpawnOrigin["inherited"]): void {
    for (const name in inherited) {
      const emitterSpec = this.specification.emitters.find((each) => each.name === name);
      if (emitterSpec === undefined) {
        throw new Error(`FXEffect.spawnAt.origin.inherited: the effect has no emitter "${name}"`);
      }
      assertValidInherited(
        inherited[name],
        emitterSpec.behavior.inherit?.stride ?? 0,
        `FXEffect.spawnAt.origin.inherited.${name}`,
      );
    }
  }

  /**
   * Fills the pose of {@link emitterOrigin} for `entry`'s emitter standing at `transform` in an
   * effect posed by {@link spawnMatrix}. A live channel keeps the emitter's own value.
   */
  private placeAtEvent(entry: FXEffectEmitterEntry, transform: FXTransform): void {
    const { emitter, specification } = entry;
    eventPose.position.copy(emitter.position);
    eventPose.quaternion.copy(emitter.quaternion);
    eventPose.scale.copy(emitter.scale);
    applyTransform(eventPose, transform, specification.liveChannels);
    eventPose.updateMatrix();
    eventMatrix
      .multiplyMatrices(spawnMatrix, eventPose.matrix)
      .decompose(eventPosition, eventRotation, eventScale);
    eventPosition.toArray(emitterOrigin.position);
    eventRotation.toArray(emitterOrigin.quaternion);
    eventScale.toArray(emitterOrigin.scale);
  }

  /** Builds the prepared emitters, by their index in the spec, and connects their reactions. */
  private buildEmitters(prepared: readonly (FXPreparedEffectEmitter | undefined)[]): void {
    const entries: (FXEffectEmitterEntry | undefined)[] = [];
    for (const [index, emitterSpec] of this.specification.emitters.entries()) {
      const each = prepared[index];
      if (each === undefined) {
        entries.push(undefined);
        continue;
      }
      const emitter = FXEmitter.build(each.emitter, this.world);
      const entry = {
        specification: emitterSpec,
        emitter,
        renders: each.renders,
        driven: new Set<string>(),
      };
      entries.push(entry);
      this.emitters.push(entry);
      this.emitterByName.set(emitterSpec.name, entry);
      applyTransform(emitter, emitterSpec.transform);
      this.add(emitter);
    }

    // Once every emitter exists: a reaction may name any of them as its source.
    for (const [index, emitterSpec] of this.specification.emitters.entries()) {
      const target = entries[index];
      for (const reaction of emitterSpec.reactions ?? []) {
        const source = entries[reaction.source];
        if (target !== undefined && source !== undefined) {
          connectReaction(
            source.emitter,
            reaction.on ?? "death",
            target.emitter,
            reaction,
            reaction.copies,
          );
        }
      }
    }
  }

  /** Builds the meshes shown at `level`. */
  private buildMeshes(
    assets: Record<string, FXEffectAsset>,
    geometries: FXAppAssets["geometries"],
    isWebGL2: boolean,
    level: FXQualityLevel,
  ): void {
    for (const meshSpec of this.specification.meshes) {
      const minQuality = meshSpec.minQuality ?? "low";
      if (!qualityReaches(level, minQuality)) {
        continue;
      }
      const render = resolveRenderArtifact(meshSpec.render, isWebGL2);
      const mesh = FXMesh.fromArtifactForOwner(render, {
        textures: texturesForSlots(meshSpec.externalSlots, assets),
        geometries,
        castShadow: meshSpec.castShadow ?? false,
        receiveShadow: meshSpec.receiveShadow ?? false,
        minQuality,
      });
      const entry = { specification: meshSpec, mesh, render, driven: new Set<string>() };
      this.meshes.push(entry);
      this.meshByName.set(meshSpec.name, entry);
      applyTransform(mesh, meshSpec.transform);
      this.add(mesh);
    }
  }

  /** Destroys every emitter and mesh built so far. */
  private destroyContents(): void {
    for (const entry of this.emitters) {
      entry.emitter.destroy();
    }
    this.emitters.length = 0;
    for (const entry of this.meshes) {
      entry.mesh.destroy();
    }
    this.meshes.length = 0;
  }

  private resetTransport(): void {
    this.time = 0;
    this.lastTime = 0;
    this.lastFrame = -1;
    this.ended = false;
    this.drained = false;
    // meshClock is not reset: a mesh's shader runs on monotonic time, so a replay does not jump its
    // phase. The motion baselines are reset, so a restart reports no velocity spike.
    for (const entry of this.emitters) {
      entry.emitter.stop();
      entry.emitter.reset();
    }
    for (const entry of this.meshes) {
      entry.mesh.resetMotion();
    }
  }

  private advance(deltaSeconds: number): void {
    const duration = this.specification.duration;
    let now = this.time + deltaSeconds;
    if (duration > 0 && now >= duration) {
      // The end of the timeline: finish the tail from the pose at its end.
      this.poseAt(duration);
      this.fire(this.lastTime, duration);
      if (!this.looping) {
        // Once through: hold the last frame. Nothing is cleared - what is alive flies on.
        this.lastTime = duration;
        this.time = duration;
        this.ended = true;
        this.dispatchEvent({ type: "finished" });
        return;
      }
      // Loop wrap: run on into the next lap without clearing what is alive - a looping effect
      // never pops at the seam. The pose jumps back to the start, which is no motion: every motion
      // baseline is dropped, or the jump would read as a one-frame velocity spike.
      for (const entry of this.emitters) {
        entry.emitter.loopTimeline();
      }
      for (const entry of this.meshes) {
        entry.mesh.resetMotion();
      }
      now = now % duration;
      this.lastTime = 0;
      this.lastFrame = -1;
    }

    // Pose and values first, events second: a burst spawns from the emitter's pose and parameters
    // at the moment it is called, so this frame's bursts must see this frame's pose - not the one
    // the previous frame left behind.
    this.poseAt(now);
    this.fire(this.lastTime, now);
    this.lastTime = now;
    this.time = now;
  }

  /** Poses every entity at `time` itself, and drives the values of the frame it falls in unless
   *  they already are. */
  private poseAt(time: number): void {
    this.poseEntities(time);
    const frame = frameOfTime(time, this.specification.fps);
    if (frame !== this.lastFrame) {
      this.lastFrame = frame;
      this.driveValues(timeOfFrame(frame, this.specification.fps));
    }
  }

  /** Fires burst/play events whose time lies in `[from, to)` on their owning emitter. */
  private fire(from: number, to: number): void {
    if (to <= from) {
      return;
    }
    for (const { specification, emitter } of this.emitters) {
      for (const event of specification.events) {
        if (event.time < from || event.time >= to) {
          continue;
        }
        fireSpawnAction(emitter, event);
      }
    }
  }

  /**
   * Poses every entity and drives every value at `time`. The root itself is never re-posed here
   * (see {@link FXEffectSpec.transformTracks}) - only emitters/meshes, and only their non-live
   * channels/parameters.
   */
  private driveFrame(time: number): void {
    this.poseEntities(time);
    this.driveValues(time);
  }

  private poseEntities(time: number): void {
    for (const { specification, emitter } of this.emitters) {
      applyTransform(
        emitter,
        sampleTransform(specification.transform, specification.transformTracks, time),
        specification.liveChannels,
      );
    }
    for (const { specification, mesh } of this.meshes) {
      applyTransform(
        mesh,
        sampleTransform(specification.transform, specification.transformTracks, time),
        specification.liveChannels,
      );
    }
  }

  private driveValues(time: number): void {
    for (const entry of this.emitters) {
      this.driveEmitterValues(entry, sampleTracks(entry.specification.tracks, time));
    }
    for (const entry of this.meshes) {
      this.driveMeshValues(entry, sampleTracks(entry.specification.tracks, time));
    }
  }

  private driveEmitterValues(
    entry: FXEffectEmitterEntry,
    values: Map<string, number | number[]>,
  ): void {
    const { behavior } = entry.specification;
    const uniforms: Record<string, number | number[]> = {};
    const bindings: Record<string, number | Float32Array> = {};
    for (const [name, value] of values) {
      writeParameterSlots(entry.renders, behavior, name, value, uniforms, bindings);
      entry.driven.add(name);
    }
    for (const name of [...entry.driven]) {
      if (!values.has(name)) {
        writeParameterBaseline(entry.renders, behavior, name, uniforms, bindings);
        entry.driven.delete(name);
      }
    }
    if (Object.keys(uniforms).length > 0 || Object.keys(bindings).length > 0) {
      entry.emitter.applyValues({ uniforms, bindings });
    }
  }

  private driveMeshValues(entry: FXEffectMeshEntry, values: Map<string, number | number[]>): void {
    const renders = [entry.render];
    const uniforms: Record<string, number | number[]> = {};
    const bindings: Record<string, number | Float32Array> = {};
    for (const [name, value] of values) {
      writeParameterSlots(renders, NO_BEHAVIOR_BINDINGS, name, value, uniforms, bindings);
      entry.driven.add(name);
    }
    for (const name of [...entry.driven]) {
      if (!values.has(name)) {
        writeParameterBaseline(renders, NO_BEHAVIOR_BINDINGS, name, uniforms, bindings);
        entry.driven.delete(name);
      }
    }
    if (Object.keys(uniforms).length > 0) {
      entry.mesh.applyValues(uniforms);
    }
  }
}

/** The effect's pose at a {@link FXEffect.spawnAt} call, and the pose of one emitter in it. */
const spawnMatrix = new Matrix4();
const eventPose = new Object3D();
const eventMatrix = new Matrix4();
const eventPosition = new Vector3();
const eventRotation = new Quaternion();
const eventScale = new Vector3();

/** The origin {@link FXEffect.spawnAt} hands each emitter, refilled per event: an emitter copies
 *  it at the call. */
const emitterOrigin: {
  position: number[];
  quaternion: number[];
  scale: number[];
  velocity: readonly number[] | undefined;
  inherited: ArrayLike<number> | undefined;
} = {
  position: [0, 0, 0],
  quaternion: [0, 0, 0, 1],
  scale: [1, 1, 1],
  velocity: undefined,
  inherited: undefined,
};

/** A spawn from {@link emitterOrigin} after the event's time, refilled per event. */
const pointSpawnOptions: { origin: typeof emitterOrigin; delay: number } = {
  origin: emitterOrigin,
  delay: 0,
};

/**
 * What {@link FXEffect.spawnAt} fires on each emitter of `specification` that is `built`: its
 * timeline events with its pose at each. Checked against every emitter, built or not, so that the
 * answer does not depend on the quality level.
 * @throws When the effect cannot be spawned at a point (see {@link FXEffect.spawnAt}).
 */
function pointSpawnsOf(
  specification: FXEffectSpec,
  built: readonly FXEffectEmitterEntry[],
): readonly FXPointSpawn[] {
  const subject = "FXEffect.spawnAt";
  if (specification.meshes.length > 0) {
    throw new Error(`${subject}: the effect has VFX meshes, which cannot be spawned at a point`);
  }
  const spawns: FXPointSpawn[] = [];
  for (const emitterSpec of specification.emitters) {
    const emitterSubject = `${subject}: emitter "${emitterSpec.name}"`;
    if (emitterSpec.tracks.length > 0) {
      throw new Error(`${emitterSubject} has a value track, which every spawn would share`);
    }
    const moves = emitterSpec.transformTracks.length > 0;
    const section = emitterSpec.ribbon?.section ?? 0;
    for (const event of emitterSpec.events) {
      assertPointAction(event, emitterSubject);
      if (event.kind === "play" && moves) {
        throw new Error(
          `${emitterSubject} moves on the timeline, so its plays cannot spawn at a point`,
        );
      }
      if (
        emitterSpec.ribbon !== undefined &&
        (event.kind === "play" || section === 0 || event.count % section !== 0)
      ) {
        throw new Error(
          `${emitterSubject} draws a ribbon, so each spawn at a point must burst whole sections of it`,
        );
      }
    }
    const entry = built.find((each) => each.specification === emitterSpec);
    if (entry !== undefined && emitterSpec.events.length > 0) {
      spawns.push({
        entry,
        events: emitterSpec.events.map((event) => ({
          event,
          transform: sampleTransform(
            emitterSpec.transform,
            emitterSpec.transformTracks,
            event.time,
          ),
        })),
      });
    }
  }
  return spawns;
}

/** The options of each strip `emitterSpec` has, its render artifact resolved for the tier. */
function stripOptionsOf(
  emitterSpec: FXEffectEmitterSpec,
  isWebGL2: boolean,
): { readonly [K in FXStripKind]?: FXStripOptions[K] } {
  const { trail, ribbon } = emitterSpec;
  return {
    ...(trail === undefined ? {} : { trail: resolveStrip<"trail">(trail, isWebGL2) }),
    ...(ribbon === undefined ? {} : { ribbon: resolveStrip<"ribbon">(ribbon, isWebGL2) }),
  };
}

/** A strip's options from its spec: the same fields, with the render artifact of the tier. */
function resolveStrip<K extends FXStripKind>(
  spec: FXEffectStripSpec<K>,
  isWebGL2: boolean,
): FXStripOptions[K] {
  // `Omit<options, "render">` plus a render artifact is the options, which TypeScript cannot follow
  // through the generic `K`.
  return { ...spec, render: resolveRenderArtifact(spec.render, isWebGL2) } as FXStripOptions[K];
}

/**
 * How the emitter of `emitterSpec` sorts: not at all without a sort interval, nor without drawn
 * particles or with a trail or a ribbon, which win - the editor never exports them together (on
 * the CPU a sort moves particles between the slots a strip follows), so that is a hand-edited or
 * mismatched spec.
 */
function sortOptionsOf(emitterSpec: FXEffectEmitterSpec): FXEmitterSortOptions | undefined {
  if (emitterSpec.sortInterval <= 0) {
    return undefined;
  }
  const conflict =
    emitterSpec.render === undefined
      ? "draws no particles"
      : emitterSpec.trail !== undefined
        ? "has a trail"
        : emitterSpec.ribbon !== undefined
          ? "has a ribbon"
          : undefined;
  if (conflict !== undefined) {
    warnInDevelopment(
      `FXEffect: emitter "${emitterSpec.name}" ${conflict} and has a sortInterval - ` +
        "depth sorting is skipped.",
    );
    return undefined;
  }
  return { fraction: 1 / emitterSpec.sortInterval };
}

/** Throws on a timeline event of `specification` whose rate curve is not valid (see
 *  {@link assertValidRateCurveOf}). */
function assertValidEventRateCurves(specification: FXEffectSpec): void {
  for (const emitter of specification.emitters) {
    for (const event of emitter.events) {
      assertValidRateCurveOf(event, `FXEffect: emitter "${emitter.name}" event`);
    }
  }
}

/**
 * The indices of the emitters some reaction in `specification` listens to, of those `built` - built
 * on the CPU, the only simulation that sees its particles' events. Every reaction is checked, built
 * or not.
 * @throws On a reaction naming an emitter the effect does not have, one naming no particle event,
 *   one on a signal its source does not raise, one that cannot be fired from a point (see {@link assertPointAction}), one whose rate curve
 *   is not valid (see {@link assertValidRateCurveOf}), or one whose
 *   copies do not fit its source's slot and its emitter's inherit layout (see
 *   {@link assertValidInheritCopies}).
 */
function reactionSources(
  specification: FXEffectSpec,
  built: readonly boolean[],
): ReadonlySet<number> {
  const sources = new Set<number>();
  for (const [index, emitter] of specification.emitters.entries()) {
    for (const reaction of emitter.reactions ?? []) {
      if (
        !Number.isInteger(reaction.source) ||
        reaction.source < 0 ||
        reaction.source >= specification.emitters.length
      ) {
        throw new RangeError(
          `FXEffect: emitter "${emitter.name}" reacts to emitter #${String(reaction.source)}, ` +
            "which does not exist",
        );
      }
      const on = reaction.on === undefined ? "death" : asParticleEventType(reaction.on);
      if (on === undefined) {
        throw new Error(
          `FXEffect: emitter "${emitter.name}" reacts on ${JSON.stringify(reaction.on)}, which is no ` +
            "particle event",
        );
      }
      const sourceSignals = specification.emitters[reaction.source].behavior.signals ?? [];
      if (typeof on !== "string" && !sourceSignals.includes(on.signal)) {
        throw new Error(
          `FXEffect: emitter "${emitter.name}" reacts on signal "${on.signal}", which emitter ` +
            `#${String(reaction.source)} does not raise`,
        );
      }
      assertPointAction(reaction, `FXEffect: emitter "${emitter.name}"`);
      assertValidRateCurveOf(reaction, `FXEffect: emitter "${emitter.name}" reaction`);
      // A source is built on the CPU, so its slot is its JS behavior's.
      assertValidInheritCopies(
        reaction.copies ?? [],
        particleSlotLayout(specification.emitters[reaction.source].behavior.buffers).stride,
        emitter.behavior.inherit?.stride ?? 0,
        `FXEffect: emitter "${emitter.name}" reaction copies`,
      );
      if (built[index] && built[reaction.source]) {
        sources.add(reaction.source);
      }
    }
  }
  return sources;
}
