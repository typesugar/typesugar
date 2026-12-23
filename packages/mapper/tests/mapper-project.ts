/**
 * Expands small source files through the real transformer pipeline.
 *
 * Every case registered while the test file is being collected goes into ONE program (a second one for
 * the cases without `strict`), built when its first case is read: a program costs far more than a
 * case.
 */
import * as path from "path";
import * as ts from "typescript";
import "../src/macros.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { TransformationPipeline } from "../../transformer/dist/pipeline.js";

const HEAD = `import { transformInto, transformArrayInto, type TransformConfig } from "@typesugar/mapper";\n`;
const PACKAGE_DIR = path.resolve(__dirname, "..");

export interface Expanded {
  code: string;
  /** Errors the macro reported. */
  errors: string[];
  /** What TypeScript says about the source as written. */
  typeErrors: string[];
}

interface Project {
  sources: Map<string, string>;
  pipeline?: any;
}
const strictProject: Project = { sources: new Map() };
const looseProject: Project = { sources: new Map() };

function getPipeline(project: Project): any {
  const { sources } = project;
  project.pipeline ??= new TransformationPipeline(
    {
      strict: project === strictProject,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
      types: [],
      // The package's own sources, so the config types under test are not a stale build.
      paths: { "@typesugar/mapper": [path.join(PACKAGE_DIR, "src/index.ts")] },
    },
    [...sources.keys()],
    {
      cacheDir: false,
      readFile: (f: string) => sources.get(f) ?? ts.sys.readFile(f),
      fileExists: (f: string) => sources.has(f) || ts.sys.fileExists(f),
    }
  );
  return project.pipeline;
}

/** Register a source file; the returned function expands it. Call it inside a test. */
export function source(body: string, options = { strict: true }): () => Expanded {
  const project = options.strict ? strictProject : looseProject;
  if (project.pipeline) throw new Error("register every case before the first test runs");
  const file = path.join(PACKAGE_DIR, `__case_${project.sources.size}.ts`);
  project.sources.set(file, HEAD + body);
  let result: Expanded | undefined;
  return () => {
    if (!result) {
      const pipeline = getPipeline(project);
      const r = pipeline.transform(file);
      const program: ts.Program = pipeline.getProgram();
      result = {
        code: r.code,
        errors: (r.diagnostics ?? [])
          .filter((d: any) => d.severity === "error")
          .map((d: any) => String(d.message ?? d.messageText)),
        typeErrors: program
          .getSemanticDiagnostics(program.getSourceFile(file))
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")),
      };
    }
    return result;
  };
}

/** Run expanded code and return its exports. */
export function run(code: string): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  const req = (id: string) => {
    throw new Error("unexpected require: " + id);
  };
  new Function("require", "module", "exports", js)(req, mod, mod.exports);
  return mod.exports;
}
