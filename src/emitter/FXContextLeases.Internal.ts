import { type FXLease, FXSharedLeases } from "../miscellaneous/FXSharedLeases.Internal.js";

/**
 * @internal One holder's claim on a GL resource shared by every holder of the same key on the same
 * context: made on the first claim, deleted when the last claim is released.
 */
export type FXContextLease<R> = FXLease<R>;

/**
 * @internal GL resources shared by key within each context. A lost context takes its resources
 * with it, so they are forgotten: a context restored under the same object makes them anew.
 */
export class FXContextLeases<K, R> {
  private readonly leasesByContext = new WeakMap<WebGL2RenderingContext, FXSharedLeases<K, R>>();

  /** `dispose` deletes a resource no claim holds any longer. */
  constructor(private readonly dispose: (gl: WebGL2RenderingContext, resource: R) => void) {}

  /** A claim on the resource of `key` on `gl`, made by `create` when there is none yet. */
  public acquire(gl: WebGL2RenderingContext, key: K, create: () => R): FXContextLease<R> {
    return this.leasesOf(gl).acquire(key, create);
  }

  private leasesOf(gl: WebGL2RenderingContext): FXSharedLeases<K, R> {
    const known = this.leasesByContext.get(gl);
    if (known !== undefined) {
      return known;
    }
    const leases = new FXSharedLeases<K, R>((resource) => {
      this.dispose(gl, resource);
    });
    this.leasesByContext.set(gl, leases);
    gl.canvas.addEventListener("webglcontextlost", () => {
      leases.forget();
    });
    return leases;
  }
}
