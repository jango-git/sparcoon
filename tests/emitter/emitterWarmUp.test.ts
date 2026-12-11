import { type Mesh, PerspectiveCamera } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FXParticleKernelArtifact } from "../../src/artifact/FXArtifact";
import { FXEmitter } from "../../src/emitter/FXEmitter";
import { fxEmitterStripMesh } from "../../src/strip/FXEmitterStrips.Internal";
import { FXWorld } from "../../src/world/FXWorld";
import { behaviorArtifact, unlitArtifact } from "../helpers/artifacts";
import { gpuParticlesOf, isGPUDriven, landBirths, particlesOf } from "../helpers/internals";
import { kernelVertexSource } from "../helpers/kernelUniforms";
import {
  callsNamed,
  type MockGL,
  type MockGLOptions,
  type MockRenderer,
  mockRenderer,
} from "../helpers/mockWebGL";

const KERNEL: FXParticleKernelArtifact = {
  vertexSource: kernelVertexSource(""),
  fragmentSource: "#version 300 es\nvoid main(){}",
  buffers: [
    { name: "position", stride: 3 },
    { name: "lifecycle", stride: 3 },
  ],
  transformFeedbackVaryings: ["out_position", "out_lifecycle"],
  bindings: {},
};

const worlds: FXWorld[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) {
    world.dispose();
  }
  vi.restoreAllMocks();
});

function newWorld(): FXWorld {
  const world = new FXWorld();
  worlds.push(world);
  return world;
}

function cpuEmitter(world: FXWorld = newWorld()): FXEmitter {
  return FXEmitter.fromArtifacts(
    behaviorArtifact({ lifetime: 5 }),
    { particles: unlitArtifact(), expectedCapacity: 8 },
    world,
  );
}

function gpuEmitter(
  options: MockGLOptions = {},
  sorted = false,
): { emitter: FXEmitter; mock: MockRenderer } {
  const mock = mockRenderer(options);
  const emitter = FXEmitter.fromArtifacts(
    behaviorArtifact({ lifetime: 5 }),
    {
      particles: unlitArtifact(),
      gpuKernel: KERNEL,
      renderer: mock.renderer,
      expectedCapacity: 8,
      ...(sorted ? { camera: new PerspectiveCamera(), sort: {} } : {}),
    },
    newWorld(),
  );
  expect(isGPUDriven(emitter)).toBe(true);
  return { emitter, mock };
}

function instanceCountOf(mesh: Mesh): number | undefined {
  return (mesh.geometry as { instanceCount?: number }).instanceCount;
}

/** The `[first, count]` of each recorded draw. */
function draws(gl: MockGL): unknown[][] {
  return callsNamed(gl, "drawArrays").map((call) => call.args.slice(1));
}

describe("FXEmitter warm-up", () => {
  it("shows a settled CPU emitter drawing one dead slot, changing no particle, until it finishes", () => {
    const emitter = cpuEmitter();
    const mesh = particlesOf(emitter);
    expect(mesh.visible).toBe(false);
    expect(instanceCountOf(mesh)).toBe(0);

    emitter.startWarmUp();
    expect(mesh.visible).toBe(true);
    expect(instanceCountOf(mesh)).toBe(1);
    expect(emitter.particleCount).toBe(0);
    expect(emitter.isSettled).toBe(true);
    expect(mesh.instanceCount).toBe(0);

    emitter.finishWarmUp();
    expect(mesh.visible).toBe(false);
    expect(instanceCountOf(mesh)).toBe(0);
  });

  it("stays shown through world updates until it finishes", () => {
    const world = newWorld();
    const emitter = cpuEmitter(world);
    emitter.startWarmUp();
    world.update(1 / 60);
    world.update(1 / 60);
    expect(particlesOf(emitter).visible).toBe(true);
    expect(instanceCountOf(particlesOf(emitter))).toBe(1);
  });

  it("draws its live particles as before, and one dead slot again once a reset kills them", () => {
    const emitter = cpuEmitter();
    emitter.startWarmUp();
    emitter.burst(3);
    landBirths(emitter);
    expect(instanceCountOf(particlesOf(emitter))).toBe(3);

    emitter.reset();
    expect(particlesOf(emitter).visible).toBe(true);
    expect(instanceCountOf(particlesOf(emitter))).toBe(1);
  });

  it("draws one segment of its trail, and keeps the particles of a strip-only emitter hidden", () => {
    const emitter = FXEmitter.fromArtifacts(
      behaviorArtifact({ lifetime: 5 }),
      { expectedCapacity: 4, trail: { render: unlitArtifact(), frames: 4, sampleInterval: 0.1 } },
      newWorld(),
    );
    const trail = fxEmitterStripMesh(emitter, "trail");
    if (trail === undefined) {
      throw new Error("expected a trail");
    }

    emitter.startWarmUp();
    expect(trail.visible).toBe(true);
    expect(instanceCountOf(trail)).toBe(1);
    expect(particlesOf(emitter).visible).toBe(false);

    emitter.finishWarmUp();
    expect(trail.visible).toBe(false);
    expect(instanceCountOf(trail)).toBe(0);
  });

  it("runs the GPU simulation pass once into a scratch slot, writing no slot of the ring", () => {
    const { emitter, mock } = gpuEmitter();
    const particles = gpuParticlesOf(emitter);
    const ring = [particles.readBuffer(), particles.writeBuffer()];
    mock.gl.calls.length = 0;

    emitter.startWarmUp();
    expect(callsNamed(mock.gl, "beginTransformFeedback")).toHaveLength(1);
    expect(draws(mock.gl)).toEqual([[0, 1]]);
    const feedback = callsNamed(mock.gl, "bindBufferBase").map((call) => call.args[2]);
    const scratch = feedback.find((buffer) => buffer !== null);
    expect(scratch).toBeDefined();
    expect(ring).not.toContain(scratch);
    expect(callsNamed(mock.gl, "deleteBuffer").map((call) => call.args[0])).toEqual([scratch]);
    expect(callsNamed(mock.gl, "bindBufferRange")).toEqual([]);
    expect(particles.readBuffer()).toBe(ring[0]);

    expect(particles.visible).toBe(true);
    expect(instanceCountOf(particles)).toBe(1);
    emitter.finishWarmUp();
    expect(particles.visible).toBe(false);
    expect(instanceCountOf(particles)).toBe(0);
  });

  it("ranks the slots of a sorted GPU emitter once", () => {
    const { emitter, mock } = gpuEmitter({}, true);
    mock.gl.calls.length = 0;
    emitter.startWarmUp();
    expect(draws(mock.gl)).toEqual([
      [0, 1],
      [0, 8],
    ]);
  });

  it("runs no pass of a GPU simulation whose program the driver rejected", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { emitter, mock } = gpuEmitter({ failLink: true });
    mock.gl.calls.length = 0;
    emitter.startWarmUp();
    expect(callsNamed(mock.gl, "beginTransformFeedback")).toEqual([]);
    expect(gpuParticlesOf(emitter).visible).toBe(true);
  });
});
