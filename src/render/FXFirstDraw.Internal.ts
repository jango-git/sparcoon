import { Mesh, type Object3D, type WebGLRenderer } from "three";

/** The per-object hooks three calls around every draw of a mesh, before and after it. */
export type FXDrawHookName = "onBeforeRender" | "onAfterRender";

/**
 * @internal Calls `callback` with the renderer of the first draw of any mesh under `object`, from
 * that mesh's `hook`, then takes the hook off every mesh. A hook a mesh had of its own is called
 * first and put back, and one set in the meantime stays. When `callback` throws, the hooks stay, so
 * the next draw calls it again. Returns a function that takes the hooks off without calling it.
 */
export function onFirstDraw(
  object: Object3D,
  hook: FXDrawHookName,
  callback: (renderer: WebGLRenderer) => void,
): () => void {
  const hooks = new Map<
    Object3D,
    { readonly ours: Object3D[FXDrawHookName]; readonly own: Object3D[FXDrawHookName] | undefined }
  >();
  const unhook = (): void => {
    for (const [mesh, { ours, own }] of hooks) {
      if (mesh[hook] !== ours) {
        continue;
      }
      if (own === undefined) {
        Reflect.deleteProperty(mesh, hook);
      } else {
        mesh[hook] = own;
      }
    }
    hooks.clear();
  };
  object.traverse((mesh) => {
    if (!(mesh instanceof Mesh)) {
      return;
    }
    const own = Object.prototype.hasOwnProperty.call(mesh, hook) ? mesh[hook] : undefined;
    const ours: Object3D[FXDrawHookName] = (...args) => {
      own?.apply(mesh, args);
      callback(args[0]);
      unhook();
    };
    hooks.set(mesh, { ours, own });
    mesh[hook] = ours;
  });
  return unhook;
}
