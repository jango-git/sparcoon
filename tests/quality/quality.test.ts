import type { Material } from "three";
import { afterEach, describe, expect, it } from "vitest";

import type { FXBehaviorArtifact } from "../../src/artifact/FXArtifact";
import { connectReaction } from "../../src/effect/FXSpawnAction";
import { FXEmitter } from "../../src/emitter/FXEmitter";
import { fxGetQuality, fxSetQuality } from "../../src/quality/FXQuality";
import { FXWorld } from "../../src/world/FXWorld";
import { behaviorArtifact, unlitArtifact } from "../helpers/artifacts";
import { effectSpec, emitterSpec, meshSpec, TestEffect } from "../helpers/effectSpecs";
import { emitterUniform, landBirths, particlesOf, tickEmitter } from "../helpers/internals";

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

function emitterIn(
  world: FXWorld,
  options: Parameters<typeof FXEmitter.fromArtifacts>[1] = {},
  behavior: FXBehaviorArtifact = behaviorArtifact({ lifetime: 100 }),
): FXEmitter {
  return FXEmitter.fromArtifacts(behavior, { particles: unlitArtifact(), ...options }, world);
}

describe("fxSetQuality", () => {
  it("sets the level every effect plays at, high by default", () => {
    expect(fxGetQuality()).toBe("high");
    fxSetQuality("low");
    expect(fxGetQuality()).toBe("low");
  });

  it("rejects a value that is no level", () => {
    expect(() => {
      fxSetQuality("ultra" as never);
    }).toThrow(/quality|expected/);
    expect(fxGetQuality()).toBe("high");
  });
});

describe("spawn thinning", () => {
  it("thins a burst to the level's share, never below one particle", () => {
    const world = newWorld();
    const emitter = emitterIn(world);
    fxSetQuality("low");
    emitter.burst(10);
    landBirths(emitter);
    expect(emitter.particleCount).toBe(3);
    emitter.burst(1);
    landBirths(emitter);
    expect(emitter.particleCount).toBe(4);
    fxSetQuality("medium");
    emitter.burst(10);
    landBirths(emitter);
    expect(emitter.particleCount).toBe(10);
  });

  it("leaves a burst asked not to scale as it is", () => {
    const world = newWorld();
    const emitter = emitterIn(world);
    fxSetQuality("low");
    emitter.burst(10, { scaleByQuality: false });
    landBirths(emitter);
    expect(emitter.particleCount).toBe(10);
  });

  it("thins a running play from the tick the level changes", () => {
    const world = newWorld();
    const emitter = emitterIn(world, { expectedCapacity: 64 });
    emitter.play(10);
    tickEmitter(emitter, 1);
    expect(emitter.particleCount).toBe(10);
    fxSetQuality("low");
    tickEmitter(emitter, 1);
    expect(emitter.particleCount).toBe(13);
  });

  it("never thins an emitter that draws a ribbon", () => {
    const world = newWorld();
    const emitter = emitterIn(world, { ribbon: { render: unlitArtifact() } });
    fxSetQuality("low");
    emitter.burst(10);
    landBirths(emitter);
    expect(emitter.particleCount).toBe(10);
  });

  it("does not thin a reaction again: its source's births are thinned already", () => {
    const world = newWorld();
    const source = emitterIn(world, {}, behaviorArtifact({ lifetime: 0.5 }));
    const target = emitterIn(world, { expectedCapacity: 64 });
    connectReaction(source, "death", target, { kind: "burst", count: 5 });
    fxSetQuality("low");
    source.burst(10);
    world.update(0.25);
    world.update(0.5);
    world.update(0.25);
    expect(target.particleCount).toBe(15);
  });
});

describe("minQuality on an emitter", () => {
  it("clears its particles below its level and spawns none until shown again", () => {
    const world = newWorld();
    const emitter = emitterIn(world, { minQuality: "medium" });
    emitter.burst(4);
    landBirths(emitter);
    expect(emitter.particleCount).toBe(4);
    fxSetQuality("low");
    tickEmitter(emitter, 0.1);
    expect(emitter.particleCount).toBe(0);
    emitter.burst(4);
    tickEmitter(emitter, 0.1);
    expect(emitter.particleCount).toBe(0);
    fxSetQuality("medium");
    emitter.burst(5);
    landBirths(emitter);
    expect(emitter.particleCount).toBe(3);
  });

  it("runs a play's time out while hidden, so an ended one does not resume", () => {
    const world = newWorld();
    const emitter = emitterIn(world, { minQuality: "high" });
    fxSetQuality("medium");
    emitter.play(10, { duration: 1 });
    tickEmitter(emitter, 2);
    fxSetQuality("high");
    tickEmitter(emitter, 1);
    expect(emitter.particleCount).toBe(0);
    expect(emitter.isSettled).toBe(true);
  });

  it("can be changed on a built emitter", () => {
    const world = newWorld();
    const emitter = emitterIn(world);
    fxSetQuality("medium");
    emitter.minQuality = "high";
    emitter.burst(4);
    tickEmitter(emitter, 0.1);
    expect(emitter.particleCount).toBe(0);
  });
});

describe("shadows by quality level", () => {
  it("casts no shadow at low and casts again above it", () => {
    const world = newWorld();
    const emitter = emitterIn(world, { castShadow: true });
    const mesh = particlesOf(emitter);
    expect(mesh.castShadow).toBe(true);
    emitter.burst(1);
    fxSetQuality("low");
    tickEmitter(emitter, 0.1);
    expect(mesh.castShadow).toBe(false);
    fxSetQuality("medium");
    tickEmitter(emitter, 0.1);
    expect(mesh.castShadow).toBe(true);
  });

  it("builds no shadow for an emitter created at low, so none comes back above it", () => {
    fxSetQuality("low");
    const world = newWorld();
    const emitter = emitterIn(world, { castShadow: true });
    const mesh = particlesOf(emitter);
    expect(mesh.customDepthMaterial).toBeUndefined();
    fxSetQuality("high");
    tickEmitter(emitter, 0.1);
    expect(mesh.castShadow).toBe(false);
  });
});

describe("the level the shaders and kernels read", () => {
  it("draws the particles with u_quality, the level's index", () => {
    const world = newWorld();
    const emitter = emitterIn(world);
    emitter.burst(1);
    fxSetQuality("medium");
    world.update(0.1);
    expect(emitterUniform(emitter, "u_quality")).toBe(1);
  });

  it("hands the JS kernels the level's index", () => {
    const base = behaviorArtifact({ lifetime: 100 });
    const spawned: number[] = [];
    const updated: number[] = [];
    const behavior: FXBehaviorArtifact = {
      ...base,
      spawn(slots, start, count, seed, bindings, emitter, inherited, quality): void {
        spawned.push(quality);
        base.spawn?.(slots, start, count, seed, bindings, emitter, inherited, quality);
      },
      update(slots, count, deltaTime, seed, bindings, emitter, quality): void {
        updated.push(quality);
        base.update(slots, count, deltaTime, seed, bindings, emitter, quality);
      },
    };
    const world = newWorld();
    const emitter = emitterIn(world, {}, behavior);
    fxSetQuality("low");
    emitter.burst(1);
    tickEmitter(emitter, 0.1);
    tickEmitter(emitter, 0.1);
    expect(spawned).toEqual([0]);
    expect(updated).toEqual([0]);
  });
});

describe("minQuality in an effect", () => {
  it("does not build an emitter or a mesh shown only above the level it is created at", () => {
    fxSetQuality("medium");
    const world = newWorld();
    const effect = new TestEffect(
      effectSpec({
        emitters: [
          emitterSpec("always"),
          emitterSpec("highOnly", { minQuality: "high" }),
          emitterSpec("reacting", {
            reactions: [{ kind: "burst", count: 2, source: 1 }],
          }),
        ],
        meshes: [meshSpec("plain"), meshSpec("highMesh", { minQuality: "high" })],
      }),
      { world },
    );
    expect(effect.getEmitter("always")).toBeDefined();
    expect(effect.getEmitter("highOnly")).toBeUndefined();
    expect(effect.getEmitter("reacting")).toBeDefined();
    expect(effect.getMesh("plain")).toBeDefined();
    expect(effect.getMesh("highMesh")).toBeUndefined();
    effect.setEmitterParam("highOnly", "glow", 1);
    effect.dispose();
  });

  it("hides a built mesh's material below its level, leaving the mesh's own visibility", () => {
    const world = newWorld();
    const effect = new TestEffect(
      effectSpec({ meshes: [meshSpec("mesh0", { minQuality: "medium" })] }),
      { world },
    );
    const mesh = effect.getMesh("mesh0")!;
    world.update(0.1);
    expect((mesh.material as Material).visible).toBe(true);
    fxSetQuality("low");
    world.update(0.1);
    expect((mesh.material as Material).visible).toBe(false);
    expect(mesh.visible).toBe(true);
    effect.dispose();
  });
});
