import {
  type Material,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  Scene,
  type WebGLRenderer,
} from "three";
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

/** A three program as {@link threeRenderer} builds it. */
interface StubProgram {
  ready: boolean;
  reads: number;
  isReady(): boolean;
  getUniforms(): unknown;
}

/**
 * A three r158+ renderer drawing into the canvas. Its `compile` builds a program for every mesh's
 * material, `ready` at once or once `finish` is called; disposing a material drops its program.
 */
function threeRenderer(options: { parallelShaderCompile?: boolean; ready?: boolean } = {}): {
  renderer: WebGLRenderer;
  compile: ReturnType<typeof vi.fn>;
  compileAsync: ReturnType<typeof vi.fn>;
  programs: Map<Material, StubProgram>;
  finish(): void;
} {
  const programs = new Map<Material, StubProgram>();
  const compile = vi.fn((object: Object3D) => {
    const materials = new Set<Material>();
    object.traverse((child) => {
      if (!(child as Mesh).isMesh) {
        return;
      }
      const material = (child as Mesh).material as Material;
      materials.add(material);
      if (!programs.has(material)) {
        programs.set(material, {
          ready: options.ready ?? true,
          reads: 0,
          isReady(): boolean {
            return this.ready;
          },
          getUniforms(): unknown {
            this.reads++;
            return {};
          },
        });
        material.addEventListener("dispose", () => {
          programs.delete(material);
        });
      }
    });
    return materials;
  });
  const compileAsync = vi.fn();
  const context = {
    isContextLost: () => false,
    getExtension: (name: string) =>
      options.parallelShaderCompile === true && name === "KHR_parallel_shader_compile" ? {} : null,
  };
  const renderer = stubRenderer({
    compile,
    compileAsync,
    getContext: () => context,
    properties: { get: (material: Material) => ({ currentProgram: programs.get(material) }) },
  });
  return {
    renderer,
    compile,
    compileAsync,
    programs,
    finish: () => {
      for (const program of programs.values()) {
        program.ready = true;
      }
    },
  };
}

/** Whether `promise` has resolved, read after timers advance. */
function track(promise: Promise<void>): { done: boolean } {
  const state = { done: false };
  void promise.then(() => {
    state.done = true;
  });
  return state;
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
      void target.compile(threeRenderer().renderer, camera).then(() => {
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

  it("compiles the effect alone, lit by the given scene, and waits for three's programs", async () => {
    vi.useFakeTimers();
    try {
      const three = threeRenderer({ parallelShaderCompile: true, ready: false });
      const target = effect();
      const scene = new Scene();

      const state = track(target.compile(three.renderer, camera, scene));
      expect(three.compile).toHaveBeenCalledWith(target, camera, scene);
      expect(three.programs.size).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(50);
      expect(state.done).toBe(false);

      three.finish();
      await vi.advanceTimersByTimeAsync(10);
      expect(state.done).toBe(true);
      expect(three.compileAsync).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lights the effect by itself without a scene", async () => {
    const three = threeRenderer();
    const target = effect();
    await target.compile(three.renderer, camera);
    expect(three.compile).toHaveBeenCalledWith(target, camera, null);
  });

  it("without KHR_parallel_shader_compile, links each of three's programs in a timer callback of its own", async () => {
    vi.useFakeTimers();
    try {
      const world = new FXWorld();
      worlds.push(world);
      const target = new TestEffect(
        effectSpec({ emitters: [emitterSpec("sparks"), emitterSpec("smoke")] }),
        { world },
      );
      const three = threeRenderer();
      const state = track(target.compile(three.renderer, camera));
      const reads = (): number[] => [...three.programs.values()].map((program) => program.reads);
      expect(reads()).toHaveLength(2);
      expect(reads()).toEqual([0, 0]);

      await vi.runOnlyPendingTimersAsync();
      expect(reads().sort()).toEqual([0, 1]);
      expect(state.done).toBe(false);

      await vi.runOnlyPendingTimersAsync();
      expect(reads()).toEqual([1, 1]);
      expect(state.done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves when the effect is disposed while three's programs build", async () => {
    vi.useFakeTimers();
    try {
      const three = threeRenderer({ parallelShaderCompile: true, ready: false });
      const target = effect();
      const state = track(target.compile(three.renderer, camera));
      await vi.advanceTimersByTimeAsync(20);
      expect(state.done).toBe(false);

      target.dispose();
      await vi.advanceTimersByTimeAsync(10);
      expect(state.done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("compiles the whole scene synchronously on three r157", async () => {
    const compile = vi.fn();
    const scene = new Scene();
    await effect().compile(stubRenderer({ compile }), camera, scene);
    expect(compile).toHaveBeenCalledWith(scene, camera);
  });

  it("compiles nothing once disposed", async () => {
    const three = threeRenderer();
    const target = effect();
    target.dispose();
    await target.compile(three.renderer, camera);
    expect(three.compile).not.toHaveBeenCalled();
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

  /** Compiles `target` with programs built at once, advancing fake timers when they are on. */
  async function compiled(target: TestEffect): Promise<void> {
    const done = target.compile(threeRenderer().renderer, camera);
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(0);
    }
    await done;
  }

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
    vi.useFakeTimers();
    try {
      const three = threeRenderer({ parallelShaderCompile: true, ready: false });
      const { effect: target } = effectIn();
      const mesh = particlesOf(target.getEmitter("sparks") as never);
      const state = track(target.compile(three.renderer, camera));
      await vi.advanceTimersByTimeAsync(20);
      expect(mesh.visible).toBe(false);
      three.finish();
      await vi.advanceTimersByTimeAsync(10);
      expect(state.done).toBe(true);
      expect(mesh.visible).toBe(true);
    } finally {
      vi.useRealTimers();
    }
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
