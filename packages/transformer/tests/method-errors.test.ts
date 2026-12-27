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

  const errorsIn = async (name: string, files: Record<string, string>): Promise<string[]> => {
    const { output } = await project(name, files).cli("check");
    return found(output).map((e) => e.replace(/,\d+\)/, ")"));
  };

  it(
    "gives TypeScript's for a method that the value may lack",
    { timeout: CLI_TIMEOUT },
    async () => {
      const main = `import "typesugar/required";
import { extend } from "typesugar";
/** @typeclass */ interface Label<A> { label(a: A): string }
interface Note { text: string }
interface Memo extends Note { by?: string; label?(): string }
interface Entry extends Note { by?: string; label(): string }
/** @impl */ const labelNote: Label<Note> = { label: (n) => n.text };
export const is = (memo: Memo, entry: Entry) => [
  extend(memo).label(),
  extend(memo).label?.(),
  extend(entry).label(),
];
void labelNote;`;
      expect(await errorsIn("optional", { "main.ts": main })).toEqual(["main.ts(9) TS2722"]);
    }
  );
});
