import type { FXKernelUniformValue } from "../artifact/FXArtifact.js";

/** Uploads `value` to the uniform at `location`, by the type its program declares. */
type FXUniformUpload = (
  gl: WebGL2RenderingContext,
  location: WebGLUniformLocation,
  value: FXKernelUniformValue,
) => void;

/**
 * @internal A uniform of a built program, uploaded by the type the program declares it as, and only
 * when its value differs from the one the program holds. A number sets a single value, an array a
 * vector, a matrix (column-major) or an array of them.
 */
export class FXProgramUniform {
  /** The value uploaded last: its numbers, `length` of them. */
  private readonly last: number[] = [];
  /** How many numbers {@link last} holds: 0 for a number, -1 before the first upload. */
  private length = -1;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly location: WebGLUniformLocation,
    private readonly upload: FXUniformUpload,
  ) {}

  /** Uploads `value` unless the program holds it already. */
  public set(value: FXKernelUniformValue): void {
    const { last } = this;
    if (typeof value === "number") {
      if (this.length === 0 && last[0] === value) {
        return;
      }
      this.length = 0;
      last[0] = value;
    } else {
      const length = value.length;
      if (length === this.length) {
        let index = 0;
        while (index < length && last[index] === value[index]) {
          index += 1;
        }
        if (index === length) {
          return;
        }
      }
      this.length = length;
      for (let index = 0; index < length; index += 1) {
        last[index] = value[index];
      }
    }
    this.upload(this.gl, this.location, value);
  }
}

/**
 * @internal The active uniforms of a built program, by name (an array by its name without `[0]`),
 * read once. A program keeps its uniform values whichever user set them, so every user of the
 * program sets them through this one table.
 */
export class FXProgramUniforms {
  private readonly byName = new Map<string, FXProgramUniform>();

  constructor(gl: WebGL2RenderingContext, program: WebGLProgram) {
    const uploads = uploadsByType(gl);
    const count = (gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number | null) ?? 0;
    for (let index = 0; index < count; index += 1) {
      const info = gl.getActiveUniform(program, index);
      if (info === null) {
        continue;
      }
      const name = info.name.endsWith("[0]") ? info.name.slice(0, -3) : info.name;
      const upload = uploads.get(info.type);
      const location = gl.getUniformLocation(program, name);
      if (upload !== undefined && location !== null) {
        this.byName.set(name, new FXProgramUniform(gl, location, upload));
      }
    }
  }

  /** The uniform `name`; `undefined` when the program does not use it (compiled away). */
  public get(name: string): FXProgramUniform | undefined {
    return this.byName.get(name);
  }
}

type FXVectorUpload =
  "uniform2fv" | "uniform3fv" | "uniform4fv" | "uniform2iv" | "uniform3iv" | "uniform4iv";
type FXMatrixUpload = "uniformMatrix2fv" | "uniformMatrix3fv" | "uniformMatrix4fv";

const vector =
  (method: FXVectorUpload): FXUniformUpload =>
  (gl, location, value): void => {
    gl[method](location, value as number[]);
  };

const matrix =
  (method: FXMatrixUpload): FXUniformUpload =>
  (gl, location, value): void => {
    gl[method](location, false, value as number[]);
  };

const integer: FXUniformUpload = (gl, location, value): void => {
  if (typeof value === "number") {
    gl.uniform1i(location, value);
  } else {
    gl.uniform1iv(location, value as number[]);
  }
};

const float: FXUniformUpload = (gl, location, value): void => {
  if (typeof value === "number") {
    gl.uniform1f(location, value);
  } else {
    gl.uniform1fv(location, value);
  }
};

function uploadsByType(gl: WebGL2RenderingContext): Map<number, FXUniformUpload> {
  return new Map<number, FXUniformUpload>([
    [gl.FLOAT, float],
    [gl.FLOAT_VEC2, vector("uniform2fv")],
    [gl.FLOAT_VEC3, vector("uniform3fv")],
    [gl.FLOAT_VEC4, vector("uniform4fv")],
    [gl.INT, integer],
    [gl.INT_VEC2, vector("uniform2iv")],
    [gl.INT_VEC3, vector("uniform3iv")],
    [gl.INT_VEC4, vector("uniform4iv")],
    [gl.BOOL, integer],
    [gl.FLOAT_MAT2, matrix("uniformMatrix2fv")],
    [gl.FLOAT_MAT3, matrix("uniformMatrix3fv")],
    [gl.FLOAT_MAT4, matrix("uniformMatrix4fv")],
    ...[
      gl.SAMPLER_2D,
      gl.SAMPLER_3D,
      gl.SAMPLER_CUBE,
      gl.SAMPLER_2D_ARRAY,
      gl.INT_SAMPLER_2D,
      gl.INT_SAMPLER_3D,
      gl.INT_SAMPLER_CUBE,
      gl.INT_SAMPLER_2D_ARRAY,
      gl.UNSIGNED_INT_SAMPLER_2D,
      gl.UNSIGNED_INT_SAMPLER_3D,
      gl.UNSIGNED_INT_SAMPLER_CUBE,
      gl.UNSIGNED_INT_SAMPLER_2D_ARRAY,
    ].map((type): [number, FXUniformUpload] => [type, integer]),
  ]);
}
