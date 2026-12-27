import type { FXRenderArtifactsByGLSLTier } from "../artifact/FXArtifact.js";
import { isBehaviorArtifact } from "../artifact/FXArtifact.js";
import type { FXEmitterSortOptions } from "../emitter/FXEmitter.Internal.js";
import { asParticleEventType } from "../emitter/FXEmitter.Internal.js";
import { assertValidInheritCopies } from "../emitter/FXInheritance.js";
import { particleSlotLayout } from "../instancedParticle/FXParticleSlot.js";
import { warnInDevelopment } from "../miscellaneous/asserts.js";
import type { FXEffectEmitterSpec, FXEffectSpec } from "./FXEffectSpec.js";
import { assertPointAction, assertValidRateCurveOf } from "./FXSpawnAction.js";

/**
 * @internal Throws when the effect of `specification` cannot be spawned at a point (see
 * `FXEffect.spawnAt`). Every emitter is checked, built or not, so that the answer does not depend
 * on the quality level.
 */
export function assertPointSpawnable(specification: FXEffectSpec): void {
  const subject = "FXEffect.spawnAt";
  if (specification.meshes.length > 0) {
    throw new Error(`${subject}: the effect has VFX meshes, which cannot be spawned at a point`);
  }
  for (const emitterSpec of specification.emitters) {
    const emitterSubject = `${subject}: emitter "${emitterSpec.name}"`;
    if (emitterSpec.tracks.length > 0) {
      throw new Error(`${emitterSubject} has a value track, which every spawn would share`);
    }
    const moves = emitterSpec.transformTracks.length > 0;
    const section = emitterSpec.ribbon?.section ?? 0;
    for (const event of emitterSpec.events) {
      assertPointAction(event, emitterSubject);
      if (event.kind === "play" && moves) {
        throw new Error(
          `${emitterSubject} moves on the timeline, so its plays cannot spawn at a point`,
        );
      }
      if (
        emitterSpec.ribbon !== undefined &&
        (event.kind === "play" || section === 0 || event.count % section !== 0)
      ) {
        throw new Error(
          `${emitterSubject} draws a ribbon, so each spawn at a point must burst whole sections of it`,
        );
      }
    }
  }
}

/**
 * @internal How the emitter of `emitterSpec` sorts: not at all without a sort interval, nor without
 * drawn particles or with a trail or a ribbon, which win - the editor never exports them together
 * (on the CPU a sort moves particles between the slots a strip follows), so that is a hand-edited
 * or mismatched spec.
 */
export function sortOptionsOf(emitterSpec: FXEffectEmitterSpec): FXEmitterSortOptions | undefined {
  if (emitterSpec.sortInterval <= 0) {
    return undefined;
  }
  const conflict =
    emitterSpec.render === undefined
      ? "draws no particles"
      : emitterSpec.trail !== undefined
        ? "has a trail"
        : emitterSpec.ribbon !== undefined
          ? "has a ribbon"
          : undefined;
  if (conflict !== undefined) {
    warnInDevelopment(
      `FXEffect: emitter "${emitterSpec.name}" ${conflict} and has a sortInterval - ` +
        "depth sorting is skipped.",
    );
    return undefined;
  }
  return { fraction: 1 / emitterSpec.sortInterval };
}

/** @internal Throws when the effect of `specification` is exported for WebGL2 only. Every emitter
 *  and mesh is checked, built or not, so that the answer does not depend on the quality level. */
export function assertRunsWithoutWebGL2(specification: FXEffectSpec): void {
  const everywhere = (artifacts: FXRenderArtifactsByGLSLTier | undefined): boolean =>
    artifacts === undefined || artifacts.baseline !== undefined;
  const runs =
    specification.meshes.every((mesh) => everywhere(mesh.render)) &&
    specification.emitters.every(
      (emitter) =>
        isBehaviorArtifact(emitter.behavior) &&
        everywhere(emitter.render) &&
        everywhere(emitter.trail?.render) &&
        everywhere(emitter.ribbon?.render),
    );
  if (!runs) {
    throw new Error(
      "FXEffect: the effect is exported for WebGL2 only - pass options.renderer, a WebGLRenderer " +
        "with a WebGL2 context",
    );
  }
}

/** @internal Throws on a timeline event of `specification` whose rate curve is not valid (see
 *  {@link assertValidRateCurveOf}). */
export function assertValidEventRateCurves(specification: FXEffectSpec): void {
  for (const emitter of specification.emitters) {
    for (const event of emitter.events) {
      assertValidRateCurveOf(event, `FXEffect: emitter "${emitter.name}" event`);
    }
  }
}

/**
 * @internal The indices of the emitters some reaction in `specification` listens to, of those
 * `built` - built on the CPU, the only simulation that sees its particles' events. Every reaction
 * is checked, built or not.
 * @throws On a reaction naming an emitter the effect does not have, one naming no particle event,
 *   one on a signal its source does not raise, one whose source has no CPU simulation, one that
 *   cannot be fired from a point (see {@link assertPointAction}), one whose rate curve is not valid
 *   (see {@link assertValidRateCurveOf}), or one whose copies do not fit its source's slot and its
 *   emitter's inherit layout (see {@link assertValidInheritCopies}).
 */
export function reactionSources(
  specification: FXEffectSpec,
  built: readonly boolean[],
): ReadonlySet<number> {
  const sources = new Set<number>();
  for (const [index, emitter] of specification.emitters.entries()) {
    for (const reaction of emitter.reactions ?? []) {
      if (
        !Number.isInteger(reaction.source) ||
        reaction.source < 0 ||
        reaction.source >= specification.emitters.length
      ) {
        throw new RangeError(
          `FXEffect: emitter "${emitter.name}" reacts to emitter #${String(reaction.source)}, ` +
            "which does not exist",
        );
      }
      const on = reaction.on === undefined ? "death" : asParticleEventType(reaction.on);
      if (on === undefined) {
        throw new Error(
          `FXEffect: emitter "${emitter.name}" reacts on ${JSON.stringify(reaction.on)}, which is no ` +
            "particle event",
        );
      }
      const source = specification.emitters[reaction.source].behavior;
      if (!isBehaviorArtifact(source)) {
        throw new Error(
          `FXEffect: emitter "${emitter.name}" reacts to emitter #${String(reaction.source)}, ` +
            "which has no CPU simulation to report its particles' events",
        );
      }
      const sourceSignals = source.signals ?? [];
      if (typeof on !== "string" && !sourceSignals.includes(on.signal)) {
        throw new Error(
          `FXEffect: emitter "${emitter.name}" reacts on signal "${on.signal}", which emitter ` +
            `#${String(reaction.source)} does not raise`,
        );
      }
      assertPointAction(reaction, `FXEffect: emitter "${emitter.name}"`);
      assertValidRateCurveOf(reaction, `FXEffect: emitter "${emitter.name}" reaction`);
      assertValidInheritCopies(
        reaction.copies ?? [],
        particleSlotLayout(source.buffers).stride,
        emitter.behavior.inherit?.stride ?? 0,
        `FXEffect: emitter "${emitter.name}" reaction copies`,
      );
      if (built[index] && built[reaction.source]) {
        sources.add(reaction.source);
      }
    }
  }
  return sources;
}
