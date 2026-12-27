import type { IUniform } from "three";

import type { FXRenderArtifact, FXValueSlot } from "../artifact/FXArtifact.js";
import { ownSlot } from "../artifact/FXValueSlots.Internal.js";
import { FX_IDENTITY_MATRIX, FX_ZERO_MATRIX } from "../miscellaneous/math.js";
import { fxGetQuality, qualityIndex } from "../quality/FXQuality.js";
import { FX_DRAW_INPUTS, type FXDrawInputs } from "./FXDrawInputs.js";
import type { FXExternalTextureBindings } from "./FXExternalTexture.Internal.js";
import {
  assertExternalTexture,
  bindExternalTextures,
  writeExternalTexture,
} from "./FXExternalTexture.Internal.js";
import type { FXExternalTexture, FXUniformValue } from "./FXExternalTexture.js";

/**
 * Mutable holder wired into the Three material as `u_time`/`u_deltaTime`/`RANDOM_SEED`;
 * shape-compatible with IUniform.
 */
export interface FXFrameFloatUniform {
  value: number;
}

/**
 * Mutable holder wired into a material as `objectVelocity`/`objectAngularVelocity`;
 * shape-compatible with IUniform.
 */
export interface FXFrameVec3Uniform {
  value: readonly [number, number, number];
}

/**
 * One material driver's live uniform slots: the clock and the object's motion it pushes each
 * frame, the artifact's own uniforms (seeded from their initial values) and its external texture
 * bindings. Every instance owns its set, so instances of one (module-scoped) artifact never share a
 * value; the artifact's `uniforms` stay its initial values, which nothing writes.
 */
export interface FXMaterialSlots {
  readonly time: FXFrameFloatUniform;
  readonly deltaTime: FXFrameFloatUniform;
  readonly velocity: FXFrameVec3Uniform;
  readonly angularVelocity: FXFrameVec3Uniform;
  /** The simulation space into the world (`fxSimulationMatrix`). */
  readonly simulationMatrix: { value: ArrayLike<number> };
  /** How the simulation space moves through the world (`fxSimulationMotion`). */
  readonly simulationMotion: { value: ArrayLike<number> };
  /** The drawn object's seed (`RANDOM_SEED`), declared by the mesh shaders only. */
  readonly seed: FXFrameFloatUniform;
  /** The quality level it is drawn at (`u_quality`, see `FXDrawInputs.quality`). */
  readonly quality: FXFrameFloatUniform;
  /** The artifact's non-external uniforms, by name. */
  readonly values: Readonly<Record<string, FXValueSlot<FXUniformValue>>>;
  readonly external: FXExternalTextureBindings;
}

/**
 * The draw inputs a material does not declare with the others: three's `modelMatrix`,
 * `RANDOM_SEED`, which a particle defines as its id and a mesh declares itself, and the simulation
 * matrix and motion, declared only where a stage reads them (`withOnUseUniforms`).
 */
const OWN_DECLARATIONS: ReadonlySet<string> = new Set([
  "modelMatrix",
  "RANDOM_SEED",
  "fxSimulationMatrix",
  "fxSimulationMotion",
]);

/**
 * @internal The declarations of the draw inputs every shader of a material reads as uniforms of its
 * own (see `FX_DRAW_INPUTS`), but for {@link OWN_DECLARATIONS}.
 */
export const FX_FRAME_UNIFORM_DECLARATIONS = FX_DRAW_INPUTS.filter(
  (input) => !OWN_DECLARATIONS.has(input.name),
)
  .map((input) => `uniform ${input.type} ${input.name};`)
  .join("\n");

/** A fresh slot set for `render`: the clock at 0, at rest, each uniform at its initial value. */
export function createMaterialSlots(
  render: FXRenderArtifact,
  external: FXExternalTextureBindings = {},
): FXMaterialSlots {
  const values: Record<string, FXValueSlot<FXUniformValue>> = {};
  for (const name in render.uniforms) {
    const uniform = render.uniforms[name];
    if (!("external" in uniform)) {
      values[name] = ownSlot<FXUniformValue>(uniform);
    }
  }
  return {
    time: { value: 0 },
    deltaTime: { value: 0 },
    velocity: { value: [0, 0, 0] },
    angularVelocity: { value: [0, 0, 0] },
    simulationMatrix: { value: FX_IDENTITY_MATRIX },
    simulationMotion: { value: FX_ZERO_MATRIX },
    seed: { value: 0 },
    quality: { value: qualityIndex(fxGetQuality()) },
    values,
    external,
  };
}

/** Wires `slots` into a material's uniforms by reference: a later write is drawn next frame. */
export function bindUniforms(uniforms: Record<string, IUniform>, slots: FXMaterialSlots): void {
  uniforms["u_time"] = slots.time;
  uniforms["u_deltaTime"] = slots.deltaTime;
  uniforms["objectVelocity"] = slots.velocity;
  uniforms["objectAngularVelocity"] = slots.angularVelocity;
  uniforms["fxSimulationMatrix"] = slots.simulationMatrix;
  uniforms["fxSimulationMotion"] = slots.simulationMotion;
  uniforms["RANDOM_SEED"] = slots.seed;
  uniforms["u_quality"] = slots.quality;
  for (const name in slots.values) {
    uniforms[name] = slots.values[name];
  }
  bindExternalTextures(uniforms, slots.external);
}

/** Throws when any external texture in `values` cannot be a value edit of its slot (see
 *  {@link assertExternalTexture}); writes nothing. */
export function assertArtifactUniformValues(
  slots: FXMaterialSlots,
  values: Readonly<Record<string, FXUniformValue>>,
): void {
  for (const name in values) {
    if (name in slots.external) {
      assertExternalTexture(slots.external[name], values[name] as FXExternalTexture, name);
    }
  }
}

/**
 * One tick's draw inputs into `slots`: the clock and motion the shaders read, and `render`'s draw
 * stage (when it has one) computed from them into the instance's draw uniforms.
 */
export function advanceMaterialSlots(
  slots: FXMaterialSlots,
  render: FXRenderArtifact,
  frame: FXDrawInputs,
): void {
  slots.time.value = frame.time;
  slots.deltaTime.value = frame.deltaTime;
  slots.velocity.value = frame.objectVelocity;
  slots.angularVelocity.value = frame.objectAngularVelocity;
  slots.simulationMatrix.value = frame.simulationMatrix;
  slots.simulationMotion.value = frame.simulationMotion;
  slots.seed.value = frame.seed;
  slots.quality.value = frame.quality;
  render.compute?.(frame, slots.values);
}

/**
 * A value edit of a material's own slots, the counterpart of {@link bindUniforms}. Unknown name =
 * no-op (an editor<->runtime name drift never corrupts values). All or nothing: every value is
 * checked before the first write.
 */
export function applyArtifactUniformValues(
  slots: FXMaterialSlots,
  values: Readonly<Record<string, FXUniformValue>>,
): void {
  assertArtifactUniformValues(slots, values);
  for (const name in values) {
    const value = values[name];
    if (name in slots.external) {
      writeExternalTexture(slots.external[name], value as FXExternalTexture);
    } else if (name in slots.values) {
      slots.values[name].value = value;
    }
  }
}
