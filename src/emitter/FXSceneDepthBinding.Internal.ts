import type { WebGLRenderer } from "three";
import { Vector4 } from "three";

import {
  FX_TRANSFORM_FEEDBACK_INVERSE_VIEW_PROJECTION_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_FRAME_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_UNIFORM,
  FX_TRANSFORM_FEEDBACK_VIEW_PROJECTION_UNIFORM,
} from "../behaviorTransformFeedbackLayout.js";
import { cameraDepthRegion, readableCameraDepth } from "../render/FXCameraDepth.Internal.js";
import { webglTextureOf } from "../render/FXDataTexture.Internal.js";
import type { FXCameraView } from "./FXCameraView.Internal.js";
import type { FXProgramUniform, FXProgramUniforms } from "./FXProgramUniforms.Internal.js";

/**
 * @internal The scene depth a kernel program reads, bound each pass: the depth of the camera
 * `view` last captured, with the matrices of that capture. Without a readable depth - none given,
 * not drawn into yet, or owned by the target being drawn into - the program reads that there is
 * none.
 */
export class FXSceneDepthBinding {
  // The depth's region, as `cameraDepthRegion` gives it, refilled in place.
  private readonly region = new Vector4();
  private readonly depthFrame: number[] = [0, 0, 0, 0];

  private constructor(
    private readonly texture: FXProgramUniform,
    private readonly viewProjection: FXProgramUniform | undefined,
    private readonly inverseViewProjection: FXProgramUniform | undefined,
    private readonly frame: FXProgramUniform | undefined,
    private readonly view: FXCameraView,
  ) {}

  /** The binding for a program of `uniforms`, or `undefined` when it samples no depth (compiled
   *  away). */
  public static of(
    uniforms: FXProgramUniforms,
    view: FXCameraView,
  ): FXSceneDepthBinding | undefined {
    const texture = uniforms.get(FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_UNIFORM);
    return texture === undefined
      ? undefined
      : new FXSceneDepthBinding(
          texture,
          uniforms.get(FX_TRANSFORM_FEEDBACK_VIEW_PROJECTION_UNIFORM),
          uniforms.get(FX_TRANSFORM_FEEDBACK_INVERSE_VIEW_PROJECTION_UNIFORM),
          uniforms.get(FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_FRAME_UNIFORM),
          view,
        );
  }

  /** Sets the depth uniforms for a pass of the program in use, the texture on `unit`. */
  public bind(renderer: WebGLRenderer, unit: number): void {
    const gl = renderer.getContext();
    const camera = this.view.camera;
    const depth = camera === undefined ? undefined : readableCameraDepth(renderer, camera);
    const texture = depth === undefined ? undefined : webglTextureOf(renderer, depth.texture);
    // Through three's state, so its texture cache stays true to the context. Without a depth the
    // unit gets three's empty texture, and the all-zero frame tells the program there is none.
    renderer.state.activeTexture(gl.TEXTURE0 + unit);
    renderer.state.bindTexture(gl.TEXTURE_2D, texture ?? null);
    this.texture.set(unit);
    const frame = this.depthFrame;
    if (depth === undefined || texture === undefined) {
      frame.fill(0);
      this.frame?.set(frame);
      return;
    }
    this.frame?.set(cameraDepthRegion(depth, this.region).toArray(frame));
    this.viewProjection?.set(this.view.viewProjection.elements);
    this.inverseViewProjection?.set(this.view.inverseViewProjection.elements);
  }
}
