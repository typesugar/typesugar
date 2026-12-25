import * as ts from "typescript";
import type { Api } from "./api.js";
import { createChecker } from "./checker.js";
import type { Failures } from "./failure.js";
import { canonical, type Opened, readDisk } from "./open.js";

/**
 * `program`, open in 7 as `opened`, with other texts of some files: to ask the project's
 * checker about code that isn't in the program. The other files are `program`'s.
 */
export function programWithTexts(
  program: ts.Program,
  api: Api,
  opened: Opened,
  texts: ReadonlyMap<string, string>,
  failures: Failures
): ts.Program {
  const { target = ts.ScriptTarget.Latest } = program.getCompilerOptions();
  const program7 = failures.ask("opening the program with other texts", () => {
    const fileSystem = api.fs.createFileSystemLayer([...texts]);
    const snapshot = opened.snapshot.update({ fileSystem, ensurePrograms: true });
    opened.others.push(snapshot);
    return snapshot.getProjects()[0].program;
  });
  const names = failures.ask("listing the files", () => program7.getSourceFileNames());
  const files = new Map<string, ts.SourceFile>();
  for (const name of names) {
    const inProgram = program.getSourceFile(name);
    // A new text can import a file that isn't in `program`.
    const text = texts.get(inProgram?.fileName ?? name) ?? (inProgram ? undefined : readDisk(name));
    const isSame = text === undefined || text === inProgram?.text;
    const file = isSame ? inProgram : ts.createSourceFile(name, text, target);
    if (file) files.set(canonical(name), file);
  }
  const find = (name: string) => files.get(canonical(name));
  let checker: ts.TypeChecker | undefined;
  const changed: ts.Program & { getSourceFileByPath: typeof find } = {
    ...program,
    getSourceFiles: () => [...files.values()],
    getSourceFile: find,
    getSourceFileByPath: find,
    getTypeChecker: () =>
      (checker ??= createChecker(changed, api, program7, failures, { asksAhead: false })),
  };
  return changed;
}
