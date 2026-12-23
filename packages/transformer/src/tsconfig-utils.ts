/**
 * Small tsconfig-reading helpers shared between `cli.ts` (an executable
 * entrypoint with a top-level `main()` side effect — do NOT import it as a
 * library) and the other modules that read one.
 */

import * as ts from "typescript";
import * as path from "path";
import { copyCompilerOptions } from "@typesugar/transformer-core";
import {
  errorsInProject,
  inProject,
  stayInProject,
  withProjectDefaults,
} from "./project-typescript.js";

/**
 * Read a tsconfig as `tsc` does, with every problem found in `errors`. The
 * options say where the file is, which decides where `types` are looked up,
 * what a missing `rootDir` means and how a package's import of itself
 * resolves; `{ ...options }` keeps that.
 *
 * In a project on a newer TypeScript than typesugar's, its targets, library
 * names and options are known too.
 */
export function parseTsConfig(configPath: string): ts.ParsedCommandLine {
  let unreadable: ts.Diagnostic | undefined;
  const parsed = inProject(configPath, () =>
    ts.getParsedCommandLineOfConfigFile(path.resolve(configPath), undefined, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => (unreadable = d),
    })
  );
  if (!parsed) return { options: {}, fileNames: [], errors: [unreadable!] };
  return {
    ...parsed,
    options: withProjectDefaults(copyCompilerOptions(parsed.options)),
    // The JSON's own errors too, which `parsed.errors` leaves out.
    errors: [...errorsInProject(ts.getConfigFileParsingDiagnostics(parsed), configPath)],
  };
}

/** Diagnostics as `file(line,col): error TS1234: message` lines. */
export function formatDiagnosticsForConsole(diagnostics: readonly ts.Diagnostic[]): string {
  return diagnostics
    .map((d) => {
      const message = ts.flattenDiagnosticMessageText(d.messageText, "\n");
      const category = d.category === ts.DiagnosticCategory.Error ? "error" : "warning";
      if (d.file && d.start !== undefined) {
        const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
        return `${d.file.fileName}(${line + 1},${character + 1}): ${category} TS${d.code}: ${message}`;
      }
      return `${category} TS${d.code}: ${message}`;
    })
    .join("\n");
}

/** The problems found in a tsconfig, or in one that it extends, as a message. */
export function tsConfigErrorText(configPath: string, errors: readonly ts.Diagnostic[]): string {
  return `Errors in ${configPath}:\n${formatDiagnosticsForConsole(errors)}`;
}

/** Read the tsconfig of a command, or print its errors and exit; `onErrors` sees them first. */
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
  stayInProject(configPath);
  return parsed;
}

type TsConfigPlugin = { name?: string; transform?: string; type?: string };

/**
 * Read `compilerOptions.plugins` the way TypeScript does: JSONC (comments,
 * trailing commas) and following `extends`. A plain JSON.parse failed on
 * any commented tsconfig and ignored inherited plugins.
 */
export function readTsConfigPlugins(
  tsconfigPath: string
): { plugins: TsConfigPlugin[] } | { error: string } {
  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (configFile.error) {
    return { error: ts.flattenDiagnosticMessageText(configFile.error.messageText, " ") };
  }
  const plugins = (parseTsConfig(tsconfigPath).options.plugins ??
    []) as unknown as TsConfigPlugin[];
  return { plugins };
}
