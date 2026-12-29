import {
  Bone,
  BufferGeometry,
  PerspectiveCamera,
  Skeleton,
  SkinnedMesh,
  type WebGLRenderer,
} from "three";
import { WebGLRenderTarget } from "three-current";
import { expect, it } from "vitest";

import type { FXParticleKernelArtifact } from "../../src/artifact/FXArtifact";
import { FXEmitter } from "../../src/emitter/FXEmitter";
import type { FXKernelResource } from "../../src/emitter/FXKernelResources.Internal";
import { FXTransformFeedbackSimulationHolder } from "../../src/emitter/FXTransformFeedbackSimulationHolder";
import { FXWorld } from "../../src/world/FXWorld";
import { behaviorArtifact, unlitArtifact } from "../helpers/artifacts";
import { CURRENT_REVISION, currentRenderer } from "../helpers/currentRenderer";
import { isGPUDriven } from "../helpers/internals";
import { kernelVertexSource } from "../helpers/kernelUniforms";
import { callsNamed } from "../helpers/mockWebGL";

const KERNEL: FXParticleKernelArtifact = {
  vertexSource: kernelVertexSource(),
  fragmentSource: "#version 300 es\nvoid main(){}",
  buffers: [
    { name: "position", stride: 3 },
    { name: "lifecycle", stride: 3 },
  ],
  transformFeedbackVaryings: ["out_position", "out_lifecycle"],
  bindings: {},
};

function gpuEmitter(renderer: WebGLRenderer, world: FXWorld, sorted: boolean): FXEmitter {
  const emitter = FXEmitter.fromArtifacts(
    behaviorArtifact({ lifetime: 5 }),
    {
      particles: unlitArtifact(),
      gpuKernel: KERNEL,
      renderer,
      expectedCapacity: 16,
      ...(sorted ? { sort: { fraction: 1 }, camera: new PerspectiveCamera() } : {}),
    },
    world,
  );
  expect(isGPUDriven(emitter)).toBe(true);
  return emitter;
}

const tables = {
  triangles: { data: new Float32Array(5 * 4), texels: 5 },
  vertices: { data: new Float32Array(3 * 4), texels: 3 },
};

function skinnedMesh(): SkinnedMesh {
  const mesh = new SkinnedMesh(new BufferGeometry());
  mesh.bind(new Skeleton([new Bone()]));
  return mesh;
}

const RESOURCES: Readonly<Record<string, FXKernelResource>> = {
  "a mesh surface": { kind: "surface", ...tables },
  "a skinned surface": {
    kind: "surface",
    ...tables,
    object: { mesh: skinnedMesh(), moving: false },
  },
  "a volume": {
    kind: "volume",
    table: {
      data: new Float32Array(16),
      bytes: new Uint8Array(8),
      width: 2,
      height: 2,
      depth: 2,
    },
  },
};

/** What builds GPU resources outside the world's tick, by what it builds. */
const BUILDS: readonly (readonly [string, (renderer: WebGLRenderer, world: FXWorld) => void])[] = [
  [
    "a sorted emitter",
    (renderer, world): void => {
      gpuEmitter(renderer, world, true);
    },
  ],
  ...Object.entries(RESOURCES).map(
    ([name, resource]) =>
      [
        name,
        (renderer: WebGLRenderer, world: FXWorld): void => {
          new FXTransformFeedbackSimulationHolder(renderer, KERNEL, world.objectPoses, {
            u_resource: resource,
          });
        },
      ] as const,
  ),
];

it("runs on a three that tracks the unpack parameters", () => {
  expect(CURRENT_REVISION).toBeGreaterThanOrEqual(184);
});

it.each([
  ["unsorted", false],
  ["sorted", true],
])(
  "leaves three's texture uploads no driver query after a tick with an emitter %s",
  (_, sorted) => {
    const current = currentRenderer();
    const world = new FXWorld();
    gpuEmitter(current.renderer, world, sorted).burst(4);
    for (const upload of [current.copyIntoTexture, current.uploadRange]) {
      current.gl.calls.length = 0;
      world.update(1 / 60);
      expect(callsNamed(current.gl, "beginTransformFeedback")).toHaveLength(1);
      current.clearQueries();
      upload();
      expect(callsNamed(current.gl, "texSubImage2D").length).toBeGreaterThan(0);
      expect(current.queries).toEqual([]);
    }
    world.dispose();
  },
);

it.each(BUILDS)("leaves three's texture uploads no driver query after building %s", (_, build) => {
  const current = currentRenderer();
  const world = new FXWorld();
  current.copyIntoTexture();
  build(current.renderer, world);
  current.clearQueries();
  current.copyIntoTexture();
  expect(current.queries).toEqual([]);
  world.dispose();
});

it.each(BUILDS)("keeps the render target set on the renderer while building %s", (_, build) => {
  const { renderer } = currentRenderer();
  const world = new FXWorld();
  const target = new WebGLRenderTarget(4, 4);
  renderer.setRenderTarget(target);
  build(renderer, world);
  expect(renderer.getRenderTarget()).toBe(target);
  world.dispose();
});
