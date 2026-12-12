/**
 * How a play's rate changes over its duration: `[position, multiplier]` points, the position a
 * fraction of the duration from `0` to `1` in ascending order, the multiplier `0` or more. The rate
 * is multiplied by the curve, linear between points and held at the first and last point's
 * multiplier before and after them.
 */
export type FXRateCurve = readonly (readonly [number, number])[];

/**
 * Throws when `curve` cannot be laid over a play of `duration` seconds: the duration is not finite
 * and above 0, or `curve` is not a {@link FXRateCurve} (no points, a point that is not a pair of
 * finite numbers, a position outside `[0, 1]` or before the previous one, a negative multiplier).
 */
export function assertValidRateCurve(curve: FXRateCurve, duration: number, subject: string): void {
  if (!(duration > 0 && Number.isFinite(duration))) {
    throw new Error(
      `${subject}: a play with a rate curve needs a finite duration above 0 to lay the curve over`,
    );
  }
  if (!Array.isArray(curve) || curve.length === 0) {
    throw new Error(`${subject}.rateCurve: expected at least one [position, multiplier] point`);
  }
  let previous = 0;
  for (const [index, point] of curve.entries()) {
    const pointSubject = `${subject}.rateCurve[${String(index)}]`;
    if (!Array.isArray(point) || point.length !== 2) {
      throw new Error(`${pointSubject}: expected a [position, multiplier] pair`);
    }
    const [position, multiplier] = point;
    if (!Number.isFinite(position) || position < previous || position > 1) {
      throw new RangeError(
        `${pointSubject}: the position must lie in [${String(previous)}, 1], got ${String(position)}`,
      );
    }
    if (!Number.isFinite(multiplier) || multiplier < 0) {
      throw new RangeError(
        `${pointSubject}: the multiplier must be a finite number >= 0, got ${String(multiplier)}`,
      );
    }
    previous = position;
  }
}

/**
 * The mean multiplier of `curve` over the positions `from` to `to` (`from <= to`): the integral of
 * the piecewise-linear curve over the interval divided by its length, or the value at `from` when
 * the interval is empty.
 */
export function meanRateMultiplier(curve: FXRateCurve, from: number, to: number): number {
  const length = to - from;
  if (length <= 0) {
    return rateMultiplierAt(curve, from);
  }
  return (integralTo(curve, to) - integralTo(curve, from)) / length;
}

/** The multiplier of `curve` at `position`. */
function rateMultiplierAt(curve: FXRateCurve, position: number): number {
  const [firstPosition, firstValue] = curve[0];
  if (position <= firstPosition) {
    return firstValue;
  }
  for (let index = 1; index < curve.length; index += 1) {
    const [endPosition, endValue] = curve[index];
    if (position <= endPosition) {
      const [startPosition, startValue] = curve[index - 1];
      const span = endPosition - startPosition;
      return span > 0
        ? startValue + ((endValue - startValue) * (position - startPosition)) / span
        : endValue;
    }
  }
  return curve[curve.length - 1][1];
}

/**
 * The integral of `curve` from position `0` to `position`, the curve held flat outside its points:
 * the area of the flat run before the first point, of every trapezoid between two points before
 * `position`, and of the part of the trapezoid `position` falls in.
 */
function integralTo(curve: FXRateCurve, position: number): number {
  const [firstPosition, firstValue] = curve[0];
  if (position <= firstPosition) {
    return firstValue * position;
  }
  let area = firstValue * firstPosition;
  for (let index = 1; index < curve.length; index += 1) {
    const [startPosition, startValue] = curve[index - 1];
    const [endPosition, endValue] = curve[index];
    if (position <= endPosition) {
      const value =
        startValue +
        ((endValue - startValue) * (position - startPosition)) / (endPosition - startPosition);
      return area + ((startValue + value) * (position - startPosition)) / 2;
    }
    area += ((startValue + endValue) * (endPosition - startPosition)) / 2;
  }
  const [lastPosition, lastValue] = curve[curve.length - 1];
  return area + lastValue * (position - lastPosition);
}
