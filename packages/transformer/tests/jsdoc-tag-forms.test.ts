/**
 * Each macro that PEP-070 keeps as a JSDoc tag, on each kind of declaration it
 * works on: after the error of a decorator (TS9232), its output and other errors are the tag's.
 */
import { describe, it, expect, afterAll } from "vitest";
import * as ts from "typescript";
import { defineAttributeMacro, globalRegistry, isImportUsedByJSDocTag } from "@typesugar/core";
import { setCfgConfig } from "@typesugar/macros";
import "../../contracts/src/macros.js";
import "../../effect/src/macros.js";
import "../../type-system/src/macros.js";
import { applyEdits } from "../src/fix.js";
import { transformCode } from "../src/pipeline.js";

/** Third-party macros that rebuild a method: `@tagged("t")` adds a first statement. */
for (const [name, takesTagArguments] of [
  ["tagged", true],
  ["untagged", false],
] as const) {
  globalRegistry.register(
    defineAttributeMacro({
      name,
      module: "tagged-macros",
      validTargets: ["method"],
      expandsTaggedMembers: true,
      takesTagArguments,
      expand(ctx, _decorator, target, args) {
        if (!ts.isMethodDeclaration(target) || !target.body) return target;
        const f = ctx.factory;
        const first = f.createExpressionStatement(
          f.createVoidExpression(args[0] ?? f.createNumericLiteral(0))
        );
        return f.updateMethodDeclaration(
          target,
          target.modifiers,
          target.asteriskToken,
          target.name,
          target.questionToken,
          target.typeParameters,
          target.parameters,
          target.type,
          f.updateBlock(target.body, [first, ...target.body.statements])
        );
      },
    })
  );
}

afterAll(() => setCfgConfig({}));

/** The name that the first import of `source` has, in a program with `item` as the module `./item`. */
function programOf(source: string, item?: string) {
  const fileName = "/virtual/used.ts";
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const other = "/virtual/item.ts";
  const host = ts.createCompilerHost({});
  host.directoryExists = () => true;
  host.fileExists = (name) => name === fileName || (name === other && item !== undefined);
  host.getSourceFile = (name) =>
    name === fileName
      ? file
      : name === other && item !== undefined
        ? ts.createSourceFile(other, item, ts.ScriptTarget.Latest, true)
        : undefined;
  const program = ts.createProgram([fileName], { noLib: true, types: [] }, host);
  const bindings = (file.statements[0] as ts.ImportDeclaration).importClause!.namedBindings;
  const [{ name: imported }] = (bindings as ts.NamedImports).elements;
  return { checker: program.getTypeChecker(), imported };
}

function expand(source: string) {
  const { code, diagnostics } = transformCode(source, { fileName: "/virtual/jsdoc-tag-forms.ts" });
  // TS9232: only a decorator gives it, and `fixed` reads it.
  const errors = diagnostics
    .filter((d) => d.severity === "error" && d.code !== 9232)
    .map((d) => d.message);
  // Without comments: a tag stays in the output, a decorator goes.
  const js = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, removeComments: true },
  }).outputText;
  const file = ts.createSourceFile("o.ts", code, ts.ScriptTarget.Latest);
  const types = ts.createPrinter({ removeComments: true }).printFile(file);
  return { js, types: types.replace(/\s+/g, " "), errors };
}

/** What `typesugar fix` makes of `source`, which has one removed form (TS9232). */
function fixed(source: string) {
  const { diagnostics } = transformCode(source, { fileName: "/virtual/jsdoc-tag-forms.ts" });
  const fixes = diagnostics.filter((d) => d.code === 9232).flatMap((d) => d.data!.fixes);
  expect(fixes.map((f) => f.safe)).toEqual([true]);
  return applyEdits(source, fixes[0].edits);
}

/** The source text that each error is reported at. */
function errorPlaces(source: string): string[] {
  return transformCode(source, { fileName: "/virtual/jsdoc-tag-forms.ts" })
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => source.slice(d.start, d.start! + d.length!));
}

const EFFECT = `import { Effect } from "effect";\nimport "@typesugar/effect";\n`;
const TYPES = `import "@typesugar/type-system";\n`;
const SUGAR = `import "typesugar";\n`;
const GEN = "Effect.gen(function* () { const x = yield* Effect.succeed(1); return x; })";
const MAPS = "Effect.map(Effect.map(Effect.succeed(1), (x) => x + 1), (x) => x * 2)";

/** [macro, declaration, imports, whether the output differs from no macro] */
const forms: Array<[string, string, string, string, boolean]> = [
  ["extension", "a function", "export function twice(n: number) { return n * 2; }", SUGAR, false],
  [
    "tailrec",
    "a function",
    "function f(n: number): number { return n ? f(n - 1) : 0; }",
    SUGAR,
    true,
  ],
  [
    "service",
    "an interface",
    "export interface Db { get(): Effect.Effect<number>; }",
    EFFECT,
    true,
  ],
  ["hkt", "an interface", "export interface Box<A> { value: A }", SUGAR, true],
  ["hkt", "a type", "export type Box<A> = { value: A };", SUGAR, true],
  ["reflect", "an interface", "export interface P { x: number }", SUGAR, true],
  ["reflect", "a class", "export class P { x = 1; }", SUGAR, true],
  ["reflect", "a type", "export type P = { x: number };", SUGAR, true],
  ["Generic", "an interface", "export interface P { x: number }", SUGAR, true],
  ["Generic", "a class", "export class P { x = 1; }", SUGAR, true],
  ["Generic", "a type", "export type P = { x: number };", SUGAR, true],
  ["typeclass", "an interface", "export interface Show<A> { show(a: A): string }", SUGAR, true],
  ["existential", "an interface", "export interface H<T> { run(t: T): void }", TYPES, true],
  [
    "phantom",
    "a class",
    `export class Door { @transition("shut", "open") open() {} }`,
    TYPES,
    true,
  ],
  ["pure", "a function", "export function f(n: number) { return n; }", TYPES, false],
  ["compiled", "a const", `export const p = ${GEN};`, EFFECT, true],
  ["compiled", "a function", `export function p() { return ${GEN}; }`, EFFECT, true],
  ["fused", "a const", `export const p = ${MAPS};`, EFFECT, true],
  ["fused", "a function", `export function p() { return ${MAPS}; }`, EFFECT, true],
  [`cfgAttr("debug")`, "a function", "export function f() {}", SUGAR, true],
  [`cfgAttr("debug")`, "a class", "export class C {}", SUGAR, true],
  [`cfgAttr("debug")`, "an interface", "export interface I { a: 1 }", SUGAR, true],
  [`cfgAttr("debug")`, "a type", "export type T = 1;", SUGAR, true],
  [`cfgAttr("debug")`, "a const", "export const c = 1;", SUGAR, false],
  [`effect("io")`, "a function", "export function f() {}", TYPES, false],
];

describe("a macro's JSDoc tag does what its decorator does, and the fix writes it", () => {
  it.each(forms)("@%s on %s", (macro, _kind, declaration, imports, changes) => {
    setCfgConfig({ debug: false });
    const plain = expand(`${imports}${declaration}\n`);
    const tagged = `${imports}/** @${macro} */\n${declaration}\n`;
    const decorated = `${imports}@${macro}\n${declaration}\n`;
    const tag = expand(tagged);
    expect(tag).toEqual(expand(decorated));
    expect(fixed(decorated)).toBe(tagged);
    expect(tag.types !== plain.types, tag.types).toBe(changes);
  });

  it.each([
    ["pure", "f() { return 1; }"],
    ["pure", "get f() { return 1; }"],
    [`effect("io")`, "f() { return 1; }"],
    [`effect("io")`, "static f() { return 1; }"],
  ])("@%s on a class member: %s", (macro, member) => {
    const inClass = (mark: string) => `${TYPES}export class C {\n${mark}\n${member}\n}\n`;
    const [tagged, decorated] = [inClass(`/** @${macro} */`), inClass(`@${macro}`)];
    expect(expand(tagged)).toEqual(expand(decorated));
    expect(fixed(decorated)).toBe(tagged);
  });

  it("passes the arguments of a third-party macro, and expands what is in the member it gives", () => {
    setCfgConfig({ debug: true });
    const { js, errors } = expand(
      `import "tagged-macros";\nimport { cfg } from "typesugar";\nexport class C {\n/** @tagged({ a: [-1, true] }) */\nf() { return cfg("debug", "on", "off"); }\n}\n`
    );
    expect(errors).toEqual([]);
    expect(js.replace(/\s+/g, " ")).toContain('f() { void { a: [-1, true] }; return "on"; }');
  });

  it("passes no arguments to a macro that doesn't say it takes them in a tag", () => {
    const { js, errors } = expand(
      `import "tagged-macros";\nexport class C {\n/** @untagged(see the guide) */\nf() {}\n/** @untagged("t") */\ng() {}\n}\n`
    );
    expect(errors).toEqual([]);
    expect(js.match(/void 0/g)).toHaveLength(2);
  });

  it("does nothing on a class member for a macro that doesn't expand there", () => {
    const inClass = (mark: string) =>
      expand(
        `${SUGAR}export class C {\n${mark}\nf(n: number): number { return n ? this.f(n - 1) : 0; }\n}\n`
      );
    expect(inClass("/** @tailrec */")).toEqual(inClass(""));
  });
});

describe("an import that only a class member's tag uses", () => {
  it.each([
    ["cfgAttr", `cfgAttr("!debug")`, "typesugar"],
    ["effect", `effect("io")`, "@typesugar/type-system"],
    ["pure", "pure", "@typesugar/type-system"],
  ])("is removed with the macro: %s", (name, macro, module) => {
    const source = `import { ${name} } from "${module}";\nexport class C {\n/** @${macro} */\nf() { return 1; }\n}\n`;
    setCfgConfig({ debug: false });
    // Not from `js`: TypeScript drops an unused import itself.
    const { types } = expand(source);
    expect(types).toContain("f()");
    expect(types).not.toContain("import");
  });

  it.each([
    [`cfgAttr("!debug")`, true],
    ["deprecated", false],
  ])("counts as used by the tag @%s: %s", (tag, used) => {
    const { checker, imported } = programOf(
      `import { cfgAttr } from "typesugar";\nclass C {\n/** @${tag} */\nf() {}\n}\n`
    );
    expect(isImportUsedByJSDocTag(imported, checker)).toBe(used);
  });

  it.each([
    ["it", "", "Item", true],
    ["another type, declared nearer", "interface Item {}", "Item", false],
    ["it, beside a nearer value", "const Item = 1;", "Item", true],
    ["it by `typeof`, beside a nearer type", "interface Item {}", "typeof Item", true],
    ["another value by `typeof`", "const Item = 1;", "typeof Item", false],
  ])("counts as used by a tag whose text means %s", (_, nearer, text, used) => {
    const { checker, imported } = programOf(
      `import { Item } from "./item";\nnamespace Shop {\n${nearer}\n/** @impl Show<${text}> */\nconst show = 1;\n}\n`
    );
    expect(isImportUsedByJSDocTag(imported, checker)).toBe(used);
  });

  // A typeclass, or a derive macro.
  it.each(["export type Item = 1;", "export const Item = 1;"])(
    "counts as used by a derive's list: %s",
    (item) => {
      const { checker, imported } = programOf(
        `import { Item } from "./item";\n/** @derive(Item) */\ninterface P { n: number }\n`,
        item
      );
      expect(isImportUsedByJSDocTag(imported, checker)).toBe(true);
    }
  );
});

describe("a tag's argument that is not a literal", () => {
  it.each([
    ["effect", "function f() {}", TYPES],
    ["cfgAttr", "class C {}", SUGAR],
    ["decidable", "type T = 1;", `import "@typesugar/contracts";\n`],
  ])("is an error of @%s, and nothing expands", (macro, declaration, imports) => {
    const plain = expand(`${imports}${declaration}\n`);
    const tag = expand(`${imports}/** @${macro}(CONST) */\n${declaration}\n`);
    expect(tag.errors).toEqual([expect.stringMatching(/`CONST` isn't one/)]);
    expect(tag.types).toBe(plain.types);
  });

  it.each([
    ["reflect", "all", "export interface P { x: number }", SUGAR],
    ["hkt", "F", "export interface Box<A> { value: A }", SUGAR],
    ["tailrec", "yes", "function f(n: number): number { return n ? f(n - 1) : 0; }", SUGAR],
    ["extension", "Point", "export function twice(n: number) { return n * 2; }", SUGAR],
    ["pure", "no io", "export function f(n: number) { return n; }", TYPES],
  ])("is documentation for @%s, which takes none: (%s)", (macro, text, declaration, imports) => {
    const tag = expand(`${imports}/** @${macro}(${text}) */\n${declaration}\n`);
    expect(tag).toEqual(expand(`${imports}/** @${macro} */\n${declaration}\n`));
    expect(tag.errors).toEqual([]);
  });

  it("is where the error is", () => {
    expect(
      errorPlaces(`${TYPES}/**\n * Saves.\n * @effect("io", KIND)\n */\nfunction f() {}\n`)
    ).toEqual(["KIND"]);
  });

  it("is left alone where the file doesn't import the macro", () => {
    expect(expand(`/** @effect(CONST) */\nexport function f() {}\n`).errors).toEqual([]);
  });

  it("is documentation where nothing is imported", () => {
    const source = `/** @schema(x) */\nexport interface User { id: number }\n/** @pure(y) */\nexport function f() {}\n`;
    expect(expand(source).errors).toEqual([]);
  });

  it("is text for a macro that reads its own", () => {
    const source = `${SUGAR}/** @adt { None: null } */\ntype O<A> = Some<A> | None;\ninterface Some<A> { value: A }\ninterface None {}\n`;
    expect(expand(source).errors).toEqual([]);
    const opaque = `${SUGAR}/** @opaque(string | null) */\nexport interface Name { trim(): string }\n`;
    expect(expand(opaque).errors).toEqual([]);
  });
});

describe("a macro's tag with arguments after other text on its line", () => {
  function warnings(source: string): string[] {
    return transformCode(source, { fileName: "/virtual/jsdoc-tag-forms.ts" })
      .diagnostics.filter((d) => /ignored here/.test(d.message))
      .map((d) => `${d.severity} ${source.slice(d.start, d.start! + d.length!).trim()}`);
  }

  it.each([
    ["a sentence", `/** Dev only. @cfgAttr("nope") */`, "cfgAttr"],
    ["another tag", `/** @pure @effect("io") */`, "effect"],
    ["a bullet", `/**\n * - @effect("io") writes\n */`, "effect"],
    ["a bullet that is a star", `/**\n * * @effect("io") writes\n */`, "effect"],
    ["a sentence above a reference", `/**\n * Like @effect("io")\n * @see f\n */`, "effect"],
    ["the text of a parameter", `/** @param x like @effect("io") */`, "effect"],
    ["code in backticks", `/** Like \`g\`: @effect("io") */`, "effect"],
    ["code in double backticks", `/** Like \`\`a \`b\`\`: @effect("io") */`, "effect"],
    [
      "a sentence below an example",
      `/**\n * @example f()\n * @returns @effect("io")\n */`,
      "effect",
    ],
  ])("is a warning after %s, and runs nothing", (_, comment, name) => {
    const imports = `${SUGAR}${TYPES}`;
    for (const source of [
      `${imports}${comment}\nexport function f() {}\n`,
      `${imports}export class C {\n${comment}\nf() {}\n}\n`,
    ]) {
      expect(warnings(source)).toEqual([expect.stringMatching(`^warning @${name}\\(`)]);
      expect(expand(source).js).toContain("f()");
    }
  });

  it.each([
    ["no list", "/** Dev only, see @cfgAttr for more */"],
    ["a list after a space", "/** The @effect (io) of this */"],
    ["a macro that takes no arguments", "/** Not @tailrec(yes) */"],
    ["a name no macro has", `/** See @nothing("x") */`],
    ["the string of another tag", `/** @cfgAttr("'see @effect(1)' !== 'a'") */`],
    ["a fenced example", '/**\n * ```ts\n * f(); // @cfgAttr("x")\n * ```\n */'],
    ["an open backtick", `/** Written as \`foo @effect("io")\` here */`],
    ["open double backticks", `/** Written as \`\`@effect("io")\`\` here */`],
    ["a backtick in double ones", `/** Written as \`\`a \`b @effect("io")\`\` here */`],
    ["the text of an example", `/** @example @effect("io") f() */`],
    ["an example's code", `/**\n * @example\n * const a = 1; // @effect("io")\n */`],
    ["a reference", `/** @see @effect("io") */`],
    ["a comment in a comment", `/**\n * /** @cfgAttr("x") *\\/\n */`],
    ["a line of such a comment", `/**\n * /**\n *  * @cfgAttr("x")\n *  *\\/\n */`],
  ])("is no warning for %s", (_, comment) => {
    expect(warnings(`${SUGAR}${TYPES}${comment}\nexport function f() {}\n`)).toEqual([]);
  });

  it.each([
    ["is a warning", `/** @effect("io") */`, 1],
    ["is a mention in a fence", '/**\n * ```ts\n * @effect("io")\n * ```\n */', 0],
    ["has no list", "/** @effect of the change */", 0],
  ])("in a comment above the last one %s", (_, comment, count) => {
    const imports = `${SUGAR}${TYPES}`;
    for (const source of [
      `${imports}${comment}\n/** The log. */\nexport function f() {}\n`,
      `${imports}${comment}\n/** @cfgAttr("nope") */\nexport const f = 1;\n`,
      `${imports}export class C {\n${comment}\n/** The log. */\nf() {}\n}\n`,
    ]) {
      expect(warnings(source)).toHaveLength(count);
      if (count) expect(warnings(source)[0]).toMatch(/^warning @effect\("io"\)/);
    }
  });

  describe("in a comment on the same line as the code before it", () => {
    const IMPORTS = `${SUGAR}import type { Eq } from "@typesugar/std";\n`;

    it.each([
      ["namespace N { /** @derive(Eq) */ export interface P { x: number } }", "derive"],
      ["namespace N { /** @impl */ export const e: Eq<object> = {} as any; }", "impl"],
      ["namespace N { /** @impl */\nexport const e: Eq<object> = {} as any; }", "impl"],
      ["const a = 1; /** @extension */ function f(n: number) { return n; }", "extension"],
      ["const a = 1; /** @derive(Eq)\n * About it. */ interface P { x: number }", "derive"],
      ['class C { /** @cfgAttr("nope") */ f() {} }', "cfgAttr"],
      ["/** @typeclass */\ninterface Neg<A> { /** @op - */ neg(a: A): A }", "op"],
    ])("%s is a warning", (code, tag) => {
      const source = `${IMPORTS}${code}\n`;
      expect(warnings(source)).toEqual([expect.stringMatching(`^warning @${tag}`)]);
    });

    it.each([
      "namespace N {\n/** @derive(Eq) */ export interface P { x: number } }",
      "const a = 1; /** What @derive(Eq) is. */ interface P { x: number }",
      // It is about the code before it.
      "const a = 1; /** @impl */\nconst b = 2;",
      "/** @typeclass */\ninterface Neg<A> { /** the @op tag */ neg(a: A): A }",
    ])("%s is none", (code) => {
      expect(warnings(`${IMPORTS}${code}\n`)).toEqual([]);
    });
  });

  describe("in a comment above the last one, a tag of any macro", () => {
    const IMPORTS = `${SUGAR}${TYPES}import type { Eq } from "@typesugar/std";\ninterface Show<A> { show(a: A): string }\n`;
    const P = "export interface P { x: number }";
    const IMPL = "export const showP: Show<{ x: number }> = { show: (p) => String(p.x) };";
    const F = "export function f(n: number): number { return n; }";
    const messages = (comment: string, declaration: string) => {
      const above = `${comment}\n/** About it. */\n`;
      const source = declaration === "method" ? `class C {\n${above}f() {} }` : above + declaration;
      const { diagnostics } = transformCode(`${IMPORTS}${source}\n`, {
        fileName: "/virtual/jsdoc-tag-forms.ts",
      });
      return diagnostics.map((d) => `${d.severity} ${/@\S+ is ignored here/.exec(d.message)}`);
    };

    it.each([
      ["/** @derive(Eq) */", P, "@derive(...)"],
      ["/** @derive Eq */", P, "@derive"],
      ["/**\n * @derive(Eq)\n * It is compared by its field.\n */", P, "@derive(...)"],
      ["/** @derive(Hash) */", P, "@derive(...)"], // not imported: the last comment says so
      ["/** @derive(Eq) */", IMPL, "@derive(...)"],
      ["/** @typeclass */", "export interface Size<A> { size(a: A): number }", "@typeclass"],
      ["/** @impl Show<{ x: number }> */", IMPL, "@impl"],
      ["/** @tailrec */", F, "@tailrec"],
      ["/** @tailrec **/", F, "@tailrec"],
      ["/** @tailrec(yes) */", F, "@tailrec(...)"],
      ["/** @pure */", F, "@pure"],
      ["/** @pure */", "method", "@pure"],
    ])("%s is a warning on %s", (comment, declaration, tag) => {
      expect(messages(comment, declaration)).toEqual([`warning ${tag} is ignored here`]);
    });

    it.each([
      ["/** @derive(Eq) of the type it is for */", IMPL],
      ["/** Like @tailrec */", F],
      // Nor would they do anything in the last comment.
      ["/** @tailrec */", "method"],
      ["/** @derive(Eq) */", "method"],
    ])("%s is no warning on %s", (comment, declaration) => {
      expect(messages(comment, declaration)).toEqual([]);
    });
  });

  it.each([
    ["is a warning", "/** @typeclass @derive(Eq) */", 1],
    ["is prose with more text after it", "/** Has @derive(Eq) support */", 0],
    ["is another tool's where the name isn't imported", "/** Has @derive(Hash) */", 0],
  ])("a derive after other text %s", (_, comment, count) => {
    const source = `${SUGAR}import type { Eq } from "@typesugar/std";\n${comment}\nexport interface P { x: number }\n`;
    expect(warnings(source)).toHaveLength(count);
  });

  describe("is no warning, in a comment above the last one or later on a line,", () => {
    const EQ = `import type { Eq } from "@typesugar/std";\n`;
    const P = "export interface P { x: number }\n";
    const F = "export function f(n: number): number { return n; }\n";
    const LAST = "/** About it. */\n";

    it.each([
      ["@impl of another tool", `/** @impl */\n${LAST}export class C {}\n`],
      ["@extension of another tool", `/** @extension */\n${LAST}${F}`],
      ["a derive of a local type", `interface Debug {}\n/** @derive(Debug) */\n${LAST}${P}`],
      ["a derive in a sentence", `interface Debug {}\n/** Has @derive(Debug) */\n${P}`],
    ])("in a file without typesugar: %s", (_, source) => {
      expect(warnings(source)).toEqual([]);
      expect(warnings(SUGAR + source)).toHaveLength(1);
    });

    it.each([
      ["derive", `/** @derive(Eq) */\n${LAST}${P}`],
      ["derive", `/** Has @derive(Eq) */\n${P}`],
      ["typeclasses", `/** @typeclass */\n${LAST}export interface S<A> { s(a: A): number }\n`],
    ])("in a file that turns %s off", (feature, source) => {
      expect(warnings(`"use no typesugar ${feature}";\n${SUGAR}${EQ}${source}`)).toEqual([]);
      expect(warnings(`${SUGAR}${EQ}${source}`)).toHaveLength(1);
    });

    it.each([
      ["a sentence about a derive, on a function", `/** Checks a type with @derive(Eq) */\n${F}`],
      ["one on a constant", `/** The type has @derive(Eq) */\nexport const n = 1;\n`],
      ["text after a macro's name", `/** @pure helpers only below this line */\n${LAST}${F}`],
      ["a derive of nothing", `/** @derive */\n${LAST}${P}`],
      ["a derive that the last comment has", `/** @derive(Eq) */\n/** @derive(Eq) */\n${P}`],
      [
        "a derive that a decorator has",
        `/** @derive(Eq) */\n${LAST}@derive(Eq)\nexport class C {}\n`,
      ],
      ["a tag that the last comment has", `/** @tailrec */\n/** @tailrec */\n${F}`],
      ["the same arguments", `/** @effect("io") */\n/** @effect("io") */\n${F}`],
      [
        "a tag that a decorator has",
        `class C {\n/** @effect("io") */\n${LAST}@effect("io")\nf() {} }\n`,
      ],
      [
        "a macro that expands class members, on an object's",
        `export const o = {\n/** @cfgAttr("debug") */\n${LAST}f: () => 1 };\n`,
      ],
    ])("for %s", (_, source) => {
      expect(warnings(`${SUGAR}${TYPES}${EQ}${source}`)).toEqual([]);
    });

    it.each([
      ["one more name", `/** @derive(Eq, Clone) */\n/** @derive(Eq) */\n${P}`],
      ["other arguments", `/** @effect("io") */\n/** @effect("net") */\n${F}`],
      ["no arguments", `/** @effect */\n${LAST}${F}`],
      ["text below its line", `/**\n * @tailrec\n * It counts down.\n */\n${LAST}${F}`],
      ["a class member", `class C {\n/** @cfgAttr("debug") */\n${LAST}f() {} }\n`],
    ])("but is one for a tag with %s", (_, source) => {
      expect(warnings(`${SUGAR}${TYPES}${EQ}${source}`)).toHaveLength(1);
    });
  });

  it.each(["tagged-macros", "tagged-macros/methods"])("also with only %s imported", (module) => {
    for (const comment of ['/** @tagged("t") */\n/** It runs. */', '/** Runs. @tagged("t") */']) {
      const source = (from: string) =>
        `import "${from}";\nexport class C {\n${comment}\nf() {} }\n`;
      expect(warnings(source(module))).toEqual([expect.stringMatching(/^warning @tagged\("t"\)/)]);
      expect(warnings(source("other-macros"))).toEqual([]);
    }
  });

  it("is documentation in a file that doesn't import the macro", () => {
    expect(warnings(`/** Has @effect("io") */\nexport function f() {}\n`)).toEqual([]);
  });
});
