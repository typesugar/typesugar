/**
 * A macro means the same whichever way a file reaches it: a named import, a
 * namespace import (`T.summon`), or a project file that re-exports it. Only
 * the named import used to work for a macro whose registered module is not the
 * package that declares it (`summon`, `comptime`, `pipe`, ...): the other two
 * were left as calls to the runtime stub, which throws, and nothing was said.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { defineAttributeMacro, defineLabeledBlockMacro, globalRegistry } from "@typesugar/core";
import "@typesugar/contracts/macros";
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

  it("a package that declares the macro's function itself", () => {
    const t = transformAll({
      "main.ts": `import * as T from "@typesugar/testing";\nT.staticAssert(1 > 2, "no");\n`,
    });
    expect(transformErrors(t)["main.ts"]?.join()).toMatch(/no/);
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

describe("a macro that is a member of an exported object", () => {
  it.each([
    ["by its name", `import { config } from "typesugar";`],
    ["renamed", `import { config as c } from "@typesugar/core";`],
    ["from a project file that re-exports it", `import { config } from "./settings";`],
  ])("config.when, %s", (_how, imports) => {
    const name = imports.includes(" as c ") ? "c" : "config";
    const t = transformAll({
      "settings.ts": `export { config } from "typesugar";\n`,
      "main.ts": `${imports}\nexport const g = ${name}.when("no.such.setting", "on", "off");\n`,
    });
    expect(transformErrors(t)).toEqual({});
    expect(t.code["main.ts"]).toContain(`export const g = "off";`);
  });

  it("config.when, of a value that holds config, or may", () => {
    const t = transformAll({
      "settings.ts": `import { config } from "@typesugar/core";\nexport const conf = config;\n`,
      "main.ts": `import { config } from "@typesugar/core";
import { conf } from "./settings";
const c = config;
const f = (p: typeof config) => p.when("no.such.setting", "on", "off");
const own = { when: (a: string, b: string, c: string) => a + b + c };
const either = Date.now() > 0 ? own : config;
export const g = [c.when("no.such.setting", "on", "off"), conf.when("no.such.setting", "on", "off"), f(c)];
export const h = either.when("a", "b", "c");
`,
    });
    expect(transformErrors(t)).toEqual({});
    expect(t.code["main.ts"]).toContain(`=> "off";`);
    expect(t.code["main.ts"]).toContain(`["off", "off", f(c)]`);
    expect(t.code["main.ts"]).toContain(`either.when("a", "b", "c")`);
    const { g, h } = run(t.code, "main.ts");
    expect({ g, h }).toEqual({ g: ["off", "off", "off"], h: "abc" });
  });
});

describe("a decorator through a namespace", () => {
  const code = (name: string, imports: string) => ({
    "main.ts": `${imports}
@${name}((self) => self.balance >= 0, "never negative")
export class Account { constructor(public balance: number) {} take(n: number) { this.balance -= n; } }
`,
  });

  it("is the macro, as through a named import", () => {
    const byName = transformAll(
      code("invariant", `import { invariant } from "@typesugar/contracts";`)
    );
    const through = transformAll(code("C.invariant", `import * as C from "@typesugar/contracts";`));
    expect(transformErrors(through)).toEqual({});
    expect(through.code["main.ts"]).toContain("never negative");
    expect(through.code["main.ts"]).not.toContain("@C.");
    expect(through.code["main.ts"].replace(/^import .*$/gm, "")).toBe(
      byName.code["main.ts"].replace(/^import .*$/gm, "")
    );
  });

  it("derives the instance, with the error that says to write the tag", () => {
    const of = (written: string, binding: string) => {
      const t = transformAll({
        "star.ts": `export * as T from "typesugar";\n`,
        "import.ts": `import * as N from "typesugar";\nexport { N as T };\n`,
        "main.ts": `import { summon } from "typesugar";
import { Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
${binding}
@${written}(Eq)
export class P { constructor(public x: number) {} }
export const same = [summon<Eq<P>>().equals(new P(1), new P(1)), new P(1) === new P(1)];
`,
      });
      expect(t.diagnostics["main.ts"]).toEqual([
        expect.stringContaining("`@derive` as a decorator was removed"),
      ]);
      return t.code["main.ts"].replace(/^import .*$/gm, "");
    };
    const through = of("T.derive", `import * as T from "typesugar";`);
    expect(through).toBe(of("derive", `import { derive } from "typesugar";`));
    expect(through).not.toContain("summon");
    for (const file of ["star", "import"]) {
      expect(of("T.derive", `import { T } from "./${file}";`)).toBe(through);
      expect(of("U.derive", `import { T as U } from "./${file}";`)).toBe(through);
    }
    const held = of("N.derive", `import * as T from "typesugar";\nconst N = T;`);
    expect(held.replace("const N = T;\n", "")).toBe(through);
  });

  it.each([
    ["a constant", `import * as C from "@typesugar/contracts";\nconst N = C;`],
    ["another file's constant", `import { N } from "./held";`],
  ])("held in %s", (_how, imports) => {
    const t = transformAll({
      ...code("N.invariant", imports),
      "held.ts": `import * as C from "@typesugar/contracts";\nexport const N = C;\n`,
    });
    expect(transformErrors(t)).toEqual({});
    expect(t.code["main.ts"]).toContain("never negative");
    expect(t.code["main.ts"]).not.toContain("@N.");
  });

  it("is TypeScript's own for a member that has a macro's name", () => {
    const t = transformAll({
      "main.ts": `import { invariant } from "@typesugar/contracts";
const mine = { invariant: (target: unknown) => {}, derive: (of: string) => (target: unknown) => {} };
@mine.invariant
@mine.derive("Eq")
export class Account {}
`,
    });
    expect(transformErrors(t)).toEqual({});
    expect(t.code["main.ts"]).toContain(
      '@mine.invariant\n@mine.derive("Eq")\nexport class Account'
    );
  });
});

it("a value of the file's own named `macro` keeps its members", () => {
  const t = transformAll({
    "main.ts": `import { comptime } from "typesugar";
const macro = { comptime: (f: () => number) => f() + 1 };
export const r = [comptime(() => 1), macro.comptime(() => 1)];
`,
  });
  expect(transformErrors(t)).toEqual({});
  expect(run(t.code, "main.ts").r).toEqual([1, 2]);
});

describe("the import that brought a macro in, once every use has expanded", () => {
  const PRELUDE = `(globalThis as any).preludeRan = ((globalThis as any).preludeRan ?? 0) + 1;
export { comptime } from "typesugar";
export type Conf = number;
`;
  it.each([
    ["by name", `import { comptime } from "./prelude";\nexport const r = comptime(() => 6 * 7);\n`],
    [
      "as a namespace",
      `import * as P from "./prelude";\nexport const r = P.comptime(() => 6 * 7);\n`,
    ],
    [
      "with a type",
      `import { comptime, type Conf } from "./prelude";\nexport const r: Conf = comptime(() => 6 * 7);\n`,
    ],
    [
      "from a file with a function named like a macro",
      `import * as P from "./prelude";\nexport const r = P.comptime(() => 6 * 7);\n`,
      `export function pipe(n: number): number { return n; }\n`,
    ],
  ])("a project file that re-exports it still runs: %s", (_how, main, more = "") => {
    const t = transformAll({ "prelude.ts": PRELUDE + more, "main.ts": main });
    expect(t.code["main.ts"]).toContain('import "./prelude"');
    const global = globalThis as { preludeRan?: number };
    delete global.preludeRan;
    expect(run(t.code, "main.ts").r).toBe(42);
    expect(global.preludeRan).toBe(1);
    delete global.preludeRan;
  });

  it("a project file that exports a label of the project's own macro doesn't run", () => {
    // The virtual project is inside this package.
    const syntaxModule = "@typesugar/transformer/syntax/guards";
    globalRegistry.register(
      defineLabeledBlockMacro({
        name: "importRoutesUnless",
        label: "unless",
        syntaxModule,
        expand: () => [],
      })
    );
    globalRegistry.register(
      defineAttributeMacro({
        name: "importRoutesGuarded",
        module: "@typesugar/transformer",
        syntaxModule,
        triggerLabels: ["guards"],
        validTargets: ["function"],
        expand: (_ctx, _decorator, target) => target,
      })
    );
    for (const label of ["unless", "guards"]) {
      const t = transformAll({
        "prelude.ts": `${PRELUDE}export const ${label} = 1;\n`,
        "main.ts": `import { comptime } from "./prelude";\nexport const r = comptime(() => 6 * 7);\n`,
      });
      expect(t.code["main.ts"].trim()).toBe("export const r = 42;");
    }
  });

  it("a namespace call under moduleResolution node10, where the package's types lead nowhere", () => {
    const t = transformAll(
      { "main.ts": `import * as T from "typesugar";\nexport const r = T.comptime(() => 6 * 7);\n` },
      undefined,
      { module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10 }
    );
    expect(t.code["main.ts"].trim()).toBe("export const r = 42;");
  });
});

describe("a function that only shares a macro's name stays a call", () => {
  it("@typesugar/fp's own pipe, through a namespace and a re-export", () => {
    const t = transformAll({
      "prelude.ts": `export { pipe } from "@typesugar/fp";\n`,
      "main.ts": `import * as F from "@typesugar/fp";
import { pipe } from "./prelude";
export const r = [F.pipe(1), F.pipe(1, (n) => n + 1), pipe(2)];
`,
    });
    expect(t.diagnostics["main.ts"]).toEqual([]);
    expect(t.code["main.ts"]).toContain("[F.pipe(1), F.pipe(1, (n) => n + 1), pipe(2)]");
  });

  it("a function that a project file exports under a macro's name", () => {
    const t = transformAll({
      "own.ts": `export { parse as is } from "@typesugar/validate";\n`,
      "main.ts": `import { is } from "./own";\nexport const r = is((v: unknown): v is string => true, "a");\n`,
    });
    expect(t.code["main.ts"]).toMatch(/\bis\(/);
  });

  it("a function imported under a macro's name", () => {
    const t = transformAll({
      "main.ts": `import { flow as pipe } from "typesugar";
export const s = pipe((n: number) => n + 1, (n: number) => n * 2);
`,
    });
    expect(t.code["main.ts"]).toContain("pipe((n: number) => n + 1, (n: number) => n * 2)");
  });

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
