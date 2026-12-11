import { type Mesh, type Object3D, PerspectiveCamera, Scene, type WebGLRenderer } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FXParticleKernelArtifact } from "../../src/artifact/FXArtifact";
import { FXWorld } from "../../src/world/FXWorld";
import { effectSpec, emitterSpec, meshSpec, TestEffect } from "../helpers/effectSpecs";
import { gpuParticlesOf, particlesOf } from "../helpers/internals";
import { callsNamed, type MockRenderer, mockRenderer } from "../helpers/mockWebGL";

const camera = new PerspectiveCamera();

// A world per test, disposed after it, so no effect outlives its test.
const worlds: FXWorld[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) {
    world.dispose();
  }
});

function effect(): TestEffect {
  const world = new FXWorld();
  worlds.push(world);
  return new TestEffect(effectSpec({ emitters: [emitterSpec("sparks")] }), { world });
}

const KERNEL: FXParticleKernelArtifact = {
  vertexSource: "#version 300 es\nvoid main(){}",
  fragmentSource: "#version 300 es\nvoid main(){}",
  buffers: [
    { name: "position", stride: 3 },
    { name: "lifecycle", stride: 3 },
  ],
  transformFeedbackVaryings: ["out_position", "out_lifecycle"],
  bindings: {},
};

/** A renderer that compiles with `methods`, drawing into the canvas. */
function stubRenderer(methods: Record<string, unknown>): WebGLRenderer {
  return {
    isWebGLRenderer: true,
    getRenderTarget: () => null,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget: () => undefined,
    ...methods,
  } as unknown as WebGLRenderer;
}

/** What three does after drawing `mesh`. */
function drawn(mesh: Object3D): void {
  mesh.onAfterRender(
    undefined as unknown as WebGLRenderer,
    new Scene(),
    camera,
    (mesh as Mesh).geometry,
    (mesh as Mesh).material as never,
    null as never,
  );
}

function instanceCountOf(mesh: Mesh): number | undefined {
  return (mesh.geometry as { instanceCount?: number }).instanceCount;
}

/** An effect simulating one emitter on the GPU of `mock`. */
function gpuEffect(mock: MockRenderer): TestEffect {
  const world = new FXWorld();
  worlds.push(world);
  const target = new TestEffect(
    effectSpec({ emitters: [emitterSpec("sparks", { gpuBehavior: KERNEL })] }),
    { world, renderer: mock.renderer },
  );
  expect(target.getEmitter("sparks")?.simulationPrograms).toHaveLength(1);
  return target;
}

describe("FXEffect.compile", () => {
  it("waits for the GPU simulation's build as well as for three's programs", async () => {
    vi.useFakeTimers();
    try {
      const mock = mockRenderer({ parallelShaderCompile: true });
      const target = gpuEffect(mock);
      let done = false;
      void target
        .compile(stubRenderer({ compileAsync: () => Promise.resolve() }), camera)
        .then(() => {
          done = true;
        });
      await vi.advanceTimersByTimeAsync(50);
      expect(done).toBe(false);
      mock.gl.finishBuilds();
      await vi.advanceTimersByTimeAsync(20);
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends the GPU simulation off to build when the effect is created, without waiting for it", () => {
    const mock = mockRenderer({ parallelShaderCompile: true });
    gpuEffect(mock);
    expect(callsNamed(mock.gl, "linkProgram")).toHaveLength(1);
    expect(callsNamed(mock.gl, "getProgramParameter")).toEqual([]);
    expect(callsNamed(mock.gl, "getUniformLocation")).toEqual([]);
  });

  it("without KHR_parallel_shader_compile, simulationReady waits for the build in a timer, not in the call", async () => {
    const mock = mockRenderer();
    const target = gpuEffect(mock);
    const ready = target.simulationReady();
    expect(callsNamed(mock.gl, "getProgramParameter")).toEqual([]);
    await ready;
    expect(callsNamed(mock.gl, "getProgramParameter").length).toBeGreaterThan(0);
  });

  it("resolves simulationReady at once for an effect simulated on the CPU", async () => {
    await effect().simulationReady();
  });

  it("awaits compileAsync for the effect alone, lit by the given scene", async () => {
    let finish = (): void => undefined;
    const compileAsync = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const renderer = stubRenderer({ compile: vi.fn(), compileAsync });
    const target = effect();
    const scene = new Scene();

    let done = false;
    const compiled = target.compile(renderer, camera, scene).then(() => {
      done = true;
    });
    expect(compileAsync).toHaveBeenCalledWith(target, camera, scene);
    await Promise.resolve();
    expect(done).toBe(false);

    finish();
    await compiled;
    expect(done).toBe(true);
    expect(renderer.compile).not.toHaveBeenCalled();
  });

  it("lights the effect by itself without a scene", async () => {
    const compileAsync = vi.fn(() => Promise.resolve());
    const target = effect();
    await target.compile(stubRenderer({ compileAsync }), camera);
    expect(compileAsync).toHaveBeenCalledWith(target, camera, null);
  });

  it("compiles the whole scene synchronously on three r157", async () => {
    const compile = vi.fn();
    const scene = new Scene();
    await effect().compile(stubRenderer({ compile }), camera, scene);
    expect(compile).toHaveBeenCalledWith(scene, camera);
  });

  it("compiles nothing once disposed", async () => {
    const compileAsync = vi.fn(() => Promise.resolve());
    const target = effect();
    target.dispose();
    await target.compile(stubRenderer({ compileAsync }), camera);
    expect(compileAsync).not.toHaveBeenCalled();
  });
});

describe("FXEffect.compile warm-up", () => {
  function effectIn(spec = effectSpec({ emitters: [emitterSpec("sparks")] })): {
    effect: TestEffect;
    world: FXWorld;
  } {
    const world = new FXWorld();
    worlds.push(world);
    return { effect: new TestEffect(spec, { world }), world };
  }

  const compiled = (target: TestEffect): Promise<void> =>
    target.compile(stubRenderer({ compileAsync: () => Promise.resolve() }), camera);

  it("has every emitter draw with nothing shown until the first frame that draws the effect has ended", async () => {
    vi.useFakeTimers();
    try {
      const { effect: target, world } = effectIn();
      const emitter = target.getEmitter("sparks");
      if (emitter === undefined) {
        throw new Error("expected an emitter");
      }
      const mesh = particlesOf(emitter);
      await compiled(target);
      expect(mesh.visible).toBe(true);
      expect(instanceCountOf(mesh)).toBe(1);
      expect(emitter.isSettled).toBe(true);

      world.update(1 / 60);
      expect(mesh.visible).toBe(true);

      drawn(mesh);
      expect(mesh.visible).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(mesh.visible).toBe(false);
      expect(instanceCountOf(mesh)).toBe(0);
      expect(Object.prototype.hasOwnProperty.call(mesh, "onAfterRender")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts once the programs are built", async () => {
    let finish = (): void => undefined;
    const compileAsync = (): Promise<void> =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const { effect: target } = effectIn();
    const mesh = particlesOf(target.getEmitter("sparks") as never);
    const done = target.compile(stubRenderer({ compileAsync }), camera);
    await Promise.resolve();
    expect(mesh.visible).toBe(false);
    finish();
    await done;
    expect(mesh.visible).toBe(true);
  });

  it("runs the GPU passes once and resets three's state after them", async () => {
    const mock = mockRenderer();
    const target = gpuEffect(mock);
    await target.compile(mock.renderer, camera);
    await target.compile(mock.renderer, camera);

    expect(callsNamed(mock.gl, "beginTransformFeedback")).toHaveLength(1);
    const order = mock.gl.calls.map((call) => call.name);
    expect(order.lastIndexOf("resetState")).toBeGreaterThan(
      order.lastIndexOf("beginTransformFeedback"),
    );
    const particles = gpuParticlesOf(target.getEmitter("sparks") as never);
    expect(particles.visible).toBe(true);
    expect(instanceCountOf(particles)).toBe(1);
  });

  it("draws a VFX mesh outside the camera's view until the first frame that draws the effect has ended", async () => {
    vi.useFakeTimers();
    try {
      const { effect: target } = effectIn(effectSpec({ meshes: [meshSpec("plane")] }));
      const mesh = target.getMesh("plane");
      if (mesh === undefined) {
        throw new Error("expected a mesh");
      }
      expect(mesh.frustumCulled).toBe(true);
      await compiled(target);
      expect(mesh.frustumCulled).toBe(false);
      drawn(mesh);
      await vi.advanceTimersByTimeAsync(0);
      expect(mesh.frustumCulled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("calls a hook a mesh has of its own on that frame, and puts it back", async () => {
    vi.useFakeTimers();
    try {
      const { effect: target } = effectIn();
      const mesh = particlesOf(target.getEmitter("sparks") as never);
      const own = vi.fn();
      mesh.onAfterRender = own;
      await compiled(target);
      drawn(mesh);
      expect(own).toHaveBeenCalledTimes(1);
      expect(mesh.onAfterRender).toBe(own);
      await vi.advanceTimersByTimeAsync(0);
      expect(mesh.visible).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes its hooks off when the effect is disposed before a frame draws it", async () => {
    const { effect: target } = effectIn();
    const mesh = particlesOf(target.getEmitter("sparks") as never);
    await compiled(target);
    target.dispose();
    expect(Object.prototype.hasOwnProperty.call(mesh, "onAfterRender")).toBe(false);
  });
});
