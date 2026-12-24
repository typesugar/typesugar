/**
 * A macro's JSDoc tag runs beside a decorator, and on a function with a
 * contract block: both rebuild the declaration, and a rebuilt one has no JSDoc.
 * Each case compiles to what it does with the tag written as a decorator too.
 */
import * as ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { defineAttributeMacro, globalRegistry } from "@typesugar/core";
import { setCfgConfig } from "@typesugar/macros";
import { transformCode } from "../src/pipeline.js";

afterEach(() => setCfgConfig({}));

let files = 0;
function compile(code: string) {
  // Inside a package, so that imports resolve from it.
  const fileName = new URL(`./beside-${files++}.virtual.ts`, import.meta.url).pathname;
  return transformCode(code, { fileName });
}

function transform(source: string) {
  const compiled = compile(source);
  // TS9232: the decorator form is retired. Only the decorator gives it.
  const diagnostics = compiled.diagnostics.filter((d) => d.code !== 9232);
  const { code } = compiled;
  return {
    // A decorator keeps the import of its macro, or a tag does: TypeScript removes both.
    code: code
      .replace(/beside-\d+\.virtual/g, "")
      .replace(/\/\*\*.*?\*\//gs, "")
      .replace(/^import .*$/gm, "")
      .replace(/\s+/g, " "),
    messages: diagnostics.map((d) => d.message),
    at: diagnostics.map((d) => source.slice(d.start).split("\n")[0]),
  };
}

/** What `macro` does as a tag and as a decorator of `rest`, which is the same. */
function both(before: string, macro: string, rest: string) {
  const { code, messages } = transform(`${before}/** ${macro} */\n${rest}\n`);
  const decorated = transform(`${before}${macro}\n${rest}\n`);
  expect({ code, messages }).toEqual({ code: decorated.code, messages: decorated.messages });
  return { code, messages };
}

const IMPORTS = `import "@typesugar/contracts/syntax";
import { invariant, laws } from "@typesugar/contracts";
import { pure, effect } from "@typesugar/type-system";
import { cfgAttr, derive, reflect, tailrec, typeclass, impl } from "typesugar";
import { Clone, Eq } from "@typesugar/std";
`;
const P = "export class P { constructor(public x: number) {} }";
const CONTRACT = "requires: { n >= 0; }";

describe("a tag does what its decorator does", () => {
  it.each([
    ["derive", "@derive(Eq)", `@invariant((self) => self.x >= 0)\n${P}`, /P\.Eq|namespace P/],
    ["reflect", "@reflect", `@invariant((self) => self.x >= 0)\n${P}`, /__P_meta__/],
    ["derive, beside a tag's", "@reflect", `@derive(Eq)\n${P}`, /__P_meta__/],
    ["derive, beside another package's", "@derive(Eq)", `@log\n${P}`, /@log/],
    [
      "pure",
      "@pure",
      `export function f(n: number): number { ${CONTRACT} count = n; return n; }`,
      /n >= 0/,
    ],
  ])("%s", (_, macro, rest, expected) => {
    const context = `${IMPORTS}declare const log: any;\nlet count = 0;\nvoid count;\n`;
    const tag = both(context, macro, rest);
    expect(tag.code).toMatch(expected);
  });

  // What the other macros make of the declaration goes with it.
  it.each([
    ["a function", `export function dump(n: number): number { ${CONTRACT} return n; }`],
    ["derives", `@derive(Eq)\n${P}`],
    ["a class whose macro takes only classes", `@invariant((self) => self.x >= 0)\n${P}`],
  ])("cfgAttr, which removes %s", (_, rest) => {
    setCfgConfig({ debug: false });
    const removed = both(IMPORTS, `@cfgAttr("debug")`, rest);
    expect(removed.messages).toEqual([]);
    expect(removed.code).not.toMatch(/dump|\bP\b/);
  });

  it("derive, before a cfgAttr that removes the class", () => {
    setCfgConfig({ debug: false });
    const removed = both(IMPORTS, "@derive(Eq)", `@cfgAttr("debug")\n${P}`);
    expect(removed.messages).toEqual([]);
    expect(removed.code).not.toMatch(/\bP\b/);
  });

  describe("tailrec, on a function with", () => {
    const sum = (block: string) =>
      `export function sum(n: number, acc: number): number {\n${block}\nif (n === 0) return acc;\nreturn sum(n - 1, acc + n); }`;

    it("requires:, checked in each step", () => {
      const { code, messages } = both(IMPORTS, "@tailrec", sum(CONTRACT));
      expect(messages).toEqual([]);
      expect(code).toMatch(/while \(true\).*Precondition failed: n >= 0.*continue/);
    });

    it("ensures:, which is checked after the call", () => {
      const { messages } = both(IMPORTS, "@tailrec", sum("ensures: (r) => { r >= acc; }"));
      expect(messages).toEqual([
        expect.stringMatching(/not in tail position: an `ensures:` block is checked after/),
      ]);
    });

    it("a call in a function of its own, and requires:", () => {
      const nested = sum(CONTRACT).replace("sum(n - 1, acc + n)", "[n].map((m) => sum(m, acc))[0]");
      const { messages } = both(IMPORTS, "@tailrec", nested);
      expect(messages).toEqual([expect.stringMatching(/inside a nested function/)]);
    });
  });

  it("impl, where the decorator that stays reads the instance", () => {
    const rest = `@laws(false)\nexport const showNumber: Show<number> = { show: String };\n`;
    const context = `${IMPORTS}/** @typeclass */\nexport interface Show<A> { show(a: A): string }\n`;
    const tag = transform(`${context}/** @impl Show<number> */\n${rest}`);
    expect(tag.code).toEqual(transform(`${context}@impl("Show<number>")\n${rest}`).code);
    expect(tag.code).toContain("get number()");
  });
});

it("the imports that only the tag uses go, as without the decorator", () => {
  const alone = `import { Eq } from "@typesugar/std";\ndeclare const log: any;\n/** @derive(Eq) */\n`;
  const importsOf = (rest: string) => compile(alone + rest).code.match(/^import .*$/gm);
  expect(importsOf(`@log\n${P}\n`)).toEqual(importsOf(`${P}\n`));
});

describe("the tag is read once", () => {
  it.each([
    ["beside a decorator", `@reflect\n${P}`],
    ["beside another package's decorator", `@log\n${P}`],
    ["on a contract block", `export function f(n: number): number { ${CONTRACT} return n; }`],
  ])("%s", (_, rest) => {
    const { messages } = transform(`import "@typesugar/contracts/syntax";
import { reflect } from "typesugar";\ndeclare const log: any;\n/** @derive(Missing) */\n${rest}\n`);
    expect(messages).toEqual([expect.stringContaining("Missing")]);
  });

  it("beside a decorator, where its macro doesn't apply", () => {
    const { messages } = transform(`import { reflect, tailrec } from "typesugar";
/** @reflect */\n@tailrec\nexport function f(n: number): number { return n ? f(n - 1) : n; }\n`);
    expect(messages).toEqual([expect.stringContaining("@reflect is not supported on a function")]);
  });
});

describe("a tag beside a decorator of its macro", () => {
  it.each([
    ["documents it", "@reflect so that the form can list its fields", `@reflect\n${P}`],
    ["has names that the decorator has too", "@derive(Eq)", `@derive(Eq)\n${P}`],
  ])("%s", (_, tag, rest) => {
    const { code, messages } = transform(`${IMPORTS}/** ${tag} */\n${rest}\n`);
    expect(messages).toEqual([]);
    expect(code).toBe(transform(`${IMPORTS}${rest}\n`).code);
  });

  it("adds its derives to the decorator's", () => {
    const { code } = transform(`${IMPORTS}/** @derive(Eq, Clone) */\n@derive(Eq)\n${P}\n`);
    expect(code.match(/export const (Eq|Clone)\b/g)).toHaveLength(2);
  });

  it("is ignored with its arguments, and reported", () => {
    setCfgConfig({ debug: false, beta: true });
    const { code, messages, at } = transform(
      `${IMPORTS}/** @cfgAttr("debug") */\n@cfgAttr("beta")\n${P}\n`
    );
    expect(messages).toEqual([
      expect.stringMatching(/@cfgAttr\(...\) is ignored here: .* has a @cfgAttr decorator too/),
    ]);
    expect(at).toEqual([expect.stringMatching(/^@cfgAttr\("debug"\)/)]);
    expect(code).toContain("class P");
  });
});

// `@testCases` replaces the function by its tests, each with a copy of the body.
it.each(["", "/** @pure */"])("each test of @testCases has the check of requires: %s", (tag) => {
  const { code, messages } = transform(`import "@typesugar/contracts/syntax";
import { testCases } from "@typesugar/testing";
import { pure } from "@typesugar/type-system";
${tag}\n@testCases([{ n: 1 }, { n: 2 }])\nexport function adds(n: number) { ${CONTRACT} n + 1; }\n`);
  expect(messages).toEqual([]);
  expect(code.match(/it\("adds .*?Precondition failed: n >= 0/g)).toHaveLength(2);
});

// Those copies share the nodes inside.
describe.each(["", "@pure", "/** @pure */"])(
  "each has the check of what is inside it: %s",
  (head) => {
    const G = `g(k: number): number { requires: { k > 5; } return k; }`;
    it.each([
      ["a function", `${head}\nfunction ${G}\ng(n);`],
      ["a method", `class Q { x = 1;\n${head}\n${G} }\nnew Q().g(n);`],
      [
        "a method of a class with an invariant",
        `@invariant((q: Q) => q.x > 0)\nclass Q { x = 1;\n${head}\n${G} }\nnew Q().g(n);`,
      ],
    ])("%s", (_, body) => {
      const { code, messages } = transform(`${IMPORTS}
import { testCases } from "@typesugar/testing";
@testCases([{ n: 6 }, { n: 7 }])
export function adds(n: number) {\n${body}\n}\n`);
      expect(messages).toEqual([]);
      expect(code.match(/if \(!\(k > 5\)\)/g)).toHaveLength(2);
      expect(code).not.toContain("requires:");
    });
  }
);

it("a macro that leaves no function has no contract to check", () => {
  const [name, module] = ["asNumber", "typesugar"];
  const expand = () => ts.factory.createExpressionStatement(ts.factory.createNumericLiteral(1));
  globalRegistry.register(
    defineAttributeMacro({ name, module, validTargets: ["function"], expand })
  );
  const { code, messages } = transform(
    `${IMPORTS}declare const asNumber: any;\n@asNumber\nexport function f(n: number) { ${CONTRACT} return n; }\n`
  );
  expect(messages).toEqual([]);
  expect(code.trim()).toMatch(/ 1;$/);
});

describe("the labels of a contract", () => {
  const misplaced = `export function f(n: number): number {\n  if (n) { requires: { n >= 0; } }\n  return n;\n}`;

  it.each(["/** @contract */", "@contract", "/** @pure */"])(
    "in the wrong place are reported once, with %s",
    (macro) => {
      const { messages, at } = transform(
        `${IMPORTS.replace("{ invariant", "{ contract, invariant")}${macro}\n${misplaced}\n`
      );
      expect(messages).toEqual([expect.stringMatching(/`requires:` belongs at the top/)]);
      expect(at).toEqual([expect.stringMatching(/^requires: \{/)]);
    }
  );

  it.each(["@pure", "/** @pure */", ""])(
    "in the wrong place are reported once, on a method of a class that a macro rebuilds, with %s",
    (macro) => {
      const method = misplaced.replace("export function f", `${macro}\nm`);
      const { messages } = transform(
        `${IMPORTS}@invariant((self) => self.x >= 0)\nexport class Q {\nx = 1;\n${method}\n}\n`
      );
      expect(messages).toEqual([expect.stringMatching(/`requires:` belongs at the top/)]);
    }
  );

  it("that aren't imported are reported where they are, once", () => {
    const rest = `export function f(n: number): number {\n  requires: { n >= 0; }\n  return n ? f(n - 1) : n;\n}`;
    for (const macro of ["/** @tailrec */", "@tailrec", ""]) {
      const { messages, at } = transform(
        `import { tailrec } from "typesugar";\n${macro}\n${rest}\n`
      );
      expect(messages).toEqual([expect.stringContaining("'requires:' matches the contract macro")]);
      expect(at).toEqual([expect.stringMatching(/^requires: \{/)]);
    }
  });

  it("that aren't imported need no import with @contract", () => {
    const { code, messages } = both(
      `import { contract } from "@typesugar/contracts";\n`,
      "@contract",
      `export function f(n: number): number {\n  requires: { n >= 0; }\n  return n;\n}`
    );
    expect(messages).toEqual([]);
    expect(code).not.toContain("requires:");
  });
});
