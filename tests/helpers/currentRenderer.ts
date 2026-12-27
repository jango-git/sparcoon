import type { Texture, WebGLRenderer } from "three";
import { DataTexture, REVISION, Vector2, WebGLRenderer as CurrentRenderer } from "three-current";

import { type MockGL, mockWebGL } from "./mockWebGL";

/** The part of the renderer's API the typings of the oldest supported three do not have. */
interface CurrentCopy {
  copyTextureToTexture(
    source: Texture,
    destination: Texture,
    region: null,
    position: Vector2,
  ): void;
}

interface RangedTexture {
  addUpdateRange(start: number, count: number): void;
}

export interface CurrentRendererOnMock {
  readonly renderer: WebGLRenderer;
  readonly gl: MockGL;
  /** The names of the parameters asked of the driver since the last call of {@link clearQueries}. */
  readonly queries: readonly string[];
  clearQueries(): void;
  /** Copies a small texture into a part of a larger one. */
  copyIntoTexture(): void;
  /** Uploads a range of a texture already on the GPU. */
  uploadRange(): void;
}

const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;

/** Above every enum of WebGL2 and its extensions. */
const FIRST_UNKNOWN_CONSTANT = 0x1000000;

/**
 * A real `WebGLRenderer` of the newest supported three around a {@link mockWebGL} context, for what
 * depends on three's own state caches. Constants and methods the mock lacks get a value of their
 * own and do nothing.
 */
export function currentRenderer(): CurrentRendererOnMock {
  const gl = mockWebGL();
  const queries: string[] = [];
  const canvas = Object.assign(gl.context.canvas, { width: 100, height: 100, style: {} });
  const context = completeContext(gl.context, queries);
  const renderer = new CurrentRenderer({ canvas: canvas as HTMLCanvasElement, context });

  const source = new DataTexture(new Uint8Array(4 * 8 * 8), 8, 8);
  const destination = new DataTexture(new Uint8Array(4 * 64 * 64), 64, 64);
  destination.needsUpdate = true;
  renderer.initTexture(destination);

  return {
    renderer,
    gl,
    queries,
    clearQueries: () => {
      queries.length = 0;
    },
    copyIntoTexture: () => {
      const copying = renderer as unknown as CurrentCopy;
      copying.copyTextureToTexture(source, destination, null, new Vector2());
    },
    uploadRange: () => {
      (destination as unknown as RangedTexture).addUpdateRange(0, 16);
      destination.needsUpdate = true;
      renderer.initTexture(destination);
    },
  };
}

/** The revision {@link currentRenderer} runs on. */
export const CURRENT_REVISION = Number.parseInt(REVISION, 10);

/** `context` with every constant and method, recording in `queries` what `getParameter` is asked. */
export function completeContext(
  context: WebGL2RenderingContext,
  queries: string[],
): WebGL2RenderingContext {
  const values = new Map<string, number>();
  const names = new Map<number, string>();
  const known = context as unknown as Record<string, unknown>;

  const constant = (name: string): number => {
    let value = (known[name] as number | undefined) ?? values.get(name);
    if (value === undefined) {
      value = FIRST_UNKNOWN_CONSTANT + values.size;
      values.set(name, value);
    }
    names.set(value, name);
    return value;
  };

  const getParameter = (parameter: number): unknown => {
    const name = names.get(parameter) ?? String(parameter);
    queries.push(name);
    switch (name) {
      case "VERSION":
        return "WebGL 2.0";
      case "SCISSOR_BOX":
      case "VIEWPORT":
        return [0, 0, 100, 100];
      default:
        return name.startsWith("UNPACK_") ? 0 : (context.getParameter(parameter) ?? 16);
    }
  };

  const additions: Readonly<Record<string, unknown>> = {
    getParameter,
    getContextAttributes: () => ({ alpha: true }),
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
  };

  return new Proxy(context, {
    get: (_target, key) => {
      if (typeof key !== "string") {
        return undefined;
      }
      if (CONSTANT_NAME.test(key)) {
        return constant(key);
      }
      return additions[key] ?? known[key] ?? (() => undefined);
    },
  });
}
