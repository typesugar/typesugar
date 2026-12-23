/** Lints a string as `eslint .` would with the documented config. */
import { Linter, type ESLint } from "eslint";
import tseslint from "typescript-eslint";
import plugin from "../src/index.js";

/** Core rules macro syntax trips. `eslint:recommended` turns all of them on. */
export const CORE_RULES: Linter.RulesRecord = {
  "no-constant-binary-expression": "error",
  "no-empty": "error",
  "no-unused-labels": "error",
};

const TYPESCRIPT = ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts"];

export type Setup = "none" | "recommended" | "processor only";

export function config(setup: Setup, rules: Linter.RulesRecord = {}): Linter.Config[] {
  return [
    ...(tseslint.configs.recommended as Linter.Config[]),
    { files: TYPESCRIPT, rules: CORE_RULES },
    // Some shared configs register typescript-eslint under a short prefix.
    { plugins: { ts: tseslint.plugin as unknown as ESLint.Plugin } },
    ...(setup === "recommended" ? [plugin.configs!.recommended as Linter.Config] : []),
    ...(setup === "processor only"
      ? [{ files: TYPESCRIPT, processor: plugin.processors!.typesugar }]
      : []),
    { files: TYPESCRIPT, rules },
  ];
}

export interface LintOptions {
  setup?: Setup;
  rules?: Linter.RulesRecord;
  filename?: string;
}

const describeMessage = (m: Linter.LintMessage): string =>
  `${m.line}:${m.column} ${m.ruleId ?? m.message}`;

export function lint(source: string, options: LintOptions = {}): string[] {
  const { setup = "recommended", rules, filename = "file.ts" } = options;
  return new Linter({ configType: "flat" })
    .verify(source, config(setup, rules), { filename })
    .map(describeMessage);
}

export function fix(source: string, options: LintOptions = {}) {
  const { setup = "recommended", rules, filename = "file.ts" } = options;
  const report = new Linter({ configType: "flat" }).verifyAndFix(source, config(setup, rules), {
    filename,
  });
  return { output: report.output, messages: report.messages.map(describeMessage) };
}

/** The reports for which an editor would offer an edit. */
export function suggestions(source: string, rules: Linter.RulesRecord = {}): string[] {
  return new Linter({ configType: "flat" })
    .verify(source, config("recommended", rules), { filename: "file.ts" })
    .filter((m) => m.suggestions)
    .map(describeMessage);
}
