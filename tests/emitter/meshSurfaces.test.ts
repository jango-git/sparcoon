import { BufferAttribute, BufferGeometry } from "three";
import { describe, expect, it } from "vitest";

import type { FXBehaviorArtifact } from "../../src/artifact/FXArtifact";
import { FXEmitter } from "../../src/emitter/FXEmitter";
import { fxSurfaceInputNames } from "../../src/surfaceTableLayout";
import { behaviorArtifact, unlitArtifact } from "../helpers/artifacts";
import { landBirths } from "../helpers/internals";

function rock(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
  );
  return geometry;
}

/** A behavior sampling the surface `rock` through binding `s`, recording what its spawn reads. */
function sampling(seen: unknown[]): FXBehaviorArtifact {
  const base = behaviorArtifact();
  return {
    ...base,
    surfaces: { s: { mesh: "rock", attributes: [{ name: "position", components: 3 }] } },
    spawn(slots, start, count, seed, bindings, emitter, inherited, quality): void {
      seen.push(bindings["s"]?.value, bindings[fxSurfaceInputNames("s").vertices]?.value);
      base.spawn?.(slots, start, count, seed, bindings, emitter, inherited, quality);
    },
  };
}

describe("FXEmitter mesh surfaces", () => {
  it("hands the behavior the tables of the geometry its surface names", () => {
    const seen: unknown[] = [];
    const emitter = FXEmitter.fromArtifacts(sampling(seen), {
      particles: unlitArtifact(),
      geometries: { rock: rock() },
    });
    try {
      emitter.burst(1);
      landBirths(emitter);
      const [triangles, vertices] = seen as Float32Array[];
      expect(triangles[0]).toBe(1);
      expect([...vertices.subarray(4, 8)]).toEqual([1, 0, 0, 0]);
    } finally {
      emitter.destroy();
    }
  });

  it("keeps the tables through a value scrub of the same names", () => {
    const seen: unknown[] = [];
    const emitter = FXEmitter.fromArtifacts(sampling(seen), {
      particles: unlitArtifact(),
      geometries: { rock: rock() },
    });
    try {
      emitter.applyValues({ bindings: { s: 7, [fxSurfaceInputNames("s").vertices]: 7 } });
      emitter.burst(1);
      landBirths(emitter);
      expect(seen[0]).toBeInstanceOf(Float32Array);
      expect(seen[1]).toBeInstanceOf(Float32Array);
    } finally {
      emitter.destroy();
    }
  });

  it("requires the geometry", () => {
    expect(() => FXEmitter.fromArtifacts(sampling([]), { particles: unlitArtifact() })).toThrow(
      /no geometry "rock"/,
    );
  });
});
