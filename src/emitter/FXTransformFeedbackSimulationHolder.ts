import type { WebGLRenderer } from "three";

import type {
  FXEmitterTransform,
  FXKernelDrawInputs,
  FXKernelUniformValue,
  FXParticleKernelArtifact,
  FXValueSlot,
} from "../artifact/FXArtifact.js";
import { ownSlots } from "../artifact/FXValueSlots.Internal.js";
import {
  FX_TRANSFORM_FEEDBACK_BIRTH_AGE_COUNT_UNIFORM,
  FX_TRANSFORM_FEEDBACK_BIRTH_AGES_UNIFORM,
  FX_TRANSFORM_FEEDBACK_CAPACITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_DELTA_TIME_UNIFORM,
  FX_TRANSFORM_FEEDBACK_INHERITED_UNIFORM,
  FX_TRANSFORM_FEEDBACK_MODEL_MATRIX_UNIFORM,
  FX_TRANSFORM_FEEDBACK_OBJECT_ANGULAR_VELOCITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_OBJECT_VELOCITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_QUALITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_RAND_SEED_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SIMULATION_MATRIX_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SIMULATION_MOTION_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_ID_BASE_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_COUNT_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_START_UNIFORM,
} from "../behaviorTransformFeedbackLayout.js";
import { FX_PARTICLE_ID_RANGE } from "../coreLayout.js";
import { type FXSlotLayout, particleSlotLayout } from "../instancedParticle/FXParticleSlot.js";
import type { FXTransformFeedbackParticle } from "../instancedParticle/FXTransformFeedbackParticle.js";
import { deferStateReset } from "../render/FXDeferredStateReset.Internal.js";
import { gpuLimit } from "../render/FXGPULimits.Internal.js";
import { fxObjectInputNames } from "../surfaceTableLayout.js";
import type { FXAgedBirths } from "./FXBirthAges.Internal.js";
import type { FXCameraView } from "./FXCameraView.Internal.js";
import type { FXContextLease } from "./FXContextLeases.Internal.js";
import { acquireKernelProgram } from "./FXKernelProgramCache.Internal.js";
import type { FXKernelResources } from "./FXKernelResources.Internal.js";
import {
  type FXTextureBinding,
  type FXTextureSource,
  kernelTextureSources,
  releaseTextureSources,
} from "./FXKernelTextures.Internal.js";
import { type FXLinkedProgram, FXProgramBinding } from "./FXLinkedProgram.Internal.js";
import {
  type FXObjectPose,
  type FXObjectPoseRegistry,
  FXObjectPoses,
} from "./FXObjectPose.Internal.js";
import type { FXProgramUniform, FXProgramUniforms } from "./FXProgramUniforms.Internal.js";

/**
 * @internal A pass's births under the ring's cursor/overwrite scheme: `count` slots from `start`, the
 * last `aged.count` of them born earlier in the tick, as old as `aged.ages` says - the rest at its
 * end, age 0.
 */
export interface FXKernelSpawnRange {
  readonly start: number;
  readonly count: number;
  readonly aged?: FXAgedBirths;
}

/** A birth probe's range: vertex 0 alone. */
const PROBE_RANGE: FXKernelSpawnRange = { start: 0, count: 1 };

/** WebGL's cap on a vertex attribute stride, in bytes - one particle's slot is that stride. */
const MAX_VERTEX_STRIDE_BYTES = 255;

/**
 * @internal The GPU sibling of `FXSimulationHolder`. Runs the fused spawn+update program with raw
 * WebGL2 transform feedback each tick, outside three's material and program machinery.
 *
 * Outputs are captured interleaved into one buffer laid out by {@link particleSlotLayout}, limited
 * by total component count (64 guaranteed) rather than the 4 buffers of separate capture.
 */
export class FXTransformFeedbackSimulationHolder {
  /** The slot this kernel writes; the mesh it simulates must be laid out the same. */
  public readonly slot: FXSlotLayout;
  /** The quality level its passes simulate at (see `FXDrawInputs.quality`), read by every pass. */
  public quality = 0;

  private readonly gl: WebGL2RenderingContext;
  private readonly programLease: FXContextLease<FXLinkedProgram>;
  // This emitter's own bindings - its parameters and draw uniforms - never the shared artifact's.
  private readonly bindings: Record<string, FXValueSlot<FXKernelUniformValue>>;
  /** The poses of the kernel's object surfaces, which {@link advance} moves on. */
  private readonly poses: FXObjectPoses;
  /** Every texture the kernel may read, in unit order, its tables uploaded before its program is
   *  built. */
  private readonly textures: readonly FXTextureSource[];
  /** Where the program reads its inputs, found on its first pass; no pass runs without it. */
  private readonly binding: FXProgramBinding<FXKernelProgramBinding>;
  // Filled in place each pass (see setUniforms).
  private readonly drawFrame: { -readonly [K in keyof FXKernelDrawInputs]: FXKernelDrawInputs[K] } =
    {
      deltaTime: 0,
      worldMatrix: [],
      velocity: [],
      angularVelocity: [],
      simulationMatrix: [],
      simulationMotion: [],
      quality: 0,
    };
  private readonly compute: FXParticleKernelArtifact["compute"];
  // The inherited values a pass uploads, whole vec4s (see FX_TRANSFORM_FEEDBACK_INHERITED_UNIFORM).
  private inheritedVectors = new Float32Array(4);
  // The birth ages a pass uploads: the first one and the step.
  private readonly birthAges: number[] = [0, 0];

  // A new seed every tick, so `rand()` draws differ between ticks and between successive rebirths
  // of one slot. Wraparound is harmless: it only feeds a hash.
  private randSeedCounter = 0;

  // Particles spawned so far modulo FX_PARTICLE_ID_RANGE: the base for this tick's ids, which the
  // kernel offsets by spawn index. Kept across stop and replay so ids do not repeat.
  private spawnIdBase = 0;

  /**
   * Sends the program off to build and uploads the textures it samples; nothing waits for the
   * build until the first pass. `resources` are the tables of the artifact's mesh surfaces and
   * volumes, by sampler uniform. `poses` are the poses its world keeps of the meshes of the scene,
   * which its object surfaces read. `view` is the camera view whose depth a program reading the
   * scene depth samples.
   * @throws When the slot or the textures do not fit this GPU, or the program reads the scene
   *   depth and there is no `view`.
   */
  constructor(
    private readonly renderer: WebGLRenderer,
    artifact: FXParticleKernelArtifact,
    poses: FXObjectPoseRegistry,
    resources: FXKernelResources = {},
    view?: FXCameraView,
  ) {
    // The caller (FXEmitter.fromArtifacts) has already checked the context is WebGL2.
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    this.gl = gl;
    this.slot = particleSlotLayout(artifact.buffers);
    assertFitsTransformFeedback(gl, this.slot);
    if (artifact.sceneDepth === true && view === undefined) {
      throw new Error(
        "FXTransformFeedbackSimulationHolder: the kernel reads the scene depth - give it a view",
      );
    }
    this.poses = new FXObjectPoses(poses, resources, artifact.movingSurfaces);
    try {
      this.textures = kernelTextureSources(
        renderer,
        resources,
        this.poses,
        artifact.sceneDepth === true ? view : undefined,
      );
    } catch (error) {
      this.poses.release();
      throw error;
    }
    this.bindings = ownSlots(artifact.bindings);
    this.compute = artifact.compute;

    // Shared by every holder of this kernel: safe, as every holder sets its uniforms through the
    // program's own table (see FXLinkedProgram.uniforms). Last, so the checks above never wait for
    // its build.
    try {
      assertFitsTextureUnits(gl, this.textures.length);
      this.programLease = acquireKernelProgram(gl, artifact);
    } catch (error) {
      releaseTextureSources(this.textures);
      this.poses.release();
      throw error;
    }
    this.binding = new FXProgramBinding(this.programLease.resource, (program) =>
      bindProgram(program, this.bindings, this.poses, this.textures),
    );
  }

  /** The program the passes run, building or built. */
  public get program(): FXLinkedProgram {
    return this.programLease.resource;
  }

  /**
   * Runs one transform-feedback pass: reads `mesh`'s current half, writes the fused spawn+update
   * program's result into the other half of the ping-pong pair, then swaps. `spawnRange`
   * is this tick's birth range under the buffer's cursor/overwrite scheme - `count === 0` is a
   * valid, ordinary "no births this tick" case, not skipped specially - with its aged tail.
   */
  public tick(
    mesh: FXTransformFeedbackParticle,
    deltaTime: number,
    spawnRange: FXKernelSpawnRange,
    emitter: FXEmitterTransform,
    inherited: Float32Array,
  ): void {
    const gl = this.gl;
    if (!this.preparePass(mesh, deltaTime, spawnRange, emitter, inherited)) {
      return;
    }
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, mesh.writeBuffer());
    this.capture(0, mesh.capacity);

    // A bound base stays "active" for its binding point otherwise.
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    mesh.swapBuffers();

    // Consumed - advance past every id this tick's spawn range just claimed.
    this.spawnIdBase = (this.spawnIdBase + spawnRange.count) % FX_PARTICLE_ID_RANGE;

    // The raw bindVertexArray call is invisible to three's VAO cache and three has no scoped way to
    // invalidate one entry, so the world resets three's state after its tick.
    deferStateReset(this.renderer);
  }

  /**
   * Seeds the slots of `spawnRange` now, as the spawn half of {@link tick} on its own, so each
   * burst outside the tick spawns from the pose and parameters of its moment.
   *
   * Transform feedback cannot write the buffer it reads, so the range is drawn into the write half
   * (`gl_VertexID` is the slot index, which makes every drawn vertex a birth under the kernel's
   * range test) and then copied into the read half. No swap: slots outside the range keep their
   * state. A range that wraps is drawn as two segments. `spawnRange.count` must not exceed
   * capacity. `births` is how many births the range stands for (more than its count when a burst
   * exceeded the ring) and how far the particle ids advance.
   */
  public spawn(
    mesh: FXTransformFeedbackParticle,
    spawnRange: FXKernelSpawnRange,
    emitter: FXEmitterTransform,
    inherited: Float32Array,
    births: number = spawnRange.count,
  ): void {
    if (spawnRange.count <= 0) {
      return;
    }
    const gl = this.gl;
    const capacity = mesh.capacity;
    const head = Math.min(spawnRange.count, capacity - spawnRange.start);
    const segments: readonly (readonly [first: number, count: number])[] =
      head < spawnRange.count
        ? [
            [spawnRange.start, head],
            [0, spawnRange.count - head],
          ]
        : [[spawnRange.start, spawnRange.count]];

    // dt 0: the spawn branch has no use for it, and nothing else runs in this pass.
    if (!this.preparePass(mesh, 0, spawnRange, emitter, inherited)) {
      return;
    }

    const slotBytes = this.slot.stride * Float32Array.BYTES_PER_ELEMENT;
    for (const [first, count] of segments) {
      gl.bindBufferRange(
        gl.TRANSFORM_FEEDBACK_BUFFER,
        0,
        mesh.writeBuffer(),
        first * slotBytes,
        count * slotBytes,
      );
      this.capture(first, count);
    }
    // Released before the copy: a buffer still bound for transform feedback cannot be a copy
    // source.
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);

    gl.bindBuffer(gl.COPY_READ_BUFFER, mesh.writeBuffer());
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, mesh.readBuffer());
    for (const [first, count] of segments) {
      gl.copyBufferSubData(
        gl.COPY_READ_BUFFER,
        gl.COPY_WRITE_BUFFER,
        first * slotBytes,
        first * slotBytes,
        count * slotBytes,
      );
    }
    gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);

    this.spawnIdBase = (this.spawnIdBase + births) % FX_PARTICLE_ID_RANGE;
    // Same reason as in tick(): the raw VAO bind is invisible to three's caches.
    deferStateReset(this.renderer);
  }

  /**
   * Seeds `target`, a buffer of one slot outside the ring, with the particle a birth from `emitter`
   * would be now (see `FXBirthProbe`): the spawn half of {@link tick} over vertex 0 alone, whose
   * range of one makes it a birth under the kernel's own range test. The spawn branch never reads
   * the slot it overwrites, so the vertex's input - the ring's slot 0 - goes unseen, and no slot of
   * `mesh` is written. It takes the id the next birth will, advancing none.
   */
  public seedProbe(
    mesh: FXTransformFeedbackParticle,
    target: WebGLBuffer,
    emitter: FXEmitterTransform,
    inherited: Float32Array,
  ): void {
    const gl = this.gl;
    if (!this.preparePass(mesh, 0, PROBE_RANGE, emitter, inherited)) {
      return;
    }
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, target);
    this.capture(0, 1);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    // Same reason as in tick(): the raw VAO bind is invisible to three's caches.
    deferStateReset(this.renderer);
  }

  public destroy(): void {
    releaseTextureSources(this.textures);
    this.poses.release();
    this.programLease.release();
  }

  /** Sets each named binding in place, as `FXSimulationHolder.applyBindingValues`. */
  public applyBindingValues(values: Readonly<Record<string, number | Float32Array>>): void {
    for (const name in values) {
      if (name in this.bindings) {
        this.bindings[name].value = values[name];
      }
    }
  }

  /**
   * Readies a pass of the program over `mesh`'s current half: a fresh random seed, the program and
   * its inputs bound, and every uniform set for `spawnRange`. Returns `false`, readying nothing,
   * when the program failed to build.
   */
  private preparePass(
    mesh: FXTransformFeedbackParticle,
    deltaTime: number,
    spawnRange: FXKernelSpawnRange,
    emitter: FXEmitterTransform,
    inherited: Float32Array,
  ): boolean {
    const binding = this.binding.get();
    if (binding === null) {
      return false;
    }
    this.randSeedCounter += 1;
    this.bindProgramAndInputs(mesh);
    this.setUniforms(binding, deltaTime, spawnRange, emitter, inherited, mesh.capacity);
    return true;
  }

  /**
   * Runs the bound program over vertices `[first, first + count)` into the bound feedback buffer.
   * The array-buffer binding is released first: WebGL fails the draw while the feedback buffer is
   * bound to any other target, and a render leaves there the last attribute buffer it read, which
   * may be either half of the ring or a probe.
   */
  private capture(first: number, count: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, first, count);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
  }

  /** Binds the program and the vertex array reading the mesh's current half as its inputs. */
  private bindProgramAndInputs(mesh: FXTransformFeedbackParticle): void {
    // Set through the renderer's state, so three's current-program cache stays correct.
    this.renderer.state.useProgram(this.programLease.resource.program);
    mesh.bindReadInputs();
  }

  private setUniforms(
    binding: FXKernelProgramBinding,
    deltaTime: number,
    spawnRange: FXKernelSpawnRange,
    emitter: FXEmitterTransform,
    inherited: Float32Array,
    capacity: number,
  ): void {
    const vectorLength = Math.max(4, Math.ceil(inherited.length / 4) * 4);
    if (this.inheritedVectors.length === vectorLength) {
      this.inheritedVectors.fill(0);
    } else {
      this.inheritedVectors = new Float32Array(vectorLength);
    }
    this.inheritedVectors.set(inherited);
    const { fixed } = binding;
    fixed.inherited?.set(this.inheritedVectors);
    fixed.randSeed?.set(this.randSeedCounter);
    fixed.spawnRangeStart?.set(spawnRange.start);
    fixed.spawnRangeCount?.set(spawnRange.count);
    fixed.spawnIdBase?.set(this.spawnIdBase);
    fixed.birthAgeCount?.set(spawnRange.aged?.count ?? 0);
    const ages = spawnRange.aged?.ages;
    this.birthAges[0] = ages?.first ?? 0;
    this.birthAges[1] = ages?.step ?? 0;
    fixed.birthAges?.set(this.birthAges);
    fixed.capacity?.set(capacity);
    fixed.deltaTime?.set(deltaTime);
    fixed.quality?.set(this.quality);
    // WebGL reads a plain array as it is: nothing to copy.
    fixed.modelMatrix?.set(emitter.worldMatrix as number[]);
    fixed.simulationMatrix?.set(emitter.simulationMatrix as number[]);
    fixed.simulationMotion?.set(emitter.simulationMotion as number[]);
    fixed.objectVelocity?.set(emitter.velocity as number[]);
    fixed.objectAngularVelocity?.set(emitter.angularVelocity as number[]);
    if (this.compute !== undefined) {
      const frame = this.drawFrame;
      frame.deltaTime = deltaTime;
      frame.worldMatrix = emitter.worldMatrix;
      frame.velocity = emitter.velocity;
      frame.angularVelocity = emitter.angularVelocity;
      frame.simulationMatrix = emitter.simulationMatrix;
      frame.simulationMotion = emitter.simulationMotion;
      frame.quality = this.quality;
      this.compute(frame, this.bindings);
    }
    for (const { uniform, slot } of binding.uploads) {
      uniform.set(slot.value);
    }
    for (const { uniform, pose } of binding.poses) {
      uniform.set(pose.entries.value);
    }
    for (let unit = 0; unit < binding.textures.length; unit += 1) {
      binding.textures[unit].bind(this.renderer, unit);
    }
  }
}

/**
 * Throws when the slot `layout` does not fit this GPU: more components than interleaved transform
 * feedback captures, a slot wider than WebGL allows a vertex stride to be, or more fields than the
 * GPU has vertex inputs. Checked up front because WebGL fails nothing visible over the first -
 * `transformFeedbackVaryings` only raises a GL error, the program links without its outputs, and
 * every pass then writes nothing. The throw instead sends the emitter to its JS kernel (see
 * `FXEmitter.fromArtifacts`).
 *
 * On a conforming GPU the stride is the binding limit (255 bytes is 63 floats, under the 64
 * components WebGL2 guarantees); the component check guards a GPU that reports less anyway.
 */
function assertFitsTransformFeedback(gl: WebGL2RenderingContext, layout: FXSlotLayout): void {
  const fail = (reason: string): never => {
    throw new Error(`FXTransformFeedbackSimulationHolder: ${reason}`);
  };
  const maxComponents = gpuLimit(gl, gl.MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS);
  if (layout.stride > maxComponents) {
    fail(
      `the kernel writes ${String(layout.stride)} components per particle; this GPU's ` +
        `transform feedback takes at most ${String(maxComponents)}`,
    );
  }
  const slotBytes = layout.stride * Float32Array.BYTES_PER_ELEMENT;
  if (slotBytes > MAX_VERTEX_STRIDE_BYTES) {
    fail(
      `a particle takes ${String(slotBytes)} bytes; a vertex stride is at most ` +
        String(MAX_VERTEX_STRIDE_BYTES),
    );
  }
  const maxInputs = gpuLimit(gl, gl.MAX_VERTEX_ATTRIBS);
  if (layout.fields.length > maxInputs) {
    fail(
      `the kernel reads ${String(layout.fields.length)} buffers; this GPU has ` +
        `${String(maxInputs)} vertex inputs`,
    );
  }
}

/** One binding a pass uploads: its uniform in the program, and its slot. */
interface FXBindingUpload {
  readonly uniform: FXProgramUniform;
  readonly slot: FXValueSlot<FXKernelUniformValue>;
}

/** The uniforms every kernel may declare, by what a pass sets them to. */
const FIXED_UNIFORMS = {
  inherited: FX_TRANSFORM_FEEDBACK_INHERITED_UNIFORM,
  randSeed: FX_TRANSFORM_FEEDBACK_RAND_SEED_UNIFORM,
  spawnRangeStart: FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_START_UNIFORM,
  spawnRangeCount: FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_COUNT_UNIFORM,
  spawnIdBase: FX_TRANSFORM_FEEDBACK_SPAWN_ID_BASE_UNIFORM,
  birthAgeCount: FX_TRANSFORM_FEEDBACK_BIRTH_AGE_COUNT_UNIFORM,
  birthAges: FX_TRANSFORM_FEEDBACK_BIRTH_AGES_UNIFORM,
  capacity: FX_TRANSFORM_FEEDBACK_CAPACITY_UNIFORM,
  deltaTime: FX_TRANSFORM_FEEDBACK_DELTA_TIME_UNIFORM,
  quality: FX_TRANSFORM_FEEDBACK_QUALITY_UNIFORM,
  modelMatrix: FX_TRANSFORM_FEEDBACK_MODEL_MATRIX_UNIFORM,
  simulationMatrix: FX_TRANSFORM_FEEDBACK_SIMULATION_MATRIX_UNIFORM,
  simulationMotion: FX_TRANSFORM_FEEDBACK_SIMULATION_MOTION_UNIFORM,
  objectVelocity: FX_TRANSFORM_FEEDBACK_OBJECT_VELOCITY_UNIFORM,
  objectAngularVelocity: FX_TRANSFORM_FEEDBACK_OBJECT_ANGULAR_VELOCITY_UNIFORM,
} as const;

/** Each uniform of {@link FIXED_UNIFORMS}, `undefined` when the program does not use it. */
type FXFixedUniforms = {
  readonly [K in keyof typeof FIXED_UNIFORMS]: FXProgramUniform | undefined;
};

function fixedUniforms(uniforms: FXProgramUniforms): FXFixedUniforms {
  const fixed: Partial<Record<keyof typeof FIXED_UNIFORMS, FXProgramUniform>> = {};
  for (const key of Object.keys(FIXED_UNIFORMS) as (keyof typeof FIXED_UNIFORMS)[]) {
    fixed[key] = uniforms.get(FIXED_UNIFORMS[key]);
  }
  return fixed as FXFixedUniforms;
}

/** Where a built program reads its inputs. */
interface FXKernelProgramBinding {
  readonly fixed: FXFixedUniforms;
  /** Each binding the program uses, resolved once: a pass only walks this. */
  readonly uploads: readonly FXBindingUpload[];
  /** The entries uniform of each object surface's pose the program reads. */
  readonly poses: readonly {
    readonly uniform: FXProgramUniform;
    readonly pose: FXObjectPose;
  }[];
  /** The textures the program reads, texture unit `i` for entry `i`. */
  readonly textures: readonly FXTextureBinding[];
}

/**
 * Throws when `units` textures (see `kernelTextureSources`) take more texture units than this
 * GPU's vertex stage has. Counted before the program is built: a sampler the driver compiles away
 * would take none, but which ones it drops is known only once the build has ended.
 */
function assertFitsTextureUnits(gl: WebGL2RenderingContext, units: number): void {
  const maxUnits = gpuLimit(gl, gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS);
  if (units > maxUnits) {
    throw new Error(
      `FXTransformFeedbackSimulationHolder: the kernel samples ${String(units)} textures; this ` +
        `GPU's vertex stage has ${String(maxUnits)} texture units`,
    );
  }
}

/**
 * Where the built program of `uniforms` reads its inputs. A binding, resource, pose or scene depth
 * it does not use (compiled away) is left out.
 */
function bindProgram(
  uniforms: FXProgramUniforms,
  bindings: Readonly<Record<string, FXValueSlot<FXKernelUniformValue>>>,
  poses: FXObjectPoses,
  textures: readonly FXTextureSource[],
): FXKernelProgramBinding {
  return {
    fixed: fixedUniforms(uniforms),
    uploads: Object.entries(bindings).flatMap(([name, slot]) => {
      const uniform = uniforms.get(name);
      return uniform === undefined ? [] : [{ uniform, slot }];
    }),
    poses: Object.entries(poses.byName).flatMap(([name, pose]) => {
      const uniform = uniforms.get(fxObjectInputNames(name).entries);
      return uniform === undefined ? [] : [{ uniform, pose }];
    }),
    textures: textures.flatMap((texture) => texture.bindingIn(uniforms) ?? []),
  };
}
