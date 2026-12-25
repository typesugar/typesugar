/**
 * Macros on the type checker of the project's own TypeScript (PEP-072): the option
 * `checker: "project"`. TypeScript 6 still parses, builds nodes and prints; only
 * `program.getTypeChecker()` changes, for whoever asks the program from outside it.
 * TypeScript 6's own diagnostics and emit keep the checker they had.
 */

import * as path from "node:path";
import * as ts from "typescript";
import { config, registerProgramWithTexts } from "@typesugar/core";
import type { ExpandedProgramRequest } from "@typesugar/transformer-core";
import { hasNewerTypeScript, runnableTypeScript } from "../project-typescript.js";
import { type Api, messageOf, startApi, stopIfEnded } from "./api.js";
export type { OutputOf7, ProgramOf7 } from "./expanded-program.js";
export { ProjectCheckerError } from "./failure.js";
import { programWithTexts } from "./changed-program.js";
import { createChecker } from "./checker.js";
import { converter } from "./diagnostics.js";
import { type OptionsOf7, ProgramOf7 } from "./expanded-program.js";
import { CHECK, Failures, ProjectCheckerError } from "./failure.js";
import { createLazyFile } from "./lazy-file.js";
import { openProgram } from "./open.js";

/** Programs that have asked for the project's checker, and got it. */
const failuresOf = new WeakMap<ts.Program, Failures>();

/**
 * Has `program` give out the checker of its project's TypeScript, when the
 * configuration says so. It is started when the program is first asked for its
 * checker. A project whose TypeScript can't be asked keeps TypeScript 6's, and
 * `warn` is told why.
 */
export function useProjectChecker(
  program: ts.Program,
  warn: (message: string) => void = warnOnce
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
  const ask = (): Asked => {
    if (asked) return asked;
    const opened = open(program);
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

/** What a program asks of its project's TypeScript. */
type Asked = Pick<ts.Program, "getTypeChecker" | "getSemanticDiagnostics">;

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
 * command changes: what it writes decides which of 7's errors about the options hold. Each program is made by changing the last one, which can't be asked
 * anything after that.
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
    const before =
      last?.api === api && !unansweredByProject(last.made.program) ? last.made : undefined;
    last = undefined; // unless this one can be made
    const failures = new Failures(api, CHECK);
    const given = options as OptionsOf7;
    const made = new ProgramOf7(request, configFile, api, failures, given, before);
    failuresOf.set(made.program, failures);
    last = { made, api };
    return made;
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

/**
 * The error (TS9706) for what the project's checker couldn't answer about `program`.
 * The command has to report it, as the macro that asked may have caught the exception,
 * and no cache may keep what was made.
 */
export const unansweredByProject = (
  program: ts.Program | null | undefined
): ProjectCheckerError | undefined => (program ? failuresOf.get(program)?.first : undefined);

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

function open(program: ts.Program): Asked | string {
  const { configFilePath } = program.getCompilerOptions();
  if (typeof configFilePath !== "string") return "there is no tsconfig.json";
  const configFile = path.resolve(configFilePath);
  const typescript = runnableTypeScript(configFile);
  if (typeof typescript === "string") {
    return `it needs TypeScript 7.1 or later, and the project has ${typescript}`;
  }
  for (let isAgain = false; ; isAgain = true) {
    const api = startApi(typescript, path.dirname(configFile));
    if (typeof api === "string") return `the project has ${api}`;
    try {
      const opened = openProgram(program, configFile, api);
      if (typeof opened === "string") return `with TypeScript ${api.version}, ${opened}`;
      const failures = new Failures(api);
      const checker = createChecker(program, api, opened.program7, failures);
      failuresOf.set(program, failures);
      registerProgramWithTexts(program, (texts) =>
        programWithTexts(program, api, opened.snapshot, texts, failures)
      );
      const convert = converter(
        (name) => program.getSourceFile(name),
        () => configFile
      );
      return {
        getTypeChecker: () => checker,
        getSemanticDiagnostics: (file) =>
          failures
            .ask("checking a file", () =>
              opened.program7.getSemanticDiagnostics(file && [file.fileName])
            )
            .map(convert),
      };
    } catch (error) {
      // One that has ended since the last program is replaced.
      if (stopIfEnded(api) && !isAgain) continue;
      return `TypeScript ${api.version} can't open the project (${messageOf(error)})`;
    }
  }
}

const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[typesugar] ${message}`);
}
