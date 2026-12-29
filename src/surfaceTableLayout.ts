import {
  type FXPackedMember,
  type FXPackingField,
  packConsecutive,
  placeConsecutive,
} from "./render/FXAttributePacking.js";

/**
 * The mesh-surface sampling tables both sides read: the runtime builds them from an app-supplied
 * `BufferGeometry`, and the editor's random-mesh-point nodes read them in the behavior kernel - each
 * as a `Float32Array` on the CPU and as an RGBA32F texture on the GPU, texel by texel, with the same
 * offsets. Three-free, so the editor imports it too.
 *
 * A surface has two tables. The triangles, under the surface's own name: texel 0 is the header,
 * `(triangleCount, 0, 0, 0)`, and triangle `t` takes the {@link FX_SURFACE_TEXELS_PER_TRIANGLE}
 * texels from `FX_SURFACE_HEADER_TEXELS + t * FX_SURFACE_TEXELS_PER_TRIANGLE`. Its pick texel is
 * column `t` of the alias table - `x` the probability of keeping `t`, `y` the triangle chosen
 * otherwise - and its corner texel the indices of its three vertices (`xyz`).
 *
 * The vertices: vertex `v` takes the texels from `v * vertexTexels(attributes).length`, laid out by
 * {@link vertexTexels} from the attributes the kernel reads, which its artifact lists.
 *
 * A surface sampled on an object of the scene, a mesh or a skinned mesh, has more inputs, all named
 * after the surface (see {@link fxSurfaceInputNames}): the object entries, `FX_OBJECT_ENTRIES`
 * vec4s - the columns of the object's frame, those of its frame at the previous pose, the three
 * columns of a mesh's normal frame, and the motion, `x` 1 over the time from the previous pose to
 * this one (0 while the object holds still or there is no previous pose to move from). A mesh's
 * frame is its `matrixWorld`, so a point is `frame * vertex`, and a normal goes through the normal
 * frame, which points along the frame's inverse transpose at any length. A skinned mesh's frame is
 * its `bindMatrix`, and its point is skinned as three skins a vertex: `bones * frame * vertex`, in
 * the world, its normal through the same matrices. Its bone matrices are an input too, 4 texels
 * (columns) per bone - a texture on the GPU, an array on the CPU, both the runtime's copy of the
 * skeleton's - and those of its previous pose, laid out the same. The copy holds what the bind
 * mode and a skeleton without a pose add, so the point is the same product in every case.
 */

/** Floats per texel. */
export const FX_SURFACE_TEXEL_FLOATS = 4;
/** Texels before the first triangle. */
export const FX_SURFACE_HEADER_TEXELS = 1;
/** Texel offsets within a triangle: its column of the alias table, and its vertex indices. */
export const FX_SURFACE_PICK = 0;
export const FX_SURFACE_CORNERS = 1;
/** Texels per triangle. */
export const FX_SURFACE_TEXELS_PER_TRIANGLE = 2;

/** Texels (matrix columns) per bone. */
export const FX_BONE_TEXELS = 4;
/** Object entry offsets: the four columns of the frame, those of the previous pose's frame, the
 *  three columns of a mesh's normal frame (`xyz`), and the motion (`x`). */
export const FX_OBJECT_FRAME = 0;
export const FX_OBJECT_PREVIOUS_FRAME = 4;
export const FX_OBJECT_NORMAL_FRAME = 8;
export const FX_OBJECT_MOTION = 11;
/** Object entries (vec4s). */
export const FX_OBJECT_ENTRIES = 12;

/**
 * The texels a vertex takes in a vertex table of `attributes`, each as the attributes it holds: they
 * go in the order listed, one that does not fit into the texel before it starting the next. An
 * attribute's `componentOffset` is its first component within its texel. `packingOrder` lists them
 * so that they take the fewest texels.
 */
export function vertexTexels(
  attributes: readonly FXPackingField[],
): readonly (readonly FXPackedMember[])[] {
  return packConsecutive(placeConsecutive(attributes).fields, String).map(({ members }) => members);
}

/**
 * The names of a surface's inputs beside its triangle table, after the name that table is read
 * under: a binding of the JS kernel, a uniform of the GPU program. The vertex table (`sampler2D`)
 * goes with every surface, the entries (`vec4[FX_OBJECT_ENTRIES]`) with one on an object of the
 * scene, and the bone matrices and previous bone matrices (`sampler2D`) with a skinned mesh's.
 */
export function fxSurfaceInputNames(surface: string): {
  readonly vertices: string;
  readonly entries: string;
  readonly bones: string;
  readonly previousBones: string;
} {
  return {
    vertices: `${surface}_vertices`,
    entries: `${surface}_object`,
    bones: `${surface}_bones`,
    previousBones: `${surface}_previousBones`,
  };
}
