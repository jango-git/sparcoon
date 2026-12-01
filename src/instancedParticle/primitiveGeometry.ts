import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  PlaneGeometry,
  SphereGeometry,
} from "three";

import type {
  FXGeometryLease,
  FXGeometryPrimitive,
  FXGeometrySource,
} from "../artifact/FXArtifact.js";

/**
 * @internal Base (non-instanced) mesh a {@link FXInstancedParticle} instances once per particle.
 * Carries standard `position`/`uv`/`normal` + index so the geometry-agnostic vertex epilogue can
 * transform real mesh vertices. `"plane"` is the unit XY quad (+Z normal) used for billboards, and
 * `"octagon"` the same quad with its corners cut (see {@link buildOctagonGeometry}).
 * Every call builds a new geometry, which the caller owns.
 */
export function buildPrimitiveGeometry(primitive: FXGeometryPrimitive): BufferGeometry {
  switch (primitive) {
    case "plane":
      return new PlaneGeometry(1, 1);
    case "octagon":
      return buildOctagonGeometry();
    case "box":
      return new BoxGeometry(1, 1, 1);
    case "sphere":
      return new SphereGeometry(0.5, 24, 16);
  }
}

/** Where the octagon's edges meet the quad's: `tan(pi / 8) / 2` either side of each side's middle. */
const OCTAGON_HALF_SIDE = 0.5 * Math.tan(Math.PI / 8);

/**
 * The regular octagon inscribed in the unit XY quad, `2 * (sqrt(2) - 1)` (83%) of its area. Its uv
 * is the quad's at the same point, so a texture maps onto it as onto `"plane"`, less the corners.
 * The inner square and the four corner triangles have the shortest inner edges of any split, so
 * the fewest pixels along them are shaded twice.
 */
function buildOctagonGeometry(): BufferGeometry {
  const s = OCTAGON_HALF_SIDE;
  // Counter-clockwise seen from +Z, from the right side's lower end.
  const corners = [0.5, -s, 0.5, s, s, 0.5, -s, 0.5, -0.5, s, -0.5, -s, -s, -0.5, s, -0.5];
  const position: number[] = [];
  const uv: number[] = [];
  const normal: number[] = [];
  for (let i = 0; i < corners.length; i += 2) {
    position.push(corners[i], corners[i + 1], 0);
    uv.push(corners[i] + 0.5, corners[i + 1] + 0.5);
    normal.push(0, 0, 1);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
  geometry.setAttribute("normal", new Float32BufferAttribute(normal, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex([1, 3, 5, 1, 5, 7, 1, 2, 3, 3, 4, 5, 5, 6, 7, 7, 0, 1]);
  return geometry;
}

/**
 * The geometry an artifact's {@link FXGeometrySource} draws, as a lease its user releases: a
 * built-in primitive is built fresh. A `"custom"` slot is looked up by name in `customGeometries`
 * (app-supplied, e.g. from the exported module's `assets` or the editor's own live content
 * library), falling back to the `"plane"` primitive when the name is unbound, the same graceful
 * degradation an unbound external texture slot gets. `"variants"` are built by the source's own
 * `acquire` from the geometries it names.
 */
export function acquireGeometrySource(
  source: FXGeometrySource | undefined,
  customGeometries: Readonly<Record<string, BufferGeometry>>,
): FXGeometryLease {
  if (source === undefined || source.type === "primitive") {
    return builtLease(buildPrimitiveGeometry(source?.primitive ?? "plane"));
  }
  if (source.type === "custom") {
    const custom = customGeometries[source.external] as BufferGeometry | undefined;
    return custom === undefined
      ? builtLease(buildPrimitiveGeometry("plane"))
      : { geometry: custom, disposesGeometry: false, release: () => undefined };
  }
  return source.acquire(
    source.externals.map((name) => customGeometries[name] as BufferGeometry | undefined),
  );
}

/**
 * Throws when a geometry of the app's that `source` draws has no `position` attribute, naming it.
 * A missing `uv` or `normal` draws as zero. `subject` names the caller in the error.
 */
export function assertDrawableGeometrySource(
  source: FXGeometrySource | undefined,
  customGeometries: Readonly<Record<string, BufferGeometry>>,
  subject: string,
): void {
  if (source === undefined || source.type === "primitive") {
    return;
  }
  const names = source.type === "custom" ? [source.external] : source.externals;
  for (const name of names) {
    const geometry = customGeometries[name] as BufferGeometry | undefined;
    if (geometry !== undefined && !geometry.hasAttribute("position")) {
      throw new Error(`${subject}: geometry "${name}" has no positions`);
    }
  }
}

/** The lease of a geometry built for it alone. */
function builtLease(geometry: BufferGeometry): FXGeometryLease {
  return { geometry, disposesGeometry: true, release: () => geometry.dispose() };
}
