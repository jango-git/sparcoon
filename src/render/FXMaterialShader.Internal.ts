import type { IUniform } from "three";
import { DoubleSide, NormalBlending, ShaderMaterial, UniformsLib, UniformsUtils } from "three";

import type { FXRenderArtifact, FXRenderProgram, FXSurfaceReads } from "../artifact/FXArtifact.js";
import { simulationSpaceOf } from "../emitter/FXSimulationFrame.Internal.js";
import {
  assertCameraDepthMode,
  bindCameraDepth,
  cameraDepthFunctions,
  cameraDepthStub,
} from "./FXCameraDepth.Internal.js";
import type { FXExternalTextureBindings } from "./FXExternalTexture.Internal.js";
import { externalSamplingFunctions, externalSamplingKey } from "./FXExternalTexture.Internal.js";
import {
  isLitArtifact,
  lightingFunctions,
  lightingStubs,
} from "./FXLightingIntrinsics.Internal.js";
import type { FXRenderMode } from "./FXMaterialOptions.js";
import {
  bindUniforms,
  FX_FRAME_UNIFORM_DECLARATIONS,
  type FXMaterialSlots,
} from "./FXMaterialSlots.Internal.js";
import {
  type FXSimulationSpaceGLSL,
  simulationSpaceGLSL,
  withOnUseUniforms,
} from "./FXSimulationSpaceGLSL.Internal.js";

/**
 * Three declares `modelMatrix` in the vertex prefix only, yet sets it on every program it draws: a
 * fragment-stage read (`world-matrix`, `inverse-world-matrix` - the artifact's targets list it in
 * both stages) needs its own declaration, or the fragment shader fails to compile. At the vertex
 * stage's precision (highp) where the fragment stage has it, so the two declarations link.
 */
const FX_FRAGMENT_MODEL_MATRIX = [
  "#ifdef GL_FRAGMENT_PRECISION_HIGH",
  "uniform highp mat4 modelMatrix;",
  "#else",
  "uniform mat4 modelMatrix;",
  "#endif",
].join("\n");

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
function graphVaryings(program: FXRenderProgram): string {
  const flat = program.varyings.some((varying) => varying.interpolation === "flat");
  return [
    ...(flat ? [FX_FLAT_DEFINE] : []),
    ...program.varyings.map(
      (varying) =>
        `${varying.interpolation === "flat" ? "FX_FLAT " : ""}varying ${varying.type} ${varying.name};`,
    ),
  ].join("\n");
}

/** The position three's `alphaHash` chunk hashes by, for a {@link FXMaterialHost.projection}. */
export const FX_ALPHA_HASH_POSITION = [
  "#ifdef USE_ALPHAHASH",
  "  vPosition = fxModelPos;",
  "#endif",
] as const;

/** GLSL expression for a vertex output slot, or its default when the slot is unbound. */
export function outputOrDefault(
  outputs: Readonly<Record<string, string>>,
  slot: string,
  fallback: string,
): string {
  return slot in outputs ? outputs[slot] : fallback;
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
  /** Vertex statements, after the transform preamble (reads `fxModelPos`, `fxNormalXform`). */
  readonly vertex: string;
  /** Fragment statements, at the top of `main` before the node body. */
  readonly fragment: string;
  /** Whether the transform preamble must emit `fxNormalXform`. */
  readonly normalTransform: boolean;
}

function surfaceFrame(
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
    vertex: vertex.join("\n"),
    fragment: fragment.join("\n"),
    normalTransform: reads.normal || reads.tangent || threeNormals,
  };
}

/** Whether `render` draws a `"variants"` geometry. */
export function drawsVariants(render: FXRenderArtifact): boolean {
  return render.geometry?.type === "variants";
}

/** Deterministic djb2 hash of the artifact's GLSL - a content-addressed program cache key. */
function hashString(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

/**
 * Stable program-cache key from one of the artifact's programs and how its external textures are
 * bound (a region slot is its own program variant): identical programs bound alike share one
 * compiled program.
 */
function programCacheKey(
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

/**
 * `blending`'s own floor: the near-zero fragments it drops whatever the cutoff.
 */
function blendingFloorLine(alpha: string): string {
  return `if (${alpha} < 0.0035) discard;`;
}

/**
 * A hard cutoff, clamped to [0,1] so an out-of-range graph expression can't force an always/never
 * discard.
 */
function cutoffLine(alpha: string, threshold: string): string {
  return `if (${alpha} < clamp(${threshold}, 0.0, 1.0)) discard;`;
}

/**
 * The color material's alpha-discard for a render mode (operates on `diffuseColor`): the
 * `alphaThreshold` cutoff in every mode except `opaque` - `opaque` returns early with no discard at
 * all, so it keeps the GPU's early depth test. `blending` also drops near-zero fragments;
 * `alphaHash` adds the stochastic `alphahash_fragment` discard (needs `alphahash_pars_fragment` +
 * `vPosition` in scope).
 */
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

/**
 * The shadow program's discard (operates on `fxShadowAlpha`): a wired `shadowThreshold` is the
 * shadow's own cutoff in every mode, `opaque` included - it moves where the shadow ends without
 * touching the visible material. Unwired, the shadow keeps what the color material keeps: no
 * discard in `opaque`, the `alphaThreshold` cutoff (and `blending`'s floor) otherwise. Always
 * hard: a hashed shadow would only add noise to the shadow map.
 */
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

/**
 * The blend tail after the color is assembled: premultiply, then (blending mode only) fold `additivity`
 * into the OUTPUT alpha so a single premultiplied `NormalBlending` interpolates over -> additive: the
 * color stays premultiplied by the true alpha, but reducing `gl_FragColor.a` toward 0 preserves more of
 * the destination (`a=0` => pure additive). `additivity` defaults to 0 (plain "over").
 */
function blendTail(renderMode: FXRenderMode, outputs: Readonly<Record<string, string>>): string {
  const lines = ["gl_FragColor.rgb *= gl_FragColor.a;"];
  if (renderMode === "blending") {
    lines.push(
      `gl_FragColor.a *= (1.0 - clamp(${outputOrDefault(outputs, "additivity", "0.0")}, 0.0, 1.0));`,
    );
  }
  return lines.join("\n");
}

/**
 * The optional `intensity` slot: a multiplier on the color alone, never its alpha - so a glow can be
 * brightened or dimmed without the discard floor or the additive weight (both off the alpha) moving.
 * Applied before tone mapping and the color-space conversion, in linear light. Absent: no line.
 */
function intensityLine(outputs: Readonly<Record<string, string>>): string {
  return "intensity" in outputs ? `diffuseColor.rgb *= max(${outputs["intensity"]}, 0.0);` : "";
}

/** The fragment tail every color material ends with: the graph's `albedo`, the render mode's
 *  discard, the `intensity` multiplier, then three's opaque -> tone mapping -> color space -> fog
 *  chunks and the blend tail. */
function colorFragmentTail(program: FXRenderProgram, renderMode: FXRenderMode): string[] {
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
 * What a kind of drawn object - a particle, a VFX mesh, a strip - adds to the shaders of its
 * material: its own declarations, and how it places a vertex.
 */
export interface FXMaterialHost {
  /** Declarations before every other one, by stage: defines, attributes, own uniforms. */
  readonly vertexDeclarations: readonly string[];
  readonly fragmentDeclarations: readonly string[];
  /** The declarations of what the host carries between the stages, by stage. */
  readonly vertexVaryings: readonly string[];
  readonly fragmentVaryings: readonly string[];
  /** Functions the vertex statements below call. */
  readonly vertexFunctions: readonly string[];
  /** Statements before the graph's vertex code: `p_uv` and the particle properties it reads. */
  readonly vertexPrologue: readonly string[];
  /** Statements after it: `fxModelPos`, the vertex in the simulation space, and `fxNormalXform`
   *  with `withNormal`. */
  readonly placement: (withNormal: boolean) => readonly string[];
  /** Statements that project `fxModelPos`: `mvPosition` and `gl_Position`. */
  readonly projection: readonly string[];
  /** The world-space `vec4` a lit material looks its shadow up at. */
  readonly shadowPosition: string;
  /** Uniforms beside the material's slots. */
  readonly uniforms: Readonly<Record<string, IUniform>>;
}

/** How a material is told apart: its `name`, and what its program cache key starts with. */
export interface FXMaterialIdentity {
  readonly name: string;
  readonly cacheKey: string;
}

/** What a material's purpose - color, lit color, depth - adds to the shaders of any host. */
interface FXShaderPass {
  /** Whether three's own view-space normals are kept (see {@link surfaceFrame}). */
  readonly threeNormals: boolean;
  readonly defines: readonly string[];
  /** Varying declarations, by stage: a chunk of three's may already declare the fragment one. */
  readonly vertexVaryings: readonly string[];
  readonly fragmentVaryings: readonly string[];
  readonly vertexPars: readonly string[];
  /** Vertex statements after the projection. */
  readonly vertexTail: readonly string[];
  /** The definitions of the scene depth functions the graph calls. */
  readonly sceneDepth: string;
  readonly fragmentPars: readonly string[];
  /** Fragment statements after the graph's code. */
  readonly fragmentTail: readonly string[];
}

/** Whether the fragment code of `program` reads `p_cameraDistance`, the distance from the camera to
 *  the shaded point. */
function readsCameraDistance({ fragment, outputs }: FXRenderProgram): boolean {
  return [...fragment.helperFunctions, ...fragment.body, ...Object.values(outputs)].some((code) =>
    /\bp_cameraDistance\b/.test(code),
  );
}

/** The shaders of `program`, a program of `render`, drawn on `host` for `pass`. */
function assembleShaders(
  render: FXRenderArtifact,
  program: FXRenderProgram,
  external: FXExternalTextureBindings,
  host: FXMaterialHost,
  pass: FXShaderPass,
): { readonly vertexShader: string; readonly fragmentShader: string } {
  const frame = surfaceFrame(
    program.fragment.surfaceReads,
    pass.threeNormals,
    simulationSpaceGLSL(render),
  );
  const cameraDistance = readsCameraDistance(program);
  const sharedDeclarations = [
    "varying vec2 p_uv;",
    FX_FRAME_UNIFORM_DECLARATIONS,
    ...(cameraDistance ? ["varying float p_cameraDistance;"] : []),
    frame.varyings,
  ];
  const vertexShader = [
    ...pass.defines,
    ...host.vertexDeclarations,
    ...sharedDeclarations,
    ...pass.vertexVaryings,
    ...host.vertexVaryings,
    graphVaryings(program),
    ...program.vertex.uniformDeclarations,
    ...program.vertex.helperFunctions,
    "#include <common>",
    ...pass.vertexPars,
    ...host.vertexFunctions,
    "void main() {",
    ...host.vertexPrologue,
    ...program.vertex.body,
    ...host.placement(frame.normalTransform),
    frame.vertex,
    ...host.projection,
    ...(cameraDistance ? ["p_cameraDistance = length(mvPosition.xyz);"] : []),
    ...pass.vertexTail,
    "}",
  ];
  const fragmentShader = [
    FX_FRAGMENT_MODEL_MATRIX,
    ...pass.defines,
    ...host.fragmentDeclarations,
    ...sharedDeclarations,
    ...pass.fragmentVaryings,
    ...host.fragmentVaryings,
    graphVaryings(program),
    ...program.fragment.uniformDeclarations,
    externalSamplingFunctions(external),
    pass.sceneDepth,
    ...program.fragment.helperFunctions,
    "#include <common>",
    ...pass.fragmentPars,
    "void main() {",
    frame.fragment,
    ...program.fragment.body,
    ...pass.fragmentTail,
    "}",
  ];
  return {
    vertexShader: withOnUseUniforms("vertex", joinedParts(vertexShader)),
    fragmentShader: withOnUseUniforms("fragment", joinedParts(fragmentShader)),
  };
}

function joinedParts(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join("\n");
}

/** The color pass of an unlit render. `opaque_fragment` forces alpha to 1 for an opaque material
 *  (the alpha-hash case, `transparent: false`). */
function unlitPass(render: FXRenderArtifact, renderMode: FXRenderMode): FXShaderPass {
  return {
    threeNormals: false,
    defines: [],
    vertexVaryings: [],
    fragmentVaryings: [],
    vertexPars: ["#include <fog_pars_vertex>"],
    vertexTail: ["#include <fog_vertex>"],
    sceneDepth: cameraDepthFunctions(render),
    fragmentPars: ["#include <alphahash_pars_fragment>", "#include <fog_pars_fragment>"],
    fragmentTail: colorFragmentTail(render.color, renderMode),
  };
}

/**
 * The color pass of a lit render. The graph's `albedo` already carries the shaded color (a lighting
 * node emitted an intrinsic call, defined by {@link lightingFunctions}), so the tail is the unlit
 * one and no stock light chain runs in `main`. The pass supplies what the intrinsics resolve
 * against: three's Lambert light chunks, the view-space `vNormal`/`vViewPosition` and the shadow
 * coordinates. The intrinsics take the surface frame to view space themselves.
 */
function litPass(
  render: FXRenderArtifact,
  renderMode: FXRenderMode,
  host: FXMaterialHost,
): FXShaderPass {
  return {
    threeNormals: true,
    defines: ["#define LAMBERT"],
    vertexVaryings: ["varying vec3 vViewPosition;"],
    fragmentVaryings: [],
    vertexPars: [
      "#include <fog_pars_vertex>",
      "#include <normal_pars_vertex>",
      "#include <shadowmap_pars_vertex>",
    ],
    vertexTail: [
      "vec3 transformed = position;",
      "vViewPosition = - mvPosition.xyz;",
      "#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined( USE_SHADOWMAP ) || defined( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0",
      `  vec4 worldPosition = ${host.shadowPosition};`,
      "#endif",
      "#include <shadowmap_vertex>",
      "#include <fog_vertex>",
    ],
    sceneDepth: cameraDepthFunctions(render),
    fragmentPars: [
      "#include <packing>",
      "#include <alphahash_pars_fragment>",
      "#include <fog_pars_fragment>",
      "#include <bsdfs>",
      "#include <lights_pars_begin>",
      "#include <normal_pars_fragment>",
      "#include <lights_lambert_pars_fragment>",
      "#include <shadowmap_pars_fragment>",
      lightingFunctions(render),
    ],
    fragmentTail: colorFragmentTail(render.color, renderMode),
  };
}

/**
 * The shadow pass: the shadow program's alpha and cutouts, then the depth in three's RGBA packing,
 * the only one its shadow map asks for. `vHighPrecisionZW` carries the clip-space z and w at full
 * precision, as in three's own depth shader. A shade intrinsic left in the program resolves to its
 * stub, the input color unshaded.
 */
function depthPass(render: FXRenderArtifact, program: FXRenderProgram): FXShaderPass {
  return {
    threeNormals: false,
    defines: [],
    vertexVaryings: ["varying vec2 vHighPrecisionZW;"],
    fragmentVaryings: ["varying vec2 vHighPrecisionZW;"],
    vertexPars: [],
    vertexTail: ["vHighPrecisionZW = gl_Position.zw;"],
    sceneDepth: cameraDepthStub(render),
    fragmentPars: ["#include <packing>", lightingStubs(render)],
    fragmentTail: [
      `float fxShadowAlpha = ${program.outputs["alpha"]};`,
      shadowDiscardLines(renderModeOf(render), program.outputs),
      "float fragCoordZ = 0.5 * vHighPrecisionZW[0] / vHighPrecisionZW[1] + 0.5;",
      "gl_FragColor = packDepthToRGBA( fragCoordZ );",
    ],
  };
}

function renderModeOf(render: FXRenderArtifact): FXRenderMode {
  return render.options?.renderMode ?? "blending";
}

/**
 * The color material of `render` on the host `hostOf` gives, lit when it calls a lighting
 * intrinsic: fogged, double-sided, premultiplied normal blending (additive is in-shader), the render
 * mode's transparency and depth flags, and - when the artifact reads it - the camera depth. Tone
 * mapping and the output color space come from three. Clipping planes, logarithmic depth and
 * dithering are not supported.
 */
export function buildColorMaterial(
  render: FXRenderArtifact,
  slots: FXMaterialSlots,
  hostOf: (program: FXRenderProgram) => FXMaterialHost,
  identity: FXMaterialIdentity,
): ShaderMaterial {
  const program = render.color;
  if (!("albedo" in program.outputs)) {
    throw new Error(`${identity.name}: render artifact has no 'albedo' output`);
  }
  const host = hostOf(program);
  const renderMode = renderModeOf(render);
  assertCameraDepthMode(render, renderMode);
  const lit = isLitArtifact(render);
  const pass = lit ? litPass(render, renderMode, host) : unlitPass(render, renderMode);
  const flags = materialFlags(renderMode);
  const material = new ShaderMaterial({
    name: identity.name,
    uniforms: hostUniforms(
      lit ? UniformsUtils.merge([UniformsLib.lights, UniformsLib.fog]) : clonedFogUniforms(),
      slots,
      host,
    ),
    ...assembleShaders(render, program, slots.external, host, pass),
    ...(lit ? { lights: true } : {}),
    fog: true,
    ...flags,
    depthTest: true,
    blending: NormalBlending,
    side: DoubleSide,
    forceSinglePass: true,
    premultipliedAlpha: true,
  });
  /* Three's `alphaHash` chunk calls dFdx and dFdy, which a WebGL1 context has only by extension. */
  material.extensions.derivatives = flags.alphaHash;
  const cacheKey = `${identity.cacheKey}_${programCacheKey(render, program, slots.external)}`;
  material.customProgramCacheKey = (): string => cacheKey;
  if (render.sceneDepth) {
    bindCameraDepth(material);
  }
  return material;
}

/** ShaderMaterial does not merge three's fog uniforms by itself, unlike the built-in materials. */
function clonedFogUniforms(): Record<string, IUniform> {
  return UniformsUtils.clone(UniformsLib.fog) as Record<string, IUniform>;
}

/** `uniforms` with the instance's live slots and the host's own, both by reference. */
function hostUniforms(
  uniforms: Record<string, IUniform>,
  slots: FXMaterialSlots,
  host: FXMaterialHost,
): Record<string, IUniform> {
  bindUniforms(uniforms, slots);
  return Object.assign(uniforms, host.uniforms);
}

/**
 * The shadow caster of `render` on the host `hostOf` gives, a `customDepthMaterial` whose silhouette
 * follows the authored shape and cutout. A stock `MeshDepthMaterial` would ignore them and collapse
 * every instanced particle onto one vertex. Double-sided, so a billboard or an open mesh casts from
 * both faces.
 *
 * No light uniforms (`lights: true`): in the shadow pass three would bind the shadow map being
 * drawn to a sampler, a feedback loop the driver answers by dropping the draw. Fog, logarithmic
 * depth and clipping planes are not supported.
 *
 * @throws When `render` has no shadow program, or it has no `alpha` output.
 */
export function buildDepthMaterial(
  render: FXRenderArtifact,
  slots: FXMaterialSlots,
  hostOf: (program: FXRenderProgram) => FXMaterialHost,
  identity: FXMaterialIdentity,
): ShaderMaterial {
  const program = shadowProgram(render, identity.name);
  const host = hostOf(program);
  const material = new ShaderMaterial({
    name: identity.name,
    uniforms: hostUniforms({}, slots, host),
    ...assembleShaders(render, program, slots.external, host, depthPass(render, program)),
    depthTest: true,
    depthWrite: true,
    side: DoubleSide,
  });
  const cacheKey = `${identity.cacheKey}_${programCacheKey(render, program, slots.external)}`;
  material.customProgramCacheKey = (): string => cacheKey;
  return material;
}

/** The shadow program of `render`; a failure is reported as `context`'s. */
function shadowProgram(render: FXRenderArtifact, context: string): FXRenderProgram {
  const program = render.shadow;
  if (program === undefined) {
    throw new Error(`${context}: render artifact has no shadow program`);
  }
  if (!("alpha" in program.outputs)) {
    throw new Error(`${context}: shadow program has no 'alpha' output`);
  }
  return program;
}
