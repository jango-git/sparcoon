import { Matrix3, Matrix4, Vector3 } from "three";

import type { FXEmitterTransform, FXSimulationSpace } from "../artifact/FXArtifact.js";
import { FX_IDENTITY_MATRIX } from "../miscellaneous/math.js";

/** @internal The space an artifact's particle data is in: its own, `"world"` when it names none. */
export function simulationSpaceOf(artifact: {
  readonly simulationSpace?: FXSimulationSpace;
}): FXSimulationSpace {
  return artifact.simulationSpace ?? "world";
}

/** @internal The emitter's pose and motion in the world, as its tick samples them. */
export interface FXWorldPose {
  readonly worldMatrix: readonly number[];
  readonly velocity: readonly number[];
  readonly angularVelocity: readonly number[];
}

/**
 * @internal What a sorted emitter sorts its particles from: the camera in the simulation space,
 * and the metric (column-major mat3) the squared distance there is measured by to equal the one in
 * the world - `undefined` where the two spaces agree.
 */
export interface FXSortEye {
  readonly position: Vector3;
  readonly metric: readonly number[] | undefined;
}

/** A mutable {@link FXEmitterTransform}, refilled in place. */
interface FXPoseSlot {
  worldMatrix: readonly number[];
  velocity: readonly number[];
  angularVelocity: readonly number[];
  readonly simulationMatrix: readonly number[];
}

/**
 * @internal An emitter's simulation space as of its latest tick, and the conversions between it
 * and the world: of the poses handed to its kernels, of the motion its materials draw with, of the
 * events it reports and of the camera it sorts from. In world space each one leaves its value as it
 * is.
 */
export class FXSimulationFrame {
  /** The simulation space into the world, column-major: the identity in world space. */
  public readonly simulationMatrix: readonly number[];
  /**
   * The tick's own pose in the simulation space, refilled by every {@link beginTick}: one object
   * for the emitter's whole life, so a holder keeps it.
   */
  public readonly tickPose: FXEmitterTransform;

  private readonly simulation = new Matrix4();
  private readonly inverse = new Matrix4();
  private readonly pose = new Matrix4();
  private readonly linear = new Matrix3();
  /** The transpose of the emitter's rotation alone, its columns normalized: an angular velocity
   *  turns with the emitter but does not scale with it. */
  private readonly rotation = new Matrix3();
  private readonly vector = new Vector3();
  private readonly tick: FXPoseSlot;
  private readonly elsewhere: FXPoseSlot;
  private readonly eye: { readonly position: Vector3; readonly metric: number[] | undefined };

  constructor(public readonly space: FXSimulationSpace) {
    const emitter = space === "emitter";
    this.simulationMatrix = emitter ? [...FX_IDENTITY_MATRIX] : FX_IDENTITY_MATRIX;
    const slot = (): FXPoseSlot => ({
      worldMatrix: emitter ? [...FX_IDENTITY_MATRIX] : FX_IDENTITY_MATRIX,
      velocity: [0, 0, 0],
      angularVelocity: [0, 0, 0],
      simulationMatrix: this.simulationMatrix,
    });
    this.tick = slot();
    this.elsewhere = slot();
    this.tickPose = this.tick;
    this.eye = {
      position: new Vector3(),
      metric: emitter ? new Array<number>(9).fill(0) : undefined,
    };
  }

  /** Takes `world`, the tick's pose, as the frame's, and returns it in the simulation space. */
  public beginTick(world: FXWorldPose): FXEmitterTransform {
    if (this.space === "emitter") {
      this.takeFrame(world.worldMatrix);
    }
    this.convert(world, this.tick);
    return this.tickPose;
  }

  /** `world`, a pose a birth comes from, in the simulation space - valid until the next call. */
  public poseOf(world: FXWorldPose): FXEmitterTransform {
    this.convert(world, this.elsewhere);
    return this.elsewhere;
  }

  /** Turns the simulation-space point `point` into the world, in place. */
  public pointToWorld(point: number[]): void {
    this.toWorld(point, 1);
  }

  /** Turns the simulation-space direction `direction` into the world, in place. */
  public directionToWorld(direction: number[]): void {
    this.toWorld(direction, 0);
  }

  /** The camera at the world-space `position` as the emitter sorts from it; one object reused. */
  public sortEye(position: Vector3): FXSortEye {
    const { eye } = this;
    eye.position.copy(position);
    if (eye.metric === undefined) {
      return eye;
    }
    eye.position.applyMatrix4(this.inverse);
    const elements = this.simulation.elements;
    for (let row = 0; row < 3; row += 1) {
      for (let column = 0; column < 3; column += 1) {
        let sum = 0;
        for (let axis = 0; axis < 3; axis += 1) {
          sum += elements[row * 4 + axis] * elements[column * 4 + axis];
        }
        eye.metric[column * 3 + row] = sum;
      }
    }
    return eye;
  }

  private takeFrame(worldMatrix: readonly number[]): void {
    this.simulation.fromArray(worldMatrix);
    this.inverse.copy(this.simulation).invert();
    const elements = this.simulation.elements;
    const simulationMatrix = this.simulationMatrix as number[];
    for (let i = 0; i < 16; i += 1) {
      simulationMatrix[i] = elements[i];
    }
    this.linear.setFromMatrix4(this.inverse);
    const rotation = this.rotation.elements;
    for (let column = 0; column < 3; column += 1) {
      const x = elements[column * 4];
      const y = elements[column * 4 + 1];
      const z = elements[column * 4 + 2];
      const length = Math.hypot(x, y, z) || 1;
      rotation[column * 3] = x / length;
      rotation[column * 3 + 1] = y / length;
      rotation[column * 3 + 2] = z / length;
    }
    this.rotation.transpose();
  }

  private convert(world: FXWorldPose, out: FXPoseSlot): void {
    if (this.space === "world") {
      out.worldMatrix = world.worldMatrix;
      out.velocity = world.velocity;
      out.angularVelocity = world.angularVelocity;
      return;
    }
    this.pose.fromArray(world.worldMatrix).premultiply(this.inverse);
    const worldMatrix = out.worldMatrix as number[];
    for (let i = 0; i < 16; i += 1) {
      worldMatrix[i] = this.pose.elements[i];
    }
    this.vector
      .fromArray(world.velocity)
      .applyMatrix3(this.linear)
      .toArray(out.velocity as number[]);
    this.vector
      .fromArray(world.angularVelocity)
      .applyMatrix3(this.rotation)
      .toArray(out.angularVelocity as number[]);
  }

  private toWorld(vector: number[], w: 0 | 1): void {
    if (this.space === "world") {
      return;
    }
    const [x, y, z] = vector;
    const matrix = this.simulation.elements;
    vector[0] = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12] * w;
    vector[1] = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13] * w;
    vector[2] = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14] * w;
  }
}
