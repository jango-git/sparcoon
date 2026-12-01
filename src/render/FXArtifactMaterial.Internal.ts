import type { IUniform } from "three";
import { DoubleSide, NormalBlending, ShaderMaterial, UniformsLib, UniformsUtils } from "three";

import type {
  FXParticleReads,
  FXRenderArtifact,
  FXRenderProgram,
  FXSurfaceReads,
  FXValueSlot,
} from "../artifact/FXArtifact.js";
import { ownSlot } from "../artifact/FXValueSlots.Internal.js";
import {
  FX_CORE_LIFECYCLE,
  FX_CORE_PARTICLE_DEFINES,
  FX_CORE_POSITION,
  meshPropertyKeyFor,
} from "../coreLayout.js";
import { simulationSpaceOf } from "../emitter/FXSimulationFrame.Internal.js";
import { FX_VARIANT_ATTRIBUTE } from "../instancedParticle/FXMeshGeometry.Internal.js";
import type { GLTypeInfo } from "../instancedParticle/glTypeInfo.js";
import { FX_IDENTITY_MATRIX, FX_ZERO_MATRIX } from "../miscellaneous/math.js";
import { fxGetQuality, qualityIndex } from "../quality/FXQuality.js";
import type { FXPackedAttribute, FXPackedMember } from "./FXAttributePacking.js";
import { floatGLSLType } from "./FXAttributePacking.js";
import {
  assertCameraDepthMode,
  bindCameraDepth,
  cameraDepthFunctions,
  cameraDepthStub,
} from "./FXCameraDepth.Internal.js";
import { FX_DRAW_INPUTS, type FXDrawInputs } from "./FXDrawInputs.js";
import type { FXExternalTextureBindings } from "./FXExternalTexture.Internal.js";
import {
  assertExternalTexture,
  bindExternalTextures,
  externalSamplingFunctions,
  externalSamplingKey,
  writeExternalTexture,
} from "./FXExternalTexture.Internal.js";
import type { FXExternalTexture, FXUniformValue } from "./FXExternalTexture.js";
import {
  isLitArtifact,
  lightingFunctions,
  lightingStubs,
} from "./FXLightingIntrinsics.Internal.js";
import type { FXRenderMode } from "./FXMaterialOptions.js";
import type { FXParticleTextures } from "./FXParticleTextures.Internal.js";
import {
  FX_PARTICLE_ORDER_UNIFORM,
  FX_PARTICLE_SLOTS_GLSL,
  FX_PARTICLE_SLOTS_UNIFORM,
} from "./FXParticleTextures.Internal.js";
import {
  type FXSimulationSpaceGLSL,
  simulationSpaceGLSL,
  withOnUseUniforms,
} from "./FXSimulationSpaceGLSL.Internal.js";

// Three declares `modelMatrix` in the vertex prefix only, yet sets it on every program it draws: a
// fragment-stage read (`world-matrix`, `inverse-world-matrix` - the artifact's targets list it in
// both stages) needs its own declaration, or the fragment shader fails to compile. At the vertex
// stage's precision (highp) where the fragment stage has it, so the two declarations link.
export const FX_FRAGMENT_MODEL_MATRIX = [
  "#ifdef GL_FRAGMENT_PRECISION_HIGH",
  "uniform highp mat4 modelMatrix;",
  "#else",
  "uniform mat4 modelMatrix;",
  "#endif",
].join("\n");

// Mutable holder wired into the Three material as `u_time`/`u_deltaTime`/`RANDOM_SEED`;
// shape-compatible with IUniform.
export interface FXFrameFloatUniform {
  value: number;
}

// Mutable holder wired into a material as `objectVelocity`/`objectAngularVelocity`;
// shape-compatible with IUniform.
export interface FXFrameVec3Uniform {
  value: readonly [number, number, number];
}

/** Render options shared by every artifact material kind. */
interface RenderMaterialOptions {
  renderMode?: FXRenderMode;
}

/** The Three material transparency/depth flags for a render mode. Blending is always `NormalBlending`
 *  (`premultipliedAlpha`) - additive is done in-shader (see {@link blendTail}), not a separate mode. */
function materialFlags(renderMode: FXRenderMode): {
  transparent: boolean;
  depthWrite: boolean;
  alphaHash: boolean;
} {
  const blended = renderMode === "blending";
  return { transparent: blended, depthWrite: !blended, alphaHash: renderMode === "alphaHash" };
}

/** The particle properties (`position`, `lifecycle`, `fx_<name>`) `reads` names. */
function readProperties(reads: FXParticleReads): string[] {
  const properties = reads.attributes.map(meshPropertyKeyFor);
  if (reads.position) {
    properties.push(FX_CORE_POSITION);
  }
  if (reads.lifecycle) {
    properties.push(FX_CORE_LIFECYCLE);
  }
  return properties;
}

/** The particle properties a program's fragment stage reads - each one a varying. */
export function fragmentReadProperties(program: FXRenderProgram): ReadonlySet<string> {
  return new Set(readProperties(program.fragment.particleReads));
}

/** The particle properties any stage of the render's programs reads: what its mesh must hold. */
export function renderReadProperties(render: FXRenderArtifact): ReadonlySet<string> {
  const programs = render.shadow === undefined ? [render.color] : [render.color, render.shadow];
  return new Set(
    programs.flatMap((program) => [
      ...readProperties(program.vertex.particleReads),
      ...readProperties(program.fragment.particleReads),
    ]),
  );
}

/**
 * Where a particle material reads its mesh's slots: through attributes the mesh binds, or - a
 * sorted GPU emitter - by instance from textures (see `FXParticleTextures.Internal`), the slot the
 * order names, `stride` floats each.
 */
export type FXParticleSource =
  | { readonly kind: "attributes" }
  | { readonly kind: "textures"; readonly stride: number; readonly textures: FXParticleTextures };

/**
 * What a particle material reads from its mesh (built by the driver that owns the mesh, see
 * `particleLayout`, and by the render budget the same way): the packed views of the fields the
 * render reads, where it reads them from, plus the fields the render reads that the mesh does not
 * hold at all.
 */
export interface FXParticleLayout {
  /** The views, each as `a_<view.name>` - every field the render reads that the mesh holds is a
   *  member of exactly one. */
  readonly packed: readonly FXPackedAttribute[];
  readonly source: FXParticleSource;
  /**
   * The fields the render reads that nothing writes. Attributes have no defaults, so such a field
   * is always zero: the shader declares it as that constant - no buffer, no attribute slot - the
   * same as a trail reading a field its emitter does not hold (see {@link FXStripLayout.missing}).
   */
  readonly missing: Readonly<Record<string, GLTypeInfo>>;
}

/** The GLSL type of a packed view: `float` .. `vec4`. */
export function viewType(view: FXPackedAttribute): string {
  return floatGLSLType(view.components);
}

/**
 * `attribute`'s components holding `member`: a swizzle (`.xyz`, `.w`), or nothing when the member
 * is the whole view - so an unpacked field reads exactly as it did before packing.
 */
function memberSwizzle(view: FXPackedAttribute, member: FXPackedMember): string {
  if (member.componentOffset === 0 && member.components === view.components) {
    return "";
  }
  return `.${"xyzw".slice(member.componentOffset, member.componentOffset + member.components)}`;
}

/**
 * The statements splitting packed views back into one value per field: `target(member)` takes
 * the member's components of the view bound as `attributeName(view)`. GLSL ES 1.00 throughout -
 * a swizzle of an attribute is an ordinary expression.
 */
export function unpackStatements(
  views: readonly FXPackedAttribute[],
  attributeName: (view: FXPackedAttribute) => string,
  target: (member: FXPackedMember) => string,
): string[] {
  return views.flatMap((view) =>
    view.members.map(
      (member) => `${target(member)} = ${attributeName(view)}${memberSwizzle(view, member)};`,
    ),
  );
}

/**
 * Each packed view becomes an `a_<view.name>` value - an attribute, or fetched from the slot
 * textures (see {@link particleSource}) - split back into the `p_<name>` property of every field it
 * carries, which the generated code reads (directly, or through FX_CORE_PARTICLE_DEFINES' macros) -
 * unchanged by packing. The layout's views carry only fields the render reads (see
 * `particleLayout`), so each is declared. A missing field's property is a zero constant instead.
 * Only a property the fragment stage reads makes `p_<name>` a varying; for
 * the rest it is a plain vertex-shader global, so it costs none of the GPU's few varying vectors.
 * Shared by both adapters and the depth material, each for the program it draws.
 */
function declareVaryings(
  program: FXRenderProgram,
  layout: FXParticleLayout,
): {
  sourceDeclarations: string;
  sourceUniforms: Record<string, IUniform>;
  vertexVaryingDeclarations: string;
  fragmentVaryingDeclarations: string;
  vertexAssignments: string;
} {
  const properties: Record<string, string> = {};
  for (const view of layout.packed) {
    for (const member of view.members) {
      properties[member.name] = floatGLSLType(member.components);
    }
  }
  for (const name in layout.missing) {
    properties[name] = layout.missing[name].glslTypeName;
  }
  const fragmentReads = fragmentReadProperties(program);
  const vertexVaryingDeclarations: string[] = [];
  const fragmentVaryingDeclarations: string[] = [];
  for (const name in properties) {
    const glslTypeName = properties[name];
    if (fragmentReads.has(name)) {
      vertexVaryingDeclarations.push(`varying ${glslTypeName} p_${name};`);
      fragmentVaryingDeclarations.push(`varying ${glslTypeName} p_${name};`);
    } else {
      vertexVaryingDeclarations.push(`${glslTypeName} p_${name};`);
    }
  }
  const source = particleSource(layout);
  const vertexAssignments = [
    ...source.assignments,
    ...unpackStatements(layout.packed, viewName, (member) => `p_${member.name}`),
    ...Object.keys(layout.missing).map(
      (name) => `p_${name} = ${layout.missing[name].glslTypeName}(0.0);`,
    ),
  ];
  return {
    sourceDeclarations: source.declarations.join("\n"),
    sourceUniforms: source.uniforms,
    vertexVaryingDeclarations: vertexVaryingDeclarations.join("\n"),
    fragmentVaryingDeclarations: fragmentVaryingDeclarations.join("\n"),
    vertexAssignments: vertexAssignments.join("\n"),
  };
}

function viewName(view: FXPackedAttribute): string {
  return `a_${view.name}`;
}

/**
 * How the vertex shader gets each packed view: an attribute, or - from textures - a global it fills
 * at the top of `main` with the view's floats of the slot its instance draws.
 */
function particleSource(layout: FXParticleLayout): {
  declarations: string[];
  uniforms: Record<string, IUniform>;
  assignments: string[];
} {
  const views = layout.packed;
  const source = layout.source;
  if (source.kind === "attributes") {
    return {
      declarations: views.map((view) => `attribute ${viewType(view)} ${viewName(view)};`),
      uniforms: {},
      assignments: [],
    };
  }
  const floats = (view: FXPackedAttribute): string => {
    const fetches: string[] = [];
    for (let offset = view.offset; offset < view.offset + view.components; offset += 1) {
      fetches.push(`fxParticleSlotFloat(fxSlotStart + ${String(offset)})`);
    }
    return fetches.join(", ");
  };
  return {
    declarations: [
      FX_PARTICLE_SLOTS_GLSL,
      `uniform highp usampler2D ${FX_PARTICLE_ORDER_UNIFORM};`,
      ...views.map((view) => `${viewType(view)} ${viewName(view)};`),
    ],
    uniforms: {
      [FX_PARTICLE_SLOTS_UNIFORM]: source.textures.slots,
      [FX_PARTICLE_ORDER_UNIFORM]: source.textures.order,
    },
    assignments: [
      `int fxSlotStart = ${String(source.stride)} * int(texelFetch(${FX_PARTICLE_ORDER_UNIFORM}, ` +
        `fxParticleTexel(textureSize(${FX_PARTICLE_ORDER_UNIFORM}, 0), gl_InstanceID), 0).r);`,
      ...views.map((view) => `${viewName(view)} = ${viewType(view)}(${floats(view)});`),
    ],
  };
}

/**
 * `FX_FLAT`: the `flat` qualifier where the shader's GLSL has one (ES 3.00 - three upgrades a
 * material to it on WebGL2), nothing on GLSL ES 1.00 - where interpolating a value the same at all
 * of a primitive's vertices gives it back.
 */
const FX_FLAT_DEFINE = [
  "#if __VERSION__ >= 300",
  "#define FX_FLAT flat",
  "#else",
  "#define FX_FLAT",
  "#endif",
].join("\n");

/** The declarations of what a program carries between its stages - the same in both stages. */
export function graphVaryings(program: FXRenderProgram): string {
  const flat = program.varyings.some((varying) => varying.interpolation === "flat");
  return [
    ...(flat ? [FX_FLAT_DEFINE] : []),
    ...program.varyings.map(
      (varying) =>
        `${varying.interpolation === "flat" ? "FX_FLAT " : ""}varying ${varying.type} ${varying.name};`,
    ),
  ].join("\n");
}

/** GLSL expression for a vertex output slot, or its default when the slot is unbound. */
export function outputOrDefault(
  outputs: Readonly<Record<string, string>>,
  slot: string,
  fallback: string,
): string {
  return slot in outputs ? outputs[slot] : fallback;
}

/**
 * Builds `fxModelPos = particleCenter + (particleTransform * (vertexTransform * position)).xyz` from
 * the two optional mat4 outputs (identity when unwired). Geometry-agnostic - a billboard is just a
 * plane whose `particleTransform` is a camera-facing rotation. `withNormal` also emits `fxNormalXform`
 * (mat3) for the lambert adapter's real mesh normal.
 */
function transformPreamble(outputs: Readonly<Record<string, string>>, withNormal: boolean): string {
  const particleTransform = outputOrDefault(outputs, "particleTransform", "mat4(1.0)");
  const vertexTransform = outputOrDefault(outputs, "vertexTransform", "mat4(1.0)");
  const lines = [
    `mat4 fxParticleXform = ${particleTransform};`,
    `mat4 fxVertexXform = ${vertexTransform};`,
    "vec3 particleCenter = vec3(PARTICLE_POSITION_X, PARTICLE_POSITION_Y, PARTICLE_POSITION_Z);",
    "vec3 fxModelPos = particleCenter + (fxParticleXform * (fxVertexXform * vec4(position, 1.0))).xyz;",
  ];
  if (withNormal) {
    lines.push("mat3 fxNormalXform = mat3(fxParticleXform) * mat3(fxVertexXform);");
  }
  return lines.join("\n");
}

/**
 * The surface frame in the space the graph authors in (the simulation space for particles and
 * strips, the world for a VFX mesh), built for exactly what the fragment code reads
 * ({@link FXSurfaceReads}) - `geometryNormal`, `geometryTangent`, `worldPosition`. Each builtin
 * rides a varying vector, and the fixed part of a material is what a graph's own varyings have to
 * fit beside, so an unread one is not declared at all. `fxModelPos`/`objectNormal` are already in
 * that space; the tangent is the plane's local +X (the u axis), so billboard roll/orientation is
 * baked in here once for every consumer (normal maps, spherical normal, fresnel).
 *
 * `threeNormals` keeps three's view-space chain (`defaultnormal_vertex` -> `transformedNormal`,
 * `normal_vertex` -> `vNormal`), which a lit material's light and shadow chunks read whatever the
 * graph does; nothing of ours reads it.
 */
interface FXSurfaceFrame {
  /** Varying declarations, the same in both stages. */
  readonly varyings: string;
  /** Vertex pars, after `#include <common>`. */
  readonly vertexPars: string;
  /** Vertex statements, after the transform preamble (reads `fxModelPos`, `fxNormalXform`). */
  readonly vertex: string;
  /** Fragment pars, after `#include <common>`. */
  readonly fragmentPars: string;
  /** Fragment statements, at the top of `main` before the node body. */
  readonly fragment: string;
  /** Whether the transform preamble must emit `fxNormalXform`. */
  readonly normalTransform: boolean;
}

export function surfaceFrame(
  reads: FXSurfaceReads,
  threeNormals: boolean,
  space: FXSimulationSpaceGLSL,
): FXSurfaceFrame {
  const varyings: string[] = [];
  const vertex: string[] = [];
  const fragment: string[] = [];
  if (reads.normal || threeNormals) {
    vertex.push("vec3 objectNormal = fxNormalXform * normal;");
  }
  if (threeNormals) {
    vertex.push(...space.threeNormals);
  }
  if (reads.normal) {
    varyings.push("varying vec3 vWorldNormal;");
    vertex.push("vWorldNormal = normalize( objectNormal );");
    // Front-facing sign (matching `normal_fragment_begin` under DOUBLE_SIDED): a back-facing
    // fragment flips the normal.
    fragment.push(
      "float fxFaceDirection = gl_FrontFacing ? 1.0 : - 1.0;",
      "vec3 geometryNormal = normalize( vWorldNormal ) * fxFaceDirection;",
    );
  }
  if (reads.tangent) {
    varyings.push("varying vec3 vWorldTangent;");
    vertex.push("vWorldTangent = normalize( fxNormalXform * vec3( 1.0, 0.0, 0.0 ) );");
    fragment.push("vec3 geometryTangent = normalize( vWorldTangent );");
  }
  if (reads.position) {
    varyings.push("varying vec3 vWorldPos;");
    vertex.push("vWorldPos = fxModelPos;");
    fragment.push("vec3 worldPosition = vWorldPos;");
  }
  return {
    varyings: varyings.join("\n"),
    vertexPars: threeNormals ? "#include <normal_pars_vertex>" : "",
    vertex: vertex.join("\n"),
    fragmentPars: threeNormals ? "#include <normal_pars_fragment>" : "",
    fragment: fragment.join("\n"),
    normalTransform: reads.normal || reads.tangent || threeNormals,
  };
}

/**
 * `#include <project_vertex>` replacement: projects `fxModelPos`, in the simulation space, records
 * camera distance, feeds alpha-hash.
 */
function projectFromModelPos(render: FXRenderArtifact, program: FXRenderProgram): string {
  return [
    `vec4 mvPosition = ${simulationSpaceGLSL(render).toView} * vec4(fxModelPos, 1.0);`,
    "p_cameraDistance = length(mvPosition.xyz);",
    "gl_Position = projectionMatrix * mvPosition;",
    // A dead particle (age >= lifetime, coreLayout.ts's convention) is pushed outside the clip
    // volume on every axis so the GPU's trivial-reject clip test drops the whole primitive before
    // rasterization - a fragment discard would defeat opaque mode's early-Z instead (see
    // alphaDiscardLines, which already skips discard for that reason). Both backends keep dead
    // slots in place in a fixed ring (FXInstancedParticle, FXTransformFeedbackParticle) and draw
    // them, so this is what actually hides them - in the depth (shadow) material too.
    "if (PARTICLE_AGE >= PARTICLE_LIFETIME) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }",
    ...variantCullLines(render, program),
    "#ifdef USE_ALPHAHASH",
    "  vPosition = fxModelPos;",
    "#endif",
  ].join("\n");
}

/** Whether `render` draws a `"variants"` geometry. */
function drawsVariants(render: FXRenderArtifact): boolean {
  return render.geometry?.type === "variants";
}

/** The declaration of the merged variant geometry's attribute, for a render drawing variants. */
function variantDeclarations(render: FXRenderArtifact): string[] {
  return drawsVariants(render) ? [`attribute float ${FX_VARIANT_ATTRIBUTE};`] : [];
}

/** Hides the vertices of every variant but the one the `variant` output names, as a dead
 *  particle's. */
function variantCullLines(render: FXRenderArtifact, program: FXRenderProgram): string[] {
  if (!drawsVariants(render)) {
    return [];
  }
  const drawn = outputOrDefault(program.outputs, "variant", "0.0");
  return [
    `if (abs(${FX_VARIANT_ATTRIBUTE} - (${drawn})) > 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
  ];
}

/**
 * One material driver's live uniform slots: the clock and the object's motion it pushes each
 * frame, the artifact's own uniforms (seeded from their initial values) and its external texture
 * bindings. Every instance owns its set, so instances of one (module-scoped) artifact never share a
 * value; the artifact's `uniforms` stay its initial values, which nothing writes.
 */
export interface FXMaterialSlots {
  readonly time: FXFrameFloatUniform;
  readonly deltaTime: FXFrameFloatUniform;
  readonly velocity: FXFrameVec3Uniform;
  readonly angularVelocity: FXFrameVec3Uniform;
  /** The simulation space into the world (`fxSimulationMatrix`). */
  readonly simulationMatrix: { value: ArrayLike<number> };
  /** How the simulation space moves through the world (`fxSimulationMotion`). */
  readonly simulationMotion: { value: ArrayLike<number> };
  /** The drawn object's seed (`RANDOM_SEED`), declared by the mesh shaders only. */
  readonly seed: FXFrameFloatUniform;
  /** The quality level it is drawn at (`u_quality`, see `FXDrawInputs.quality`). */
  readonly quality: FXFrameFloatUniform;
  /** The artifact's non-external uniforms, by name. */
  readonly values: Readonly<Record<string, FXValueSlot<FXUniformValue>>>;
  readonly external: FXExternalTextureBindings;
}

/**
 * The draw inputs a material does not declare with the others: three's `modelMatrix`,
 * `RANDOM_SEED`, which a particle defines as its id and a mesh declares itself, and the simulation
 * matrix and motion, declared only where a stage reads them (`withOnUseUniforms`).
 */
const OWN_DECLARATIONS: ReadonlySet<string> = new Set([
  "modelMatrix",
  "RANDOM_SEED",
  "fxSimulationMatrix",
  "fxSimulationMotion",
]);

/**
 * @internal The declarations of the draw inputs every shader of a material reads as uniforms of its
 * own (see `FX_DRAW_INPUTS`), but for {@link OWN_DECLARATIONS}.
 */
export const FX_FRAME_UNIFORM_DECLARATIONS = FX_DRAW_INPUTS.filter(
  (input) => !OWN_DECLARATIONS.has(input.name),
)
  .map((input) => `uniform ${input.type} ${input.name};`)
  .join("\n");

/** A fresh slot set for `render`: the clock at 0, at rest, each uniform at its initial value. */
export function createMaterialSlots(
  render: FXRenderArtifact,
  external: FXExternalTextureBindings = {},
): FXMaterialSlots {
  const values: Record<string, FXValueSlot<FXUniformValue>> = {};
  for (const name in render.uniforms) {
    const uniform = render.uniforms[name];
    if (!("external" in uniform)) {
      values[name] = ownSlot<FXUniformValue>(uniform);
    }
  }
  return {
    time: { value: 0 },
    deltaTime: { value: 0 },
    velocity: { value: [0, 0, 0] },
    angularVelocity: { value: [0, 0, 0] },
    simulationMatrix: { value: FX_IDENTITY_MATRIX },
    simulationMotion: { value: FX_ZERO_MATRIX },
    seed: { value: 0 },
    quality: { value: qualityIndex(fxGetQuality()) },
    values,
    external,
  };
}

/** Wires `slots` into a material's uniforms by reference: a later write is drawn next frame. */
export function bindUniforms(uniforms: Record<string, IUniform>, slots: FXMaterialSlots): void {
  uniforms["u_time"] = slots.time;
  uniforms["u_deltaTime"] = slots.deltaTime;
  uniforms["objectVelocity"] = slots.velocity;
  uniforms["objectAngularVelocity"] = slots.angularVelocity;
  uniforms["fxSimulationMatrix"] = slots.simulationMatrix;
  uniforms["fxSimulationMotion"] = slots.simulationMotion;
  uniforms["RANDOM_SEED"] = slots.seed;
  uniforms["u_quality"] = slots.quality;
  for (const name in slots.values) {
    uniforms[name] = slots.values[name];
  }
  bindExternalTextures(uniforms, slots.external);
}

/** Throws when any external texture in `values` cannot be a value edit of its slot (see
 *  {@link assertExternalTexture}); writes nothing. */
export function assertArtifactUniformValues(
  slots: FXMaterialSlots,
  values: Readonly<Record<string, FXUniformValue>>,
): void {
  for (const name in values) {
    if (name in slots.external) {
      assertExternalTexture(slots.external[name], values[name] as FXExternalTexture, name);
    }
  }
}

/**
 * One tick's draw inputs into `slots`: the clock and motion the shaders read, and `render`'s draw
 * stage (when it has one) computed from them into the instance's draw uniforms.
 */
export function advanceMaterialSlots(
  slots: FXMaterialSlots,
  render: FXRenderArtifact,
  frame: FXDrawInputs,
): void {
  slots.time.value = frame.time;
  slots.deltaTime.value = frame.deltaTime;
  slots.velocity.value = frame.objectVelocity;
  slots.angularVelocity.value = frame.objectAngularVelocity;
  slots.simulationMatrix.value = frame.simulationMatrix;
  slots.simulationMotion.value = frame.simulationMotion;
  slots.seed.value = frame.seed;
  slots.quality.value = frame.quality;
  render.compute?.(frame, slots.values);
}

/**
 * A value edit of a material's own slots, the counterpart of {@link bindUniforms}. Unknown name =
 * no-op (an editor<->runtime name drift never corrupts values). All or nothing: every value is
 * checked before the first write.
 */
export function applyArtifactUniformValues(
  slots: FXMaterialSlots,
  values: Readonly<Record<string, FXUniformValue>>,
): void {
  assertArtifactUniformValues(slots, values);
  for (const name in values) {
    const value = values[name];
    if (name in slots.external) {
      writeExternalTexture(slots.external[name], value as FXExternalTexture);
    } else if (name in slots.values) {
      slots.values[name].value = value;
    }
  }
}

/** Deterministic djb2 hash of the artifact's GLSL - a content-addressed program cache key. */
function hashString(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

// Stable program-cache key from one of the artifact's programs and how its external textures are
// bound (a region slot is its own program variant): identical programs bound alike share one
// compiled program.
export function programCacheKey(
  render: FXRenderArtifact,
  program: FXRenderProgram,
  external: FXExternalTextureBindings,
): string {
  return hashString(
    [
      externalSamplingKey(external),
      render.lightingIntrinsics.join(","),
      ...(drawsVariants(render) ? ["variants"] : []),
      simulationSpaceOf(render),
      program.vertex.uniformDeclarations.join("|"),
      program.fragment.uniformDeclarations.join("|"),
      graphVaryings(program),
      program.vertex.helperFunctions.join("|"),
      program.vertex.body.join("|"),
      program.fragment.helperFunctions.join("|"),
      program.fragment.body.join("|"),
      Object.entries(program.outputs)
        .map(([slot, expression]) => `${slot}=${expression}`)
        .join("|"),
    ].join("\n"),
  );
}

/** The `alphaThreshold` cutoff where the graph leaves it unwired. */
const DEFAULT_ALPHA_THRESHOLD = "0.0075";

// `blending`'s own floor: the near-zero fragments it drops whatever the cutoff.
function blendingFloorLine(alpha: string): string {
  return `if (${alpha} < 0.0035) discard;`;
}

// A hard cutoff, clamped to [0,1] so an out-of-range graph expression can't force an always/never
// discard.
function cutoffLine(alpha: string, threshold: string): string {
  return `if (${alpha} < clamp(${threshold}, 0.0, 1.0)) discard;`;
}

// The color material's alpha-discard for a render mode (operates on `diffuseColor`): the
// `alphaThreshold` cutoff in every mode except `opaque` - `opaque` returns early with no discard at
// all, so it keeps the GPU's early depth test. `blending` also drops near-zero fragments;
// `alphaHash` adds the stochastic `alphahash_fragment` discard (needs `alphahash_pars_fragment` +
// `vPosition` in scope).
function alphaDiscardLines(
  renderMode: FXRenderMode,
  outputs: Readonly<Record<string, string>>,
): string {
  if (renderMode === "opaque") {
    return "";
  }
  const threshold = outputOrDefault(outputs, "alphaThreshold", DEFAULT_ALPHA_THRESHOLD);
  const cutoff = cutoffLine("diffuseColor.a", threshold);
  switch (renderMode) {
    case "blending":
      return `${blendingFloorLine("diffuseColor.a")}\n${cutoff}`;
    case "alphaHash":
      return `${cutoff}\n#include <alphahash_fragment>`;
    case "alphaTest":
      return cutoff;
  }
}

// The shadow program's discard (operates on `fxShadowAlpha`): a wired `shadowThreshold` is the
// shadow's own cutoff in every mode, `opaque` included - it moves where the shadow ends without
// touching the visible material. Unwired, the shadow keeps what the color material keeps: no
// discard in `opaque`, the `alphaThreshold` cutoff (and `blending`'s floor) otherwise. Always
// hard: a hashed shadow would only add noise to the shadow map.
function shadowDiscardLines(
  renderMode: FXRenderMode,
  outputs: Readonly<Record<string, string>>,
): string {
  if ("shadowThreshold" in outputs) {
    return cutoffLine("fxShadowAlpha", outputs["shadowThreshold"]);
  }
  if (renderMode === "opaque") {
    return "";
  }
  const cutoff = cutoffLine(
    "fxShadowAlpha",
    outputOrDefault(outputs, "alphaThreshold", DEFAULT_ALPHA_THRESHOLD),
  );
  return renderMode === "blending" ? `${blendingFloorLine("fxShadowAlpha")}\n${cutoff}` : cutoff;
}

// The blend tail after the color is assembled: premultiply, then (blending mode only) fold `additivity`
// into the OUTPUT alpha so a single premultiplied `NormalBlending` interpolates over -> additive: the
// color stays premultiplied by the true alpha, but reducing `gl_FragColor.a` toward 0 preserves more of
// the destination (`a=0` => pure additive). `additivity` defaults to 0 (plain "over").
function blendTail(renderMode: FXRenderMode, outputs: Readonly<Record<string, string>>): string {
  const lines = ["gl_FragColor.rgb *= gl_FragColor.a;"];
  if (renderMode === "blending") {
    lines.push(
      `gl_FragColor.a *= (1.0 - clamp(${outputOrDefault(outputs, "additivity", "0.0")}, 0.0, 1.0));`,
    );
  }
  return lines.join("\n");
}

// The optional `intensity` slot: a multiplier on the color alone, never its alpha - so a glow can be
// brightened or dimmed without the discard floor or the additive weight (both off the alpha) moving.
// Applied before tone mapping and the color-space conversion, in linear light. Absent: no line.
function intensityLine(outputs: Readonly<Record<string, string>>): string {
  return "intensity" in outputs ? `diffuseColor.rgb *= max(${outputs["intensity"]}, 0.0);` : "";
}

/** The fragment tail every color material ends with: the graph's `albedo`, the render mode's
 *  discard, the `intensity` multiplier, then three's opaque -> tone mapping -> color space -> fog
 *  chunks and the blend tail. */
export function colorFragmentTail(program: FXRenderProgram, renderMode: FXRenderMode): string[] {
  return [
    `vec4 diffuseColor = ${program.outputs["albedo"]};`,
    alphaDiscardLines(renderMode, program.outputs),
    intensityLine(program.outputs),
    "vec3 outgoingLight = diffuseColor.rgb;",
    "#include <opaque_fragment>",
    "#include <tonemapping_fragment>",
    "#include <colorspace_fragment>",
    "#include <fog_fragment>",
    blendTail(renderMode, program.outputs),
  ];
}

/**
 * The `ShaderMaterial` every color material is: fogged, double-sided, premultiplied normal
 * blending (additive is in-shader), the render mode's transparency/depth flags, a program
 * cache key from the artifact's GLSL, and - when the artifact reads it - the camera depth.
 */
export function colorMaterial(options: {
  readonly render: FXRenderArtifact;
  readonly name: string;
  readonly uniforms: Record<string, IUniform>;
  readonly vertexShader: string;
  readonly fragmentShader: string;
  readonly renderMode: FXRenderMode;
  readonly lit: boolean;
  readonly cacheKey: string;
}): ShaderMaterial {
  assertCameraDepthMode(options.render, options.renderMode);
  const flags = materialFlags(options.renderMode);
  const material = new ShaderMaterial({
    name: options.name,
    uniforms: options.uniforms,
    vertexShader: withOnUseUniforms("vertex", options.vertexShader),
    fragmentShader: withOnUseUniforms("fragment", options.fragmentShader),
    ...(options.lit ? { lights: true } : {}),
    fog: true,
    ...flags,
    depthTest: true,
    blending: NormalBlending,
    side: DoubleSide,
    forceSinglePass: true,
    premultipliedAlpha: true,
  });
  // `alphaHash` pulls in Three's own alphahash_pars_fragment chunk, which calls dFdx/dFdy - under
  // a real WebGL1 context those need an explicit extension request or the shader fails to
  // compile ("extension is disabled"); under WebGL2 this is a no-op (dFdx/dFdy are core there,
  // and three skips extension generation entirely for a WebGL2 context either way).
  material.extensions.derivatives = flags.alphaHash;
  material.customProgramCacheKey = (): string => options.cacheKey;
  if (options.render.sceneDepth) {
    bindCameraDepth(material);
  }
  return material;
}

// Unlit material. Fog comes from three's `fog: true`, tone mapping and output color space from
// three's fragment prefix. The fragment tail reuses the MeshBasic chunks (opaque_fragment,
// tonemapping, colorspace, fog, premultiply). Clipping planes, logarithmic depth and dithering are
// not supported.
//
// The surface frame is built for what the fragment reads (see surfaceFrame), so the
// `geometryNormal` builtin (fresnel, rim, normal masks) works with no lighting node present.
export function buildUnlitArtifactMaterial(
  render: FXRenderArtifact,
  layout: FXParticleLayout,
  slots: FXMaterialSlots,
): ShaderMaterial {
  const program = render.color;
  const options: RenderMaterialOptions = render.options ?? {};
  const renderMode = options.renderMode ?? "blending";

  if (!("albedo" in program.outputs)) {
    throw new Error("buildUnlitArtifactMaterial: render artifact has no 'albedo' output");
  }
  const {
    sourceDeclarations,
    sourceUniforms,
    vertexVaryingDeclarations,
    fragmentVaryingDeclarations,
    vertexAssignments,
  } = declareVaryings(program, layout);
  const cacheKey = programCacheKey(render, program, slots.external);
  const frame = surfaceFrame(program.fragment.surfaceReads, false, simulationSpaceGLSL(render));

  const vertexShader = [
    FX_CORE_PARTICLE_DEFINES,
    sourceDeclarations,
    ...variantDeclarations(render),
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "varying float p_cameraDistance;",
    frame.varyings,
    vertexVaryingDeclarations,
    graphVaryings(program),
    program.vertex.uniformDeclarations.join("\n"),
    program.vertex.helperFunctions.join("\n"),
    // `common` declares `vPosition` (under USE_ALPHAHASH); `fog_pars_vertex` declares `vFogDepth`.
    "#include <common>",
    "#include <fog_pars_vertex>",
    frame.vertexPars,
    "void main() {",
    "p_uv = uv;",
    vertexAssignments,
    program.vertex.body.join("\n"),
    transformPreamble(program.outputs, frame.normalTransform),
    frame.vertex,
    projectFromModelPos(render, program),
    "#include <fog_vertex>",
    "}",
  ].join("\n");

  // `opaque_fragment` forces alpha to 1 for an opaque material (the alpha-hash case, `transparent:
  // false`).
  const fragmentShader = [
    FX_FRAGMENT_MODEL_MATRIX,
    FX_CORE_PARTICLE_DEFINES,
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "varying float p_cameraDistance;",
    frame.varyings,
    fragmentVaryingDeclarations,
    graphVaryings(program),
    program.fragment.uniformDeclarations.join("\n"),
    externalSamplingFunctions(slots.external),
    cameraDepthFunctions(render),
    program.fragment.helperFunctions.join("\n"),
    "#include <common>",
    "#include <alphahash_pars_fragment>",
    "#include <fog_pars_fragment>",
    frame.fragmentPars,
    "void main() {",
    frame.fragment,
    program.fragment.body.join("\n"),
    ...colorFragmentTail(program, renderMode),
    "}",
  ].join("\n");

  // ShaderMaterial does not auto-merge fog uniforms (unlike the built-in materials), so seed the fog
  // slots here; `bindUniforms` then wires the instance's live slots by reference (live scrub).
  const uniforms: Record<string, IUniform> = { ...UniformsUtils.clone(UniformsLib.fog) };
  bindUniforms(uniforms, slots);
  Object.assign(uniforms, sourceUniforms);

  return colorMaterial({
    render,
    name: "FXUnlitArtifactMaterial",
    uniforms,
    vertexShader,
    fragmentShader,
    renderMode,
    lit: false,
    cacheKey: `fx-unlit_${cacheKey}`,
  });
}

// The lit material variant ({@link buildArtifactMaterial} picks it when the capability is non-empty):
// the graph's `albedo` already carries the shaded color (a lighting node emitted an intrinsic call -
// FXLightingIntrinsics.Internal defines the ones the artifact lists), so `main` uses the flat unlit tail (`outgoingLight = diffuseColor.rgb`) - no
// stock light chain runs in `main`. The material supplies Three's full Lambert light infrastructure
// (light + fog uniforms, pars chunks, view-space `vNormal`/`vViewPosition` + per-particle shadow
// plumbing) so the intrinsics resolve. The `geometryNormal` builtin (the surface normal every fragment
// node may read, and a lighting node's default `normal` argument) is computed at the top of `main`. Shading
// normal/emission are node inputs, not surface slots.
function buildLitArtifactMaterial(
  render: FXRenderArtifact,
  layout: FXParticleLayout,
  slots: FXMaterialSlots,
): ShaderMaterial {
  const program = render.color;
  const options: RenderMaterialOptions = render.options ?? {};
  const renderMode = options.renderMode ?? "blending";

  if (!("albedo" in program.outputs)) {
    throw new Error("buildLitArtifactMaterial: render artifact has no 'albedo' output");
  }
  const {
    sourceDeclarations,
    sourceUniforms,
    vertexVaryingDeclarations,
    fragmentVaryingDeclarations,
    vertexAssignments,
  } = declareVaryings(program, layout);
  const cacheKey = programCacheKey(render, program, slots.external);
  const frame = surfaceFrame(program.fragment.surfaceReads, true, simulationSpaceGLSL(render));

  const vertexShader = [
    "#define LAMBERT",
    FX_CORE_PARTICLE_DEFINES,
    sourceDeclarations,
    ...variantDeclarations(render),
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "varying float p_cameraDistance;",
    frame.varyings,
    "varying vec3 vViewPosition;",
    vertexVaryingDeclarations,
    graphVaryings(program),
    program.vertex.uniformDeclarations.join("\n"),
    program.vertex.helperFunctions.join("\n"),
    "#include <common>",
    "#include <fog_pars_vertex>",
    frame.vertexPars,
    "#include <shadowmap_pars_vertex>",
    "void main() {",
    "p_uv = uv;",
    vertexAssignments,
    program.vertex.body.join("\n"),
    transformPreamble(program.outputs, frame.normalTransform),
    frame.vertex,
    "vec3 transformed = position;",
    projectFromModelPos(render, program),
    "vViewPosition = - mvPosition.xyz;",
    "#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined( USE_SHADOWMAP ) || defined( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0",
    `  vec4 worldPosition = ${simulationSpaceGLSL(render).centerToWorld("particleCenter")};`,
    "#endif",
    "#include <shadowmap_vertex>",
    "#include <fog_vertex>",
    "}",
  ].join("\n");

  const fragmentShader = [
    FX_FRAGMENT_MODEL_MATRIX,
    "#define LAMBERT",
    FX_CORE_PARTICLE_DEFINES,
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "varying float p_cameraDistance;",
    frame.varyings,
    fragmentVaryingDeclarations,
    graphVaryings(program),
    program.fragment.uniformDeclarations.join("\n"),
    externalSamplingFunctions(slots.external),
    cameraDepthFunctions(render),
    program.fragment.helperFunctions.join("\n"),
    "#include <common>",
    "#include <packing>",
    "#include <alphahash_pars_fragment>",
    "#include <fog_pars_fragment>",
    "#include <bsdfs>",
    "#include <lights_pars_begin>",
    frame.fragmentPars,
    "#include <lights_lambert_pars_fragment>",
    "#include <shadowmap_pars_fragment>",
    lightingFunctions(render),
    "void main() {",
    // The lighting intrinsics convert the world-space frame to view space at their own boundary.
    frame.fragment,
    program.fragment.body.join("\n"),
    ...colorFragmentTail(program, renderMode),
    "}",
  ].join("\n");

  const uniforms: Record<string, IUniform> = UniformsUtils.merge([
    UniformsLib.lights,
    UniformsLib.fog,
  ]);
  bindUniforms(uniforms, slots);
  Object.assign(uniforms, sourceUniforms);

  return colorMaterial({
    render,
    name: "FXLightingNodesArtifactMaterial",
    uniforms,
    vertexShader,
    fragmentShader,
    renderMode,
    lit: true,
    cacheKey: `fx-lit-nodes_${cacheKey}`,
  });
}

// Entry point: a non-empty `lightingIntrinsics` selects the lit variant, an empty one the unlit
// variant.
export function buildArtifactMaterial(
  render: FXRenderArtifact,
  layout: FXParticleLayout,
  slots: FXMaterialSlots,
): ShaderMaterial {
  const build = isLitArtifact(render) ? buildLitArtifactMaterial : buildUnlitArtifactMaterial;
  return build(render, layout, slots);
}

// VFX-mesh material path. Reuses the shared helpers (bindUniforms, alphaDiscardLines, blendTail,
// materialFlags, lighting intrinsics, cache key) but none of the per-particle ones
// (FX_CORE_PARTICLE_DEFINES, the `a_`/`p_` varyings, the particle-center vertex epilogue).

// Mesh twin of transformPreamble with NO particle center: a mesh is one object, so its vertices
// project straight from model space. The two optional mat4 outputs are the mesh's object-local
// transform (identity when unwired); withNormal emits fxNormalXform for the real mesh normal.
function meshTransformPreamble(
  outputs: Readonly<Record<string, string>>,
  withNormal: boolean,
): string {
  const particleTransform = outputOrDefault(outputs, "particleTransform", "mat4(1.0)");
  const vertexTransform = outputOrDefault(outputs, "vertexTransform", "mat4(1.0)");
  const lines = [
    `mat4 fxParticleXform = ${particleTransform};`,
    `mat4 fxVertexXform = ${vertexTransform};`,
    "vec3 fxModelPos = (fxParticleXform * (fxVertexXform * vec4(position, 1.0))).xyz;",
  ];
  if (withNormal) {
    lines.push("mat3 fxNormalXform = mat3(fxParticleXform) * mat3(fxVertexXform);");
  }
  return lines.join("\n");
}

// Mesh `#include <project_vertex>` replacement: plain world-space projection (`viewMatrix` only,
// no `modelMatrix` - see {@link projectFromModelPos}). No `p_cameraDistance` (a mesh has no
// per-particle camera-distance builtin); still feeds alpha-hash `vPosition`.
function meshProjectFromModelPos(): string {
  return [
    "vec4 mvPosition = viewMatrix * vec4(fxModelPos, 1.0);",
    "gl_Position = projectionMatrix * mvPosition;",
    "#ifdef USE_ALPHAHASH",
    "  vPosition = fxModelPos;",
    "#endif",
  ].join("\n");
}

// Unlit mesh material: the flat-albedo twin of buildUnlitArtifactMaterial with the particle plumbing
// removed. The world surface frame (geometryNormal/geometryTangent/worldPosition) is built from the
// mesh's real normal, so fresnel/rim/normal-maps work with no lighting node present.
function buildMeshUnlitArtifactMaterial(
  render: FXRenderArtifact,
  slots: FXMaterialSlots,
): ShaderMaterial {
  const program = render.color;
  const options: RenderMaterialOptions = render.options ?? {};
  const renderMode = options.renderMode ?? "blending";

  if (!("albedo" in program.outputs)) {
    throw new Error("buildMeshUnlitArtifactMaterial: render artifact has no 'albedo' output");
  }
  const cacheKey = programCacheKey(render, program, slots.external);
  const frame = surfaceFrame(program.fragment.surfaceReads, false, simulationSpaceGLSL(render));

  const vertexShader = [
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "uniform float RANDOM_SEED;",
    frame.varyings,
    graphVaryings(program),
    program.vertex.uniformDeclarations.join("\n"),
    program.vertex.helperFunctions.join("\n"),
    "#include <common>",
    "#include <fog_pars_vertex>",
    frame.vertexPars,
    "void main() {",
    "p_uv = uv;",
    program.vertex.body.join("\n"),
    meshTransformPreamble(program.outputs, frame.normalTransform),
    frame.vertex,
    meshProjectFromModelPos(),
    "#include <fog_vertex>",
    "}",
  ].join("\n");

  const fragmentShader = [
    FX_FRAGMENT_MODEL_MATRIX,
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "uniform float RANDOM_SEED;",
    frame.varyings,
    graphVaryings(program),
    program.fragment.uniformDeclarations.join("\n"),
    externalSamplingFunctions(slots.external),
    cameraDepthFunctions(render),
    program.fragment.helperFunctions.join("\n"),
    "#include <common>",
    "#include <alphahash_pars_fragment>",
    "#include <fog_pars_fragment>",
    frame.fragmentPars,
    "void main() {",
    frame.fragment,
    program.fragment.body.join("\n"),
    ...colorFragmentTail(program, renderMode),
    "}",
  ].join("\n");

  const uniforms: Record<string, IUniform> = { ...UniformsUtils.clone(UniformsLib.fog) };
  bindUniforms(uniforms, slots);

  return colorMaterial({
    render,
    name: "FXMeshUnlitArtifactMaterial",
    uniforms,
    vertexShader,
    fragmentShader,
    renderMode,
    lit: false,
    cacheKey: `fx-mesh-unlit_${cacheKey}`,
  });
}

// Lit mesh material: the lighting-nodes twin of buildLitArtifactMaterial (Three's Lambert light
// infrastructure + the fx_ shade intrinsics) with the particle plumbing removed. The graph's `albedo`
// already carries the shaded color, so `main` uses the flat tail.
function buildMeshLitArtifactMaterial(
  render: FXRenderArtifact,
  slots: FXMaterialSlots,
): ShaderMaterial {
  const program = render.color;
  const options: RenderMaterialOptions = render.options ?? {};
  const renderMode = options.renderMode ?? "blending";

  if (!("albedo" in program.outputs)) {
    throw new Error("buildMeshLitArtifactMaterial: render artifact has no 'albedo' output");
  }
  const cacheKey = programCacheKey(render, program, slots.external);
  const frame = surfaceFrame(program.fragment.surfaceReads, true, simulationSpaceGLSL(render));

  const vertexShader = [
    "#define LAMBERT",
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "uniform float RANDOM_SEED;",
    frame.varyings,
    "varying vec3 vViewPosition;",
    graphVaryings(program),
    program.vertex.uniformDeclarations.join("\n"),
    program.vertex.helperFunctions.join("\n"),
    "#include <common>",
    "#include <fog_pars_vertex>",
    frame.vertexPars,
    "#include <shadowmap_pars_vertex>",
    "void main() {",
    "p_uv = uv;",
    program.vertex.body.join("\n"),
    meshTransformPreamble(program.outputs, frame.normalTransform),
    frame.vertex,
    "vec3 transformed = position;",
    meshProjectFromModelPos(),
    "vViewPosition = - mvPosition.xyz;",
    "#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined( USE_SHADOWMAP ) || defined( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0",
    "  vec4 worldPosition = vec4(fxModelPos, 1.0);",
    "#endif",
    "#include <shadowmap_vertex>",
    "#include <fog_vertex>",
    "}",
  ].join("\n");

  const fragmentShader = [
    FX_FRAGMENT_MODEL_MATRIX,
    "#define LAMBERT",
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "uniform float RANDOM_SEED;",
    frame.varyings,
    graphVaryings(program),
    program.fragment.uniformDeclarations.join("\n"),
    externalSamplingFunctions(slots.external),
    cameraDepthFunctions(render),
    program.fragment.helperFunctions.join("\n"),
    "#include <common>",
    "#include <packing>",
    "#include <alphahash_pars_fragment>",
    "#include <fog_pars_fragment>",
    "#include <bsdfs>",
    "#include <lights_pars_begin>",
    frame.fragmentPars,
    "#include <lights_lambert_pars_fragment>",
    "#include <shadowmap_pars_fragment>",
    lightingFunctions(render),
    "void main() {",
    frame.fragment,
    program.fragment.body.join("\n"),
    ...colorFragmentTail(program, renderMode),
    "}",
  ].join("\n");

  const uniforms: Record<string, IUniform> = UniformsUtils.merge([
    UniformsLib.lights,
    UniformsLib.fog,
  ]);
  bindUniforms(uniforms, slots);

  return colorMaterial({
    render,
    name: "FXMeshLightingNodesArtifactMaterial",
    uniforms,
    vertexShader,
    fragmentShader,
    renderMode,
    lit: true,
    cacheKey: `fx-mesh-lit-nodes_${cacheKey}`,
  });
}

// Mesh entry point (the mesh twin of buildArtifactMaterial): the lighting capability picks flat vs lit.
// No `varyings` argument - a VFX mesh has no per-particle instanced attributes.
export function buildMeshArtifactMaterial(
  render: FXRenderArtifact,
  slots: FXMaterialSlots,
): ShaderMaterial {
  const build = isLitArtifact(render)
    ? buildMeshLitArtifactMaterial
    : buildMeshUnlitArtifactMaterial;
  return build(render, slots);
}

// The fragment tail that replaces the color output (opaque_fragment -> tonemapping -> ... ->
// blendTail) in the depth builders below. `packDepthToRGBA` (from `<packing>`) always packs RGBA:
// Three's shadow map only ever requests `RGBADepthPacking`, so `BasicDepthPacking` is unsupported.
const DEPTH_FRAGMENT_TAIL = [
  "float fragCoordZ = 0.5 * vHighPrecisionZW[0] / vHighPrecisionZW[1] + 0.5;",
  "gl_FragColor = packDepthToRGBA( fragCoordZ );",
];

/** The shadow program of `render`, for the depth builder `builder` - which a trail never reaches. */
function shadowProgram(render: FXRenderArtifact, builder: string): FXRenderProgram {
  const program = render.shadow;
  if (program === undefined) {
    throw new Error(`${builder}: render artifact has no shadow program`);
  }
  if (!("alpha" in program.outputs)) {
    throw new Error(`${builder}: shadow program has no 'alpha' output`);
  }
  return program;
}

// Shadow-caster twin of buildArtifactMaterial: the shadow program (albedo alpha, cutoffs and shape)
// spliced into a customDepthMaterial, so the shadow silhouette follows the authored shape and
// cutout. A stock MeshDepthMaterial would ignore them and collapse every instanced particle onto
// one vertex. It declares the builtins of the unlit color material's scope and ends in the RGBA
// depth pack. A shade intrinsic left in the program resolves to its stub (`lightingStubs`), the
// input color unshaded.
//
// No light uniforms (`lights: true`): in the shadow pass three would bind the shadow map being
// drawn to a sampler, a feedback loop the driver answers by dropping the draw. Fog, logarithmic
// depth and clipping planes are not supported.
export function buildArtifactDepthMaterial(
  render: FXRenderArtifact,
  layout: FXParticleLayout,
  slots: FXMaterialSlots,
): ShaderMaterial {
  const program = shadowProgram(render, "buildArtifactDepthMaterial");
  const renderMode = render.options?.renderMode ?? "blending";
  const {
    sourceDeclarations,
    sourceUniforms,
    vertexVaryingDeclarations,
    fragmentVaryingDeclarations,
    vertexAssignments,
  } = declareVaryings(program, layout);
  const cacheKey = programCacheKey(render, program, slots.external);
  const frame = surfaceFrame(program.fragment.surfaceReads, false, simulationSpaceGLSL(render));

  const vertexShader = [
    FX_CORE_PARTICLE_DEFINES,
    sourceDeclarations,
    ...variantDeclarations(render),
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "varying float p_cameraDistance;",
    frame.varyings,
    // High-precision NDC z/w carried to the fragment for the depth pack (mirrors stock depth.glsl.js).
    "varying vec2 vHighPrecisionZW;",
    vertexVaryingDeclarations,
    graphVaryings(program),
    program.vertex.uniformDeclarations.join("\n"),
    program.vertex.helperFunctions.join("\n"),
    "#include <common>",
    frame.vertexPars,
    "void main() {",
    "p_uv = uv;",
    vertexAssignments,
    program.vertex.body.join("\n"),
    transformPreamble(program.outputs, frame.normalTransform),
    frame.vertex,
    projectFromModelPos(render, program),
    "vHighPrecisionZW = gl_Position.zw;",
    "}",
  ].join("\n");

  const fragmentShader = [
    FX_FRAGMENT_MODEL_MATRIX,
    FX_CORE_PARTICLE_DEFINES,
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "varying float p_cameraDistance;",
    frame.varyings,
    "varying vec2 vHighPrecisionZW;",
    fragmentVaryingDeclarations,
    graphVaryings(program),
    program.fragment.uniformDeclarations.join("\n"),
    externalSamplingFunctions(slots.external),
    cameraDepthStub(render),
    program.fragment.helperFunctions.join("\n"),
    "#include <common>",
    "#include <packing>",
    frame.fragmentPars,
    lightingStubs(render),
    "void main() {",
    frame.fragment,
    program.fragment.body.join("\n"),
    `float fxShadowAlpha = ${program.outputs["alpha"]};`,
    shadowDiscardLines(renderMode, program.outputs),
    ...DEPTH_FRAGMENT_TAIL,
    "}",
  ].join("\n");

  // A pure depth target: blending/transparency are meaningless, so force the depth flags regardless
  // of the color material's render mode (never `materialFlags`). DoubleSide so a two-sided billboard
  // or open mesh casts from both faces.
  const uniforms: Record<string, IUniform> = {};
  bindUniforms(uniforms, slots);
  Object.assign(uniforms, sourceUniforms);

  const material = new ShaderMaterial({
    name: "FXArtifactDepthMaterial",
    uniforms,
    vertexShader: withOnUseUniforms("vertex", vertexShader),
    fragmentShader: withOnUseUniforms("fragment", fragmentShader),
    depthTest: true,
    depthWrite: true,
    side: DoubleSide,
  });

  material.customProgramCacheKey = (): string => `fx-depth_${cacheKey}`;

  return material;
}

// Mesh twin of buildArtifactDepthMaterial: the mesh's shadow program in
// buildMeshUnlitArtifactMaterial's scope, ending in the depth pack, with the same lighting stubs.
// No `varyings`, a VFX mesh has no instanced attributes.
export function buildMeshArtifactDepthMaterial(
  render: FXRenderArtifact,
  slots: FXMaterialSlots,
): ShaderMaterial {
  const program = shadowProgram(render, "buildMeshArtifactDepthMaterial");
  const renderMode = render.options?.renderMode ?? "blending";
  const cacheKey = programCacheKey(render, program, slots.external);
  const frame = surfaceFrame(program.fragment.surfaceReads, false, simulationSpaceGLSL(render));

  const vertexShader = [
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "uniform float RANDOM_SEED;",
    frame.varyings,
    "varying vec2 vHighPrecisionZW;",
    graphVaryings(program),
    program.vertex.uniformDeclarations.join("\n"),
    program.vertex.helperFunctions.join("\n"),
    "#include <common>",
    frame.vertexPars,
    "void main() {",
    "p_uv = uv;",
    program.vertex.body.join("\n"),
    meshTransformPreamble(program.outputs, frame.normalTransform),
    frame.vertex,
    meshProjectFromModelPos(),
    "vHighPrecisionZW = gl_Position.zw;",
    "}",
  ].join("\n");

  const fragmentShader = [
    FX_FRAGMENT_MODEL_MATRIX,
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    "uniform float RANDOM_SEED;",
    frame.varyings,
    "varying vec2 vHighPrecisionZW;",
    graphVaryings(program),
    program.fragment.uniformDeclarations.join("\n"),
    externalSamplingFunctions(slots.external),
    cameraDepthStub(render),
    program.fragment.helperFunctions.join("\n"),
    "#include <common>",
    "#include <packing>",
    frame.fragmentPars,
    lightingStubs(render),
    "void main() {",
    frame.fragment,
    program.fragment.body.join("\n"),
    `float fxShadowAlpha = ${program.outputs["alpha"]};`,
    shadowDiscardLines(renderMode, program.outputs),
    ...DEPTH_FRAGMENT_TAIL,
    "}",
  ].join("\n");

  const uniforms: Record<string, IUniform> = {};
  bindUniforms(uniforms, slots);

  const material = new ShaderMaterial({
    name: "FXMeshArtifactDepthMaterial",
    uniforms,
    vertexShader: withOnUseUniforms("vertex", vertexShader),
    fragmentShader: withOnUseUniforms("fragment", fragmentShader),
    depthTest: true,
    depthWrite: true,
    side: DoubleSide,
  });

  material.customProgramCacheKey = (): string => `fx-mesh-depth_${cacheKey}`;

  return material;
}
