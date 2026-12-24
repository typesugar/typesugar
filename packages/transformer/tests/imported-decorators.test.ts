/**
 * A decorator is typesugar's when the file's imports say so. One that the file
 * declares, or imports from a module without macros, is left as written,
 * whatever its name. So is a name in a `@derive`.
 */
import { describe, expect, it } from "vitest";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import {
  defineAttributeMacro,
  defineDeriveMacro,
  globalRegistry,
  type AttributeMacro,
} from "@typesugar/core";
import { TransformationPipeline } from "../src/pipeline.js";

// Not in a package of this repository: its files would count as typesugar's.
const DIR = "/imported-decorators";
const sourceOf = (name: string) =>
  fileURLToPath(new URL(`../../${name}/src/index.ts`, import.meta.url));
const umbrella = sourceOf("typesugar");
const std = sourceOf("std");

/** Transforms the last of `files`, in {@link DIR} unless their names are full paths. */
function transform(files: Record<string, string>, paths: Record<string, string[]> = {}) {
  const project = new Map(Object.entries(files).map(([f, text]) => [path.resolve(DIR, f), text]));
  const { code, diagnostics } = new TransformationPipeline(
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      types: [],
      baseUrl: DIR,
      paths: {
        typesugar: [umbrella],
        "@typesugar/std": [std],
        "@typesugar/core": [sourceOf("core")],
        "@typesugar/macros": [sourceOf("macros")],
        "@ember/service": ["ember.d.ts"],
        ...paths,
      },
    },
    [...project.keys()],
    {
      readFile: (f) => project.get(f) ?? ts.sys.readFile(f),
      fileExists: (f) => project.has(f) || ts.sys.fileExists(f),
    }
  ).transform([...project.keys()].at(-1)!);
  const fixes = diagnostics.flatMap((d) => d.data?.fixes.map((f) => f.description) ?? []);
  return { code, errors: diagnostics.map((d) => d.message), fixes };
}

const NAMES = ["adt", "extension", "hkt", "opaque", "typeclass", "derive"];
const uses = NAMES.map((n) => `@${n}\nexport class ${n}Class {\n}`).join("\n");
const own = (declare: string) => NAMES.map((n) => `${declare} ${n}: any;`).join("\n");

describe("decorators named like typesugar's", () => {
  it.each([
    ["the project's own module", "./own.js", { "own.ts": own("export let") }],
    ["another package", "@ember/service", { "ember.d.ts": own("export declare const") }],
  ])("stay when they are imported from %s", (_, module, files) => {
    const result = transform({
      ...files,
      "a.ts": `import { ${NAMES.join(", ")} } from "${module}";\n${uses}`,
    });
    expect(result.errors).toEqual([]);
    expect(result.code).toContain(uses);
  });

  it("stay in a file of a macro package too", () => {
    const file = fileURLToPath(new URL("./own.virtual.ts", import.meta.url));
    const { code } = transform({
      "ember.d.ts": own("export declare const"),
      [file]: `import { ${NAMES.join(", ")} } from "@ember/service";\n${uses}`,
    });
    expect(code).toContain(uses);
  });

  it("stay when the import gives them the name", () => {
    const result = transform({
      "own.ts": `export const mine = (..._: unknown[]): any => {};`,
      "a.ts": `import { mine as opaque, mine as derive } from "./own.js";\n@opaque\n@derive(1)\nexport class A {\n}`,
    });
    expect(result.errors).toEqual([]);
    expect(result.code).toContain("@opaque\n@derive(1)\nexport class A {");
  });

  it("stay when the file declares them", () => {
    const result = transform({
      "a.ts": `const derive = (..._: unknown[]): any => {};\n@derive(1)\nexport class A {\n}`,
    });
    expect(result.errors).toEqual([]);
    expect(result.code).toContain("@derive(1)");
  });

  it("stay when they are parameters, or have no value yet", () => {
    const uses = `    @derive(1)\n    class A {\n    }`;
    const { code, errors } = transform({
      "a.ts": `let opaque: any;
export function f(derive: any) {
${uses}
    return A;
}
@opaque
export class B {
}`,
    });
    expect(errors).toEqual([]);
    expect(code).toContain(uses);
    expect(code).toContain("@opaque");
  });

  it("stay when their module has macros, but none by that name", () => {
    globalRegistry.register(
      defineAttributeMacro({
        name: "tracked",
        module: "@ember/service",
        validTargets: ["class"],
        expand: (_ctx, _decorator, target) => target,
      })
    );
    const { code, errors } = transform({
      "ember.d.ts": `export declare const opaque: any;`,
      "a.ts": `import { opaque } from "@ember/service";\n@opaque\nexport class A {\n}`,
    });
    expect(errors).toEqual([]);
    expect(code).toContain("@opaque\n");
  });

  it.each([
    [`export { derive, hkt } from "typesugar";`],
    [`export * from "typesugar";`],
    [`export * from "@typesugar/core";\nexport * from "@typesugar/macros";`],
  ])("are typesugar's when a file of the project passes them on: %s", (sugar) => {
    const { code } = transform({
      "sugar.ts": sugar,
      "a.ts": `import { derive, hkt } from "./sugar.js";
import type { Eq } from "typesugar";
@derive(Eq)
export class A { constructor(public x: number) {} }
@hkt
export interface BoxF<T> { value: T }`,
    });
    expect(code).not.toMatch(/@derive|@hkt/);
  });

  const P = `export class P { constructor(public x: number) {} }`;

  it("give no companion to the code that looks for one", () => {
    const { code } = transform({
      "own.ts": own("export let"),
      "a.ts": `import { derive } from "./own.js";
import { summon, type Eq } from "typesugar";
@derive(Eq)
${P}
export const same = summon<Eq<P>>().equals(new P(1), new P(1));`,
    });
    expect(code).not.toContain("P.Eq");
  });

  it.each([
    ["an ambient module", `declare module "typesugar";`, {}],
    ["a file of the project", `export declare const derive: any;`, { typesugar: ["types.d.ts"] }],
  ])("are typesugar's when the import says so, whatever types it: %s", (_, types, paths) => {
    const { code } = transform(
      {
        "types.d.ts": types,
        "a.ts": `import { derive } from "typesugar";\nimport type { Eq } from "@typesugar/std";\n@derive(Eq)\n${P}`,
      },
      paths
    );
    expect(code).toContain("const Eq");
  });
});

it("a file can type a macro's name instead of importing it", () => {
  const { code } = transform({
    "a.ts": `import type { Eq } from "typesugar";
declare function derive(...typeclasses: unknown[]): any;
@derive(Eq)
export class A { constructor(public x: number) {} }`,
  });
  expect(code).not.toContain("@derive");
});

it.each([
  ["the same file", ""],
  ["another file", "export {};\n"],
])("a file can use a macro name that `declare global` types in %s", (_, other) => {
  const declared = `declare global { function derive(...typeclasses: unknown[]): any }\n`;
  const { code } = transform({
    "globals.ts": other && other + declared,
    "a.ts": `import type { Eq } from "typesugar";
${other ? "" : declared}@derive(Eq)
export class A { constructor(public x: number) {} }`,
  });
  expect(code).not.toContain("@derive");
});

describe("the macros of other packages", () => {
  let expanded: string[] = [];
  const define = (name: string, module: string, more?: Partial<AttributeMacro>) =>
    globalRegistry.register(
      defineAttributeMacro({
        ...more,
        name,
        module,
        validTargets: ["class"],
        expand(_ctx, _decorator, target) {
          expanded.push(name);
          if (name === "thrown") throw new Error("no");
          return target;
        },
      })
    );
  for (const name of ["logged", "first", "thrown"]) define(name, "logging");
  define("second", "logging", { expandAfter: ["first"] });
  for (const name of ["deco", "derive"]) define(name, "@acme/macros");
  define("sub", "@acme/macros/sub");
  define("opaque", "@acme/macros", { expandAfter: ["sub"] });
  define("inner", "@acme/macros", { exportName: "outer" });

  const acme = {
    "@acme/macros": ["acme.d.ts"],
    "@acme/macros/deco": ["acme.d.ts"],
    logging: ["logging.ts"],
  };
  const expansionsOf = (
    files: Record<string, string>,
    use: string,
    paths: Record<string, string[]> = acme
  ) => {
    expanded = [];
    const uses = `${use}\nexport class A {}`;
    const result = transform({ ...files, "a.ts": uses }, paths);
    return { ...result, expanded };
  };

  it.each([
    [`export default function logged(..._: unknown[]): any {}`, `import logged from "logging";`],
    [
      `const impl = (..._: unknown[]): any => {};\nexport { impl as logged };`,
      `import { logged } from "logging";`,
    ],
  ])("expand when the package exports them by a default or a list: %s", (module, imports) => {
    const { code, expanded } = expansionsOf({ "logging.ts": module }, `${imports}\n@logged`);
    expect(expanded).toEqual(["logged"]);
    expect(code).not.toContain("@logged");
  });

  it("not when another function is imported under the macro's name", () => {
    const { code, expanded } = expansionsOf(
      { "logging.ts": `export const mine = (..._: unknown[]): any => {};` },
      `import { mine as logged } from "logging";\n@logged`
    );
    expect(expanded).toEqual([]);
    expect(code).toContain("@logged");
  });

  it("expand beside a decorator that is no macro of their package, which stays", () => {
    const { code, expanded } = expansionsOf(
      { "logging.ts": `export const logged: any = 0;\nexport const opaque: any = 0;` },
      `import { logged, opaque } from "logging";\n@logged\n@opaque`
    );
    expect(expanded).toEqual(["logged"]);
    expect(code).toContain("\n@opaque\nexport class A");
  });

  it("expand in the order of `expandAfter`, and an error names the macro", () => {
    const m = ["first", "second", "thrown"].map((n) => `export const ${n}: any = 0;`).join("\n");
    const { errors, expanded } = expansionsOf(
      { "logging.ts": m },
      `import { first, second, thrown } from "logging";\n@second\n@first\n@thrown`
    );
    expect(expanded).toEqual(["first", "second", "thrown"]);
    expect(errors).toEqual([expect.stringContaining("@thrown macro expansion failed: no")]);
  });

  it.each([
    ["types them elsewhere", `export declare const deco: any;`, `import { deco }`],
    ["has them as its default export", `declare const d: any;\nexport default d;`, `import deco`],
  ])("expand when the package %s", (_, types, imports) => {
    const { expanded } = expansionsOf(
      { "acme.d.ts": types },
      `${imports} from "@acme/macros";\n@deco`
    );
    expect(expanded).toEqual(["deco"]);
  });

  it.each([
    ["outer", ["inner"]],
    ["inner", []],
  ])("count by the name they are exported by: %s", (name, macros) => {
    const { expanded } = expansionsOf(
      { "acme.d.ts": `export declare const inner: any, outer: any;` },
      `import { ${name} } from "@acme/macros";\n@${name}`
    );
    expect(expanded).toEqual(macros);
  });

  it.each([
    ["the package's root", `import { sub } from "@acme/macros";`],
    ["a project file", `import { sub } from "./all.js";`],
  ])("expand when %s passes on what a subpath declares", (_, imports) => {
    const pkg = "node_modules/@acme/macros";
    const { expanded } = expansionsOf(
      {
        [`${pkg}/sub.d.ts`]: `export declare const sub: any;`,
        [`${pkg}/index.d.ts`]: `export { sub } from "./sub.js";`,
        "all.ts": `export * from "@acme/macros/sub";`,
      },
      `${imports}\n@sub`,
      { ...acme, "@acme/macros": [`${pkg}/index.d.ts`], "@acme/macros/sub": [`${pkg}/sub.d.ts`] }
    );
    expect(expanded).toEqual(["sub"]);
  });

  it("expand when they are imported from another entry point of the package", () => {
    const { expanded } = expansionsOf(
      { "acme.d.ts": `export declare const deco: any;` },
      `import { deco } from "@acme/macros/deco";\n@deco`
    );
    expect(expanded).toEqual(["deco"]);
  });

  it("order by the macro that is imported, not by another of its name", () => {
    const { errors, expanded } = expansionsOf(
      { "acme.d.ts": `export declare const opaque: any, sub: any;` },
      `import "typesugar";\nimport { opaque as o, sub } from "@acme/macros";\n@o\n@sub`
    );
    expect(errors).toEqual([]);
    expect(expanded).toEqual(["sub", "opaque"]);
  });

  it.each(["derive", "derive as d"])("one named derive isn't typesugar's: { %s }", (specifier) => {
    const { errors, expanded } = expansionsOf(
      { "acme.d.ts": `export declare const derive: any;` },
      `import { ${specifier} } from "@acme/macros";\n@${specifier.split(" ").pop()}(1)`
    );
    expect(errors).toEqual([]);
    expect(expanded).toEqual(["derive"]);
  });
});

describe("@derive under another name", () => {
  it.each([
    ["derive as d", "`@derive` as a decorator was removed"],
    ["deriving as d", "`@deriving` was removed"],
  ])("import { %s }", (specifier, retired) => {
    const { code, errors } = transform({
      "a.ts": `import { ${specifier}, summon, type Eq } from "typesugar";
@d(Eq)
export class P { constructor(public x: number) {} }
export const same = summon<Eq<P>>().equals(new P(1), new P(1));`,
    });
    expect(errors).toEqual([expect.stringContaining(retired)]);
    expect(code).toContain("const Eq");
    expect(code).not.toMatch(/@d\b/);
    expect(code).toContain("P.Eq");
  });
});

describe("a name in @derive", () => {
  // `stamp` is a derive macro of @acme/stamps, which declares its name for the import.
  const derive = (name: string, expandAfter?: string[], exportName = name) =>
    defineDeriveMacro({
      name,
      module: "@acme/stamps",
      exportName,
      expandAfter,
      expand: (ctx, target) => {
        const { factory } = ctx;
        const variable = factory.createVariableDeclaration(
          `${target.name!.text}${name}`,
          undefined,
          undefined,
          factory.createStringLiteral("@acme/stamps")
        );
        return [factory.createVariableStatement(undefined, [variable])];
      },
    });
  for (const name of ["Stamp", "Eq"]) globalRegistry.register(derive(name));
  globalRegistry.register(derive("After", ["Stamp"]));
  globalRegistry.register(derive("Seal", undefined, "SealDerive"));
  globalRegistry.register(derive("WaxTC"));
  const stamps = {
    "stamps.d.ts": ["Stamp", "Eq", "After", "Seal", "SealDerive", "Wax"]
      .map((n) => `export interface ${n}<A> { a: A }`)
      .join("\n"),
  };
  const expand = (files: Record<string, string>) => {
    const { code, errors } = transform(
      { ...stamps, "kit.d.ts": `export * from "@acme/stamps";`, ...files },
      {
        "@acme/stamps": ["stamps.d.ts"],
        "@acme/stamps/ink": ["ink.d.ts"],
        "@acme/kit": ["kit.d.ts"],
      }
    );
    return { code, errors: errors.filter((e) => !e.includes("as a decorator was removed")) };
  };

  // As a tag, and as a decorator.
  const forms = [
    (name: string) => `/** @derive(${name}) */\nexport class A { x = 1; }`,
    (name: string) =>
      `import { derive } from "typesugar";\n@derive(${name})\nexport class A { x = 1; }`,
  ];

  it.each([
    ["by its name", `import type { Stamp } from "@acme/stamps";`, "Stamp"],
    ["by another name", `import type { Stamp as S } from "@acme/stamps";`, "S"],
    ["through a file of the project", `import type { S } from "./own.js";`, "S"],
    ["through one that passes everything on", `import type { Stamp } from "./all.js";`, "Stamp"],
    ["through another package", `import type { Stamp } from "@acme/kit";`, "Stamp"],
    ["through both", `import type { Stamp as S } from "./kit.js";`, "S"],
    ["through a package that isn't there", `import type { Stamp } from "./gone.js";`, "Stamp"],
  ])("is the macro that the file imports %s", (_, imported, name) => {
    const project = {
      "own.ts": `export type { Stamp as S } from "@acme/stamps";`,
      "all.ts": `export const other = 1;\nexport * from "@acme/stamps";`,
      "kit.ts": `export * from "@acme/kit";`,
      "gone.ts": `export * from "@acme/stamps/gone";`,
    };
    for (const form of forms) {
      const { code, errors } = expand({
        ...project,
        "a.ts": `${imported}\n${form(name)}`,
      });
      expect(errors).toEqual([]);
      expect(code).toContain(`AStamp = "@acme/stamps"`);
    }
  });

  it.each([
    ["Seal", "Seal"],
    ["SealDerive", "Seal"],
    ["SealDerive", "SealDerive"],
    ["Seal as S", "S"],
    ["SealDerive as S", "S"],
  ])("exported by another name: { %s }, @derive(%s)", (imported, name) => {
    const { code, errors } = expand({
      "a.ts": `import type { ${imported} } from "@acme/stamps";\n${forms[0](name)}`,
    });
    expect(errors).toEqual([]);
    expect(code).toContain(`ASeal = "@acme/stamps"`);
  });

  it.each([
    ["imports from the project", `import type { Stamp } from "./own.js";`],
    ["declares", `export interface Stamp<A> { mine: A }`],
    ["finds beside others of the package", `import type { Stamp } from "./beside.js";`],
  ])("is not a macro of a package where the file %s it", (_, bound) => {
    for (const form of forms) {
      const { code, errors } = expand({
        "own.ts": `export interface Stamp<A> { mine: A }`,
        "ink.d.ts": `export declare const ink: string;`,
        "beside.ts": `export * from "./own.js";\nexport * from "@acme/stamps/ink";`,
        "a.ts": `${bound}\n${form("Stamp")}`,
      });
      expect(errors).toEqual([
        expect.stringMatching(
          /^\[typesugar\] Unknown derive: 'Stamp'\. .* There is a derive macro 'Stamp' in @acme\/stamps, .* write `import type \{ Stamp as StampDerive \} from "@acme\/stamps"` and `@derive\(StampDerive\)`\.$/
        ),
      ]);
      expect(code).not.toContain("AStamp");
    }
  });

  it.each([
    ["Stamp", "interface Stamp<A> { mine: A }", "Stamp as StampDerive", "AStamp"],
    ["Seal", "interface Seal<A> { mine: A }", "SealDerive", "ASeal"],
    ["Wax", "interface Wax<A> { mine: A }", "Wax as WaxDerive", "AWaxTC"],
  ])("is the macro after what the error says is written: %s, %s", (name, own, imported, made) => {
    for (const form of forms) {
      const { errors } = expand({ "a.ts": `${own}\n${form(name)}` });
      expect(errors).toHaveLength(1);
      const [, line, use] = /write `([^`]*)` and `@derive\((\w+)\)`\.$/.exec(errors[0]!)!;
      expect(line).toBe(`import type { ${imported} } from "@acme/stamps"`);
      const fixed = expand({ "a.ts": `${line};\n${own}\n${form(use!)}` });
      expect(fixed.errors).toEqual([]);
      expect(fixed.code).toContain(`${made} = "@acme/stamps"`);
    }
  });

  it("is not a type parameter of the declaration", () => {
    const { code, errors } = expand({
      "a.ts": `import type { Stamp } from "@acme/stamps";
/** @derive(Stamp) */
export class A<Stamp> { x?: Stamp }`,
    });
    expect(errors).toEqual([]);
    expect(code).toContain(`AStamp = "@acme/stamps"`);
  });

  it("is std's Eq where the file imports that, and another file finds the instance", () => {
    for (const form of forms) {
      const a = `import type { Eq } from "@typesugar/std";\n${form("Eq")}`;
      const defined = expand({ "a.ts": a });
      expect(defined.errors).toEqual([]);
      expect(defined.code).toMatch(/namespace A \{[^}]*export const Eq = /);
      const used = expand({
        "a.ts": a,
        "b.ts": `import { A } from "./a.js";
import "@typesugar/std/syntax/eq/ops";
export const same = new A() === new A();`,
      });
      expect(used.errors).toEqual([]);
      expect(used.code).toContain("A.Eq.equals(");
    }
  });

  it("expands after the macro that it depends on, whatever the file calls that", () => {
    const { code, errors } = expand({
      "a.ts": `import type { After, Stamp as S } from "@acme/stamps";\n${forms[0]("After, S")}`,
    });
    expect(errors).toEqual([]);
    expect(code.indexOf("AAfter")).toBeGreaterThan(code.indexOf("AStamp"));
    expect(code).toContain("AStamp");
  });
});

describe("the error that a decorator has a tag", () => {
  const FORM = (name: string) => `\`@${name}\` as a decorator was removed: `;

  it("has no fix in a file where the tag would do nothing", () => {
    const { errors, fixes } = transform({
      "sugar.ts": `export { cfgAttr } from "typesugar";`,
      "a.ts": `import { cfgAttr } from "./sugar.js";\n@cfgAttr("debug")\nexport function f(): void {}`,
    });
    expect(errors).toEqual([expect.stringContaining(FORM("cfgAttr") + "write a JSDoc tag")]);
    expect(errors[0]).toContain('Import something from "typesugar" in this file first');
    expect(fixes).toEqual([]);
  });

  it("is about another package's macro only where TypeScript allows no decorator", () => {
    globalRegistry.register(
      defineAttributeMacro({
        name: "traced",
        module: "@acme/tracing",
        validTargets: ["class", "interface"],
        expand: (_ctx, _decorator, target) => target,
      })
    );
    const { errors, fixes } = transform(
      {
        "acme.d.ts": `export declare const traced: any;`,
        "a.ts": `import { traced } from "@acme/tracing";
@traced
export class A {}
@traced
export interface B {}
@traced("x")
export interface C {}`,
      },
      { "@acme/tracing": ["acme.d.ts"] }
    );
    expect(errors).toEqual([
      expect.stringContaining(FORM("traced") + "write `/** @traced */`"),
      expect.stringContaining("tag passes no arguments to its macro"),
    ]);
    expect(fixes).toEqual(["Write @traced as a JSDoc tag"]);
  });
});
