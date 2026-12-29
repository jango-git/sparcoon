import type { WebGLRenderer, WebGLRenderTarget } from "three";

/**
 * A stand-in WebGL2 context for the transform-feedback paths, which headless vitest has no real
 * context for. It records the JS side - which calls are made, in what order, with what arguments -
 * and cannot prove the GL calls behave correctly against a real driver.
 */

/** One recorded GL (or renderer) call. */
export interface MockGLCall {
  readonly name: string;
  /** The name of the uniform a `uniform*` call sets, when its location was looked up. */
  readonly uniform?: string;
  readonly args: readonly unknown[];
}

export interface MockGLOptions {
  /** The program fails to link. */
  readonly failLink?: boolean;
  /** Every shader fails to compile (`true`), or only the fragment shader. */
  readonly failCompile?: boolean | "fragment";
  /** MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS; the WebGL2 minimum, 64, by default. */
  readonly maxFeedbackComponents?: number;
  /** MAX_VERTEX_ATTRIBS; the WebGL2 minimum, 16, by default. */
  readonly maxVertexAttribs?: number;
  /** MAX_TEXTURE_SIZE; the WebGL2 minimum, 2048, by default. */
  readonly maxTextureSize?: number;
  /** MAX_VERTEX_TEXTURE_IMAGE_UNITS; the WebGL2 minimum, 16, by default. */
  readonly maxVertexTextureUnits?: number;
  /** MAX_3D_TEXTURE_SIZE. The WebGL2 minimum, 256, by default. */
  readonly max3DTextureSize?: number;
  /**
   * The context has `KHR_parallel_shader_compile`. Its programs then report their build as ended
   * only after {@link MockGL.finishBuilds}.
   */
  readonly parallelShaderCompile?: boolean;
}

export interface MockGL {
  /** The context to hand to code under test. */
  readonly context: WebGL2RenderingContext;
  /** Every call on the context and on the renderer built around it, in order. */
  readonly calls: MockGLCall[];
  /** The last value each named uniform was set to: a number, or the numbers of a vector or matrix. */
  readonly uniforms: Map<string, number | readonly number[]>;
  /** Buffers created and not deleted yet. */
  readonly liveBuffers: Set<unknown>;
  /** Textures created and not deleted yet. */
  readonly liveTextures: Set<unknown>;
  /** Framebuffers created and not deleted yet. */
  readonly liveFramebuffers: Set<unknown>;
  /** Ends the build of every program linked so far (see {@link MockGLOptions.parallelShaderCompile}). */
  finishBuilds(): void;
}

/** The renderer surface the transform-feedback code reads, around a {@link MockGL}. */
export interface MockRenderer {
  readonly renderer: WebGLRenderer;
  readonly gl: MockGL;
  /** What `renderer.getRenderTarget()` returns: the target being drawn into, `null` for none. */
  renderTarget: WebGLRenderTarget | null;
}

// The real WebGL2 enum values, so a recorded argument reads like the real call.
const CONSTANTS = {
  POINTS: 0x0000,
  FLOAT: 0x1406,
  ARRAY_BUFFER: 0x8892,
  DYNAMIC_DRAW: 0x88e8,
  MAX_VERTEX_ATTRIBS: 0x8869,
  FRAGMENT_SHADER: 0x8b30,
  VERTEX_SHADER: 0x8b31,
  COMPILE_STATUS: 0x8b81,
  LINK_STATUS: 0x8b82,
  INTERLEAVED_ATTRIBS: 0x8c8c,
  MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS: 0x8c8a,
  RASTERIZER_DISCARD: 0x8c89,
  TRANSFORM_FEEDBACK_BUFFER: 0x8c8e,
  COPY_READ_BUFFER: 0x8f36,
  COPY_WRITE_BUFFER: 0x8f37,
  ACTIVE_UNIFORMS: 0x8b86,
  ACTIVE_ATTRIBUTES: 0x8b89,
  FLOAT_VEC2: 0x8b50,
  INT_VEC2: 0x8b53,
  FLOAT_VEC3: 0x8b51,
  FLOAT_VEC4: 0x8b52,
  INT: 0x1404,
  FLOAT_MAT2: 0x8b5a,
  FLOAT_MAT3: 0x8b5b,
  FLOAT_MAT4: 0x8b5c,
  SAMPLER_2D: 0x8b5e,
  SAMPLER_3D: 0x8b5f,
  TEXTURE_2D: 0x0de1,
  TEXTURE_3D: 0x806f,
  TEXTURE0: 0x84c0,
  RGBA: 0x1908,
  RGBA32F: 0x8814,
  NEAREST: 0x2600,
  LINEAR: 0x2601,
  CLAMP_TO_EDGE: 0x812f,
  TEXTURE_MIN_FILTER: 0x2801,
  TEXTURE_MAG_FILTER: 0x2800,
  TEXTURE_WRAP_S: 0x2802,
  TEXTURE_WRAP_T: 0x2803,
  TEXTURE_WRAP_R: 0x8072,
  UNPACK_ALIGNMENT: 0x0cf5,
  UNPACK_FLIP_Y_WEBGL: 0x9240,
  UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
  MAX_TEXTURE_SIZE: 0x0d33,
  MAX_3D_TEXTURE_SIZE: 0x8073,
  MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c,
  RED: 0x1903,
  R8: 0x8229,
  UNSIGNED_BYTE: 0x1401,
  RED_INTEGER: 0x8d94,
  R32F: 0x822e,
  R32UI: 0x8236,
  UNSIGNED_INT: 0x1405,
  PIXEL_UNPACK_BUFFER: 0x88ec,
  UNPACK_ROW_LENGTH: 0x0cf2,
  UNPACK_SKIP_PIXELS: 0x0cf4,
  UNPACK_SKIP_ROWS: 0x0cf3,
  UNPACK_IMAGE_HEIGHT: 0x806e,
  UNPACK_SKIP_IMAGES: 0x806d,
  FRAMEBUFFER: 0x8d40,
  COLOR_ATTACHMENT0: 0x8ce0,
  BLEND: 0x0be2,
  DEPTH_TEST: 0x0b71,
  STENCIL_TEST: 0x0b90,
  SCISSOR_TEST: 0x0c11,
} as const;

// A declared uniform's type, as `getActiveUniform` reports it.
const UNIFORM_TYPES: Readonly<Record<string, number>> = {
  float: CONSTANTS.FLOAT,
  vec2: CONSTANTS.FLOAT_VEC2,
  vec3: CONSTANTS.FLOAT_VEC3,
  vec4: CONSTANTS.FLOAT_VEC4,
  int: CONSTANTS.INT,
  ivec2: CONSTANTS.INT_VEC2,
  mat2: CONSTANTS.FLOAT_MAT2,
  mat3: CONSTANTS.FLOAT_MAT3,
  mat4: CONSTANTS.FLOAT_MAT4,
  sampler2D: CONSTANTS.SAMPLER_2D,
  sampler3D: CONSTANTS.SAMPLER_3D,
};

/** `KHR_parallel_shader_compile`'s query. */
const COMPLETION_STATUS_KHR = 0x91b1;

// Calls with nothing to answer: recorded, and return nothing.
const RECORDED_ONLY = [
  "compileShader",
  "deleteShader",
  "transformFeedbackVaryings",
  "deleteProgram",
  "deleteVertexArray",
  "bufferData",
  "enableVertexAttribArray",
  "copyBufferSubData",
  "bufferSubData",
  "enable",
  "disable",
  "pixelStorei",
  "texParameteri",
  "texImage2D",
  "texStorage2D",
  "texSubImage2D",
  "texStorage3D",
  "texSubImage3D",
  "bindTexture",
  "activeTexture",
  "bindFramebuffer",
  "framebufferTexture2D",
  "viewport",
  "colorMask",
] as const;

// Uniform uploads of a value other than one number: recorded, and the value kept by name.
const VALUE_UPLOADS = [
  "uniform1fv",
  "uniform1iv",
  "uniform2fv",
  "uniform3fv",
  "uniform4fv",
  "uniform2iv",
  "uniform3iv",
  "uniform4iv",
  "uniformMatrix2fv",
  "uniformMatrix3fv",
  "uniformMatrix4fv",
] as const;

/** A uniform a shader declares, as `getActiveUniform` reports it. */
interface MockUniform {
  readonly name: string;
  readonly type: number;
  readonly size: number;
}

export function mockWebGL(options: MockGLOptions = {}): MockGL {
  const calls: MockGLCall[] = [];
  const uniforms = new Map<string, number | readonly number[]>();
  const liveBuffers = new Set<unknown>();
  const liveTextures = new Set<unknown>();
  const liveFramebuffers = new Set<unknown>();
  const uniformNames = new Map<unknown, string>();
  const shaderTypes = new Map<unknown, number>();
  // The uniforms each shader source declares, and the shaders of each program: a program's active
  // uniforms are those its shaders declare (none compiled away), an array as its `[0]` element.
  const shaderUniforms = new Map<unknown, MockUniform[]>();
  const programShaders = new Map<unknown, unknown[]>();
  const activeUniforms = (program: unknown): MockUniform[] => {
    const active: MockUniform[] = [];
    for (const shader of programShaders.get(program) ?? []) {
      for (const uniform of shaderUniforms.get(shader) ?? []) {
        if (!active.some((other) => other.name === uniform.name)) {
          active.push(uniform);
        }
      }
    }
    return active;
  };
  let nextId = 1;
  let contextLost = false;
  // The binding state a transform-feedback draw is checked against: each target's buffer, the
  // buffers each vertex array's inputs read, and the buffer feedback writes.
  const boundBuffers = new Map<unknown, unknown>();
  const vertexArrayInputs = new Map<unknown, Set<unknown>>();
  let vertexArray: unknown = null;
  let feedbackBuffer: unknown = null;
  let feedbackActive = false;
  const linkedPrograms = new Set<unknown>();
  const builtPrograms = new Set<unknown>();

  // A uniform's values are copied at the call, as WebGL reads them then: the caller may refill
  // the array after.
  const record = (name: string, args: readonly unknown[]): void => {
    calls.push({
      name,
      ...(name.startsWith("uniform") ? { uniform: uniformNames.get(args[0]) } : {}),
      args: name.startsWith("uniform")
        ? args.map((arg) =>
            Array.isArray(arg) || arg instanceof Float32Array ? Array.from(arg) : arg,
          )
        : args,
    });
  };
  const handle = (): { id: number } => ({ id: nextId++ });
  const setUniform = (location: unknown, value: unknown): void => {
    const name = uniformNames.get(location);
    if (name !== undefined) {
      uniforms.set(
        name,
        typeof value === "number" ? value : Array.from(value as ArrayLike<number>),
      );
    }
  };

  const context: Record<string, unknown> = {
    ...CONSTANTS,
    // Dispatch "webglcontextlost" on it to simulate a loss.
    canvas: (() => {
      const canvas = new EventTarget();
      canvas.addEventListener("webglcontextlost", () => {
        contextLost = true;
      });
      return canvas;
    })(),
    isContextLost: () => contextLost,
    getExtension: (name: string) =>
      name === "KHR_parallel_shader_compile" && options.parallelShaderCompile === true ? {} : null,
    linkProgram: (...args: unknown[]) => {
      record("linkProgram", args);
      linkedPrograms.add(args[0]);
    },
    getParameter: (name: number) => {
      if (name === CONSTANTS.MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS) {
        return options.maxFeedbackComponents ?? 64;
      }
      if (name === CONSTANTS.MAX_TEXTURE_SIZE) {
        return options.maxTextureSize ?? 2048;
      }
      if (name === CONSTANTS.MAX_VERTEX_TEXTURE_IMAGE_UNITS) {
        return options.maxVertexTextureUnits ?? 16;
      }
      if (name === CONSTANTS.MAX_3D_TEXTURE_SIZE) {
        return options.max3DTextureSize ?? 256;
      }
      return name === CONSTANTS.MAX_VERTEX_ATTRIBS ? (options.maxVertexAttribs ?? 16) : undefined;
    },
    createTexture: () => {
      const texture = handle();
      liveTextures.add(texture);
      return texture;
    },
    deleteTexture: (...args: unknown[]) => {
      record("deleteTexture", args);
      liveTextures.delete(args[0]);
    },
    createFramebuffer: () => {
      const framebuffer = handle();
      liveFramebuffers.add(framebuffer);
      return framebuffer;
    },
    deleteFramebuffer: (...args: unknown[]) => {
      record("deleteFramebuffer", args);
      liveFramebuffers.delete(args[0]);
    },
    createBuffer: () => {
      const buffer = handle();
      liveBuffers.add(buffer);
      return buffer;
    },
    deleteBuffer: (...args: unknown[]) => {
      record("deleteBuffer", args);
      liveBuffers.delete(args[0]);
    },
    createShader: (type: number) => {
      const shader = handle();
      shaderTypes.set(shader, type);
      return shader;
    },
    createProgram: handle,
    createVertexArray: handle,
    getShaderParameter: (...args: unknown[]) => {
      record("getShaderParameter", args);
      const shader = args[0];
      return !(
        options.failCompile === true ||
        (options.failCompile === "fragment" &&
          shaderTypes.get(shader) === CONSTANTS.FRAGMENT_SHADER)
      );
    },
    getShaderInfoLog: () => "mock compile failure",
    shaderSource: (...args: unknown[]) => {
      record("shaderSource", args);
      const declared: MockUniform[] = [];
      for (const match of String(args[1]).matchAll(
        /^\s*uniform\s+(?:\w+p\s+)?(\w+)\s+([\w$]+)(?:\[(\d+)\])?;/gm,
      )) {
        const type = UNIFORM_TYPES[match[1]];
        if (type !== undefined) {
          const size = match[3] === undefined ? 1 : Number(match[3]);
          declared.push({ name: size > 1 ? `${match[2]}[0]` : match[2], type, size });
        }
      }
      shaderUniforms.set(args[0], declared);
    },
    attachShader: (...args: unknown[]) => {
      record("attachShader", args);
      programShaders.set(args[0], [...(programShaders.get(args[0]) ?? []), args[1]]);
    },
    getProgramParameter: (...args: unknown[]) => {
      record("getProgramParameter", args);
      const [program, name] = args;
      switch (name) {
        case COMPLETION_STATUS_KHR:
          return options.parallelShaderCompile !== true || builtPrograms.has(program);
        case CONSTANTS.ACTIVE_UNIFORMS:
          return activeUniforms(program).length;
        case CONSTANTS.ACTIVE_ATTRIBUTES:
          return 0;
        default:
          return !(options.failLink ?? false);
      }
    },
    getActiveUniform: (program: unknown, index: number) => activeUniforms(program)[index] ?? null,
    getProgramInfoLog: () => "mock link failure",
    getUniformLocation: (_program: unknown, name: string) => {
      record("getUniformLocation", [_program, name]);
      const location = handle();
      uniformNames.set(location, name);
      return location;
    },
    bindBuffer: (...args: unknown[]) => {
      record("bindBuffer", args);
      boundBuffers.set(args[0], args[1]);
    },
    bindVertexArray: (...args: unknown[]) => {
      record("bindVertexArray", args);
      vertexArray = args[0];
    },
    vertexAttribPointer: (...args: unknown[]) => {
      record("vertexAttribPointer", args);
      if (vertexArray !== null) {
        const inputs = vertexArrayInputs.get(vertexArray) ?? new Set();
        inputs.add(boundBuffers.get(CONSTANTS.ARRAY_BUFFER));
        vertexArrayInputs.set(vertexArray, inputs);
      }
    },
    bindBufferBase: (...args: unknown[]) => {
      record("bindBufferBase", args);
      if (args[0] === CONSTANTS.TRANSFORM_FEEDBACK_BUFFER) {
        feedbackBuffer = args[2];
      }
    },
    bindBufferRange: (...args: unknown[]) => {
      record("bindBufferRange", args);
      if (args[0] === CONSTANTS.TRANSFORM_FEEDBACK_BUFFER) {
        feedbackBuffer = args[2];
      }
    },
    beginTransformFeedback: (...args: unknown[]) => {
      record("beginTransformFeedback", args);
      feedbackActive = true;
    },
    endTransformFeedback: (...args: unknown[]) => {
      record("endTransformFeedback", args);
      feedbackActive = false;
    },
    /**
     * Throws where WebGL fails a draw with INVALID_OPERATION: transform feedback writes a buffer
     * that is also bound to another target or read by the bound vertex array.
     */
    drawArrays: (...args: unknown[]) => {
      record("drawArrays", args);
      if (!feedbackActive || feedbackBuffer === null) {
        return;
      }
      for (const [target, buffer] of boundBuffers) {
        if (buffer === feedbackBuffer) {
          throw new Error(
            `INVALID_OPERATION: the feedback buffer is also bound to target ${String(target)}`,
          );
        }
      }
      if (vertexArrayInputs.get(vertexArray)?.has(feedbackBuffer) === true) {
        throw new Error("INVALID_OPERATION: the feedback buffer is also a vertex input");
      }
    },
    uniform1i: (...args: unknown[]) => {
      record("uniform1i", args);
      setUniform(args[0], args[1] as number);
    },
    uniform1f: (...args: unknown[]) => {
      record("uniform1f", args);
      setUniform(args[0], args[1] as number);
    },
  };
  for (const name of RECORDED_ONLY) {
    context[name] = (...args: unknown[]): void => {
      record(name, args);
    };
  }
  for (const name of VALUE_UPLOADS) {
    context[name] = (...args: unknown[]): void => {
      record(name, args);
      setUniform(args[0], args[args.length - 1]);
    };
  }

  return {
    context: context as unknown as WebGL2RenderingContext,
    calls,
    uniforms,
    liveBuffers,
    liveTextures,
    liveFramebuffers,
    finishBuilds: () => {
      for (const program of linkedPrograms) {
        builtPrograms.add(program);
      }
    },
  };
}

/**
 * A WebGL2 renderer around a fresh {@link mockWebGL} context, reporting no device limits. Its own
 * calls are recorded as `state.<method>` and `resetState`.
 */
export function mockRenderer(options: MockGLOptions = {}): MockRenderer {
  const gl = mockWebGL(options);
  // three's per-object store (`renderer.properties`).
  const store = new WeakMap<object, Record<string, unknown>>();
  const properties = (object: object): Record<string, unknown> => {
    let entry = store.get(object);
    if (entry === undefined) {
      entry = {};
      store.set(object, entry);
    }
    return entry;
  };
  const renderer = {
    isWebGLRenderer: true,
    capabilities: { isWebGL2: true },
    getContext: () => gl.context,
    state: {
      useProgram: (program: unknown) => {
        gl.calls.push({ name: "state.useProgram", args: [program] });
      },
      activeTexture: (slot: unknown) => {
        gl.calls.push({ name: "state.activeTexture", args: [slot] });
      },
      bindTexture: (type: unknown, texture: unknown) => {
        gl.calls.push({ name: "state.bindTexture", args: [type, texture] });
      },
      unbindTexture: () => {
        gl.calls.push({ name: "state.unbindTexture", args: [] });
      },
    },
    resetState: () => {
      gl.calls.push({ name: "resetState", args: [] });
    },
    properties: { get: (object: object) => properties(object) },
    getRenderTarget: () => mock.renderTarget,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget: (target: WebGLRenderTarget | null) => {
      gl.calls.push({ name: "setRenderTarget", args: [target] });
      mock.renderTarget = target;
    },
    compile: () => new Set(),
    compileAsync: () => Promise.resolve(),
  };
  const mock: MockRenderer = {
    renderer: renderer as unknown as WebGLRenderer,
    gl,
    renderTarget: null,
  };
  return mock;
}

/** The recorded calls named `name`, in order. */
export function callsNamed(gl: MockGL, name: string): MockGLCall[] {
  return gl.calls.filter((call) => call.name === name);
}
