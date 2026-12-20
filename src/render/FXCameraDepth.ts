import type { Camera, Texture, Vector2 } from "three";

/** @internal A camera's depth texture, and the region of it the view fills when not all of it. */
export interface FXCameraDepthSource {
  readonly texture: Texture;
  readonly region: Vector2 | undefined;
}

// By camera, not by world or effect: the same effect is drawn by every camera that sees it, each
// against its own view of the scene.
const cameraDepths = new WeakMap<Camera, FXCameraDepthSource>();

/**
 * Gives `camera` the depth of the opaque scene it sees, which a graph's Depth Fade (soft particles,
 * an intersection glow) fades against and a GPU-simulated Depth Sample collides with; `undefined`
 * or `null` (a render target's empty `depthTexture`) takes it away. A camera without one draws
 * those graphs hard - the fade is 1 - and its simulations find no surface, so leave it unset where
 * depth is unsupported or not wanted.
 *
 * `depth` holds the window depth in its red channel - a `DepthTexture`, or a resolved copy of one -
 * at any resolution. The camera's whole view fills it, or with `region` the `region.x` x `region.y`
 * texels at its bottom left corner, for a depth drawn through a viewport smaller than its texture.
 * `region` is read at every use, so changing it in place takes effect without another call. The
 * camera may draw through any viewport, a part of the canvas or target included. The host renders
 * the depth (a depth pre-pass, or a copy of the depth buffer after the opaque pass) and keeps it
 * current, e.g. across a resize; effects never need rebinding. A camera drawing into the target
 * that owns `depth` - its own pre-pass - draws those graphs hard too, since sampling the depth
 * being written is a feedback loop.
 *
 * A simulation reads the depth of the frame drawn before its tick, with the camera as it stood
 * after the tick before - so move the camera before `FXWorld.update`, not between it and the
 * render, and change `region` only when the depth is drawn at the new size.
 *
 * Not supported: a logarithmic or reversed depth buffer, and one camera drawing two different views
 * in a frame (give each view its own camera).
 * @throws When `depth` is a shadow-comparison texture (`compareFunction` set), which a plain
 * sampler cannot read.
 */
export function fxSetCameraDepth(
  camera: Camera,
  depth: Texture | null | undefined,
  region?: Vector2,
): void {
  if (depth === undefined || depth === null) {
    cameraDepths.delete(camera);
    return;
  }
  const { compareFunction } = depth as { compareFunction?: unknown };
  if (compareFunction !== undefined && compareFunction !== null) {
    throw new Error(
      "fxSetCameraDepth: the depth texture has a compareFunction (a shadow-map texture), " +
        "which a plain sampler cannot read - leave it unset",
    );
  }
  cameraDepths.set(camera, { texture: depth, region });
}

/** @internal The depth `camera` was given, if any. */
export function cameraDepthOf(camera: Camera): FXCameraDepthSource | undefined {
  return cameraDepths.get(camera);
}
