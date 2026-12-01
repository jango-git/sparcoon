/**
 * Velocity and angular velocity per second from an object's world pose and the frame time. Shared
 * by FXEmitter and the VFX meshes of FXEffect. Three-free, so it unit-tests as plain arithmetic.
 */

export type FXObjectVec3 = readonly [number, number, number];
/** A rotation quaternion in `[x, y, z, w]` order (three's component order). */
export type FXObjectQuat = readonly [number, number, number, number];

/** An object's world-space pose at one instant: position + rotation: scale is not tracked. */
export interface FXObjectPose {
  readonly position: FXObjectVec3;
  readonly quaternion: FXObjectQuat;
}

/** World-space linear + angular velocity, both already per-second. */
export interface FXObjectMotion {
  readonly velocity: FXObjectVec3;
  readonly angularVelocity: FXObjectVec3;
}

/** Below this rotation angle (radians) the axis is numerically undefined - report no spin. */
const MIN_ANGLE = 1e-6;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Tracks one object's pose across ticks to derive its world velocity/angular velocity. The
 * first `sample()` call (and the one right after `reset()`) has no prior pose to diff against,
 * so it reports zero motion and just records the baseline - a restarted effect never reports a
 * teleport spike from wherever the object was last posed.
 */
export class FXObjectMotionTracker {
  /** The pose of the last sample: its position, then its quaternion. */
  private readonly previous = new Float64Array(7);
  private hasPrevious = false;
  /** The one motion every sample returns, refilled in place. */
  private readonly velocity: [number, number, number] = [0, 0, 0];
  private readonly angularVelocity: [number, number, number] = [0, 0, 0];
  private readonly motion: FXObjectMotion = {
    velocity: this.velocity,
    angularVelocity: this.angularVelocity,
  };

  /**
   * The motion arriving at `pose` over the last `deltaTime` seconds; `deltaTime <= 0` (paused)
   * reports zero. `pose` is copied, and the motion returned is valid until the next call.
   */
  public sample(pose: FXObjectPose, deltaTime: number): FXObjectMotion {
    const { previous, velocity, angularVelocity } = this;
    const { position, quaternion } = pose;
    velocity.fill(0);
    angularVelocity.fill(0);
    if (this.hasPrevious && deltaTime > 0) {
      for (let axis = 0; axis < 3; axis += 1) {
        velocity[axis] = (position[axis] - previous[axis]) / deltaTime;
      }
      this.spinFrom(quaternion, deltaTime);
    }
    /* Always the latest pose, on a paused or first call too, so a paused frame's teleport is not
       mistaken for a spike on the next real tick. */
    previous[0] = position[0];
    previous[1] = position[1];
    previous[2] = position[2];
    previous[3] = quaternion[0];
    previous[4] = quaternion[1];
    previous[5] = quaternion[2];
    previous[6] = quaternion[3];
    this.hasPrevious = true;
    return this.motion;
  }

  /** Drops the stored baseline, so the next `sample()` reports zero motion instead of a restart spike. */
  public reset(): void {
    this.hasPrevious = false;
  }

  /**
   * Writes the world-space angular velocity (axis * rad/s) of the rotation from the previous
   * quaternion to `current`. Composed in world order (`current * previous^-1`: undo the previous,
   * then apply the current), so it reads in world axes like the linear velocity. The previous
   * quaternion is a unit one (`Matrix4.decompose` always yields one), so its conjugate inverts it.
   */
  private spinFrom(current: FXObjectQuat, deltaTime: number): void {
    const { previous } = this;
    const [ax, ay, az, aw] = current;
    const bx = -previous[3];
    const by = -previous[4];
    const bz = -previous[5];
    const bw = previous[6];
    const x = aw * bx + ax * bw + ay * bz - az * by;
    const y = aw * by - ax * bz + ay * bw + az * bx;
    const z = aw * bz + ax * by - ay * bx + az * bw;
    const w = aw * bw - ax * bx - ay * by - az * bz;
    /* `q` and `-q` are one rotation: without the flip a small one could read as the long way
       around (w < 0), an angle near 2*pi instead of near 0. */
    const sign = w < 0 ? -1 : 1;
    const angle = 2 * Math.acos(clamp(w * sign, -1, 1));
    const axisLength = Math.hypot(x, y, z);
    if (angle < MIN_ANGLE || axisLength < MIN_ANGLE) {
      return;
    }
    const rate = (angle / deltaTime / axisLength) * sign;
    this.angularVelocity[0] = x * rate;
    this.angularVelocity[1] = y * rate;
    this.angularVelocity[2] = z * rate;
  }
}
