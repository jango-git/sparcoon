import { Matrix3, Matrix4, Vector3 } from "three";

import type { FXEmitterTransform, FXSimulationSpace } from "../artifact/FXArtifact.js";
import { FX_IDENTITY_MATRIX, FX_ZERO_MATRIX } from "../miscellaneous/math.js";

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
  readonly simulationMotion: readonly number[];
}

/**
 * @internal An emitter's simulation space as of its latest tick, and the conversions between it
 * and the world: of the poses handed to its kernels, of the motion its materials draw with, of the
 * events it reports and of the camera it sorts from. In world space each one leaves its value as it
 * is.
 *
 * A velocity changes space with the space's own motion: what moves through the world at the
 * velocity of the emitter's frame at that point is at rest in the frame. So the emitter's own pose
 * has no velocity in its space, and a velocity leaving it gains the frame's at its point.
 */
export class FXSimulationFrame {
  /** The simulation space into the world, column-major: the identity in world space. */
  public readonly simulationMatrix: readonly number[];
  /**
   * How the simulation space moves through the world, in its own axes, column-major: the velocity
   * of its point `p` is `simulationMotion * (p, 1)`. Zero in world space.
   */
  public readonly simulationMotion: readonly number[];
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
  /** The world-space angular velocity of the frame. */
  private readonly spin = new Vector3();
  private readonly tick: FXPoseSlot;
  private readonly elsewhere: FXPoseSlot;
  private readonly eye: { readonly position: Vector3; readonly metric: number[] | undefined };

  constructor(public readonly space: FXSimulationSpace) {
    const emitter = space === "emitter";
    this.simulationMatrix = emitter ? [...FX_IDENTITY_MATRIX] : FX_IDENTITY_MATRIX;
    this.simulationMotion = emitter ? [...FX_ZERO_MATRIX] : FX_ZERO_MATRIX;
    const slot = (): FXPoseSlot => ({
      worldMatrix: emitter ? [...FX_IDENTITY_MATRIX] : FX_IDENTITY_MATRIX,
      velocity: [0, 0, 0],
      angularVelocity: [0, 0, 0],
      simulationMatrix: this.simulationMatrix,
      simulationMotion: this.simulationMotion,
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
      this.takeFrame(world);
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

  /** Turns `velocity`, measured in the simulation space at its point `point`, into the velocity
   *  in the world, in place. */
  public velocityToWorld(velocity: number[], point: readonly number[]): void {
    if (this.space === "world") {
      return;
    }
    const motion = this.simulationMotion;
    const [x, y, z] = point;
    velocity[0] += motion[0] * x + motion[4] * y + motion[8] * z + motion[12];
    velocity[1] += motion[1] * x + motion[5] * y + motion[9] * z + motion[13];
    velocity[2] += motion[2] * x + motion[6] * y + motion[10] * z + motion[14];
    this.toWorld(velocity, 0);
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

  private takeFrame(world: FXWorldPose): void {
    this.simulation.fromArray(world.worldMatrix);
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
    this.takeMotion(world);
  }

  /**
   * Writes the frame's motion: a point `p` of it is at `L * p` from its origin in the world, where
   * it moves at the frame's velocity plus its angular velocity crossed with that, and the inverse
   * of `L` brings the sum into the frame's axes.
   */
  private takeMotion(world: FXWorldPose): void {
    const frame = this.simulation.elements;
    const motion = this.simulationMotion as number[];
    const { vector } = this;
    this.spin.fromArray(world.angularVelocity);
    for (let column = 0; column < 3; column += 1) {
      vector
        .set(frame[column * 4], frame[column * 4 + 1], frame[column * 4 + 2])
        .cross(this.spin)
        .negate()
        .applyMatrix3(this.linear)
        .toArray(motion, column * 4);
    }
    vector.fromArray(world.velocity).applyMatrix3(this.linear).toArray(motion, 12);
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
    /* Against the frame: the pose's velocity less the frame's where the pose is. */
    const motion = this.simulationMotion;
    const x = worldMatrix[12];
    const y = worldMatrix[13];
    const z = worldMatrix[14];
    const velocity = out.velocity as number[];
    this.vector.fromArray(world.velocity).applyMatrix3(this.linear).toArray(velocity);
    velocity[0] -= motion[0] * x + motion[4] * y + motion[8] * z + motion[12];
    velocity[1] -= motion[1] * x + motion[5] * y + motion[9] * z + motion[13];
    velocity[2] -= motion[2] * x + motion[6] * y + motion[10] * z + motion[14];
    this.vector
      .fromArray(world.angularVelocity)
      .sub(this.spin)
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
