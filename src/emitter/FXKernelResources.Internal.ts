import type { BufferGeometry, Data3DTexture, Mesh, SkinnedMesh } from "three";

import type { FXKernelResourceNames, FXKernelSurface } from "../artifact/FXArtifact.js";
import type { FXAppAssets } from "./FXFromArtifactsOptions.js";
import { type FXSurfaceTables, surfaceTablesOf } from "./FXSurfaceTable.Internal.js";
import { type FXVolumeTable, volumeTableOf } from "./FXVolumeTable.Internal.js";

/** @internal The object of the scene that places a surface. */
export interface FXSurfaceObject {
  readonly mesh: Mesh;
  /** Whether the kernel reads the velocity of its points. */
  readonly moving: boolean;
}

/** @internal A mesh surface as a kernel samples it, without an object for a shape. */
export interface FXSurface extends FXSurfaceTables {
  readonly object?: FXSurfaceObject;
}

/**
 * @internal What a behavior kernel samples through one name - on the CPU the `data` of its tables
 * are bindings of the JS kernel, on the GPU textures bound to samplers of the kernel's program. A
 * surface on an object of the scene also reads its object's pose. `fxSurfaceInputNames` names the
 * inputs of a surface beside its triangles.
 */
export type FXKernelResource =
  | ({ readonly kind: "surface" } & FXSurface)
  | { readonly kind: "volume"; readonly table: FXVolumeTable };

/** @internal The resources of a kernel, by the binding or sampler uniform it reads each through. */
export type FXKernelResources = Readonly<Record<string, FXKernelResource>>;

/**
 * @internal The resources `kernel` samples, each read from the app's asset it names. `subject`
 * names the caller in an error.
 * @throws When one is missing or cannot be read (see {@link surfaceOf}, `volumeTableOf`).
 */
export function kernelResourcesOf(
  kernel: FXKernelResourceNames,
  assets: FXAppAssets,
  subject: string,
): FXKernelResources {
  const resources: Record<string, FXKernelResource> = {};
  for (const binding in kernel.surfaces) {
    const surface = surfaceOf(kernel.surfaces[binding], assets, subject);
    resources[binding] = { kind: "surface", ...surface };
  }
  for (const binding in kernel.volumes) {
    const name = kernel.volumes[binding];
    const texture = assets.volumes[name] as Data3DTexture | undefined;
    if (texture === undefined) {
      throw new Error(`${subject}: no 3D texture "${name}" for the volume it samples`);
    }
    resources[binding] = { kind: "volume", table: volumeTableOf(texture, name, subject) };
  }
  return resources;
}

/**
 * The surface `source` names in `assets`.
 * @throws When the asset is missing, is no mesh of the source's pose - three draws a skinned mesh
 *   where its bones put it, not where its world matrix does - or its geometry cannot be sampled
 *   (see `surfaceTablesOf`).
 */
function surfaceOf(source: FXKernelSurface, assets: FXAppAssets, subject: string): FXSurface {
  const name = source.mesh;
  if (source.pose === undefined) {
    const geometry = assets.geometries[name] as BufferGeometry | undefined;
    if (geometry === undefined) {
      throw new Error(`${subject}: no geometry "${name}" for the mesh surface it samples`);
    }
    return surfaceTablesOf(geometry, name, source.attributes, subject);
  }
  const mesh = assets.meshes[name] as Mesh | undefined;
  if (mesh === undefined) {
    throw new Error(`${subject}: no mesh "${name}" for the surface it samples`);
  }
  const { isSkinnedMesh, skeleton } = mesh as Partial<SkinnedMesh>;
  if (source.pose === "skinned") {
    if (isSkinnedMesh !== true || skeleton === undefined || skeleton.bones.length === 0) {
      throw new Error(`${subject}: mesh "${name}" is no skinned mesh with skeleton bones`);
    }
  } else if (isSkinnedMesh === true) {
    throw new Error(
      `${subject}: mesh "${name}" is a skinned mesh, which the effect samples as a mesh without a skin`,
    );
  }
  return {
    ...surfaceTablesOf(mesh.geometry, name, source.attributes, subject),
    object: { mesh, moving: source.moving ?? false },
  };
}
