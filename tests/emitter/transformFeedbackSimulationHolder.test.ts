import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  DepthTexture,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Skeleton,
  SkinnedMesh,
  Vector2,
  WebGLRenderTarget,
} from "three";
import { describe, expect, it, vi } from "vitest";

import type { FXAttributeDecl, FXParticleKernelArtifact } from "../../src/artifact/FXArtifact";
import {
  FX_TRANSFORM_FEEDBACK_CAPACITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_DELTA_TIME_UNIFORM,
  FX_TRANSFORM_FEEDBACK_INVERSE_VIEW_PROJECTION_UNIFORM,
  FX_TRANSFORM_FEEDBACK_QUALITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_RAND_SEED_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_FRAME_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_ID_BASE_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_COUNT_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_START_UNIFORM,
  FX_TRANSFORM_FEEDBACK_VIEW_PROJECTION_UNIFORM,
} from "../../src/behaviorTransformFeedbackLayout";
import { FXCameraView } from "../../src/emitter/FXCameraView.Internal";
import { FXObjectPoseRegistry } from "../../src/emitter/FXObjectPose.Internal";
import type { FXSurfaceTables } from "../../src/emitter/FXSurfaceTable.Internal";
import { FXTransformFeedbackSimulationHolder } from "../../src/emitter/FXTransformFeedbackSimulationHolder";
import type { FXVolumeTable } from "../../src/emitter/FXVolumeTable.Internal";
import { FXTransformFeedbackParticle } from "../../src/instancedParticle/FXTransformFeedbackParticle";
import { fxSetCameraDepth } from "../../src/render/FXCameraDepth";
import { flushStateResets } from "../../src/render/FXDeferredStateReset.Internal";
import { IDENTITY_EMITTER_TRANSFORM, NOTHING_INHERITED } from "../helpers/artifacts";
import { kernelUniforms, kernelVertexSource } from "../helpers/kernelUniforms";
import { callsNamed, type MockRenderer, mockRenderer } from "../helpers/mockWebGL";
import { allViews } from "../helpers/slots";

const POSITION: readonly FXAttributeDecl[] = [{ name: "position", components: 3 }];

/** The tables of a surface of two triangles over three vertices. */
const surfaceTables = (): FXSurfaceTables => ({
  triangles: { data: new Float32Array(5 * 4), texels: 5 },
  vertices: { data: new Float32Array(3 * 4), texels: 3 },
});

/** The poses of the meshes of the scene the holders of these tests sample. */
const poses = new FXObjectPoseRegistry();

// The mock context proves the JS-side orchestration: call order (useProgram before bindVertexArray,
// RASTERIZER_DISCARD and transform feedback strictly bracketing the draw, three's state reset owed), the
// per-tick rand-seed advance, and that the buffer pair swaps exactly once per tick.

function baseQuad(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(12), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(8), 2));
  geometry.setAttribute("normal", new BufferAttribute(new Float32Array(12), 3));
  return geometry;
}

/** A mesh laid out the way `holder`'s kernel writes, every slot field a float varying. */
function meshFor(
  mock: MockRenderer,
  holder: FXTransformFeedbackSimulationHolder,
): FXTransformFeedbackParticle {
  return new FXTransformFeedbackParticle(
    mock.gl.context,
    holder.slot,
    allViews(holder.slot),
    16,
    new MeshBasicMaterial(),
    baseQuad(),
  );
}

function minimalArtifact(): FXParticleKernelArtifact {
  return {
    vertexSource: kernelVertexSource(),
    fragmentSource: "#version 300 es\nvoid main(){}",
    buffers: [{ name: "position", stride: 3 }],
    transformFeedbackVaryings: ["out_position"],
    bindings: {},
  };
}

describe("FXTransformFeedbackSimulationHolder", () => {
  it("declares transformFeedbackVaryings before linking the program", () => {
    const mock = mockRenderer();
    const { calls } = mock.gl;
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    try {
      const names = calls.map((call) => call.name);
      expect(names.indexOf("transformFeedbackVaryings")).toBeLessThan(names.indexOf("linkProgram"));
    } finally {
      holder.destroy();
    }
  });

  it("captures the kernel's outputs interleaved into one buffer", () => {
    const mock = mockRenderer();
    const { calls } = mock.gl;
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    try {
      const varyings = calls.find((call) => call.name === "transformFeedbackVaryings");
      expect(varyings?.args.slice(1)).toEqual([
        ["out_position"],
        mock.gl.context.INTERLEAVED_ATTRIBS,
      ]);
    } finally {
      holder.destroy();
    }
  });

  it("reads no status, log or uniform of the program until its first pass", () => {
    const mock = mockRenderer();
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const mesh = meshFor(mock, holder);
    try {
      for (const name of ["getShaderParameter", "getProgramParameter", "getUniformLocation"]) {
        expect(callsNamed(mock.gl, name)).toEqual([]);
      }
      holder.tick(
        mesh,
        1 / 60,
        { start: 0, count: 0 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
      expect(callsNamed(mock.gl, "getProgramParameter").length).toBeGreaterThan(0);
      expect(callsNamed(mock.gl, "getUniformLocation").length).toBeGreaterThan(0);
      expect(callsNamed(mock.gl, "drawArrays")).toHaveLength(1);
    } finally {
      holder.destroy();
      flushStateResets();
    }
  });

  it.each([
    ["the vertex shader", true],
    ["the fragment shader", "fragment"],
  ] as const)(
    "runs no pass when %s fails to compile, logging the failure once",
    (_shader, failCompile) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const mock = mockRenderer({ failCompile });
      const holder = new FXTransformFeedbackSimulationHolder(
        mock.renderer,
        minimalArtifact(),
        poses,
      );
      const mesh = meshFor(mock, holder);
      try {
        expect(holder.program.failure).toBeUndefined();
        holder.tick(
          mesh,
          1 / 60,
          { start: 0, count: 1 },
          IDENTITY_EMITTER_TRANSFORM,
          NOTHING_INHERITED,
        );
        expect(holder.program.failure).toBe("mock compile failure");
        holder.spawn(mesh, { start: 0, count: 1 }, IDENTITY_EMITTER_TRANSFORM, NOTHING_INHERITED);
        expect(callsNamed(mock.gl, "drawArrays")).toEqual([]);
        expect(callsNamed(mock.gl, "deleteShader")).toHaveLength(2);
        expect(error).toHaveBeenCalledTimes(1);
      } finally {
        holder.destroy();
        error.mockRestore();
      }
    },
  );

  it("refuses a kernel whose slot does not fit this GPU, before touching GL", () => {
    const twoBuffers: FXParticleKernelArtifact = {
      ...minimalArtifact(),
      buffers: [
        { name: "position", stride: 3 },
        { name: "lifecycle", stride: 3 },
      ],
      transformFeedbackVaryings: ["out_position", "out_lifecycle"],
    };
    const tooManyComponents = mockRenderer({ maxFeedbackComponents: 5 });
    expect(
      () => new FXTransformFeedbackSimulationHolder(tooManyComponents.renderer, twoBuffers, poses),
    ).toThrow(/writes 6 components per particle.*at most 5/);
    const tooManyInputs = mockRenderer({ maxVertexAttribs: 1 });
    expect(
      () => new FXTransformFeedbackSimulationHolder(tooManyInputs.renderer, twoBuffers, poses),
    ).toThrow(/reads 2 buffers.*1 vertex inputs/);
    // A slot past WebGL's 255-byte vertex stride: 64 floats (within the 64 components) is 256 bytes.
    const wide: FXParticleKernelArtifact = {
      ...minimalArtifact(),
      buffers: Array.from({ length: 16 }, (_, index) => ({ name: `b${String(index)}`, stride: 4 })),
      transformFeedbackVaryings: Array.from({ length: 16 }, (_, index) => `out_b${String(index)}`),
    };
    const roomy = mockRenderer({ maxVertexAttribs: 32 });
    expect(() => new FXTransformFeedbackSimulationHolder(roomy.renderer, wide, poses)).toThrow(
      /256 bytes.*at most 255/,
    );
    expect(callsNamed(tooManyComponents.gl, "linkProgram")).toEqual([]);
  });

  it("reads every slot field from the one read buffer, at its own offset, with the slot as stride", () => {
    const mock = mockRenderer();
    const { calls } = mock.gl;
    const artifact: FXParticleKernelArtifact = {
      ...minimalArtifact(),
      buffers: [
        { name: "position", stride: 3 },
        { name: "lifecycle", stride: 3 },
        { name: "glow", stride: 1 },
      ],
      transformFeedbackVaryings: ["out_position", "out_lifecycle", "out_glow"],
    };
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, artifact, poses);
    const mesh = meshFor(mock, holder);
    try {
      calls.length = 0;
      holder.tick(
        mesh,
        1 / 60,
        { start: 0, count: 0 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
      const pointers = calls
        .filter((call) => call.name === "vertexAttribPointer")
        .map((call) => [call.args[0], call.args[1], call.args[4], call.args[5]]);
      // [location, components, stride bytes, offset bytes]
      expect(pointers).toEqual([
        [0, 3, 28, 0],
        [1, 3, 28, 12],
        [2, 1, 28, 24],
      ]);
      const feedback = calls.filter((call) => call.name === "bindBufferBase");
      expect(feedback.map((call) => call.args.slice(1))).toEqual([
        [0, mesh.readBuffer()], // the write half then, swapped to read since
        [0, null],
      ]);
    } finally {
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("brackets the draw with beginTransformFeedback/endTransformFeedback and RASTERIZER_DISCARD, in order", () => {
    const mock = mockRenderer();
    const { calls } = mock.gl;
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const mesh = meshFor(mock, holder);
    try {
      calls.length = 0;
      holder.tick(
        mesh,
        1 / 60,
        { start: 0, count: 4 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );

      const names = calls.map((call) => call.name);
      const enableIndex = names.indexOf("enable");
      const beginIndex = names.indexOf("beginTransformFeedback");
      const drawIndex = names.indexOf("drawArrays");
      const endIndex = names.indexOf("endTransformFeedback");
      const disableIndex = names.indexOf("disable");
      const resetIndex = names.indexOf("resetState");

      expect(enableIndex).toBeLessThan(beginIndex);
      expect(beginIndex).toBeLessThan(drawIndex);
      expect(drawIndex).toBeLessThan(endIndex);
      expect(endIndex).toBeLessThan(disableIndex);
      // Owed, not made: the world resets once its whole tick is done.
      expect(resetIndex).toBe(-1);
      flushStateResets();
      expect(callsNamed(mock.gl, "resetState")).toHaveLength(1);

      // The program is bound through the renderer's own cache-aware setter, never raw
      // gl.useProgram - and before the (raw) VAO bind, since attribute setup depends on it.
      const useProgramIndex = names.indexOf("state.useProgram");
      const bindVaoIndex = names.indexOf("bindVertexArray");
      expect(useProgramIndex).toBeGreaterThanOrEqual(0);
      expect(useProgramIndex).toBeLessThan(bindVaoIndex);
    } finally {
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("passes the quality level it simulates at", () => {
    const mock = mockRenderer();
    const { uniforms } = mock.gl;
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const mesh = meshFor(mock, holder);
    try {
      holder.quality = 1;
      holder.tick(
        mesh,
        1 / 30,
        { start: 0, count: 0 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_QUALITY_UNIFORM)).toBe(1);
    } finally {
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("advances the rand seed every tick and passes through dt/spawn-range uniforms", () => {
    const mock = mockRenderer();
    const { uniforms } = mock.gl;
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const mesh = meshFor(mock, holder);
    try {
      holder.tick(
        mesh,
        1 / 30,
        { start: 5, count: 2 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_RAND_SEED_UNIFORM)).toBe(1);
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_DELTA_TIME_UNIFORM)).toBe(1 / 30);
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_START_UNIFORM)).toBe(5);
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_COUNT_UNIFORM)).toBe(2);
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_CAPACITY_UNIFORM)).toBe(16);
      // No particle spawned yet this emitter's whole lifetime, so the base an id offsets from
      // this first tick's births is still zero.
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_SPAWN_ID_BASE_UNIFORM)).toBe(0);

      holder.tick(
        mesh,
        1 / 30,
        { start: 5, count: 2 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
      // A fresh, different seed the very next tick - never the same draw twice in a row.
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_RAND_SEED_UNIFORM)).toBe(2);
      // Advanced by the previous tick's spawn count (2) - never reset between ticks.
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_SPAWN_ID_BASE_UNIFORM)).toBe(2);
    } finally {
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("swaps the pair exactly once per tick, after the draw completes", () => {
    const mock = mockRenderer();
    const artifact: FXParticleKernelArtifact = {
      ...minimalArtifact(),
      buffers: [
        { name: "position", stride: 3 },
        { name: "lifecycle", stride: 3 },
      ],
      transformFeedbackVaryings: ["out_position", "out_lifecycle"],
    };
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, artifact, poses);
    const mesh = meshFor(mock, holder);
    try {
      const readBefore = mesh.readBuffer();
      const writeBefore = mesh.writeBuffer();

      holder.tick(
        mesh,
        1 / 60,
        { start: 0, count: 0 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );

      // Flipped: the half just written is now the one read.
      expect(mesh.readBuffer()).toBe(writeBefore);
      expect(mesh.writeBuffer()).toBe(readBefore);
    } finally {
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("alternates cleanly across many ticks (A->B->A->B), never drifting to a third buffer", () => {
    // Only two physical WebGLBuffers ever exist for the state (FXTransformFeedbackParticle
    // never allocates a third) - this proves the swap is a genuine two-state flip sustained over
    // real usage, not something that happens to work once and then leaks/allocates further.
    const mock = mockRenderer();
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const mesh = meshFor(mock, holder);
    try {
      const bufferA = mesh.readBuffer();
      const bufferB = mesh.writeBuffer();

      for (let tick = 0; tick < 6; tick += 1) {
        const expectedRead = tick % 2 === 0 ? bufferB : bufferA;
        holder.tick(
          mesh,
          1 / 60,
          { start: 0, count: 0 },
          IDENTITY_EMITTER_TRANSFORM,
          NOTHING_INHERITED,
        );
        expect(mesh.readBuffer()).toBe(expectedRead);
        // The two physical buffers are always exactly {bufferA, bufferB} - read and write are
        // never simultaneously the same buffer, and never a buffer outside this original pair.
        expect(new Set([mesh.readBuffer(), mesh.writeBuffer()])).toEqual(
          new Set([bufferA, bufferB]),
        );
      }
    } finally {
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("spawn() seeds only its range: releases transform feedback before copying, never swaps", () => {
    const mock = mockRenderer();
    const { calls, uniforms } = mock.gl;
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const mesh = meshFor(mock, holder);
    try {
      const read = mesh.readBuffer();
      const write = mesh.writeBuffer();
      calls.length = 0;
      holder.spawn(mesh, { start: 3, count: 4 }, IDENTITY_EMITTER_TRANSFORM, NOTHING_INHERITED);

      const names = calls.map((call) => call.name);
      // Captured into the write half at the range's own offset...
      const range = calls.find((call) => call.name === "bindBufferRange");
      expect(range?.args.slice(2)).toEqual([write, 3 * 12, 4 * 12]);
      expect(calls.find((call) => call.name === "drawArrays")?.args.slice(1)).toEqual([3, 4]);
      // ...released from transform feedback before it is copied into the read half.
      const releaseIndex = names.lastIndexOf("bindBufferBase");
      expect(releaseIndex).toBeLessThan(names.indexOf("copyBufferSubData"));
      expect(calls.find((call) => call.name === "copyBufferSubData")?.args.slice(2)).toEqual([
        3 * 12,
        3 * 12,
        4 * 12,
      ]);
      expect(names).not.toContain("resetState");
      // No swap: the slots outside the range keep the read half they already had.
      expect(mesh.readBuffer()).toBe(read);
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_DELTA_TIME_UNIFORM)).toBe(0);

      // Ids keep counting across spawn passes and ticks alike.
      holder.tick(
        mesh,
        1 / 60,
        { start: 7, count: 0 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
      expect(uniforms.get(FX_TRANSFORM_FEEDBACK_SPAWN_ID_BASE_UNIFORM)).toBe(4);
    } finally {
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("uploads each pass's inherited values as whole vec4s, zero-padded", () => {
    const mock = mockRenderer();
    const { calls } = mock.gl;
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const mesh = meshFor(mock, holder);
    const uploaded = (): number[][] =>
      callsNamed(mock.gl, "uniform4fv").map((call) => [...(call.args[1] as Float32Array)]);
    try {
      calls.length = 0;
      holder.spawn(
        mesh,
        { start: 0, count: 1 },
        IDENTITY_EMITTER_TRANSFORM,
        new Float32Array([1, 2, 3, 4, 5]),
      );
      expect(uploaded()).toEqual([[1, 2, 3, 4, 5, 0, 0, 0]]);

      calls.length = 0;
      holder.tick(
        mesh,
        1 / 60,
        { start: 1, count: 0 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
      // Nothing to inherit still uploads one whole vec4: the uniform is declared at least that long.
      expect(uploaded()).toEqual([[0, 0, 0, 0]]);
    } finally {
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("sets up each half's vertex inputs once, then only binds its vertex array", () => {
    const mock = mockRenderer();
    const { calls } = mock.gl;
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const mesh = meshFor(mock, holder);
    const tick = (): void => {
      holder.tick(
        mesh,
        1 / 60,
        { start: 0, count: 0 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
    };
    const bound = (): unknown[] =>
      callsNamed(mock.gl, "bindVertexArray").map((call) => call.args[0]);
    try {
      calls.length = 0;
      tick();
      tick();
      expect(callsNamed(mock.gl, "vertexAttribPointer")).toHaveLength(2);
      const [first, second] = bound();
      expect(first).not.toBe(second);

      calls.length = 0;
      tick();
      tick();
      expect(callsNamed(mock.gl, "vertexAttribPointer")).toHaveLength(0);
      expect(bound()).toEqual([first, second]);
    } finally {
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("runs every pass whichever half a render left bound as the array buffer", () => {
    const mock = mockRenderer();
    const gl = mock.gl.context;
    const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const mesh = meshFor(mock, holder);
    const probe = gl.createBuffer();
    const passes = [
      (): void => {
        holder.tick(
          mesh,
          1 / 60,
          { start: 0, count: 1 },
          IDENTITY_EMITTER_TRANSFORM,
          NOTHING_INHERITED,
        );
      },
      (): void => {
        holder.spawn(mesh, { start: 1, count: 2 }, IDENTITY_EMITTER_TRANSFORM, NOTHING_INHERITED);
      },
      (): void => {
        holder.seedProbe(mesh, probe, IDENTITY_EMITTER_TRANSFORM, NOTHING_INHERITED);
      },
    ];
    try {
      for (let round = 0; round < 3; round += 1) {
        for (const pass of passes) {
          for (const left of [mesh.readBuffer(), mesh.writeBuffer(), probe]) {
            gl.bindBuffer(gl.ARRAY_BUFFER, left);
            expect(pass).not.toThrow();
          }
        }
      }
    } finally {
      gl.deleteBuffer(probe);
      mesh.destroy(false);
      holder.destroy();
    }
  });

  it("uploads a uniform only when the program holds another value, whichever holder set it", () => {
    const mock = mockRenderer();
    const first = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const second = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const firstMesh = meshFor(mock, first);
    const secondMesh = meshFor(mock, second);
    const tick = (
      holder: FXTransformFeedbackSimulationHolder,
      mesh: FXTransformFeedbackParticle,
      deltaTime: number,
    ): void => {
      holder.tick(
        mesh,
        deltaTime,
        { start: 0, count: 0 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
    };
    const deltaTimes = (): unknown[] =>
      callsNamed(mock.gl, "uniform1f")
        .filter((call) => call.uniform === FX_TRANSFORM_FEEDBACK_DELTA_TIME_UNIFORM)
        .map((call) => call.args[1]);
    try {
      tick(first, firstMesh, 1 / 60);
      tick(second, secondMesh, 1 / 60);
      tick(first, firstMesh, 1 / 30);
      tick(second, secondMesh, 1 / 30);
      expect(deltaTimes()).toEqual([1 / 60, 1 / 30]);
    } finally {
      firstMesh.destroy(false);
      secondMesh.destroy(false);
      first.destroy();
      second.destroy();
    }
  });

  it("shares one program with every holder of the same kernel, deleted with the last", () => {
    const mock = mockRenderer();
    const first = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    const second = new FXTransformFeedbackSimulationHolder(mock.renderer, minimalArtifact(), poses);
    expect(callsNamed(mock.gl, "linkProgram")).toHaveLength(1);

    first.destroy();
    expect(callsNamed(mock.gl, "deleteProgram")).toEqual([]);
    second.destroy();
    expect(callsNamed(mock.gl, "deleteProgram")).toHaveLength(1);
  });

  describe("mesh surfaces", () => {
    const tables = surfaceTables();
    const sampling = (): FXParticleKernelArtifact => ({
      ...minimalArtifact(),
      vertexSource: kernelVertexSource(
        "uniform highp sampler2D u_s;\nuniform highp sampler2D u_s_vertices;\n",
      ),
      surfaces: { u_s: { mesh: "rock", attributes: POSITION } },
    });

    it("uploads a surface's tables once and binds each to its texture unit every pass", () => {
      const mock = mockRenderer();
      const { calls } = mock.gl;
      const first = new FXTransformFeedbackSimulationHolder(mock.renderer, sampling(), poses, {
        u_s: { kind: "surface", ...tables },
      });
      const second = new FXTransformFeedbackSimulationHolder(mock.renderer, sampling(), poses, {
        u_s: { kind: "surface", ...tables },
      });
      const mesh = meshFor(mock, first);
      try {
        const storage = callsNamed(mock.gl, "texStorage2D");
        expect(storage.map((call) => call.args.slice(2, 5))).toEqual([
          [mock.gl.context.RGBA32F, 5, 1],
          [mock.gl.context.RGBA32F, 3, 1],
        ]);
        expect(callsNamed(mock.gl, "texSubImage2D")[0]?.args.slice(2, 6)).toEqual([0, 0, 5, 1]);
        // Its raw calls are invisible to three, whose state is reset right after the upload.
        const names = calls.map((call) => call.name);
        expect(names.lastIndexOf("resetState")).toBeGreaterThan(names.lastIndexOf("texSubImage2D"));

        calls.length = 0;
        first.tick(
          mesh,
          1 / 60,
          { start: 0, count: 0 },
          IDENTITY_EMITTER_TRANSFORM,
          NOTHING_INHERITED,
        );
        expect(callsNamed(mock.gl, "state.activeTexture")[0]?.args).toEqual([
          mock.gl.context.TEXTURE0,
        ]);
        expect(callsNamed(mock.gl, "state.bindTexture")).toHaveLength(2);
        expect(mock.gl.uniforms.get("u_s")).toBe(0);
        expect(mock.gl.uniforms.get("u_s_vertices")).toBe(1);

        first.destroy();
        expect(mock.gl.liveTextures.size).toBe(2);
        second.destroy();
        expect(mock.gl.liveTextures.size).toBe(0);
      } finally {
        mesh.destroy(false);
      }
    });

    it("refuses more surfaces than the vertex stage has texture units, claiming nothing", () => {
      const mock = mockRenderer({ maxVertexTextureUnits: 1 });
      expect(
        () =>
          new FXTransformFeedbackSimulationHolder(mock.renderer, sampling(), poses, {
            u_s: { kind: "surface", ...tables },
          }),
      ).toThrow(/texture units/);
      expect(callsNamed(mock.gl, "linkProgram")).toEqual([]);
      expect(mock.gl.liveTextures.size).toBe(0);
    });
  });
  describe("mesh of the scene surfaces", () => {
    const sampling = (): FXParticleKernelArtifact => ({
      ...minimalArtifact(),
      vertexSource: kernelVertexSource(
        "uniform highp sampler2D u_o;\nuniform vec4 u_o_object[12];\n",
      ),
      surfaces: { u_o: { mesh: "rock", pose: "object", attributes: POSITION } },
    });

    it("takes texture units for its tables alone, and sets its entries every pass", () => {
      const mock = mockRenderer({ maxVertexTextureUnits: 2 });
      const rock = new Mesh(baseQuad());
      rock.position.x = 3;
      rock.updateMatrixWorld();
      const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, sampling(), poses, {
        u_o: { kind: "surface", ...surfaceTables(), object: { mesh: rock, moving: false } },
      });
      const mesh = meshFor(mock, holder);
      try {
        poses.read(1 / 60);
        holder.tick(
          mesh,
          1 / 60,
          { start: 0, count: 0 },
          IDENTITY_EMITTER_TRANSFORM,
          NOTHING_INHERITED,
        );
        expect(callsNamed(mock.gl, "state.bindTexture")).toHaveLength(1);
        const entries = callsNamed(mock.gl, "uniform4fv")
          .map((call) => call.args[1] as Float32Array)
          .find((values) => values.length === 12 * 4);
        expect(entries?.[12]).toBe(3);
      } finally {
        holder.destroy();
        mesh.destroy(false);
      }
    });
  });
  describe("skinned mesh surfaces", () => {
    const sampling = (moving: boolean): FXParticleKernelArtifact => ({
      ...minimalArtifact(),
      vertexSource: [
        "#version 300 es",
        kernelUniforms(),
        "uniform highp sampler2D u_k;",
        "uniform highp sampler2D u_k_bones;",
        "uniform highp sampler2D u_k_previousBones;",
        "uniform vec4 u_k_object[12];",
        "void main(){}",
      ].join("\n"),
      surfaces: { u_k: { mesh: "arm", pose: "skinned", moving, attributes: POSITION } },
    });
    const arm = (): SkinnedMesh => {
      const mesh = new SkinnedMesh(baseQuad());
      const root = new Bone();
      const tip = new Bone();
      root.add(tip);
      mesh.add(root);
      mesh.updateMatrixWorld(true);
      mesh.bind(new Skeleton([root, tip]));
      mesh.skeleton.update();
      return mesh;
    };
    const uploads = (mock: MockRenderer): number => callsNamed(mock.gl, "texSubImage2D").length;

    it("keeps one texture of a pose's bone matrices for every holder, uploaded once per change", () => {
      const mock = mockRenderer();
      const { calls } = mock.gl;
      const skinned = arm();
      const tables = surfaceTables();
      const build = (moves: boolean): FXTransformFeedbackSimulationHolder =>
        new FXTransformFeedbackSimulationHolder(mock.renderer, sampling(moves), poses, {
          u_k: { kind: "surface", ...tables, object: { mesh: skinned, moving: moves } },
        });
      const still = build(false);
      const moving = build(true);
      const mesh = meshFor(mock, still);
      const pass = (holder: FXTransformFeedbackSimulationHolder): void => {
        holder.tick(
          mesh,
          1 / 60,
          { start: 0, count: 0 },
          IDENTITY_EMITTER_TRANSFORM,
          NOTHING_INHERITED,
        );
      };
      try {
        /* The two tables, the bone matrices and those of the previous pose. */
        expect(callsNamed(mock.gl, "texStorage2D")).toHaveLength(4);

        calls.length = 0;
        pass(still);
        expect(uploads(mock)).toBe(1);
        pass(still);
        expect(uploads(mock)).toBe(1);

        skinned.skeleton.bones[1].rotation.z = 0.5;
        skinned.updateMatrixWorld(true);
        skinned.skeleton.update();
        poses.read(1 / 60);
        calls.length = 0;
        pass(still);
        expect(uploads(mock)).toBe(1);
        /* The current matrices are up to date for it: only the previous ones are new. */
        pass(moving);
        expect(uploads(mock)).toBe(2);

        still.destroy();
        expect(mock.gl.liveTextures.size).toBe(4);
        moving.destroy();
        expect(mock.gl.liveTextures.size).toBe(0);
      } finally {
        mesh.destroy(false);
      }
    });
  });
  describe("volumes", () => {
    const table: FXVolumeTable = {
      data: new Float32Array(3 + 4 * 3 * 2),
      bytes: new Uint8Array(4 * 3 * 2),
      width: 4,
      height: 3,
      depth: 2,
    };
    const sampling = (): FXParticleKernelArtifact => ({
      ...minimalArtifact(),
      vertexSource: kernelVertexSource(
        "uniform highp sampler2D u_s;\nuniform highp sampler3D u_v;\n",
      ),
      surfaces: { u_s: { mesh: "rock", attributes: POSITION } },
      volumes: { u_v: "field" },
    });
    const surface = surfaceTables();

    it("uploads a volume as a filtered R8 3D texture and binds it beside a surface", () => {
      const mock = mockRenderer();
      const { context } = mock.gl;
      const holder = new FXTransformFeedbackSimulationHolder(mock.renderer, sampling(), poses, {
        u_s: { kind: "surface", ...surface },
        u_v: { kind: "volume", table },
      });
      const mesh = meshFor(mock, holder);
      try {
        expect(callsNamed(mock.gl, "texStorage3D")[0]?.args).toEqual([
          context.TEXTURE_3D,
          1,
          context.R8,
          4,
          3,
          2,
        ]);
        expect(callsNamed(mock.gl, "texSubImage3D")[0]?.args.slice(5, 10)).toEqual([
          4,
          3,
          2,
          context.RED,
          context.UNSIGNED_BYTE,
        ]);
        const filters = callsNamed(mock.gl, "texParameteri").filter(
          (call) => call.args[0] === context.TEXTURE_3D && call.args[2] === context.LINEAR,
        );
        expect(filters).toHaveLength(2);

        mock.gl.calls.length = 0;
        holder.tick(
          mesh,
          1 / 60,
          { start: 0, count: 0 },
          IDENTITY_EMITTER_TRANSFORM,
          NOTHING_INHERITED,
        );
        expect(callsNamed(mock.gl, "state.bindTexture").map((call) => call.args[0])).toEqual([
          context.TEXTURE_2D,
          context.TEXTURE_3D,
        ]);
        expect(mock.gl.uniforms.get("u_s")).toBe(0);
        expect(mock.gl.uniforms.get("u_v")).toBe(1);
      } finally {
        mesh.destroy(false);
        holder.destroy();
      }
      expect(mock.gl.liveTextures.size).toBe(0);
    });

    it("refuses a volume past the GPU's 3D texture size, claiming nothing", () => {
      const mock = mockRenderer({ max3DTextureSize: 3 });
      expect(
        () =>
          new FXTransformFeedbackSimulationHolder(mock.renderer, sampling(), poses, {
            u_s: { kind: "surface", ...surface },
            u_v: { kind: "volume", table },
          }),
      ).toThrow(/3D texture size/);
      expect(callsNamed(mock.gl, "linkProgram")).toEqual([]);
      expect(mock.gl.liveTextures.size).toBe(0);
    });
  });
  describe("scene depth", () => {
    const reading = (): FXParticleKernelArtifact => ({
      ...minimalArtifact(),
      vertexSource: kernelVertexSource(
        [
          "uniform highp sampler2D u_s;",
          "uniform highp sampler2D u_s_vertices;",
          `uniform highp sampler2D ${FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_UNIFORM};`,
          `uniform mat4 ${FX_TRANSFORM_FEEDBACK_VIEW_PROJECTION_UNIFORM};`,
          `uniform mat4 ${FX_TRANSFORM_FEEDBACK_INVERSE_VIEW_PROJECTION_UNIFORM};`,
          `uniform vec4 ${FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_FRAME_UNIFORM};`,
          "",
        ].join("\n"),
      ),
      surfaces: { u_s: { mesh: "rock", attributes: POSITION } },
      sceneDepth: true,
    });
    const surface = surfaceTables();

    /** A camera with a 64 x 32 depth three already holds a WebGL texture for. */
    function cameraWithDepth(mock: MockRenderer): {
      camera: PerspectiveCamera;
      target: WebGLRenderTarget;
      texture: object;
    } {
      const camera = new PerspectiveCamera();
      const target = new WebGLRenderTarget(64, 32, { depthTexture: new DepthTexture(64, 32) });
      const texture = {};
      mock.renderer.properties.get(target.depthTexture)["__webglTexture"] = texture;
      fxSetCameraDepth(camera, target.depthTexture);
      return { camera, target, texture };
    }

    function tick(
      holder: FXTransformFeedbackSimulationHolder,
      mesh: FXTransformFeedbackParticle,
    ): void {
      holder.tick(
        mesh,
        1 / 60,
        { start: 0, count: 0 },
        IDENTITY_EMITTER_TRANSFORM,
        NOTHING_INHERITED,
      );
    }

    it("binds the camera's depth on the unit after the samplers, with the captured view", () => {
      const mock = mockRenderer();
      const { context } = mock.gl;
      const { camera, texture } = cameraWithDepth(mock);
      camera.position.set(1, 2, 3);
      const view = new FXCameraView();
      view.capture(camera);
      const holder = new FXTransformFeedbackSimulationHolder(
        mock.renderer,
        reading(),
        poses,
        { u_s: { kind: "surface", ...surface } },
        view,
      );
      const mesh = meshFor(mock, holder);
      try {
        mock.gl.calls.length = 0;
        tick(holder, mesh);
        expect(callsNamed(mock.gl, "state.bindTexture").map((call) => call.args)).toEqual([
          [context.TEXTURE_2D, expect.anything()],
          [context.TEXTURE_2D, expect.anything()],
          [context.TEXTURE_2D, texture],
        ]);
        expect(mock.gl.uniforms.get(FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_UNIFORM)).toBe(2);
        const { uniforms } = mock.gl;
        expect(uniforms.get(FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_FRAME_UNIFORM)).toEqual([
          1 / 64,
          1 / 32,
          1,
          1,
        ]);
        expect(uniforms.get(FX_TRANSFORM_FEEDBACK_VIEW_PROJECTION_UNIFORM)).toEqual(
          view.viewProjection.elements,
        );
        expect(uniforms.get(FX_TRANSFORM_FEEDBACK_INVERSE_VIEW_PROJECTION_UNIFORM)).toEqual(
          view.inverseViewProjection.elements,
        );
      } finally {
        mesh.destroy(false);
        holder.destroy();
      }
    });

    it("reads the region of the depth the view fills, as it is at each tick", () => {
      const mock = mockRenderer();
      const { camera, target } = cameraWithDepth(mock);
      const region = new Vector2(16, 8);
      fxSetCameraDepth(camera, target.depthTexture, region);
      const view = new FXCameraView();
      view.capture(camera);
      const holder = new FXTransformFeedbackSimulationHolder(
        mock.renderer,
        reading(),
        poses,
        { u_s: { kind: "surface", ...surface } },
        view,
      );
      const mesh = meshFor(mock, holder);
      const frame = (): unknown => {
        tick(holder, mesh);
        return mock.gl.uniforms.get(FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_FRAME_UNIFORM);
      };
      try {
        expect(frame()).toEqual([1 / 16, 1 / 8, 16 / 64, 8 / 32]);
        region.set(32, 16);
        expect(frame()).toEqual([1 / 32, 1 / 16, 32 / 64, 16 / 32]);
      } finally {
        mesh.destroy(false);
        holder.destroy();
      }
    });

    it("reads no depth before a capture, without one given, and while drawing into its target", () => {
      const mock = mockRenderer();
      const { camera, target } = cameraWithDepth(mock);
      const view = new FXCameraView();
      const holder = new FXTransformFeedbackSimulationHolder(
        mock.renderer,
        reading(),
        poses,
        {
          u_s: { kind: "surface", ...surface },
        },
        view,
      );
      const mesh = meshFor(mock, holder);
      const flag = (): unknown => {
        tick(holder, mesh);
        return (
          mock.gl.uniforms.get(FX_TRANSFORM_FEEDBACK_SCENE_DEPTH_FRAME_UNIFORM) as number[]
        )[2];
      };
      try {
        expect(flag()).toBe(0);
        view.capture(camera);
        expect(flag()).toBe(1);
        mock.renderTarget = target;
        expect(flag()).toBe(0);
        mock.renderTarget = null;
        view.capture(camera);
        expect(flag()).toBe(1);
        fxSetCameraDepth(camera, undefined);
        expect(flag()).toBe(0);
      } finally {
        mesh.destroy(false);
        holder.destroy();
      }
    });

    it("counts the depth among the vertex stage's texture units", () => {
      const mock = mockRenderer({ maxVertexTextureUnits: 2 });
      expect(
        () =>
          new FXTransformFeedbackSimulationHolder(
            mock.renderer,
            reading(),
            poses,
            { u_s: { kind: "surface", ...surface } },
            new FXCameraView(),
          ),
      ).toThrow(/samples 3 textures/);
      expect(mock.gl.liveTextures.size).toBe(0);
    });

    it("refuses a kernel reading the scene depth without a view", () => {
      const mock = mockRenderer();
      expect(
        () => new FXTransformFeedbackSimulationHolder(mock.renderer, reading(), poses),
      ).toThrow(/reads the scene depth/);
      expect(callsNamed(mock.gl, "linkProgram")).toEqual([]);
    });
  });
});
