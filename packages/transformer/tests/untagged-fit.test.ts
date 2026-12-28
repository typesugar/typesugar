/** The note that an instance lacks its tag names what a tag would make usable, and nothing else. */
import { expect, it } from "vitest";
import { transformAll } from "./external-types-harness.js";

const said = (type: string): string =>
  transformAll({
    "main.ts": `import { summon } from "typesugar";
/** @typeclass */
export interface Show2<A> { show(a: A): string }
export const showText: Show2<string> = { show: (s) => s };
export const used = summon<Show2<${type}>>();
`,
  }).diagnostics["main.ts"].join("\n");

it("for a literal, the instance for its base type", () => {
  expect(said(`"a"`)).toMatch(/showText .* has no @impl tag/);
});

it("not one for another type", () => {
  expect(said("number")).not.toContain("showText");
});
