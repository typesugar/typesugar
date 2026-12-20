/**
 * PR #116 follow-up: an `@adt` null-represented variant (`Empty` in
 * `@adt { Empty: null }`) imported into another file is erased to `null` there.
 *
 * Before expansion the declaring file exports `Empty` only as an interface
 * (the `export const Empty = null` is what the macro generates), so the
 * consumer's import has no value symbol. Erasure resolves the import through
 * the checker (alias -> declaration) to the `@adt`'s variant, by identity: a
 * same-named `Empty` from an unrelated module is left alone.
 *
 * Runs the real transformer over a multi-file program and EXECUTES the output.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { createRequire } from "module";
import macroTransformerFactory from "@typesugar/transformer";
import "@typesugar/macros";
import { withoutErasureAssertions as shape } from "./helpers/erasure.js";

let tmpDir: string;
let out: Record<string, string>;

const FILES: Record<string, string> = {
  "shapes.ts": `export interface Circle { radius: number }
export interface Square { side: number }
export interface Empty {}
/** @adt { Empty: null } */
export type Shape = Circle | Square | Empty;
export function area(s: Shape): number {
  if (s === null) return 0;
  return "radius" in s ? 3 * s.radius * s.radius : s.side * s.side;
}
`,
  // Value import of the null variant.
  "use.ts": `import { Circle, Empty, area, type Shape } from "./shapes";
export const e: Shape = Empty;
export const shapes: Shape[] = [Circle(1), Empty];
export const total = shapes.map(area).reduce((a, b) => a + b, 0);
export const isNull = e === null;
`,
  // Renamed import: still the same declaration.
  "renamed.ts": `import { Empty as Nothing, type Shape } from "./shapes";
export const e: Shape = Nothing;
`,
  // Type-only import: elided at emit, so without erasure the value would be
  // an unbound name at runtime.
  "type-only.ts": `import type { Empty, Shape } from "./shapes";
// @ts-ignore -- used as a value; the transform erases it to null
export const e: Shape = Empty;
`,
  // An unrelated module that also exports a value named Empty.
  "other-empty.ts": `export const Empty = "not the adt variant";
`,
  "other.ts": `import { Empty } from "./other-empty";
export const e = Empty;
`,
};

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "adt-null-consumer-"));
  for (const [name, text] of Object.entries(FILES)) {
    fs.writeFileSync(path.join(tmpDir, name), text);
  }
  const files = Object.keys(FILES).map((f) => path.join(tmpDir, f));
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  });
  const factory = macroTransformerFactory(program, { verbose: false, cacheDir: false } as never);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  out = {};
  // Consumers first: the result must not depend on the declaring file having
  // been expanded already.
  for (const f of [...files].reverse()) {
    const res = ts.transform(program.getSourceFile(f)!, [factory]);
    out[path.basename(f)] = printer.printFile(res.transformed[0]);
    res.dispose();
  }
  // Emit each as CommonJS next to a commonjs package.json, to execute.
  const outDir = path.join(tmpDir, "out");
  fs.mkdirSync(outDir);
  fs.writeFileSync(path.join(outDir, "package.json"), '{"type":"commonjs"}');
  for (const [name, code] of Object.entries(out)) {
    const js = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    fs.writeFileSync(path.join(outDir, name.replace(/\.ts$/, ".js")), js);
  }
});

afterAll(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

function load(name: string): Record<string, unknown> {
  return createRequire(path.join(tmpDir, "out", "index.js"))(`./${name}`);
}

describe("@adt null variant imported into a consumer", () => {
  it("erases a value import of the variant to null, and the output runs", () => {
    expect(shape(out["use.ts"])).toMatch(/export const e: Shape = null/);
    expect(load("use")).toMatchObject({ e: null, isNull: true, total: 3 });
  });

  it("erases a renamed import of the variant", () => {
    expect(shape(out["renamed.ts"])).toMatch(/export const e: Shape = null/);
    expect(load("renamed")).toMatchObject({ e: null });
  });

  it("erases a type-only import of the variant used as a value", () => {
    expect(shape(out["type-only.ts"])).toMatch(/export const e: Shape = null/);
    expect(load("type-only")).toMatchObject({ e: null });
  });

  it("leaves a same-named Empty from an unrelated module alone", () => {
    expect(out["other.ts"]).toMatch(/export const e = Empty/);
    expect(load("other")).toMatchObject({ e: "not the adt variant" });
  });

  it("the declaring file still defines the variant as null", () => {
    expect(load("shapes")).toMatchObject({ Empty: null });
  });
});
