/**
 * `match` through a namespace import (`import * as std from "@typesugar/std"`).
 * The macro took any `x.match(...)` callee for a fluent-chain link and failed
 * with "Fluent match chain does not root in a call expression", in all three
 * forms below. The third is the extension call `shape.match(handlers)`, which
 * the transformer rewrites to `std.match(shape, handlers)` (neverthrow case
 * study F12 follow-up, #102 review).
 */
import { describe, it, expect } from "vitest";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { transformCode } from "@typesugar/transformer";

const SHAPE = `type Shape = { kind: "circle"; r: number } | { kind: "square"; s: number };
declare const sh: Shape;
`;

function expand(body: string, fileName: string) {
  const r = transformCode(`import * as std from "@typesugar/std";\n${SHAPE}${body}`, { fileName });
  return {
    errors: r.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    code: r.code,
  };
}

describe("match through a namespace import", () => {
  it("object form: std.match(value, handlers) expands", () => {
    const { errors, code } = expand(
      `export const a = std.match(sh, { circle: (c) => c.r, square: (q) => q.s });`,
      "match-ns-object.ts"
    );
    expect(errors).toEqual([]);
    expect(code).toContain(`=== "circle"`);
    expect(code).not.toContain("std.match(");
    // As with a bare import, the macro's import goes once nothing uses it.
    expect(code).not.toContain("@typesugar/std");
  });

  it("fluent form: std.match(value).case(...) expands", () => {
    const { errors, code } = expand(
      `export const b = std.match(sh).case({ kind: "circle", r }).then(r).case({ kind: "square", s }).then(s);`,
      "match-ns-fluent.ts"
    );
    expect(errors).toEqual([]);
    expect(code).not.toContain("std.match(");
    expect(code).not.toContain(".case(");
    expect(code).not.toContain("@typesugar/std");
  });

  it("the namespace import stays while something else still uses it", () => {
    const { errors, code } = expand(
      `export const a = std.match(sh, { circle: (c) => c.r, square: (q) => q.s });
export const E = std.MatchError;`,
      "match-ns-kept.ts"
    );
    expect(errors).toEqual([]);
    expect(code).not.toContain("std.match(");
    expect(code).toContain(`import * as std from "@typesugar/std";`);
  });

  it("extension call: sh.match(handlers) expands like std.match(sh, handlers)", () => {
    const { errors, code } = expand(
      `export const c = sh.match({ circle: (c) => c.r, square: (q) => q.s });`,
      "match-ns-extension.ts"
    );
    expect(errors).toEqual([]);
    expect(code).toContain(`=== "circle"`);
    expect(code).not.toContain(".match(");
  });

  it("bare import: sh.match(handlers) on a value without .match is an extension call, not a chain root", () => {
    const r = transformCode(
      `import { match } from "@typesugar/std";\n${SHAPE}export const d = sh.match({ circle: (c: { r: number }) => c.r, square: (q: { s: number }) => q.s });`,
      { fileName: "match-bare-extension.ts" }
    );
    expect(r.diagnostics.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
    expect(r.code).toContain(`=== "circle"`);
    expect(r.code).not.toContain(".match(");
  });
});
