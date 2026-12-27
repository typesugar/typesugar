/**
 * The `= implicit()` parameters of a published function (PEP-076). A `.d.ts` has no defaults,
 * so the tag `/** @implicit *\/` says which parameters a call fills in. Our builds write it.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import { emitDeclarations } from "../src/declarations.js";
import {
  type Files,
  run,
  transformAll,
  transformErrors,
  typecheck,
} from "./external-types-harness.js";

const LIB = `import { implicit } from "typesugar";
/** @typeclass */ export interface Show<A> { show(a: A): string }
export interface Dog { bark: string }
/** @impl */ export const showNumber: Show<number> = { show: (n) => "#" + n };
/** Shows it. */
export function shown<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const arrow = <A>(a: A, S: Show<A> = implicit()): string => S.show(a);
export function between<A>(a: A, sep = "-", S: Show<A> = implicit()): string { return sep + S.show(a); }
export class Walker<A> {
  constructor(readonly a: A, readonly S: Show<A> = implicit()) {}
  at(): string { return this.S.show(this.a); }
  static of<A>(a: A, S: Show<A> = implicit()): Walker<A> { return new Walker(a, S); }
  field = <B>(b: B, S: Show<B> = implicit()): string => S.show(b);
  with<B>(b: B, S: Show<B> = implicit()): string { return this.at() + S.show(b); }
}
export class Loud<A> extends Walker<A> { loud(): string { return this.at() + "!"; } }
export namespace ns { export function inner<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); } }
export const ops = {
  show<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); },
  size: 3,
  more: { "arrow-too": <A>(a: A, S: Show<A> = implicit()): string => S.show(a) },
} as const;
function kept<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export { kept as renamed };
export default function <A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
`;

const repoRoot = path.resolve(import.meta.dirname, "../../..");
let dir: string;
let dts: string;
let js: Files;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-implicit-"));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  const compilerOptions = {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    skipLibCheck: true,
    types: [],
    rootDir: "src",
    outDir: "out",
    declaration: true,
  };
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions, include: ["src"] })
  );
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src/lib.ts"), LIB);
  const result = emitDeclarations({ project: path.join(dir, "tsconfig.json") });
  expect(result.diagnostics.map((d) => d.messageText)).toEqual([]);
  dts = fs.readFileSync(path.join(dir, "out/lib.d.ts"), "utf-8");
  const lib = transformAll({ "lib.ts": LIB });
  expect(transformErrors(lib)).toEqual({});
  js = lib.code;
}, 120_000);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** What `main` exports as `out`, where all it has of the library is its `.d.ts`. */
function outOf(main: string, declarations = dts): unknown {
  const source = `import def, { arrow, between, Loud, ns, ops, renamed, shown, Walker, type Dog, type Show } from "./lib.js";
void [def, arrow, between, Loud, ns, ops, renamed, shown, Walker];
${main}`;
  const files = { "lib.d.ts": declarations, "main.ts": source };
  const transformed = transformAll(files, ["main.ts"]);
  expect(transformErrors(transformed)).toEqual({});
  expect(typecheck({ "lib.d.ts": declarations, ...transformed.code })).toEqual([]);
  const code = { ...js, ...transformed.code };
  return run(code, "main.ts", { typesugar: std, "@typesugar/std": std }).out;
}
const errorsOf = (main: string, declarations = dts): string => {
  const source = `import { shown, type Dog } from "./lib.js"; ${main}`;
  const files = { "lib.d.ts": declarations, "main.ts": source };
  return (transformErrors(transformAll(files, ["main.ts"]))["main.ts"] ?? []).join("\n");
};

describe("the declarations", () => {
  it("say which parameters are filled in", () => {
    const tagged = dts.match(/\/\*\* @implicit \*\/ /g) ?? [];
    expect(dts).toContain("shown<A>(a: A, /** @implicit */ S?: Show<A>): string;");
    expect(dts).toContain("/** Shows it. */");
    expect(tagged.length, dts).toBe(12);
  });
});

describe("a call of a published function", () => {
  const calls: [string, string, unknown][] = [
    ["a function", "shown(1)", "#1"],
    ["an arrow function", "arrow(1)", "#1"],
    ["one with an optional parameter before it", "between(1)", "-#1"],
    ["that parameter given", 'between(1, "+")', "+#1"],
    ["a constructor", "new Walker(1).at()", "#1"],
    ["a constructor that a class has from its base", "new Loud(1).loud()", "#1!"],
    ["a static method", "Walker.of(1).at()", "#1"],
    ["a method", "new Walker(1).with(2)", "#1#2"],
    ["a function in a field", "new Walker(1).field(2)", "#2"],
    ["a function in a namespace", "ns.inner(1)", "#1"],
    ["a method of an object", "ops.show(1)", "#1"],
    ["a function in an object in an object", 'ops.more["arrow-too"](1)', "#1"],
    ["a function under another name", "renamed(1)", "#1"],
    ["the default export", "def(1)", "#1"],
    ["one passed by hand", 'shown(1, { show: () => "mine" })', "mine"],
  ];
  for (const [name, call, out] of calls) {
    it(name, () => expect(outOf(`export const out = ${call};`)).toBe(out));
  }
  it("with an instance of the caller's", () => {
    const main = `/** @impl */ const showDog: Show<Dog> = { show: (d) => d.bark };
export const out = shown({ bark: "wuff" } as Dog);`;
    expect(outOf(main)).toBe("wuff");
  });
  it("in a generic function that has the instance", () => {
    const main = `import { implicit } from "typesugar";
function twice<A>(a: A, S: Show<A> = implicit()) { return shown(a) + new Walker(a).at(); }
export const out = twice(1);`;
    expect(outOf(main)).toBe("#1#1");
  });
  it("without an instance is an error", () => {
    expect(errorsOf('shown({ bark: "wuff" } as Dog);')).toContain("Show<Dog>");
  });
  it("that passes undefined is an error", () => {
    expect(errorsOf("shown(1, undefined);")).toContain("undefined is passed for 'S'");
  });
});

describe("the tag", () => {
  const declared = (tag: string) =>
    dts.replace("shown<A>(a: A, /** @implicit */ S?", `shown<A>(a: A, ${tag} S?`);
  const main = "export const out = shown(1);";
  it("may have a description, and lines of its own", () => {
    expect(outOf(main, declared("/** @implicit how to show it */"))).toBe("#1");
    expect(outOf(main, declared("\n  /**\n   * How to show it.\n   * @implicit\n   */\n "))).toBe(
      "#1"
    );
  });
  it("isn't one in the middle of a sentence, or in another kind of comment", () => {
    for (const comment of ["/** Not @implicit here */", "/* @implicit */", ""]) {
      const transformed = transformAll(
        { "lib.d.ts": declared(comment), "main.ts": `import { shown } from "./lib.js"; ${main}` },
        ["main.ts"]
      );
      expect(transformed.code["main.ts"]).toContain("shown(1)");
    }
  });
  it("says nothing in a source file", () => {
    const source = `interface Show<A> { show(a: A): string }
/** @impl */ export const showNumber: Show<number> = { show: String };
function shown<A>(a: A, /** @implicit */ S?: Show<A>): string { return S ? S.show(a) : "none"; }
export const out = shown(1);`;
    const { code } = transformAll({ "main.ts": source });
    expect(run(code, "main.ts").out).toBe("none");
  });
});

describe("new", () => {
  const WALKER = LIB.replace(/export default .*\n/, "");
  const outHere = (main: string): unknown => {
    const transformed = transformAll({ "main.ts": `${WALKER}\n${main}` });
    expect(transformErrors(transformed)).toEqual({});
    expect(typecheck(transformed.code)).toEqual([]);
    return run(transformed.code, "main.ts", { typesugar: std, "@typesugar/std": std }).out;
  };
  const calls: [string, string, unknown][] = [
    ["fills the constructor's parameters in", "export const out = new Walker(1).at();", "#1"],
    ["with type arguments", "export const out = new Walker<number>(1).at();", "#1"],
    [
      "of a class expression",
      "const W = class { constructor(readonly S: Show<number> = implicit()) {} };\nexport const out = new W().S.show(2);",
      "#2",
    ],
    [
      "without brackets",
      "const W = class { constructor(readonly S: Show<number> = implicit()) {} };\nexport const out = (new W).S.show(2);",
      "#2",
    ],
    [
      "through super()",
      "class Sub extends Walker<number> { constructor() { super(3); } }\nexport const out = new Sub().at();",
      "#3",
    ],
    [
      "with a macro or a call to fill in its arguments",
      "export const out = new Walker(shown(1).length).at();",
      "#2",
    ],
    [
      "in a function that is copied",
      "function made<A>(a: A, S: Show<A> = implicit()) { return new Walker(a).at(); }\nexport const out = made(1) + made(2);",
      "#1#2",
    ],
    ["as the callee of a call", "export const out = (new Walker(1)).with(2);", "#1#2"],
  ];
  for (const [name, main, out] of calls) it(name, () => expect(outHere(main)).toBe(out));
  it("without an instance is an error", () => {
    const { "main.ts": errors = [] } = transformErrors(
      transformAll({ "main.ts": `${WALKER}\nnew Walker({ bark: "wuff" } as Dog);` })
    );
    expect(errors.join()).toContain("Show<Dog>");
  });
});
