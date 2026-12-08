import {
  FX_TRANSFORM_FEEDBACK_BIRTH_AGE_COUNT_UNIFORM,
  FX_TRANSFORM_FEEDBACK_BIRTH_AGES_UNIFORM,
  FX_TRANSFORM_FEEDBACK_CAPACITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_DELTA_TIME_UNIFORM,
  FX_TRANSFORM_FEEDBACK_INHERITED_UNIFORM,
  FX_TRANSFORM_FEEDBACK_MODEL_MATRIX_UNIFORM,
  FX_TRANSFORM_FEEDBACK_OBJECT_ANGULAR_VELOCITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_OBJECT_VELOCITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_QUALITY_UNIFORM,
  FX_TRANSFORM_FEEDBACK_RAND_SEED_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SIMULATION_MATRIX_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SIMULATION_MOTION_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_ID_BASE_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_COUNT_UNIFORM,
  FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_START_UNIFORM,
} from "../../src/behaviorTransformFeedbackLayout";

/**
 * The fixed uniforms a kernel the editor compiles declares, at the editor's GLSL types, with
 * `inheritedVectors` vec4s of inherited values.
 */
export function kernelUniforms(inheritedVectors = 2): string {
  return [
    `uniform int ${FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_START_UNIFORM};`,
    `uniform int ${FX_TRANSFORM_FEEDBACK_SPAWN_RANGE_COUNT_UNIFORM};`,
    `uniform int ${FX_TRANSFORM_FEEDBACK_SPAWN_ID_BASE_UNIFORM};`,
    `uniform int ${FX_TRANSFORM_FEEDBACK_BIRTH_AGE_COUNT_UNIFORM};`,
    `uniform int ${FX_TRANSFORM_FEEDBACK_CAPACITY_UNIFORM};`,
    `uniform int ${FX_TRANSFORM_FEEDBACK_RAND_SEED_UNIFORM};`,
    `uniform vec2 ${FX_TRANSFORM_FEEDBACK_BIRTH_AGES_UNIFORM};`,
    `uniform float ${FX_TRANSFORM_FEEDBACK_DELTA_TIME_UNIFORM};`,
    `uniform float ${FX_TRANSFORM_FEEDBACK_QUALITY_UNIFORM};`,
    `uniform mat4 ${FX_TRANSFORM_FEEDBACK_MODEL_MATRIX_UNIFORM};`,
    `uniform vec3 ${FX_TRANSFORM_FEEDBACK_OBJECT_VELOCITY_UNIFORM};`,
    `uniform vec3 ${FX_TRANSFORM_FEEDBACK_OBJECT_ANGULAR_VELOCITY_UNIFORM};`,
    `uniform mat4 ${FX_TRANSFORM_FEEDBACK_SIMULATION_MATRIX_UNIFORM};`,
    `uniform mat4 ${FX_TRANSFORM_FEEDBACK_SIMULATION_MOTION_UNIFORM};`,
    ...(inheritedVectors > 0
      ? [`uniform vec4 ${FX_TRANSFORM_FEEDBACK_INHERITED_UNIFORM}[${String(inheritedVectors)}];`]
      : []),
    "",
  ].join("\n");
}

/** A kernel's vertex source: the fixed uniforms, then `declarations`, and an empty main. */
export function kernelVertexSource(declarations = ""): string {
  return `#version 300 es\n${kernelUniforms()}${declarations}void main(){}`;
}
