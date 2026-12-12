import type {
  FXEmissionBasis,
  FXEmitterBurstOptions,
  FXEmitterPlayOptions,
  FXParticleEventListener,
  FXParticleEventType,
} from "../emitter/FXEmitter.Internal.js";
import {
  assertValidInheritCopies,
  type FXInheritCopies,
  inheritFrom,
} from "../emitter/FXInheritance.js";
import { assertValidRateCurve, type FXRateCurve } from "../emitter/FXRateCurve.js";
import type { FXSlotLayout } from "../instancedParticle/FXParticleSlot.js";

/**
 * What makes an emitter spawn, whatever triggers it - a timeline event at a time, or a reaction to
 * the births, deaths or signals of another emitter's particles: `count` particles at once, or `rate`
 * particles per second - or per world unit the emitter travels, `over: "distance"` (a timeline
 * event only) - for `duration` seconds (`0` = without end, a timeline event only), its rate changing
 * over a finite duration as `rateCurve` says (see `FXRateCurve`).
 */
export type FXSpawnAction =
  | { readonly kind: "burst"; readonly count: number }
  | {
      readonly kind: "play";
      readonly rate: number;
      readonly duration: number;
      /** default "time" */
      readonly over?: FXEmissionBasis;
      /** Only with a `duration` above 0. default the rate throughout */
      readonly rateCurve?: FXRateCurve;
    };

/** What a {@link FXSpawnAction} is fired on - an emitter, or anything spawning through one. */
export interface FXSpawnTarget {
  /** What its births inherit when nothing is handed to them (`FXEmitter.inheritDefaults`). */
  readonly inheritDefaults: ArrayLike<number>;
  burst(count: number, options?: Partial<FXEmitterBurstOptions>): number;
  play(rate: number, options?: Partial<FXEmitterPlayOptions>): number;
}

/** What a reaction listens to - an emitter, or anything forwarding one's particle events. */
export interface FXParticleEventSource {
  /** The slot its particles' events hand out (`FXEmitter.particleSlot`). */
  readonly particleSlot: FXSlotLayout;
  onParticleEvent(type: FXParticleEventType, listener: FXParticleEventListener): () => void;
}

/** Where, when and how a {@link FXSpawnAction} spawns: what its burst or play takes besides its
 *  own numbers. */
export type FXSpawnActionOptions = Partial<
  Pick<FXEmitterBurstOptions, "delay" | "origin" | "scaleByQuality">
>;

/**
 * Fires `action` on `target` with `options`. A zero count or rate is a no-op rather than the
 * emitter's throw: authored data reaches this from a frame loop, which must not throw.
 */
export function fireSpawnAction(
  target: FXSpawnTarget,
  action: FXSpawnAction,
  options: FXSpawnActionOptions = {},
): void {
  if (action.kind === "burst") {
    if (action.count > 0) {
      target.burst(action.count, options);
    }
  } else if (action.rate > 0) {
    target.play(action.rate, {
      ...options,
      duration: playDurationOf(action),
      ...(action.over === undefined ? {} : { over: action.over }),
      ...(action.rateCurve === undefined ? {} : { rateCurve: action.rateCurve }),
    });
  }
}

/**
 * Throws when `action` carries a rate curve that its play cannot follow: one that is no
 * `FXRateCurve`, or one on a play without end. Checked before the action is fired, since
 * {@link fireSpawnAction} runs in a frame loop.
 */
export function assertValidRateCurveOf(action: FXSpawnAction, subject: string): void {
  if (action.kind !== "play" || action.rateCurve === undefined) {
    return;
  }
  assertValidRateCurve(action.rateCurve, playDurationOf(action), subject);
}

/** How long the play of `action` lasts in seconds, `Infinity` for a play without end. */
function playDurationOf(action: Extract<FXSpawnAction, { readonly kind: "play" }>): number {
  return action.duration > 0 ? action.duration : Infinity;
}

/**
 * Throws when `action` cannot be fired from a point - by a particle event, or by
 * `FXEffect.spawnAt`: a play without end would pile up, one per firing, and a play over distance
 * would never spawn - a point does not move.
 */
export function assertPointAction(action: FXSpawnAction, subject: string): void {
  if (action.kind !== "play") {
    return;
  }
  if (playDurationOf(action) === Infinity) {
    throw new Error(`${subject}: a play fired from a point needs a finite duration`);
  }
  if (action.over === "distance") {
    throw new Error(`${subject}: a play fired from a point cannot count over distance`);
  }
}

/**
 * Fires `action` on `target` at every `type` event of `source`'s particles, from where the particle
 * was when it happened and moving as the event says (see `FXParticleEvent`), its births
 * inheriting what `copies` take of it (see `FXSpawnOrigin`). Both sides' layouts are read at
 * the call: a source or target rebuilt with another one is connected afresh.
 * @returns Disconnects the two.
 * @throws When `action` is a play without end: one per event would pile up without bound. When
 *   its rate curve is not valid (see {@link assertValidRateCurveOf}). When `copies` do not fit the
 *   two layouts (see {@link assertValidInheritCopies}).
 */
export function connectReaction(
  source: FXParticleEventSource,
  type: FXParticleEventType,
  target: FXSpawnTarget,
  action: FXSpawnAction,
  copies: FXInheritCopies = [],
): () => void {
  assertPointAction(action, "connectReaction");
  assertValidRateCurveOf(action, "connectReaction");
  const defaults = Float32Array.from(target.inheritDefaults);
  assertValidInheritCopies(
    copies,
    source.particleSlot.stride,
    defaults.length,
    "connectReaction.copies",
  );
  // Copied by the target at the call, so one array serves every event.
  const inherited = new Float32Array(defaults.length);
  const origin: {
    position: readonly number[];
    velocity: readonly number[];
    inherited: Float32Array;
  } = { position: [], velocity: [], inherited };
  /** The source's births are thinned by the quality level already, so its particles' spawns are
   *  not thinned again. */
  const reactionOptions = { origin, scaleByQuality: false };
  return source.onParticleEvent(type, (event) => {
    origin.position = event.position;
    origin.velocity = event.velocity;
    inheritFrom(event.slot, copies, defaults, inherited);
    fireSpawnAction(target, action, reactionOptions);
  });
}
