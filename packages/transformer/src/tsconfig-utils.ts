/**
 * Small tsconfig-reading helpers shared between `cli.ts` (an executable
 * entrypoint with a top-level `main()` side effect — do NOT import it as a
 * library) and the other modules that read one.
 */

import * as ts from "typescript";
import * as path from "path";
import { copyCompilerOptions } from "@typesugar/transformer-core";

/**
 * Read a tsconfig as `tsc` does, with every problem found in `errors`. The
 * options say where the file is, which decides where `types` are looked up,
 * what a missing `rootDir` means and how a package's import of itself
 * resolves; `{ ...options }` keeps that.
 */
export function parseTsConfig(configPath: string): ts.ParsedCommandLine {
  let unreadable: ts.Diagnostic | undefined;
  const parsed = ts.getParsedCommandLineOfConfigFile(path.resolve(configPath), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => (unreadable = d),
  });
  if (!parsed) return { options: {}, fileNames: [], errors: [unreadable!] };
  return {
    ...parsed,
    options: copyCompilerOptions(parsed.options),
    // The JSON's own errors too, which `parsed.errors` leaves out.
    errors: [...ts.getConfigFileParsingDiagnostics(parsed)],
  };
}

/** The problems found in a tsconfig, as a message. */
export function tsConfigErrorText(configPath: string, errors: readonly ts.Diagnostic[]): string {
  const messages = errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  return `Error in ${configPath}:\n${messages.join("\n")}`;
}

/** Read a tsconfig, or print its errors and exit; `onErrors` sees them first. */
export function readTsConfig(
  configPath: string,
  onErrors?: (errors: readonly ts.Diagnostic[]) => void
): ts.ParsedCommandLine {
  const parsed = parseTsConfig(configPath);
  if (parsed.errors.length > 0) {
    onErrors?.(parsed.errors);
    console.error(tsConfigErrorText(configPath, parsed.errors));
    process.exit(1);
  }
  return parsed;
}
