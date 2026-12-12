import { type Camera, type Matrix4, Quaternion, Vector3 } from "three";

import { assertValidNumber } from "../miscellaneous/asserts.js";
import { FX_ZERO_VECTOR } from "../miscellaneous/math.js";
import type { FXQualityLevel } from "../quality/FXQuality.js";
import type { FXUniformValue } from "../render/FXExternalTexture.js";
import type { FXRateCurve } from "./FXRateCurve.js";

/**
 * Argument to {@link FXEmitter.applyValues}: values to scrub into uniform/binding slots by name.
 * Every map optional; an unknown name is a safe no-op. Only reaches slots the compiled
 * GLSL/kernel already declared - a structural edit is a fresh {@link FXEmitter.fromArtifacts}.
 *
 * A uniform value is a scalar/vector, or a `Texture` for a `sampler2D`. It mutates this emitter's
 * own slot, never the artifact's; an `external` texture also takes a region when it was bound to
 * one (see {@link FXExternalTexture}).
 */
export interface FXApplyValues {
  /**
   * Parameters: one namespace per emitter, so a name drives every material declaring it - the
   * particles', the trail's and the ribbon's. A material swapped in later starts from them.
   */
  readonly uniforms?: Readonly<Record<string, FXUniformValue>>;
  /**
   * The particle material's own uniforms, by its render artifact's names - a tool scrubbing what
   * it recompiled. A generated name is the graph's own, so it never reaches another material.
   */
  readonly particleMaterial?: Readonly<Record<string, FXUniformValue>>;
  /** The trail material's own uniforms, by its render artifact's names (see `particleMaterial`). */
  readonly trailMaterial?: Readonly<Record<string, FXUniformValue>>;
  /** The ribbon material's own uniforms, by its render artifact's names (see `particleMaterial`). */
  readonly ribbonMaterial?: Readonly<Record<string, FXUniformValue>>;
  /** A `number`, or a `Float32Array` curve LUT. */
  readonly bindings?: Readonly<Record<string, number | Float32Array>>;
}

export interface FXEmitterOptions {
  /**
   * Particle capacity: a fixed ring on both backends, never grown - a birth overwrites the slot at
   * the cursor whether its particle is live or not. So it must cover the spawn rate times the
   * longest lifetime, bursts included; a nonzero `particleOverflowCount` means particles died
   * early because it did not. An integer >= 1, checked in every build. default 256
   */
  expectedCapacity: number;
  /** default false */
  receiveShadow: boolean;
  /** Casts a shape-aware shadow (a customDepthMaterial built from the render artifact). default false */
  castShadow: boolean;
  /**
   * The camera the emitter's view-dependent work is done for: a sort draws the particles back to
   * front from it, and a GPU kernel reading the scene depth reads this camera's (see
   * `fxSetCameraDepth`). Required by either. It can be changed later ({@link FXEmitter.camera}).
   */
  camera: Camera;
  /**
   * Draws the particles back to front from {@link camera}. Whether an emitter sorts is fixed when
   * it is built: its fraction can change later (see {@link FXEmitterSort}), not that. Only with
   * drawn particles, and not with a `trail` or a `ribbon`, which follow the particle slots - on
   * the CPU a sort moves particles between slots.
   */
  sort: FXEmitterSortOptions;
  /**
   * The longest lifetime any particle can be born with, in seconds. Given it, the emitter settles
   * by itself - no simulation, nothing drawn - once that long has passed since its last birth,
   * nothing is scheduled and its trail shows nothing older. Without it only `reset` settles it.
   */
  maxLifetime: number;
  /**
   * The lowest quality level it is shown at (see `fxSetQuality`). It can be changed later
   * ({@link FXEmitter.minQuality}). default "low"
   */
  minQuality: FXQualityLevel;
}

/** How an emitter built with {@link FXEmitterOptions.sort} sorts, back to front from its camera
 *  by distance; the fraction can be changed. */
export interface FXEmitterSort {
  /** Fraction of frames sorting runs on (`1` = every frame, `0.1` = about every 10th), clamped to
   *  [0, 1]. Between two sorts the particles keep the last one's order. */
  fraction: number;
}

export interface FXEmitterSortOptions {
  /** default 0.1 */
  readonly fraction?: number;
}

/**
 * Where a burst or play spawns when not from the emitter's own pose: as if the emitter stood at
 * `position`, turned to `quaternion` and scaled to `scale`, and moved at `velocity` - what its
 * spawn graph then reads through `world-matrix` and `object-velocity`. A graph that reads neither
 * spawns where it would from the emitter's own pose. Values are copied at the call.
 */
export interface FXSpawnOrigin {
  /** `[x, y, z]` in world space. */
  readonly position: readonly number[];
  /** `[x, y, z, w]` in world space, normalized at the call. default the emitter's world rotation */
  readonly quaternion?: readonly number[];
  /** `[x, y, z]` in world space. default the emitter's world scale */
  readonly scale?: readonly number[];
  /** `[x, y, z]` per second, in world space. default `[0, 0, 0]` */
  readonly velocity?: readonly number[];
  /**
   * What the births take from the particle they come from - as many floats as the emitter's
   * {@link FXEmitter.inheritDefaults}, laid out as its behavior's `inherit`. default those defaults
   */
  readonly inherited?: ArrayLike<number>;
}

/**
 * Throws unless the pose of `origin` is whole: a position, velocity and scale of three finite
 * numbers each, and a rotation of four finite numbers, not all zero. `subject` names it.
 */
export function assertValidSpawnPose(
  origin: Omit<FXSpawnOrigin, "inherited">,
  subject: string,
): void {
  for (const [name, vector] of [
    ["position", origin.position],
    ["velocity", origin.velocity ?? FX_ZERO_VECTOR],
    ["scale", origin.scale ?? FX_ZERO_VECTOR],
  ] as const) {
    if (vector.length !== 3) {
      throw new Error(`${subject}.${name}: expected [x, y, z]`);
    }
    for (const component of vector) {
      assertValidNumber(component, `${subject}.${name}`);
    }
  }
  const quaternion = origin.quaternion;
  if (quaternion === undefined) {
    return;
  }
  if (quaternion.length !== 4) {
    throw new Error(`${subject}.quaternion: expected [x, y, z, w]`);
  }
  for (const component of quaternion) {
    assertValidNumber(component, `${subject}.quaternion`);
  }
  if (Math.hypot(quaternion[0], quaternion[1], quaternion[2], quaternion[3]) === 0) {
    throw new Error(`${subject}.quaternion: expected a nonzero rotation`);
  }
}

const posePosition = new Vector3();
const poseRotation = new Quaternion();
const poseScale = new Vector3();

/**
 * Moves the pose `matrix` holds to `origin`: its position, and its rotation and scale where it
 * gives them. Replacing either decomposes the matrix, which drops any shear. Returns `matrix`.
 */
export function moveToSpawnPose(
  matrix: Matrix4,
  origin: Omit<FXSpawnOrigin, "velocity" | "inherited">,
): Matrix4 {
  const [x, y, z] = origin.position;
  if (origin.quaternion === undefined && origin.scale === undefined) {
    return matrix.setPosition(x, y, z);
  }
  matrix.decompose(posePosition, poseRotation, poseScale);
  if (origin.quaternion !== undefined) {
    const [qx, qy, qz, qw] = origin.quaternion;
    poseRotation.set(qx, qy, qz, qw).normalize();
  }
  if (origin.scale !== undefined) {
    poseScale.fromArray(origin.scale);
  }
  return matrix.compose(posePosition.set(x, y, z), poseRotation, poseScale);
}

export interface FXEmitterBurstOptions {
  /** Delay in seconds before spawning. default 0 */
  delay: number;
  /** Spawn from this point instead of the emitter's pose. */
  origin: FXSpawnOrigin;
  /**
   * Whether the quality level thins its count (see {@link FXEmitter.burst}). Off for a spawn that
   * follows the particles of another emitter, whose own births are thinned already. default true
   */
  scaleByQuality: boolean;
}

/**
 * What a play's `rate` counts particles per: a second of its time (`"time"`), or a world unit of the
 * distance the emitter's world position travels (`"distance"`).
 */
export type FXEmissionBasis = "time" | "distance";

// Keyed by the type itself, so a basis added to FXEmissionBasis cannot be left out of the list.
const EMISSION_BASIS_SET: Readonly<Record<FXEmissionBasis, true>> = { time: true, distance: true };

/** Every basis a play's rate can count per, for tools that offer them. */
export const FX_EMISSION_BASES = Object.keys(EMISSION_BASIS_SET) as readonly FXEmissionBasis[];

/** `value` as an emission basis, or `undefined` when it names none (a tool's or a file's raw input). */
export function asEmissionBasis(value: unknown): FXEmissionBasis | undefined {
  return FX_EMISSION_BASES.find((basis) => basis === value);
}

export interface FXEmitterPlayOptions {
  /** Delay in seconds before emission starts. default 0 */
  delay: number;
  /** Total emission duration in seconds, whatever `over` is. default Infinity */
  duration: number;
  /**
   * What `rate` counts per (see {@link FXEmissionBasis}). Over distance, a play spawns nothing
   * while the emitter stands still, and takes no `origin`: an origin does not move. Distance is
   * measured in world units, so a parent's scale does not change the count. default "time"
   */
  over: FXEmissionBasis;
  /**
   * Emit from this point for the whole play instead of following the emitter's pose. Such a play
   * belongs to whoever started it, not to the emitter's timeline: {@link FXEmitter.loopTimeline}
   * leaves it running. Not with `over: "distance"`.
   */
  origin: FXSpawnOrigin;
  /** Whether the quality level thins its rate (see {@link FXEmitter.play}), as for a burst
   *  ({@link FXEmitterBurstOptions.scaleByQuality}). default true */
  scaleByQuality: boolean;
  /**
   * How the rate changes over the play's `duration`, which must then be finite and above 0 (see
   * {@link FXRateCurve}). default the rate throughout
   */
  rateCurve: FXRateCurve;
}

/**
 * What happens to a particle that {@link FXEmitter.onParticleEvent} reports: it is born
 * (`"birth"`), or it dies of age or is killed by its behavior's update (`"death"`).
 */
export type FXParticleEventKind = "birth" | "death";

// Keyed by the type itself, so a kind added to FXParticleEventKind cannot be left out of the list.
const PARTICLE_EVENT_KIND_SET: Readonly<Record<FXParticleEventKind, true>> = {
  birth: true,
  death: true,
};

/** Every particle event kind, for tools that offer them. */
export const FX_PARTICLE_EVENT_KINDS = Object.keys(
  PARTICLE_EVENT_KIND_SET,
) as readonly FXParticleEventKind[];

/** `value` as a particle event kind, or `undefined` when it names none (a file's raw input). */
export function asParticleEventKind(value: unknown): FXParticleEventKind | undefined {
  return FX_PARTICLE_EVENT_KINDS.find((kind) => kind === value);
}

/**
 * A signal the emitter's behavior raises for a particle during its life, by its name in
 * `FXBehaviorArtifact.signals`. It fires once per update in which the signal's value is above 0.5.
 */
export interface FXParticleSignal {
  readonly signal: string;
}

/** What {@link FXEmitter.onParticleEvent} reports: a birth, a death, or a named signal. */
export type FXParticleEventType = FXParticleEventKind | FXParticleSignal;

/** `value` as a particle event type, or `undefined` when it is none (a file's raw input). */
export function asParticleEventType(value: unknown): FXParticleEventType | undefined {
  if (typeof value === "object" && value !== null) {
    const signal: unknown = (value as { signal?: unknown }).signal;
    return typeof signal === "string" ? { signal } : undefined;
  }
  return asParticleEventKind(value);
}

/** The text of a particle event type for messages: its kind, or `signal "name"`. */
export function describeParticleEventType(type: FXParticleEventType): string {
  return typeof type === "string" ? type : `signal "${type.signal}"`;
}

/**
 * One particle that was just born, just died or just raised a signal, handed to
 * {@link FXEmitter.onParticleEvent} listeners. The same object is reused for every event: read it
 * during the call, copy what you keep.
 */
export interface FXParticleEvent {
  /** `[x, y, z]` in world space: at a birth, where its spawn placed it; at a death or a signal,
   *  after the update it happened in. */
  readonly position: readonly number[];
  /**
   * `[x, y, z]` per second, in world space: at a birth, the velocity of the pose it was born from
   * (the emitter's motion, or a spawn origin's velocity); at a death, how far it moved over its
   * last tick, the move of an emitter that simulates in its own space included. At a signal, how
   * far it moved over the tick it raised the signal in, measured the same way.
   */
  readonly velocity: readonly number[];
  /**
   * Its whole slot at that moment: every field its behavior declares, back to back in the order of
   * the behavior's `buffers` ({@link FXEmitter.particleSlot}), in the emitter's simulation space.
   * At a birth only its id, its age and what its spawn wrote are set; every other field is 0.
   */
  readonly slot: Float32Array;
}

/** Receives one kind of event of an emitter's particles; see {@link FXEmitter.onParticleEvent}. */
export type FXParticleEventListener = (event: FXParticleEvent) => void;

export const EMITTER_DEFAULT_EXPECTED_CAPACITY = 256;
export const EMITTER_DEFAULT_RECEIVE_SHADOW = false;
export const EMITTER_DEFAULT_CAST_SHADOW = false;
export const EMITTER_DEFAULT_SORT_FRACTION = 1 / 10;
export const EMITTER_DEFAULT_PREWARM_MIN_STEP_DURATION = 1 / 60;

// A float32 `u_time` accumulated forever quantizes to multi-millisecond steps after hours; wrapping
// keeps it small. A large multiple of 2pi (~1 hour) keeps unit-frequency sin/cos continuous across
// the wrap - other frequencies see at most one negligible seam per hour.
export const EMITTER_TIME_WRAP_PERIOD = 573 * 2 * Math.PI;

// Runaway guard, not a quality knob. High enough that a normal `prewarm(duration)` at the default
// `1/60` step honors its step size instead of being silently coarsened.
export const EMITTER_DEFAULT_PREWARM_MAX_STEP_COUNT = 1000;
