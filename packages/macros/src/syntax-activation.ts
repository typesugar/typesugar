/**
 * Which typeclass syntax a file of the program activates, transformed yet or
 * not: read from the file's own imports and declarations the way the transform
 * pass reads them, and cached per program. For what must agree with the
 * rewrites outside the file being transformed (the diagnostic filter, the
 * check on bodies that are copied).
 */

import type * as ts from "typescript";
import { ResolutionScopeTracker, scanImportsForScope, TypeclassRefSet } from "@typesugar/core";
import { getMethodCandidates, type MethodCandidate } from "./typeclass-index.js";

/** Per-program method-syntax activation, computed the way the transform pass does. */
const methodActivationCache = new WeakMap<ts.Program, Map<string, TypeclassRefSet>>();

export function activatedMethodTypeclasses(
  program: ts.Program,
  sourceFile: ts.SourceFile
): TypeclassRefSet {
  let perFile = methodActivationCache.get(program);
  if (!perFile) {
    perFile = new Map();
    methodActivationCache.set(program, perFile);
  }
  const cached = perFile.get(sourceFile.fileName);
  if (cached) return cached;
  // A private tracker, as activatedOperatorTypeclasses uses.
  const tracker = new ResolutionScopeTracker();
  scanImportsForScope(sourceFile, tracker, program);
  const result = new TypeclassRefSet([
    ...tracker.getActivatedMethodSyntax(sourceFile.fileName),
    ...tracker.getDefinedTypeclasses(sourceFile.fileName),
  ]);
  perFile.set(sourceFile.fileName, result);
  return result;
}

/** The typeclasses that declare `method` and whose method syntax the file has activated. */
export function activatedCandidates(
  { program, sourceFile }: { readonly program: ts.Program; readonly sourceFile: ts.SourceFile },
  method: string
): MethodCandidate[] {
  return getMethodCandidates(program, activatedMethodTypeclasses(program, sourceFile), method);
}

/** Per-program operator-syntax activation, computed the way the transform pass does. */
const operatorActivationCache = new WeakMap<
  ts.Program,
  Map<string, { activated: TypeclassRefSet; tracker: ResolutionScopeTracker }>
>();

export function operatorActivation(
  program: ts.Program,
  sourceFile: ts.SourceFile
): { activated: TypeclassRefSet; tracker: ResolutionScopeTracker } {
  let perFile = operatorActivationCache.get(program);
  if (!perFile) {
    perFile = new Map();
    operatorActivationCache.set(program, perFile);
  }
  const cached = perFile.get(sourceFile.fileName);
  if (cached) return cached;
  // A private tracker: same scan as transform.ts's scanImportsForScope call,
  // without depending on whether (or for which program) a transform ran.
  const tracker = new ResolutionScopeTracker();
  scanImportsForScope(sourceFile, tracker, program);
  const activated = new TypeclassRefSet([
    ...tracker.getActivatedOperatorSyntax(sourceFile.fileName),
    ...tracker.getDefinedTypeclasses(sourceFile.fileName),
  ]);
  const result = { activated, tracker };
  perFile.set(sourceFile.fileName, result);
  return result;
}

/**
 * The typeclasses whose operator syntax is active in `sourceFile`, computed
 * the way the transform pass does (activation imports and typeclasses the
 * file defines), for any file of the program, transformed yet or not.
 */
export function activatedOperatorTypeclasses(
  program: ts.Program,
  sourceFile: ts.SourceFile
): TypeclassRefSet {
  return operatorActivation(program, sourceFile).activated;
}
