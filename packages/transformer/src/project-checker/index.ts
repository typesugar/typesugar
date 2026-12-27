/**
 * Macros on the type checker of the project's own TypeScript (PEP-072): the option
 * `checker: "project"`. TypeScript 6 still parses, builds nodes and prints; only
 * `program.getTypeChecker()` changes, for whoever asks the program from outside it.
 * TypeScript 6's own diagnostics and emit keep the checker they had.
 */

import * as path from "node:path";
import * as ts from "typescript";
import { config } from "@typesugar/core";
import type { ExpandedProgramRequest } from "@typesugar/transformer-core";
import { hasNewerTypeScript, runnableTypeScript } from "../project-typescript.js";
import { type Api, startApi } from "./api.js";
export type { OutputOf7, ProgramOf7 } from "./expanded-program.js";
export { ProjectCheckerError, unansweredByProject } from "./failure.js";
import { type OptionsOf7, ProgramOf7 } from "./expanded-program.js";
import { CHECK, Failures, registerFailures, unansweredByProject } from "./failure.js";
import { createLazyFile } from "./lazy-file.js";
import { type Asked, type Kept, open } from "./opened-program.js";

interface UseOptions {
  /** The project's program before an edit, which can't be asked anything once this one is. */
  readonly last?: ts.Program;
  readonly warn?: (message: string) => void;
}

/**
 * Has `program` give out the checker of its project's TypeScript, when the
 * configuration says so. It is started when the program is first asked for its
 * checker. A project whose TypeScript can't be asked keeps TypeScript 6's, and
 * `warn` is told why.
 */
export function useProjectChecker(
  program: ts.Program,
  { last, warn = warnOnce }: UseOptions = {}
): void {
  const wanted: unknown = config.get("checker");
  if (wanted === undefined || wanted === "built-in") return;
  if (wanted !== "project") {
    warn(
      `\`checker\` is "built-in" or "project", not ${JSON.stringify(wanted)}. Using "built-in".`
    );
    return;
  }
  keys.set(program, checkerKey(program.getCompilerOptions(), wanted));
  const { getTypeChecker, getSemanticDiagnostics } = program;
  let asked: Asked | undefined;
  const kept: Kept = { before: last && keptOf.get(last) };
  keptOf.set(program, kept);
  const ask = (): Asked => {
    if (asked) return asked;
    const opened = open(program, kept);
    if (typeof opened !== "string") return (asked = opened);
    keys.delete(program);
    warn(`\`checker: "project"\` can't be used: ${opened}. Macros ask TypeScript 6's checker.`);
    Object.assign(program, { getTypeChecker, getSemanticDiagnostics });
    return program;
  };
  program.getTypeChecker = () => ask().getTypeChecker();
  // Of what macros are given, and leave out: the expanded code is checked by another program.
  program.getSemanticDiagnostics = (file, token) => ask().getSemanticDiagnostics(file, token);
}

/**
 * `host`, for programs that `useProjectChecker` is for: if the project's checker is asked,
 * a declaration file is parsed only when something reads its syntax.
 */
export function withLazyFiles(host: ts.CompilerHost, options: ts.CompilerOptions): ts.CompilerHost {
  if (checkerKey(options, config.get("checker")) === undefined) return host;
  // A host can be an instance of a class.
  const lazy: ts.CompilerHost = Object.create(host);
  lazy.getSourceFile = (fileName, versionOrOptions, ...rest) => {
    if (!/\.d\.[cm]?ts$/.test(fileName)) {
      return host.getSourceFile(fileName, versionOrOptions, ...rest);
    }
    const text = host.readFile(fileName);
    if (text === undefined) return undefined;
    const parsing =
      typeof versionOrOptions === "number"
        ? { languageVersion: versionOrOptions }
        : versionOrOptions;
    return createLazyFile(fileName, text, parsing, options);
  };
  return lazy;
}

/** The options of a command that only writes declarations. */
export const onlyDeclarations = { declaration: true, emitDeclarationOnly: true, noEmit: false };

/**
 * What makes the program that the expanded code is checked with, for a project that has
 * TypeScript 7.1 or later: the project's own. Undefined for a project with an older one, and for
 * one whose TypeScript can't be asked, which `warn` is told. `options` are for those that the
 * command changes: what it writes decides which of 7's errors about the options hold. Each program
 * is made by changing the last one, which can't be asked anything after that.
 */
export function projectProgramMaker(
  configPath: string,
  options: Pick<
    ts.CompilerOptions,
    "declaration" | "declarationDir" | "emitDeclarationOnly" | "noEmit" | "rootDir"
  > = {},
  warn: (message: string) => void = warnOnce
): ((request: ExpandedProgramRequest) => ProgramOf7) | undefined {
  const configFile = path.resolve(configPath);
  if (!hasNewerTypeScript(configFile)) return undefined;
  const start = () => {
    const typescript = runnableTypeScript(configFile);
    return typeof typescript === "string"
      ? typescript
      : startApi(typescript, path.dirname(configFile));
  };
  const first = start();
  if (typeof first === "string") {
    warn(`Checking with TypeScript ${ts.version}: the project has ${first}.`);
    return undefined;
  }
  let last: { readonly made: ProgramOf7; readonly api: Api } | undefined;
  const make = (request: ExpandedProgramRequest, api: Api): ProgramOf7 => {
    const made = last?.api === api ? last.made : undefined;
    const canGoOn = made && !unansweredByProject(made.program);
    if (made && !canGoOn) made.dispose();
    last = undefined; // unless this one can be made
    const failures = new Failures(api, CHECK);
    const given = options as OptionsOf7;
    const next = [request, configFile, api, failures, given] as const;
    const now = new ProgramOf7(...next, canGoOn ? made : undefined);
    registerFailures(now.program, failures);
    last = { made: now, api };
    return now;
  };
  return (request) => {
    const now = start();
    const api = typeof now === "string" ? first : now;
    try {
      return make(request, api);
    } catch (error) {
      // It can have ended since the last program. That is only noticed when it is asked.
      const another = start();
      if (typeof another === "string" || another === api) throw error;
      return make(request, another);
    }
  };
}

const keptOf = new WeakMap<ts.Program, Kept>();

/** By program: {@link checkerKey}. */
const keys = new WeakMap<ts.Program, string | undefined>();
/** For a program: opens it, as only then is it known whether the project's checker can be used. */
export function checkerKeyOf(program: ts.Program | null | undefined): string | undefined {
  if (!program || !keys.has(program)) return undefined;
  program.getTypeChecker();
  return keys.get(program);
}

/** For the key of a cache of expansions: which checker they were made with, unless it is TypeScript 6's. */
export function checkerKey(options: ts.CompilerOptions, wanted: unknown): string | undefined {
  if (wanted !== "project" || typeof options.configFilePath !== "string") return undefined;
  const typescript = runnableTypeScript(options.configFilePath);
  return typeof typescript === "string" ? undefined : `TypeScript ${typescript.version}`;
}

const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[typesugar] ${message}`);
}
