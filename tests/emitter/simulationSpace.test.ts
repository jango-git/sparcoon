import { Matrix4, Quaternion, Vector3 } from "three";
import { afterEach, describe, expect, it } from "vitest";

import type {
  FXBehaviorArtifact,
  FXEmitterTransform,
  FXRenderArtifact,
} from "../../src/artifact/FXArtifact";
import { FX_CORE_POSITION } from "../../src/coreLayout";
import { FXEmitter } from "../../src/emitter/FXEmitter";
import type { FXParticleEvent } from "../../src/emitter/FXEmitter.Internal";
import { FXSimulationFrame } from "../../src/emitter/FXSimulationFrame.Internal";
import { FXArtifactMaterial } from "../../src/render/FXArtifactMaterial";
import { FXWorld } from "../../src/world/FXWorld";
import { layoutOf, placingBehavior, unlitArtifact, VEC3_VARYING } from "../helpers/artifacts";
import { landBirths, particlesOf } from "../helpers/internals";

const worlds: FXWorld[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) {
    world.dispose();
  }
});

function emitterIn(
  space: "world" | "emitter",
  poses: FXEmitterTransform[] = [],
): { emitter: FXEmitter; births: FXParticleEvent[] } {
  const world = new FXWorld();
  worlds.push(world);
  const behavior: FXBehaviorArtifact = { ...placingBehavior(5, poses), simulationSpace: space };
  const particles: FXRenderArtifact = { ...unlitArtifact(), simulationSpace: space };
  const emitter = FXEmitter.fromArtifacts(behavior, { particles, expectedCapacity: 8 }, world);
  const births: FXParticleEvent[] = [];
  emitter.onParticleEvent("birth", (event) => {
    births.push({
      position: [...event.position],
      velocity: [...event.velocity],
      slot: event.slot.slice(),
    });
  });
  return { emitter, births };
}

/** The stored x of the particle in slot 0. */
function storedX(emitter: FXEmitter): number {
  const particles = particlesOf(emitter);
  return particles.slots[particles.core.position];
}

describe("simulation space", () => {
  it("stores a world-space birth at the emitter's world position", () => {
    const { emitter, births } = emitterIn("world");
    emitter.position.set(5, 0, 0);
    emitter.burst(1);
    landBirths(emitter);
    emitter.afterWorldTick();
    expect(storedX(emitter)).toBeCloseTo(5);
    expect(births[0]?.position[0]).toBeCloseTo(5);
  });

  it("stores an emitter-space birth in the emitter's frame and reports it in the world", () => {
    const poses: FXEmitterTransform[] = [];
    const { emitter, births } = emitterIn("emitter", poses);
    emitter.position.set(5, 0, 0);
    emitter.burst(1);
    landBirths(emitter);
    emitter.afterWorldTick();
    expect(storedX(emitter)).toBeCloseTo(0);
    expect(births[0]?.position[0]).toBeCloseTo(5);
    expect(poses[0]?.simulationMatrix[12]).toBeCloseTo(5);
  });

  it("hands an emitter-space spawn at an origin its pose relative to the emitter", () => {
    const { emitter, births } = emitterIn("emitter");
    emitter.position.set(5, 0, 0);
    emitter.scale.set(2, 2, 2);
    emitter.burst(1, { origin: { position: [9, 0, 0] } });
    landBirths(emitter);
    emitter.afterWorldTick();
    expect(storedX(emitter)).toBeCloseTo(2);
    expect(births[0]?.position[0]).toBeCloseTo(9);
  });

  it("rejects a render drawn for another space than the emitter simulates in", () => {
    const world = new FXWorld();
    worlds.push(world);
    expect(() =>
      FXEmitter.fromArtifacts(
        { ...placingBehavior(5), simulationSpace: "emitter" },
        { particles: unlitArtifact() },
        world,
      ),
    ).toThrow(/world space, but the emitter simulates in emitter space/);
  });

  it("projects emitter-space particles through modelViewMatrix and world-space ones through viewMatrix", () => {
    const shaderOf = (render: FXRenderArtifact): string =>
      (
        new FXArtifactMaterial(render).buildThreeMaterial(
          layoutOf({ [FX_CORE_POSITION]: VEC3_VARYING, lifecycle: VEC3_VARYING }),
        ) as unknown as { vertexShader: string }
      ).vertexShader;
    expect(shaderOf({ ...unlitArtifact(), simulationSpace: "emitter" })).toContain(
      "vec4 mvPosition = modelViewMatrix * vec4(fxModelPos, 1.0);",
    );
    expect(shaderOf(unlitArtifact())).toContain(
      "vec4 mvPosition = viewMatrix * vec4(fxModelPos, 1.0);",
    );
  });

  it("declares the emitter-space uniforms only in an emitter-space material that reads them", () => {
    const lit = (space: "world" | "emitter"): string =>
      (
        new FXArtifactMaterial({
          ...unlitArtifact({
            outputs: { albedo: "fxLambertShade(vec4(1.0), vec3(0.0, 1.0, 0.0))" },
          }),
          lightingIntrinsics: ["fxLambertShade"],
          simulationSpace: space,
        }).buildThreeMaterial(
          layoutOf({ [FX_CORE_POSITION]: VEC3_VARYING, lifecycle: VEC3_VARYING }),
        ) as unknown as { fragmentShader: string }
      ).fragmentShader;
    for (const name of ["normalMatrix", "modelViewMatrix", "fxSimulationMatrix"]) {
      expect(lit("world")).not.toMatch(new RegExp(`uniform (highp )?mat\\d ${name};`));
    }
    expect(lit("emitter")).toContain("uniform highp mat3 normalMatrix;");
    expect(lit("emitter")).not.toContain("fxSimulationMatrix");
  });

  it("sorts an emitter-space emitter's particles by their distance in the world", () => {
    const frame = new FXSimulationFrame("emitter");
    const world = new Matrix4().compose(
      new Vector3(5, 0, 0),
      new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.3),
      new Vector3(1, 4, 2),
    );
    frame.beginTick({
      worldMatrix: world.elements,
      velocity: [0, 0, 0],
      angularVelocity: [0, 0, 0],
    });
    const camera = new Vector3(-3, 7, 2);
    const eye = frame.sortEye(camera);
    const local = new Vector3(0.5, -1, 2);
    const delta = local.clone().sub(eye.position);
    const metric = eye.metric ?? [];
    const measured =
      delta.x * (metric[0] * delta.x + metric[3] * delta.y + metric[6] * delta.z) +
      delta.y * (metric[1] * delta.x + metric[4] * delta.y + metric[7] * delta.z) +
      delta.z * (metric[2] * delta.x + metric[5] * delta.y + metric[8] * delta.z);
    expect(measured).toBeCloseTo(local.clone().applyMatrix4(world).distanceToSquared(camera), 4);
  });
  describe("velocities", () => {
    const pose = new Matrix4().compose(
      new Vector3(5, 0, 0),
      new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.3),
      new Vector3(2, 2, 2),
    );
    const velocity = [1, 2, 3];
    const angularVelocity = [0, 0, 0.5];
    const moving = (): FXSimulationFrame => {
      const frame = new FXSimulationFrame("emitter");
      frame.beginTick({ worldMatrix: pose.elements, velocity, angularVelocity });
      return frame;
    };
    /** The world velocity of the frame's point `point`. */
    const frameVelocityAt = (point: Vector3): Vector3 => {
      const arm = point
        .clone()
        .applyMatrix4(pose)
        .sub(new Vector3(5, 0, 0));
      return new Vector3()
        .fromArray(angularVelocity)
        .cross(arm)
        .add(new Vector3(...velocity));
    };

    it("gives an emitter that simulates in its own space no velocity against itself", () => {
      const { tickPose } = moving();
      for (const value of [...tickPose.velocity, ...tickPose.angularVelocity]) {
        expect(value).toBeCloseTo(0, 10);
      }
    });

    it("leaves a world-space emitter its velocity and no motion of the space", () => {
      const frame = new FXSimulationFrame("world");
      const tick = frame.beginTick({ worldMatrix: pose.elements, velocity, angularVelocity });
      expect(tick.velocity).toEqual(velocity);
      expect(tick.angularVelocity).toEqual(angularVelocity);
      expect(tick.simulationMotion.every((value) => value === 0)).toBe(true);
    });

    it("adds the frame's velocity at a point to a velocity leaving the simulation space", () => {
      const frame = moving();
      const point = new Vector3(0.5, -1, 2);
      const still = [0, 0, 0];
      frame.velocityToWorld(still, point.toArray());
      const expected = frameVelocityAt(point);
      expect(still[0]).toBeCloseTo(expected.x, 6);
      expect(still[1]).toBeCloseTo(expected.y, 6);
      expect(still[2]).toBeCloseTo(expected.z, 6);
    });

    it("hands a birth elsewhere its velocity against the frame at that place", () => {
      const frame = moving();
      const point = new Vector3(0.5, -1, 2);
      const origin = pose
        .clone()
        .multiply(new Matrix4().makeTranslation(point.x, point.y, point.z));
      const carried = frame.poseOf({
        worldMatrix: origin.elements,
        velocity: frameVelocityAt(point).toArray(),
        angularVelocity,
      });
      for (const value of [...carried.velocity, ...carried.angularVelocity]) {
        expect(value).toBeCloseTo(0, 6);
      }
    });
  });
});
