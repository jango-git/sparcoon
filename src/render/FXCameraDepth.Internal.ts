import type { Camera, IUniform, Scene, ShaderMaterial, Texture, WebGLRenderer } from "three";
import { Vector4 } from "three";

import type { FXRenderArtifact } from "../artifact/FXArtifact.js";
import type { FXCameraDepthSource } from "./FXCameraDepth.js";
import { cameraDepthOf } from "./FXCameraDepth.js";
import type { FXRenderMode } from "./FXMaterialOptions.js";

/** The function a Depth Fade node calls - part of the `fx` cross-repo ABI, like the lighting
 *  intrinsics: the compiler emits the call, the runtime defines it. */
const DEPTH_FADE = "fxDepthFade";

const UNIFORMS = {
  texture: "fxCameraDepth",
  // The projection's z and w rows' depth terms, (P[2][2], P[3][2], P[2][3], P[3][3]).
  projection: "fxCameraDepthProjection",
  // The viewport being drawn, in drawing-buffer pixels, and the share of the depth texture the view
  // fills: (x, y, shareX / width, shareY / height), all zero when the camera has no depth.
  viewport: "fxCameraDepthViewport",
} as const;

// A window depth back to the distance along the view axis, for any projection: with
// clip = P * view, ndc = (P22 z + P32) / (P23 z + P33), so z = (P32 - ndc P33) / (ndc P23 - P22) -
// one expression for perspective, orthographic and off-axis alike, and no near/far needed.
const DEPTH_FADE_DEFINITION = [
  // highp: the default lowp, which mobile GPUs honor, is too coarse for depth near 1.
  `uniform highp sampler2D ${UNIFORMS.texture};`,
  `uniform vec4 ${UNIFORMS.projection};`,
  `uniform vec4 ${UNIFORMS.viewport};`,
  "float fxCameraDepthDistance(float windowDepth) {",
  "  float ndc = windowDepth * 2.0 - 1.0;",
  `  vec4 p = ${UNIFORMS.projection};`,
  "  return (ndc * p.w - p.y) / (ndc * p.z - p.x);",
  "}",
  `float ${DEPTH_FADE}(float fadeDistance) {`,
  `  if (${UNIFORMS.viewport}.z == 0.0) {`,
  "    return 1.0;",
  "  }",
  `  vec2 uv = (gl_FragCoord.xy - ${UNIFORMS.viewport}.xy) * ${UNIFORMS.viewport}.zw;`,
  `  float scene = fxCameraDepthDistance(texture2D(${UNIFORMS.texture}, uv).r);`,
  "  float gap = scene - fxCameraDepthDistance(gl_FragCoord.z);",
  "  return clamp(gap / max(fadeDistance, 1e-4), 0.0, 1.0);",
  "}",
].join("\n");

// The shadow-caster twin: a light's shadow camera has no view of the scene to fade against, and
// the fade only shapes the cutout there, so it is the camera-without-depth case - no fade at all.
const DEPTH_FADE_STUB = `float ${DEPTH_FADE}(float fadeDistance) { return 1.0; }`;

/** The color fragment stage's definition of `fxDepthFade`, when the artifact reads the scene
 *  depth; placed with the other runtime-defined functions, before the graph's helpers. */
export function cameraDepthFunctions(render: FXRenderArtifact): string {
  return render.sceneDepth ? DEPTH_FADE_DEFINITION : "";
}

/** {@link cameraDepthFunctions} for a shadow-caster (depth) material: the fade-free stub. */
export function cameraDepthStub(render: FXRenderArtifact): string {
  return render.sceneDepth ? DEPTH_FADE_STUB : "";
}

/**
 * Throws when a graph reading the scene depth would also write depth: drawn into the scene's
 * depth, it would then fade against itself.
 */
export function assertCameraDepthMode(render: FXRenderArtifact, renderMode: FXRenderMode): void {
  if (render.sceneDepth && renderMode !== "blending") {
    throw new Error(
      `a graph with Depth Fade must render in "blending" mode, not "${renderMode}": ` +
        "a depth-writing material would read its own depth",
    );
  }
}

/**
 * The depth `camera` was given, unless the renderer draws into the target that owns it - that
 * depth's own pre-pass, where reading it is a feedback loop.
 */
export function readableCameraDepth(
  renderer: WebGLRenderer,
  camera: Camera,
): FXCameraDepthSource | undefined {
  const depth = cameraDepthOf(camera);
  return depth === undefined || renderer.getRenderTarget()?.depthTexture === depth.texture
    ? undefined
    : depth;
}

/**
 * The part of `depth` the view fills - its region, or the whole texture without one - as
 * (1 / width, 1 / height, width / texture width, height / texture height): the size of a texel in
 * view coordinates and the share of the texture the view covers.
 */
export function cameraDepthRegion(depth: FXCameraDepthSource, out: Vector4): Vector4 {
  const { width, height } = depth.texture.image as { width: number; height: number };
  const regionWidth = depth.region?.x ?? width;
  const regionHeight = depth.region?.y ?? height;
  return out.set(1 / regionWidth, 1 / regionHeight, regionWidth / width, regionHeight / height);
}

// Three calls `Material.onBeforeRender` before every draw (three r157 included); `@types/three`
// 0.157 just leaves it out.
type FXMaterialDrawHook = (renderer: WebGLRenderer, scene: Scene, camera: Camera) => void;

/**
 * Wires the camera depth into `material`, resolved per draw from the camera drawing it - the same
 * material is drawn by every camera that sees it. A camera without depth, or one drawing into the
 * target that owns its depth (that depth's own pre-pass), gets no fade. The depth's region maps
 * onto the viewport being drawn, the one `gl_FragCoord` counts from. Three re-uploads a material's
 * uniforms in every render call and whenever the camera changes, each view of an `ArrayCamera`
 * included, so a per-draw write is all it takes.
 */
export function bindCameraDepth(material: ShaderMaterial): void {
  const texture: IUniform<Texture | null> = { value: null };
  const projection: IUniform<Vector4> = { value: new Vector4() };
  const viewport: IUniform<Vector4> = { value: new Vector4() };
  const region = new Vector4();
  material.uniforms[UNIFORMS.texture] = texture;
  material.uniforms[UNIFORMS.projection] = projection;
  material.uniforms[UNIFORMS.viewport] = viewport;
  const hook: FXMaterialDrawHook = (renderer, scene, camera) => {
    const depth = readableCameraDepth(renderer, camera);
    if (depth === undefined) {
      texture.value = null;
      viewport.value.set(0, 0, 0, 0);
      return;
    }
    const share = cameraDepthRegion(depth, region);
    const drawn = renderer.getCurrentViewport(viewport.value);
    drawn.set(drawn.x, drawn.y, share.z / drawn.z, share.w / drawn.w);
    const elements = camera.projectionMatrix.elements;
    projection.value.set(elements[10], elements[14], elements[11], elements[15]);
    texture.value = depth.texture;
  };
  (material as ShaderMaterial & { onBeforeRender: FXMaterialDrawHook }).onBeforeRender = hook;
}
