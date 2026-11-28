import { type BufferGeometry, type Material, Mesh } from "three";

import type { FXGeometryLease, FXRenderArtifact } from "../artifact/FXArtifact.js";
import { FXObjectMotionTracker } from "../emitter/FXObjectMotion.Internal.js";
import { acquireGeometrySource } from "../instancedParticle/primitiveGeometry.js";
import { FXWorld } from "../world/FXWorld.js";
import {
  createDrawFrame,
  fillObjectDrawFrame,
  type FXDrawFrame,
  nextObjectSeed,
} from "./FXDrawFrame.Internal.js";
import type { FXExternalTexture, FXUniformValue } from "./FXExternalTexture.js";
import { FXMeshMaterial } from "./FXMeshMaterial.js";

/** Options for {@link FXMesh.fromArtifact}. */
export interface FXFromMeshArtifactOptions {
  /** External textures by slot name (a `{ type: "sampler2D", external }` uniform binds from here). */
  readonly textures?: Readonly<Record<string, FXExternalTexture>>;
  /** Custom geometries by name, resolving a `{ type: "custom", external }` geometry source. */
  readonly geometries?: Readonly<Record<string, BufferGeometry>>;
  /** Cast a shape-aware shadow (builds a depth material from the render artifact). default false */
  readonly castShadow?: boolean;
  /** Receive shadows. default false */
  readonly receiveShadow?: boolean;
}

/**
 * A non-instanced VFX mesh built from one render artifact, the mesh twin of {@link FXEmitter}.
 * Extends `THREE.Mesh`. It joins an {@link FXWorld} on construction and leaves on {@link destroy},
 * and each tick receives the shared clock and its world-space velocity and angular velocity. Not in
 * the main entry, available through `sparcoon/editor`.
 */
export class FXMesh extends Mesh {
  private readonly world: FXWorld;
  private readonly driver: FXMeshMaterial;
  private readonly motionTracker = new FXObjectMotionTracker();
  // Filled in place each tick (see onWorldTick).
  private readonly drawFrame: FXDrawFrame = createDrawFrame();
  // This mesh's own seed (see FXDrawInputs.seed), kept for its life.
  private readonly seed = nextObjectSeed();
  private readonly geometryLease: FXGeometryLease;
  // The depth material we built for a shadow caster (undefined when not casting), kept so `destroy`
  // can free it without reading the loosely typed inherited `customDepthMaterial`.
  private readonly depthMaterial?: Material;

  private destroyed = false;

  private constructor(
    geometryLease: FXGeometryLease,
    driver: FXMeshMaterial,
    threeMaterial: Material,
    depthMaterial: Material | undefined,
    world: FXWorld,
  ) {
    super(geometryLease.geometry, threeMaterial);
    this.driver = driver;
    this.geometryLease = geometryLease;
    this.world = world;
    if (depthMaterial !== undefined) {
      this.depthMaterial = depthMaterial;
      this.castShadow = true;
      this.customDepthMaterial = depthMaterial;
    }
    this.world.registerObject(this);
  }

  /** Builds a mesh into `world` from a precompiled render artifact. */
  public static fromArtifact(
    render: FXRenderArtifact,
    options: FXFromMeshArtifactOptions = {},
    world: FXWorld = FXWorld.getDefault(),
  ): FXMesh {
    const driver = new FXMeshMaterial(render, options.textures);
    const geometryLease = acquireGeometrySource(render.geometry, options.geometries ?? {});
    const depthMaterial =
      (options.castShadow ?? false) ? driver.buildThreeDepthMaterial() : undefined;
    const mesh = new FXMesh(
      geometryLease,
      driver,
      driver.buildThreeMaterial(),
      depthMaterial,
      world,
    );
    if (options.receiveShadow ?? false) {
      mesh.receiveShadow = true;
    }
    return mesh;
  }

  /** @internal Driven by {@link FXWorld.update}. */
  public onWorldTick(deltaTime: number, elapsedTime: number): void {
    this.driver.advance(
      fillObjectDrawFrame(
        this.drawFrame,
        this.motionTracker,
        this,
        elapsedTime,
        deltaTime,
        this.seed,
      ),
    );
  }

  /** Scrubs live uniform values by name (picked up next frame). Unknown name = safe no-op. */
  public applyValues(values: Readonly<Record<string, FXUniformValue>>): void {
    if (this.destroyed) {
      return;
    }
    this.driver.applyUniformValues(values);
  }

  /**
   * Unsubscribes from its world and disposes GPU resources (the mounted material, its depth
   * material, and a geometry built for it - never an app-supplied custom one). Idempotent.
   */
  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.world.unregisterObject(this);
    this.geometryLease.release();
    (this.material as Material).dispose();
    if (this.depthMaterial !== undefined) {
      this.depthMaterial.dispose();
    }
    this.removeFromParent();
  }
}
