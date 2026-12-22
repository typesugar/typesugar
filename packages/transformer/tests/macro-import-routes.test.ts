/**
 * A macro means the same whichever way a file reaches it: a named import, a
 * namespace import (`T.summon`), or a project file that re-exports it. Only
 * the named import used to work for a macro whose registered module is not the
 * package that declares it (`summon`, `comptime`, `pipe`, ...): the other two
 * were left as calls to the runtime stub, which throws, and nothing was said.
 */
import { describe, it, expect } from "vitest";
import { run, transformAll, transformErrors, typecheck } from "./external-types-harness.js";

const INSTANCE = `
export interface Point { x: number; y: number }
/** @impl Eq<Point> */
export const eqPoint: Eq<Point> = {
  equals: (a, b) => a.x === b.x && a.y === b.y,
  notEquals: (a, b) => !(a.x === b.x && a.y === b.y),
};
`;

/** Every use goes through \`q\`: "" for named imports, "T." for a namespace. */
const uses = (q: string) => `
export const same = ${q}summon<Eq<Point>>().equals({ x: 1, y: 2 }, { x: 1, y: 2 });
export const size = ${q}comptime(() => 6 * 7);
export const piped = ${q}pipe(2, (n: number) => n + 1, (n: number) => n * 10);
${q}staticAssert(true);
`;

const EQ = `import type { Eq } from "@typesugar/std";\n`;
const NAMES = "summon, comptime, pipe, staticAssert";

function check(files: Record<string, string>) {
  const t = transformAll(files);
  expect(transformErrors(t)).toEqual({});
  expect(typecheck(t.code)).toEqual([]);
  const { same, size, piped } = run(t.code, "main.ts");
  expect({ same, size, piped }).toEqual({ same: true, size: 42, piped: 30 });
  return t.code["main.ts"];
}

describe("the same macro through every kind of import", () => {
  it("a named import", () => {
    check({ "main.ts": `${EQ}import { ${NAMES} } from "typesugar";${INSTANCE}${uses("")}` });
  });

  it("a namespace import, which goes once every use has expanded", () => {
    const code = check({
      "main.ts": `${EQ}import * as T from "typesugar";${INSTANCE}${uses("T.")}`,
    });
    expect(code).not.toContain('typesugar"');
  });

  it("a project file that re-exports the names", () => {
    check({
      "prelude.ts": `export { ${NAMES} } from "typesugar";\n`,
      "main.ts": `${EQ}import { ${NAMES} } from "./prelude";${INSTANCE}${uses("")}`,
    });
  });

  it("a project file that re-exports everything, as a namespace", () => {
    check({
      "prelude.ts": `export * from "typesugar";\n`,
      "main.ts": `${EQ}import * as T from "./prelude";${INSTANCE}${uses("T.")}`,
    });
  });

  it("a project file that imports, then exports", () => {
    check({
      "prelude.ts": `import { ${NAMES} } from "typesugar";\nexport { ${NAMES} };\n`,
      "main.ts": `${EQ}import { ${NAMES} } from "./prelude";${INSTANCE}${uses("")}`,
    });
  });

  it("a name the project file changed", () => {
    const t = transformAll({
      "prelude.ts": `export { comptime as now } from "typesugar";\n`,
      "main.ts": `import { now } from "./prelude";\nimport { now as later } from "./prelude";\nexport const r = [now(() => 6 * 7), later(() => 6 * 8)];\n`,
    });
    expect(transformErrors(t)).toEqual({});
    expect(run(t.code, "main.ts").r).toEqual([42, 48]);
  });
});

describe("a function that only shares a macro's name stays a call", () => {
  it("the project's own pipe, through a namespace, a name and a re-export", () => {
    const t = transformAll({
      "own.ts": `export function pipe(a: number, f: (n: number) => number): string { return "own " + f(a); }\n`,
      "index.ts": `export { pipe } from "./own";\n`,
      "main.ts": `import * as O from "./own";
import { pipe } from "./index";
export const r = [O.pipe(1, (n) => n + 1), pipe(2, (n) => n + 1)];
`,
    });
    expect(transformErrors(t)).toEqual({});
    expect(run(t.code, "main.ts").r).toEqual(["own 2", "own 3"]);
  });

  it("a method named like a macro, on a value from a macro package", () => {
    const t = transformAll({
      "own.ts": `export const kit = { comptime: (f: () => number) => f() + 1 };\n`,
      "main.ts": `import * as T from "typesugar";
import { kit } from "./own";
export const r = [kit.comptime(() => 1), T.comptime(() => 1)];
`,
    });
    expect(transformErrors(t)).toEqual({});
    expect(run(t.code, "main.ts").r).toEqual([2, 1]);
  });
});
