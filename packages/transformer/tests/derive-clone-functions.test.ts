/**
 * A derived `Clone` never shares a function between the copy and the original without a word: a
 * function without an instance is refused, wherever the derive meets it.
 */
import { describe, expect, it } from "vitest";
import { transformAll } from "./external-types-harness.js";

type Fields = [name: string, fields: string];

/** The errors and the code for `use` in a file with the interface `T { fields }`. */
function cloneOf(fields: string, use: string, more = ""): { errors: string; code: string } {
  const { code, diagnostics } = transformAll({
    "main.ts": `import { type Clone, derived, summon } from "typesugar";
${more}
interface T { n: number; ${fields} }
${use}
`,
  });
  const errors = diagnostics["main.ts"].filter((d) => d.startsWith("error"));
  return { errors: errors.join("\n"), code: code["main.ts"] };
}

const HELD: Fields[] = [
  ["itself", "f: () => void"],
  ["as an optional field", "f?: () => void"],
  ["in an array", "f: (() => void)[]"],
  ["in a tuple", "f: [number, () => void]"],
  ["as a value of a Map", "f: Map<string, () => void>"],
  ["in a Set", "f: Set<() => void>"],
  ["in an object", "f: { run: () => void }"],
  ["two objects down", "f: { a: { run: () => void }[] }"],
  ["in a union", "f: number | (() => void)"],
];

describe.each([
  ["derived", "export const c = derived<Clone<T>>();"],
  ["summon", "export const c = summon<Clone<T>>();"],
])("%s refuses a function", (_, use) => {
  it.each(HELD)("%s", (_, fields) => {
    const { errors } = cloneOf(fields, use);
    expect(errors).toMatch(/field `f[`.[]/);
    expect(errors).toContain("Clone<() => void>");
  });
});

describe("@derive(Clone) refuses a function", () => {
  it.each(HELD)("%s", (_, fields) => {
    const { errors } = cloneOf(
      "",
      `/** @derive(Clone) */ export interface D { n: number; ${fields} }`
    );
    expect(errors).toMatch(/field `f[`.[]/);
    expect(errors).toContain("Clone<() => void>");
  });

  it("in a member of a union", () => {
    const union = `/** @derive(Clone) */
export type D = { kind: "a"; f: () => void } | { kind: "b"; n: number };`;
    const { errors } = cloneOf("", union);
    expect(errors).toMatch(/field `f[`.[]/);
    expect(errors).toContain("Clone<() => void>");
  });
});

describe("a function is copied", () => {
  const OWN = "/** @impl */ const cloneRun: Clone<() => void> = { clone: (f) => () => f() };";

  it.each(HELD)("by its instance: %s", (_, fields) => {
    const { errors, code } = cloneOf(fields, "export const c = derived<Clone<T>>();", OWN);
    expect(errors).toBe("");
    expect(code).toContain("cloneRun");
  });

  it("not at all as a key of a Map, which keeps its keys", () => {
    const { errors } = cloneOf(
      "f: Map<() => void, number>",
      "export const c = derived<Clone<T>>();"
    );
    expect(errors).toBe("");
  });
});
