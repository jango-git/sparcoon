import type { IUniform } from "three";

import type { FXParticleReads, FXRenderArtifact, FXRenderProgram } from "../artifact/FXArtifact.js";
import { FX_CORE_LIFECYCLE, FX_CORE_POSITION, meshPropertyKeyFor } from "../coreLayout.js";
import type { GLTypeInfo } from "../instancedParticle/glTypeInfo.js";
import type { FXPackedAttribute, FXPackedMember } from "./FXAttributePacking.js";
import { floatGLSLType } from "./FXAttributePacking.js";
import type { FXParticleTextures } from "./FXParticleTextures.Internal.js";
import {
  FX_PARTICLE_ORDER_UNIFORM,
  FX_PARTICLE_SLOTS_GLSL,
  FX_PARTICLE_SLOTS_UNIFORM,
} from "./FXParticleTextures.Internal.js";

/** The particle properties (`position`, `lifecycle`, `fx_<name>`) `reads` names. */
function readProperties(reads: FXParticleReads): string[] {
  const properties = reads.attributes.map(meshPropertyKeyFor);
  if (reads.position) {
    properties.push(FX_CORE_POSITION);
  }
  if (reads.lifecycle) {
    properties.push(FX_CORE_LIFECYCLE);
  }
  return properties;
}

/** The particle properties a program's fragment stage reads - each one a varying. */
export function fragmentReadProperties(program: FXRenderProgram): ReadonlySet<string> {
  return new Set(readProperties(program.fragment.particleReads));
}

/** The particle properties any stage of the render's programs reads: what its mesh must hold. */
export function renderReadProperties(render: FXRenderArtifact): ReadonlySet<string> {
  const programs = render.shadow === undefined ? [render.color] : [render.color, render.shadow];
  return new Set(
    programs.flatMap((program) => [
      ...readProperties(program.vertex.particleReads),
      ...readProperties(program.fragment.particleReads),
    ]),
  );
}

/**
 * Where a particle material reads its mesh's slots: through attributes the mesh binds, or - a
 * sorted GPU emitter - by instance from textures (see `FXParticleTextures.Internal`), the slot the
 * order names, `stride` floats each.
 */
export type FXParticleSource =
  | { readonly kind: "attributes" }
  | { readonly kind: "textures"; readonly stride: number; readonly textures: FXParticleTextures };

/**
 * What a particle material reads from its mesh (built by the driver that owns the mesh, see
 * `particleLayout`, and by the render budget the same way): the packed views of the fields the
 * render reads, where it reads them from, plus the fields the render reads that the mesh does not
 * hold at all.
 */
export interface FXParticleLayout {
  /** The views, each as `a_<view.name>` - every field the render reads that the mesh holds is a
   *  member of exactly one. */
  readonly packed: readonly FXPackedAttribute[];
  readonly source: FXParticleSource;
  /**
   * The fields the render reads that nothing writes. Attributes have no defaults, so such a field
   * is always zero: the shader declares it as that constant - no buffer, no attribute slot - the
   * same as a trail reading a field its emitter does not hold (see {@link FXStripLayout.missing}).
   */
  readonly missing: Readonly<Record<string, GLTypeInfo>>;
}

/** The GLSL type of a packed view: `float` .. `vec4`. */
export function viewType(view: FXPackedAttribute): string {
  return floatGLSLType(view.components);
}

/**
 * `attribute`'s components holding `member`: a swizzle (`.xyz`, `.w`), or nothing when the member
 * is the whole view - so an unpacked field reads exactly as it did before packing.
 */
function memberSwizzle(view: FXPackedAttribute, member: FXPackedMember): string {
  if (member.componentOffset === 0 && member.components === view.components) {
    return "";
  }
  return `.${"xyzw".slice(member.componentOffset, member.componentOffset + member.components)}`;
}

/**
 * The statements splitting packed views back into one value per field: `target(member)` takes
 * the member's components of the view bound as `attributeName(view)`. GLSL ES 1.00 throughout -
 * a swizzle of an attribute is an ordinary expression.
 */
export function unpackStatements(
  views: readonly FXPackedAttribute[],
  attributeName: (view: FXPackedAttribute) => string,
  target: (member: FXPackedMember) => string,
): string[] {
  return views.flatMap((view) =>
    view.members.map(
      (member) => `${target(member)} = ${attributeName(view)}${memberSwizzle(view, member)};`,
    ),
  );
}

/**
 * Each packed view becomes an `a_<view.name>` value - an attribute, or fetched from the slot
 * textures (see {@link particleSource}) - split back into the `p_<name>` property of every field it
 * carries, which the generated code reads (directly, or through FX_CORE_PARTICLE_DEFINES' macros) -
 * unchanged by packing. The layout's views carry only fields the render reads (see
 * `particleLayout`), so each is declared. A missing field's property is a zero constant instead.
 * Only a property the fragment stage reads makes `p_<name>` a varying; for
 * the rest it is a plain vertex-shader global, so it costs none of the GPU's few varying vectors.
 * Each material declares them for the program it draws.
 */
export function declareVaryings(
  program: FXRenderProgram,
  layout: FXParticleLayout,
): {
  sourceDeclarations: string;
  sourceUniforms: Record<string, IUniform>;
  vertexVaryingDeclarations: string;
  fragmentVaryingDeclarations: string;
  vertexAssignments: string;
} {
  const properties: Record<string, string> = {};
  for (const view of layout.packed) {
    for (const member of view.members) {
      properties[member.name] = floatGLSLType(member.components);
    }
  }
  for (const name in layout.missing) {
    properties[name] = layout.missing[name].glslTypeName;
  }
  const fragmentReads = fragmentReadProperties(program);
  const vertexVaryingDeclarations: string[] = [];
  const fragmentVaryingDeclarations: string[] = [];
  for (const name in properties) {
    const glslTypeName = properties[name];
    if (fragmentReads.has(name)) {
      vertexVaryingDeclarations.push(`varying ${glslTypeName} p_${name};`);
      fragmentVaryingDeclarations.push(`varying ${glslTypeName} p_${name};`);
    } else {
      vertexVaryingDeclarations.push(`${glslTypeName} p_${name};`);
    }
  }
  const source = particleSource(layout);
  const vertexAssignments = [
    ...source.assignments,
    ...unpackStatements(layout.packed, viewName, (member) => `p_${member.name}`),
    ...Object.keys(layout.missing).map(
      (name) => `p_${name} = ${layout.missing[name].glslTypeName}(0.0);`,
    ),
  ];
  return {
    sourceDeclarations: source.declarations.join("\n"),
    sourceUniforms: source.uniforms,
    vertexVaryingDeclarations: vertexVaryingDeclarations.join("\n"),
    fragmentVaryingDeclarations: fragmentVaryingDeclarations.join("\n"),
    vertexAssignments: vertexAssignments.join("\n"),
  };
}

function viewName(view: FXPackedAttribute): string {
  return `a_${view.name}`;
}

/**
 * How the vertex shader gets each packed view: an attribute, or - from textures - a global it fills
 * at the top of `main` with the view's floats of the slot its instance draws.
 */
function particleSource(layout: FXParticleLayout): {
  declarations: string[];
  uniforms: Record<string, IUniform>;
  assignments: string[];
} {
  const views = layout.packed;
  const source = layout.source;
  if (source.kind === "attributes") {
    return {
      declarations: views.map((view) => `attribute ${viewType(view)} ${viewName(view)};`),
      uniforms: {},
      assignments: [],
    };
  }
  const floats = (view: FXPackedAttribute): string => {
    const fetches: string[] = [];
    for (let offset = view.offset; offset < view.offset + view.components; offset += 1) {
      fetches.push(`fxParticleSlotFloat(fxSlotStart + ${String(offset)})`);
    }
    return fetches.join(", ");
  };
  return {
    declarations: [
      FX_PARTICLE_SLOTS_GLSL,
      `uniform highp usampler2D ${FX_PARTICLE_ORDER_UNIFORM};`,
      ...views.map((view) => `${viewType(view)} ${viewName(view)};`),
    ],
    uniforms: {
      [FX_PARTICLE_SLOTS_UNIFORM]: source.textures.slots,
      [FX_PARTICLE_ORDER_UNIFORM]: source.textures.order,
    },
    assignments: [
      `int fxSlotStart = ${String(source.stride)} * int(texelFetch(${FX_PARTICLE_ORDER_UNIFORM}, ` +
        `fxParticleTexel(textureSize(${FX_PARTICLE_ORDER_UNIFORM}, 0), gl_InstanceID), 0).r);`,
      ...views.map((view) => `${viewName(view)} = ${viewType(view)}(${floats(view)});`),
    ],
  };
}
