/**
 * `/** @cfgAttr("...") *\/` on a declaration behaves as `@cfgAttr("...")` does.
 * Each case is transformed once with `debug` on and once with it off, and the
 * output is run.
 */

import { describe, it, expect, afterAll } from "vitest";
import * as vm from "node:vm";
import * as ts from "typescript";
import { setCfgConfig } from "@typesugar/macros";
import { transformCode } from "../src/pipeline.js";

afterAll(() => setCfgConfig({}));

function run(declarations: string, probe: string, debug: boolean): unknown {
  setCfgConfig({ debug });
  const result = transformCode(`import "typesugar";\n${declarations}\nresult = ${probe};\n`, {
    fileName: "/virtual/cfg-attr-jsdoc.ts",
  });
  expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const js = ts.transpileModule(result.code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const sandbox: Record<string, unknown> = { result: undefined, exports: {}, require: () => ({}) };
  vm.runInNewContext(js, sandbox);
  return sandbox.result;
}

function errors(declarations: string, debug: boolean): string[] {
  setCfgConfig({ debug });
  return transformCode(`import "typesugar";\n${declarations}\n`, {
    fileName: "/virtual/cfg-attr-jsdoc.ts",
  })
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => d.message);
}

describe("@cfgAttr as a JSDoc tag", () => {
  const kept: Array<[string, string, string]> = [
    ["a function", `/** @cfgAttr("debug") */\nfunction dump() { return 1; }`, "typeof dump"],
    ["a class", `/** @cfgAttr("debug") */\nclass Dump {}`, "typeof Dump"],
    [
      "text after the condition",
      `/**\n * Dumps the state.\n * @cfgAttr("debug") only for debugging\n */\nfunction dump() {}`,
      "typeof dump",
    ],
    [
      "a condition with quotes",
      `/** @cfgAttr("debug && 'x' === 'x'") */\nfunction dump() {}`,
      "typeof dump",
    ],
    ["a condition in single quotes", `/** @cfgAttr('debug') */\nfunction dump() {}`, "typeof dump"],
    ["a condition in backticks", "/** @cfgAttr(`debug`) */\nfunction dump() {}", "typeof dump"],
    [
      "an escaped quote and parentheses in the condition",
      String.raw`/** @cfgAttr("(debug) && \"x\" === \"x\"") */
function dump() {}`,
      "typeof dump",
    ],
    [
      "a condition on a line of its own",
      `/**\n * @cfgAttr(\n *\n *   "debug"\n * )\n */\nfunction dump() {}`,
      "typeof dump",
    ],
    [
      "two tags",
      `/**\n * @cfgAttr("debug")\n * @cfgAttr("debug || no")\n */\nfunction dump() {}`,
      "typeof dump",
    ],
  ];
  for (const [name, declarations, probe] of kept) {
    it(`keeps the declaration only when the condition holds: ${name}`, () => {
      expect(run(declarations, probe, true)).toBe("function");
      expect(run(declarations, probe, false)).toBe("undefined");
    });
  }

  it("removes an interface without touching its neighbours", () => {
    const code = `/** @cfgAttr("debug") */\ninterface D { a: 1 }\nconst x = 1;`;
    expect(run(code, "x", false)).toBe(1);
  });

  it("reports a tag without a string condition", () => {
    for (const [tag, message] of [
      ["@cfgAttr", /exactly one argument/],
      ["@cfgAttr()", /exactly one argument/],
      ['@cfgAttr("a", "b")', /exactly one argument/],
      ["@cfgAttr(true)", /must be a string literal/],
      ["@cfgAttr(DEBUG)", /quote it: "DEBUG"/],
      ["@cfgAttr(`${A}`)", /isn't one/],
    ] as const) {
      const found = errors(`/** ${tag} */\nfunction dump() {}`, false);
      expect(found, tag).toHaveLength(1);
      expect(found[0]).toMatch(message);
    }
  });

  it("reports an overloaded function, whichever declaration has the tag", () => {
    const parts = [
      "function f(a: string): void;",
      "function f(a: number): void;",
      "function f(a: unknown) {}",
    ];
    for (const tagged of parts) {
      const code = parts.map((p) => (p === tagged ? `/** @cfgAttr("debug") */\n${p}` : p));
      const found = errors(code.join("\n"), false);
      expect(found, tagged).toHaveLength(1);
      expect(found[0]).toMatch(/overloads/);
    }
  });

  it("picks one of two functions with the same name", () => {
    const code = `/** @cfgAttr("debug") */\nfunction f() { return "on"; }\n/** @cfgAttr("!debug") */\nfunction f() { return "off"; }`;
    expect(run(code, "f()", true)).toBe("on");
    expect(run(code, "f()", false)).toBe("off");
  });

  it("reports an argument it can't pass at that argument", () => {
    const source = `import "typesugar";\n/**\n * Text.\n * @cfgAttr(DEBUG)\n */\nfunction f() {}`;
    const [found] = transformCode(source, { fileName: "/virtual/cfg-attr-at.ts" }).diagnostics;
    expect(source.slice(found!.start, found!.start! + found!.length!)).toBe("DEBUG");
  });

  describe("on a class member", () => {
    const members: Array<[string, string, string]> = [
      ["a method", "dump() { return 1; }", `"dump" in new C()`],
      ["a static method", "static dump() { return 1; }", `"dump" in C`],
      ["a getter", "get dump() { return 1; }", `"dump" in new C()`],
      ["a setter", "set dump(v: number) {}", `"dump" in new C()`],
      ["a field", "dump = 1;", `"dump" in new C()`],
      ["a static field", "static dump = 1;", `"dump" in C`],
    ];
    for (const [name, member, probe] of members) {
      it(`removes ${name} as the decorator does`, () => {
        for (const mark of [`/** @cfgAttr("debug") */`, `@cfgAttr("debug")`]) {
          const code = `class C {\n${mark}\n${member}\nother = 2;\n}`;
          expect(run(code, probe, true), mark).toBe(true);
          expect(run(code, probe, false), mark).toBe(false);
          expect(run(code, "new C().other", false), mark).toBe(2);
        }
      });
    }

    it("expands what is inside a member it keeps", () => {
      const code = `import { cfg } from "typesugar";\nclass C {\n/** @cfgAttr("debug") */\nf() { return cfg("debug", "on", "off"); }\n}`;
      expect(run(code, "new C().f()", true)).toBe("on");
    });

    it("works in a class that another macro rebuilds", () => {
      const code = `import { derive, Clone } from "typesugar";\n/** @derive(Clone) */\nclass C {\na = 1;\n/** @cfgAttr("debug") */\nf() { return 1; }\n}`;
      expect(run(code, `"f" in new C()`, false)).toBe(false);
      expect(run(code, `"f" in new C()`, true)).toBe(true);
    });

    it("reports an overloaded method, and one it can't remove", () => {
      const overloaded = `class C {\n/** @cfgAttr("debug") */\nf(a: string): void;\nf(a: unknown): void {}\n}`;
      expect(errors(overloaded, false)).toEqual([expect.stringMatching(/overloads/)]);
      const ctor = `class C {\n/** @cfgAttr("debug") */\nconstructor() {}\n}`;
      expect(errors(ctor, false)).toEqual([
        expect.stringMatching(/a method, an accessor or a field/),
      ]);
      const name = `class C {\n/** @cfgAttr(DEBUG) */\nf() {}\n}`;
      expect(errors(name, false)).toEqual([expect.stringMatching(/quote it/)]);
    });

    it("picks one of two methods with the same name", () => {
      const code = `class C {\n/** @cfgAttr("debug") */\nf() { return "on"; }\n/** @cfgAttr("!debug") */\nf() { return "off"; }\n}`;
      expect(run(code, "new C().f()", true)).toBe("on");
      expect(run(code, "new C().f()", false)).toBe("off");
    });

    it("tells a static method from an instance method of the same name", () => {
      const code = `class C {\n/** @cfgAttr("debug") */\nf() {}\nstatic f() {}\n}`;
      expect(run(code, `"f" in new C()`, false)).toBe(false);
      expect(run(code, `"f" in C`, false)).toBe(true);
      // The overloads are the static method's.
      const overloaded = `class C {\n/** @cfgAttr("debug") */\nf() {}\nstatic f(a: string): void;\nstatic f(a: unknown): void {}\n}`;
      expect(run(overloaded, `"f" in new C()`, false)).toBe(false);
    });
  });

  it("reports a tag without parentheses on a class member too", () => {
    for (const member of ["f() {}", "constructor() {}"]) {
      expect(errors(`class C {\n/** @cfgAttr debug */\n${member}\n}`, true)).toHaveLength(1);
    }
  });

  it("leaves the tag of a macro that isn't loaded alone, whatever is in it", () => {
    expect(errors(`/** @schema(DB) */\ninterface Db {}`, true)).toEqual([]);
  });

  it("reports a variable, whichever way the condition goes", () => {
    for (const debug of [true, false]) {
      const found = errors(`/** @cfgAttr("debug") */\nconst x = 1;`, debug);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(/variable/);
    }
  });
});
