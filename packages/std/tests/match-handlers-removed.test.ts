/**
 * `match(value, { Tag: handler })`, the handler form, was removed (PEP-070
 * Wave 4): it is one TS9232 error, however the call names `match`.
 */
import { describe, it, expect } from "vitest";
import "@typesugar/macros";
import "@typesugar/std/macros";
import { match as runtimeMatch } from "@typesugar/std";
import { transformShared } from "./shared-pipeline.js";

const SHAPE = `type Shape = { kind: "circle"; r: number } | { kind: "square"; s: number };
declare const sh: Shape;
`;
const HANDLERS = "{ circle: (c) => c.r, square: (q) => q.s }";

/** The errors of `body`, each as its code and message. */
const errorsOf = (body: string) =>
  transformShared(SHAPE.concat(body))
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.message}`);

describe("match(value, handlers), which was removed", () => {
  it.each([
    ["an import", `import { match } from "@typesugar/std";\nmatch(sh, ${HANDLERS});`],
    ["a renamed import", `import { match as m } from "@typesugar/std";\nm(sh, ${HANDLERS});`],
    ["a namespace", `import * as std from "@typesugar/std";\nstd.match(sh, ${HANDLERS});`],
    ["a third argument", `import { match } from "@typesugar/std";\nmatch(sh, {}, "kind");`],
    ["handlers by name", `import { match } from "@typesugar/std";\nmatch(sh, sh as any);`],
  ])("is one error that names the chain: %s", (_name, body) => {
    expect(errorsOf(body)).toEqual([
      expect.stringMatching(
        /^9232 .*`match\(value, \{ … \}\)` was removed: write `match\(value\)\.case\(…\)\.then\(…\)`/
      ),
    ]);
  });

  it("leaves another function called match alone", () => {
    expect(
      errorsOf(`const match = <T,>(value: T, _handlers: object) => value;\nmatch(sh, { a: 1 });`)
    ).toEqual([]);
  });

  it("throws at run time without the transformer", () => {
    expect(() => runtimeMatch("a")).toThrow(/requires the typesugar transformer/);
    expect(() => (runtimeMatch as (...a: unknown[]) => unknown)("a", { a: () => 1 })).toThrow(
      /was removed: write match\(value\)\.case/
    );
  });
});

describe("match() argument errors", () => {
  it("a match without an arm says what to write", () => {
    expect(errorsOf(`import { match } from "@typesugar/std";\nmatch(1);`)).toEqual([
      expect.stringMatching(/match\(value\) needs an arm/),
    ]);
  });

  it("a non-exhaustive match is TS9226 with the missing cases in the message", () => {
    const of = (body: string) => errorsOf(`import { match } from "@typesugar/std";\n${body}`);
    expect(of(`export const f = (s: "a" | "b") => match(s).case("a").then(1);`)).toEqual([
      expect.stringMatching(/^9226 .*missing cases: "b"/),
    ]);
    expect(of(`export const f = match(sh).case({ kind: "circle" }).then(1);`)).toEqual([
      expect.stringMatching(/^9226 .*missing variants: "square"/),
    ]);
    expect(of(`export const f = (n: number) => match(n).case(1).then(1);`)).toEqual([
      expect.stringMatching(/^9226 /),
    ]);
  });
});
