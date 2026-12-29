import type { WebGLRenderer } from "three";

import type { FXParticleKernelArtifact, FXValueSlot } from "../artifact/FXArtifact.js";
import {
  createDataTexture,
  dataTextureSize,
  uploadDataTexels,
} from "../render/FXDataTexture.Internal.js";
import { resetThreeState } from "../render/FXDeferredStateReset.Internal.js";
import { FX_BONE_TEXELS, fxSurfaceInputNames } from "../surfaceTableLayout.js";
import type { FXCameraView } from "./FXCameraView.Internal.js";
import { type FXContextLease, FXContextLeases } from "./FXContextLeases.Internal.js";
import type { FXKernelResource, FXKernelResources } from "./FXKernelResources.Internal.js";
import type { FXObjectPose, FXObjectPoses } from "./FXObjectPose.Internal.js";
import type { FXProgramUniforms } from "./FXProgramUniforms.Internal.js";
import { FXSceneDepthBinding } from "./FXSceneDepthBinding.Internal.js";
import { acquireSurfaceTexture } from "./FXSurfaceTexture.Internal.js";
import { acquireVolumeTexture } from "./FXVolumeTexture.Internal.js";

/** @internal A texture a built kernel program reads, bound before each pass on its own unit. */
export interface FXTextureBinding {
  bind(renderer: WebGLRenderer, unit: number): void;
}

/**
 * @internal A texture a kernel's program may read, one texture unit each: what it binds in a built
 * program, `undefined` when the program does not read it (compiled away).
 */
export interface FXTextureSource {
  bindingIn(uniforms: FXProgramUniforms): FXTextureBinding | undefined;
  release(): void;
}

/**
 * @internal The textures of a kernel, in unit order: each resource's tables, for a skinned surface
 * with the bone matrices of its pose in `poses` (and those of its previous pose where the kernel
 * reads the velocity), and the scene depth `view` holds when the kernel reads it. The tables are
 * uploaded now, the bone matrices before each pass that follows a change of them.
 */
export function kernelTextureSources(
  renderer: WebGLRenderer,
  resources: FXKernelResources,
  poses: FXObjectPoses,
  view: FXCameraView | undefined,
): FXTextureSource[] {
  const sources: FXTextureSource[] = [];
  try {
    for (const name in resources) {
      const resource = resources[name];
      addTableSources(sources, renderer, name, resource);
      if (resource.kind === "surface" && resource.object !== undefined) {
        addBoneSources(sources, renderer, name, poses.byName[name], resource.object.moving);
      }
    }
  } catch (error) {
    releaseTextureSources(sources);
    throw error;
  }
  if (view !== undefined) {
    sources.push(unowned((uniforms) => FXSceneDepthBinding.of(uniforms, view)));
  }
  return sources;
}

/** What {@link kernelTextureUnits} reads of a kernel. */
export type FXKernelTextureNeeds = Pick<
  FXParticleKernelArtifact,
  "surfaces" | "volumes" | "sceneDepth"
>;

/** @internal How many textures {@link kernelTextureSources} gives for `kernel`, from the artifact
 *  alone. */
export function kernelTextureUnits(kernel: FXKernelTextureNeeds): number {
  let units = Object.keys(kernel.volumes ?? {}).length;
  for (const { pose, moving } of Object.values(kernel.surfaces ?? {})) {
    const bones = pose === "skinned" ? (moving === true ? 2 : 1) : 0;
    units += SURFACE_TABLES + bones;
  }
  return units + (kernel.sceneDepth === true ? 1 : 0);
}

/** @internal Releases every one of `sources`. */
export function releaseTextureSources(sources: readonly FXTextureSource[]): void {
  for (const source of sources) {
    source.release();
  }
}

/** A leased texture as it is. */
const ownTexture = (texture: WebGLTexture): WebGLTexture => texture;

/** A surface's tables, its triangles and its vertices. */
const SURFACE_TABLES = 2;

/** Adds the tables of resource `name` to `sources`, one at a time: a claim made before one that
 *  throws is among them to release. */
function addTableSources(
  sources: FXTextureSource[],
  renderer: WebGLRenderer,
  name: string,
  resource: FXKernelResource,
): void {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (resource.kind === "volume") {
    const lease = acquireVolumeTexture(renderer, resource.table);
    sources.push(samplerSource(name, gl.TEXTURE_3D, lease, ownTexture));
    return;
  }
  const { vertices } = fxSurfaceInputNames(name);
  for (const [sampler, table] of [
    [name, resource.triangles],
    [vertices, resource.vertices],
  ] as const) {
    const lease = acquireSurfaceTexture(renderer, table);
    sources.push(samplerSource(sampler, gl.TEXTURE_2D, lease, ownTexture));
  }
}

/** Adds the bone matrices of `pose`, that of the surface `name`, to `sources` - none for a mesh
 *  without a skin - and those of its previous pose for a `moving` one, as {@link addTableSources}
 *  does. */
function addBoneSources(
  sources: FXTextureSource[],
  renderer: WebGLRenderer,
  name: string,
  pose: FXObjectPose,
  moving: boolean,
): void {
  if (pose.boneCount === 0) {
    return;
  }
  const { bones, previousBones } = fxSurfaceInputNames(name);
  sources.push(boneTextureSource(renderer, bones, pose, pose.bones, () => pose.bonesVersion));
  if (moving) {
    sources.push(
      boneTextureSource(
        renderer,
        previousBones,
        pose,
        pose.previousBones,
        () => pose.previousVersion,
      ),
    );
  }
}

/** The texture `lease` holds, bound to the sampler uniform `name` through three's state, so its
 *  texture cache stays true to the context. `refresh` runs with the texture bound, before a pass
 *  reads it. */
function samplerSource<R>(
  name: string,
  target: number,
  lease: FXContextLease<R>,
  textureOf: (resource: R) => WebGLTexture,
  refresh?: (resource: R) => void,
): FXTextureSource {
  return {
    bindingIn: (uniforms): FXTextureBinding | undefined => {
      const sampler = uniforms.get(name);
      return sampler === undefined
        ? undefined
        : {
            bind: (renderer, unit): void => {
              const gl = renderer.getContext();
              renderer.state.activeTexture(gl.TEXTURE0 + unit);
              renderer.state.bindTexture(target, textureOf(lease.resource));
              refresh?.(lease.resource);
              sampler.set(unit);
            },
          };
    },
    release: () => lease.release(),
  };
}

/** A set of bone matrices on a context: the data texture, and the version of the matrices it
 *  holds. */
interface FXBoneTexture {
  readonly texture: WebGLTexture;
  uploaded: number;
}

/** One texture for every kernel on a context that reads the same set of bone matrices. */
const boneTextures = new FXContextLeases<FXValueSlot<Float32Array>, FXBoneTexture>((gl, held) => {
  gl.deleteTexture(held.texture);
});

/**
 * The bone matrices `bones` of `pose`, bound to the sampler uniform `name`: a data texture
 * uploaded again whenever `version` has moved on since.
 */
function boneTextureSource(
  renderer: WebGLRenderer,
  name: string,
  pose: FXObjectPose,
  bones: FXValueSlot<Float32Array>,
  version: () => number,
): FXTextureSource {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const texels = pose.boneCount * FX_BONE_TEXELS;
  const size = dataTextureSize(gl, texels, "FXObjectPose: the bone matrices");
  const lease = boneTextures.acquire(gl, bones, () => {
    const texture = createDataTexture(gl, gl.RGBA32F, size);
    resetThreeState(renderer);
    return { texture, uploaded: -1 };
  });
  return samplerSource(
    name,
    gl.TEXTURE_2D,
    lease,
    (held) => held.texture,
    (held) => {
      const current = version();
      if (held.uploaded !== current) {
        uploadDataTexels(gl, size, texels, bones.value);
        held.uploaded = current;
      }
    },
  );
}

/** A source of a texture the kernel does not own. */
function unowned(bindingIn: FXTextureSource["bindingIn"]): FXTextureSource {
  return { bindingIn, release: () => undefined };
}
