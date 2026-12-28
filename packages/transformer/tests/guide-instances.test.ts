/**
 * The examples of the typeclass guide on which instance is used (PEP-073). A line such as
 * `summon<Eq<Level>>(); // eqLevel` says what the call becomes, and this checks that it does.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { transformAll, typecheck } from "./external-types-harness.js";

const guide = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../docs/guides/typeclasses.md"),
  "utf8"
);
const section = (from: string, to: string): string =>
  guide.slice(guide.indexOf(from), guide.indexOf(to));
const text = section("## Generic Instances", "## Instances for Types You Don't Own");
const blocks = [...text.matchAll(/```typescript\n([^]*?)```/g)].map(([, code]) => code);

const HEAD = `import { derive, implicit, summon } from "typesugar";
import { eqSet, type Eq, type Show } from "@typesugar/std";
interface Item { name: string; price: number }
declare const tea: Item, coffee: Item;
interface ZodType { readonly _output: unknown; parse(value: unknown): this["_output"] }
type output<S extends ZodType> = S["_output"];
/** @typeclass */
interface Schema<S, A> { parse(schema: S, value: unknown): A }
export { derive, implicit, summon, eqSet, tea, coffee, type Item, type Show, type output, type Schema };
`;

/** What each commented call or field of `code` becomes, without the variables that keep an instance. */
function answers(code: string): { said: string[]; written: string[]; actual: string[] } {
  const lines = code.split("\n");
  const calls = lines.flatMap((line, at) => {
    const [, call, says] = /^(\S.*\)); \/\/ (.*)$/.exec(line) ?? [];
    return call ? [{ at, call, says }] : [];
  });
  for (const { at, call } of calls) {
    lines[at] = `// @no-specialize\nexport const answer${at} = ${call};`;
  }
  const t = transformAll({ "main.ts": HEAD + lines.join("\n") });
  expect(typecheck(t.code)).toEqual([]);
  const output = t.code["main.ts"].replace(/\((\w+) \?\?= ([^;]*?\))\)(?=[;,.)])/g, "$2");
  return {
    said: t.diagnostics["main.ts"].filter(
      // remove-in 0.7.0: TS9054, which the example without a tag gets in this release
      (d) => !d.startsWith("info") && !d.includes("[TS9054]")
    ),
    written: calls.map((c) => c.says),
    actual: calls.map((c) => new RegExp(`const answer${c.at} = (.*);`).exec(output)![1]),
  };
}

describe("the guide's section on instances", () => {
  it("has the examples that this test reads", () => {
    expect(blocks.length).toBe(9);
    expect(blocks.filter((code) => /\); \/\/ /.test(code)).length).toBe(5);
  });

  it.each(blocks.map((code) => [code.split("\n").find((l) => /const|function/.test(l)), code]))(
    "says what is used: %s",
    (_, code) => {
      const { said, written, actual } = answers(code);
      expect(said).toEqual([]);
      expect(actual).toEqual(written);
    }
  );
});
