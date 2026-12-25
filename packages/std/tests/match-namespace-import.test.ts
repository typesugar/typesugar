/**
 * `match` through a namespace import (`import * as std from "@typesugar/std"`).
 * The macro took any `x.match(...)` callee for a fluent-chain link and failed
 * with "Fluent match chain does not root in a call expression" (neverthrow case
 * study F12 follow-up, #102 review).
 */
import { describe, it, expect } from "vitest";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { transformShared } from "./shared-pipeline.js";

const SHAPE = `type Shape = { kind: "circle"; r: number } | { kind: "square"; s: number };
declare const sh: Shape;
`;

function expand(body: string) {
  const r = transformShared(`import * as std from "@typesugar/std";\n${SHAPE}${body}`);
  return {
    errors: r.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    code: r.code,
  };
}

describe("match through a namespace import", () => {
  it("std.match(value).case(...) expands", () => {
    const { errors, code } = expand(
      `export const b = std.match(sh).case({ kind: "circle", r }).then(r).case({ kind: "square", s }).then(s);`
    );
    expect(errors).toEqual([]);
    expect(code).not.toContain("std.match(");
    expect(code).not.toContain(".case(");
    // As with a bare import, the macro's import goes once nothing uses it.
    expect(code).not.toContain("@typesugar/std");
  });

  it("the namespace import stays while something else still uses it", () => {
    const { errors, code } = expand(
      `export const a = std.match(sh).case({ kind: "circle", r }).then(r).case({ kind: "square", s }).then(s);
export const E = std.MatchError;`
    );
    expect(errors).toEqual([]);
    expect(code).not.toContain("std.match(");
    expect(code).toContain(`import * as std from "@typesugar/std";`);
  });
});
