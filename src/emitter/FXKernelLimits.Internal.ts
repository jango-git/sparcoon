import type { FXParticleKernelArtifact } from "../artifact/FXArtifact.js";
import type { FXSlotLayout } from "../instancedParticle/FXParticleSlot.js";
import { particleSlotLayout } from "../instancedParticle/FXParticleSlot.js";
import { gpuLimit } from "../render/FXGPULimits.Internal.js";
import { type FXKernelTextureNeeds, kernelTextureUnits } from "./FXKernelTextures.Internal.js";

/** @internal What a GPU offers a kernel. */
export interface FXKernelLimits {
  /** Components one interleaved transform feedback captures. */
  readonly feedbackComponents: number;
  readonly vertexInputs: number;
  /** Texture units of the vertex stage. */
  readonly textureUnits: number;
}

/** The least every WebGL2 GPU offers. */
const GUARANTEED_LIMITS: FXKernelLimits = {
  feedbackComponents: 64,
  vertexInputs: 16,
  textureUnits: 16,
};

/** The widest vertex stride WebGL allows, whatever the GPU. */
const MAX_VERTEX_STRIDE_BYTES = 255;

/** @internal The limits of the GPU `gl` runs on. */
export function kernelLimitsOf(gl: WebGL2RenderingContext): FXKernelLimits {
  return {
    feedbackComponents: gpuLimit(gl, gl.MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS),
    vertexInputs: gpuLimit(gl, gl.MAX_VERTEX_ATTRIBS),
    textureUnits: gpuLimit(gl, gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS),
  };
}

/**
 * @internal Why a kernel with the particle slot `layout` does not fit `limits`, `undefined` when it
 * does. On a conforming GPU the stride is the binding limit (255 bytes is 63 floats, under the 64
 * components WebGL2 guarantees), and the component check guards a GPU that reports less anyway.
 */
export function slotMisfit(layout: FXSlotLayout, limits: FXKernelLimits): string | undefined {
  if (layout.stride > limits.feedbackComponents) {
    return (
      `the kernel writes ${String(layout.stride)} components per particle; this GPU's ` +
      `transform feedback takes at most ${String(limits.feedbackComponents)}`
    );
  }
  const slotBytes = layout.stride * Float32Array.BYTES_PER_ELEMENT;
  if (slotBytes > MAX_VERTEX_STRIDE_BYTES) {
    return (
      `a particle takes ${String(slotBytes)} bytes; a vertex stride is at most ` +
      String(MAX_VERTEX_STRIDE_BYTES)
    );
  }
  if (layout.fields.length > limits.vertexInputs) {
    return (
      `the kernel reads ${String(layout.fields.length)} buffers; this GPU has ` +
      `${String(limits.vertexInputs)} vertex inputs`
    );
  }
  return undefined;
}

/** @internal Why a kernel sampling `units` textures does not fit `limits`, `undefined` when it
 *  does. A sampler the driver compiles away counts too. */
export function textureUnitMisfit(units: number, limits: FXKernelLimits): string | undefined {
  return units > limits.textureUnits
    ? `the kernel samples ${String(units)} textures; this GPU's vertex stage has ` +
        `${String(limits.textureUnits)} texture units`
    : undefined;
}

/** What {@link fxKernelRunsOnEveryGPU} reads of a kernel. */
export type FXKernelNeeds = FXKernelTextureNeeds & Pick<FXParticleKernelArtifact, "buffers">;

/** Whether every WebGL2 GPU can hold `kernel`, by the least WebGL2 guarantees. The size of the
 *  app's assets it samples is not counted. */
export function fxKernelRunsOnEveryGPU(kernel: FXKernelNeeds): boolean {
  return (
    slotMisfit(particleSlotLayout(kernel.buffers), GUARANTEED_LIMITS) === undefined &&
    textureUnitMisfit(kernelTextureUnits(kernel), GUARANTEED_LIMITS) === undefined
  );
}
