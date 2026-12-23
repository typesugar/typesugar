/**
 * A small on-disk project, transformed by the real pipeline and executed.
 *
 * One `ts.Program` per project, shared by every test that uses it. Output is
 * cached per file AND contract configuration, so a test may call `load` and
 * `transform` freely.
 */

import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";
// The transformer is a sibling workspace package (not a dependency of
// contracts); import its pipeline from source, as contracts-e2e does.
import { TransformationPipeline } from "../../../transformer/src/pipeline.js";
import "@typesugar/contracts/macros";
import * as contracts from "@typesugar/contracts";
import * as typeSystem from "@typesugar/type-system";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

export interface Transformed {
  code: string;
  errors: string[];
  warnings: string[];
}

export class ContractProject {
  private readonly dir: string;
  private readonly pipeline: TransformationPipeline;
  private readonly outputs = new Map<string, Transformed>();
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
    this.pipeline = new TransformationPipeline(
      this.options,
      Object.keys(files).map((r) => path.join(this.dir, r)),
      { cacheDir: false }
    );
  }

  transform(rel: string): Transformed {
    const { mode, proveAtCompileTime, strip } = contracts.getContractConfig();
    const key = JSON.stringify([rel, mode, proveAtCompileTime, strip]);
    let out = this.outputs.get(key);
    if (!out) {
      const result = this.pipeline.transform(path.join(this.dir, rel));
      const of = (severity: string) =>
        (result.diagnostics ?? [])
          .filter((d) => d.severity === severity)
          .map((d) => String(d.message));
      out = { code: result.code, errors: of("error"), warnings: of("warning") };
      this.outputs.set(key, out);
    }
    return out;
  }

  /** Transform, transpile to CommonJS and evaluate against the real runtimes. */
  load(rel: string): Record<string, any> {
    const js = ts.transpileModule(this.transform(rel).code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports: Record<string, any> = {};
    const req = (id: string): unknown => {
      if (id === "@typesugar/contracts") return contracts;
      if (id === "@typesugar/type-system") return typeSystem;
      const local = path.posix.normalize(
        path.posix.join(path.posix.dirname(rel), id.replace(/\.js$/, ".ts"))
      );
      return local in this.files ? this.load(local) : {};
    };
    new Function("require", "exports", "module", js)(req, exports, { exports });
    return exports;
  }

  dispose(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
