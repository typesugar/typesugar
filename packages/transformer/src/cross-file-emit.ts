/**
 * Emitting a file again when what its expansion read in another file may say
 * something else (PEP-069), and keeping what each expansion reported, for a
 * builder program (`typesugar watch`).
 *
 * The builder emits a file whose own text changed, or that sees another shape of
 * something it imports. A contract block or a JSDoc tag is no part of a shape, so
 * a caller whose check went because of one would keep its old output, and a call
 * that a new `requires:` makes an error would not be looked at. This keeps what
 * each file read elsewhere ({@link CrossFileReads}) and compares the program's
 * files with those of the last emit. A file is emitted again when:
 *
 * - a file whose facts it used has changed in any way (an assignment there can
 *   replace the function), or one it only looked at has changed what it declares;
 * - it used a fact, and a file it imports, directly or not, has changed what it
 *   declares: a fact can rest on types and constants further down;
 * - a macro changed it, and a file it imports, directly or not, has changed what
 *   it declares, contract blocks left out: a derived instance rests on the fields
 *   of a type. The builder stops at a re-export, and under `isolatedModules` at
 *   the changed file itself;
 * - it used a fact, and a file on the way back to it from its imports has changed:
 *   a promise doesn't hold in a function that the promising one calls;
 * - a name it looked at may lead to another file, by a changed re-export or a new file;
 * - a macro reported something in it, and a file it imports, directly or not, has
 *   changed in any way: the cause may be gone.
 *
 * What a file declares is its text without the bodies of functions that say what
 * they return, but with those bodies' contract blocks ({@link declaredText}). So
 * an edit inside a function costs one file, and those that use its facts.
 *
 * What the macros reported in a file stands until it is expanded again or leaves
 * the program ({@link CrossFileEmitter.diagnostics}), as TypeScript's own errors do.
 */

import * as ts from "typescript";
import { TS9705, crossFileReadsOf, usedDirectivesIn, type CrossFileReads } from "@typesugar/core";

type EmitFile = (target?: ts.SourceFile) => ts.EmitResult;

/** The files that differ from the last emit's, by name; a new one is in all four. */
interface Changes {
  readonly text: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
  /** As `declared`, but for the contract blocks. */
  readonly shape: ReadonlySet<string>;
  readonly reexports: ReadonlySet<string>;
  /** A file is gone, the options are others or a global changed: any name may lead elsewhere. */
  readonly isReshaped: boolean;
}

/** What is kept of a file's last expansion. */
interface Expansion {
  reads?: CrossFileReads;
  /** Did a macro change the file? */
  isChanged: boolean;
  /** Did a macro report something in it, or find an error that a directive accepts? */
  hasErrors: boolean;
  diagnostics: ts.Diagnostic[];
}

export class CrossFileEmitter {
  /** The last expansion of each file. */
  private readonly expansions = new Map<string, Expansion>();
  /**
   * The program's files at the last emit. The builder's host keeps the
   * `SourceFile` of an unchanged file, so these are compared as objects.
   */
  private last:
    | {
        readonly options: ts.CompilerOptions;
        readonly files: ReadonlyMap<string, ts.SourceFile>;
      }
    | undefined;
  private readonly emitted = new Set<string>();
  /** The file being expanded: a program's files are emitted one at a time. */
  private current: { readonly file: ts.SourceFile; readonly expansion: Expansion } | undefined;

  /** @param takeDiagnostics - what the macros reported since it was last called */
  constructor(private readonly takeDiagnostics: () => ts.Diagnostic[] = () => []) {}

  /** The transformers of an emit: `macros`, and what notes which files are emitted and changed. */
  around(macros: ts.TransformerFactory<ts.SourceFile>): ts.TransformerFactory<ts.SourceFile>[] {
    const begin: ts.TransformerFactory<ts.SourceFile> = () => (file) => {
      this.finish();
      const expansion: Expansion = { isChanged: false, hasErrors: false, diagnostics: [] };
      this.current = { file, expansion };
      this.expansions.set(file.fileName, expansion);
      this.emitted.add(file.fileName);
      return file;
    };
    const end: ts.TransformerFactory<ts.SourceFile> = () => (file) => {
      if (this.current) this.current.expansion.isChanged = file !== this.current.file;
      return file;
    };
    return [begin, macros, end];
  }

  /** What was reported since `begin` is about the file it began. */
  private finish(): void {
    const reported = this.takeDiagnostics();
    if (!this.current) return;
    const { file, expansion } = this.current;
    expansion.diagnostics = reported;
    // Whether a guard is missing (TS9705) rests on what is imported, and so on
    // what those files declare: `isChanged` covers it.
    const errors = reported.filter((d) => d.code !== TS9705.code);
    expansion.hasErrors = errors.length > 0 || usedDirectivesIn(file).size > 0;
    this.current = undefined;
  }

  /** What the last expansion of each of the program's files reported. */
  diagnostics(): ts.Diagnostic[] {
    return [...this.expansions.values()].flatMap((e) => e.diagnostics);
  }

  /**
   * Emit what the builder would, then every file whose expansion may be out of date.
   * Not for a program with `noEmitOnError`: one that emits nothing for an error
   * would count as emitted.
   * @param emit - emits one file, or without a target all that the builder would
   * @param mayBeRestored - the first emit continues an earlier process's
   *   (`.tsbuildinfo`), which left no record of what was read or reported: emit all files
   * @param expand - runs {@link around}'s transformers on one file and writes nothing.
   *   Where the options say to write no JavaScript, TypeScript runs no transformer,
   *   so this is how the macros get to report anything.
   */
  emit(
    builder: ts.BuilderProgram,
    emit: EmitFile,
    mayBeRestored: boolean,
    expand?: (file: ts.SourceFile) => void
  ): ts.EmitResult {
    this.emitted.clear();
    const emitAndNote: EmitFile = (target) => {
      const result = emit(target);
      this.finish();
      return result;
    };
    const first = emitAndNote();
    const program = builder.getProgram();
    const options = program.getCompilerOptions();
    const writesNoCode = options.noEmit === true || options.emitDeclarationOnly === true;
    const onlyExpands = writesNoCode && expand !== undefined;
    const files = new Map(program.getSourceFiles().map((f) => [f.fileName, f]));
    const isUnknown = mayBeRestored && !this.last;
    const isStale = this.staleness(builder, files, options, onlyExpands);
    const results = [first];
    for (const file of files.values()) {
      if (file.isDeclarationFile || program.isSourceFileFromExternalLibrary(file)) continue;
      if (!this.emitted.has(file.fileName)) {
        if (!isUnknown && !isStale(file)) continue;
        if (onlyExpands) {
          expand(file);
          this.finish();
        } else {
          results.push(emitAndNote(file));
        }
      }
      if (!this.emitted.has(file.fileName)) continue; // a JSON file has no expansion
      this.expansions.get(file.fileName)!.reads = crossFileReadsOf(program, file);
    }
    for (const name of this.expansions.keys()) if (!files.has(name)) this.expansions.delete(name);
    this.last = { options, files };
    return {
      emitSkipped: results.some((r) => r.emitSkipped),
      diagnostics: results.flatMap((r) => r.diagnostics),
      emittedFiles: results.flatMap((r) => r.emittedFiles ?? []),
    };
  }

  /**
   * May a file's expansion give something else than when it was last emitted?
   * With `isAlone`, the builder hasn't picked the files that changed, or that see
   * another shape, so those are stale too.
   */
  private staleness(
    builder: ts.BuilderProgram,
    files: ReadonlyMap<string, ts.SourceFile>,
    options: ts.CompilerOptions,
    isAlone: boolean
  ): (file: ts.SourceFile) => boolean {
    if (!this.last) return () => isAlone;
    const changes = changesBetween(this.last, { files, options });
    const { text, declared, shape, reexports, isReshaped } = changes;
    if (text.size === 0 && !isReshaped) return () => false;

    const behind = new Map<string, ReadonlySet<string>>();
    /** Everything `name` imports, directly or not, and itself. */
    const filesBehind = (name: string): ReadonlySet<string> => {
      let found = behind.get(name);
      if (!found) behind.set(name, (found = new Set(builder.getAllDependencies(files.get(name)!))));
      return found;
    };
    return ({ fileName }) => {
      const expansion = this.expansions.get(fileName);
      if (!expansion) return isAlone;
      if (isAlone && (text.has(fileName) || some(declared, filesBehind(fileName)))) return true;
      const { reads, isChanged, hasErrors } = expansion;
      if (!reads && !isChanged && !hasErrors) return false;
      if (isReshaped) return true;
      if (reads && (some(reads.used, text) || some(reads.seen, declared))) return true;
      const usesFacts = reads !== undefined && reads.used.size > 0;
      if (hasErrors && some(text, filesBehind(fileName))) return true;
      if (usesFacts && some(declared, filesBehind(fileName))) return true;
      if (isChanged) {
        if (some(shape, filesBehind(fileName))) return true;
      } else if (some(reexports, filesBehind(fileName))) return true;
      return (
        usesFacts &&
        [...text].some((t) => filesBehind(fileName).has(t) && filesBehind(t).has(fileName))
      );
    };
  }
}

function some(names: ReadonlySet<string>, within: ReadonlySet<string>): boolean {
  for (const name of names) if (within.has(name)) return true;
  return false;
}

interface Emitted {
  readonly options: ts.CompilerOptions;
  readonly files: ReadonlyMap<string, ts.SourceFile>;
}

function changesBetween(before: Emitted, now: Emitted): Changes {
  const text = new Set<string>();
  const declared = new Set<string>();
  const shape = new Set<string>();
  const reexports = new Set<string>();
  for (const [name, file] of now.files) {
    const old = before.files.get(name);
    if (old === file) continue;
    text.add(name);
    if (!old || declaredText(old) !== declaredText(file)) declared.add(name);
    if (!old || shapeText(old) !== shapeText(file)) shape.add(name);
    if (!old || reexportText(old) !== reexportText(file)) reexports.add(name);
  }
  const isGone = [...before.files.keys()].some((name) => !now.files.has(name));
  const isGlobal = [...shape].some((name) =>
    [before.files.get(name), now.files.get(name)].some((f) => f && declaresGlobals(f))
  );
  const isReshaped = isGone || isGlobal || before.options !== now.options;
  return { text, declared, shape, reexports, isReshaped };
}

/** Can a file that doesn't import `file` see what it declares? */
function declaresGlobals(file: ts.SourceFile): boolean {
  if (file.fileName.endsWith(".json")) return false;
  return (
    !ts.isExternalModule(file) ||
    file.statements.some((s) => (s.flags & ts.NodeFlags.GlobalAugmentation) !== 0)
  );
}

/**
 * The text of `file` without what only runs: the body of a function that says
 * what it returns. The labelled statements of such a body stay, since contract
 * blocks are among them. Any other body stays too, since a type may come from it.
 */
export function declaredText(file: ts.SourceFile): string {
  return textOf(file, ts.isLabeledStatement);
}

/** {@link declaredText} without the contract blocks: all that a type can come from. */
function shapeText(file: ts.SourceFile): string {
  return textOf(file, () => false);
}

function textOf(file: ts.SourceFile, isKept: (s: ts.Statement) => boolean): string {
  const kept: string[] = [];
  let end = 0; // of what is kept or left out so far
  const leaveOut = (from: number, to: number): void => {
    kept.push(file.text.slice(end, from));
    end = to;
  };
  // An explicit stack: a long chain of operators nests too deeply to recurse.
  const waiting: ts.Node[] = [file];
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    const body = ts.isFunctionLike(node) && node.type && (node as ts.FunctionLikeDeclaration).body;
    if (body && ts.isBlock(body)) {
      let from = body.pos;
      for (const s of body.statements) {
        if (!isKept(s)) continue;
        leaveOut(from, s.getStart(file));
        from = s.end;
      }
      leaveOut(from, body.end);
      continue;
    }
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    waiting.push(...children.reverse()); // in the order they are written
  }
  return kept.join("\0") + file.text.slice(end);
}

/** The parts of `file` that say which file a name it exports comes from. */
function reexportText(file: ts.SourceFile): string {
  const names = (s: ts.Statement): boolean =>
    ts.isExportDeclaration(s) || ts.isExportAssignment(s) || ts.isImportEqualsDeclaration(s);
  // `import { f } from "./f"; export { f };`
  const passesOn = file.statements.some(
    (s) => ts.isExportAssignment(s) || (ts.isExportDeclaration(s) && !s.moduleSpecifier)
  );
  return file.statements
    .filter((s) => names(s) || (passesOn && ts.isImportDeclaration(s)))
    .map((s) => s.getText(file))
    .join("\n");
}
