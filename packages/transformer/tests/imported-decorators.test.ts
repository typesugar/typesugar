/**
 * A decorator is typesugar's when the file's imports say so. One that the file
 * declares, or imports from a module without macros, is left as written,
 * whatever its name.
 */
import { describe, expect, it } from "vitest";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { defineAttributeMacro, globalRegistry } from "@typesugar/core";
import { TransformationPipeline } from "../src/pipeline.js";

// Not in a package of this repository: its files would count as typesugar's.
const DIR = "/imported-decorators";
const sourceOf = (name: string) =>
  fileURLToPath(new URL(`../../${name}/src/index.ts`, import.meta.url));
const umbrella = sourceOf("typesugar");
const std = sourceOf("std");

function transform(files: Record<string, string>, paths: Record<string, string[]> = {}) {
  const project = new Map(Object.entries(files).map(([f, text]) => [path.join(DIR, f), text]));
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
  ).transform(path.join(DIR, "a.ts"));
  return { code, errors: diagnostics.map((d) => d.message) };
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

it("a macro is its package's when another package types it", () => {
  globalRegistry.register(
    defineAttributeMacro({
      name: "deco",
      module: "@acme/macros",
      validTargets: ["class"],
      expand: (ctx) => ctx.factory.createEmptyStatement(),
    })
  );
  const { code } = transform(
    {
      "stubs.d.ts": `export declare const deco: any;`,
      "a.ts": `import { deco } from "@acme/macros";\n@deco\nexport class A {}`,
    },
    { "@acme/macros": ["stubs.d.ts"] }
  );
  expect(code).not.toContain("class A");
});

describe("@derive under another name", () => {
  it.each([
    ["derive as d", []],
    ["deriving as d", [expect.stringContaining("@deriving is deprecated")]],
  ])("import { %s }", (specifier, reported) => {
    const { code, errors } = transform({
      "a.ts": `import { ${specifier}, summon, type Eq } from "typesugar";
@d(Eq)
export class P { constructor(public x: number) {} }
export const same = summon<Eq<P>>().equals(new P(1), new P(1));`,
    });
    expect(errors).toEqual(reported);
    expect(code).toContain("const Eq");
    expect(code).not.toMatch(/@d\b/);
    expect(code).toContain("P.Eq");
  });
});
