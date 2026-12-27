import type { BufferGeometry, Material } from "three";
import { InstancedBufferGeometry } from "three";

import type { FXPackedAttribute } from "../render/FXAttributePacking.js";
import { boundsAroundOrigin, FXEmitterMesh } from "../render/FXEmitterMesh.Internal.js";
import {
  attachBaseGeometry,
  detachBaseGeometry,
  disposeBorrowingGeometry,
  type FXMountableAttribute,
  remountParticleViews,
} from "./FXMeshGeometry.Internal.js";
import type { FXSlotLayout } from "./FXParticleSlot.js";

/**
 * @internal The instanced mesh of an emitter's particles, whichever backend holds their slots: the
 * base geometry it borrows, the material it owns, the packed views the material reads the slots
 * through (`FXParticleLayout.packed`), and how many instances are drawn.
 */
export abstract class FXParticleMesh extends FXEmitterMesh {
  private readonly instancedGeometry: InstancedBufferGeometry;
  private views: readonly FXPackedAttribute[] = [];
  private drawsWhileEmpty = false;

  protected constructor(
    public readonly slot: FXSlotLayout,
    public readonly capacity: number,
    material: Material,
    baseGeometry: BufferGeometry,
  ) {
    const instancedGeometry = new InstancedBufferGeometry();
    attachBaseGeometry(instancedGeometry, baseGeometry);
    instancedGeometry.boundingSphere = boundsAroundOrigin();
    super(instancedGeometry, material);
    instancedGeometry.instanceCount = 0;
    this.instancedGeometry = instancedGeometry;
  }

  /** How many slots hold what is worth drawing, from the first one: 0 while every slot is dead. */
  protected abstract get occupiedSlots(): number;

  /**
   * Sets whether the geometry draws one instance while no slot is occupied. That slot is dead and
   * clipped like every dead one, so nothing shows, but the draw happens. Off by default.
   */
  public setDrawsWhileEmpty(value: boolean): void {
    this.drawsWhileEmpty = value;
    this.syncDrawnInstances();
  }

  /**
   * Swaps the mounted material, base geometry and views in place for a render-only structural edit:
   * the slots stay as they are, so playback never resets, and only the views bound over them follow
   * the new render's reads. A new slot layout means a new mesh (the driver is rebuilt).
   */
  public replaceMaterialAndBaseGeometry(
    material: Material,
    baseGeometry: BufferGeometry,
    views: readonly FXPackedAttribute[],
  ): void {
    detachBaseGeometry(this.instancedGeometry);
    attachBaseGeometry(this.instancedGeometry, baseGeometry);
    this.mountViews(views);
    this.disposeMaterial();
    this.material = material;
  }

  /**
   * Disposes the instanced geometry and the currently mounted material - not the constructor one,
   * which a live material hot-swap may have replaced and disposed. `withBase` says its base
   * geometry goes with it (see `disposeBorrowingGeometry`).
   */
  public destroy(withBase: boolean): void {
    disposeBorrowingGeometry(this.instancedGeometry, withBase);
    this.disposeMaterial();
  }

  /** Binds `views` over the slots, in place of the views bound so far. */
  protected mountViews(views: readonly FXPackedAttribute[]): void {
    remountParticleViews(this.instancedGeometry, this.views, views, (view) =>
      this.viewAttribute(view),
    );
    this.views = views;
  }

  /** Binds the current views anew, for slots that moved to another buffer. */
  protected remountViews(): void {
    this.mountViews(this.views);
  }

  /** Follows {@link occupiedSlots} with the drawn instances. */
  protected syncDrawnInstances(): void {
    this.instancedGeometry.instanceCount =
      this.occupiedSlots > 0 ? this.occupiedSlots : this.drawsWhileEmpty ? 1 : 0;
  }

  /** The mounted material is built for this mesh alone, so it goes with it. */
  private disposeMaterial(): void {
    (this.material as Material | undefined)?.dispose();
  }

  /** The attribute reading `view` of the slots. */
  protected abstract viewAttribute(view: FXPackedAttribute): FXMountableAttribute;
}
