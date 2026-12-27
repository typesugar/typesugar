/** Which errors of TypeScript `typesugar check` leaves on a method call that an instance gives. */
import { describe, expect, it } from "vitest";
import { CLI_TIMEOUT, cliProjects, found, hasBuild } from "./cli-project.js";

describe.skipIf(!hasBuild)("typesugar check, on a method that an instance gives", () => {
  const project = cliProjects();

  it(
    "gives no error where the value is narrowed to an array, and the instance is for its declared type",
    { timeout: CLI_TIMEOUT },
    async () => {
      const main = `import "typesugar/required";
import type { Eq } from "typesugar";
import "@typesugar/std/syntax/eq";
interface Bag { items: number[] }
/** @impl */ const eqBag: Eq<Bag | number[]> = { equals: () => true, notEquals: () => false };
export function same(x: Bag | number[], y: Bag | number[]): boolean {
  return Array.isArray(x) ? x.equals(y) : x.equals(y);
}
export const other = (x: number[]): boolean => x.equals(x);
void eqBag;`;
      const { output } = await project("narrowed", { "main.ts": main }).cli("check");
      expect(found(output).map((e) => e.replace(/,\d+\)/, ")"))).toEqual(["main.ts(9) TS2339"]);
    }
  );
});
