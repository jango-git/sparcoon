import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  Data3DTexture,
  Mesh,
  RedFormat,
  Skeleton,
  SkinnedMesh,
} from "three";
import { expect, it } from "vitest";

import { FXCameraView } from "../../src/emitter/FXCameraView.Internal";
import { kernelResourcesOf } from "../../src/emitter/FXKernelResources.Internal";
import {
  type FXKernelTextureNeeds,
  kernelTextureSources,
  kernelTextureUnits,
  releaseTextureSources,
} from "../../src/emitter/FXKernelTextures.Internal";
import { FXObjectPoseRegistry, FXObjectPoses } from "../../src/emitter/FXObjectPose.Internal";
import { mockRenderer } from "../helpers/mockWebGL";

function triangle(): BufferGeometry {
  const geometry = new BufferGeometry();
  const attribute = (name: string, values: readonly number[], size: number): void => {
    geometry.setAttribute(name, new BufferAttribute(new Float32Array(values), size));
  };
  attribute("position", [0, 0, 0, 1, 0, 0, 0, 1, 0], 3);
  attribute(
    "skinIndex",
    Array.from({ length: 12 }, () => 0),
    4,
  );
  attribute(
    "skinWeight",
    Array.from({ length: 12 }, () => 0.25),
    4,
  );
  return geometry;
}

function arm(): SkinnedMesh {
  const mesh = new SkinnedMesh(triangle());
  const bone = new Bone();
  mesh.add(bone);
  mesh.bind(new Skeleton([bone]));
  return mesh;
}

function volume(): Data3DTexture {
  const texture = new Data3DTexture(new Uint8Array(8), 2, 2, 2);
  texture.format = RedFormat;
  return texture;
}

const SHARED_ARM = arm();
const ASSETS = {
  geometries: { shape: triangle() },
  meshes: { rock: new Mesh(triangle()), arm: arm(), left: SHARED_ARM, right: SHARED_ARM },
  volumes: { field: volume() },
};

const EVERY_KIND: FXKernelTextureNeeds = {
  meshSurfaces: { u_shape: "shape" },
  objectSurfaces: { u_rock: "rock" },
  skinnedSurfaces: { u_arm: "arm" },
  volumes: { u_field: "field" },
};

it.each<[string, FXKernelTextureNeeds]>([
  ["nothing", {}],
  ["one resource of each kind", EVERY_KIND],
  ["moving surfaces", { ...EVERY_KIND, movingSurfaces: ["u_rock", "u_arm"] }],
  ["the scene depth", { ...EVERY_KIND, sceneDepth: true }],
  [
    "one mesh under two names, one of them moving",
    { skinnedSurfaces: { u_left: "left", u_right: "right" }, movingSurfaces: ["u_left"] },
  ],
])("counts from the artifact the textures a kernel gets: %s", (_, kernel) => {
  const { renderer } = mockRenderer();
  const resources = kernelResourcesOf(kernel, ASSETS, "test");
  const poses = new FXObjectPoses(new FXObjectPoseRegistry(), resources, kernel.movingSurfaces);
  const view = kernel.sceneDepth === true ? new FXCameraView() : undefined;
  const sources = kernelTextureSources(renderer, resources, poses, view);
  expect(kernelTextureUnits(kernel)).toBe(sources.length);
  releaseTextureSources(sources);
  poses.release();
});
