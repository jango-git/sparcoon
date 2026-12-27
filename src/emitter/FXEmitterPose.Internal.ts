import type { Object3D } from "three";

import { FX_IDENTITY_MATRIX } from "../miscellaneous/math.js";
import type { FXWorld } from "../world/FXWorld.js";
import { FXObjectMotionTracker } from "./FXObjectMotion.Internal.js";
import { sampleMotionAsPosed } from "./FXObjectMotionSample.Internal.js";
import type { FXWorldPose } from "./FXSimulationFrame.Internal.js";

/**
 * @internal Where an emitter is in the world and how it moves: the `matrixWorld` of `object`, the
 * emitter, as one column-major snapshot its kernels take, with the velocity and
 * angular velocity measured from tick to tick. An emitter asleep reads none of it, and the first
 * read after a sleep takes the pose of the previous frame as the motion baseline (see
 * {@link read}).
 */
export class FXEmitterPose {
  /** The pose last read and the motion of the latest tick, refilled in place. */
  public readonly latest: FXWorldPose;

  private readonly worldMatrix = [...FX_IDENTITY_MATRIX];
  private readonly velocity = [0, 0, 0];
  private readonly angularVelocity = [0, 0, 0];
  private readonly tracker = new FXObjectMotionTracker();
  /** Whether a world tick went by unread since the last read. */
  private slept = false;

  constructor(
    private readonly object: Object3D,
    private readonly world: FXWorld,
  ) {
    this.latest = {
      worldMatrix: this.worldMatrix,
      velocity: this.velocity,
      angularVelocity: this.angularVelocity,
    };
  }

  /** The pose now, with the motion of the latest tick: {@link latest}. */
  public now(): FXWorldPose {
    this.read();
    return this.latest;
  }

  /**
   * The pose of a tick `deltaTime` seconds after the one before, with the motion over it:
   * {@link latest}. Once a tick, as each call measures against the one before.
   */
  public tick(deltaTime: number): FXWorldPose {
    this.read();
    const motion = sampleMotionAsPosed(this.tracker, this.object, deltaTime);
    for (let axis = 0; axis < 3; axis += 1) {
      this.velocity[axis] = motion.velocity[axis];
      this.angularVelocity[axis] = motion.angularVelocity[axis];
    }
    return this.latest;
  }

  /** A world tick the emitter sleeps through: nothing is read. */
  public sleep(): void {
    this.slept = true;
  }

  /** Drops the motion baseline: the next tick's motion is zero, wherever the emitter is then. */
  public forgetMotion(): void {
    this.tracker.reset();
    this.slept = false;
  }

  /**
   * Brings `matrixWorld` up to date and copies it. The first read after a sleep takes the pose of
   * the previous frame as the motion baseline: while the world hands out its events every object
   * has ticked, so that is the pose now; before, it is the pose `matrixWorld` still holds, which is
   * the one three rendered the last frame at when it updates the scene's matrices itself.
   */
  private read(): void {
    if (this.slept) {
      this.slept = false;
      if (this.world.handingOutEvents) {
        this.updateMatrix();
        sampleMotionAsPosed(this.tracker, this.object, 0);
      } else {
        sampleMotionAsPosed(this.tracker, this.object, 0);
        this.updateMatrix();
      }
    } else {
      this.updateMatrix();
    }
    const elements = this.object.matrixWorld.elements;
    for (let index = 0; index < 16; index += 1) {
      this.worldMatrix[index] = elements[index];
    }
  }

  /** Brings `matrixWorld` and those of the parents up to date, unless its owner writes it itself
   *  (`matrixWorldAutoUpdate` off). */
  private updateMatrix(): void {
    if (this.object.matrixWorldAutoUpdate) {
      this.object.updateWorldMatrix(true, false);
    }
  }
}
