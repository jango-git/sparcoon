import type { Mesh } from "three";
import { Matrix4, Vector3 } from "three";
import { afterEach, describe, expect, it } from "vitest";

import type {
  FXRenderArtifact,
  FXRenderArtifactsByGLSLTier,
  FXSimulationSpace,
} from "../../src/artifact/FXArtifact";
import type { FXEffectEmitterSpec } from "../../src/effect/FXEffectSpec";
import type { FXDrawInputs } from "../../src/render/FXDrawInputs";
import { FXWorld } from "../../src/world/FXWorld";
import {
  behaviorArtifact,
  placingBehavior,
  renderForBothTargets,
  unlitArtifact,
} from "../helpers/artifacts";
import { drawOrders } from "../helpers/drawOrder";
import { effectSpec, emitterSpec, IDENTITY_TRANSFORM, TestEffect } from "../helpers/effectSpecs";
import { particlesOf, ribbonOf, trailOf } from "../helpers/internals";

const worlds: FXWorld[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) {
    world.dispose();
  }
});

const BURST = [{ time: 0, kind: "burst", count: 2 }] as const;

/** Reads the emitter's matrix on the GPU, as World Matrix does. */
const MATRIX_READING = unlitArtifact({ vertexBody: ["vec4 corner = modelMatrix * vec4(1.0);"] });

function blended(render: FXRenderArtifact = unlitArtifact()): FXRenderArtifactsByGLSLTier {
  return renderForBothTargets({ ...render, options: { renderMode: "blending" } });
}

/** A blended emitter `height` above its effect's origin, bursting at once. */
function emitterAt(
  name: string,
  height: number,
  over: Partial<FXEffectEmitterSpec> = {},
): FXEffectEmitterSpec {
  return emitterSpec(name, {
    render: blended(),
    transform: { ...IDENTITY_TRANSFORM, position: [0, height, 0] },
    events: BURST,
    ...over,
  });
}

function inSpace(space: FXSimulationSpace, name: string, height: number): FXEffectEmitterSpec {
  return emitterAt(name, height, {
    render: blended({ ...unlitArtifact(), simulationSpace: space }),
    behavior: { ...behaviorArtifact({ lifetime: 100 }), simulationSpace: space },
  });
}

function effectOf(...emitters: FXEffectEmitterSpec[]): { effect: TestEffect; world: FXWorld } {
  const world = new FXWorld();
  worlds.push(world);
  return { effect: new TestEffect(effectSpec({ duration: 1, emitters }), { world }), world };
}

/** An effect of `emitters` that has spawned at a point away from it. */
function spawned(...emitters: FXEffectEmitterSpec[]): { effect: TestEffect; world: FXWorld } {
  const built = effectOf(...emitters);
  built.effect.position.set(0.3, 0.1, -0.2);
  built.effect.spawnAt({ position: [3, 1, 2] });
  built.world.update(0.125);
  return built;
}

function meshOf(effect: TestEffect, name: string): Mesh {
  return particlesOf(effect.getEmitter(name)!);
}

function ordersOf(effect: TestEffect): string[] {
  const names = effect.children.map((child, index) => [String(index), child.children[0] as Mesh]);
  return [...new Set(drawOrders(effect, Object.fromEntries(names) as Record<string, Mesh>))];
}

/** Where the matrix three draws `mesh` with puts the mesh's own origin. */
function placeOf(mesh: Mesh): number[] {
  return new Vector3().setFromMatrixPosition(mesh.matrixWorld).toArray();
}

describe("draw order of an effect's emitters", () => {
  it("is the effect's from every side once it spawns at a point", () => {
    const { effect } = spawned(
      emitterAt("fire", 0.5),
      emitterAt("smoke", -0.5),
      emitterAt("dust", 2),
    );
    expect(ordersOf(effect)).toEqual(["0 1 2"]);
  });

  it("is the effect's while the effect moves", () => {
    const { effect, world } = spawned(emitterAt("fire", 0.5), emitterAt("smoke", -0.5));
    effect.position.set(1.37, 0.41, -2.13);
    effect.rotation.set(0.3, 1.1, -0.2);
    expect(ordersOf(effect)).toEqual(["0 1"]);
    world.update(0.125);
    expect(ordersOf(effect)).toEqual(["0 1"]);
  });

  it("is by depth while the effect plays, a play after a spawn included", () => {
    const { effect, world } = spawned(emitterAt("fire", 0.5), emitterAt("smoke", -0.5));
    effect.play();
    world.update(0.125);
    expect(ordersOf(effect).sort()).toEqual(["0 1", "1 0"]);
    effect.spawnAt({ position: [1, 0, 0] });
    expect(ordersOf(effect).sort()).toEqual(["0 1", "1 0"]);
  });

  it("puts a trail and a ribbon after their particles whichever way the camera turns", () => {
    const { effect, world } = effectOf(
      emitterAt("comet", 0.5, {
        behavior: placingBehavior(100),
        trail: { render: blended(), frames: 4, sampleInterval: 0.03125 },
        ribbon: { render: blended() },
      }),
    );
    effect.play();
    world.update(0.125);
    world.update(0.125);
    const emitter = effect.getEmitter("comet")!;
    const orders = drawOrders(effect, {
      particles: particlesOf(emitter),
      trail: trailOf(emitter).mesh,
      ribbon: ribbonOf(emitter).mesh,
    });
    expect([...new Set(orders)]).toEqual(["particles trail ribbon"]);
  });
});

describe("spaces of an effect spawned at a point", () => {
  it("leaves the pose of every emitter and its rotation and scale in the mesh", () => {
    const turn = Math.SQRT1_2;
    const { effect } = spawned(
      emitterAt("fire", 0.5, {
        transform: { position: [0, 0.5, 0], rotation: [0, turn, 0, turn], scale: [2, 2, 2] },
      }),
      emitterAt("smoke", -0.5),
    );
    effect.updateMatrixWorld();
    const emitter = effect.getEmitter("fire")!;
    expect(new Vector3().setFromMatrixPosition(emitter.matrixWorld).y).toBeCloseTo(0.6);
    const expected = new Matrix4().copy(emitter.matrixWorld).copyPosition(effect.matrixWorld);
    expect(meshOf(effect, "fire").matrixWorld.elements).toEqual(expected.elements);
  });

  it("draws particles in the emitter's space where the emitter stands", () => {
    const { effect } = spawned(inSpace("emitter", "shield", 0.5), emitterAt("smoke", -0.5));
    effect.updateMatrixWorld();
    const emitter = effect.getEmitter("shield")!;
    expect(meshOf(effect, "shield").matrixWorld.elements).toEqual(emitter.matrixWorld.elements);
  });

  it("draws particles reading the emitter's matrix where the emitter stands", () => {
    const { effect } = spawned(
      emitterAt("glow", 0.5, { render: blended(MATRIX_READING) }),
      emitterAt("smoke", -0.5),
    );
    effect.updateMatrixWorld();
    const emitter = effect.getEmitter("glow")!;
    expect(meshOf(effect, "glow").matrixWorld.elements).toEqual(emitter.matrixWorld.elements);
  });

  it("orders the other emitters by the one that keeps its place, wherever it is in the list", () => {
    const first = spawned(
      inSpace("emitter", "shield", 0.5),
      emitterAt("fire", 0.5),
      emitterAt("smoke", 2),
    );
    expect(ordersOf(first.effect)).toEqual(["0 1 2"]);
    const last = spawned(
      emitterAt("fire", 0.5),
      emitterAt("smoke", 2),
      inSpace("emitter", "shield", 0.5),
    );
    expect(ordersOf(last.effect)).toEqual(["0 1 2"]);
    last.effect.position.set(1.37, 0.41, -2.13);
    last.effect.rotation.set(0.3, 1.1, -0.2);
    expect(ordersOf(last.effect)).toEqual(["0 1 2"]);
  });

  it("hands the draw stage of particles, trails and ribbons the emitter's own matrix", () => {
    const heights: Record<string, number> = {};
    const reading = (name: string): FXRenderArtifactsByGLSLTier =>
      blended({
        ...unlitArtifact(),
        compute: (inputs: FXDrawInputs): void => {
          heights[name] = inputs.modelMatrix[13];
        },
      });
    spawned(
      emitterAt("comet", 0.5, {
        render: reading("particles"),
        behavior: placingBehavior(100),
        trail: { render: reading("trail"), frames: 4, sampleInterval: 0.03125 },
        ribbon: { render: reading("ribbon"), section: 2 },
      }),
    );
    expect(heights.particles).toBeCloseTo(0.6);
    expect(heights.trail).toBeCloseTo(0.6);
    expect(heights.ribbon).toBeCloseTo(0.6);
  });

  it("fires a direct burst after a spawn from the emitter's pose", () => {
    const { effect, world } = spawned(
      emitterAt("fire", 0.5, { behavior: placingBehavior(100) }),
      emitterAt("smoke", -0.5),
    );
    const births: number[][] = [];
    effect.getEmitter("fire")!.onParticleEvent("birth", ({ position }) => {
      births.push([...position]);
    });
    effect.getEmitter("fire")!.burst(1);
    world.update(0.125);
    expect(births).toHaveLength(1);
    expect(births[0][1]).toBeCloseTo(0.6);
  });

  it("returns every mesh to its emitter on play and on stop", () => {
    for (const reset of ["play", "stop"] as const) {
      const { effect } = spawned(emitterAt("fire", 0.5), emitterAt("smoke", -0.5));
      effect.updateMatrixWorld();
      expect(placeOf(meshOf(effect, "fire"))[1]).toBeCloseTo(0.1);
      effect[reset]();
      effect.updateMatrixWorld();
      expect(placeOf(meshOf(effect, "fire"))[1]).toBeCloseTo(0.6);
    }
  });
});
