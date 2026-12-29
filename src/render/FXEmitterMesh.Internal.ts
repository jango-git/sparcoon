import type { BufferGeometry, Material, Object3D } from "three";
import { Mesh, Sphere, Vector3 } from "three";

/**
 * @internal A mesh an emitter draws its particles or a strip of them with. Three orders blended
 * meshes by the depth of where each stands, so meshes at one point are drawn in the order they were
 * added.
 */
export class FXEmitterMesh extends Mesh {
  private origin: Object3D | undefined;

  constructor(geometry: BufferGeometry, material: Material) {
    super(geometry, material);
    this.frustumCulled = false;
  }

  /**
   * Stands the mesh at `origin` rather than at its emitter, whose rotation and scale it keeps, or at
   * its emitter again (`undefined`). Only for a material drawing without the mesh's matrix (see
   * `drawsByObjectMatrix`).
   */
  public standAt(origin: Object3D | undefined): void {
    if (this.origin !== origin) {
      this.origin = origin;
      this.matrixWorldNeedsUpdate = true;
    }
  }

  public override updateMatrixWorld(...options: Parameters<Mesh["updateMatrixWorld"]>): void {
    super.updateMatrixWorld(...options);
    this.moveToOrigin();
  }

  public override updateWorldMatrix(
    ...options: Parameters<Mesh["updateWorldMatrix"]>
  ): ReturnType<Mesh["updateWorldMatrix"]> {
    const updated = super.updateWorldMatrix(...options);
    this.moveToOrigin();
    return updated;
  }

  /** The origin may come after this mesh in the scene, so its matrix is brought up to date first. */
  private moveToOrigin(): void {
    if (this.origin === undefined) {
      return;
    }
    if (this.origin.matrixWorldAutoUpdate) {
      this.origin.updateWorldMatrix(false, false);
    }
    this.matrixWorld.copyPosition(this.origin.matrixWorld);
  }
}

/** @internal The bounds of a geometry drawn at many points: around its mesh's origin, so the mesh
 *  sorts by where it stands and not by the shape of one instance. */
export function boundsAroundOrigin(): Sphere {
  return new Sphere(new Vector3(), Infinity);
}
