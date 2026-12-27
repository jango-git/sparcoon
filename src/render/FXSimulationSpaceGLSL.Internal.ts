import type { FXRenderArtifact, FXRenderProgram } from "../artifact/FXArtifact.js";
import { simulationSpaceOf } from "../emitter/FXSimulationFrame.Internal.js";

/**
 * How the shaders of a render take the simulation space its particle data is in to the
 * camera and the lights. The world needs nothing but the view matrix. The emitter's frame goes
 * through three's per-object matrices, which already compose the emitter's `matrixWorld`.
 */
export interface FXSimulationSpaceGLSL {
  /** The matrix taking a simulation-space point into view space. */
  readonly toView: string;
  /** The world-space `vec4` of the simulation-space point `point`. */
  readonly centerToWorld: (point: string) => string;
  /** A simulation-space direction from `point` toward the camera, of any length. Vertex stage. */
  readonly toCamera: (point: string) => string;
  /** The simulation-space normal `normal` in view space, unnormalized. */
  readonly normalToView: (normal: string) => string;
  /** Three's view-space normal chain (`transformedNormal`, `vNormal`) for `objectNormal` in the
   *  simulation space. Vertex stage. */
  readonly threeNormals: readonly string[];
}

const WORLD: FXSimulationSpaceGLSL = {
  toView: "viewMatrix",
  centerToWorld: (point) => `vec4(${point}, 1.0)`,
  toCamera: (point) => `(cameraPosition - ${point})`,
  normalToView: (normal) => `(mat3(viewMatrix) * ${normal})`,
  threeNormals: [
    "mat3 fxWorldNormalToView = mat3(viewMatrix);",
    "#define normalMatrix fxWorldNormalToView",
    "#include <defaultnormal_vertex>",
    "#include <normal_vertex>",
    "#undef normalMatrix",
  ],
};

/** `n * normalMatrix` is `transpose(normalMatrix) * n`, the inverse of the model-view matrix's
 *  linear part applied to a direction. */
const EMITTER: FXSimulationSpaceGLSL = {
  toView: "modelViewMatrix",
  centerToWorld: (point) => `(modelMatrix * vec4(${point}, 1.0))`,
  toCamera: (point) => `(-(modelViewMatrix * vec4(${point}, 1.0)).xyz * normalMatrix)`,
  normalToView: (normal) => `(normalMatrix * ${normal})`,
  threeNormals: ["#include <defaultnormal_vertex>", "#include <normal_vertex>"],
};

/** The GLSL of `render`'s simulation space. */
export function simulationSpaceGLSL(render: FXRenderArtifact): FXSimulationSpaceGLSL {
  return simulationSpaceOf(render) === "emitter" ? EMITTER : WORLD;
}

/**
 * Whether `render` draws by the matrix of the object it is drawn with: its particle data is in the
 * emitter's space, or its graph reads `modelMatrix` on the GPU.
 */
export function drawsByObjectMatrix(render: FXRenderArtifact): boolean {
  return (
    simulationSpaceOf(render) === "emitter" ||
    readsModelMatrix(render.color) ||
    (render.shadow !== undefined && readsModelMatrix(render.shadow))
  );
}

function readsModelMatrix({ vertex, fragment, outputs }: FXRenderProgram): boolean {
  return [
    ...vertex.helperFunctions,
    ...vertex.body,
    ...fragment.helperFunctions,
    ...fragment.body,
    ...Object.values(outputs),
  ].some((code) => /\bmodelMatrix\b/.test(code));
}

/**
 * The uniforms three sets on every program but declares in the vertex prefix only, and the
 * simulation matrix and motion, which only an emitter-space render's graph reads: each declared
 * only where a stage's code reads it, so a render pays for none it does not use. In the fragment
 * stage at the vertex stage's precision (highp) where the fragment stage has it, so the two
 * declarations link.
 */
const ON_USE_UNIFORMS: Readonly<Record<"vertex" | "fragment", readonly [string, string][]>> = {
  vertex: [
    ["mat4", "fxSimulationMatrix"],
    ["mat4", "fxSimulationMotion"],
  ],
  fragment: [
    ["mat4", "modelViewMatrix"],
    ["mat3", "normalMatrix"],
    ["mat4", "fxSimulationMatrix"],
    ["mat4", "fxSimulationMotion"],
  ],
};

/** `source`, a stage's shader, with the declarations of the uniforms its code reads among
 *  {@link ON_USE_UNIFORMS}. */
export function withOnUseUniforms(stage: "vertex" | "fragment", source: string): string {
  const declarations = ON_USE_UNIFORMS[stage]
    .filter(([, name]) => new RegExp(`\\b${name}\\b`).test(source))
    .map(([type, name]) =>
      stage === "vertex"
        ? `uniform ${type} ${name};`
        : [
            "#ifdef GL_FRAGMENT_PRECISION_HIGH",
            `uniform highp ${type} ${name};`,
            "#else",
            `uniform ${type} ${name};`,
            "#endif",
          ].join("\n"),
    );
  return declarations.length === 0 ? source : `${declarations.join("\n")}\n${source}`;
}
