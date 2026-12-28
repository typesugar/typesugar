/**
 * What the end-to-end tests share: the pipeline the build uses, over one source
 * file held in memory, and a way to run what it emits.
 */
import { createRequire } from "module";
import * as path from "path";
import * as ts from "typescript";
import { expect } from "vitest";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { TransformationPipeline } from "../../transformer/dist/pipeline.js";

export interface Expanded {
  code: string;
  errors: string[];
  warnings: string[];
}

/**
 * One pipeline for a whole test file. Each call replaces the text of the same
 * input and gets a new Program, which reuses the parsed lib and `effect`
 * declarations of the one before.
 */
export function singleFilePipeline(name: string, options: ts.CompilerOptions) {
  const file = path.resolve(__dirname, "..", name);
  let source = "";
  const pipeline = new TransformationPipeline(
    {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
      ...options,
    },
    [file],
    {
      readFile: (f: string) => (f === file ? source : ts.sys.readFile(f)),
      fileExists: (f: string) => f === file || ts.sys.fileExists(f),
    }
  );
  const load = (src: string): void => {
    source = src;
    pipeline.invalidate(file);
  };

  const expand = (src: string): Expanded => {
    load(src);
    const r = pipeline.transform(file);
    const diags: any[] = r.diagnostics ?? [];
    const messages = (severity: string) =>
      diags.filter((d) => d.severity === severity).map((d) => String(d.message ?? d.messageText));
    return { code: r.code, errors: messages("error"), warnings: messages("warning") };
  };

  return {
    expand,
    /** Run the program, which must expand without an error or a warning, and return its exports. */
    run(src: string): Record<string, any> {
      const { code, errors, warnings } = expand(src);
      expect([...errors, ...warnings]).toEqual([]);
      return runEmitted(code, createRequire(import.meta.url));
    },
    /** The type errors of `src` as written, which is what the default check reports. */
    typeErrors(src: string): string[] {
      load(src);
      const program: ts.Program = pipeline.getProgram();
      return program
        .getSemanticDiagnostics(program.getSourceFile(file))
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    },
  };
}

/** Transpile the emitted TypeScript to CommonJS and run it; returns its exports. */
export function runEmitted(
  code: string,
  require: (id: string) => unknown,
  globals: Record<string, unknown> = {}
): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", ...Object.keys(globals), js)(
    require,
    mod,
    mod.exports,
    ...Object.values(globals)
  );
  return mod.exports;
}
