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
 * - a type may have changed in a file it imports, directly or not, or in one that
 *   declares something for every file: a macro can rest on any type, and one that
 *   found nothing wrong leaves no trace. The builder stops at a re-export, whose own
 *   shape is the same, and under `isolatedModules` at the changed file itself;
 * - a file whose facts it used has changed in any way (an assignment there can
 *   replace the function), or one it only looked at has changed what it declares;
 * - it used a fact, and a file it imports, directly or not, has changed a contract
 *   block: a fact can rest on others further down;
 * - it used a fact, and a file on the way back to it from its imports has changed:
 *   a promise doesn't hold in a function that the promising one calls;
 * - a name in it may lead elsewhere: a file is gone, the options are others, or an import
 *   somewhere makes the functions of a library's `@opaque` type importable, or no longer does;
 * - a macro looked for a package that wasn't there, and now is;
 * - a macro looked at every file of the project for it, and any has changed in any way;
 * - a macro reported something in it, and a file it imports, directly or not, has
 *   changed in any way: the cause may be gone;
 * - it imports, directly or not, a file that has changed in any way and that an
 *   `@opaque` type's module is or imports: whether `Num(5)` is erased depends on the
 *   body of `Num`, and `Five` on its value, and a file where neither was leaves no trace.
 *
 * What a file declares is its text without the bodies of functions that say what
 * they return, but with those bodies' contract blocks ({@link declaredText}). So
 * an edit inside a function costs one file, and those that use its facts. In a
 * function that doesn't say it, an edit counts if the signature is another.
 *
 * What the macros reported in a file stands until it is expanded again or leaves
 * the program ({@link CrossFileEmitter.diagnostics}), as TypeScript's own errors do.
 */

import * as ts from "typescript";
import {
  TS9705,
  crossFileReadsOf,
  getProgramTypeRewrites,
  importModeOf,
  resolveModuleFileName,
  usedDirectivesIn,
  type CrossFileReads,
  isLinkedSource,
  isProjectSource,
  declaresForOthers,
} from "@typesugar/core";
import { packageOf } from "@typesugar/transformer-core";
import { filesForAll, moduleGraphOf } from "./module-graph.js";
import { packagePlace } from "./virtual-host.js";

type EmitFile = (target?: ts.SourceFile) => ts.EmitResult;

/** The files that differ from the last emit's, by name; a new one is in every set. */
interface Changes {
  readonly text: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
  /**
   * As `declared`, but for contract blocks: what TypeScript's types can rest on. A
   * body that a type comes from counts here, whether or not the type is another.
   */
  readonly typed: ReadonlySet<string>;
  /** As `declared`, but for the types that come from bodies. */
  readonly stated: ReadonlySet<string>;
  /** A file is gone, or the options or {@link libraryTypesOf} are others: any name may lead elsewhere. */
  readonly isReshaped: boolean;
}

/** What is kept of a file's last expansion. */
interface Expansion {
  reads?: CrossFileReads;
  /** Did a macro report something in it, or find an error that a directive accepts? */
  hasErrors: boolean;
  /** Did a macro look at every file of the project (`recordProjectRead`)? */
  restsOnProject: boolean;
  diagnostics: ts.Diagnostic[];
}

interface Staleness {
  /** Doesn't the builder pick the file when it is edited? */
  readonly isAlone: (file: ts.SourceFile) => boolean;
  /** See {@link CrossFileEmitter.expand}. */
  readonly isExpanded?: (file: ts.SourceFile) => boolean;
}

export class CrossFileEmitter {
  /** The last expansion of each file. */
  private readonly expansions = new Map<string, Expansion>();
  /**
   * The program's files at the last emit. The builder's host keeps the
   * `SourceFile` of an unchanged file, so these are compared as objects.
   */
  private last: Emitted | undefined;
  /**
   * For files that were edited, the types that come from bodies ({@link inferredTypes}).
   * As the builder does, this takes a first edit of such a body for another type.
   */
  private readonly inferred = new Map<string, string>();
  private readonly emitted = new Set<string>();
  /** The file being expanded: a program's files are emitted one at a time. */
  private current: { readonly file: ts.SourceFile; readonly expansion: Expansion } | undefined;

  /** @param takeDiagnostics - what the macros reported since it was last called */
  constructor(private readonly takeDiagnostics: () => ts.Diagnostic[] = () => []) {}

  /** The transformers of an emit: `macros`, and what notes which files are emitted. */
  around(macros: ts.TransformerFactory<ts.SourceFile>): ts.TransformerFactory<ts.SourceFile>[] {
    const begin: ts.TransformerFactory<ts.SourceFile> = () => (file) => {
      this.finish();
      const expansion: Expansion = { hasErrors: false, restsOnProject: false, diagnostics: [] };
      this.current = { file, expansion };
      this.expansions.set(file.fileName, expansion);
      this.emitted.add(file.fileName);
      return file;
    };
    return [begin, macros];
  }

  /** Of the file being expanded: any change in the project makes that expansion out of date. */
  restsOnProject(fileName: string): void {
    const expansion = this.expansions.get(fileName);
    if (expansion) expansion.restsOnProject = true;
  }

  /** What was reported since `begin` is about the file it began. */
  private finish(): void {
    const reported = this.takeDiagnostics();
    if (!this.current) return;
    const { file, expansion } = this.current;
    expansion.diagnostics = reported;
    // Whether a guard is missing (TS9705) rests on what is imported, and so on
    // what those files declare, which is looked at for every file.
    const errors = reported.filter((d) => d.code !== TS9705.code);
    expansion.hasErrors = errors.length > 0 || usedDirectivesIn(file).size > 0;
    this.current = undefined;
  }

  /** What the last expansion of each of the program's files reported, in the program's order. */
  diagnostics(): ts.Diagnostic[] {
    const names = [...(this.last?.files.keys() ?? [])];
    return names.flatMap((name) => this.expansions.get(name)?.diagnostics ?? []);
  }

  /**
   * Emit what the builder would, then every file whose expansion may be out of date.
   * Not for a program with `noEmitOnError`: one that emits nothing for an error
   * would count as emitted.
   * @param emit - emits one file, or without a target all that the builder would
   * @param mayBeRestored - the first emit continues an earlier process's
   *   (`.tsbuildinfo`), which left no record of what was read or reported: emit all files
   * @param expand - runs {@link around}'s transformers on one file and writes nothing.
   *   Where the options say to write no JavaScript, and for the source of a linked
   *   package, TypeScript runs no transformer, so this is how the macros get to report
   *   anything.
   */
  emit(
    program: ts.Program,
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
    const options = program.getCompilerOptions();
    const writesNoCode = options.noEmit === true || options.emitDeclarationOnly === true;
    const isUnknown = mayBeRestored && !this.last;
    const onlyExpanded = (file: ts.SourceFile): boolean =>
      expand !== undefined && (writesNoCode || isLinkedSource(program, file));
    const results = [first];
    this.renew(program, { isAlone: onlyExpanded, isUnknown }, (file) => {
      if (onlyExpanded(file)) expand!(file);
      else results.push(emit(file));
    });
    return {
      emitSkipped: results.some((r) => r.emitSkipped),
      diagnostics: results.flatMap((r) => r.diagnostics),
      emittedFiles: results.flatMap((r) => r.emittedFiles ?? []),
    };
  }

  /**
   * As {@link emit}, for a program that another TypeScript writes: only expands.
   * @param isExpanded - whether the macros changed the file when it was last expanded. What they
   *   made can hold a copy of a function's body, so it rests on any text that the file imports.
   */
  expand(
    program: ts.Program,
    expand: (file: ts.SourceFile) => void,
    isExpanded: (file: ts.SourceFile) => boolean
  ): void {
    this.emitted.clear();
    this.renew(program, { isAlone: () => true, isUnknown: false, isExpanded }, expand);
  }

  /** After a round that didn't finish: the next one has every file again. */
  forget(): void {
    this.last = undefined;
    this.inferred.clear();
  }

  /** Has `again` expand each file that wasn't in this round, and may be out of date. */
  private renew(
    program: ts.Program,
    how: Staleness & { readonly isUnknown: boolean },
    again: (file: ts.SourceFile) => void
  ): void {
    const now = emittedOf(program);
    const { files } = now;
    const isStale = this.staleness(program, now, how);
    const hasArrived = this.arrivals(program);
    for (const file of files.values()) {
      if (!isProjectSource(program, file)) continue;
      if (!this.emitted.has(file.fileName)) {
        if (!how.isUnknown && !isStale(file) && !hasArrived(file)) continue;
        again(file);
        this.finish();
      }
      if (!this.emitted.has(file.fileName)) continue; // a JSON file has no expansion
      this.expansions.get(file.fileName)!.reads = crossFileReadsOf(program, file);
    }
    for (const name of this.expansions.keys()) if (!files.has(name)) this.expansions.delete(name);
    this.last = now;
  }

  /** Is a package there now that a macro looked for in vain when the file was last expanded? */
  private arrivals(program: ts.Program): (file: ts.SourceFile) => boolean {
    const options = program.getCompilerOptions();
    const isThere = new Map<string, boolean>();
    return (file) =>
      [...(this.expansions.get(file.fileName)?.reads?.missing ?? [])].some((name) => {
        // The files of a folder mostly look for the same packages.
        const place = packagePlace(file.fileName, name, importModeOf(file, options));
        let is = isThere.get(place);
        if (is === undefined) {
          is = resolveModuleFileName(program, name, file) !== undefined;
          isThere.set(place, is);
        }
        return is;
      });
  }

  /**
   * May a file's expansion give something else than when it was last emitted?
   * The builder doesn't pick a file for which `isAlone`, so an edit makes that one stale too.
   */
  private staleness(
    program: ts.Program,
    now: Emitted,
    { isAlone, isExpanded }: Staleness
  ): (file: ts.SourceFile) => boolean {
    if (!this.last) return isAlone;
    const before = this.last.files;
    const { files } = now;
    const changes = changesBetween(this.last, now);
    const { text, declared, stated } = changes;
    if (text.size === 0 && !changes.isReshaped) return () => false;
    const typed = this.otherTypes(changes, files, program.getTypeChecker());
    const isAnywhere =
      changes.isReshaped ||
      [...typed].some((name) =>
        [before.get(name), files.get(name)].some((f) => f && declaresForOthers(f))
      ) ||
      (typed.size > 0 && [...filesForAll(program)].some((f) => typed.has(f.fileName)));

    const graph = moduleGraphOf(program);
    const behind = new Map<string, ReadonlySet<string>>();
    /** Everything `name` imports or names in a comment, directly or not, and itself. */
    const filesBehind = (name: string): ReadonlySet<string> => {
      let found = behind.get(name);
      if (!found) {
        const seen = [...graph.behind(files.get(name)!)];
        behind.set(name, (found = new Set(seen.map((f) => f.fileName))));
      }
      return found;
    };
    const erased = new Set(
      [...files.values()]
        .filter((f) => !f.isDeclarationFile && f.text.includes("@opaque"))
        .flatMap((f) => [...filesBehind(f.fileName)].filter((name) => text.has(name)))
    );
    return (file) => {
      const { fileName } = file;
      const expansion = this.expansions.get(fileName);
      if (!expansion) return isAlone(file);
      if (isAnywhere || (isAlone(file) && text.has(fileName))) return true;
      if (some(typed, filesBehind(fileName)) || some(erased, filesBehind(fileName))) return true;
      const { reads, hasErrors, restsOnProject } = expansion;
      if (restsOnProject) return true; // Something has changed, or this wouldn't be asked.
      if ((hasErrors || isExpanded?.(file)) && some(text, filesBehind(fileName))) return true;
      if (!reads) return false;
      if (some(reads.used, text) || some(reads.seen, stated)) return true;
      // A package's module that has come into the program. One that has left it is `isReshaped`.
      const isNew = (name: string): boolean => !before.has(name) && files.has(name);
      if ([...reads.packages].some(isNew)) return true;
      const usesFacts = reads.used.size > 0;
      if (usesFacts && some(declared, filesBehind(fileName))) return true;
      return (
        usesFacts &&
        [...text].some((t) => filesBehind(fileName).has(t) && filesBehind(t).has(fileName))
      );
    };
  }

  /** Those of `changes.typed` that may give another type, which an edit of a body often doesn't. */
  private otherTypes(
    { text, typed, stated, isReshaped }: Changes,
    files: ReadonlyMap<string, ts.SourceFile>,
    checker: ts.TypeChecker
  ): ReadonlySet<string> {
    const now = new Map([...text].map((name) => [name, inferredTypes(files.get(name)!, checker)]));
    const other = [...typed].filter(
      (name) => stated.has(name) || this.inferred.get(name) !== now.get(name)
    );
    // The bodies elsewhere may give other types now. Who sees those also sees what changed.
    if (other.length > 0 || isReshaped) {
      for (const name of this.inferred.keys()) {
        const file = files.get(name);
        if (file) this.inferred.set(name, now.get(name) ?? inferredTypes(file, checker));
        else this.inferred.delete(name);
      }
    }
    for (const [name, types] of now) this.inferred.set(name, types);
    return new Set(other);
  }
}

function some(names: ReadonlySet<string>, within: ReadonlySet<string>): boolean {
  for (const name of names) if (within.has(name)) return true;
  return false;
}

/** What a round is compared by with the next. */
interface Emitted {
  readonly options: ts.CompilerOptions;
  readonly files: ReadonlyMap<string, ts.SourceFile>;
  readonly libraryTypes: string;
}

const emittedOf = (program: ts.Program): Emitted => ({
  options: program.getCompilerOptions(),
  files: new Map(program.getSourceFiles().map((f) => [f.fileName, f])),
  libraryTypes: libraryTypesOf(program),
});

/** The `@opaque` types of libraries, and what decides which modules their functions are imported from. */
const libraryTypesOf = (program: ts.Program): string => {
  const types: string[] = [];
  const libraries = new Map<string, unknown>();
  for (const { declarationFile, typeName } of getProgramTypeRewrites(program)) {
    if (!program.getSourceFile(declarationFile)?.isDeclarationFile) continue;
    types.push(`${declarationFile} ${typeName}`);
    const library = packageOf(program, declarationFile);
    if (library) libraries.set(library.root, library.json);
  }
  return JSON.stringify([types.sort(), ...[...libraries].sort()]);
};

function changesBetween(before: Emitted, now: Emitted): Changes {
  const text = new Set<string>();
  const declared = new Set<string>();
  const typed = new Set<string>();
  const stated = new Set<string>();
  for (const [name, file] of now.files) {
    const old = before.files.get(name);
    if (old === file) continue;
    text.add(name);
    if (!old || declaredText(old) !== declaredText(file)) declared.add(name);
    if (!old || typedText(old) !== typedText(file)) typed.add(name);
    if (!old || statedText(old) !== statedText(file)) stated.add(name);
  }
  const isGone = [...before.files.keys()].some((name) => !now.files.has(name));
  const isReshaped =
    isGone || before.options !== now.options || before.libraryTypes !== now.libraryTypes;
  return { text, declared, typed, stated, isReshaped };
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
  outsideBodies(file, (fn, body) => {
    if (fn.type !== undefined || !keep.inferred) {
      let from = body.pos;
      for (const s of body.statements) {
        if (!keep.blocks || !ts.isLabeledStatement(s)) continue;
        leaveOut(from, s.getStart(file));
        from = s.end;
      }
      leaveOut(from, body.end);
      return true;
    }
    return false;
  });
  // `typesugar watch` adds a newline to a file, or takes it away, when a file its
  // macros read has changed. That changes nothing for the files that import it.
  return (kept.join("\0") + file.text.slice(end)).trimEnd();
}

/** The types that come from bodies in `file`, as text: of each function that doesn't state what it returns. */
function inferredTypes(file: ts.SourceFile, checker: ts.TypeChecker): string {
  const types: string[] = [];
  outsideBodies(file, (fn, body) => {
    if (fn.type) return true;
    const signature = checker.getSignatureFromDeclaration(fn);
    // A constructor gives properties their types, and a type that a body declares has only a name.
    const isNamed = ts.isConstructorDeclaration(fn) || declaresType(body);
    const { NoTruncation, UseFullyQualifiedType } = ts.TypeFormatFlags;
    types.push(
      signature && !isNamed
        ? checker.signatureToString(signature, undefined, NoTruncation | UseFullyQualifiedType)
        : body.getText(file)
    );
    return true;
  });
  return types.join("\0");
}

function declaresType(node: ts.Node): boolean {
  const isType =
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isClassLike(node);
  return isType || (ts.forEachChild(node, declaresType) ?? false);
}

/** Call `at` for each function in `file` with a block for a body, in order; true leaves out what is in it. */
function outsideBodies(
  file: ts.SourceFile,
  at: (fn: ts.FunctionLikeDeclaration, body: ts.Block) => boolean
): void {
  // An explicit stack: a long chain of operators nests too deeply to recurse.
  const waiting: ts.Node[] = [file];
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    if (ts.isFunctionLike(node)) {
      const fn = node as ts.FunctionLikeDeclaration;
      if (fn.body && ts.isBlock(fn.body) && at(fn, fn.body)) continue;
    }
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    waiting.push(...children.reverse()); // in the order they are written
  }
}
