/**
 * The bindings of a file that its expansion rests on. An instance's methods are often inlined, so the
 * expansion of `p === q` need not name the `eqPoint` that it came from: only the macros know that the
 * file can't do without its import.
 *
 * The record is per `SourceFile`, as in `expected-errors.ts`.
 */

import type * as ts from "typescript";
import { sharedAcrossBuilds } from "./shared-state.js";

const usedBindings = sharedAcrossBuilds("usedBindings@1", () => {
  return new WeakMap<ts.SourceFile, Set<string>>();
});

/** A macro refers to `name`, as `file` binds it at its top level. */
export function noteUsedBinding(file: ts.SourceFile, name: string): void {
  const used = usedBindings.get(file) ?? new Set();
  usedBindings.set(file, used.add(name));
}

/** The top-level names of `file` that macros have referred to. */
export function usedBindingsIn(file: ts.SourceFile): ReadonlySet<string> {
  return usedBindings.get(file) ?? new Set();
}

/** `file` is about to be expanded again. */
export function forgetUsedBindings(file: ts.SourceFile): void {
  usedBindings.delete(file);
}
