import { BoxGeometry, BufferGeometry, Float32BufferAttribute, PlaneGeometry } from "three";
import { describe, expect, it } from "vitest";

import { fxAcquireVariantGeometry } from "../../src/helpers/fxVariantGeometry";
import { FX_VARIANT_ATTRIBUTE } from "../../src/instancedParticle/FXMeshGeometry.Internal";

function mergeVariantGeometries(sources: readonly BufferGeometry[]): BufferGeometry {
  const lease = fxAcquireVariantGeometry(sources);
  lease.release();
  return lease.geometry;
}

describe("fxAcquireVariantGeometry", () => {
  it("puts the sources back to back, each vertex tagged with its source's index", () => {
    const plane = new PlaneGeometry(1, 1);
    const box = new BoxGeometry(2, 2, 2);
    const merged = mergeVariantGeometries([plane, box]);
    const planeVertices = plane.getAttribute("position").count;
    const boxVertices = box.getAttribute("position").count;

    const position = merged.getAttribute("position");
    const variant = merged.getAttribute(FX_VARIANT_ATTRIBUTE);
    expect(position.count).toBe(planeVertices + boxVertices);
    expect(variant.getX(0)).toBe(0);
    expect(variant.getX(planeVertices - 1)).toBe(0);
    expect(variant.getX(planeVertices)).toBe(1);
    expect(position.getX(planeVertices)).toBe(box.getAttribute("position").getX(0));

    const index = merged.getIndex()!;
    expect(index.count).toBe(plane.getIndex()!.count + box.getIndex()!.count);
    expect(index.getX(plane.getIndex()!.count)).toBe(planeVertices + box.getIndex()!.getX(0));
  });

  it("indexes a non-indexed source in order and reads a missing normal and uv as zero", () => {
    const triangle = new BufferGeometry();
    triangle.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    const merged = mergeVariantGeometries([new PlaneGeometry(), triangle]);
    const index = merged.getIndex()!;
    expect([index.getX(6), index.getX(7), index.getX(8)]).toEqual([4, 5, 6]);
    expect(merged.getAttribute("normal").getZ(4)).toBe(0);
    expect(merged.getAttribute("uv").getX(5)).toBe(0);
  });

  it("uses a 32-bit index past what a 16-bit one addresses", () => {
    const large = new BufferGeometry();
    large.setAttribute("position", new Float32BufferAttribute(new Float32Array(70_000 * 3), 3));
    expect(mergeVariantGeometries([large]).getIndex()!.array).toBeInstanceOf(Uint32Array);
    expect(mergeVariantGeometries([new BoxGeometry()]).getIndex()!.array).toBeInstanceOf(
      Uint16Array,
    );
  });

  it("merges a plane in for an unbound variant name", () => {
    const box = new BoxGeometry();
    const lease = fxAcquireVariantGeometry([undefined, box]);
    expect(lease.geometry.getAttribute("position").count).toBe(
      4 + box.getAttribute("position").count,
    );
    lease.release();
  });
});
