import type * as Monaco from "monaco-editor";

/**
 * Turns off Monaco's own error checks, for the input (TypeScript) and the output
 * (JavaScript mode). They know neither the packages nor what macros do, so they
 * underline correct code. The playground page shows the server's type errors
 * instead; the embedded editor shows only what the compile reports.
 */
export function disableBuiltInDiagnostics(monaco: typeof Monaco): void {
  const { typescriptDefaults, javascriptDefaults } = monaco.languages.typescript;
  for (const defaults of [typescriptDefaults, javascriptDefaults]) {
    defaults.setDiagnosticsOptions({
      noSemanticValidation: true,
      noSyntacticValidation: true,
      noSuggestionDiagnostics: true,
    });
  }
}
