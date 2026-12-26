/**
 * The one attribute-macro dispatcher, shared by decorators (`@reflect class
 * A {}`) and JSDoc tags (`/** @reflect *\/ class A {}`).
 *
 * Each syntax turns what it found into {@link AttributeSource}s (the
 * decorator path in transformer.ts, the JSDoc path in macro-helpers.ts) and
 * then rebuilds its own node from the {@link AttributeExpansion}: a decorator
 * that expanded is removed, a JSDoc tag stays in the comment. Everything in
 * between happens here, once: `expandAfter` ordering, the `derive` and
 * per-macro opt-outs, `@derive` against the pristine declaration, the hygiene
 * scope around `expand`, expansion tracking, and failure handling. The two
 * paths used to do each of these differently (audit/ARCH-REVIEW-2026-11.md A1).
 */

import * as ts from "typescript";
import {
  globalResolutionScope,
  isInDeclaration,
  isInOptedOutScope,
  isMacroOptedOut,
  type AttributeMacro,
  type MacroContextImpl,
} from "@typesugar/core";
import { withDeriveMembers, type DeriveMember } from "@typesugar/macros";
import { createMacroErrorStatement } from "./transformer-utils.js";
import { expandDeriveDecorator, functionsFirst } from "./macro-helpers.js";
import { markDerived } from "./origin-tags.js";
import { reportRenamedMacro } from "./retired-names.js";

/** One attribute-macro use: a decorator, or a JSDoc tag. */
export interface AttributeSource {
  /** The macro's name (`derive`, `reflect`, ...), whatever an import calls it. */
  macroName: string;
  /** Is it typesugar's `@derive`? Another package can have a macro of that name. */
  isDerive: boolean;
  /** The macro it names, if there is one; a `@derive` has none. */
  macro?: AttributeMacro;
  args: ts.Expression[];
  /** The decorator `expand` receives: the real one, or one synthesized from the tag. */
  decorator: ts.Decorator;
  /** Where this source's diagnostics are reported (the decorator, or the tag). */
  reportAt: ts.Node;
  /**
   * Where its opt-outs are looked up: the decorator, or for a tag the
   * declaration, whose line carries a `// @ts-no-typesugar <feature>` comment
   * (a tag's own line is inside the comment block).
   */
  optOutAt: ts.Node;
  /** A real decorator's identifier, resolved through the checker; none for a tag. */
  identNode?: ts.Identifier;
  /**
   * A `@derive` written as documentation (`@derive Eq, then ...`): applied to
   * a type declaration, but never reported (TS9102) on anything else.
   */
  prose?: boolean;
}

/** What differs between the syntaxes: what a macro applies to, and what each records. */
export interface AttributeDispatchHooks {
  /**
   * The macro of the function's contract block (`requires:`). It runs last,
   * unless another has to come after it (`expandAfter`), or a source names it too.
   */
  block?: AttributeSource;
  /** Whether `macro` applies to `target` from this syntax; reports why not itself. */
  accepts?(source: AttributeSource, macro: AttributeMacro, target: ts.Node): boolean;
  /** A source that failed on an earlier visit of the same node: not retried. */
  isFailed?(source: AttributeSource): boolean;
  markFailed?(source: AttributeSource): void;
  /** Record an expansion (the language service's expansion view). */
  recordExpansion?(macroName: string, expanded: ts.Node): void;
}

export interface AttributeExpansion {
  /** The target after every expansion (the input target when none replaced it). */
  target: ts.Node;
  /** Statements to emit after the target: derive output, macro extras, error stubs. */
  extras: ts.Statement[];
  /** The extras a macro returned, which may contain macros of their own: visit them. */
  visitExtras: Set<ts.Statement>;
  /** Sources left as written: no macro, opted out, refused, failed, or no change. */
  unhandled: AttributeSource[];
  /** The sources that ran, and those that didn't have to: `@cfgAttr` removed the declaration. */
  expanded: AttributeSource[];
  /** Whether anything was expanded or reported as handled. */
  transformed: boolean;
  /** Whether the macro of the contract block ran, as `block` or as a source. */
  ranBlock: boolean;
}

const isTypeDeclaration = (
  node: ts.Node
): node is ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration =>
  ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node) || ts.isTypeAliasDeclaration(node);

/**
 * Expand `sources` on `target`, in `expandAfter` order. `declaration` is the
 * pristine declaration the sources are attached to: `@derive` always reads
 * it, never a target an earlier macro already rewrote, whose shape
 * extractTypeInfo's checker-backed lookups (getTypeAtLocation,
 * getPropertiesOfType) don't expect.
 */
export function expandAttributeSources(
  ctx: MacroContextImpl,
  verbose: boolean,
  declaration: ts.Node,
  target: ts.Node,
  sources: readonly AttributeSource[],
  hooks: AttributeDispatchHooks = {}
): AttributeExpansion {
  const { block } = hooks;
  const isNamed = !!block && sources.some((s) => s.macro === block.macro);
  const all = block && !isNamed ? [...sources, block] : sources;
  let current = target;
  const extras: ts.Statement[] = [];
  const visitExtras = new Set<ts.Statement>();
  const unhandled: AttributeSource[] = [];
  const expanded: AttributeSource[] = [];
  let transformed = false;
  // The instances derived for a type in a function.
  const members: DeriveMember[] = [];

  const sorted = sortSourcesByDependency(all, (s) => s.macro?.expandAfter);
  for (const [i, source] of sorted.entries()) {
    const { macroName, macro, args } = source;

    if (source.isDerive) {
      // @derive(Eq, Clone, ...) is handled here: no attribute macro named
      // "derive" exists to look up (PEP-032 deleted it); individual derives
      // are registered under globalRegistry.getDerive. `@deriving(...)` is its
      // retired name.
      if (
        isInOptedOutScope(ctx.sourceFile, source.optOutAt, globalResolutionScope, "derive") ||
        (source.prose && !isTypeDeclaration(declaration))
      ) {
        unhandled.push(source);
        continue;
      }
      if (macroName === "deriving") {
        reportRenamedMacro(ctx, source.reportAt, "deriving", "derive");
      }
      // In a `declare namespace` it would be code that is checked and never written.
      const isWritten = !isTypeDeclaration(declaration) || !isInDeclaration(declaration);
      const derives = isWritten
        ? expandDeriveDecorator(ctx, verbose, source.decorator, declaration, args, members)
        : undefined;
      if (derives) {
        markDerived(derives, declaration as ts.DeclarationStatement);
        extras.push(...derives);
        // Several @derive sources: functions before namespaces (TS2434).
        extras.splice(0, extras.length, ...functionsFirst(extras));
      }
      // Handled on a type even when it generated nothing (each failure is
      // reported): a decorator is then dropped, since `@derive` is not valid
      // TypeScript on an interface or type alias and would be an undefined
      // decorator on a class. On anything else expandDeriveDecorator reported
      // TS9102 and the source stays.
      if (derives || isTypeDeclaration(declaration)) {
        transformed = true;
        expanded.push(source);
      } else {
        unhandled.push(source);
      }
      continue;
    }

    if (
      !macro ||
      // Another macro replaced the function: its block is no longer the target's.
      (source === block && !ts.isFunctionLike(current)) ||
      isMacroOptedOut(ctx.sourceFile, source.optOutAt, macro) ||
      hooks.isFailed?.(source) ||
      (hooks.accepts && !hooks.accepts(source, macro, current))
    ) {
      unhandled.push(source);
      continue;
    }

    if (macro.renamedTo) reportRenamedMacro(ctx, source.reportAt, macro.name, macro.renamedTo);
    if (verbose) console.log(`[typesugar] Expanding attribute macro: @${macroName}`);
    try {
      const result = ctx.hygiene.withScope(() =>
        macro.expand(ctx, source.decorator, current as ts.Declaration, args)
      );
      if (result === undefined) {
        unhandled.push(source);
        continue;
      }
      // An empty array: handled, the target unchanged.
      if (Array.isArray(result) && result.length > 0) {
        current = result[0];
        for (const extra of result.slice(1).filter(ts.isStatement)) {
          extras.push(extra);
          visitExtras.add(extra);
        }
      } else if (!Array.isArray(result)) {
        current = result;
      }
      transformed = true;
      expanded.push(source);
      hooks.recordExpansion?.(macroName, current);
      // `@cfgAttr` removed the declaration, and what other macros add to it goes too.
      if (!Array.isArray(result) && ts.isEmptyStatement(result)) {
        extras.length = 0;
        members.length = 0;
        expanded.push(...sorted.slice(i + 1).filter((s) => s.isDerive || s.macro));
        break;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.reportError(source.reportAt, `@${macroName} macro expansion failed: ${message}`);
      if (verbose && error instanceof Error) {
        console.error(`[typesugar] @${macroName} expand threw: ${error.stack}`);
      }
      extras.push(
        createMacroErrorStatement(
          ctx.factory,
          `typesugar: attribute macro '${macroName}' failed: ${message}`
        )
      );
      hooks.markFailed?.(source);
      unhandled.push(source);
      transformed = true;
    }
  }

  if (members.length > 0 && isTypeDeclaration(declaration) && declaration.name) {
    const before = new Set<ts.Node>(ts.isClassLike(current) ? current.members : extras);
    const written = withDeriveMembers(current, declaration.name.text, members, extras);
    const { target: made } = written;
    const all = ts.isClassLike(made) ? made.members : written.extras;
    markDerived(
      all.filter((node) => !before.has(node)),
      declaration
    );
    current = made;
    extras.splice(0, extras.length, ...written.extras);
  }

  const ranBlock = !!block && !all.some((s) => s.macro === block.macro && unhandled.includes(s));
  return { target: current, extras, visitExtras, unhandled, expanded, transformed, ranBlock };
}

/**
 * `sources` in `expandAfter` order (a stable topological sort; the written
 * order when there is no dependency or there is a cycle).
 */
export function sortSourcesByDependency<S extends { macroName: string }>(
  sources: readonly S[],
  expandAfterOf: (source: S) => readonly string[] | undefined
): S[] {
  const deps = sources.map(expandAfterOf);
  if (!deps.some((d) => d && d.length > 0)) return [...sources];

  const nameToIndex = new Map<string, number>();
  sources.forEach((s, i) => s.macroName && nameToIndex.set(s.macroName, i));
  const n = sources.length;
  const inDegree = new Array<number>(n).fill(0);
  const adj: number[][] = Array.from({ length: n }, () => []);
  deps.forEach((list, i) => {
    for (const dep of list ?? []) {
      const depIdx = nameToIndex.get(dep);
      if (depIdx !== undefined) {
        adj[depIdx].push(i);
        inDegree[i]++;
      }
    }
  });

  const queue: number[] = [];
  for (let i = 0; i < n; i++) if (inDegree[i] === 0) queue.push(i);
  const sorted: S[] = [];
  while (queue.length > 0) {
    queue.sort((a, b) => a - b);
    const idx = queue.shift()!;
    sorted.push(sources[idx]);
    for (const next of adj[idx]) if (--inDegree[next] === 0) queue.push(next);
  }
  return sorted.length < n ? [...sources] : sorted;
}
