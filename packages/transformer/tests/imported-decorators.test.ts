/**
 * A decorator is typesugar's when the file's imports say so. One that the file
 * declares, or imports from a module without macros, is left as written,
 * whatever its name.
 */
import { describe, expect, it } from "vitest";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { TransformationPipeline } from "../src/pipeline.js";

// Not in a package of this repository: its files would count as typesugar's.
const DIR = "/imported-decorators";
const umbrella = fileURLToPath(new URL("../../typesugar/src/index.ts", import.meta.url));

function transform(files: Record<string, string>) {
  const project = new Map(Object.entries(files).map(([f, text]) => [path.join(DIR, f), text]));
  const { code, diagnostics } = new TransformationPipeline(
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      types: [],
      baseUrl: DIR,
      paths: { typesugar: [umbrella], "@ember/service": ["ember.d.ts"] },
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

  it("are typesugar's when a file of the project passes them on", () => {
    const { code } = transform({
      "sugar.ts": `export { derive, hkt } from "typesugar";`,
      "a.ts": `import { derive, hkt } from "./sugar.js";
import type { Eq } from "typesugar";
@derive(Eq)
export class A { constructor(public x: number) {} }
@hkt
export interface BoxF<T> { value: T }`,
    });
    expect(code).not.toMatch(/@derive|@hkt/);
  });
});
