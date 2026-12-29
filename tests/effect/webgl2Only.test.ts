import type { WebGLRenderer } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  FXBehaviorInterface,
  FXKernelSurface,
  FXParticleKernelArtifact,
} from "../../src/artifact/FXArtifact";
import type { FXEffectSpec } from "../../src/effect/FXEffectSpec";
import { fxKernelRunsOnEveryGPU } from "../../src/emitter/FXKernelLimits.Internal";
import { fxSetQuality } from "../../src/quality/FXQuality";
import { FXWorld } from "../../src/world/FXWorld";
import { behaviorArtifact, unlitArtifact } from "../helpers/artifacts";
import { effectSpec, emitterSpec, meshSpec, TestEffect } from "../helpers/effectSpecs";
import { isGPUDriven } from "../helpers/internals";
import { kernelVertexSource } from "../helpers/kernelUniforms";
import { mockRenderer } from "../helpers/mockWebGL";

/* What an effect exported for WebGL2 only ships: no baseline artifacts, and no JS simulation of an
   emitter its GPU kernel simulates. */

const KERNEL: FXParticleKernelArtifact = {
  vertexSource: kernelVertexSource("uniform float b_param_wind;\n"),
  fragmentSource: "#version 300 es\nvoid main(){}",
  buffers: [
    { name: "position", stride: 3 },
    { name: "lifecycle", stride: 3 },
  ],
  transformFeedbackVaryings: ["out_position", "out_lifecycle"],
  bindings: { b_param_wind: { value: 0 } },
};
const INTERFACE: FXBehaviorInterface = {
  bindings: { b_param_wind: { value: 0 } },
  inherit: { stride: 2, defaults: [0, 1] },
};
const STANDARD_ONLY = { standard: unlitArtifact() };
const onGPU = { render: STANDARD_ONLY, behavior: INTERFACE, gpuBehavior: KERNEL };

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
  vi.restoreAllMocks();
});

describe("an effect exported for WebGL2 only", () => {
  it("simulates on the GPU by its kernel alone, its parameters and inherited values working", () => {
    const world = newWorld();
    const { renderer, gl } = mockRenderer();
    const effect = new TestEffect(
      effectSpec({
        duration: 1,
        emitters: [
          emitterSpec("sparks", { ...onGPU, events: [{ kind: "burst", time: 0, count: 2 }] }),
        ],
      }),
      { world, renderer },
    );
    expect(isGPUDriven(effect.getEmitter("sparks")!)).toBe(true);
    effect.setEmitterParam("sparks", "wind", 3);
    effect.spawnAt({ position: [0, 0, 0], inherited: { sparks: [4, 5] } });
    world.update(0.1);
    expect(gl.uniforms.get("b_param_wind")).toBe(3);
    expect(() => {
      effect.spawnAt({ position: [0, 0, 0], inherited: { sparks: [4] } });
    }).toThrow(/inherited\.sparks/);
  });

  it.each<[string, Partial<FXEffectSpec>]>([
    ["a particle render", { emitters: [emitterSpec("e", { render: STANDARD_ONLY })] }],
    ["a behavior", { emitters: [emitterSpec("e", { behavior: INTERFACE, gpuBehavior: KERNEL })] }],
    [
      "a trail",
      {
        emitters: [
          emitterSpec("e", { trail: { render: STANDARD_ONLY, frames: 4, sampleInterval: 0.1 } }),
        ],
      },
    ],
    ["a mesh", { meshes: [meshSpec("m", { render: STANDARD_ONLY })] }],
    [
      "an emitter not built at this quality level",
      { emitters: [emitterSpec("e", { render: STANDARD_ONLY, minQuality: "high" })] },
    ],
  ])("throws without WebGL2 for %s, with nothing built", (_, over) => {
    fxSetQuality("low");
    const world = newWorld();
    const webgl1 = {
      isWebGLRenderer: true,
      capabilities: { isWebGL2: false },
    } as unknown as WebGLRenderer;
    for (const options of [{ world }, { world, renderer: webgl1 }]) {
      expect(() => new TestEffect(effectSpec(over), options)).toThrow(
        /exported for WebGL2 only - pass options\.renderer/,
      );
    }
  });

  it("throws where the GPU cannot hold the kernel, with no CPU simulation to fall back to", () => {
    const spec = effectSpec({ emitters: [emitterSpec("sparks", onGPU)] });
    const { renderer } = mockRenderer({ maxFeedbackComponents: 4 });
    expect(() => new TestEffect(spec, { world: newWorld(), renderer })).toThrow(
      /FXTransformFeedbackSimulationHolder/,
    );
  });

  it("refuses a reaction to an emitter only the GPU simulates", () => {
    const spec = effectSpec({
      emitters: [
        emitterSpec("shell", onGPU),
        emitterSpec("sparks", {
          behavior: behaviorArtifact({ lifetime: 1 }),
          reactions: [{ source: 0, kind: "burst", count: 2 }],
        }),
      ],
    });
    expect(
      () => new TestEffect(spec, { world: newWorld(), renderer: mockRenderer().renderer }),
    ).toThrow(/reacts to emitter #0, which has no CPU simulation/);
  });
});

describe("fxKernelRunsOnEveryGPU", () => {
  const surfaces = (
    count: number,
    over: Partial<FXKernelSurface> = {},
  ): Record<string, FXKernelSurface> =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `s${String(index)}`,
        { mesh: "rock", attributes: [{ name: "position", components: 3 }], ...over },
      ]),
    );

  it.each([
    [63, true],
    [64, false],
  ])("counts a particle of %i floats: %s", (floats, runs) => {
    const buffers = [{ name: "wide", stride: floats }];
    expect(fxKernelRunsOnEveryGPU({ buffers })).toBe(runs);
  });

  it("counts the buffers and every texture a kernel may read", () => {
    const { buffers } = KERNEL;
    const many = Array.from({ length: 17 }, (_, index) => ({
      name: `b${String(index)}`,
      stride: 1,
    }));
    expect(fxKernelRunsOnEveryGPU({ buffers: many })).toBe(false);
    expect(fxKernelRunsOnEveryGPU({ buffers, surfaces: surfaces(8) })).toBe(true);
    expect(fxKernelRunsOnEveryGPU({ buffers, surfaces: surfaces(8), sceneDepth: true })).toBe(
      false,
    );
    const skinned = surfaces(5, { pose: "skinned" });
    expect(fxKernelRunsOnEveryGPU({ buffers, surfaces: skinned })).toBe(true);
    const moving = surfaces(5, { pose: "skinned", moving: true });
    expect(fxKernelRunsOnEveryGPU({ buffers, surfaces: moving })).toBe(false);
  });
});
