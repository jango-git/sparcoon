import type { ShaderMaterial } from "three";
import { BufferAttribute, InstancedBufferGeometry } from "three";

import type { FXEmitterTransform } from "../artifact/FXArtifact.js";
import type { FXArtifactMaterial } from "../render/FXArtifactMaterial.js";
import { boundsAroundOrigin, FXEmitterMesh } from "../render/FXEmitterMesh.Internal.js";
import { type FXRenderBudget, stripMaterialBudget } from "../render/FXRenderBudget.js";

/** @internal The pose and inheritance a birth from the emitter would take now. */
export interface FXStripBirth {
  readonly transform: FXEmitterTransform;
  readonly inherited: Float32Array;
}

/** @internal What an emitter's tick hands its strips to record. */
export interface FXStripFrame {
  /** Seconds the tick simulated, 0 on a paused tick. */
  readonly deltaTime: number;
  /** Set while a play emits from the emitter's pose: where its next birth would come from. */
  readonly birth: FXStripBirth | undefined;
}

/**
 * @internal A band an emitter draws through its particles, beside them - a trail (`FXTrail`) or a
 * ribbon (`FXRibbon`), each with its own render artifact and material. The emitter owns at most
 * one of each kind and drives every one the same way.
 */
export interface FXParticleStrip {
  readonly mesh: FXEmitterMesh;
  /** What its material takes of a GPU's attributes and varyings, as built. */
  readonly budget: FXRenderBudget;
  /** The per-emitter material driver, for the clock, motion and parameter values. */
  readonly artifactMaterial: FXArtifactMaterial;
  /** Takes the emitter's state after a tick. */
  record(frame: FXStripFrame): void;
  /** Forgets everything recorded: it draws nothing until the next record. */
  reset(): void;
  /** Draws one segment even when it has nothing to draw (see {@link FXStripMesh.setDrawsWhileEmpty}). */
  setDrawsWhileEmpty(value: boolean): void;
  /** Whether it draws nothing from before the emitter's last particle died, `sinceDeath` seconds
   *  ago - so the emitter can settle without cutting anything visible. */
  fadedBy(sinceDeath: number): boolean;
  destroy(): void;
}

/**
 * @internal What every strip draws with: one instanced draw of a base quad per segment - `x` along
 * the segment (0 -> 1), `y` across it (-1 -> 1) - over the attributes `mount` sets, in its own
 * material. The strip decides how many segments to draw.
 */
export class FXStripMesh {
  public readonly mesh: FXEmitterMesh;
  /** What the material takes of a GPU, as built (see `stripMaterialBudget`). */
  public readonly budget: FXRenderBudget;

  private readonly geometry: InstancedBufferGeometry;
  private readonly threeMaterial: ShaderMaterial;
  /** How many segments the strip asked to draw. */
  private requestedSegments = 0;
  private drawsWhileEmpty = false;

  constructor(
    name: string,
    public readonly material: FXArtifactMaterial,
    threeMaterial: ShaderMaterial,
    mount: (geometry: InstancedBufferGeometry) => void,
  ) {
    this.threeMaterial = threeMaterial;
    this.budget = stripMaterialBudget(
      threeMaterial,
      material.artifact.options?.renderMode === "alphaHash",
    );
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(new BufferAttribute(new Uint16Array([0, 2, 1, 1, 2, 3]), 1));
    geometry.setAttribute(
      "position",
      new BufferAttribute(new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]), 3),
    );
    mount(geometry);
    geometry.boundingSphere = boundsAroundOrigin();
    geometry.instanceCount = 0;
    this.geometry = geometry;
    this.mesh = new FXEmitterMesh(geometry, threeMaterial);
    this.mesh.name = name;
  }

  /** How many segments the draw covers. */
  public set segments(count: number) {
    this.requestedSegments = count;
    this.syncDrawnSegments();
  }

  /**
   * Sets whether it draws one segment while the strip asks for none. Its points then read as dead
   * (a strip asks for none only while every point it records is dead), so the segment is clipped
   * and nothing shows, but the draw happens. Off by default.
   */
  public setDrawsWhileEmpty(value: boolean): void {
    this.drawsWhileEmpty = value;
    this.syncDrawnSegments();
  }

  public destroy(): void {
    this.mesh.removeFromParent();
    // Releases three's GPU copies of every attribute, those over the strip's own points included.
    this.geometry.dispose();
    this.threeMaterial.dispose();
    this.material.destroy();
  }

  private syncDrawnSegments(): void {
    const count = this.requestedSegments;
    this.geometry.instanceCount = count > 0 || !this.drawsWhileEmpty ? count : 1;
  }
}
