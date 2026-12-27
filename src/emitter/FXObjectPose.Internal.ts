import { Matrix4, type Mesh, type Object3D, type SkinnedMesh } from "three";

import type { FXValueSlot } from "../artifact/FXArtifact.js";
import {
  FX_BONE_TEXELS,
  FX_OBJECT_ENTRIES,
  FX_OBJECT_FRAME,
  FX_OBJECT_MOTION,
  FX_OBJECT_NORMAL_FRAME,
  FX_OBJECT_PREVIOUS_FRAME,
  FX_SURFACE_TEXEL_FLOATS,
} from "../surfaceTableLayout.js";
import type { FXKernelResources } from "./FXKernelResources.Internal.js";

/** Floats of a 4x4 matrix, a frame or a bone's. */
const MATRIX_FLOATS = FX_BONE_TEXELS * FX_SURFACE_TEXEL_FLOATS;

/** The float of the first bone matrix that is 1 in any pose: its `w` in the translation column. A
 *  skeleton three never updated holds zeros. */
const POSE_MARK = MATRIX_FLOATS - 1;

/** How many of its own intervals a pose may go unchanged before the object counts as still. */
const STILL_AFTER_INTERVALS = 2;

/** The largest cofactor of a frame, relative to its largest component squared, below which the
 *  frame has collapsed into a line or a point and has no normals of its own. */
const COLLAPSED_FRAME = 1e-10;

const FRAME = FX_OBJECT_FRAME * FX_SURFACE_TEXEL_FLOATS;
const PREVIOUS_FRAME = FX_OBJECT_PREVIOUS_FRAME * FX_SURFACE_TEXEL_FLOATS;
const NORMAL_FRAME = FX_OBJECT_NORMAL_FRAME * FX_SURFACE_TEXEL_FLOATS;
const MOTION = FX_OBJECT_MOTION * FX_SURFACE_TEXEL_FLOATS;

const NO_BONES = new Float32Array(0);

/** three's `SkinnedMesh.bindMode` of a mesh drawn through its own world matrix as well. */
const DETACHED_BIND_MODE = "detached";

/**
 * @internal The pose of a mesh of the scene as every simulation sampling its surface reads it (see
 * `surfaceTableLayout.ts`): the object's frame - a mesh's `matrixWorld`, a skinned mesh's
 * `bindMatrix` - and a skinned mesh's bone matrices, copied from its skeleton. One pose a mesh in
 * a world, read once per update of that world, so that the JS and the GPU simulations of every
 * emitter read the same one. three updates the world matrix and the skeleton when it renders the
 * scene, so the pose read is that of its last render unless the app updated them since.
 *
 * The bone matrices are the pose's own copy. A skeleton three has not posed yet reads as the
 * unposed mesh, and the bones of a mesh in three's `detached` bind mode take the mesh's world
 * matrix and inverse bind matrix in, so a point is `bones * frame * vertex` in every case.
 *
 * A pose whose velocity a kernel reads keeps its previous pose: the one before the latest change
 * of the frame or the bones, the motion 1 over the world's time between the two. A pose that goes
 * unchanged for {@link STILL_AFTER_INTERVALS} of that time - an object standing still, a mesh
 * three skips, a paused animation - is still: the motion is 0, as it is before a second pose.
 */
export class FXObjectPose {
  public readonly entries: FXValueSlot<Float32Array> = {
    value: new Float32Array(FX_OBJECT_ENTRIES * FX_SURFACE_TEXEL_FLOATS),
  };
  /** A skinned mesh's bone matrices. Empty for a mesh. */
  public readonly bones: FXValueSlot<Float32Array>;
  /** Those of the previous pose. Empty until a kernel reads the velocity. */
  public readonly previousBones: FXValueSlot<Float32Array> = { value: NO_BONES };
  /** Count the changes of {@link bones} and {@link previousBones}, for a copy of each to follow. */
  public bonesVersion = 0;
  public previousVersion = 0;

  private readonly skinned: SkinnedMesh | undefined;
  /** The bone matrices as the pose takes them when they are not the skeleton's own array. */
  private readonly incoming: Float32Array;
  private readonly currentFrame = new Float64Array(MATRIX_FLOATS);
  /** How many kernels read the velocity. */
  private followers = 0;
  /** Whether the current pose holds one, and the previous one a pose before it. */
  private seen = false;
  private moved = false;
  /** The world's time from the previous pose to the current one, and since the current one. */
  private interval = 0;
  private sinceChange = 0;

  constructor(private readonly mesh: Mesh) {
    this.skinned =
      (mesh as Partial<SkinnedMesh>).isSkinnedMesh === true ? (mesh as SkinnedMesh) : undefined;
    const floats = this.boneCount * MATRIX_FLOATS;
    this.bones = { value: floats === 0 ? NO_BONES : new Float32Array(floats) };
    this.incoming = floats === 0 ? NO_BONES : new Float32Array(floats);
    const entries = this.entries.value;
    for (let axis = 0; axis < 3; axis += 1) {
      entries[NORMAL_FRAME + axis * FX_SURFACE_TEXEL_FLOATS + axis] = 1;
    }
    this.read(0);
  }

  /** The number of bones, so of matrices in either set. */
  public get boneCount(): number {
    return this.skinned?.skeleton.bones.length ?? 0;
  }

  /** Has the pose keep its previous one from now on, for one more kernel reading the velocity. */
  public follow(): void {
    this.followers += 1;
    if (this.previousBones.value.length !== this.bones.value.length) {
      this.previousBones.value = new Float32Array(this.bones.value.length);
    }
  }

  /** Gives up one {@link follow}. The last one drops the history. */
  public unfollow(): void {
    this.followers -= 1;
    if (this.followers === 0) {
      this.forget();
    }
  }

  /**
   * Drops the previous pose, so the object is still until it has moved from where it is now: for
   * an object the app has put somewhere else in one step.
   */
  public forget(): void {
    this.seen = false;
    this.moved = false;
    this.interval = 0;
    this.sinceChange = 0;
    this.entries.value[MOTION] = 0;
  }

  /** Reads the pose into the entries and the bones, `deltaTime` of the world's time after the
   *  read before. */
  public read(deltaTime: number): void {
    const frame = (this.skinned?.bindMatrix ?? this.mesh.matrixWorld).elements;
    const entries = this.entries.value;
    entries.set(frame, FRAME);
    if (this.skinned === undefined) {
      this.writeNormalFrame(frame);
    }
    const posed = this.skinned === undefined || this.skinned.skeleton.boneMatrices[POSE_MARK] === 1;
    const bones = this.bonesOf(posed);
    const current = this.bones.value;
    const differs = !startsWith(bones, current) || !startsWith(frame, this.currentFrame);
    if (this.followers > 0) {
      this.sinceChange += deltaTime;
      if (posed && (differs || !this.seen)) {
        this.keepPrevious();
      }
      const moving =
        posed && this.moved && this.sinceChange <= STILL_AFTER_INTERVALS * this.interval;
      entries[MOTION] = moving ? 1 / this.interval : 0;
    }
    if (differs) {
      current.set(current.length === bones.length ? bones : bones.subarray(0, current.length));
      this.currentFrame.set(frame);
      this.bonesVersion += 1;
    }
  }

  /** Takes the pose held so far as the previous one, before a changed pose replaces it. */
  private keepPrevious(): void {
    if (this.seen) {
      this.previousBones.value.set(this.bones.value);
      this.entries.value.set(this.currentFrame, PREVIOUS_FRAME);
      this.interval = this.sinceChange;
      this.moved = this.interval > 0;
      this.previousVersion += 1;
    }
    this.seen = true;
    this.sinceChange = 0;
  }

  /**
   * The bone matrices to take: the skeleton's own in three's default bind mode, three's array as
   * it is. In `detached` mode each one after the mesh's world matrix and inverse bind matrix, and
   * for a skeleton without a pose that placement alone for every bone.
   */
  private bonesOf(posed: boolean): Float32Array {
    const mesh = this.skinned;
    if (mesh === undefined) {
      return NO_BONES;
    }
    const detached = (mesh.bindMode as string) === DETACHED_BIND_MODE;
    if (posed && !detached) {
      return mesh.skeleton.boneMatrices;
    }
    const placement = detached
      ? PLACEMENT.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse).elements
      : IDENTITY;
    const source = mesh.skeleton.boneMatrices;
    const incoming = this.incoming;
    for (let bone = 0; bone < incoming.length; bone += MATRIX_FLOATS) {
      if (posed) {
        multiplyInto(incoming, bone, placement, source);
      } else {
        incoming.set(placement, bone);
      }
    }
    return incoming;
  }

  /**
   * Writes the matrix that takes the mesh's normals into the world: the cofactors of the frame's
   * axes, which point along the inverse transpose and exist where it does not (a mesh flattened
   * along an axis), by the sign of the determinant. A frame collapsed into a line or a point keeps
   * the one it had.
   */
  private writeNormalFrame(frame: ArrayLike<number>): void {
    let largest = 0;
    let longest = 0;
    for (let axis = 0; axis < 3; axis += 1) {
      const next = ((axis + 1) % 3) * 4;
      const last = ((axis + 2) % 3) * 4;
      for (let row = 0; row < 3; row += 1) {
        const up = (row + 1) % 3;
        const down = (row + 2) % 3;
        const cofactor =
          frame[next + up] * frame[last + down] - frame[next + down] * frame[last + up];
        COFACTORS[axis * 3 + row] = cofactor;
        largest = Math.max(largest, Math.abs(cofactor));
        longest = Math.max(longest, Math.abs(frame[axis * 4 + row]));
      }
    }
    if (largest <= COLLAPSED_FRAME * longest * longest) {
      return;
    }
    const determinant = frame[0] * COFACTORS[0] + frame[1] * COFACTORS[1] + frame[2] * COFACTORS[2];
    const scale = (determinant < 0 ? -1 : 1) / largest;
    const entries = this.entries.value;
    for (let axis = 0; axis < 3; axis += 1) {
      for (let row = 0; row < 3; row += 1) {
        entries[NORMAL_FRAME + axis * FX_SURFACE_TEXEL_FLOATS + row] =
          COFACTORS[axis * 3 + row] * scale;
      }
    }
  }
}

/** One frame's cofactors, column by column, read back before the next frame's are written. */
const COFACTORS = new Float64Array(9);

/** A detached mesh's world matrix after its inverse bind matrix, read back before the next one. */
const PLACEMENT = new Matrix4();

/**
 * @internal The poses of the meshes of the scene that the emitters of one world sample, one a mesh
 * whatever number of kernels read it, held while one does. The world reads them all once per
 * update, before its emitters tick.
 */
export class FXObjectPoseRegistry {
  private readonly held = new Map<Mesh, { readonly pose: FXObjectPose; users: number }>();

  /** The pose of `mesh` for one more kernel, read now when it is new. */
  public claim(mesh: Mesh): FXObjectPose {
    let entry = this.held.get(mesh);
    if (entry === undefined) {
      entry = { pose: new FXObjectPose(mesh), users: 0 };
      this.held.set(mesh, entry);
    }
    entry.users += 1;
    return entry.pose;
  }

  /** Gives up one {@link claim} on the pose of `mesh`. */
  public release(mesh: Mesh): void {
    const entry = this.held.get(mesh);
    if (entry === undefined) {
      return;
    }
    entry.users -= 1;
    if (entry.users === 0) {
      this.held.delete(mesh);
    }
  }

  /** Reads every pose, `deltaTime` of the world's time after the read before. */
  public read(deltaTime: number): void {
    for (const entry of this.held.values()) {
      entry.pose.read(deltaTime);
    }
  }

  /** Drops the previous pose of `object`, if a kernel samples it (see {@link FXObjectPose.forget}). */
  public forget(object: Object3D): void {
    this.held.get(object as Mesh)?.pose.forget();
  }
}

/**
 * @internal The poses of the object surfaces of one kernel's resources, claimed from the registry
 * of its world until {@link release}.
 */
export class FXObjectPoses {
  /** Each pose, by the binding of its surface. */
  public readonly byName: Readonly<Record<string, FXObjectPose>>;
  private readonly claims: {
    readonly name: string;
    readonly mesh: Mesh;
    readonly pose: FXObjectPose;
    readonly follows: boolean;
  }[] = [];
  private released = false;

  /** `moving` are the surfaces, by binding, whose velocity the kernel reads (see
   *  `FXKernelResourceNames.movingSurfaces`). */
  constructor(
    private readonly registry: FXObjectPoseRegistry,
    resources: FXKernelResources,
    moving: readonly string[] = [],
  ) {
    const poses: Record<string, FXObjectPose> = {};
    for (const name in resources) {
      const resource = resources[name];
      if (resource.kind !== "objectSurface" && resource.kind !== "skinnedSurface") {
        continue;
      }
      const pose = registry.claim(resource.mesh);
      const follows = moving.includes(name);
      if (follows) {
        pose.follow();
      }
      this.claims.push({ name, mesh: resource.mesh, pose, follows });
      poses[name] = pose;
    }
    this.byName = poses;
  }

  /** Whether the kernel reads the velocity of the surface `name`. */
  public follows(name: string): boolean {
    return this.claims.some((claim) => claim.follows && claim.name === name);
  }

  /** Gives the poses up. A second call is a no-op. */
  public release(): void {
    if (this.released) {
      return;
    }
    this.released = true;
    for (const claim of this.claims) {
      if (claim.follows) {
        claim.pose.unfollow();
      }
      this.registry.release(claim.mesh);
    }
  }
}

const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Writes `left * right[at..]`, two column-major 4x4 matrices, into `into` at `at`. */
function multiplyInto(
  into: Float32Array,
  at: number,
  left: ArrayLike<number>,
  right: ArrayLike<number>,
): void {
  for (let column = 0; column < 4; column += 1) {
    const x = right[at + column * 4];
    const y = right[at + column * 4 + 1];
    const z = right[at + column * 4 + 2];
    const w = right[at + column * 4 + 3];
    for (let row = 0; row < 4; row += 1) {
      into[at + column * 4 + row] =
        left[row] * x + left[4 + row] * y + left[8 + row] * z + left[12 + row] * w;
    }
  }
}

/** Whether `values` begins with `prefix`. */
function startsWith(values: ArrayLike<number>, prefix: ArrayLike<number>): boolean {
  for (let i = 0; i < prefix.length; i += 1) {
    if (values[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}
