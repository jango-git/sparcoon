import type { Camera, Material, Object3D, WebGLRenderer } from "three";

import type { FXProgramBuild } from "./FXProgramBuild.Internal.js";

/**
 * `compile` of three r158 and later, which added `compileAsync`, the target scene and the returned
 * materials together. The peer range still admits r157, whose `@types/three` this package builds
 * against.
 */
type FXCompileWithTargetScene = (
  object: Object3D,
  camera: Camera,
  targetScene: Object3D | null,
) => Set<Material>;

/** The part of a three program a {@link FXThreeProgramBuild} reads. */
interface FXThreeProgram {
  /** Whether the build has ended, always `true` without `KHR_parallel_shader_compile`. */
  isReady(): boolean;
  /** Reads the program's uniforms, waiting for the link on the first call. */
  getUniforms(): unknown;
}

/** Programs a wait has already linked, which no later wait waits for again. */
const linkedPrograms = new WeakSet<FXThreeProgram>();

/**
 * @internal Builds three's programs for every material under `object`, lit by `scene`, for the
 * render target set on the renderer. Returns what to wait for before they can be drawn without
 * waiting for the driver, which is nothing on r157, as it builds them in the call.
 */
export function compilePrograms(
  renderer: WebGLRenderer,
  object: Object3D,
  camera: Camera,
  scene: Object3D | undefined,
): FXProgramBuild[] {
  if (!("compileAsync" in renderer)) {
    /* r157 takes no target scene, so `object` must already be in `scene`. */
    renderer.compile(scene ?? object, camera);
    return [];
  }
  const compile = renderer.compile as unknown as FXCompileWithTargetScene;
  const materials = compile.call(renderer, object, camera, scene ?? null);
  const gl = renderer.getContext();
  const parallelCompile = gl.getExtension("KHR_parallel_shader_compile") !== null;
  return [...materials].map(
    (material) => new FXThreeProgramBuild(renderer, gl, material, parallelCompile),
  );
}

/**
 * The build of the program three draws a material with. A material disposed meanwhile, or a lost
 * context, leaves nothing to wait for.
 */
class FXThreeProgramBuild implements FXProgramBuild {
  private read = false;

  /** `parallelCompile` says whether `gl` has `KHR_parallel_shader_compile`. */
  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly gl: WebGLRenderingContext | WebGL2RenderingContext,
    private readonly material: Material,
    private readonly parallelCompile: boolean,
  ) {}

  public get settled(): boolean {
    if (this.read || this.gl.isContextLost()) {
      return true;
    }
    const program = this.program;
    if (program === undefined || linkedPrograms.has(program)) {
      return true;
    }
    return this.parallelCompile && program.isReady();
  }

  public get building(): boolean {
    return this.parallelCompile && !this.settled;
  }

  /** `undefined` once the material is disposed. */
  private get program(): FXThreeProgram | undefined {
    const properties = this.renderer.properties.get(this.material) as {
      currentProgram?: FXThreeProgram;
    };
    return properties.currentProgram;
  }

  public resolve(): void {
    const program = this.program;
    if (!this.settled && program !== undefined) {
      program.getUniforms();
      linkedPrograms.add(program);
    }
    this.read = true;
  }
}
