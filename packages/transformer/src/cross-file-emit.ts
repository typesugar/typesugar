/**
 * Emitting a file again when a fact from another file may no longer hold
 * (PEP-069 Wave 4), for a builder program (`typesugar watch`).
 *
 * The builder emits a file whose own text changed, or that sees another shape of
 * something it imports. An `ensures:` block is no part of a function's shape, so
 * a caller whose check went because of one would keep its old output. This
 * remembers what each such file was expanded from, and has it emitted again when
 * any of that has changed: the function's file, or one that file imports.
 */

import * as ts from "typescript";
import { crossFileFactsUsedIn } from "@typesugar/core";

type EmitFile = (target?: ts.SourceFile) => ts.EmitResult;

export class CrossFileEmitter {
  /**
   * For each file last expanded with facts from others, everything it imports,
   * directly or not. The builder's host keeps the `SourceFile` of an unchanged
   * file, so these are compared as objects.
   */
  private readonly madeFrom = new Map<string, ReadonlySet<ts.SourceFile>>();
  private readonly emitted = new Set<string>();
  private hasEmitted = false;

  /** A `before` transformer that notes which files are emitted. */
  readonly note: ts.TransformerFactory<ts.SourceFile> = () => (file) => {
    this.emitted.add(file.fileName);
    return file;
  };

  /**
   * Emit what the builder would, then every file whose facts may be out of date.
   * @param emit - emits one file, or without a target all that the builder would
   * @param mayBeRestored - the first emit continues an earlier process's
   *   (`.tsbuildinfo`), which left no record of the facts it used: emit all files
   * @param alsoStale - files that are out of date for another reason (module-graph.ts)
   */
  emit(
    builder: ts.BuilderProgram,
    emit: EmitFile,
    mayBeRestored: boolean,
    alsoStale: ReadonlySet<string> = new Set()
  ): ts.EmitResult {
    this.emitted.clear();
    const first = emit();
    // `noEmit`, or an error under `noEmitOnError`: the old output stands, and is
    // compared again next time.
    if (first.emitSkipped) return first;
    const program = builder.getProgram();
    const results = [first];
    for (const file of program.getSourceFiles()) {
      if (file.isDeclarationFile || program.isSourceFileFromExternalLibrary(file)) continue;
      if (!this.emitted.has(file.fileName)) {
        const isUnknown = mayBeRestored && !this.hasEmitted;
        const isStale = alsoStale.has(file.fileName) || this.isStale(builder, file);
        if (!isUnknown && !isStale) continue;
        results.push(emit(file));
      }
      if (!this.emitted.has(file.fileName)) continue; // a JSON file has no expansion
      if (crossFileFactsUsedIn(program, file)) {
        this.madeFrom.set(file.fileName, filesOf(builder, file));
      } else {
        this.madeFrom.delete(file.fileName);
      }
    }
    this.hasEmitted = true;
    return {
      emitSkipped: results.some((r) => r.emitSkipped),
      diagnostics: results.flatMap((r) => r.diagnostics),
      emittedFiles: results.flatMap((r) => r.emittedFiles ?? []),
    };
  }

  private isStale(builder: ts.BuilderProgram, file: ts.SourceFile): boolean {
    const before = this.madeFrom.get(file.fileName);
    if (!before) return false;
    const now = filesOf(builder, file);
    return now.size !== before.size || [...now].some((f) => !before.has(f));
  }
}

function filesOf(builder: ts.BuilderProgram, file: ts.SourceFile): ReadonlySet<ts.SourceFile> {
  const program = builder.getProgram();
  return new Set(
    builder.getAllDependencies(file).flatMap((name) => program.getSourceFile(name) ?? [])
  );
}
