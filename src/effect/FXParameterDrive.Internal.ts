import type { FXBehaviorInterface, FXRenderArtifact } from "../artifact/FXArtifact.js";
import { ownValue } from "../artifact/FXValueSlots.Internal.js";

/** @internal The uniform slot of a parameter: this, then its name. */
export const FX_PARAMETER_UNIFORM_PREFIX = "u_param_";
const PARAMETER_BINDING_PREFIX = "b_param_";
const VECTOR_COMPONENTS = ["x", "y", "z", "w"] as const;

/** Values by slot name, as an emitter or a mesh takes them. */
interface FXSlotValues {
  readonly uniforms: Record<string, number | number[]>;
  readonly bindings: Record<string, number | Float32Array>;
}

/**
 * @internal The parameters of one emitter or VFX mesh by name: finds the slots a parameter is read
 * by in every render artifact and in the behavior, and gives a parameter its tracks stop driving
 * its exported value back.
 */
export class FXParameterDrive {
  private readonly driven = new Set<string>();

  /**
   * @param renders - Every render artifact of the object: they share the parameter names.
   * @param bindings - The bindings of its behavior, none for a mesh.
   * @param apply - Hands the object the values of its slots.
   */
  constructor(
    private readonly renders: readonly FXRenderArtifact[],
    private readonly bindings: FXBehaviorInterface["bindings"],
    private readonly apply: (values: FXSlotValues) => void,
  ) {}

  /** Sets parameter `name` once. An unknown name is ignored. */
  public set(name: string, value: number | readonly number[]): void {
    const slots: FXSlotValues = { uniforms: {}, bindings: {} };
    this.writeValue(name, typeof value === "number" ? value : [...value], slots);
    this.applySlots(slots);
  }

  /** Sets every parameter of `values`, and gives those the previous call set and this one does not
   *  their exported values back. */
  public drive(values: ReadonlyMap<string, number | number[]>): void {
    const slots: FXSlotValues = { uniforms: {}, bindings: {} };
    for (const [name, value] of values) {
      this.writeValue(name, value, slots);
      this.driven.add(name);
    }
    for (const name of [...this.driven]) {
      if (!values.has(name)) {
        this.writeExportedValue(name, slots);
        this.driven.delete(name);
      }
    }
    this.applySlots(slots);
  }

  private applySlots(slots: FXSlotValues): void {
    if (Object.keys(slots.uniforms).length > 0 || Object.keys(slots.bindings).length > 0) {
      this.apply(slots);
    }
  }

  private writeValue(name: string, value: number | number[], slots: FXSlotValues): void {
    const uniformKey = FX_PARAMETER_UNIFORM_PREFIX + name;
    if (this.renders.some((render) => uniformKey in render.uniforms)) {
      slots.uniforms[uniformKey] = value;
    }
    const bindingKey = PARAMETER_BINDING_PREFIX + name;
    const vector = typeof value === "number" ? [value] : value;
    if (bindingKey in this.bindings) {
      slots.bindings[bindingKey] = vector[0] ?? 0;
      return;
    }
    for (const [index, component] of VECTOR_COMPONENTS.entries()) {
      const key = `${bindingKey}_${component}`;
      if (key in this.bindings) {
        slots.bindings[key] = vector[index] ?? 0;
      }
    }
  }

  /** The first artifact declaring the parameter has its exported value: the editor gives every
   *  declaration of one name the same type and value. */
  private writeExportedValue(name: string, slots: FXSlotValues): void {
    const uniformKey = FX_PARAMETER_UNIFORM_PREFIX + name;
    for (const render of this.renders) {
      const uniform = render.uniforms[uniformKey] as (typeof render.uniforms)[string] | undefined;
      if (uniform === undefined || !("value" in uniform)) {
        continue;
      }
      const exported: unknown = ownValue(uniform.value);
      if (exported !== undefined) {
        slots.uniforms[uniformKey] = exported as number | number[];
        break;
      }
    }
    const bindingKey = PARAMETER_BINDING_PREFIX + name;
    for (const key in this.bindings) {
      if (key === bindingKey || key.startsWith(`${bindingKey}_`)) {
        slots.bindings[key] = ownValue(this.bindings[key].value);
      }
    }
  }
}
