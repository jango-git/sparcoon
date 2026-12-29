import {
  BufferAttribute,
  BufferGeometry,
  InterleavedBuffer,
  InterleavedBufferAttribute,
} from "three";
import { describe, expect, it } from "vitest";

import type { FXAttributeDecl } from "../../src/artifact/FXArtifact";
import { type FXSurfaceTables, surfaceTablesOf } from "../../src/emitter/FXSurfaceTable.Internal";
import {
  FX_SURFACE_CORNERS,
  FX_SURFACE_HEADER_TEXELS,
  FX_SURFACE_PICK,
  FX_SURFACE_TEXEL_FLOATS,
  FX_SURFACE_TEXELS_PER_TRIANGLE,
  vertexTexels,
} from "../../src/surfaceTableLayout";

const POSITION: FXAttributeDecl = { name: "position", components: 3 };
const NORMAL: FXAttributeDecl = { name: "normal", components: 3 };

function triangles(positions: number[], index?: number[], normals?: number[]): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  if (normals !== undefined) {
    geometry.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  }
  if (index !== undefined) {
    geometry.setIndex(index);
  }
  return geometry;
}

function surface(
  geometry: BufferGeometry,
  attributes: readonly FXAttributeDecl[] = [POSITION],
): FXSurfaceTables {
  return surfaceTablesOf(geometry, "shape", attributes, "test");
}

function triangleTexel(data: Float32Array, triangle: number, offset: number): number[] {
  const at =
    (FX_SURFACE_HEADER_TEXELS + triangle * FX_SURFACE_TEXELS_PER_TRIANGLE + offset) *
    FX_SURFACE_TEXEL_FLOATS;
  return [...data.subarray(at, at + FX_SURFACE_TEXEL_FLOATS)];
}

/** The attribute `name` of `vertex` in a vertex table of `attributes`. */
function vertexValue(
  data: Float32Array,
  attributes: readonly FXAttributeDecl[],
  vertex: number,
  name: string,
): number[] {
  const texels = vertexTexels(attributes);
  for (const [texel, members] of texels.entries()) {
    for (const member of members) {
      if (member.name === name) {
        const at =
          (vertex * texels.length + texel) * FX_SURFACE_TEXEL_FLOATS + member.componentOffset;
        return [...data.subarray(at, at + member.components)];
      }
    }
  }
  throw new Error(`no attribute "${name}"`);
}

/** The chance the alias table picks each triangle: a uniform column, then its coin. */
function pickChances(data: Float32Array): number[] {
  const count = data[0];
  const chances = new Array<number>(count).fill(0);
  for (let column = 0; column < count; column += 1) {
    const [probability, alias] = triangleTexel(data, column, FX_SURFACE_PICK);
    chances[column] += probability / count;
    chances[alias] += (1 - probability) / count;
  }
  return chances;
}

// Areas 1, 2, 3 and 2 (right triangles with legs 1x2, 2x2, 2x3, 1x4).
const FOUR = triangles([
  0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 0, 1, 0, 0,
  0, 4, 0,
]);

describe("vertexTexels", () => {
  it("starts a texel with each attribute that does not fit into the one before", () => {
    const layout = vertexTexels([
      { name: "position", components: 3 },
      { name: "_wave", components: 1 },
      { name: "normal", components: 3 },
      { name: "uv", components: 2 },
      { name: "uv1", components: 2 },
    ]);
    expect(
      layout.map((members) => members.map(({ name, componentOffset }) => [name, componentOffset])),
    ).toEqual([
      [
        ["position", 0],
        ["_wave", 3],
      ],
      [["normal", 0]],
      [
        ["uv", 0],
        ["uv1", 2],
      ],
    ]);
  });
});

describe("surfaceTablesOf", () => {
  it("picks each triangle in proportion to its area", () => {
    const { data } = surface(FOUR).triangles;
    expect(data[0]).toBe(4);
    const chances = pickChances(data);
    [1 / 8, 2 / 8, 3 / 8, 2 / 8].forEach((expected, i) => {
      expect(chances[i]).toBeCloseTo(expected, 6);
    });
  });

  it("names the vertices of an indexed geometry's triangles, each vertex once in its table", () => {
    const geometry = triangles(
      [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
      [0, 1, 2, 2, 1, 3],
      [0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0],
    );
    const attributes = [NORMAL, POSITION];
    const { triangles: table, vertices } = surface(geometry, attributes);
    expect(table.texels).toBe(FX_SURFACE_HEADER_TEXELS + 2 * FX_SURFACE_TEXELS_PER_TRIANGLE);
    expect(triangleTexel(table.data, 1, FX_SURFACE_CORNERS).slice(0, 3)).toEqual([2, 1, 3]);
    expect(vertices.texels).toBe(4 * 2);
    expect(vertexValue(vertices.data, attributes, 2, "position")).toEqual([0, 1, 0]);
    expect(vertexValue(vertices.data, attributes, 3, "normal")).toEqual([1, 0, 0]);
  });

  it("numbers the vertices of a geometry without an index in order", () => {
    const { data } = surface(FOUR).triangles;
    expect(triangleTexel(data, 2, FX_SURFACE_CORNERS).slice(0, 3)).toEqual([6, 7, 8]);
  });

  it("reads any attribute by its name, a normalized one as three does, the components asked for", () => {
    const geometry = triangles([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    geometry.setAttribute(
      "color",
      new BufferAttribute(new Uint8Array([255, 0, 51, 255, 0, 255, 0, 0, 51, 51, 51, 51]), 4, true),
    );
    const interleaved = new InterleavedBuffer(new Float32Array([9, 0.1, 9, 0.2, 9, 0.3]), 2);
    geometry.setAttribute("_wave", new InterleavedBufferAttribute(interleaved, 1, 1));
    const attributes: FXAttributeDecl[] = [
      { name: "color", components: 3 },
      { name: "_wave", components: 1 },
    ];
    const { data, texels } = surface(geometry, attributes).vertices;
    expect(texels).toBe(3);
    const color = vertexValue(data, attributes, 0, "color");
    [1, 0, 0.2].forEach((expected, i) => {
      expect(color[i]).toBeCloseTo(expected, 6);
    });
    expect(vertexValue(data, attributes, 2, "_wave")[0]).toBeCloseTo(0.3, 6);
  });

  it("computes the normals a geometry lacks, and leaves the geometry without them", () => {
    const geometry = triangles([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 1, 2, 0, 2, 3]);
    const { data } = surface(geometry, [NORMAL]).vertices;
    expect(vertexValue(data, [NORMAL], 1, "normal")).toEqual([0, 0, 1]);
    const shared = vertexValue(data, [NORMAL], 0, "normal");
    [Math.SQRT1_2, 0, Math.SQRT1_2].forEach((expected, i) => {
      expect(shared[i]).toBeCloseTo(expected, 6);
    });
    expect(geometry.hasAttribute("normal")).toBe(false);
  });

  it("builds a geometry's tables once, and anew after what they hold changes", () => {
    const geometry = triangles([0, 0, 0, 1, 0, 0, 0, 1, 0], undefined, [0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const first = surface(geometry, [NORMAL]);
    expect(surface(geometry, [NORMAL])).toEqual(first);
    expect(surface(geometry, [NORMAL]).vertices).toBe(first.vertices);
    expect(surface(geometry, [POSITION]).triangles).toBe(first.triangles);
    expect(surface(geometry, [POSITION]).vertices).not.toBe(first.vertices);

    geometry.getAttribute("normal").needsUpdate = true;
    const relit = surface(geometry, [NORMAL]);
    expect(relit.triangles).toBe(first.triangles);
    expect(relit.vertices).not.toBe(first.vertices);

    geometry.getAttribute("position").needsUpdate = true;
    expect(surface(geometry, [NORMAL]).triangles).not.toBe(first.triangles);
  });

  it("reads an attribute or index set in place of another, whatever its version", () => {
    const geometry = triangles([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], [0, 1, 2]);
    const wave: FXAttributeDecl = { name: "_wave", components: 1 };
    const set = (values: number[]): void => {
      geometry.setAttribute("_wave", new BufferAttribute(new Float32Array(values), 1));
    };
    set([1, 2, 3, 4]);
    expect(vertexValue(surface(geometry, [wave]).vertices.data, [wave], 3, "_wave")).toEqual([4]);
    set([5, 6, 7, 8]);
    expect(vertexValue(surface(geometry, [wave]).vertices.data, [wave], 3, "_wave")).toEqual([8]);
    geometry.setIndex([1, 3, 2]);
    expect(
      triangleTexel(surface(geometry, [wave]).triangles.data, 0, FX_SURFACE_CORNERS).slice(0, 3),
    ).toEqual([1, 3, 2]);
  });

  it("requires an area and every attribute read but the normal, for every vertex", () => {
    expect(() => surface(triangles([0, 0, 0, 1, 0, 0, 2, 0, 0]))).toThrow(/no area/);
    expect(() => surface(FOUR, [{ name: "uv", components: 2 }])).toThrow(
      /geometry "shape" has no vertex attribute "uv"/,
    );
    const narrow = triangles([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    narrow.setAttribute("_wave", new BufferAttribute(new Float32Array(3), 1));
    expect(() => surface(narrow, [{ name: "_wave", components: 3 }])).toThrow(
      /"_wave" with 1 components, and the effect reads 3/,
    );
    narrow.setAttribute("_wave", new BufferAttribute(new Float32Array(2), 1));
    expect(() => surface(narrow, [{ name: "_wave", components: 1 }])).toThrow(
      /"_wave" for 2 of its 3 vertices/,
    );
  });
});
