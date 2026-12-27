import type { FXBirthAges } from "./FXBirthAges.Internal.js";
import { playBirthAges, spreadBirthAges } from "./FXBirthAges.Internal.js";
import type { FXEmissionBasis } from "./FXEmitter.Internal.js";
import { type FXRateCurve, meanRateMultiplier } from "./FXRateCurve.js";
import type { FXWorldPose } from "./FXSimulationFrame.Internal.js";

/** @internal A birth from somewhere else than the emitter's pose: its full pose, and what it
 *  inherits. Only such a birth inherits from a particle - one at the emitter's pose takes the
 *  defaults. */
export interface FXBirthOrigin {
  readonly pose: FXWorldPose;
  readonly inherited: Float32Array;
}

/** @internal A play to run (see `FXEmitter.play`). Without an `origin` it follows the emitter. */
export interface FXPlay {
  readonly rate: number;
  readonly over: FXEmissionBasis;
  readonly duration: number;
  readonly rateCurve: FXRateCurve | undefined;
  readonly delay: number;
  readonly origin: FXBirthOrigin | undefined;
  /** Whether the quality level thins its rate (`FXEmitterPlayOptions.scaleByQuality`). */
  readonly scaled: boolean;
}

/** A play that runs, and how far it has got. */
interface FXActivePlay extends FXPlay {
  readonly handler: number;
  elapsed: number;
  accumulator: number;
  delay: number;
}

/** A burst that waits its delay out. */
interface FXPendingBurst {
  readonly handler: number;
  readonly count: number;
  readonly origin: FXBirthOrigin | undefined;
  delay: number;
}

/** @internal What a schedule reads of the tick it advances by. */
export interface FXScheduleTick {
  readonly deltaTime: number;
  /** World units the emitter travels per second, for the plays over distance. */
  readonly speed: number;
  /** The share of the authored births the quality level keeps. */
  readonly spawnScale: number;
}

/** @internal Births that fell through a tick, not at its end. */
export interface FXSweptBirths {
  readonly count: number;
  readonly ages: FXBirthAges;
}

/** @internal The delayed bursts and plays of one emitter: when they are due and how many particles
 *  each gives birth to. */
export class FXBirthSchedule {
  private nextHandler = 0;
  private readonly bursts: FXPendingBurst[] = [];
  private readonly plays: FXActivePlay[] = [];

  public get isEmpty(): boolean {
    return this.bursts.length === 0 && this.plays.length === 0;
  }

  /** Whether a play has begun and is not done that gives birth at the emitter's own pose. */
  public get emitsFromPose(): boolean {
    return this.plays.some((play) => play.origin === undefined && play.delay <= 0);
  }

  /** A handler no burst or play of this schedule has. */
  public takeHandler(): number {
    return this.nextHandler++;
  }

  /** Schedules a burst of `count` particles in `delay` seconds. Returns its handler. */
  public addBurst(count: number, delay: number, origin: FXBirthOrigin | undefined): number {
    const handler = this.takeHandler();
    this.bursts.push({ handler, count, delay, origin });
    return handler;
  }

  /** Starts `play`. Returns its handler. */
  public addPlay(play: FXPlay): number {
    const handler = this.takeHandler();
    this.plays.push({ ...play, handler, elapsed: 0, accumulator: 0 });
    return handler;
  }

  /** Cancels the burst or play of `handler`. Returns whether there was one. */
  public cancel(handler: number): boolean {
    const hasHandler = (entry: { readonly handler: number }): boolean => entry.handler === handler;
    return removeWhere(this.bursts, hasHandler) || removeWhere(this.plays, hasHandler);
  }

  public clear(): void {
    this.bursts.length = 0;
    this.plays.length = 0;
  }

  /** Cancels what follows the emitter's pose, and leaves what has an origin of its own. */
  public clearFollowing(): void {
    const follows = (entry: { readonly origin: FXBirthOrigin | undefined }): boolean =>
      entry.origin === undefined;
    removeWhere(this.bursts, follows);
    removeWhere(this.plays, follows);
  }

  /**
   * Moves every burst and play on by `tick`, handing `spawn` each run of births that falls at the
   * tick's end. The births of the plays that follow the emitter and emitted through the tick before
   * as well are returned instead, as one run: they fell through the tick, along the way the emitter
   * came. One such play spaces them by its own accumulator, and several share an even spread. A
   * play's first emitting tick is born at its end, since a host may have moved the emitter into
   * place just before starting it.
   */
  public advance(
    tick: FXScheduleTick,
    spawn: (count: number, origin: FXBirthOrigin | undefined) => void,
  ): FXSweptBirths | undefined {
    const { deltaTime, speed, spawnScale } = tick;
    this.advanceBursts(deltaTime, spawn);

    let sweptCount = 0;
    let sweptAges: FXBirthAges | undefined;
    for (let i = this.plays.length - 1; i >= 0; i -= 1) {
      const play = this.plays[i];
      const clock = advancePlayClock(play, deltaTime);
      if (clock === undefined) {
        continue;
      }
      const { previousElapsed, emitDeltaTime, expired } = clock;
      const carried = play.accumulator;
      const rate =
        playRateOver(play, previousElapsed, emitDeltaTime) * (play.scaled ? spawnScale : 1);
      const gained = rate * (play.over === "distance" ? speed * emitDeltaTime : emitDeltaTime);
      play.accumulator += gained;
      const count = Math.floor(play.accumulator);
      if (count > 0) {
        play.accumulator -= count;
        if (play.origin === undefined && previousElapsed > 0) {
          sweptAges =
            sweptCount === 0 ? playBirthAges(carried, gained, emitDeltaTime, deltaTime) : undefined;
          sweptCount += count;
        } else {
          spawn(count, play.origin);
        }
      }
      if (expired) {
        this.plays.splice(i, 1);
      }
    }
    return sweptCount === 0
      ? undefined
      : { count: sweptCount, ages: sweptAges ?? spreadBirthAges(sweptCount, deltaTime) };
  }

  /** Moves every burst and play on by `deltaTime` seconds without a birth. */
  public skip(deltaTime: number): void {
    this.advanceBursts(deltaTime, () => undefined);
    for (let i = this.plays.length - 1; i >= 0; i -= 1) {
      if (advancePlayClock(this.plays[i], deltaTime)?.expired === true) {
        this.plays.splice(i, 1);
      }
    }
  }

  private advanceBursts(
    deltaTime: number,
    spawn: (count: number, origin: FXBirthOrigin | undefined) => void,
  ): void {
    for (let i = this.bursts.length - 1; i >= 0; i -= 1) {
      const burst = this.bursts[i];
      burst.delay -= deltaTime;
      if (burst.delay <= 0) {
        this.bursts.splice(i, 1);
        spawn(burst.count, burst.origin);
      }
    }
  }
}

/** The mean rate of `play` over the `emitDeltaTime` seconds of it that follow `previousElapsed`. */
function playRateOver(play: FXPlay, previousElapsed: number, emitDeltaTime: number): number {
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

/** Takes the items `predicate` holds for out of `items`. Returns whether there were any. */
function removeWhere<T>(items: T[], predicate: (item: T) => boolean): boolean {
  const before = items.length;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (predicate(items[i])) {
      items.splice(i, 1);
    }
  }
  return items.length < before;
}
