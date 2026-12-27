/**
 * Which edits can bring an error of no file when the last program had none. Such an error (TS2318)
 * is about a global type that some syntax needs and the project's `lib` doesn't have. To give them,
 * 7 checks every file again.
 */

import * as ts from "typescript";
import { declaringFiles, forEachDescendant, getOrCreateWeak } from "@typesugar/core";

/**
 * What TypeScript's checker looks up among the globals with an error if it isn't there: its
 * `getGlobalType` and the like. The names that it does without aren't here. A test compares these
 * with TypeScript 6's source.
 */
export const GLOBAL_VALUES = ["Promise", "Symbol"];
export const GLOBAL_TYPES = [
  ...["Array", "Boolean", "CallableFunction", "Function", "IArguments", "NewableFunction"],
  ...["Number", "Object", "RegExp", "String", "TemplateStringsArray", "SymbolConstructor"],
  ...["Awaited", "Extract", "Omit", "Record"],
  ...["ImportAttributes", "ImportCallOptions", "ImportMeta"],
  ...["Promise", "PromiseConstructorLike", "PromiseLike"],
  ...["Generator", "Iterable", "IterableIterator", "Iterator", "IteratorObject"],
  ...["IteratorReturnResult", "IteratorYieldResult"],
  ...["AsyncGenerator", "AsyncIterable", "AsyncIterableIterator", "AsyncIterator"],
  ...["AsyncIteratorObject", "AsyncDisposable", "Disposable"],
  ...["ClassAccessorDecoratorContext", "ClassAccessorDecoratorResult"],
  ...["ClassAccessorDecoratorTarget", "ClassDecoratorContext", "ClassFieldDecoratorContext"],
  ...["ClassGetterDecoratorContext", "ClassMethodDecoratorContext", "ClassSetterDecoratorContext"],
  "TypedPropertyDescriptor",
];

/** Those that the standard library doesn't have in `program`. */
export function missingGlobals(program: ts.Program): readonly string[] {
  const checker = program.getTypeChecker() as ts.TypeChecker & {
    resolveName(
      name: string,
      at: ts.Node | undefined,
      meaning: ts.SymbolFlags,
      excludeGlobals: boolean
    ): ts.Symbol | undefined;
  };
  const missingAmong = (names: readonly string[], meaning: ts.SymbolFlags) =>
    names.filter((name) => {
      const symbol = checker.resolveName(name, undefined, meaning, false);
      return !symbol || !declaringFiles(symbol).some((f) => program.isSourceFileDefaultLibrary(f));
    });
  return [
    ...missingAmong(GLOBAL_TYPES, ts.SymbolFlags.Type),
    ...missingAmong(GLOBAL_VALUES, ts.SymbolFlags.Value),
  ];
}

/** Can one of `files` need one of the globals that are `missing`? */
export const needsOneOf = (missing: readonly string[], files: readonly ts.SourceFile[]): boolean =>
  missing.some((name) => {
    const isNeededIn = NEEDS.get(name);
    return !isNeededIn || files.some(isNeededIn);
  });

/** For what only the newest `lib` has: whether a file has the syntax that needs it. */
const NEEDS: ReadonlyMap<string, (file: ts.SourceFile) => boolean> = new Map([
  ["AsyncDisposable", hasUsing],
  ["Disposable", hasUsing],
]);

const filesWithUsing = new WeakMap<ts.SourceFile, boolean>();
function hasUsing(file: ts.SourceFile): boolean {
  return getOrCreateWeak(filesWithUsing, file, () => findsUsing(file));
}

function findsUsing(file: ts.SourceFile): boolean {
  if (!/\busing\b/.test(file.text)) return false;
  let isFound = false;
  forEachDescendant(file, (node) => {
    // `await using` has this flag too.
    isFound ||= ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Using) !== 0;
    return !isFound;
  });
  return isFound;
}
