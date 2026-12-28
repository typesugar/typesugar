import * as ts from "typescript";
import type { Api, Sync } from "./api.js";
import { createChecker } from "./checker.js";
import type { Failures } from "./failure.js";
import { canonical, type Opened, readDisk } from "./open.js";

interface Changes {
  readonly texts: ReadonlyMap<string, string>;
  readonly changed: Pick<ts.CompilerOptions, "strictNullChecks">;
  /** Files to have besides. */
  readonly more: readonly string[];
}

/**
 * `program`, open in 7 as `opened`, with other texts of some files, the options in `changed` and
 * `more` files: to ask the project's checker about code that isn't in the program. The other files
 * are `program`'s.
 */
export function programWithTexts(
  program: ts.Program,
  api: Api,
  opened: Opened,
  { texts, changed, more }: Changes,
  failures: Failures
): ts.Program {
  const options = { ...program.getCompilerOptions(), ...changed };
  const { target = ts.ScriptTarget.Latest } = options;
  const program7 = failures.ask("opening the program with other texts", () => {
    const fileSystem = api.fs.createFileSystemLayer([...texts]);
    const id = opened.program7.id as Sync.SyntheticProjectId;
    const compilerOptions = { ...opened.made.compilerOptions, ...changed };
    const rootFiles = [...(opened.made.rootFiles ?? []), ...more];
    const isChanged = Object.keys(changed).length > 0 || more.length > 0;
    const snapshot = opened.snapshot.update({
      fileSystem,
      ...(isChanged && {
        reconfigurePrograms: [{ id, ...opened.made, rootFiles, compilerOptions }],
      }),
      ensurePrograms: true,
    });
    opened.others.push(snapshot);
    return snapshot.getProjects()[0].program;
  });
  const names = failures.ask("listing the files", () => program7.getSourceFileNames());
  const files = new Map<string, ts.SourceFile>();
  for (const name of names) {
    const inProgram = program.getSourceFile(name);
    // One of `more`, or a file that a new text imports, isn't in `program`.
    const text = texts.get(inProgram?.fileName ?? name) ?? (inProgram ? undefined : readDisk(name));
    const isSame = text === undefined || text === inProgram?.text;
    const file = isSame ? inProgram : ts.createSourceFile(name, text, target);
    if (file) files.set(canonical(name), file);
  }
  const find = (name: string) => files.get(canonical(name));
  let checker: ts.TypeChecker | undefined;
  const made: ts.Program & { getSourceFileByPath: typeof find } = {
    ...program,
    getCompilerOptions: () => options,
    getSourceFiles: () => [...files.values()],
    getSourceFile: find,
    getSourceFileByPath: find,
    getTypeChecker: () =>
      (checker ??= createChecker(made, api, program7, failures, { asksAhead: false })),
  };
  return made;
}
