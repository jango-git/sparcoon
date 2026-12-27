import type { ShaderMaterial } from "three";

import type { FXRenderArtifact, FXRenderProgram } from "../artifact/FXArtifact.js";
import { FX_CORE_PARTICLE_DEFINES } from "../coreLayout.js";
import { FX_VARIANT_ATTRIBUTE } from "../instancedParticle/FXMeshGeometry.Internal.js";
import { isLitArtifact } from "./FXLightingIntrinsics.Internal.js";
import {
  buildColorMaterial,
  buildDepthMaterial,
  drawsVariants,
  FX_ALPHA_HASH_POSITION,
  type FXMaterialHost,
  outputOrDefault,
} from "./FXMaterialShader.Internal.js";
import type { FXMaterialSlots } from "./FXMaterialSlots.Internal.js";
import { declareVaryings, type FXParticleLayout } from "./FXParticleLayout.Internal.js";
import { simulationSpaceGLSL } from "./FXSimulationSpaceGLSL.Internal.js";

/** The two optional mat4 outputs placing a vertex, outermost first, by the variable holding each. */
const PLACEMENT_TRANSFORMS = [
  { slot: "particleTransform", variable: "fxParticleXform" },
  { slot: "vertexTransform", variable: "fxVertexXform" },
] as const;

/**
 * Places a vertex by the transforms among {@link PLACEMENT_TRANSFORMS} the graph outputs:
 * `fxModelPos = center + (particleTransform * (vertexTransform * position)).xyz`, without `center`
 * for an object that has none. Geometry-agnostic - a billboard is just a plane whose
 * `particleTransform` is a camera-facing rotation. `withNormal` also emits `fxNormalXform` (mat3),
 * which takes the geometry's normal the same way.
 */
function transformStatements(
  outputs: Readonly<Record<string, string>>,
  withNormal: boolean,
  center?: string,
): string[] {
  const bound = PLACEMENT_TRANSFORMS.filter(({ slot }) => slot in outputs);
  const placed =
    bound.length === 0
      ? "position"
      : `${bound.reduceRight((point, { variable }) => `(${variable} * ${point})`, "vec4(position, 1.0)")}.xyz`;
  const normalTransform =
    bound.length === 0 ? "mat3(1.0)" : bound.map(({ variable }) => `mat3(${variable})`).join(" * ");
  return [
    ...bound.map(({ slot, variable }) => `mat4 ${variable} = ${outputs[slot]};`),
    `vec3 fxModelPos = ${center === undefined ? "" : `${center} + `}${placed};`,
    ...(withNormal ? [`mat3 fxNormalXform = ${normalTransform};`] : []),
  ];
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
 * An instanced particle: its center comes from its slot, its properties from the views `layout`
 * packs. A dead one (`age >= lifetime`) goes outside the clip volume on every axis, so the GPU
 * drops it before rasterization. Dead slots stay in the drawn ring, and this is what hides them, in
 * the depth material too. A fragment discard would cost an opaque material its early depth test.
 */
function particleHost(
  render: FXRenderArtifact,
  program: FXRenderProgram,
  layout: FXParticleLayout,
): FXMaterialHost {
  const space = simulationSpaceGLSL(render);
  const properties = declareVaryings(program, layout);
  return {
    vertexDeclarations: [
      FX_CORE_PARTICLE_DEFINES,
      properties.sourceDeclarations,
      ...variantDeclarations(render),
    ],
    fragmentDeclarations: [FX_CORE_PARTICLE_DEFINES],
    vertexVaryings: [properties.vertexVaryingDeclarations],
    fragmentVaryings: [properties.fragmentVaryingDeclarations],
    vertexFunctions: [],
    vertexPrologue: ["p_uv = uv;", properties.vertexAssignments],
    placement: (withNormal) => [
      "vec3 particleCenter = vec3(PARTICLE_POSITION_X, PARTICLE_POSITION_Y, PARTICLE_POSITION_Z);",
      ...transformStatements(program.outputs, withNormal, "particleCenter"),
    ],
    projection: [
      `vec4 mvPosition = ${space.toView} * vec4(fxModelPos, 1.0);`,
      "gl_Position = projectionMatrix * mvPosition;",
      "if (PARTICLE_AGE >= PARTICLE_LIFETIME) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }",
      ...variantCullLines(render, program),
      ...FX_ALPHA_HASH_POSITION,
    ],
    shadowPosition: space.centerToWorld("particleCenter"),
    uniforms: properties.sourceUniforms,
  };
}

/** The seed of a drawn mesh, which a particle defines as its id. */
const FX_MESH_SEED_DECLARATION = "uniform float RANDOM_SEED;";

/**
 * A VFX mesh: one object, so it has no particle center, attributes or properties, and its vertices
 * are in the world already. The two transform outputs are its object-local transform.
 */
function meshHost(program: FXRenderProgram): FXMaterialHost {
  return {
    vertexDeclarations: [FX_MESH_SEED_DECLARATION],
    fragmentDeclarations: [FX_MESH_SEED_DECLARATION],
    vertexVaryings: [],
    fragmentVaryings: [],
    vertexFunctions: [],
    vertexPrologue: ["p_uv = uv;"],
    placement: (withNormal) => transformStatements(program.outputs, withNormal),
    projection: [
      "vec4 mvPosition = viewMatrix * vec4(fxModelPos, 1.0);",
      "gl_Position = projectionMatrix * mvPosition;",
      ...FX_ALPHA_HASH_POSITION,
    ],
    shadowPosition: "vec4(fxModelPos, 1.0)",
    uniforms: {},
  };
}

/** The particle material of `render` over a mesh of `layout`. */
export function buildArtifactMaterial(
  render: FXRenderArtifact,
  layout: FXParticleLayout,
  slots: FXMaterialSlots,
): ShaderMaterial {
  return buildColorMaterial(
    render,
    slots,
    (program) => particleHost(render, program, layout),
    isLitArtifact(render)
      ? { name: "FXLightingNodesArtifactMaterial", cacheKey: "fx-lit-nodes" }
      : { name: "FXUnlitArtifactMaterial", cacheKey: "fx-unlit" },
  );
}

/** The shadow caster of {@link buildArtifactMaterial}. */
export function buildArtifactDepthMaterial(
  render: FXRenderArtifact,
  layout: FXParticleLayout,
  slots: FXMaterialSlots,
): ShaderMaterial {
  return buildDepthMaterial(render, slots, (program) => particleHost(render, program, layout), {
    name: "FXArtifactDepthMaterial",
    cacheKey: "fx-depth",
  });
}

/** The material of a VFX mesh drawn with `render`. */
export function buildMeshArtifactMaterial(
  render: FXRenderArtifact,
  slots: FXMaterialSlots,
): ShaderMaterial {
  return buildColorMaterial(
    render,
    slots,
    meshHost,
    isLitArtifact(render)
      ? { name: "FXMeshLightingNodesArtifactMaterial", cacheKey: "fx-mesh-lit-nodes" }
      : { name: "FXMeshUnlitArtifactMaterial", cacheKey: "fx-mesh-unlit" },
  );
}

/** The shadow caster of {@link buildMeshArtifactMaterial}. */
export function buildMeshArtifactDepthMaterial(
  render: FXRenderArtifact,
  slots: FXMaterialSlots,
): ShaderMaterial {
  return buildDepthMaterial(render, slots, meshHost, {
    name: "FXMeshArtifactDepthMaterial",
    cacheKey: "fx-mesh-depth",
  });
}
