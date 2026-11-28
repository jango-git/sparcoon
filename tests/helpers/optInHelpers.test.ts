import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), "../../src");

/** Every source module `entry` reaches through its value imports (`import type` reaches none). */
function reachedModules(entry: string): Set<string> {
  const reached = new Set<string>();
  const visit = (path: string): void => {
    if (reached.has(path)) {
      return;
    }
    reached.add(path);
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(
      /^(?:import|export)(?! type)[^;]*?from "(\.[^"]+)\.js";/gms,
    )) {
      visit(resolve(dirname(path), `${match[1]}.ts`));
    }
  };
  visit(resolve(SOURCE, entry));
  return reached;
}

describe("opt-in helpers", () => {
  it("keeps the variant geometry out of the main entry: only an effect drawing variants imports it", () => {
    expect(reachedModules("index.ts")).not.toContain(
      resolve(SOURCE, "helpers/fxVariantGeometry.ts"),
    );
    expect(reachedModules("helpers/index.ts")).toContain(
      resolve(SOURCE, "helpers/fxVariantGeometry.ts"),
    );
  });
});
