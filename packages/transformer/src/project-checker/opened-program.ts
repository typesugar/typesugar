/**
 * What `program.getTypeChecker()` gives with `checker: "project"`: a program is opened in its
 * project's TypeScript when it is first asked, by changing what that has open for the one before.
 */

import * as path from "node:path";
import * as ts from "typescript";
import { registerKeep, registerProgramWithTexts } from "@typesugar/core";
import { moduleGraphOf } from "../module-graph.js";
import { runnableTypeScript } from "../project-typescript.js";
import { type Api, messageOf, startApi, stopApi, stopIfEnded } from "./api.js";
import { programWithTexts } from "./changed-program.js";
import { createChecker } from "./checker.js";
import { converter } from "./diagnostics.js";
import { Failures, registerFailures, unansweredByProject } from "./failure.js";
import { dispose, hasSameFiles, type Opened, openProgram } from "./open.js";

/** What its project's TypeScript has open for a program, for the next one to be made from. */
export interface Kept {
  /** `as`: or why it can't be opened, in words. */
  opened?: { readonly api: Api; readonly program: ts.Program; readonly as: Opened | string };
  /** That of the program before an edit, until this one is opened. */
  before?: Kept;
}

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
export type Asked = Pick<ts.Program, "getTypeChecker" | "getSemanticDiagnostics">;

/** `program` in its project's TypeScript; why it can't be asked, in words. */
export function open(program: ts.Program, kept: Kept): Asked | string {
  const { configFilePath } = program.getCompilerOptions();
  if (typeof configFilePath !== "string") return "there is no tsconfig.json";
  const configFile = path.resolve(configFilePath);
  const typescript = runnableTypeScript(configFile);
  if (typeof typescript === "string") {
    return `it needs TypeScript 7.1 or later, and the project has ${typescript}`;
  }
  for (let isAgain = false; ; isAgain = true) {
    const api = startApi(typescript, path.dirname(configFile), { isAsked: true });
    if (typeof api === "string") return `the project has ${api}`;
    const taken = takeOpened(kept);
    const last = taken?.api === api ? taken : undefined;
    try {
      const opened = openAfter(last, program, configFile, api);
      kept.opened = { api, program, as: opened };
      if (typeof opened === "string") return `with TypeScript ${api.version}, ${opened}`;
      const failures = new Failures(api);
      const checker = createChecker(program, api, opened.program7, failures, {
        before: last?.program,
      });
      registerFailures(program, failures);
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
  if (!last) return openProgram(program, configFile, api);
  const { as } = last;
  if (typeof as === "string") {
    return hasSameFiles(last.program, program) ? as : openProgram(program, configFile, api);
  }
  // After a question without an answer, 7's state isn't known.
  const canGoOn = !unansweredByProject(last.program);
  if (!canGoOn) dispose([...as.others, as.snapshot]);
  return openProgram(program, configFile, api, canGoOn ? as : undefined);
}
