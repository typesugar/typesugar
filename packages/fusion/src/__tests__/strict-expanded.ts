/**
 * Expand a source file and type-check the expanded text under strict
 * options (PEP-060 item 3: the expanded program is what gets checked, so a
 * macro must not add errors to code that type-checks as written). The
 * transformer's own `strictOutput` check is deliberately lax (no `strict`),
 * so the tests that need `noImplicitAny`, strict null checks and
 * `allowUnusedLabels: false` use this.
 */
import * as ts from "typescript";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { transformCode } from "../../../transformer/dist/pipeline.js";

export const STRICT_OPTIONS: ts.CompilerOptions = {
  strict: true,
  allowUnusedLabels: false,
  noEmit: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  types: [],
};

/**
 * Errors as `<name>: TS<code>: <message>`, for the source as written and as
 * expanded; `<name>` is the top-level function the error is in, so many cases
 * can share one program.
 */
export function strictExpanded(
  fileName: string,
  source: string
): { code: string; source: string[]; expanded: string[] } {
  const code = transformCode(source, { fileName, compilerOptions: STRICT_OPTIONS }).code as string;
  return { code, source: check(fileName, source), expanded: check(fileName, code) };
}

function check(fileName: string, text: string): string[] {
  const host = ts.createCompilerHost(STRICT_OPTIONS);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (f, lang, ...rest) =>
    f === fileName ? ts.createSourceFile(f, text, lang) : getSourceFile(f, lang, ...rest);
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (f) => f === fileName || fileExists(f);
  const program = ts.createProgram([fileName], STRICT_OPTIONS, host);
  const file = program.getSourceFile(fileName)!;
  const nameAt = (pos: number) =>
    file.statements.find(
      (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.pos <= pos && pos < s.end
    )?.name?.text ?? "file";
  return ts
    .getPreEmitDiagnostics(program, file)
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .map(
      (d) =>
        `${nameAt(d.start ?? -1)}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`
    );
}
