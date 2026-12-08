import type { Object3D } from "three";
import { Quaternion, Vector3 } from "three";

import type { FXObjectMotion, FXObjectMotionTracker } from "./FXObjectMotion.Internal.js";

/** One sample's decomposition and the pose handed to the tracker, read back before the sample
 *  returns. */
const position = new Vector3();
const quaternion = new Quaternion();
const scale = new Vector3();
const pose: { position: [number, number, number]; quaternion: [number, number, number, number] } = {
  position: [0, 0, 0],
  quaternion: [0, 0, 0, 1],
};

/**
 * @internal `object`'s world-space motion over the last `deltaTime` seconds, by `tracker`: its
 * world matrix brought up to date (its parents' included) and decomposed into the pose the
 * tracker diffs against the previous one. The motion is valid until the tracker's next sample.
 */
export function sampleObjectMotion(
  tracker: FXObjectMotionTracker,
  object: Object3D,
  deltaTime: number,
): FXObjectMotion {
  object.updateWorldMatrix(true, false);
  return sampleMotionAsPosed(tracker, object, deltaTime);
}

/**
 * @internal {@link sampleObjectMotion} from `object`'s world matrix as it stands, not brought up to
 * date first.
 */
export function sampleMotionAsPosed(
  tracker: FXObjectMotionTracker,
  object: Object3D,
  deltaTime: number,
): FXObjectMotion {
  object.matrixWorld.decompose(position, quaternion, scale);
  position.toArray(pose.position);
  quaternion.toArray(pose.quaternion);
  return tracker.sample(pose, deltaTime);
}
