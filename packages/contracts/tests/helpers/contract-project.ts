/**
 * A small on-disk project, transformed by the real pipeline and executed.
 *
 * One pipeline (and `ts.Program`) per contract configuration, shared by every
 * test that uses it: a pipeline caches its output by file content and takes
 * the configuration as fixed, as it is in a build. So a test may change the
 * configuration, and call `load` and `transform` freely.
 */

import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";
// The transformer is a sibling workspace package (not a dependency of
// contracts); import its pipeline from source, as contracts-e2e does.
import { TransformationPipeline } from "../../../transformer/src/pipeline.js";
import { emitExpandedDeclarations } from "../../../transformer/src/declarations.js";
import "@typesugar/contracts/macros";
import * as contracts from "@typesugar/contracts";
import * as typeSystem from "@typesugar/type-system";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

export interface Transformed {
  code: string;
  errors: string[];
  warnings: string[];
  /** Those two, with their places in the source. */
  diagnostics: ReadonlyArray<{ readonly code?: number; readonly start: number }>;
}

export class ContractProject {
  readonly dir: string;
  private readonly pipelines = new Map<string, TransformationPipeline>();
  readonly options: ts.CompilerOptions;

  constructor(
    private readonly files: Record<string, string>,
    options: ts.CompilerOptions = {}
  ) {
    this.options = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
      ...options,
    };
    this.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contract-project-")));
    fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(this.dir, "node_modules"), "dir");
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(this.dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
  }

  private sources(isWanted: (name: string) => boolean): string[] {
    return Object.keys(this.files)
      .filter(isWanted)
      .map((rel) => path.join(this.dir, rel));
  }

  /** The pipeline for the configuration that is set now. */
  private get pipeline(): TransformationPipeline {
    const { mode, proveAtCompileTime, strip, warnOnUnprovenCallSite } =
      contracts.getContractConfig();
    const key = JSON.stringify([mode, proveAtCompileTime, strip, warnOnUnprovenCallSite]);
    let pipeline = this.pipelines.get(key);
    if (!pipeline) {
      pipeline = new TransformationPipeline(
        this.options,
        this.sources((name) => /\.tsx?$/.test(name) && !name.includes("node_modules/")),
        { cacheDir: false }
      );
      this.pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  transform(rel: string): Transformed {
    const result = this.pipeline.transform(path.join(this.dir, rel));
    const of = (severity: string) =>
      (result.diagnostics ?? [])
        .filter((d) => d.severity === severity)
        .map((d) => String(d.message));
    return {
      code: result.code,
      errors: of("error"),
      warnings: of("warning"),
      diagnostics: result.diagnostics ?? [],
    };
  }

  /** What a package made of these sources publishes: a `.js` and a `.d.ts` for each. */
  build(): Record<string, string> {
    const sources = this.sources((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"));
    const out: Record<string, string> = {};
    const nameOf = (file: string): string => path.relative(this.dir, file);
    const expanded = new Map<string, { readonly text: string }>();
    for (const file of sources) {
      const { code, checked } = this.pipeline.transform(file);
      expanded.set(file, { text: checked?.code ?? code });
      out[nameOf(file).replace(/\.ts$/, ".js")] = ts.transpileModule(code, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
    }
    emitExpandedDeclarations({
      rootNames: sources,
      options: this.options,
      host: ts.createCompilerHost(this.options),
      expanded,
      writeFile: (name, text) => {
        out[nameOf(name)] = text;
      },
    });
    return out;
  }

  /** Transform, transpile to CommonJS and evaluate against the real runtimes. */
  load(rel: string): Record<string, any> {
    const code = rel.endsWith(".js") ? this.files[rel] : this.transform(rel).code;
    const js = ts.transpileModule(code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports: Record<string, any> = {};
    const req = (id: string): unknown => {
      if (id === "@typesugar/contracts") return contracts;
      if (id === "@typesugar/type-system") return typeSystem;
      const named = path.posix.normalize(path.posix.join(path.posix.dirname(rel), id));
      const local = [named, named.replace(/\.js$/, ".ts")].find((name) => name in this.files);
      return local ? this.load(local) : {};
    };
    new Function("require", "exports", "module", js)(req, exports, { exports });
    return exports;
  }

  get program(): ts.Program {
    return this.pipeline.getProgram();
  }

  dispose(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
