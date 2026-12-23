/**
 * Each macro that PEP-070 keeps as a JSDoc tag, on each kind of declaration it
 * works on: the tag gives the output and the errors that the decorator gives.
 */
import { describe, it, expect, afterAll } from "vitest";
import * as ts from "typescript";
import { setCfgConfig } from "@typesugar/macros";
import "../../contracts/src/macros.js";
import "../../effect/src/macros.js";
import "../../type-system/src/macros.js";
import { transformCode } from "../src/pipeline.js";

afterAll(() => setCfgConfig({}));

function expand(source: string) {
  const { code, diagnostics } = transformCode(source, { fileName: "/virtual/jsdoc-tag-forms.ts" });
  const errors = diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
  // Without comments: a tag stays in the output, a decorator goes.
  const js = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, removeComments: true },
  }).outputText;
  const file = ts.createSourceFile("o.ts", code, ts.ScriptTarget.Latest);
  const types = ts.createPrinter({ removeComments: true }).printFile(file);
  return { js, types: types.replace(/\s+/g, " "), errors };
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

describe("a macro's JSDoc tag does what its decorator does", () => {
  it.each(forms)("@%s on %s", (macro, _kind, declaration, imports, changes) => {
    setCfgConfig({ debug: false });
    const plain = expand(`${imports}${declaration}\n`);
    const tag = expand(`${imports}/** @${macro} */\n${declaration}\n`);
    const decorator = expand(`${imports}@${macro}\n${declaration}\n`);
    expect(tag).toEqual(decorator);
    expect(tag.types !== plain.types, tag.types).toBe(changes);
  });

  it.each([
    ["pure", "f() { return 1; }"],
    ["pure", "get f() { return 1; }"],
    [`effect("io")`, "f() { return 1; }"],
    [`effect("io")`, "static f() { return 1; }"],
  ])("@%s on a class member: %s", (macro, member) => {
    const inClass = (mark: string) => expand(`${TYPES}export class C {\n${mark}\n${member}\n}\n`);
    expect(inClass(`/** @${macro} */`)).toEqual(inClass(`@${macro}`));
  });
});

describe("an import that only a class member's tag uses", () => {
  it.each([
    ["cfgAttr", `cfgAttr("!debug")`, "typesugar"],
    ["effect", `effect("io")`, "@typesugar/type-system"],
    ["pure", "pure", "@typesugar/type-system"],
  ])("is removed with the macro: %s", (name, macro, module) => {
    const { js } = expand(
      `import { ${name} } from "${module}";\nexport class C {\n/** @${macro} */\nf() { return 1; }\n}\n`
    );
    expect(js).toContain("f()");
    expect(js).not.toContain("import");
  });
});

describe("a tag's argument that is not a literal", () => {
  it.each([
    ["Generic", "interface P { x: number }", SUGAR],
    ["service", "interface Db { get(): Effect.Effect<number>; }", EFFECT],
    ["effect", "function f() {}", TYPES],
    ["cfgAttr", "class C {}", SUGAR],
  ])("is an error of @%s, and nothing expands", (macro, declaration, imports) => {
    const plain = expand(`${imports}${declaration}\n`);
    const tag = expand(`${imports}/** @${macro}(CONST) */\n${declaration}\n`);
    expect(tag.errors).toEqual([expect.stringMatching(/`CONST` isn't one.*decorator/)]);
    expect(tag.types).toBe(plain.types);
  });

  it("is left alone where the file doesn't import the macro", () => {
    expect(expand(`/** @effect(CONST) */\nexport function f() {}\n`).errors).toEqual([]);
  });

  it("is text for a macro that reads its own", () => {
    const source = `${SUGAR}/** @adt { None: null } */\ntype O<A> = Some<A> | None;\ninterface Some<A> { value: A }\ninterface None {}\n`;
    expect(expand(source).errors).toEqual([]);
  });
});
