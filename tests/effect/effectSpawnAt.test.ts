import { afterEach, describe, expect, it } from "vitest";

import type { FXEmitterTransform } from "../../src/artifact/FXArtifact";
import { FX_CORE_LIFECYCLE, FX_CORE_LIFECYCLE_STRIDE, FX_LIFETIME } from "../../src/coreLayout";
import type { FXEffectEmitterSpec, FXEffectSpec } from "../../src/effect/FXEffectSpec";
import { fxSetQuality } from "../../src/quality/FXQuality";
import { FXWorld } from "../../src/world/FXWorld";
import { placingBehavior, renderForBothTargets, unlitArtifact } from "../helpers/artifacts";
import { effectSpec, emitterSpec, meshSpec, TestEffect } from "../helpers/effectSpecs";
import { fieldBehavior } from "../helpers/slots";

// Times below are exact binary fractions, so no tick lands a hair short of an event's delay.

const worlds: FXWorld[] = [];

function newWorld(): FXWorld {
  const world = new FXWorld();
  worlds.push(world);
  return world;
}

afterEach(() => {
  for (const world of worlds.splice(0)) {
    world.dispose();
  }
  fxSetQuality("high");
});

/** An emitter recording the pose of each of its births into `poses`. */
function placing(
  name: string,
  poses: FXEmitterTransform[],
  over: Partial<FXEffectEmitterSpec> = {},
): FXEffectEmitterSpec {
  return emitterSpec(name, { behavior: placingBehavior(100, poses, 0), ...over });
}

function effectOf(world: FXWorld, specification: FXEffectSpec, overlap?: number): TestEffect {
  return new TestEffect(specification, { world, ...(overlap === undefined ? {} : { overlap }) });
}

function translationOf(pose: FXEmitterTransform): number[] {
  return pose.worldMatrix.slice(12, 15).map((value) => Math.round(value * 1e6) / 1e6);
}

describe("FXEffect.spawnAt", () => {
  it("fires each burst once from the emitter's pose in an effect standing at the origin", () => {
    const world = newWorld();
    const poses: FXEmitterTransform[] = [];
    const effect = effectOf(
      world,
      effectSpec({
        emitters: [
          placing("sparks", poses, {
            transform: { position: [1, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            events: [{ time: 0, kind: "burst", count: 3 }],
          }),
        ],
      }),
    );
    const half = Math.SQRT1_2;
    effect.spawnAt({ position: [10, 0, 0], quaternion: [0, half, 0, half], velocity: [0, 5, 0] });
    world.update(0.125);

    expect(poses).toHaveLength(1);
    expect(translationOf(poses[0])).toEqual([10, 0, -1]);
    expect(poses[0].velocity).toEqual([0, 5, 0]);
    expect(effect.getEmitter("sparks")!.particleCount).toBe(3);
  });

  it("spawns a later event after its time, from the point of the call", () => {
    const world = newWorld();
    const poses: FXEmitterTransform[] = [];
    const effect = effectOf(
      world,
      effectSpec({
        duration: 1,
        emitters: [placing("sparks", poses, { events: [{ time: 0.25, kind: "burst", count: 1 }] })],
      }),
    );
    effect.spawnAt({ position: [4, 0, 0] });
    effect.position.set(100, 0, 0);
    world.update(0.125);
    expect(poses).toHaveLength(0);
    world.update(0.125);
    expect(poses.map(translationOf)).toEqual([[4, 0, 0]]);
  });

  it("spawns each call of one frame from its own point, without moving the effect", () => {
    const world = newWorld();
    const poses: FXEmitterTransform[] = [];
    const effect = effectOf(
      world,
      effectSpec({
        emitters: [placing("sparks", poses, { events: [{ time: 0, kind: "burst", count: 1 }] })],
      }),
    );
    effect.spawnAt({ position: [1, 0, 0] });
    effect.spawnAt({ position: [2, 0, 0] });
    world.update(0.125);
    expect(poses.map(translationOf)).toEqual([
      [1, 0, 0],
      [2, 0, 0],
    ]);
    expect(effect.getEmitter("sparks")!.position.toArray()).toEqual([0, 0, 0]);
  });

  it("plays a play of finite duration from the point", () => {
    const world = newWorld();
    const effect = effectOf(
      world,
      effectSpec({
        emitters: [
          emitterSpec("smoke", {
            expectedCapacity: 64,
            events: [{ time: 0, kind: "play", rate: 8, duration: 0.5 }],
          }),
        ],
      }),
    );
    effect.spawnAt({ position: [0, 0, 0] });
    for (let tick = 0; tick < 8; tick += 1) {
      world.update(0.125);
    }
    expect(effect.getEmitter("smoke")!.particleCount).toBe(4);
  });

  it("poses a burst by the emitter's transform track at the event's time", () => {
    const world = newWorld();
    const poses: FXEmitterTransform[] = [];
    const effect = effectOf(
      world,
      effectSpec({
        duration: 1,
        emitters: [
          placing("sparks", poses, {
            transformTracks: [
              {
                channel: "position",
                keys: [
                  { time: 0, value: [0, 0, 0] },
                  { time: 1, value: [2, 0, 0] },
                ],
              },
            ],
            events: [{ time: 0.5, kind: "burst", count: 1 }],
          }),
        ],
      }),
    );
    effect.spawnAt({ position: [0, 3, 0], scale: [2, 2, 2] });
    for (let tick = 0; tick < 4; tick += 1) {
      world.update(0.125);
    }
    expect(poses.map(translationOf)).toEqual([[2, 3, 0]]);
  });

  it("hands each emitter what its births inherit, by its name", () => {
    const world = newWorld();
    const inherited: number[][] = [];
    const effect = effectOf(
      world,
      effectSpec({
        emitters: [
          emitterSpec("tracer", {
            behavior: fieldBehavior({
              buffers: placingBehavior(1).buffers,
              inherit: { stride: 2, defaults: [-1, -1] },
              spawn(fields, start, count, _bindings, _emitter, values): void {
                inherited.push([...values]);
                for (let i = start; i < start + count; i++) {
                  fields[FX_CORE_LIFECYCLE][i * FX_CORE_LIFECYCLE_STRIDE + FX_LIFETIME] = 1;
                }
              },
            }),
            events: [{ time: 0, kind: "burst", count: 1 }],
          }),
        ],
      }),
    );
    effect.spawnAt({ position: [0, 0, 0], inherited: { tracer: [7, 8] } });
    effect.spawnAt({ position: [0, 0, 0] });
    world.update(0.125);
    expect(inherited).toEqual([
      [7, 8],
      [-1, -1],
    ]);
    expect(() => effect.spawnAt({ position: [0, 0, 0], inherited: { tracer: [1] } })).toThrow(
      /expected 2 values/,
    );
    expect(() => effect.spawnAt({ position: [0, 0, 0], inherited: { smoke: [] } })).toThrow(
      /no emitter "smoke"/,
    );
  });

  it("refuses an effect it cannot spawn at a point, whatever the quality level builds", () => {
    fxSetQuality("low");
    const world = newWorld();
    const refused = (over: Partial<FXEffectSpec>, message: RegExp): void => {
      const effect = effectOf(world, effectSpec(over));
      expect(() => effect.spawnAt({ position: [0, 0, 0] })).toThrow(message);
      expect(() => effect.spawnAt({ position: [0, 0, 0] })).toThrow(message);
    };
    refused({ meshes: [meshSpec("flash")] }, /VFX meshes/);
    refused(
      {
        emitters: [
          emitterSpec("glow", {
            minQuality: "high",
            tracks: [{ name: "size", keys: [{ time: 0, value: 1 }] }],
          }),
        ],
      },
      /value track/,
    );
    refused(
      {
        emitters: [
          emitterSpec("smoke", { events: [{ time: 0, kind: "play", rate: 1, duration: 0 }] }),
        ],
      },
      /finite duration/,
    );
    refused(
      {
        emitters: [
          emitterSpec("smoke", {
            transformTracks: [{ channel: "position", keys: [{ time: 0, value: [0, 0, 0] }] }],
            events: [{ time: 0, kind: "play", rate: 1, duration: 1 }],
          }),
        ],
      },
      /moves on the timeline/,
    );
    refused(
      {
        emitters: [
          emitterSpec("streak", {
            ribbon: { render: renderForBothTargets(unlitArtifact()), section: 4 },
            events: [{ time: 0, kind: "burst", count: 6 }],
          }),
        ],
      },
      /whole sections/,
    );
  });

  it("spawns a ribbon that bursts whole sections", () => {
    const world = newWorld();
    const effect = effectOf(
      world,
      effectSpec({
        emitters: [
          emitterSpec("streak", {
            ribbon: { render: renderForBothTargets(unlitArtifact()), section: 4 },
            events: [{ time: 0, kind: "burst", count: 8 }],
          }),
        ],
      }),
    );
    effect.spawnAt({ position: [0, 0, 0] });
    world.update(0.125);
    expect(effect.getEmitter("streak")!.particleCount).toBe(8);
  });
});

describe("FXEffectOptions.overlap", () => {
  it("multiplies every emitter's capacity", () => {
    const world = newWorld();
    const effect = effectOf(
      world,
      effectSpec({ emitters: [emitterSpec("sparks", { expectedCapacity: 16 })] }),
      3,
    );
    expect(effect.getEmitter("sparks")!.particleCapacity).toBe(48);
  });

  it("refuses anything but an integer >= 1", () => {
    const world = newWorld();
    const specification = effectSpec({ emitters: [emitterSpec("sparks")] });
    expect(() => effectOf(world, specification, 0)).toThrow(/overlap/);
    expect(() => effectOf(world, specification, 1.5)).toThrow(/overlap/);
  });
});
