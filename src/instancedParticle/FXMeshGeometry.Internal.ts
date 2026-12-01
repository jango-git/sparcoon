import type {
  BufferAttribute,
  BufferGeometry,
  InstancedBufferGeometry,
  InterleavedBufferAttribute,
} from "three";

import type { FXPackedAttribute } from "../render/FXAttributePacking.js";
import type { FXInterleavedGLAttribute } from "./FXTransformFeedbackParticle.js";

/**
 * @internal What the instanced meshes of this package share in putting their geometry together:
 * the base primitive they borrow, and the packed views they bind their per-particle (or per-point)
 * state through - the two particle meshes and the two trail histories alike.
 */

/**
 * @internal The vertex attribute of a merged variant geometry: the index of the variant each
 * vertex belongs to, which the particle material compares with the variant a particle draws.
 */
export const FX_VARIANT_ATTRIBUTE = "fxVariant";

/** The vertex attributes an instanced geometry borrows from its base, where the base has them. */
const BORROWED_ATTRIBUTES = ["position", "uv", "normal", FX_VARIANT_ATTRIBUTE] as const;

/**
 * Borrows `base`'s position/uv/normal and index onto `geometry`, so the geometry-agnostic vertex
 * epilogue transforms real mesh vertices, and the variant of each vertex of a merged variant
 * geometry. A `uv` or `normal` the base lacks is not bound, so the shader reads it as zero. `base`
 * is held by a lease of its own (a primitive, merged variants, or a custom mesh asset of the
 * app's, which has positions: see `assertDrawableGeometrySource`).
 */
export function attachBaseGeometry(geometry: InstancedBufferGeometry, base: BufferGeometry): void {
  const baseIndex = base.getIndex();
  if (baseIndex !== null) {
    geometry.setIndex(baseIndex);
  }
  for (const name of BORROWED_ATTRIBUTES) {
    if (base.hasAttribute(name)) {
      geometry.setAttribute(name, base.getAttribute(name));
    }
  }
}

/**
 * Lets go of what {@link attachBaseGeometry} borrowed, before another base is attached: `geometry`
 * lives on, and the buffers of the base stay with whatever else draws with them.
 */
export function detachBaseGeometry(geometry: InstancedBufferGeometry): void {
  for (const name of BORROWED_ATTRIBUTES) {
    geometry.deleteAttribute(name);
  }
  geometry.setIndex(null);
}

/**
 * Disposes `geometry`, which borrows a base. three frees the GPU buffers of the attributes a
 * disposed geometry holds, and of no others: a base that goes with it (`withBase`, see
 * `FXGeometryLease.disposesGeometry`) stays attached so its buffers are freed too, and one that
 * something else still draws with is let go of first.
 */
export function disposeBorrowingGeometry(
  geometry: InstancedBufferGeometry,
  withBase: boolean,
): void {
  if (!withBase) {
    detachBaseGeometry(geometry);
  }
  geometry.dispose();
}

/**
 * The versions of `geometry`'s index and of its attributes `names`, -1 for a missing one: what a
 * copy made of them is still true to.
 */
export function geometryVersions(geometry: BufferGeometry, names: readonly string[]): string {
  const versions = [versionOf(geometry.getIndex())];
  for (const name of names) {
    versions.push(versionOf(geometry.hasAttribute(name) ? geometry.getAttribute(name) : null));
  }
  return versions.join(",");
}

function versionOf(
  attribute: BufferAttribute | InterleavedBufferAttribute | { version: number } | null,
): number {
  if (attribute === null) {
    return -1;
  }
  return "isInterleavedBufferAttribute" in attribute ? attribute.data.version : attribute.version;
}

/** An attribute three binds over one of our buffers: interleaved over a CPU array, or over a raw
 *  `WebGLBuffer` ({@link FXInterleavedGLAttribute}). */
export type FXMountableAttribute = InterleavedBufferAttribute | FXInterleavedGLAttribute;

/**
 * Sets one attribute per packed view onto `geometry` - `name(view)`, made by `makeView(view)` -
 * the one mounting loop the trail histories and the particle meshes share, so what is bound is
 * always exactly the views the layout lists (and the material declares).
 * `InstancedBufferGeometry.setAttribute` is typed only for three's own attribute classes, though
 * its renderer takes {@link FXInterleavedGLAttribute} too: a narrow escape hatch for a gap in
 * three's typings, not in its behavior.
 */
export function mountPacked(
  geometry: InstancedBufferGeometry,
  packed: readonly FXPackedAttribute[],
  name: (view: FXPackedAttribute) => string,
  makeView: (view: FXPackedAttribute) => FXMountableAttribute,
): void {
  for (const view of packed) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (geometry as any).setAttribute(name(view), makeView(view));
  }
}

/**
 * Replaces a particle mesh's views - `previous`, each bound as `a_<view.name>` - with
 * `next`'s, made by `makeView`. Every previous one goes first: a name may mean another offset in
 * the new views, and there may be fewer. Shared by both particle meshes, whose views follow their
 * render's reads (`particleLayout`).
 */
export function remountParticleViews(
  geometry: InstancedBufferGeometry,
  previous: readonly FXPackedAttribute[],
  next: readonly FXPackedAttribute[],
  makeView: (view: FXPackedAttribute) => FXMountableAttribute,
): void {
  for (const view of previous) {
    geometry.deleteAttribute(particleViewAttribute(view));
  }
  mountPacked(geometry, next, particleViewAttribute, makeView);
}

function particleViewAttribute(view: FXPackedAttribute): string {
  return `a_${view.name}`;
}
