/** How far a point with no surface near it is from one: what a scene-depth or volume surface sample
 *  reads where there is none, on the GPU and on the CPU. */
export const FX_NO_SURFACE_DISTANCE = 1e6;

/** What a surface sample reads where there is no surface, as `vec4(normal, distance)`: an up
 *  normal and {@link FX_NO_SURFACE_DISTANCE}. */
export const FX_NO_SURFACE_CONTACT = [0, 1, 0, FX_NO_SURFACE_DISTANCE] as const;

/** The steepest a surface in the scene depth runs from facing the camera, in degrees: two
 *  neighbouring texels of the depth steeper than this lie across a gap, not on one surface. */
export const FX_SCENE_DEPTH_STEEPEST_SURFACE = 88;
