import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  Matrix3,
  Matrix4,
  Mesh,
  Skeleton,
  SkinnedMesh,
} from "three";
import { afterEach, describe, expect, it } from "vitest";

import type {
  FXAttributeDecl,
  FXBehaviorArtifact,
  FXKernelSurface,
} from "../../src/artifact/FXArtifact";
import { FXEmitter } from "../../src/emitter/FXEmitter";
import {
  type FXKernelResource,
  kernelResourcesOf,
} from "../../src/emitter/FXKernelResources.Internal";
import { FXObjectPose } from "../../src/emitter/FXObjectPose.Internal";
import {
  FX_OBJECT_ENTRIES,
  FX_OBJECT_FRAME,
  FX_OBJECT_MOTION,
  FX_OBJECT_NORMAL_FRAME,
  FX_OBJECT_PREVIOUS_FRAME,
  FX_SURFACE_TEXEL_FLOATS,
  fxSurfaceInputNames,
} from "../../src/surfaceTableLayout";
import { FXWorld } from "../../src/world/FXWorld";
import { behaviorArtifact, unlitArtifact } from "../helpers/artifacts";
import { landBirths } from "../helpers/internals";

function triangle(skinned: boolean): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
  );
  if (skinned) {
    geometry.setAttribute(
      "skinIndex",
      new BufferAttribute(new Uint16Array([0, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0]), 4),
    );
    geometry.setAttribute(
      "skinWeight",
      new BufferAttribute(new Float32Array([1, 0, 0, 0, 0.25, 0.75, 0, 0, 0.5, 0.5, 0, 0]), 4),
    );
  }
  return geometry;
}

/** A mesh of {@link triangle} bound to two bones, placed at x = 2. */
function arm(skinned = true): SkinnedMesh {
  const mesh = new SkinnedMesh(triangle(skinned));
  const root = new Bone();
  const tip = new Bone();
  tip.position.y = 1;
  root.add(tip);
  mesh.add(root);
  mesh.position.x = 2;
  mesh.updateMatrixWorld(true);
  mesh.bind(new Skeleton([root, tip]));
  return mesh;
}

/** A mesh of {@link triangle} at x = 2, scaled by 2 along y. */
function rock(): Mesh {
  const mesh = new Mesh(triangle(false));
  mesh.position.x = 2;
  mesh.scale.y = 2;
  mesh.updateMatrixWorld(true);
  return mesh;
}

const POSITION: FXAttributeDecl = { name: "position", components: 3 };
const SKIN: readonly FXAttributeDecl[] = [
  { name: "skinIndex", components: 4 },
  { name: "skinWeight", components: 4 },
];

/** The surface of `mesh` with `pose`. */
function surface(
  mesh: Mesh,
  pose: NonNullable<FXKernelSurface["pose"]>,
  attributes: readonly FXAttributeDecl[] = [POSITION],
): Extract<FXKernelResource, { kind: "surface" }> {
  const resource = kernelResourcesOf(
    { surfaces: { s: { mesh: "body", pose, attributes } } },
    { geometries: {}, meshes: { body: mesh }, volumes: {} },
    "test",
  )["s"];
  if (resource.kind !== "surface") {
    throw new Error("no surface");
  }
  return resource;
}

/** The `count` columns of entry `first` on, as a flat array of their `size` leading floats. */
function columns(entries: Float32Array, first: number, count: number, size: number): number[] {
  return Array.from({ length: count }, (_, column) => {
    const at = (first + column) * FX_SURFACE_TEXEL_FLOATS;
    return [...entries.subarray(at, at + size)];
  }).flat();
}

/** A behavior sampling the surface of the mesh `mesh` through binding `s`, recording the bindings its
 *  spawn reads. */
function sampling(
  pose: NonNullable<FXKernelSurface["pose"]>,
  mesh: string,
  seen: Record<string, unknown>[],
  moving = false,
): FXBehaviorArtifact {
  const base = behaviorArtifact();
  const names = fxSurfaceInputNames("s");
  return {
    ...base,
    surfaces: { s: { mesh, pose, moving, attributes: [POSITION] } },
    spawn(slots, start, count, seed, bindings, emitter, inherited, quality): void {
      seen.push({
        triangles: bindings["s"]?.value,
        bones: bindings[names.bones]?.value,
        entries: Float32Array.from(bindings[names.entries]?.value as Float32Array),
      });
      base.spawn?.(slots, start, count, seed, bindings, emitter, inherited, quality);
    },
  };
}

const MOTION = FX_OBJECT_MOTION * FX_SURFACE_TEXEL_FLOATS;

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const motionOf = (pose: FXObjectPose): number => pose.entries.value[MOTION];

/** The nine floats of a 3x3 matrix over its largest one, rounded: its columns at any length. */
function directionsOf(matrix: ArrayLike<number>): number[] {
  const values = Array.from({ length: 9 }, (_, index) => matrix[index]);
  const largest = Math.max(...values.map(Math.abs));
  return values.map((value) => Math.round((value / largest) * 1e5) / 1e5 + 0);
}

/** {@link directionsOf} the normal frame of `entries`. */
function directions(entries: Float32Array): number[] {
  return directionsOf(columns(entries, FX_OBJECT_NORMAL_FRAME, 3, 3));
}

describe("surfaces on objects of the scene", () => {
  it("reads a skinned mesh's bone indices and weights as any attribute, with the mesh that poses them", () => {
    const mesh = arm();
    const { vertices, object } = surface(mesh, "skinned", SKIN);
    expect(object).toEqual({ mesh, moving: false });
    expect(vertices.texels).toBe(3 * 2);
    expect([...vertices.data.subarray(8, 12)]).toEqual([1, 0, 0, 0]);
    expect([...vertices.data.subarray(20, 24)]).toEqual([0.5, 0.5, 0, 0]);
  });

  it("reads a mesh's vertices as a shape's, unplaced", () => {
    const { vertices } = surface(rock(), "object");
    expect([...vertices.data.subarray(4, 7)]).toEqual([1, 0, 0]);
  });

  it("requires the mesh, and a skinned one's skeleton and skin attributes", () => {
    expect(() =>
      kernelResourcesOf(
        { surfaces: { s: { mesh: "missing", pose: "object", attributes: [POSITION] } } },
        { geometries: {}, meshes: {}, volumes: {} },
        "test",
      ),
    ).toThrow(/no mesh "missing"/);
    expect(() => surface(rock(), "skinned")).toThrow(/no skinned mesh/);
    expect(() => surface(arm(), "object")).toThrow(/is a skinned mesh/);
    expect(() => surface(new SkinnedMesh(triangle(true)), "skinned")).toThrow(/no skinned mesh/);
    expect(() => surface(arm(false), "skinned", SKIN)).toThrow(/skinIndex/);
  });
});

describe("FXEmitter surfaces on objects of the scene", () => {
  const worlds: FXWorld[] = [];
  const world = (): FXWorld => {
    const made = new FXWorld();
    worlds.push(made);
    return made;
  };
  afterEach(() => {
    for (const made of worlds.splice(0)) {
      made.dispose();
    }
  });

  it("hands the behavior a mesh's table and entries: its world matrix and normal frame", () => {
    const seen: Record<string, unknown>[] = [];
    const mesh = rock();
    const emitter = FXEmitter.fromArtifacts(
      sampling("object", "rock", seen),
      { particles: unlitArtifact(), meshes: { rock: mesh } },
      world(),
    );
    emitter.burst(1);
    landBirths(emitter);
    const [{ entries }] = seen as { entries: Float32Array }[];
    expect(entries).toHaveLength(FX_OBJECT_ENTRIES * FX_SURFACE_TEXEL_FLOATS);
    expect(columns(entries, FX_OBJECT_FRAME, 4, 4)).toEqual([...mesh.matrixWorld.elements]);
    const normal = new Matrix3().getNormalMatrix(mesh.matrixWorld);
    expect(directions(entries)).toEqual(directionsOf(normal.elements));
  });

  it("hands the behavior a skinned mesh's table, its own copy of the bone matrices and its bind matrix", () => {
    const seen: Record<string, unknown>[] = [];
    const mesh = arm();
    const scene = world();
    const emitter = FXEmitter.fromArtifacts(
      sampling("skinned", "arm", seen),
      { particles: unlitArtifact(), meshes: { arm: mesh } },
      scene,
    );
    emitter.burst(1);
    landBirths(emitter);
    const unposed = Float32Array.from((seen[0] as { bones: Float32Array }).bones);
    mesh.skeleton.bones[1].rotation.z = 0.5;
    mesh.updateMatrixWorld(true);
    mesh.skeleton.update();
    scene.update(0);
    emitter.burst(1);
    landBirths(emitter);

    const [first, posed] = seen as {
      triangles: Float32Array;
      bones: Float32Array;
      entries: Float32Array;
    }[];
    expect(first.triangles[0]).toBe(1);
    expect([...unposed]).toEqual([...IDENTITY, ...IDENTITY]);
    expect(posed.bones).not.toBe(mesh.skeleton.boneMatrices);
    expect([...posed.bones]).toEqual([...mesh.skeleton.boneMatrices.subarray(0, 32)]);
    expect(columns(posed.entries, FX_OBJECT_FRAME, 4, 4)).toEqual([...mesh.bindMatrix.elements]);
  });

  it("keeps the pose bindings through a value scrub of the same name", () => {
    const seen: Record<string, unknown>[] = [];
    const mesh = arm();
    const emitter = FXEmitter.fromArtifacts(
      sampling("skinned", "arm", seen),
      { particles: unlitArtifact(), meshes: { arm: mesh } },
      world(),
    );
    emitter.applyValues({ bindings: { [fxSurfaceInputNames("s").bones]: 7 } });
    emitter.burst(1);
    landBirths(emitter);
    expect(seen[0]["bones"]).toBeInstanceOf(Float32Array);
  });

  it("keeps one pose a mesh for every emitter of a world, until the last one is destroyed", () => {
    const mesh = rock();
    const scene = world();
    const seen: Record<string, unknown>[] = [];
    const build = (): FXEmitter =>
      FXEmitter.fromArtifacts(
        sampling("object", "rock", seen),
        { particles: unlitArtifact(), meshes: { rock: mesh } },
        scene,
      );
    const first = build();
    const second = build();
    const pose = scene.objectPoses.claim(mesh);
    scene.objectPoses.release(mesh);
    first.destroy();
    expect(scene.objectPoses.claim(mesh)).toBe(pose);
    scene.objectPoses.release(mesh);
    second.destroy();
    expect(scene.objectPoses.claim(mesh)).not.toBe(pose);
    scene.objectPoses.release(mesh);
  });

  it("reads a pose on the world's clock, which an emitter's prewarm does not move", () => {
    const mesh = rock();
    const scene = world();
    const emitter = FXEmitter.fromArtifacts(
      sampling("object", "rock", [], true),
      { particles: unlitArtifact(), meshes: { rock: mesh } },
      scene,
    );
    const pose = scene.objectPoses.claim(mesh);
    scene.update(0.01);
    emitter.prewarm(2);
    mesh.position.x = 3;
    mesh.updateMatrixWorld(true);
    scene.update(0.01);
    expect(motionOf(pose)).toBeCloseTo(1 / 0.01, 6);
    scene.objectPoses.release(mesh);
  });

  it("forgets how a mesh moved, so a step it was put through is no velocity", () => {
    const mesh = rock();
    const scene = world();
    FXEmitter.fromArtifacts(
      sampling("object", "rock", [], true),
      { particles: unlitArtifact(), meshes: { rock: mesh } },
      scene,
    );
    const pose = scene.objectPoses.claim(mesh);
    scene.update(0.01);
    mesh.position.x = 300;
    mesh.updateMatrixWorld(true);
    scene.forgetMotion(mesh);
    scene.update(0.01);
    expect(motionOf(pose)).toBe(0);
    mesh.position.x = 301;
    mesh.updateMatrixWorld(true);
    scene.update(0.01);
    expect(motionOf(pose)).toBeCloseTo(1 / 0.01, 6);
    expect(columns(pose.entries.value, FX_OBJECT_PREVIOUS_FRAME, 4, 4)[12]).toBe(300);
    scene.objectPoses.release(mesh);
  });
});

describe("FXObjectPose", () => {
  const followed = (mesh: Mesh): FXObjectPose => {
    const pose = new FXObjectPose(mesh);
    pose.follow();
    return pose;
  };

  it("keeps a skinned pose before the latest change, and moves by 1 over the time between them", () => {
    const mesh = arm();
    const pose = followed(mesh);
    mesh.skeleton.update();
    pose.read(0.01);
    const first = Float32Array.from(mesh.skeleton.boneMatrices.subarray(0, 32));
    expect(motionOf(pose)).toBe(0);

    pose.read(0.01);
    mesh.skeleton.bones[1].rotation.z = 0.5;
    mesh.updateMatrixWorld(true);
    mesh.skeleton.update();
    pose.read(0.01);
    expect([...pose.previousBones.value]).toEqual([...first]);
    expect([...pose.bones.value]).toEqual([...mesh.skeleton.boneMatrices.subarray(0, 32)]);
    expect(motionOf(pose)).toBeCloseTo(1 / 0.02, 6);
  });

  it("counts the changes of each set of bone matrices", () => {
    const mesh = arm();
    const pose = followed(mesh);
    mesh.skeleton.update();
    pose.read(0.01);
    const { bonesVersion, previousVersion } = pose;
    pose.read(0.01);
    expect(pose.bonesVersion).toBe(bonesVersion);
    mesh.skeleton.bones[1].rotation.z = 0.5;
    mesh.updateMatrixWorld(true);
    mesh.skeleton.update();
    pose.read(0.01);
    expect(pose.bonesVersion).toBe(bonesVersion + 1);
    expect(pose.previousVersion).toBe(previousVersion + 1);
  });

  it("moves a mesh by its world matrix, keeping the one before as the previous frame", () => {
    const mesh = rock();
    const pose = followed(mesh);
    pose.read(0.01);
    const first = [...mesh.matrixWorld.elements];
    mesh.position.x = 3;
    mesh.updateMatrixWorld(true);
    pose.read(0.01);
    expect(columns(pose.entries.value, FX_OBJECT_PREVIOUS_FRAME, 4, 4)).toEqual(first);
    expect(motionOf(pose)).toBeCloseTo(1 / 0.01, 6);
    expect(pose.previousBones.value).toHaveLength(0);
  });

  it("counts a pose left unchanged for two of its intervals as still", () => {
    const mesh = arm();
    const pose = followed(mesh);
    mesh.skeleton.update();
    pose.read(0.01);
    mesh.skeleton.bones[1].rotation.z = 0.5;
    mesh.updateMatrixWorld(true);
    mesh.skeleton.update();
    pose.read(0.02);
    pose.read(0.04);
    expect(motionOf(pose)).toBeCloseTo(1 / 0.02, 6);
    pose.read(0.001);
    expect(motionOf(pose)).toBe(0);
  });

  it("keeps no previous pose and no motion for a pose whose velocity no kernel reads", () => {
    const mesh = arm();
    const pose = new FXObjectPose(mesh);
    mesh.skeleton.update();
    pose.read(0.01);
    mesh.skeleton.bones[1].rotation.z = 0.5;
    mesh.updateMatrixWorld(true);
    mesh.skeleton.update();
    pose.read(0.01);
    expect(pose.previousBones.value).toHaveLength(0);
    expect(motionOf(pose)).toBe(0);
  });

  it("reads a skeleton three has not posed as the unposed mesh, with no motion into its first pose", () => {
    const mesh = arm();
    const pose = followed(mesh);
    pose.read(0.01);
    expect([...pose.bones.value]).toEqual([...IDENTITY, ...IDENTITY]);
    mesh.skeleton.bones[1].rotation.z = 0.5;
    mesh.updateMatrixWorld(true);
    mesh.skeleton.update();
    pose.read(0.01);
    expect(motionOf(pose)).toBe(0);
  });

  it("takes a detached mesh's world matrix and inverse bind matrix into its bones", () => {
    const mesh = arm();
    mesh.bindMode = "detached";
    mesh.skeleton.bones[1].rotation.z = 0.5;
    mesh.position.x = 7;
    mesh.updateMatrixWorld(true);
    mesh.skeleton.update();
    const pose = new FXObjectPose(mesh);
    const placement = new Matrix4().multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
    const expected = [0, 1].flatMap((bone) => [
      ...placement.clone().multiply(new Matrix4().fromArray(mesh.skeleton.boneMatrices, bone * 16))
        .elements,
    ]);
    pose.bones.value.forEach((value, index) => {
      expect(value).toBeCloseTo(expected[index], 5);
    });
  });

  it("keeps the normals of a mesh flattened along an axis, and its last ones once it collapses", () => {
    const mesh = rock();
    mesh.scale.set(1, 0, 1);
    mesh.updateMatrixWorld(true);
    const pose = new FXObjectPose(mesh);
    expect(directions(pose.entries.value)).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0]);
    mesh.scale.set(0, 0, 0);
    mesh.updateMatrixWorld(true);
    pose.read(0.01);
    expect(directions(pose.entries.value)).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0]);
  });

  it("turns the normal frame of a mirrored mesh as three's normal matrix does", () => {
    const mesh = rock();
    mesh.scale.set(-1, 2, 1);
    mesh.rotation.z = 0.4;
    mesh.updateMatrixWorld(true);
    const pose = new FXObjectPose(mesh);
    const normal = new Matrix3().getNormalMatrix(mesh.matrixWorld);
    expect(directions(pose.entries.value)).toEqual(directionsOf(normal.elements));
  });
});
