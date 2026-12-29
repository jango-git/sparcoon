import type { InterleavedBufferAttribute } from "three";
import { type BufferAttribute, BufferGeometry } from "three";

import type { FXAttributeDecl } from "../artifact/FXArtifact.js";
import { geometryStamp } from "../instancedParticle/FXMeshGeometry.Internal.js";
import {
  FX_SURFACE_CORNERS,
  FX_SURFACE_HEADER_TEXELS,
  FX_SURFACE_PICK,
  FX_SURFACE_TEXEL_FLOATS,
  FX_SURFACE_TEXELS_PER_TRIANGLE,
  vertexTexels,
} from "../surfaceTableLayout.js";

/** @internal One table of a mesh surface (see `surfaceTableLayout.ts`), `texels` texels long. */
export interface FXSurfaceTable {
  readonly data: Float32Array;
  readonly texels: number;
}

/** @internal The tables of a geometry a kernel samples. */
export interface FXSurfaceTables {
  /** The triangles, what a point is drawn from uniformly by area. */
  readonly triangles: FXSurfaceTable;
  /** The attributes the kernel reads, vertex by vertex. */
  readonly vertices: FXSurfaceTable;
}

type FXVertexAttribute = BufferAttribute | InterleavedBufferAttribute;

const POSITION = "position";
const NORMAL = "normal";

interface FXSurfaceTableEntry {
  readonly stamp: string;
  readonly table: FXSurfaceTable;
}

/** The tables built so far, by geometry and by what each holds: shared by every emitter sampling
 *  one, and rebuilt when the attributes it was built from were updated or replaced since. */
const tables = new WeakMap<BufferGeometry, Map<string, FXSurfaceTableEntry>>();

/** What a geometry's triangle table goes by among its {@link tables}. A vertex table goes by the
 *  attributes it holds, each with its components. */
const TRIANGLES = "triangles";

/**
 * @internal The tables of `geometry`, the app's asset `name`, for a kernel that reads `attributes`.
 * `subject` names the caller in an error.
 * @throws When the geometry has no surface or lacks an attribute the kernel reads.
 */
export function surfaceTablesOf(
  geometry: BufferGeometry,
  name: string,
  attributes: readonly FXAttributeDecl[],
  subject: string,
): FXSurfaceTables {
  const fail = (reason: string): never => {
    throw new Error(`${subject}: geometry "${name}" ${reason}`);
  };
  const triangles = tableOf(geometry, TRIANGLES, [POSITION], () =>
    buildTriangleTable(geometry, fail),
  );
  const names = attributes.map((attribute) => attribute.name);
  const key = attributes.map(({ name: each, components }) => `${each}:${String(components)}`);
  const vertices = tableOf(geometry, `vertices ${key.join()}`, [POSITION, ...names], () =>
    buildVertexTable(geometry, attributes, fail),
  );
  return { triangles, vertices };
}

/** The table `key` of `geometry`, built anew once its index or an attribute of `reads` is not what
 *  it was built from. */
function tableOf(
  geometry: BufferGeometry,
  key: string,
  reads: readonly string[],
  build: () => FXSurfaceTable,
): FXSurfaceTable {
  let byKey = tables.get(geometry);
  if (byKey === undefined) {
    byKey = new Map();
    tables.set(geometry, byKey);
  }
  const stamp = geometryStamp(geometry, reads);
  const known = byKey.get(key);
  if (known?.stamp === stamp) {
    return known.table;
  }
  const table = build();
  byKey.set(key, { stamp, table });
  return table;
}

/** The attribute `name` of `geometry`, `undefined` when it has none (as three's types do not
 *  say). */
function attributeOf(geometry: BufferGeometry, name: string): FXVertexAttribute | undefined {
  return geometry.getAttribute(name);
}

/**
 * Every triangle of `geometry` (indexed or not): its vertices, and the alias table of the areas,
 * those of the geometry as it is, unposed.
 */
function buildTriangleTable(
  geometry: BufferGeometry,
  fail: (reason: string) => never,
): FXSurfaceTable {
  const position = attributeOf(geometry, POSITION);
  if (position === undefined) {
    return fail("has no position attribute to sample");
  }
  const index = geometry.getIndex();
  const count = Math.floor((index === null ? position.count : index.count) / 3);
  if (count === 0) {
    return fail("has no triangle to sample");
  }

  const texels = FX_SURFACE_HEADER_TEXELS + count * FX_SURFACE_TEXELS_PER_TRIANGLE;
  const data = new Float32Array(texels * FX_SURFACE_TEXEL_FLOATS);
  data[0] = count;
  const areas = new Float64Array(count);
  let totalArea = 0;
  for (let triangle = 0; triangle < count; triangle += 1) {
    const corners = floatAt(triangle, FX_SURFACE_CORNERS);
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = triangle * 3 + corner;
      data[corners + corner] = index === null ? vertex : index.getX(vertex);
    }
    areas[triangle] = doubleAreaOf(position, data[corners], data[corners + 1], data[corners + 2]);
    totalArea += areas[triangle];
  }
  if (!(totalArea > 0)) {
    return fail("has no area to sample");
  }
  writeAliasTable(data, areas, totalArea);
  return { data, texels };
}

/** The float a triangle's texel starts at. */
function floatAt(triangle: number, texel: number): number {
  return (
    (FX_SURFACE_HEADER_TEXELS + triangle * FX_SURFACE_TEXELS_PER_TRIANGLE + texel) *
    FX_SURFACE_TEXEL_FLOATS
  );
}

/** Twice the area of the triangle `a`, `b`, `c`: the length of the cross product of two edges. */
function doubleAreaOf(position: FXVertexAttribute, a: number, b: number, c: number): number {
  const e1x = position.getX(b) - position.getX(a);
  const e1y = position.getY(b) - position.getY(a);
  const e1z = position.getZ(b) - position.getZ(a);
  const e2x = position.getX(c) - position.getX(a);
  const e2y = position.getY(c) - position.getY(a);
  const e2z = position.getZ(c) - position.getZ(a);
  const x = e1y * e2z - e1z * e2y;
  const y = e1z * e2x - e1x * e2z;
  const z = e1x * e2y - e1y * e2x;
  return Math.sqrt(x * x + y * y + z * z);
}

/** The `attributes` of every vertex of `geometry`, laid out by `vertexTexels`. */
function buildVertexTable(
  geometry: BufferGeometry,
  attributes: readonly FXAttributeDecl[],
  fail: (reason: string) => never,
): FXSurfaceTable {
  const count = geometry.getAttribute(POSITION).count;
  const layout = vertexTexels(attributes);
  const texels = count * layout.length;
  const data = new Float32Array(texels * FX_SURFACE_TEXEL_FLOATS);
  const stride = layout.length * FX_SURFACE_TEXEL_FLOATS;
  for (const [texel, members] of layout.entries()) {
    for (const { name, components, componentOffset } of members) {
      const attribute = attributeOf(geometry, name) ?? computedAttributeOf(geometry, name);
      if (attribute === undefined) {
        return fail(`has no vertex attribute "${name}", which the effect reads`);
      }
      if (attribute.itemSize < components) {
        return fail(
          `has the vertex attribute "${name}" with ${String(attribute.itemSize)} components, ` +
            `and the effect reads ${String(components)}`,
        );
      }
      if (attribute.count < count) {
        return fail(
          `has the vertex attribute "${name}" for ${String(attribute.count)} of its ` +
            `${String(count)} vertices`,
        );
      }
      const first = texel * FX_SURFACE_TEXEL_FLOATS + componentOffset;
      for (let component = 0; component < components; component += 1) {
        const read = COMPONENT_READERS[component];
        for (let vertex = 0; vertex < count; vertex += 1) {
          data[vertex * stride + first + component] = read(attribute, vertex);
        }
      }
    }
  }
  return { data, texels };
}

/** The normals of a `geometry` without them, as three computes them, the geometry left as it is. */
function computedAttributeOf(
  geometry: BufferGeometry,
  name: string,
): FXVertexAttribute | undefined {
  if (name !== NORMAL) {
    return undefined;
  }
  const shaded = new BufferGeometry();
  shaded.setAttribute(POSITION, geometry.getAttribute(POSITION));
  shaded.setIndex(geometry.getIndex());
  shaded.computeVertexNormals();
  return shaded.getAttribute(NORMAL);
}

/** How each component of an attribute is read: three converts the values of a normalized one. */
const COMPONENT_READERS: readonly ((attribute: FXVertexAttribute, vertex: number) => number)[] = [
  (attribute, vertex): number => attribute.getX(vertex),
  (attribute, vertex): number => attribute.getY(vertex),
  (attribute, vertex): number => attribute.getZ(vertex),
  (attribute, vertex): number => attribute.getW(vertex),
];

/**
 * Vose's alias method over `areas`: column `t` keeps triangle `t` with its probability and hands
 * the rest of its share to its alias, so a uniform column plus one coin picks a triangle with
 * probability proportional to its area.
 */
function writeAliasTable(data: Float32Array, areas: Float64Array, totalArea: number): void {
  const count = areas.length;
  // Each column's share, scaled so the mean is 1.
  const shares = new Float64Array(count);
  const small = new Int32Array(count);
  const large = new Int32Array(count);
  let smallCount = 0;
  let largeCount = 0;
  for (let i = 0; i < count; i += 1) {
    shares[i] = (areas[i] * count) / totalArea;
    if (shares[i] < 1) {
      small[smallCount++] = i;
    } else {
      large[largeCount++] = i;
    }
  }
  const writeColumn = (column: number, probability: number, alias: number): void => {
    const pick = floatAt(column, FX_SURFACE_PICK);
    data[pick] = probability;
    data[pick + 1] = alias;
  };
  while (smallCount > 0 && largeCount > 0) {
    const lacking = small[--smallCount];
    const giving = large[--largeCount];
    writeColumn(lacking, shares[lacking], giving);
    shares[giving] -= 1 - shares[lacking];
    if (shares[giving] < 1) {
      small[smallCount++] = giving;
    } else {
      large[largeCount++] = giving;
    }
  }
  // What is left holds a whole column, up to rounding.
  for (let i = 0; i < largeCount; i += 1) {
    writeColumn(large[i], 1, large[i]);
  }
  for (let i = 0; i < smallCount; i += 1) {
    writeColumn(small[i], 1, small[i]);
  }
}
