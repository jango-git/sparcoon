/**
 * How much of its effects the device plays, from the authored look (`"high"`) down to the least
 * (`"low"`). One level for the whole library (see {@link fxSetQuality}).
 */
export type FXQualityLevel = "low" | "medium" | "high";

/** Every level, from the lowest. A level's index here is the value shaders read as `u_quality`. */
export const FX_QUALITY_LEVELS: readonly FXQualityLevel[] = ["low", "medium", "high"];

/** The share of authored births each level spawns. */
const SPAWN_SCALES: Readonly<Record<FXQualityLevel, number>> = { low: 0.3, medium: 0.6, high: 1 };

/** The share of authored sorts each level runs. */
const SORT_SCALES: Readonly<Record<FXQualityLevel, number>> = { low: 0.25, medium: 0.5, high: 1 };

let currentLevel: FXQualityLevel = "high";

/**
 * Sets the quality level every effect plays at from its next frame on. An emitter or mesh shown
 * only from a higher level (`minQuality`) is not built by an effect created below it, and a
 * shadow is not built by one created at `"low"`: set the level before creating effects. default
 * "high"
 * @throws On a value that is not a level.
 */
export function fxSetQuality(level: FXQualityLevel): void {
  assertQualityLevel(level, "fxSetQuality");
  currentLevel = level;
}

/** The quality level set by {@link fxSetQuality}. */
export function fxGetQuality(): FXQualityLevel {
  return currentLevel;
}

/** @internal `level`'s index in {@link FX_QUALITY_LEVELS}: 0 for `"low"` to 2 for `"high"`. */
export function qualityIndex(level: FXQualityLevel): number {
  return FX_QUALITY_LEVELS.indexOf(level);
}

/** @internal Whether `level` is `minimum` or above it. */
export function qualityReaches(level: FXQualityLevel, minimum: FXQualityLevel): boolean {
  return qualityIndex(level) >= qualityIndex(minimum);
}

/** @internal The share of authored births `level` spawns. */
export function qualitySpawnScale(level: FXQualityLevel): number {
  return SPAWN_SCALES[level];
}

/** @internal The share of authored sorts `level` runs. */
export function qualitySortScale(level: FXQualityLevel): number {
  return SORT_SCALES[level];
}

/** @internal Whether shadows are cast at `level`. */
export function qualityCastsShadow(level: FXQualityLevel): boolean {
  return level !== "low";
}

/** @internal Throws when `value`, a plain-JS host's raw input named `subject`, is no level. */
export function assertQualityLevel(
  value: unknown,
  subject: string,
): asserts value is FXQualityLevel {
  if (!FX_QUALITY_LEVELS.includes(value as FXQualityLevel)) {
    throw new Error(
      `${subject}: expected one of ${FX_QUALITY_LEVELS.map((each) => `"${each}"`).join(", ")}, got ${String(value)}`,
    );
  }
}
