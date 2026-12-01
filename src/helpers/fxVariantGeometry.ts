import { BufferAttribute, BufferGeometry, Float32BufferAttribute } from "three";

import type { FXGeometryLease } from "../artifact/FXArtifact.js";
import {
  FX_VARIANT_ATTRIBUTE,
  geometryVersions,
} from "../instancedParticle/FXMeshGeometry.Internal.js";
import { buildPrimitiveGeometry } from "../instancedParticle/primitiveGeometry.js";
import { FXSharedLeases } from "../miscellaneous/FXSharedLeases.Internal.js";

/** Merged variant geometries by their sources in order, each as its uuid and the versions of
 *  what is merged of it (`plane` for an unbound one). */
const sharedVariants = new FXSharedLeases<string, BufferGeometry>((geometry) => {
  geometry.dispose();
});

const UNBOUND_VARIANT_KEY = "plane";

/** The attributes of a source that reach the merged geometry. */
const MERGED_ATTRIBUTES = ["position", "normal", "uv"];

/**
 * The geometry of a `"variants"` geometry source (see `FXVariantGeometryAcquire`): `sources` merged
 * by {@link mergeVariantGeometries}, an unbound one as a plane, and shared by every lease of the
 * same sources as they are now until the last is released. A source whose index or attributes
 * changed since is merged anew.
 */
export function fxAcquireVariantGeometry(
  sources: readonly (BufferGeometry | undefined)[],
): FXGeometryLease {
  const key = sources
    .map((source) =>
      source === undefined
        ? UNBOUND_VARIANT_KEY
        : `${source.uuid}:${geometryVersions(source, MERGED_ATTRIBUTES)}`,
    )
    .join("|");
  const lease = sharedVariants.acquire(key, () => {
    const planes: BufferGeometry[] = [];
    const resolved = sources.map((source) => {
      if (source !== undefined) {
        return source;
      }
      const plane = buildPrimitiveGeometry("plane");
      planes.push(plane);
      return plane;
    });
    const merged = mergeVariantGeometries(resolved);
    for (const plane of planes) {
      plane.dispose();
    }
    return merged;
  });
  return {
    geometry: lease.resource,
    get disposesGeometry(): boolean {
      return lease.last;
    },
    release: (): void => {
      lease.release();
    },
  };
}

/** The most vertices a 16-bit index addresses. */
const UINT16_VERTICES = 65536;

type FXReadableAttribute = Pick<BufferAttribute, "count" | "getX" | "getY" | "getZ">;

/**
 * `sources` back to back in one geometry: each one's position, normal, uv and triangles, every
 * vertex tagged with its source's place in the list ({@link FX_VARIANT_ATTRIBUTE}). Components are
 * read through `getX`..`getZ`, so interleaved and normalized attributes read as their values. A
 * missing normal or uv reads as zero, a missing index as the vertices in order. The result owns
 * its arrays: the sources are only read.
 */
function mergeVariantGeometries(sources: readonly BufferGeometry[]): BufferGeometry {
  const vertexCounts = sources.map((source) => attributeOf(source, "position")?.count ?? 0);
  const vertexTotal = vertexCounts.reduce((sum, count) => sum + count, 0);
  const indexTotal = sources.reduce(
    (sum, source, variant) => sum + (source.getIndex()?.count ?? vertexCounts[variant]),
    0,
  );

  const position = new Float32Array(vertexTotal * 3);
  const normal = new Float32Array(vertexTotal * 3);
  const uv = new Float32Array(vertexTotal * 2);
  const variants = new Float32Array(vertexTotal);
  const index =
    vertexTotal > UINT16_VERTICES ? new Uint32Array(indexTotal) : new Uint16Array(indexTotal);

  let vertexStart = 0;
  let indexStart = 0;
  sources.forEach((source, variant) => {
    const count = vertexCounts[variant];
    copyComponents(attributeOf(source, "position"), 3, count, position, vertexStart);
    copyComponents(attributeOf(source, "normal"), 3, count, normal, vertexStart);
    copyComponents(attributeOf(source, "uv"), 2, count, uv, vertexStart);
    variants.fill(variant, vertexStart, vertexStart + count);

    const sourceIndex = source.getIndex();
    const indexCount = sourceIndex?.count ?? count;
    for (let i = 0; i < indexCount; i++) {
      index[indexStart + i] = vertexStart + (sourceIndex === null ? i : sourceIndex.getX(i));
    }
    vertexStart += count;
    indexStart += indexCount;
  });

  const merged = new BufferGeometry();
  merged.setAttribute("position", new Float32BufferAttribute(position, 3));
  merged.setAttribute("normal", new Float32BufferAttribute(normal, 3));
  merged.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  merged.setAttribute(FX_VARIANT_ATTRIBUTE, new Float32BufferAttribute(variants, 1));
  merged.setIndex(new BufferAttribute(index, 1));
  return merged;
}

function attributeOf(geometry: BufferGeometry, name: string): FXReadableAttribute | undefined {
  return geometry.hasAttribute(name) ? geometry.getAttribute(name) : undefined;
}

function copyComponents(
  attribute: FXReadableAttribute | undefined,
  components: 2 | 3,
  count: number,
  target: Float32Array,
  vertexStart: number,
): void {
  if (attribute === undefined) {
    return;
  }
  for (let i = 0; i < count; i++) {
    const offset = (vertexStart + i) * components;
    target[offset] = attribute.getX(i);
    target[offset + 1] = attribute.getY(i);
    if (components === 3) {
      target[offset + 2] = attribute.getZ(i);
    }
  }
}
