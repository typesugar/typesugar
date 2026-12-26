/**
 * Macros on the type checker of the project's own TypeScript (PEP-072): the option
 * `checker: "project"`. TypeScript 6 still parses, builds nodes and prints; only
 * `program.getTypeChecker()` changes, for whoever asks the program from outside it.
 * TypeScript 6's own diagnostics and emit keep the checker they had.
 */

import * as path from "node:path";
import * as ts from "typescript";
import { config, registerKeep, registerProgramWithTexts } from "@typesugar/core";
import type { ExpandedProgramRequest } from "@typesugar/transformer-core";
import { moduleGraphOf } from "../module-graph.js";
import { hasNewerTypeScript, runnableTypeScript } from "../project-typescript.js";
import { type Api, messageOf, startApi, stopApi, stopIfEnded } from "./api.js";
export type { OutputOf7, ProgramOf7 } from "./expanded-program.js";
export { ProjectCheckerError } from "./failure.js";
import { programWithTexts } from "./changed-program.js";
import { createChecker } from "./checker.js";
import { converter } from "./diagnostics.js";
import { type OptionsOf7, ProgramOf7 } from "./expanded-program.js";
import { CHECK, Failures, ProjectCheckerError } from "./failure.js";
import { createLazyFile } from "./lazy-file.js";
import { dispose, hasSameFiles, type Opened, openProgram } from "./open.js";

/** Programs that have asked for the project's checker, and got it. */
const failuresOf = new WeakMap<ts.Program, Failures>();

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

/** What its project's TypeScript has open for a program, for the next one to be made from. */
interface Kept {
  opened?: { readonly api: Api } & ({ readonly as: Opened } | Refused);
  /** That of the program before an edit, until this one is opened. */
  before?: Kept;
}
/** Why a program can't be opened. */
interface Refused {
  readonly program: ts.Program;
  readonly why: string;
}
const keptOf = new WeakMap<ts.Program, Kept>();

/** The last of the programs before that was opened. It is only given once, as what comes from it ends it. */
function takeOpened(kept: Kept): Kept["opened"] {
  const { before } = kept;
  kept.before = undefined;
  if (!before) return undefined;
  const { opened } = before;
  before.opened = undefined;
  return opened ?? takeOpened(before);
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
    const made = last?.api === api ? last.made : undefined;
    const canGoOn = made && !unansweredByProject(made.program);
    if (made && !canGoOn) made.dispose();
    last = undefined; // unless this one can be made
    const failures = new Failures(api, CHECK);
    const given = options as OptionsOf7;
    const next = [request, configFile, api, failures, given] as const;
    const now = new ProgramOf7(...next, canGoOn ? made : undefined);
    failuresOf.set(now.program, failures);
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

function open(program: ts.Program, kept: Kept): Asked | string {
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
    const taken = takeOpened(kept);
    const last = taken?.api === api ? taken : undefined;
    try {
      const opened = openAfter(last, program, configFile, api);
      if (typeof opened === "string") {
        kept.opened = { api, program, why: opened };
        return `with TypeScript ${api.version}, ${opened}`;
      }
      kept.opened = { api, as: opened };
      const failures = new Failures(api);
      const before = last && ("as" in last ? last.as.program : last.program);
      const checker = createChecker(program, api, opened.program7, failures, { before });
      failuresOf.set(program, failures);
      registerKeep(program, opened.known.keep, (from, to) =>
        moduleGraphOf(program).directlyBehind(from).has(to)
      );
      registerProgramWithTexts(program, (texts, changed) =>
        programWithTexts(program, api, opened, texts, changed, failures)
      );
      const convert = converter(
        (name) => program.getSourceFile(name),
        () => configFile
      );
      return {
        getTypeChecker: () => checker,
        getSemanticDiagnostics: (file) => {
          const names = file && [file.fileName];
          const ask = () => opened.program7.getSemanticDiagnostics(names);
          const find = () => failures.ask("checking a file", ask).map(convert);
          return file ? opened.known.keep("errors", file.fileName, find) : find();
        },
      };
    } catch (error) {
      // With no stack left an answer can be unread: it can't be asked whether it has ended.
      if (error instanceof RangeError) stopApi(api);
      // One that has ended since the last program is replaced.
      else if (stopIfEnded(api) && !isAgain) continue;
      return `TypeScript ${api.version} can't open the project (${messageOf(error)})`;
    }
  }
}

/** {@link openProgram}, after what was made of the program before an edit. */
function openAfter(
  last: Kept["opened"],
  program: ts.Program,
  configFile: string,
  api: Api
): Opened | string {
  if (last && "why" in last) {
    return hasSameFiles(last.program, program) ? last.why : openProgram(program, configFile, api);
  }
  const canGoOn = last && isUsable(last.as);
  if (last && !canGoOn) dispose([...last.as.others, last.as.snapshot]);
  return openProgram(program, configFile, api, canGoOn ? last.as : undefined);
}

/** After a question without an answer, 7's state isn't known. */
const isUsable = ({ program }: Opened): boolean => !unansweredByProject(program);

const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[typesugar] ${message}`);
}
