/**
 * docs review C#25: `nativeSchema` must be a recognised typeclass instance so
 * that passing it to a generic `Schema<F>` function auto-specializes the call
 * (validate.md "Library-Agnostic Validation"). Runs the REAL transformer, then
 * executes the output.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import "../macros.js";
import * as schemaModule from "../schema.js";
// @ts-ignore -- load the transformer's built pipeline directly
import { TransformationPipeline } from "../../../transformer/dist/pipeline.js";

const fileOf = (name: string) => path.resolve(__dirname, `../../__validate_spec_${name}.ts`);

/** Both sources are modules of one program. */
function program(sources: Record<string, string>): (name: string) => {
  code: string;
  errors: string[];
} {
  const files = new Map(Object.entries(sources).map(([name, src]) => [fileOf(name), src]));
  const pipeline = new TransformationPipeline(
    {
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
    },
    [...files.keys()],
    {
      readFile: (f: string) => files.get(f) ?? ts.sys.readFile(f),
      fileExists: (f: string) => files.has(f) || ts.sys.fileExists(f),
    }
  );
  return (name) => {
    const r = pipeline.transform(fileOf(name));
    return {
      code: r.code,
      errors: (r.diagnostics ?? [])
        .filter((d: any) => d.severity === "error")
        .map((d: any) => String(d.message ?? d.messageText)),
    };
  };
}

function run(code: string): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  const req = (id: string) => {
    if (id === "./src/schema.js") return schemaModule;
    throw new Error("unexpected require: " + id);
  };
  new Function("require", "module", "exports", js)(req, mod, mod.exports);
  return mod.exports;
}

const expand = program({
  native: `import { nativeSchema, type NativeSchema } from "./src/schema.js";
interface User { name: string }
const isUser = (value: unknown): value is User =>
  typeof value === "object" && value !== null && typeof (value as any).name === "string";
function processBody<A>(S: NativeSchema, schema: (v: unknown) => v is A, data: unknown): A {
  return S.parse(schema, data);
}
export const ok = processBody(nativeSchema, isUser, { name: "x" });
export const bad = () => processBody(nativeSchema, isUser, 42);
`,
  generic: `import { nativeSchema, type Schema } from "./src/schema.js";
import type { Kind } from "@typesugar/type-system";
interface User { name: string }
const isUser = (value: unknown): value is User =>
  typeof value === "object" && value !== null && typeof (value as any).name === "string";
function processBody<F, A>(S: Schema<F>, schema: Kind<F, A>, data: unknown): A {
  return S.parse(schema, data);
}
export const ok = processBody(nativeSchema, isUser, { name: "x" });
`,
});

describe("docs C#25: nativeSchema auto-specializes", () => {
  it("processBody(nativeSchema, isUser, data) is specialized and still validates", () => {
    const r = expand("native");
    expect(r.errors).toEqual([]);
    // The dictionary argument is gone: the call was specialized.
    expect(r.code).not.toMatch(/processBody\(nativeSchema/);
    const m = run(r.code);
    expect(m.ok).toEqual({ name: "x" });
    expect(() => m.bad()).toThrow("Validation failed");
  });

  it("the guide's generic Schema<F> form specializes too", () => {
    const r = expand("generic");
    expect(r.errors).toEqual([]);
    expect(r.code).not.toMatch(/processBody\(nativeSchema/);
    expect(run(r.code).ok).toEqual({ name: "x" });
  });
});
