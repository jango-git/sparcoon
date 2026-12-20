import type { Camera, Mesh, WebGLRenderer } from "three";
import { Matrix4, Object3D, Vector3 } from "three";

import type {
  FXBehaviorArtifact,
  FXEmitterTransform,
  FXParticleKernelArtifact,
  FXRenderArtifact,
  FXSimulationSpace,
} from "../artifact/FXArtifact.js";
import type { FXSlotLayout } from "../instancedParticle/FXParticleSlot.js";
import {
  acquireGeometrySource,
  assertDrawableGeometrySource,
} from "../instancedParticle/primitiveGeometry.js";
import {
  assertValidNonNegativeNumber,
  assertValidPositiveInteger,
  assertValidPositiveNumber,
} from "../miscellaneous/asserts.js";
import { FX_ZERO_VECTOR } from "../miscellaneous/math.js";
import {
  assertQualityLevel,
  fxGetQuality,
  type FXQualityLevel,
  qualityCastsShadow,
  qualityIndex,
  qualityReaches,
  qualitySortScale,
  qualitySpawnScale,
} from "../quality/FXQuality.js";
import { FXArtifactMaterial } from "../render/FXArtifactMaterial.js";
import { flushStateResets } from "../render/FXDeferredStateReset.Internal.js";
import { createDrawFrame, type FXDrawFrame } from "../render/FXDrawFrame.Internal.js";
import type { FXUniformValue } from "../render/FXExternalTexture.js";
import type { FXRenderBudget } from "../render/FXRenderBudget.js";
import { FXEmitterStrips } from "../strip/FXEmitterStrips.Internal.js";
import type { FXStripBirth } from "../strip/FXStrip.Internal.js";
import { FX_STRIP_KINDS, type FXStripKind, type FXStripOptions } from "../strip/FXStripOptions.js";
import { FXWorld } from "../world/FXWorld.js";
import type { FXApplyRenderArtifactOptions } from "./FXApplyRenderArtifactOptions.js";
import type { FXBirthAges } from "./FXBirthAges.Internal.js";
import { playBirthAges, spreadBirthAges } from "./FXBirthAges.Internal.js";
import { FXCameraView } from "./FXCameraView.Internal.js";
import type {
  FXApplyValues,
  FXEmissionBasis,
  FXEmitterBurstOptions,
  FXEmitterOptions,
  FXEmitterPlayOptions,
  FXEmitterSort,
  FXEmitterSortOptions,
  FXParticleEventKind,
  FXParticleEventListener,
  FXParticleEventType,
  FXSpawnOrigin,
} from "./FXEmitter.Internal.js";
import {
  asEmissionBasis,
  asParticleEventType,
  assertValidSpawnPose,
  describeParticleEventType,
  EMITTER_DEFAULT_CAST_SHADOW,
  EMITTER_DEFAULT_EXPECTED_CAPACITY,
  EMITTER_DEFAULT_PREWARM_MAX_STEP_COUNT,
  EMITTER_DEFAULT_PREWARM_MIN_STEP_DURATION,
  EMITTER_DEFAULT_RECEIVE_SHADOW,
  EMITTER_DEFAULT_SORT_FRACTION,
  FX_EMISSION_BASES,
  FX_PARTICLE_EVENT_KINDS,
  moveToSpawnPose,
} from "./FXEmitter.Internal.js";
import type { FXEmitterDriver, FXParticleDraw } from "./FXEmitterDriver.Internal.js";
import { FXEmitterPose } from "./FXEmitterPose.Internal.js";
import type { FXAppAssets, FXFromArtifactsOptions } from "./FXFromArtifactsOptions.js";
import { FXGPUEmitterDriver } from "./FXGPUEmitterDriver.Internal.js";
import { assertValidInherited, inheritDefaultsOf } from "./FXInheritance.js";
import { FXJSEmitterDriver } from "./FXJSEmitterDriver.Internal.js";
import { type FXKernelResources, kernelResourcesOf } from "./FXKernelResources.Internal.js";
import type { FXLinkedProgram } from "./FXLinkedProgram.Internal.js";
import { FXParticleEventChannel } from "./FXParticleEventChannel.Internal.js";
import { assertValidRateCurve, type FXRateCurve, meanRateMultiplier } from "./FXRateCurve.js";
import {
  FXSimulationFrame,
  type FXSortEye,
  type FXWorldPose,
  simulationSpaceOf,
} from "./FXSimulationFrame.Internal.js";

/**
 * @internal What {@link FXEmitter.prepare} checked and read: the inputs of an emitter that
 * {@link FXEmitter.build} builds.
 */
export interface FXPreparedEmitter {
  readonly behavior: FXBehaviorArtifact;
  readonly options: FXFromArtifactsOptions;
  readonly capacity: number;
  readonly defaultInherited: Float32Array;
  readonly resources: FXKernelResources;
  readonly gpuResources: FXKernelResources;
}

/**
 * A particle emitter: one instanced draw. A behavior artifact simulates the particles and a render
 * artifact draws them (optional, an emitter may draw only a strip). Built and ticked by {@link
 * FXEffect}, reached through {@link FXEffect.getEmitter}.
 *
 * A facade over one {@link FXEmitterDriver}, JS or GPU, chosen once by {@link fromArtifacts}. It
 * owns the backend-independent parts: scheduling, the births queue, event listeners, sort timing,
 * motion tracking and the material. Its strips (a trail, a ribbon, each with its own material) are
 * an `FXEmitterStrips`. The material and each strip can be replaced in place with {@link
 * applyRenderArtifact} and {@link applyStripArtifact}.
 */
export class FXEmitter extends Object3D {
  /** The camera this emitter sorts from and reads the scene depth of (see
   *  {@link FXEmitterOptions.camera}). Without one it keeps its last order and reads no depth. */
  public camera: Camera | undefined;
  /** How this emitter sorts its particles back to front; `undefined` when it was built without
   *  `sort` (see {@link FXEmitterOptions.sort}). */
  public readonly sort: FXEmitterSort | undefined;
  /** The lowest quality level it is shown at (see `fxSetQuality`). Below it the emitter clears its
   *  particles and spawns none, while its scheduled plays and bursts run out their time. */
  public minQuality: FXQualityLevel;

  private readonly world: FXWorld;
  private readonly driver: FXEmitterDriver;
  // The view of `camera` its GPU kernel reads the scene depth through; `undefined` when it reads
  // none.
  private readonly cameraView: FXCameraView | undefined;
  // Not readonly: applyRenderArtifact replaces it wholesale on a successful render-only swap.
  // Never name this `material`: `private` exists only in TypeScript, and three treats any object
  // in the scene with a truthy `.material` as drawable - `renderer.compile()` would try to build a
  // program for this non-three material on an object with no geometry, and crash.
  // `undefined` while the emitter does not draw its particles.
  private particleDraw: FXParticleDraw | undefined;
  // The optional strips through the particles; each replaced wholesale by applyStripArtifact.
  private readonly strips: FXEmitterStrips;
  // The last value applyValues set per parameter, for a material swapped in later
  // (applyRenderArtifact, applyStripArtifact) to start from the values its parameters are being
  // driven with, not its baked ones.
  private readonly appliedUniforms: Record<string, FXUniformValue> = {};
  // Filled in place for each material each tick (see advanceMaterial).
  private readonly drawFrame: FXDrawFrame = createDrawFrame();

  private nextHandler = 0;
  // The schedule - what will spawn later: delayed bursts and plays, each with its handler. `stop`
  // cancels it; `loopTimeline` cancels the part that follows this emitter's pose (no `origin`).
  private readonly pendingBursts: {
    handler: number;
    count: number;
    delay: number;
    origin: FXBirthOrigin | undefined;
  }[] = [];
  private readonly activePlays: FXActivePlay[] = [];
  // Births that are due and wait for this emitter's tick to seed them, in call order - the only way
  // particles are born (see tick). Not cancellable: only `reset` drops them.
  private readonly dueBirths: FXDueBirth[] = [];
  // Nothing alive and nothing to fade: true from construction and after `settle` until the next
  // birth.
  private settled = true;
  // See FXEmitterOptions.maxLifetime. Advanced at the start of a tick, before its births zero it,
  // so no particle is older than it.
  private readonly maxLifetime: number | undefined;
  private sinceLastBirth = 0;

  // What a birth no reaction spawned inherits (see FXInheritLayout).
  private readonly defaultInherited: Float32Array;

  // Each kind of particle event: its listeners, and the events ticks found, handed out after the
  // whole world ticked (afterWorldTick).
  private readonly events: Readonly<Record<FXParticleEventKind, FXParticleEventChannel>>;
  // Each signal of its behavior, by its index in the driver's `signals`.
  private readonly signalChannels: readonly FXParticleEventChannel[];
  // Every channel above.
  private readonly eventChannels: readonly FXParticleEventChannel[];
  // This tick's births at a pose other than its own, seeded after its pass (reused per tick).
  private readonly birthsElsewhere: FXDueBirth[] = [];

  private sortingAccumulator = 0;
  /** The quality level of the latest tick. */
  private level: FXQualityLevel = fxGetQuality();
  /** Whether {@link minQuality} showed the emitter at {@link level}. */
  private shown = true;
  private readonly sortingCameraWorldPosition = new Vector3();

  /** Where the emitter is and how it moves, as its kernels take it. */
  private readonly pose: FXEmitterPose;
  /** The space its particles are simulated in, as of the latest tick: what every pose handed to
   *  the driver, the materials' motion, the events and the sort camera are converted by. */
  private readonly simulation: FXSimulationFrame;

  // What each tick hands its strips, filled in place: a birth from this emitter's pose is always
  // from its transform, with what a play's births inherit.
  private readonly stripFrame: { deltaTime: number; birth: FXStripBirth | undefined } = {
    deltaTime: 0,
    birth: undefined,
  };
  private readonly stripBirth: FXStripBirth;

  /** Whether its meshes draw even with nothing alive, from startWarmUp to finishWarmUp. */
  private warmingUp = false;

  private destroyed = false;

  /** @internal Use {@link FXEmitter.fromArtifacts}. */
  private constructor(
    driver: FXEmitterDriver,
    draw: FXParticleDraw | undefined,
    options: Partial<FXEmitterOptions>,
    world: FXWorld,
    limits: FXRenderBudget | undefined,
    defaultInherited: Float32Array,
    cameraView: FXCameraView | undefined,
    simulationSpace: FXSimulationSpace,
  ) {
    super();
    this.world = world;
    this.cameraView = cameraView;
    this.defaultInherited = defaultInherited;
    this.simulation = new FXSimulationFrame(simulationSpace);
    this.pose = new FXEmitterPose(driver.mesh, world);
    this.stripBirth = {
      transform: this.simulation.tickPose,
      inherited: defaultInherited,
    };
    const channel = (kind: FXParticleEventKind): FXParticleEventChannel =>
      new FXParticleEventChannel(driver.slot, this.simulation, (sink) => {
        driver.watch(kind, sink);
      });
    this.events = { birth: channel("birth"), death: channel("death") };
    this.signalChannels = driver.signals.map(
      (name, index) =>
        new FXParticleEventChannel(driver.slot, this.simulation, (sink) => {
          driver.watchSignal(index, sink);
        }),
    );
    this.eventChannels = [this.events.birth, this.events.death, ...this.signalChannels];
    this.driver = driver;
    this.particleDraw = draw;
    this.strips = new FXEmitterStrips(this, driver, limits);

    // Every check that can throw comes first, before this emitter owns anything of its own (the
    // caller, build, releases the driver it handed in). The options were checked by prepare.
    this.assertCanSpawn("FXEmitter.constructor");
    this.maxLifetime = options.maxLifetime;
    this.minQuality = options.minQuality ?? "low";
    this.camera = options.camera;
    this.sort = options.sort === undefined ? undefined : sortOf(options.sort);

    this.applyShadows(options);

    // The strips go after the particles (see FXEmitterStrips).
    this.add(this.mesh);
    this.world.registerObject(this);
  }

  /** Whether the emitter has nothing alive, drawn or scheduled, and skips its ticks until its next
   *  birth. */
  public get isSettled(): boolean {
    return this.settled && !this.hasScheduledBirths();
  }

  /**
   * Live particle count on the JS backend. On the GPU backend the live count is not visible to the
   * CPU, so this is `capacity`.
   */
  public get particleCount(): number {
    return this.driver.particleCount;
  }

  /** The fixed ring size (`expectedCapacity`), the same on both backends - never grows. */
  public get particleCapacity(): number {
    return this.driver.particleCapacity;
  }

  /**
   * Particles lost to the fixed ring since this emitter was built: a birth overwrites the slot at
   * the cursor whether its particle is live or not, so this counts the live particles a birth
   * overwrote - each died early - plus births beyond capacity in a single burst. A capacity
   * diagnostic: nonzero means `expectedCapacity` is smaller than the spawn rate times the longest
   * lifetime (bursts included); a development build also warns once, on the first one. `undefined`
   * on a GPU-driven emitter, whose slot occupancy is not visible to the CPU (its ring overwrites
   * the same way).
   */
  public get particleOverflowCount(): number | undefined {
    return this.driver.particleOverflowCount;
  }

  /**
   * What a birth of this emitter inherits when no reaction hands it anything (see
   * `FXSpawnOrigin.inherited`): the behavior's `inherit` defaults, as many floats as its layout.
   */
  public get inheritDefaults(): ArrayLike<number> {
    return this.defaultInherited;
  }

  /** The particle slot this emitter simulates: what {@link FXParticleEvent.slot} lays out. */
  public get particleSlot(): FXSlotLayout {
    return this.driver.slot;
  }

  /** Whether {@link onParticleEvent} works here: a CPU-driven emitter's particles' births and
   *  deaths are seen, a GPU-driven one's never leave the GPU. */
  public get reportsParticleEvents(): boolean {
    return this.driver.reportsEvents;
  }

  /** The names of the signals its behavior raises for {@link onParticleEvent}. */
  public get particleSignals(): readonly string[] {
    return this.driver.signals;
  }

  /** Whether this emitter draws its particles: built or swapped with a render artifact for them. */
  public get drawsParticles(): boolean {
    return this.particleDraw !== undefined;
  }

  /**
   * What the driver logged for a program of its GPU simulation it rejected, or `undefined` while
   * none is rejected or they are still building. Never waits for a build. Without its kernel the
   * emitter spawns and draws no particles; without its sort it draws them unsorted.
   */
  public get simulationFailure(): string | undefined {
    for (const program of this.driver.programs) {
      const failure = program.failure;
      if (failure !== undefined) {
        return failure;
      }
    }
    return undefined;
  }

  /** @internal The raw WebGL programs its simulation runs, building or built. */
  public get simulationPrograms(): readonly FXLinkedProgram[] {
    return this.driver.programs;
  }

  private get mesh(): Mesh {
    return this.driver.mesh;
  }

  /**
   * Builds an emitter into `world` from precompiled artifacts. For editor tooling
   * (`sparcoon/editor`). Games run whole projects through {@link FXEffect}.
   */
  public static fromArtifacts(
    behavior: FXBehaviorArtifact,
    options: FXFromArtifactsOptions = {},
    world: FXWorld = FXWorld.getDefault(),
  ): FXEmitter {
    return FXEmitter.build(FXEmitter.prepare(behavior, options, "FXEmitter.fromArtifacts"), world);
  }

  /**
   * @internal Checks the options of an emitter and reads the assets its kernels sample, building
   * nothing and joining no world, so that a caller building several emitters can check them all
   * first. `subject` names the caller in an asset error.
   * @throws When an option is invalid, or an asset is missing or cannot be read.
   */
  public static prepare(
    behavior: FXBehaviorArtifact,
    options: FXFromArtifactsOptions,
    subject: string,
  ): FXPreparedEmitter {
    const capacity = options.expectedCapacity ?? EMITTER_DEFAULT_EXPECTED_CAPACITY;
    const defaultInherited = inheritDefaultsOf(
      behavior.inherit,
      "FXEmitter.fromArtifacts.behavior.inherit",
    );
    // The fixed ring size on both backends, checked in every build (once per emitter, never per
    // frame): zero would wrap the cursor to NaN, and a fractional length is a RangeError far
    // from its cause.
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(
        `FXEmitter.fromArtifacts.options.expectedCapacity: expected an integer >= 1, got ${String(capacity)}`,
      );
    }

    if (options.sort !== undefined) {
      assertValidSort(options.sort, options);
    }
    const cameraUse = cameraUseOf(options);
    if (cameraUse !== undefined && options.camera === undefined) {
      throw new Error(
        `FXEmitter.fromArtifacts.options: an emitter that ${cameraUse} needs a camera`,
      );
    }
    if (options.maxLifetime !== undefined) {
      assertValidNonNegativeNumber(
        options.maxLifetime,
        "FXEmitter.fromArtifacts.options.maxLifetime",
      );
    }
    assertQualityLevel(options.minQuality ?? "low", "FXEmitter.fromArtifacts.options.minQuality");
    const space = simulationSpaceOf(behavior);
    assertRenderSpace(options.particles, space, "FXEmitter.fromArtifacts.options.particles");
    assertDrawableGeometrySource(options.particles?.geometry, options.geometries ?? {}, subject);
    for (const kind of FX_STRIP_KINDS) {
      assertRenderSpace(options[kind]?.render, space, `FXEmitter.fromArtifacts.options.${kind}`);
    }

    // A missing or unreadable asset throws on either backend.
    const assets: FXAppAssets = {
      geometries: options.geometries ?? {},
      meshes: options.meshes ?? {},
      volumes: options.volumes ?? {},
    };
    return {
      behavior,
      options,
      capacity,
      defaultInherited,
      resources: kernelResourcesOf(behavior, assets, subject),
      gpuResources:
        options.gpuKernel === undefined
          ? {}
          : kernelResourcesOf(options.gpuKernel, assets, subject),
    };
  }

  /**
   * @internal Builds the emitter `prepared` describes into `world`. What can still throw here comes
   * from the artifacts themselves, and a throw releases what was built.
   */
  public static build(prepared: FXPreparedEmitter, world: FXWorld): FXEmitter {
    const { behavior, options, capacity, defaultInherited, resources, gpuResources } = prepared;
    const cameraView = readsSceneDepth(options) ? new FXCameraView() : undefined;
    const draw = particleDrawOf(options.particles, options.textures, options.geometries ?? {});

    // The one place this emitter's backend is chosen, ever (never switched mid-playback). A GPU
    // that cannot hold the kernel (its slot, texture units or resources) falls back to the
    // mandatory JS artifact in place. A program the driver rejects is known only once it has
    // built, after this choice: that simulation then runs no pass (see simulationFailure).
    let driver: FXEmitterDriver | undefined;
    if (options.gpuKernel !== undefined && options.renderer !== undefined) {
      try {
        driver = new FXGPUEmitterDriver({
          kernel: options.gpuKernel,
          renderer: options.renderer,
          draw,
          capacity,
          resources: gpuResources,
          poses: world.objectPoses,
          view: cameraView,
          sorted: options.sort !== undefined,
          simulationSpace: simulationSpaceOf(behavior),
        });
      } catch (error) {
        console.warn(
          "FXEmitter: GPU (transform-feedback) behavior setup failed at runtime; falling back " +
            "to the JS behavior artifact for this emitter.",
          error,
        );
      }
    }
    try {
      driver ??= new FXJSEmitterDriver(behavior, draw, capacity, resources, world.objectPoses);
    } catch (error) {
      releaseParticleDraw(draw);
      throw error;
    }

    // Everything built so far owns GPU resources: a throw from here on releases them.
    let emitter: FXEmitter;
    try {
      emitter = new FXEmitter(
        driver,
        draw,
        options,
        world,
        deviceLimits(options.renderer),
        defaultInherited,
        cameraView,
        simulationSpaceOf(behavior),
      );
    } catch (error) {
      destroyDriver(driver, draw);
      throw error;
    }
    try {
      for (const kind of FX_STRIP_KINDS) {
        emitter.strips.replace(kind, options[kind], options.textures ?? {});
      }
    } catch (error) {
      emitter.destroy();
      throw error;
    }
    emitter.updateVisibility();
    return emitter;
  }

  /**
   * Whether this emitter draws a strip of `kind` through its particles - not one it was given but
   * skipped, past what the renderer's GPU offers (see {@link fromArtifacts}).
   */
  public hasStrip(kind: FXStripKind): boolean {
    return this.strips.has(kind);
  }

  /**
   * @internal Ticks this emitter one frame. Driven by {@link FXWorld.update}, which advances the
   * shared clock once and passes it in as `elapsedTime`.
   */
  public onWorldTick(deltaTime: number, elapsedTime: number): void {
    if (!this.onRendering(deltaTime)) {
      return;
    }
    // The pose the tick read: the particles' mesh's, and each strip's own.
    if (this.particleDraw !== undefined) {
      this.advanceMaterial(
        this.particleDraw.material,
        deltaTime,
        elapsedTime,
        this.pose.latest.worldMatrix,
      );
    }
    for (const strip of this.strips.all) {
      // Its parents' matrices are this tick's already (the tick read the emitter's pose).
      strip.mesh.updateWorldMatrix(false, false);
      this.advanceMaterial(
        strip.artifactMaterial,
        deltaTime,
        elapsedTime,
        strip.mesh.matrixWorld.elements,
      );
    }
  }

  /** Unregisters, removes from the scene, disposes mesh and material. Idempotent. */
  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;

    this.world.unregisterObject(this);

    // Drop scheduled work so nothing references the driver's buffers after teardown.
    this.pendingBursts.length = 0;
    this.activePlays.length = 0;
    this.dueBirths.length = 0;
    for (const channel of this.eventChannels) {
      channel.destroy();
    }

    // The material owns no per-emitter GPU resources; the driver teardown disposes the instanced
    // geometry and the mounted material (plus, for a GPU-driven emitter, the compiled program+VAO)
    // - not the depth material, which this emitter built and so releases itself.
    this.mesh.customDepthMaterial?.dispose();
    this.mesh.customDepthMaterial = undefined;
    this.strips.destroy();
    destroyDriver(this.driver, this.particleDraw);

    this.removeFromParent();
  }

  /**
   * Spawns `count` particles on this emitter's next tick, or after `options.delay`. Every birth is
   * seeded in a tick, after its update: a newborn is not updated in the tick it is born in, on
   * either backend. An undelayed burst spawns from this emitter's pose at the moment of the call -
   * so moving the emitter between two bursts of one frame spawns them in two places - or from
   * `options.origin`; parameter values are those of the tick. A delayed burst spawns from the pose
   * of the tick it expires on, or from its origin.
   *
   * Below the `"high"` quality level the count is thinned to that level's share, rounded, and never
   * below one particle (see {@link FXEmitterBurstOptions.scaleByQuality}). An emitter that draws a
   * ribbon is never thinned: its births are the ribbon's points.
   * @returns Handler for {@link stop} to cancel a pending delayed burst.
   */
  public burst(count: number, options: Partial<FXEmitterBurstOptions> = {}): number {
    // Whole particles only: a fractional count sets a fractional `instanceCount`.
    assertValidPositiveInteger(count, "FXEmitter.burst.count");
    this.assertCanSpawn("FXEmitter.burst");
    const delay = options.delay ?? 0;
    assertValidNonNegativeNumber(delay, "FXEmitter.burst.options.delay");
    if (options.origin !== undefined) {
      this.assertValidOrigin(options.origin, "FXEmitter.burst.options.origin");
    }
    if (this.destroyed) {
      return DEAD_HANDLER;
    }
    const handler = this.nextHandler++;
    const origin = options.origin === undefined ? undefined : this.birthOrigin(options.origin);
    const born =
      (options.scaleByQuality ?? true) ? Math.max(1, Math.round(count * this.spawnScale())) : count;

    if (delay <= 0) {
      this.dueBirths.push({
        count: born,
        matrix: origin === undefined ? [...this.pose.now().worldMatrix] : undefined,
        origin,
      });
    } else {
      this.pendingBursts.push({ handler, count: born, delay, origin });
    }

    return handler;
  }

  /**
   * Starts continuous emission at `rate` particles per second, or per world unit the emitter
   * travels (`options.over`), from this emitter's pose as each tick finds it, or from
   * `options.origin` for the whole play. Following the pose, every tick after its first emitting
   * one spreads its births over it: each as old as how long before the tick's end it fell, from
   * where the emitter stood then, so a fast emitter leaves an even stream rather than one clump a
   * tick.
   *
   * Below the `"high"` quality level the rate is thinned to that level's share, as a burst's count
   * is (see {@link burst}), from tick to tick: a level set while it plays changes it at once.
   *
   * With `options.rateCurve` the rate is multiplied by the curve at the point of the duration the
   * play has reached, averaged over each tick.
   * @returns Handler for {@link stop} to cancel.
   */
  public play(rate: number, options: Partial<FXEmitterPlayOptions> = {}): number {
    assertValidPositiveNumber(rate, "FXEmitter.play.rate");
    if (options.delay !== undefined) {
      assertValidNonNegativeNumber(options.delay, "FXEmitter.play.options.delay");
    }
    // Checked at runtime too: a plain-JS host can pass any string.
    const over = asEmissionBasis(options.over ?? "time");
    if (over === undefined) {
      throw new Error(
        `FXEmitter.play.options.over: expected one of ${FX_EMISSION_BASES.map((basis) => `"${basis}"`).join(", ")}`,
      );
    }
    if (options.origin !== undefined) {
      if (over === "distance") {
        throw new Error(
          "FXEmitter.play: a play over distance follows the emitter's pose, so it takes no origin",
        );
      }
      this.assertValidOrigin(options.origin, "FXEmitter.play.options.origin");
    }
    const duration = options.duration ?? Infinity;
    if (options.rateCurve !== undefined) {
      assertValidRateCurve(options.rateCurve, duration, "FXEmitter.play.options");
    }
    this.assertCanSpawn("FXEmitter.play");
    if (this.destroyed) {
      return DEAD_HANDLER;
    }
    const handler = this.nextHandler++;

    this.activePlays.push({
      handler,
      rate,
      over,
      duration,
      rateCurve: options.rateCurve,
      elapsed: 0,
      accumulator: 0,
      delay: options.delay ?? 0,
      origin: options.origin === undefined ? undefined : this.birthOrigin(options.origin),
      scaled: options.scaleByQuality ?? true,
    });

    return handler;
  }

  /**
   * Calls `listener` for each `type` event of this emitter's particles, after every emitter of
   * this world has ticked (so a listener spawning elsewhere does it the same way whatever order
   * the emitters tick in: the births land on the next tick). Watching costs a copy of each
   * event's slot, and for deaths and signals also a copy of the particle positions per tick, while
   * any listener of that type is attached.
   *
   * - `"birth"`: once per particle born alive, however its birth came about (a burst, a play, a
   *   reaction).
   * - `"death"`: once per particle that dies of age or is killed by its behavior's update (`kill`).
   *   A particle a birth overwrites in a full ring, or one {@link reset} clears, does not die. A
   *   particle its behavior's spawn kills is neither born nor dies.
   * - `{ signal: name }`: once per update in which a live particle raises the signal `name` of its
   *   behavior ({@link particleSignals}).
   *
   * None is reported for the particles of {@link prewarm}.
   * @returns Detaches `listener`.
   * @throws On a type that is none of these, or a signal its behavior does not raise. On a
   *   GPU-driven emitter (see {@link reportsParticleEvents}): its particles' state lives on the
   *   GPU, and reading it back would stall the pipeline. Build an event source without a GPU
   *   kernel.
   */
  public onParticleEvent(type: FXParticleEventType, listener: FXParticleEventListener): () => void {
    // Checked at runtime too: a plain-JS host can pass anything.
    const checked = asParticleEventType(type);
    if (checked === undefined) {
      throw new Error(
        `FXEmitter.onParticleEvent: expected one of ${FX_PARTICLE_EVENT_KINDS.join(", ")} ` +
          `or { signal: name }, got ${JSON.stringify(type)}`,
      );
    }
    if (!this.driver.reportsEvents) {
      throw new Error(
        `FXEmitter.onParticleEvent: a GPU-driven emitter cannot report its particles' ` +
          `${describeParticleEventType(checked)} events - build it without a gpuKernel`,
      );
    }
    const channel = this.channelOf(checked);
    if (channel === undefined) {
      throw new Error(
        `FXEmitter.onParticleEvent: its behavior raises no ${describeParticleEventType(checked)}` +
          (this.driver.signals.length === 0
            ? ""
            : `. It raises ${this.driver.signals.map((name) => `"${name}"`).join(", ")}`),
      );
    }
    if (this.destroyed) {
      return NO_OP;
    }
    return channel.listen(listener);
  }

  /**
   * @internal Hands this tick's particle events to their {@link onParticleEvent} listeners:
   * signals, then deaths, then births, as a tick produces them. Driven by {@link FXWorld.update}
   * after every object of the world ticked.
   */
  public afterWorldTick(): void {
    for (const channel of this.signalChannels) {
      channel.dispatch();
    }
    this.events.death.dispatch();
    this.events.birth.dispatch();
  }

  /**
   * Stops an active play or pending burst by handler; stops all when called with no arguments.
   * @returns `true` if anything was stopped.
   */
  public stop(handler?: number): boolean {
    if (this.destroyed) {
      return false;
    }
    if (handler === undefined) {
      const hadAnything = this.pendingBursts.length > 0 || this.activePlays.length > 0;
      this.pendingBursts.length = 0;
      this.activePlays.length = 0;
      return hadAnything;
    }
    // An undelayed burst is due already (dueBirths): there is nothing left of it to cancel.

    const burstIndex = this.pendingBursts.findIndex((b) => b.handler === handler);
    if (burstIndex !== -1) {
      this.pendingBursts.splice(burstIndex, 1);
      return true;
    }

    const playIndex = this.activePlays.findIndex((play) => play.handler === handler);
    if (playIndex !== -1) {
      this.activePlays.splice(playIndex, 1);
      return true;
    }

    return false;
  }

  /**
   * Simulates forward in time to avoid a cold-start on frame 0.
   * @param stepDuration - Maximum step size in seconds. Defaults to `1/60`.
   */
  public prewarm(duration: number, stepDuration = EMITTER_DEFAULT_PREWARM_MIN_STEP_DURATION): void {
    assertValidPositiveNumber(duration, "FXEmitter.prewarm.duration");
    assertValidPositiveNumber(stepDuration, "FXEmitter.prewarm.stepDuration");
    if (this.destroyed) {
      // Ticking a destroyed emitter would fire pending bursts and mutate disposed geometry.
      return;
    }
    const stepCount = Math.min(
      duration / Math.max(stepDuration, EMITTER_DEFAULT_PREWARM_MIN_STEP_DURATION),
      EMITTER_DEFAULT_PREWARM_MAX_STEP_COUNT,
    );
    const step = duration / stepCount;
    let remaining = duration;

    try {
      while (remaining > 0) {
        const deltaTime = Math.min(remaining, step);
        this.tick(deltaTime);
        remaining -= deltaTime;
      }
      this.afterTick();
    } finally {
      // Outside the world's tick, so its reset is this call's to make.
      flushStateResets();
    }
    // Births and deaths of a simulated past are not events: nothing should spawn where they
    // happened.
    for (const channel of this.eventChannels) {
      channel.clearPending();
    }
  }

  /**
   * @internal Readies this emitter's first draw for `FXEffect.compile`. Runs each pass of its own
   * GPU simulation once, then shows its particles and strips, each drawing at least one dead slot
   * or segment, until {@link finishWarmUp}. Nothing shows, but every draw happens, and so does
   * what a graphics driver builds when a draw first runs. No particle is born, killed or changed.
   * The passes leave three's state stale (see `deferStateReset`).
   */
  public startWarmUp(): void {
    if (this.destroyed) {
      return;
    }
    const eye = this.sort === undefined ? undefined : this.sortEye();
    this.driver.runWarmUpPasses(this.simulation.tickPose, this.defaultInherited, eye);
    this.warmingUp = true;
    this.driver.setDrawsWhileEmpty(true);
    this.strips.setDrawsWhileEmpty(true);
    this.updateVisibility();
  }

  /** @internal Ends what {@link startWarmUp} started: its meshes draw what they hold again. */
  public finishWarmUp(): void {
    if (this.destroyed || !this.warmingUp) {
      return;
    }
    this.warmingUp = false;
    this.driver.setDrawsWhileEmpty(false);
    this.strips.setDrawsWhileEmpty(false);
    this.updateVisibility();
  }

  /**
   * Kills all live particles and cancels all active plays and pending bursts. Until the next birth
   * the emitter then has nothing to simulate, and skips its ticks.
   */
  public reset(): void {
    if (this.destroyed) {
      return;
    }
    this.pendingBursts.length = 0;
    this.activePlays.length = 0;
    this.dueBirths.length = 0;
    for (const channel of this.eventChannels) {
      channel.clear();
    }
    this.settle();
    // A restarted effect should not report a teleport spike from wherever the emitter was last
    // posed - drop the velocity/angular-velocity baseline along with the particles.
    this.pose.forgetMotion();
  }

  /**
   * For a timeline that loops back to its start - {@link FXEffect}'s own, or a tool's that drives
   * the emitter itself: cancels the active plays and pending bursts that follow this emitter's
   * pose, and forgets the motion baseline - the pose jumps from the lap's end to its start, which
   * is no motion - but leaves live particles to finish their lives, so the loop runs on seamlessly
   * (unlike {@link reset}, which clears them). Bursts already due, and plays and bursts at an
   * origin, do not depend on the emitter's pose and run on as well.
   */
  public loopTimeline(): void {
    if (this.destroyed) {
      return;
    }
    removeWhere(this.pendingBursts, (pending) => pending.origin === undefined);
    removeWhere(this.activePlays, (play) => play.origin === undefined);
    this.pose.forgetMotion();
  }

  /**
   * Sets parameter values by name in uniform and binding slots, read from the next frame. An
   * unknown name is ignored. Never recompiles: a structural edit needs a new {@link fromArtifacts}.
   *
   * @throws When an external texture is of a variant its slot was not built with (see {@link
   * FXExternalTexture}). The particles, the strips and the values a later material starts from are
   * then all left as they were.
   */
  public applyValues(values: FXApplyValues): void {
    if (this.destroyed) {
      return;
    }
    const { uniforms } = values;
    // Each material with its own values, by kind (particles, trail, ribbon).
    const owned: readonly (readonly [
      FXArtifactMaterial | undefined,
      FXApplyValues["particleMaterial"],
    ])[] = [
      [this.particleDraw?.material, values.particleMaterial],
      [this.strips.material("trail"), values.trailMaterial],
      [this.strips.material("ribbon"), values.ribbonMaterial],
    ];
    // Every material checked before any changes, and before the parameters are kept for a later
    // swap: a rejected edit must not leave one material out of step or poison a swap.
    for (const [material, own] of owned) {
      for (const each of [uniforms, own]) {
        if (each !== undefined) {
          material?.assertUniformValues(each);
        }
      }
    }
    if (uniforms !== undefined) {
      Object.assign(this.appliedUniforms, uniforms);
    }
    for (const [material, own] of owned) {
      // One parameter namespace per emitter: a name several graphs declare drives them all.
      if (uniforms !== undefined) {
        material?.applyUniformValues(uniforms);
      }
      if (own !== undefined) {
        material?.applyUniformValues(own);
      }
    }
    if (values.bindings !== undefined) {
      this.driver.applyBindingValues(values.bindings);
    }
  }

  /**
   * Replaces the render half in place (shader, geometry, shadow flags), or stops (`undefined`) or
   * starts drawing the particles. The driver, particle buffers, instance count and schedule are
   * untouched, so a running effect is not reset.
   *
   * The buffers depend on the behavior alone, so a render reading an attribute nothing writes still
   * applies in place (it reads as zero, with no buffer - see `particleLayout`).
   *
   * @throws If the new render artifact reads an attribute at another width than this emitter's
   * behavior writes it (see {@link FXEmitterDriver.applyRenderArtifact}), or on `undefined` when
   * this emitter sorts. This emitter is left exactly as it was before the call in that case.
   */
  public applyRenderArtifact(
    render: FXRenderArtifact | undefined,
    options: FXApplyRenderArtifactOptions = {},
  ): void {
    if (this.destroyed) {
      return;
    }
    if (render === undefined && this.sort !== undefined) {
      throw new Error("FXEmitter.applyRenderArtifact: an emitter that sorts draws its particles");
    }
    assertRenderSpace(render, this.simulation.space, "FXEmitter.applyRenderArtifact.render");
    assertDrawableGeometrySource(
      render?.geometry,
      options.geometries ?? {},
      "FXEmitter.applyRenderArtifact",
    );
    const draw = particleDrawOf(render, options.textures, options.geometries ?? {});
    if (draw !== undefined && render !== undefined) {
      this.carryParameters(draw.material, render);
    }
    // Throws (leaving this emitter untouched) before anything below mutates it - see this
    // method's own @throws doc.
    try {
      this.driver.applyRenderArtifact(draw);
    } catch (error) {
      releaseParticleDraw(draw);
      throw error;
    }
    releaseParticleDraw(this.particleDraw);
    this.particleDraw = draw;
    this.updateVisibility();

    const previousDepthMaterial = this.mesh.customDepthMaterial;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.customDepthMaterial = undefined;
    this.applyShadows(options);
    previousDepthMaterial?.dispose();
  }

  /**
   * Replaces this emitter's strip of `kind` - or removes it (`undefined`) - leaving the particles,
   * their simulation and the playback schedule untouched. A new trail starts empty and fills in
   * from the next tick on; a new ribbon draws the particles alive from the next tick on. Either
   * starts with every uniform value {@link applyValues} has set on this emitter (those its graph
   * declares) carried over - a driven parameter keeps its value across the swap, as the particle
   * material's does (see {@link applyRenderArtifact}). For tooling (the editor swaps a strip on an
   * edit of its graph); an exported effect builds its strips once in {@link fromArtifacts}.
   * @throws On an emitter that sorts, or when the new strip cannot be built; the current strip is
   *   then left in place.
   */
  public applyStripArtifact<K extends FXStripKind>(
    kind: K,
    options: FXStripOptions[K] | undefined,
    textures: FXFromArtifactsOptions["textures"] = {},
  ): void {
    if (this.destroyed) {
      return;
    }
    if (options !== undefined && this.sort !== undefined) {
      throw new Error(`FXEmitter.applyStripArtifact: an emitter that sorts cannot have a ${kind}`);
    }
    assertRenderSpace(options?.render, this.simulation.space, "FXEmitter.applyStripArtifact");
    this.strips.replace(kind, options, textures, (strip) => {
      if (options !== undefined) {
        this.carryParameters(strip.artifactMaterial, options.render);
      }
    });
    this.updateVisibility();
  }

  // The shadow flags `options` ask for, on a mesh that has none yet. Only drawn particles cast or
  // receive one; the second (depth) ShaderMaterial is paid for only when a cast shadow is asked
  // for at a quality level that casts it. `frustumCulled` is already false on the mesh, so the
  // shadow pass's frustum check is a no-op just like the color pass.
  private applyShadows(options: Partial<FXEmitterOptions>): void {
    if (this.particleDraw === undefined) {
      return;
    }
    this.mesh.receiveShadow = options.receiveShadow ?? EMITTER_DEFAULT_RECEIVE_SHADOW;
    if ((options.castShadow ?? EMITTER_DEFAULT_CAST_SHADOW) && qualityCastsShadow(fxGetQuality())) {
      this.mesh.castShadow = true;
      this.mesh.customDepthMaterial = this.particleDraw.material.buildThreeDepthMaterial(
        this.driver.layout,
      );
    }
  }

  /**
   * Starts `material`, swapped in for `render`, from the parameters this emitter is driven with,
   * not the artifact's: a driven parameter keeps its value across the swap. Not its external
   * textures: the swap binds those afresh, and an older value of another variant (a region where a
   * whole texture is bound now) could not even be written.
   */
  private carryParameters(material: FXArtifactMaterial, render: FXRenderArtifact): void {
    material.applyUniformValues(withoutExternalUniforms(render, this.appliedUniforms));
  }

  /** This tick's draw inputs for one of this emitter's materials, drawn with `modelMatrix`. */
  private advanceMaterial(
    material: FXArtifactMaterial,
    deltaTime: number,
    elapsedTime: number,
    modelMatrix: ArrayLike<number>,
  ): void {
    const frame = this.drawFrame;
    frame.time = elapsedTime;
    frame.deltaTime = deltaTime;
    frame.modelMatrix = modelMatrix;
    frame.simulationMatrix = this.simulation.simulationMatrix;
    frame.simulationMotion = this.simulation.simulationMotion;
    const motion = this.simulation.tickPose;
    // Always length 3 (see its declaration).
    frame.objectVelocity = motion.velocity as [number, number, number];
    frame.objectAngularVelocity = motion.angularVelocity as [number, number, number];
    frame.quality = qualityIndex(this.level);
    material.advance(frame);
  }

  // Throws when the behavior artifact cannot seed births. Checked at the scheduling points, NOT in
  // the frame tick - a throw from the world tick would take the host's render loop down.
  private assertCanSpawn(context: string): void {
    if (!this.driver.canSpawn) {
      throw new Error(`${context}: this behavior artifact cannot seed births (update-only)`);
    }
  }

  /**
   * Advances the emitter `deltaTime` seconds. A settled emitter sleeps instead: it reads nothing,
   * its pose and motion included, until a birth wakes it. Returns whether it was awake.
   */
  private tick(deltaTime: number): boolean {
    if (this.isSettled) {
      this.pose.sleep();
      return false;
    }
    const transform = this.pose.tick(deltaTime);
    const simulated = this.simulation.beginTick(transform);
    this.applyQuality(fxGetQuality());

    if (!this.shown) {
      this.runOutHiddenSchedule(deltaTime);
      return true;
    }

    // Paused (dt == 0): skip the simulation step entirely - no JS age/kernel update, no GPU
    // transform-feedback dispatch, no schedule advance - the emitter keeps rendering whatever
    // particle state the last active tick left behind. Births already due still land, each seeded
    // on its own outside a tick (a host's burst while paused shows at once).
    if (deltaTime <= 0) {
      for (const birth of this.dueBirths) {
        this.seedDue(birth, transform);
      }
      this.dueBirths.length = 0;
      this.recordStrips(0);
      return true;
    }

    this.sinceLastBirth += deltaTime;

    // One order on both backends: update, then the births at this tick's pose (on the GPU, one
    // range of the tick's single pass; the ones born through the tick last, its tail), then every
    // birth at another pose (one GPU pass each) - so the two number their particles alike, and no
    // newborn is updated in its own tick.
    this.driver.beginTick(deltaTime, simulated);
    const elsewhere = this.birthsElsewhere;

    for (const birth of this.dueBirths) {
      if (birth.matrix !== undefined && sameMatrix(birth.matrix, transform.worldMatrix)) {
        this.seed(birth.count, simulated, this.defaultInherited);
      } else {
        elsewhere.push(birth);
      }
    }
    this.dueBirths.length = 0;

    for (let i = this.pendingBursts.length - 1; i >= 0; i--) {
      const pending = this.pendingBursts[i];
      pending.delay -= deltaTime;

      if (pending.delay <= 0) {
        this.pendingBursts.splice(i, 1);
        this.spawnScheduled(pending.count, pending.origin, simulated);
      }
    }

    // The distance the emitter's world position travels per second this tick, for plays over
    // distance: the motion sampled above, so a reset or a loop's jump counts as no travel.
    const velocity = transform.velocity;
    const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);

    // The births of plays that emitted through the tick before as well, at this tick's pose: born
    // through the tick, not at its end, so they spread along the way the emitter came (see
    // FXBirthAges). Gathered and seeded last, as one run - the tail of the GPU pass - so two such
    // plays in one tick share an even spread (`sweptAges` undefined) instead of each its own.
    let sweptCount = 0;
    let sweptAges: FXBirthAges | undefined;

    for (let i = this.activePlays.length - 1; i >= 0; i--) {
      const play = this.activePlays[i];
      const clock = advancePlayClock(play, deltaTime);
      if (clock === undefined) {
        continue;
      }
      const { previousElapsed, emitDeltaTime, expired } = clock;
      const carried = play.accumulator;
      const rate =
        playRateOver(play, previousElapsed, emitDeltaTime) * (play.scaled ? this.spawnScale() : 1);
      const gained = rate * (play.over === "distance" ? speed * emitDeltaTime : emitDeltaTime);
      play.accumulator += gained;
      const particlesToSpawn = Math.floor(play.accumulator);

      if (particlesToSpawn > 0) {
        play.accumulator -= particlesToSpawn;
        // A play's first emitting tick is born at its end: where the emitter stood the tick
        // before is no way it came while this play emitted - a host moves an emitter into place
        // and starts it.
        if (play.origin === undefined && previousElapsed > 0) {
          sweptAges =
            sweptCount === 0 ? playBirthAges(carried, gained, emitDeltaTime, deltaTime) : undefined;
          sweptCount += particlesToSpawn;
        } else {
          this.spawnScheduled(particlesToSpawn, play.origin, simulated);
        }
      }

      if (expired) {
        this.activePlays.splice(i, 1);
      }
    }

    if (sweptCount > 0) {
      this.seed(
        sweptCount,
        simulated,
        this.defaultInherited,
        sweptAges ?? spreadBirthAges(sweptCount, deltaTime),
      );
    }

    this.driver.endTick(deltaTime, simulated);
    for (const birth of elsewhere) {
      this.seedDue(birth, transform);
    }
    elsewhere.length = 0;
    this.recordStrips(deltaTime);
    if (this.diedOut(deltaTime)) {
      this.settle();
    }
    return true;
  }

  /**
   * Records every strip after a tick of `deltaTime` seconds, with a birth from this emitter's pose
   * while a play emits from it (begun, not done, with no origin of its own) - so a ribbon's head
   * shows only while its next particle will be born there.
   */
  private recordStrips(deltaTime: number): void {
    const emitting = this.activePlays.some((play) => play.origin === undefined && play.delay <= 0);
    this.stripFrame.deltaTime = deltaTime;
    this.stripFrame.birth = emitting ? this.stripBirth : undefined;
    this.strips.record(this.stripFrame);
  }

  private seed(
    count: number,
    transform: FXEmitterTransform,
    inherited: Float32Array,
    ages?: FXBirthAges,
  ): void {
    this.settled = false;
    this.sinceLastBirth = 0;
    this.driver.spawn(count, transform, inherited, ages);
  }

  // A due birth seeded on its own: from its origin, or from the pose of its call at the tick's motion.
  private seedDue(birth: FXDueBirth, tick: FXWorldPose): void {
    if (birth.origin !== undefined) {
      this.seed(birth.count, this.simulation.poseOf(birth.origin.pose), birth.origin.inherited);
      return;
    }
    const pose = this.simulation.poseOf({
      worldMatrix: birth.matrix ?? tick.worldMatrix,
      velocity: tick.velocity,
      angularVelocity: tick.angularVelocity,
    });
    this.seed(birth.count, pose, this.defaultInherited);
  }

  private hasScheduledBirths(): boolean {
    return (
      this.dueBirths.length > 0 || this.pendingBursts.length > 0 || this.activePlays.length > 0
    );
  }

  // Every particle was already past `maxLifetime` a tick ago - a whole tick, so a float32 age that
  // rounded short of its lifetime is dead too - with nothing due to be born, and no strip draws
  // anything from before that: settling now cuts nothing visible.
  private diedOut(deltaTime: number): boolean {
    if (this.settled || this.maxLifetime === undefined || this.hasScheduledBirths()) {
      return false;
    }
    const sinceDeath = this.sinceLastBirth - deltaTime - this.maxLifetime;
    return sinceDeath >= 0 && this.strips.fadedBy(sinceDeath);
  }

  // Events already found stay queued for afterWorldTick: settling is no death of its own.
  private settle(): void {
    this.driver.reset();
    this.strips.reset();
    this.settled = true;
  }

  // A scheduled spawn (a delayed burst expiring, a play's accumulator) inside a tick: at the
  // tick's pose right away, or at its origin after the tick's pass.
  private spawnScheduled(
    count: number,
    origin: FXBirthOrigin | undefined,
    transform: FXEmitterTransform,
  ): void {
    if (origin === undefined) {
      this.seed(count, transform, this.defaultInherited);
    } else {
      this.birthsElsewhere.push({ count, matrix: undefined, origin });
    }
  }

  // A birth at `origin`, copied at the call: the pose it spawns from - this emitter's, moved to the
  // origin's position and turned and scaled to its rotation and scale where it has them, with the
  // origin's velocity and no spin - and what it inherits.
  private birthOrigin(origin: FXSpawnOrigin): FXBirthOrigin {
    const worldMatrix = moveToSpawnPose(
      originMatrix.fromArray(this.pose.now().worldMatrix),
      origin,
    ).toArray();
    const velocity = origin.velocity ?? FX_ZERO_VECTOR;
    return {
      pose: {
        worldMatrix,
        velocity: [velocity[0], velocity[1], velocity[2]],
        angularVelocity: [0, 0, 0],
      },
      inherited:
        origin.inherited === undefined
          ? this.defaultInherited
          : Float32Array.from(origin.inherited),
    };
  }

  private assertValidOrigin(origin: FXSpawnOrigin, subject: string): void {
    assertValidSpawnPose(origin, subject);
    if (origin.inherited !== undefined) {
      assertValidInherited(origin.inherited, this.defaultInherited.length, `${subject}.inherited`);
    }
  }

  /**
   * Takes on quality `level` for this tick: the simulation's level, the cast shadow (only where
   * its depth material was built), and whether `minQuality` shows the emitter - hidden, it clears
   * its particles once.
   */
  private applyQuality(level: FXQualityLevel): void {
    this.level = level;
    this.driver.setQuality(qualityIndex(level));
    this.mesh.castShadow = this.mesh.customDepthMaterial !== undefined && qualityCastsShadow(level);
    const shown = qualityReaches(level, this.minQuality);
    if (!shown && this.shown) {
      this.settle();
    }
    this.shown = shown;
  }

  /** The share of authored births spawned at the current quality level: all of them for a
   *  ribbon. */
  private spawnScale(): number {
    return this.strips.has("ribbon") ? 1 : qualitySpawnScale(fxGetQuality());
  }

  /**
   * A hidden emitter's tick (see {@link minQuality}): its plays and delayed bursts run their time
   * out without a birth, so one that ended while hidden does not resume when the emitter shows.
   */
  private runOutHiddenSchedule(deltaTime: number): void {
    this.dueBirths.length = 0;
    if (deltaTime <= 0) {
      return;
    }
    for (let i = this.pendingBursts.length - 1; i >= 0; i -= 1) {
      const pending = this.pendingBursts[i];
      pending.delay -= deltaTime;
      if (pending.delay <= 0) {
        this.pendingBursts.splice(i, 1);
      }
    }
    for (let i = this.activePlays.length - 1; i >= 0; i -= 1) {
      if (advancePlayClock(this.activePlays[i], deltaTime)?.expired === true) {
        this.activePlays.splice(i, 1);
      }
    }
  }

  /**
   * Leaves the particles, trail and ribbon out of the frame while the emitter is settled, unless
   * it warms up (see {@link startWarmUp}), and the particles while it draws none (see
   * `particleMeshParts`): three neither visits nor draws a hidden mesh, the shadow pass included.
   * Three compiles the materials of hidden meshes as well, so `FXEffect.compile` still builds
   * their programs ahead.
   */
  private updateVisibility(): void {
    const drawn = !this.settled || this.warmingUp;
    this.mesh.visible = drawn && this.particleDraw !== undefined;
    for (const strip of this.strips.all) {
      strip.mesh.visible = drawn;
    }
  }

  /** One frame of the emitter: its {@link tick}, then {@link afterTick}. Returns whether it was
   *  awake. */
  private readonly onRendering = (deltaTime: number): boolean => {
    const awake = this.tick(deltaTime);
    this.afterTick();
    return awake;
  };

  // After a tick, with the camera where the frame about to render sees it from: the depth the
  // next tick reads is that frame's, so its view is captured now. A sorted emitter then readies its
  // particles for the draw, sorting on the frames its fraction picks.
  private afterTick(): void {
    this.updateVisibility();
    if (this.cameraView !== undefined && this.camera !== undefined) {
      this.cameraView.capture(this.camera);
    }
    if (this.sort === undefined || this.isSettled || !this.shown) {
      return;
    }
    // `fraction` is public, so clamped here: above 1 it would grow the accumulator unbounded.
    this.sortingAccumulator +=
      Math.min(Math.max(this.sort.fraction, 0), 1) * qualitySortScale(this.level);
    let eye: FXSortEye | undefined;
    if (this.sortingAccumulator >= 1) {
      this.sortingAccumulator -= 1;
      eye = this.sortEye();
    }
    this.driver.prepareDraw(eye);
  }

  /** Where a sort measures from now, the camera's position in the simulation space, or
   *  `undefined` without a camera, so that the particles keep their last order. */
  private sortEye(): FXSortEye | undefined {
    const camera = this.camera?.getWorldPosition(this.sortingCameraWorldPosition);
    return camera === undefined ? undefined : this.simulation.sortEye(camera);
  }

  /** The channel of `type`, `undefined` for a signal its behavior does not raise. */
  private channelOf(type: FXParticleEventType): FXParticleEventChannel | undefined {
    if (typeof type === "string") {
      return this.events[type];
    }
    const index = this.driver.signals.indexOf(type.signal);
    return index < 0 ? undefined : this.signalChannels[index];
  }
}

/** What an emitter draws `render` with, or `undefined` without one. */
function particleDrawOf(
  render: FXRenderArtifact | undefined,
  textures: FXFromArtifactsOptions["textures"],
  geometries: NonNullable<FXFromArtifactsOptions["geometries"]>,
): FXParticleDraw | undefined {
  if (render === undefined) {
    return undefined;
  }
  return {
    material: new FXArtifactMaterial(render, textures),
    geometry: acquireGeometrySource(render.geometry, geometries),
  };
}

/** Destroys `driver` and what it drew with, `draw`: a geometry that goes with this draw is
 *  disposed with the driver's own, so three frees the GPU buffers of both. */
function destroyDriver(driver: FXEmitterDriver, draw: FXParticleDraw | undefined): void {
  driver.destroy(draw?.geometry.disposesGeometry ?? false);
  releaseParticleDraw(draw);
}

/** Destroys `draw`'s material and lets go of its geometry, once nothing draws with them. */
function releaseParticleDraw(draw: FXParticleDraw | undefined): void {
  draw?.material.destroy();
  draw?.geometry.release();
}

const DEAD_HANDLER = -1;

const NO_OP = (): void => undefined;

/** A play the emitter runs: what {@link FXEmitter.play} started, and how far it has got. */
interface FXActivePlay {
  readonly handler: number;
  readonly rate: number;
  readonly over: FXEmissionBasis;
  readonly duration: number;
  readonly rateCurve: FXRateCurve | undefined;
  elapsed: number;
  accumulator: number;
  delay: number;
  readonly origin: FXBirthOrigin | undefined;
  /** Whether the quality level thins its rate (`FXEmitterPlayOptions.scaleByQuality`). */
  readonly scaled: boolean;
}

/** The mean rate of `play` over the `emitDeltaTime` seconds of it that follow `previousElapsed`. */
function playRateOver(play: FXActivePlay, previousElapsed: number, emitDeltaTime: number): number {
  if (play.rateCurve === undefined) {
    return play.rate;
  }
  const from = previousElapsed / play.duration;
  const to = (previousElapsed + emitDeltaTime) / play.duration;
  return play.rate * meanRateMultiplier(play.rateCurve, from, to);
}

/** One tick of a play's clock (see {@link advancePlayClock}), reused for every play. */
const playClock = { previousElapsed: 0, emitDeltaTime: 0, expired: false };

/**
 * Moves `play`'s clock on by a tick of `deltaTime`: its delay first, then its elapsed time.
 * `undefined` while it is still delayed. Otherwise its elapsed time before the tick, how long it
 * emitted in the tick, and whether it ran out. On its last tick it emits only for the slice inside
 * its duration, so the last fraction and the accumulator remainder still spawn.
 */
function advancePlayClock(play: FXActivePlay, deltaTime: number): typeof playClock | undefined {
  let effectiveDeltaTime = deltaTime;
  if (play.delay > 0) {
    play.delay -= deltaTime;
    if (play.delay > 0) {
      return undefined;
    }
    effectiveDeltaTime = -play.delay;
    play.delay = 0;
  }
  const previousElapsed = play.elapsed;
  play.elapsed += effectiveDeltaTime;
  playClock.previousElapsed = previousElapsed;
  playClock.expired = play.elapsed >= play.duration;
  playClock.emitDeltaTime = playClock.expired
    ? Math.max(0, play.duration - previousElapsed)
    : effectiveDeltaTime;
  return playClock;
}

/** A birth from somewhere else than the emitter's pose: its full pose, and what it inherits. Only
 *  such a birth inherits from a particle - one at the emitter's pose takes the defaults. */
interface FXBirthOrigin {
  readonly pose: FXWorldPose;
  readonly inherited: Float32Array;
}

/** A birth that is due: `count` particles from the emitter's pose at the call (`matrix`, the tick
 *  supplies its motion), or from an origin. */
interface FXDueBirth {
  readonly count: number;
  readonly matrix: readonly number[] | undefined;
  readonly origin: FXBirthOrigin | undefined;
}

const originMatrix = new Matrix4();

function sameMatrix(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < 16; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function removeWhere<T>(items: T[], predicate: (item: T) => boolean): void {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (predicate(items[i])) {
      items.splice(i, 1);
    }
  }
}

/**
 * What `renderer`'s GPU offers a material, resource by resource (see {@link FXRenderBudget}), or
 * `undefined` without a renderer - nothing is checked then. A resource the renderer (or a
 * stand-in) does not report is not checked either.
 */
function deviceLimits(renderer: WebGLRenderer | undefined): FXRenderBudget | undefined {
  if (renderer === undefined) {
    return undefined;
  }
  const capabilities = renderer.capabilities as unknown as Record<string, unknown>;
  const limit = (name: string): number => {
    const value = capabilities[name];
    return typeof value === "number" ? value : Number.POSITIVE_INFINITY;
  };
  return {
    attributes: limit("maxAttributes"),
    varyingVectors: limit("maxVaryings"),
    vertexUniformVectors: limit("maxVertexUniforms"),
    fragmentUniformVectors: limit("maxFragmentUniforms"),
    vertexSamplers: limit("maxVertexTextures"),
    fragmentSamplers: limit("maxTextures"),
  };
}

function assertValidSort(sort: FXEmitterSortOptions, options: FXFromArtifactsOptions): void {
  if (sort.fraction !== undefined) {
    assertValidNonNegativeNumber(sort.fraction, "FXEmitter.fromArtifacts.options.sort.fraction");
  }
  if (options.particles === undefined) {
    throw new Error(
      "FXEmitter.fromArtifacts.options: an emitter that draws no particles cannot sort",
    );
  }
  for (const kind of FX_STRIP_KINDS) {
    if (options[kind] !== undefined) {
      throw new Error(`FXEmitter.fromArtifacts.options: an emitter with a ${kind} cannot sort`);
    }
  }
}

/** The options of an emitter that decide whether it needs a camera. */
interface FXCameraUseOptions {
  readonly sort?: FXEmitterSortOptions | undefined;
  readonly gpuKernel?: FXParticleKernelArtifact | undefined;
  readonly renderer?: WebGLRenderer | undefined;
}

/** Whether an emitter built with `options` reads the scene depth: only a GPU kernel does - the JS
 *  one finds no surface there. */
function readsSceneDepth(options: FXCameraUseOptions): boolean {
  return options.gpuKernel?.sceneDepth === true && options.renderer !== undefined;
}

/**
 * @internal What an emitter built with `options` needs its camera for, as a phrase ("sorts"), or
 * `undefined` when it needs none: a sort draws back to front from the camera, and a GPU kernel
 * reading the scene depth reads the camera's.
 */
export function cameraUseOf(options: FXCameraUseOptions): string | undefined {
  if (options.sort !== undefined) {
    return "sorts";
  }
  return readsSceneDepth(options) ? "reads the scene depth" : undefined;
}

function sortOf(options: FXEmitterSortOptions): FXEmitterSort {
  return {
    fraction: Math.min(options.fraction ?? EMITTER_DEFAULT_SORT_FRACTION, 1),
  };
}

/** `values` less those `render` binds to an external texture. */
function withoutExternalUniforms(
  render: FXRenderArtifact,
  values: Readonly<Record<string, FXUniformValue>>,
): Record<string, FXUniformValue> {
  const kept: Record<string, FXUniformValue> = {};
  for (const name in values) {
    const uniform = render.uniforms[name] as FXRenderArtifact["uniforms"][string] | undefined;
    if (uniform === undefined || !("external" in uniform)) {
      kept[name] = values[name];
    }
  }
  return kept;
}

/** Throws when `render` draws particle data of another space than its emitter simulates in. */
function assertRenderSpace(
  render: FXRenderArtifact | undefined,
  space: FXSimulationSpace,
  subject: string,
): void {
  if (render !== undefined && simulationSpaceOf(render) !== space) {
    throw new Error(
      `${subject}: drawn for ${simulationSpaceOf(render)} space, but the emitter simulates in ${space} space`,
    );
  }
}
