import { transformCode } from "@typesugar/transformer";
import * as ts from "typescript";

/** Expand `code` as a build would, and return the errors the macros reported. */
export function expand(code: string) {
  const result = transformCode(code, { fileName: "test.ts" });
  const errors = result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
  return { code: result.code, errors };
}

/** Expand `code`, run it, and return what it logged. */
export function run(code: string): string[] {
  const expanded = expand(code);
  if (expanded.errors.length > 0) throw new Error(expanded.errors.join("\n"));
  const js = ts.transpileModule(expanded.code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const logs: string[] = [];
  const console = { log: (...args: unknown[]) => logs.push(args.map(String).join(" ")) };
  new Function("console", "exports", "require", js)(console, {}, () => ({}));
  return logs;
}
