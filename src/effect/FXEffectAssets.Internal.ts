import type { BufferGeometry, Data3DTexture, Mesh } from "three";

import type { FXAppAssets } from "../emitter/FXFromArtifactsOptions.js";
import type { FXExternalTexture } from "../render/FXExternalTexture.js";
import { FX_PARAMETER_UNIFORM_PREFIX } from "./FXParameterDrive.Internal.js";

/**
 * One asset slot, one of: an external texture (whole, or a region of one), an external
 * geometry (per {@link FXGeometrySource}, or a mesh surface sampled as a shape), a mesh of the scene
 * a behavior samples, or a 3D texture, keyed by the same flat `assets` namespace.
 */
export type FXEffectAsset = FXExternalTexture | BufferGeometry | Mesh | Data3DTexture;

/**
 * Where `asset` is looked up from: a texture is none of these. Duck-typed, not `instanceof`: the
 * app's `three` and this package's peer-dep `three` can be two separate module instances (e.g.
 * hoisted differently across a workspace), which would make `instanceof` false for a perfectly
 * good asset. Every `three` object of these kinds carries its own-property flag regardless of which
 * module instance built it.
 */
function namedKindOf(asset: FXEffectAsset): keyof FXAppAssets | undefined {
  const flags = asset as {
    isBufferGeometry?: boolean;
    isMesh?: boolean;
    isData3DTexture?: boolean;
  };
  if (flags.isBufferGeometry === true) {
    return "geometries";
  }
  if (flags.isMesh === true) {
    return "meshes";
  }
  return flags.isData3DTexture === true ? "volumes" : undefined;
}

/**
 * @internal The textures among `assets` that `slots` name, by the uniform that samples each.
 * `subject` names what samples them in an error.
 * @throws When one is missing or is no texture.
 */
export function texturesForSlots(
  slots: readonly string[],
  assets: Record<string, FXEffectAsset>,
  subject: string,
): Record<string, FXExternalTexture> {
  const textures: Record<string, FXExternalTexture> = {};
  for (const name of slots) {
    const asset = assets[name] as FXEffectAsset | undefined;
    if (asset === undefined || namedKindOf(asset) !== undefined) {
      throw new Error(`${subject}: no texture "${name}"`);
    }
    textures[FX_PARAMETER_UNIFORM_PREFIX + name] = asset as FXExternalTexture;
  }
  return textures;
}

/** @internal The geometries, meshes and 3D textures of `assets`, each by its name: what a geometry
 *  source and a behavior's resources look up. A mesh's geometry is among the geometries under its
 *  name. */
export function namedAssets(assets: Record<string, FXEffectAsset>): FXAppAssets {
  const named: FXAppAssets = { geometries: {}, meshes: {}, volumes: {} };
  for (const name in assets) {
    const asset = assets[name];
    const kind = namedKindOf(asset);
    if (kind !== undefined) {
      (named[kind] as Record<string, FXEffectAsset>)[name] = asset;
    }
    if (kind === "meshes") {
      named.geometries[name] = (asset as Mesh).geometry;
    }
  }
  return named;
}
