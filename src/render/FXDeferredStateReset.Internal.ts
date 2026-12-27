import type { WebGLRenderer } from "three";

/**
 * The renderers whose three state raw GL calls left stale. Nothing draws between two GPU passes of
 * one tick, so each is reset once per tick, not once per pass. Renderers are shared by every world,
 * so the set is too.
 */
const owing = new Set<WebGLRenderer>();

/** The unpack parameters three tracks from r184 on. */
interface FXPixelStoreState {
  pixelStorei?(name: number, value: number): void;
}

/** @internal Marks `renderer`'s three state stale until {@link flushStateResets}. */
export function deferStateReset(renderer: WebGLRenderer): void {
  owing.add(renderer);
}

/** @internal Resets every renderer marked since the last flush; call before anything draws. */
export function flushStateResets(): void {
  for (const renderer of owing) {
    resetThreeState(renderer);
  }
  owing.clear();
}

/**
 * @internal Makes three's state match the WebGL2 context of `renderer` again after raw GL calls:
 * `resetState()` is the only public way to correct three's vertex array cache. The render target
 * stays set, which `resetState()` alone would drop.
 */
export function resetThreeState(renderer: WebGLRenderer): void {
  const target = renderer.getRenderTarget();
  const face = renderer.getActiveCubeFace();
  const level = renderer.getActiveMipmapLevel();
  renderer.resetState();
  restoreUnpackParameters(renderer);
  renderer.setRenderTarget(target, face, level);
}

/**
 * Tells three the unpack parameters `resetState()` set to 0 and forgot. Otherwise three asks the
 * driver for them on its next partial texture upload and waits for the answer.
 */
function restoreUnpackParameters(renderer: WebGLRenderer): void {
  const state = renderer.state as FXPixelStoreState;
  if (state.pixelStorei === undefined) {
    return;
  }
  const gl = renderer.getContext() as WebGL2RenderingContext;
  state.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  state.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, 0);
  state.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
  state.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  state.pixelStorei(gl.UNPACK_SKIP_IMAGES, 0);
}
