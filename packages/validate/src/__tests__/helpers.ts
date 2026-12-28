/** Expands sources with the REAL transformer, and runs and type-checks what it makes of them. */
import { createRequire } from "node:module";
import * as path from "path";
import { buildSync } from "esbuild";
import * as ts from "typescript";
import { expect } from "vitest";
import "../macros.js";
import { isInvalid, NEL } from "@typesugar/fp";
import * as runtime from "../index.js";
// @ts-ignore -- load the transformer's built pipeline directly
import { TransformationPipeline } from "../../../transformer/dist/pipeline.js";

/** Where the sources seem to be, for what they import. */
export const DIR = path.resolve(__dirname, "../..");

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  types: [],
};

const fileOf = (name: string) => path.join(DIR, `__e2e_${name}.ts`);

export interface Expanded {
  code: string;
  errors: string[];
  warnings: string[];
}

/** One program over `sources` (module name -> text); returns the expansion of one module. */
export function program<K extends string>(
  sources: Record<K, string>,
  options: ts.CompilerOptions = {}
): (name: K) => Expanded {
  const files = new Map(
    Object.entries<string>(sources).map(([name, text]) => [fileOf(name), text])
  );
  let pipeline: InstanceType<typeof TransformationPipeline> | undefined;
  return (name) => {
    pipeline ??= new TransformationPipeline({ ...OPTIONS, ...options }, [...files.keys()], {
      readFile: (f: string) => files.get(f) ?? ts.sys.readFile(f),
      fileExists: (f: string) => files.has(f) || ts.sys.fileExists(f),
    });
    const r = pipeline.transform(fileOf(name));
    const messages = (severity: string) =>
      (r.diagnostics ?? [])
        .filter((d: any) => d.severity === severity)
        .map((d: any) => String(d.message ?? d.messageText));
    return { code: r.code, errors: messages("error"), warnings: messages("warning") };
  };
}

/** Loads an installed package, for `run`. */
export const load = createRequire(import.meta.url);

export const errorsOf = (result: runtime.Checked<unknown>) =>
  isInvalid(result) ? NEL.toArray(result.error) : [];

/** Source that makes `same<A, B>(true)` a type error unless the two are one type. */
export const SAME = `
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const same = <A, B>(_: Same<A, B>) => {};
`;

/** What the module exports. `required` gives what it imports, other than `@typesugar/validate`. */
export function run(
  code: string,
  required = (id: string): unknown => {
    throw new Error("unexpected require: " + id);
  }
): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  const req = (id: string) => (id === "@typesugar/validate" ? runtime : required(id));
  new Function("require", "module", "exports", js)(req, mod, mod.exports);
  return mod.exports;
}

/** What a browser gets of `source`: its expansion, bundled with what it imports. */
export function bundled(source: string): string {
  const { outputFiles } = buildSync({
    stdin: { contents: program({ source })("source").code, resolveDir: DIR, loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    logLevel: "silent",
  });
  const code = outputFiles[0].text;
  expect(code).not.toMatch(/node:|traverse/); // none of Node.js, nor all of fp's list functions
  return code;
}

/** Type errors of modules (name -> text), checked together in one program. */
export function typeErrors(codes: Record<string, string>): string[] {
  const files = new Map(Object.entries(codes).map(([name, code]) => [fileOf(name), code]));
  const options = { ...OPTIONS, noEmit: true };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.getSourceFile = (f, lang, ...rest) =>
    files.has(f)
      ? ts.createSourceFile(f, files.get(f)!, lang, true)
      : getSourceFile.call(host, f, lang, ...rest);
  host.fileExists = (f) => files.has(f) || fileExists.call(host, f);
  const p = ts.createProgram([...files.keys()], options, host);
  return [...files.keys()].flatMap((f) => {
    const sf = p.getSourceFile(f)!;
    return [...p.getSyntacticDiagnostics(sf), ...p.getSemanticDiagnostics(sf)].map(
      (d) =>
        `${path.basename(f)} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`
    );
  });
}
