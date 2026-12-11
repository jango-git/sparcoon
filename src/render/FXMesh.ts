import { type BufferGeometry, type Material, Mesh } from "three";

import type { FXGeometryLease, FXRenderArtifact } from "../artifact/FXArtifact.js";
import { FXObjectMotionTracker } from "../emitter/FXObjectMotion.Internal.js";
import {
  acquireGeometrySource,
  assertDrawableGeometrySource,
} from "../instancedParticle/primitiveGeometry.js";
import {
  assertQualityLevel,
  fxGetQuality,
  type FXQualityLevel,
  qualityCastsShadow,
  qualityIndex,
  qualityReaches,
} from "../quality/FXQuality.js";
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
  /** See {@link FXMesh.minQuality}. default "low" */
  readonly minQuality?: FXQualityLevel;
}

/**
 * A non-instanced VFX mesh built from one render artifact, the mesh twin of {@link FXEmitter}.
 * Extends `THREE.Mesh`. It joins an {@link FXWorld} on construction and leaves on {@link destroy},
 * and each tick receives the shared clock and its world-space velocity and angular velocity. Not in
 * the main entry, available through `sparcoon/editor`.
 *
 * Its `castShadow` follows the quality level every tick, and is not the host's to set.
 *
 * Below `"medium"` quality it casts no shadow. A shadow asked for while the level is `"low"` is not
 * built, so it stays off when the level rises.
 */
export class FXMesh extends Mesh {
  /**
   * The lowest quality level it is drawn at (see `fxSetQuality`). Below it its material is hidden,
   * not the mesh, so the host's `visible` stays its own.
   */
  public minQuality: FXQualityLevel;

  private readonly world: FXWorld | undefined;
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
  /** The host's `frustumCulled` while it warms up (see startWarmUp), undefined otherwise. */
  private frustumCulledBeforeWarmUp: boolean | undefined;

  private destroyed = false;

  private constructor(
    geometryLease: FXGeometryLease,
    driver: FXMeshMaterial,
    threeMaterial: Material,
    depthMaterial: Material | undefined,
    minQuality: FXQualityLevel,
    world: FXWorld | undefined,
  ) {
    super(geometryLease.geometry, threeMaterial);
    this.driver = driver;
    this.geometryLease = geometryLease;
    this.minQuality = minQuality;
    this.world = world;
    if (depthMaterial !== undefined) {
      this.depthMaterial = depthMaterial;
      this.castShadow = true;
      this.customDepthMaterial = depthMaterial;
    }
    this.world?.registerObject(this);
  }

  /** Builds a mesh into `world` from a precompiled render artifact. */
  public static fromArtifact(
    render: FXRenderArtifact,
    options: FXFromMeshArtifactOptions = {},
    world: FXWorld = FXWorld.getDefault(),
  ): FXMesh {
    return FXMesh.build(render, options, world);
  }

  /** @internal A mesh in no world, which its owner ticks through {@link advance}. */
  public static fromArtifactForOwner(
    render: FXRenderArtifact,
    options: FXFromMeshArtifactOptions = {},
  ): FXMesh {
    return FXMesh.build(render, options, undefined);
  }

  private static build(
    render: FXRenderArtifact,
    options: FXFromMeshArtifactOptions,
    world: FXWorld | undefined,
  ): FXMesh {
    const minQuality = options.minQuality ?? "low";
    assertQualityLevel(minQuality, "FXMesh.fromArtifact.options.minQuality");
    const geometries = options.geometries ?? {};
    assertDrawableGeometrySource(render.geometry, geometries, "FXMesh.fromArtifact");
    const driver = new FXMeshMaterial(render, options.textures);
    const depthMaterial =
      (options.castShadow ?? false) && qualityCastsShadow(fxGetQuality())
        ? driver.buildThreeDepthMaterial()
        : undefined;
    let material: Material;
    try {
      material = driver.buildThreeMaterial();
    } catch (error) {
      depthMaterial?.dispose();
      throw error;
    }
    /* Last of what can throw, so a failed build holds no lease on a shared geometry. */
    const mesh = new FXMesh(
      acquireGeometrySource(render.geometry, geometries),
      driver,
      material,
      depthMaterial,
      minQuality,
      world,
    );
    if (options.receiveShadow ?? false) {
      mesh.receiveShadow = true;
    }
    return mesh;
  }

  /** @internal Driven by {@link FXWorld.update}. */
  public onWorldTick(deltaTime: number, elapsedTime: number): void {
    this.advance(deltaTime, elapsedTime);
  }

  /**
   * @internal Draws the next frame `deltaTime` seconds on at clock `time`, at the current quality
   * level: from its world's tick, or from its owner's for a mesh in none.
   */
  public advance(deltaTime: number, time: number): void {
    const level = fxGetQuality();
    this.castShadow = this.depthMaterial !== undefined && qualityCastsShadow(level);
    (this.material as Material).visible = qualityReaches(level, this.minQuality);
    this.driver.advance(
      fillObjectDrawFrame(
        this.drawFrame,
        this.motionTracker,
        this,
        time,
        deltaTime,
        this.seed,
        qualityIndex(level),
      ),
    );
  }

  /**
   * @internal Readies its first draw for `FXEffect.compile`. Until {@link finishWarmUp} it is
   * drawn even outside the camera's view, so that what a graphics driver builds when a draw first
   * runs is built in the next frame that draws the scene it is in.
   */
  public startWarmUp(): void {
    if (this.destroyed || this.frustumCulledBeforeWarmUp !== undefined) {
      return;
    }
    this.frustumCulledBeforeWarmUp = this.frustumCulled;
    this.frustumCulled = false;
  }

  /** @internal Ends what {@link startWarmUp} started. */
  public finishWarmUp(): void {
    if (this.frustumCulledBeforeWarmUp === undefined) {
      return;
    }
    this.frustumCulled = this.frustumCulledBeforeWarmUp;
    this.frustumCulledBeforeWarmUp = undefined;
  }

  /** @internal Forgets the motion baseline: the next tick reads its pose as no motion (a timeline
   *  that jumps back to its start). */
  public resetMotion(): void {
    this.motionTracker.reset();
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
    this.world?.unregisterObject(this);
    this.geometryLease.release();
    (this.material as Material).dispose();
    if (this.depthMaterial !== undefined) {
      this.depthMaterial.dispose();
    }
    this.removeFromParent();
  }
}
