/**
 * The marker `@contract` was removed (TS9232): the `requires:` and `ensures:`
 * blocks are contracts by themselves, in a file that imports their labels.
 */
import { describe, expect, it } from "vitest";
import { transformCode } from "@typesugar/transformer";
import "../src/macros.js";

const SYNTAX = `import "@typesugar/contracts/syntax";\n`;
const HALF = `export function half(x: number): number {\n  requires: { x > 0; }\n  return x / 2;\n}\n`;

let files = 0;
/** In this package by default, so that imports resolve from it. */
function transform(code: string, directory = new URL(".", import.meta.url).pathname) {
  const { code: out, diagnostics } = transformCode(code, {
    fileName: `${directory}marker-${files++}.virtual.ts`,
  });
  return { out, errors: diagnostics.filter((d) => d.severity === "error") };
}

describe("the marker @contract", () => {
  it.each([
    ["a tag", `/** @contract */\n${HALF}`],
    ["a decorator", `import { contract } from "@typesugar/contracts";\n@contract\n${HALF}`],
    ["a renamed decorator", `import { contract as c } from "@typesugar/contracts";\n@c\n${HALF}`],
    [
      "a decorator on a method",
      `import { contract } from "@typesugar/contracts";\nexport class A {\n  @contract\n  m(x: number) { return x; }\n}\n`,
    ],
  ])("is an error as %s", (_, code) => {
    for (const source of [code, SYNTAX + code]) {
      const { errors } = transform(source);
      const found = errors.map((d) => [d.code, d.data?.message]);
      expect(found).toEqual([
        [
          9232,
          "`@contract` was removed: delete it, the `requires:` and `ensures:` blocks are enough",
        ],
      ]);
      expect(errors[0].data!.help).toContain(`import "@typesugar/contracts/syntax"`);
    }
  });

  it("makes no contract of a block whose label the file doesn't import", () => {
    expect(transform(`/** @contract */\n${HALF}`).out).toContain("requires: {");
    expect(transform(`${SYNTAX}/** @contract */\n${HALF}`).out).toContain("Precondition failed");
  });

  it("is not another package's decorator", () => {
    const own = `const contract = (f: unknown, _c?: unknown): void => void f;\nexport class A {\n  @contract\n  m() {}\n}\n`;
    expect(transform(own, "/virtual/").errors).toEqual([]);
  });
});
