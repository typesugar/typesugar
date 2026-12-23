/**
 * Emitting a file again when what its expansion read in another file may say
 * something else (PEP-069), for a builder program (`typesugar watch`).
 *
 * The builder emits a file whose own text changed, or that sees another shape of
 * something it imports. It stops at a re-export, whose own shape is the same, and
 * with `isolatedModules` it looks at no other file at all. Nor is a contract block
 * or a JSDoc tag part of a shape. So a caller whose check went because of any of
 * these would keep its old output, and a call that a new `requires:` makes an error
 * would not be looked at. This keeps what each file read elsewhere
 * ({@link CrossFileReads}) and compares the program's files with those of the last
 * emit. A file is emitted again when:
 *
 * - a file whose facts it used has changed in any way (an assignment there can
 *   replace the function), or one it only looked at has changed what it declares;
 * - it used a fact, and a file it imports, directly or not, has changed what it
 *   declares: a fact can rest on types and constants further down;
 * - it used a fact, and a file on the way back to it from its imports has changed:
 *   a promise doesn't hold in a function that the promising one calls;
 * - a macro changed it or reported something in it, and a type may have changed in a
 *   file it imports, directly or not, or in one that declares something for every file;
 * - a name it looked at may lead to another file, by a changed re-export or a new file;
 * - it imports, directly or not, a file that has changed in any way and that an
 *   `@opaque` type's module is or imports: whether `Num(5)` is erased depends on the
 *   body of `Num`, and `Five` on its value, and a file where neither was leaves no trace.
 *
 * What a file declares is its text without the bodies of functions that say what
 * they return, but with those bodies' contract blocks ({@link declaredText}). So
 * an edit inside a function costs one file, and those that use its facts.
 */

import * as ts from "typescript";
import { crossFileReadsOf, type CrossFileReads } from "@typesugar/core";
import { declaresForOthers, filesForAll } from "./module-graph.js";

type EmitFile = (target?: ts.SourceFile) => ts.EmitResult;

/** The files that differ from the last emit's, by name; a new one is in every set. */
interface Changes {
  readonly text: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
  /** As `declared`, but for contract blocks: what TypeScript's types can rest on. */
  readonly typed: ReadonlySet<string>;
  /** As `declared`, but for the types that come from bodies. */
  readonly stated: ReadonlySet<string>;
  readonly reexports: ReadonlySet<string>;
  /** One of `typed` declares, or did, something for files that don't import it. */
  readonly isForAll: boolean;
  /** A file is gone or the options are others: any name may lead elsewhere. */
  readonly isReshaped: boolean;
}

export class CrossFileEmitter {
  /** For each file whose last expansion read others, what it read. */
  private readonly reads = new Map<string, CrossFileReads>();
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

  /** A `before` transformer that notes which files are emitted. */
  readonly note: ts.TransformerFactory<ts.SourceFile> = () => (file) => {
    this.emitted.add(file.fileName);
    return file;
  };

  /**
   * Emit what the builder would, then every file whose reads may be out of date.
   * @param emit - emits one file, or without a target all that the builder would
   * @param mayBeRestored - the first emit continues an earlier process's
   *   (`.tsbuildinfo`), which left no record of what was read: emit all files
   */
  emit(builder: ts.BuilderProgram, emit: EmitFile, mayBeRestored: boolean): ts.EmitResult {
    this.emitted.clear();
    const first = emit();
    // `noEmit`, or an error under `noEmitOnError`: the old output stands, and is
    // compared again next time.
    if (first.emitSkipped) return first;
    const program = builder.getProgram();
    const options = program.getCompilerOptions();
    const files = new Map(program.getSourceFiles().map((f) => [f.fileName, f]));
    const isUnknown = mayBeRestored && !this.last;
    const isStale = this.staleness(builder, files, options);
    const results = [first];
    for (const file of files.values()) {
      if (file.isDeclarationFile || program.isSourceFileFromExternalLibrary(file)) continue;
      if (!this.emitted.has(file.fileName)) {
        if (!isUnknown && !isStale(file)) continue;
        results.push(emit(file));
      }
      if (!this.emitted.has(file.fileName)) continue; // a JSON file has no expansion
      const reads = crossFileReadsOf(program, file);
      if (reads) this.reads.set(file.fileName, reads);
      else this.reads.delete(file.fileName);
    }
    this.last = { options, files };
    return {
      emitSkipped: results.some((r) => r.emitSkipped),
      diagnostics: results.flatMap((r) => r.diagnostics),
      emittedFiles: results.flatMap((r) => r.emittedFiles ?? []),
    };
  }

  /** May a file's reads give something else than when it was last emitted? */
  private staleness(
    builder: ts.BuilderProgram,
    files: ReadonlyMap<string, ts.SourceFile>,
    options: ts.CompilerOptions
  ): (file: ts.SourceFile) => boolean {
    if (!this.last) return () => false;
    const changes = changesBetween(this.last, { files, options });
    const { text, declared, typed, stated, reexports, isReshaped } = changes;
    if (text.size === 0 && !isReshaped) return () => false;
    const isForAll =
      changes.isForAll ||
      (typed.size > 0 && [...filesForAll(builder.getProgram())].some((f) => typed.has(f.fileName)));

    const behind = new Map<string, ReadonlySet<string>>();
    /** Everything `name` imports, directly or not, and itself. */
    const filesBehind = (name: string): ReadonlySet<string> => {
      let found = behind.get(name);
      if (!found) behind.set(name, (found = new Set(builder.getAllDependencies(files.get(name)!))));
      return found;
    };
    const erased = new Set(
      [...files.values()]
        .filter((f) => !f.isDeclarationFile && f.text.includes("@opaque"))
        .flatMap((f) => [...filesBehind(f.fileName)].filter((name) => text.has(name)))
    );
    return ({ fileName }) => {
      if (some(erased, filesBehind(fileName))) return true;
      const reads = this.reads.get(fileName);
      if (!reads) return false;
      if (isReshaped || some(reads.used, text) || some(reads.seen, stated)) return true;
      if (isForAll && (reads.isExpanded || reads.used.size > 0)) return true;
      if (reads.used.size === 0) {
        // A macro may have asked for any type, and a type says nothing of where it was read.
        return some(reads.isExpanded ? typed : reexports, filesBehind(fileName));
      }
      return (
        some(declared, filesBehind(fileName)) ||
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
  const typed = new Set<string>();
  const stated = new Set<string>();
  const reexports = new Set<string>();
  let isForAll = false;
  for (const [name, file] of now.files) {
    const old = before.files.get(name);
    if (old === file) continue;
    text.add(name);
    if (!old || declaredText(old) !== declaredText(file)) declared.add(name);
    if (!old || typedText(old) !== typedText(file)) {
      typed.add(name);
      isForAll ||= declaresForOthers(file) || (old !== undefined && declaresForOthers(old));
    }
    if (!old || statedText(old) !== statedText(file)) stated.add(name);
    if (!old || reexportText(old) !== reexportText(file)) reexports.add(name);
  }
  const isGone = [...before.files.keys()].some((name) => !now.files.has(name));
  return {
    text,
    declared,
    typed,
    stated,
    reexports,
    isForAll,
    isReshaped: isGone || before.options !== now.options,
  };
}

/**
 * The text of `file` without what only runs: the body of a function that says
 * what it returns. The labelled statements of such a body stay, since contract
 * blocks are among them. Any other body stays too, since a type may come from it.
 */
export function declaredText(file: ts.SourceFile): string {
  return textWithoutBodies(file, { inferred: true, blocks: true });
}

/** As {@link declaredText}, without the contract blocks. */
function typedText(file: ts.SourceFile): string {
  return textWithoutBodies(file, { inferred: true, blocks: false });
}

/** As {@link declaredText}, without the bodies of the other functions too. */
function statedText(file: ts.SourceFile): string {
  return textWithoutBodies(file, { inferred: false, blocks: true });
}

function textWithoutBodies(
  file: ts.SourceFile,
  keep: { readonly inferred: boolean; readonly blocks: boolean }
): string {
  const kept: string[] = [];
  let end = 0; // of what is kept or left out so far
  const leaveOut = (from: number, to: number): void => {
    kept.push(file.text.slice(end, from));
    end = to;
  };
  // An explicit stack: a long chain of operators nests too deeply to recurse.
  const waiting: ts.Node[] = [file];
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    const body =
      ts.isFunctionLike(node) &&
      (node.type !== undefined || !keep.inferred) &&
      (node as ts.FunctionLikeDeclaration).body;
    if (body && ts.isBlock(body)) {
      let from = body.pos;
      for (const s of body.statements) {
        if (!keep.blocks || !ts.isLabeledStatement(s)) continue;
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
