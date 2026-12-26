/**
 * Instance Scanner — Scala 3-style typeclass instance discovery.
 *
 * Scans a module's exports for typeclass instances by detecting:
 * 1. `@impl` JSDoc tags on constants and functions. A bare one reads the type
 *    beside it, a long one, `@impl TC<Type>`, names the instance
 * 2. Type annotations `TC<Type>` without a tag. Nothing uses these by itself
 *    ({@link isAutomatic}): messages name them
 * 3. `derived<TC<Type>>()` initializers (a derived instance, declared once)
 * 4. `@derive(TC)` companions (`Type.TC`) of an exported type: from the
 *    type's `@derive` annotation, or, in a `.d.ts`, from the `@impl` tag the
 *    derive puts on each companion member
 *
 * This enables @derive and summon to resolve instances by searching imports
 * rather than relying on a central registry — any package can provide
 * instances that are discovered automatically if imported.
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import {
  parseTypeInstantiation,
  splitTopLevelTypeArgs,
  getOrCreateWeak,
  deriveMacroAt,
  isJSDocTagAtLineStart,
  deriveNamesOf,
  isInDeclaration,
  isSyntheticNode,
  recordUndo,
} from "@typesugar/core";
import { hasGenericDerivation } from "./auto-derive.js";
import { isDeriveOff } from "./derive-opt-out.js";
import { readGenericInstance, type GenericInstance } from "./generic-instance.js";
import {
  unresolvedTagMessage,
  instanceTypeclassRef,
  isSameTypeclass,
  resolveTypeclassNameAt,
  typeclassRefFromTypeName,
  type TypeclassRef,
} from "./typeclass-identity.js";
import { supposed } from "./supposed.js";
import { isNamedInTag } from "./tag-agreement.js";
import { typeclassArguments, typeParameterUses } from "./type-arguments.js";
import { isTypeclassDeclared } from "./typeclass-index.js";

/**
 * Result of scanning a module export for typeclass instance information.
 */
export interface ScannedInstance {
  /** Typeclass name, e.g. "Ord": what messages call it. */
  typeclassName: string;
  /**
   * The typeclass's declaration, resolved through the checker from the
   * instance's annotation, `derived<TC<T>>()` call, `@impl TC<T>` tag (`TC`
   * resolved in scope at the declaration) or `@derive` annotation
   * ({@link followTypeclassSymbol}). Instances are matched by it
   * (`isSameTypeclass`), so a same-named typeclass of another module is not
   * this one. Undefined when the checker resolves no type there: then
   * `typeclassModule` names it, or the instance came from an annotation the
   * checker failed on (reported).
   */
  typeclass?: ts.Symbol;
  /**
   * For an instance whose typeclass is imported from a module the host
   * can't resolve (the playground): the package the import names, so the
   * instance is matched by `(module, name)`, never by the name alone.
   */
  typeclassModule?: string;
  /** The type this instance is for, e.g. "number" — display/diagnostic string */
  forTypeString: string;
  /**
   * The resolved ts.Type for the instance's type parameter, if available. For
   * a {@link generic} one, its head: `Set<A>`, with the function's own `A`.
   */
  forType?: ts.Type;
  /**
   * What the annotation says, where the tag names a type constructor: `OptionF`
   * for `@impl Functor<Option>` on a `Functor<OptionF>`. They name one instance.
   */
  writtenType?: ts.Type;
  /** A function that makes the instance from others: `eqSet`. */
  generic?: GenericInstance;
  /**
   * The arguments an `@impl TC<A, B>` tag names, one by one: `forType` has
   * only a tag's single argument. Undefined for one that is more than a name
   * or a literal.
   */
  tagArguments?: readonly (ts.Type | undefined)[];
  // remove-in 0.7.0: this, with TS9054
  /** What 0.5 read of a long tag, if that is another type, or none. */
  before?: ScannedInstance;
  /** For a long tag that says more than a name, without an annotation: see {@link wholeInstance}. */
  readMembers?(): MemberTypes | undefined;
  /** Export name of the instance variable */
  exportName: string;
  /** Resolved file path of the source module */
  sourceModule: string;
  /**
   * How this instance was detected: an `@impl` JSDoc tag, bare or long
   * (survives declaration emit), a `derived<TC<T>>()` call (source only: the
   * `.d.ts` shows a tagged `TC<T>` annotation), a `TC<T>` annotation without
   * a tag, or a `@derive` companion.
   */
  detectedVia: "impl-tag" | "type-annotation" | "derived" | "derived-call";
  /** Do-notation emission metadata from a `@do-methods` JSDoc tag, if present */
  doMeta?: DoNotationMeta;
  /**
   * The declaration this instance comes from, after following re-exports:
   * the variable declaration of a value, or the type's declaration for a
   * `@derive` companion. Two scan hits with the same origin (and typeclass)
   * are one instance reached through two bindings (`import { Vec }` and
   * `import { Vec as V2 }` from two re-exporting modules), compared by node
   * identity, not by the names they were reached by.
   */
  origin?: ts.Node;
}

/** What the checker says of the names that modules export: see {@link InstanceScanner}'s `reexports`. */
interface Reexports {
  /** What each alias stands for. */
  readonly targets: WeakMap<ts.Symbol, ts.Symbol>;
  /** What the modules that re-exports name export, by name. */
  readonly exportsByName: WeakMap<ts.Symbol, ReadonlyMap<string, ts.Symbol>>;
  readonly modulesNamed: WeakMap<ts.Node, ts.Symbol>;
}

type MemberTypes = Pick<ScannedInstance, "forType" | "tagArguments">;

const wholeInstances = new WeakMap<ScannedInstance, ScannedInstance>();

/**
 * `inst` with the types that only the members of its value give. The checker
 * works those out, and a module can have many instances: so not at the scan,
 * but for those of the typeclass that is asked for.
 */
export function wholeInstance(inst: ScannedInstance): ScannedInstance {
  if (!inst.readMembers) return inst;
  let whole = wholeInstances.get(inst);
  if (!whole) {
    const types = inst.readMembers();
    whole = types ? { ...inst, ...types, before: inst } : inst;
    wholeInstances.set(inst, whole);
  }
  return whole;
}

/** Is `type` a generic type without its arguments, which a tag's `Functor<Option>` names? With a default for each, it is a type. */
function isTypeConstructor(checker: ts.TypeChecker, type: ts.Type): boolean {
  const symbol = type.aliasSymbol ?? type.symbol;
  const hasParameters = (d: ts.Declaration): boolean =>
    (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d) || ts.isTypeAliasDeclaration(d)) &&
    !!d.typeParameters?.some((p) => !p.default);
  return (
    !!symbol?.declarations?.some(hasParameters) && checker.getDeclaredTypeOfSymbol(symbol) === type
  );
}

/**
 * May typesugar use this value by itself? Only with an `@impl` tag, or when a
 * derive makes it. An annotation alone doesn't make an instance (PEP-073).
 */
export function isAutomatic({ detectedVia }: Pick<ScannedInstance, "detectedVia">): boolean {
  return detectedVia !== "type-annotation";
}

/** What a JSDoc tag of a declaration is on: the statement, for a constant. */
const taggedNode = (target: ts.Node): ts.Node =>
  (ts.isVariableDeclaration(target) && target.parent?.parent) || target;

/** Whether a declaration has an `@impl` tag, or would have with what is {@link supposed}. */
export function hasImplTag(target: ts.Node): boolean {
  const { on, isThere } = supposed()?.tag ?? {};
  return on && taggedNode(on) === taggedNode(target) ? !!isThere : !!implTagOf(target);
}

/** The `@impl` tag of a declaration: on the statement, for a constant. */
export function implTagOf(target: ts.Node): ts.JSDocTag | undefined {
  const statement = taggedNode(target);
  return (
    statement &&
    ts.getJSDocTags(statement).find((t) => t.tagName.text === "impl" && isJSDocTagAtLineStart(t))
  );
}

/** Does the `@impl` tag of a declaration say of which typeclass and type it is? */
export function hasLongTag(target: ts.Node): boolean {
  return !!ts.getTextOfJSDocComment(implTagOf(target)?.comment)?.trim();
}

/**
 * Do-notation emission metadata, declared per instance via a `@do-methods`
 * JSDoc tag next to `@impl` (PEP-052 Wave 3). Replaces the old
 * hardcoded Promise/Effect special cases in the comprehension macros:
 *
 * ```
 * // @impl FlatMap<Promise>
 * // @do-methods bind=then map=then orElse=catch
 *
 * // @impl FlatMap<Effect>
 * // @do-methods bind=flatMap map=map orElse=catchAll style=static receiver=Effect
 * ```
 * (shown as line comments so this doc's own JSDoc is not parsed as tags)
 *
 * Absent tag ⇒ the defaults ({@link DEFAULT_DO_METHODS}): receiver-method
 * calls `.flatMap(...)` / `.map(...)`, which cover Array/Iterable/Option and
 * ordinary user monads.
 */
export interface DoNotationMeta {
  /** Method emitted for a monadic bind step (`x << e`). Default "flatMap". */
  bind: string;
  /** Method emitted for the final mapping step. Default "map". */
  map: string;
  /** Method for error recovery, when the comprehension form uses one. */
  orElse?: string;
  /**
   * Static combinator that joins independent effects for `par:` (e.g. "all"
   * for `Promise.all` / `Effect.all`). Called on {@link receiver}, so setting
   * it requires `receiver=` even for method-style instances (Promise binds
   * via `.then` but joins via static `Promise.all`). When absent, `par:`
   * falls back to a registered AST builder or the generic applicative chain.
   */
  all?: string;
  /**
   * "method" (default): emit receiver calls `fa.bind(f)`.
   * "static": emit `Receiver.bind(fa, f)` — requires {@link receiver}.
   */
  style: "method" | "static";
  /** Static-call receiver identifier (e.g. "Effect") when style is "static". */
  receiver?: string;
  /**
   * Entries the parser did not recognize (unknown keys, malformed pairs,
   * invalid `style=` values). Never affects emission — carried so the
   * consuming macro can WARN at the use site instead of silently defaulting
   * a typo like `style=statik` to method-style emission.
   */
  unrecognized?: string[];
}

/** Defaults applied when an instance carries no `@do-methods` tag. */
export const DEFAULT_DO_METHODS: DoNotationMeta = {
  bind: "flatMap",
  map: "map",
  style: "method",
};

/**
 * Parse a `@do-methods` JSDoc tag's whitespace-separated `key=value` pairs.
 * Unknown keys are ignored (forward-compatible). Returns undefined when the
 * node carries no such tag.
 */
export function parseDoMethodsTag(node: ts.Node): DoNotationMeta | undefined {
  for (const tag of ts.getJSDocTags(node)) {
    if (tag.tagName.text !== "do-methods") continue;
    const comment =
      typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
    if (!comment) return { ...DEFAULT_DO_METHODS };
    const meta: DoNotationMeta = { ...DEFAULT_DO_METHODS };
    const unrecognized: string[] = [];
    for (const pair of comment.trim().split(/\s+/)) {
      const eq = pair.indexOf("=");
      if (eq <= 0) {
        unrecognized.push(pair);
        continue;
      }
      const key = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (!value) {
        unrecognized.push(pair);
        continue;
      }
      switch (key) {
        case "bind":
          meta.bind = value;
          break;
        case "map":
          meta.map = value;
          break;
        case "orElse":
          meta.orElse = value;
          break;
        case "all":
          meta.all = value;
          break;
        case "style":
          if (value === "method" || value === "static") meta.style = value;
          else unrecognized.push(pair);
          break;
        case "receiver":
          meta.receiver = value;
          break;
        default:
          unrecognized.push(pair);
      }
    }
    if (unrecognized.length > 0) meta.unrecognized = unrecognized;
    return meta;
  }
  return undefined;
}

/**
 * Scans module exports for typeclass instances.
 *
 * Results are cached **per `ts.Program`** (and per resolved module path within a
 * program). Keying by program is essential for correctness, not just perf:
 *   - watch/LSP rebuilds produce a fresh `ts.Program`, so the cache invalidates
 *     automatically when source changes (no stale instances);
 *   - cached `ScannedInstance.forType` holds `ts.Type` objects owned by a specific
 *     program's checker. Partitioning by program guarantees those types are only
 *     ever compared against types from the *same* program — mixing checkers is
 *     unsupported by the TS API and can throw.
 *
 * A program-less fallback partition exists for unit tests that build their own
 * one-off programs; `clearCache()` clears only that fallback.
 */
/**
 * Told when the checker throws on a node during a scan and the scan skips
 * or degrades what it was reading (`what`, e.g. "the exports of a module").
 * The resolver turns it into a warning (CLAUDE.md: a caught checker failure
 * that degrades must leave a visible trace). The node may be in another file.
 */
export type ScannerCheckerFailure = (
  node: ts.Node,
  error: unknown,
  what: string,
  /**
   * `"unresolved"`: not a checker failure, but a tag naming a typeclass that
   * is not a type in scope at the declaration; `error` says which.
   */
  kind?: "checker" | "unresolved"
) => void;

export class InstanceScanner {
  /** The current scan's failure callback (set for the duration of a public scan). */
  private failureSink: ScannerCheckerFailure | undefined;
  /**
   * Reported (node, what) pairs: each failure is reported once by checker, so once in a program,
   * which a scan isn't always given. The next one can have the same node, and its instance is
   * still skipped.
   */
  private reportedFailures = new WeakMap<ts.TypeChecker, WeakMap<ts.Node, Set<string>>>();

  /** The current scan's program: `import("mod").TC` tags resolve through it. */
  private scanProgram: ts.Program | undefined;
  /** The current scan's checker, which every scan is given. */
  private scanChecker: ts.TypeChecker | undefined;

  private checkerFailed = (
    node: ts.Node,
    error: unknown,
    what: string,
    kind: "checker" | "unresolved" = "checker"
  ): void => {
    const byNode = getOrCreateWeak(
      this.reportedFailures,
      this.scanChecker!,
      () => new WeakMap<ts.Node, Set<string>>()
    );
    const seen = getOrCreateWeak(byNode, node, () => new Set<string>());
    if (seen.has(what)) return;
    seen.add(what);
    if (this.failureSink) {
      this.failureSink(node, error, what, kind);
    } else {
      // No caller to report to: still visible (never swallowed).
      console.warn(
        `[typesugar] instance scan skipped ${what} in ${node.getSourceFile?.()?.fileName ?? "?"}: ` +
          (kind === "unresolved" ? `${error}` : `the type checker failed (${error}).`)
      );
    }
  };

  private withFailureSink<T>(
    checker: ts.TypeChecker,
    sink: ScannerCheckerFailure | undefined,
    program: ts.Program | undefined,
    run: () => T
  ): T {
    const { failureSink, scanProgram, scanChecker } = this;
    this.scanChecker = checker;
    if (sink) this.failureSink = sink;
    if (program) this.scanProgram = program;
    try {
      return run();
    } finally {
      this.failureSink = failureSink;
      this.scanProgram = scanProgram;
      this.scanChecker = scanChecker;
    }
  }

  private cacheByProgram = new WeakMap<ts.Program, Map<string, ScannedInstance[]>>();
  private fallbackCache = new Map<string, ScannedInstance[]>();

  private cacheFor(program?: ts.Program): Map<string, ScannedInstance[]> {
    if (!program) return this.fallbackCache;
    return getOrCreateWeak(this.cacheByProgram, program, () => new Map());
  }

  // ---------------------------------------------------------------------------
  // Synthesized instances (e.g. @derive companions) — PEP-052 same-pass fix
  // ---------------------------------------------------------------------------
  //
  // `scanLocalFile`/`scanModule` read `sourceFile.statements` — the pristine,
  // pre-transform parse tree — and cache the result. A `@derive(Eq)` companion
  // is synthesized by the SAME transform pass and spliced only into the
  // transformer's *output* tree, never into `sourceFile.statements`, so the
  // scan-based path can never see it. Kept as a SEPARATE, un-cached side-table
  // (not merged into `scanLocalFile`'s cached result) because that cache is
  // populated lazily on first query — if a second `@derive`'d class further
  // down the same file registered AFTER the first query already cached a
  // snapshot, a merge-on-scan approach would silently miss it. Querying this
  // table fresh on every resolve call avoids that staleness at negligible cost
  // (a small array lookup, no re-scanning).

  private synthesizedByProgram = new WeakMap<ts.Program, Map<string, ScannedInstance[]>>();

  private synthesizedFor(program: ts.Program): Map<string, ScannedInstance[]> {
    return getOrCreateWeak(this.synthesizedByProgram, program, () => new Map());
  }

  /**
   * Record an instance synthesized during the current transform pass (e.g. a
   * `@derive(Eq)` companion), so same-file operator/method-sugar resolution
   * for a LATER use site can find it. Must be called at the point the
   * companion is generated — before any use site in the same file is visited
   * (true for the common case: a class cannot be referenced before its own
   * declaration in the same scope).
   */
  registerSynthesized(program: ts.Program, fileName: string, instance: ScannedInstance): void {
    const cache = this.synthesizedFor(program);
    const before = cache.get(fileName) ?? [];
    cache.set(fileName, [...before, instance]);
    recordUndo(() => cache.set(fileName, before));
  }

  /** Instances registered via {@link registerSynthesized} for this file. */
  getSynthesized(program: ts.Program, fileName: string): readonly ScannedInstance[] {
    return this.synthesizedFor(program).get(fileName) ?? [];
  }

  /**
   * Scan a module's exports for typeclass instances.
   *
   * @param typeChecker - The TypeScript type checker
   * @param moduleSymbol - The module's symbol (from typeChecker.getSymbolAtLocation on the module)
   * @param resolvedPath - Resolved file path of the module (used as cache key)
   * @param program - The owning program (cache partition key — pass it in production)
   * @returns Array of discovered instances
   */
  scanModule(
    typeChecker: ts.TypeChecker,
    moduleSymbol: ts.Symbol,
    resolvedPath: string,
    program?: ts.Program,
    onCheckerFailure?: ScannerCheckerFailure
  ): ScannedInstance[] {
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () =>
      this.asSupposed(
        typeChecker,
        this.scanModuleImpl(typeChecker, moduleSymbol, resolvedPath, program)
      )
    );
  }

  private scanModuleImpl(
    typeChecker: ts.TypeChecker,
    moduleSymbol: ts.Symbol,
    resolvedPath: string,
    program?: ts.Program
  ): ScannedInstance[] {
    const cache = this.cacheFor(program);
    const cached = cache.get(resolvedPath);
    if (cached) return cached;

    const results: ScannedInstance[] = [];

    let exports: ts.Symbol[];
    try {
      exports = typeChecker.getExportsOfModule(moduleSymbol);
    } catch (error) {
      const decl = moduleSymbol?.declarations?.[0];
      if (decl) this.checkerFailed(decl, error, "the exports of this module");
      else console.warn(`[typesugar] instance scan skipped ${resolvedPath}: ${error}`);
      cache.set(resolvedPath, []);
      return [];
    }

    for (const sym of exports) {
      const instances = this.scanExport(typeChecker, sym, resolvedPath);
      results.push(...instances);
    }

    cache.set(resolvedPath, results);
    return results;
  }

  /**
   * The instances a module exports inside namespace re-exports
   * (`export * as TC from "./typeclasses"`, which may itself re-export
   * `export * as ShowOps from "./show"` → `TC.ShowOps.showNumber`), each
   * reachable by that path from an import of the module. Nested up to three
   * namespaces deep; a module reached twice is scanned once. Kept apart from
   * {@link scanModule} (which every import scan uses): a package's namespaces
   * can hold another typeclass family's same-named instances, so this is only
   * for the typeclass's home package (`resolveFromTypeclassHome`). Namespaces
   * are followed by symbol (each alias's target module), not by name. A
   * checker failure propagates: the caller, which has a MacroContext, reports
   * it (CLAUDE.md caught-failure rule).
   */
  scanNamespaceReexports(
    typeChecker: ts.TypeChecker,
    moduleSymbol: ts.Symbol,
    resolvedPath: string,
    program?: ts.Program,
    onCheckerFailure?: ScannerCheckerFailure
  ): ScannedInstance[] {
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () =>
      this.asSupposed(
        typeChecker,
        this.scanNamespaceReexportsImpl(typeChecker, moduleSymbol, resolvedPath, program)
      )
    );
  }

  private scanNamespaceReexportsImpl(
    typeChecker: ts.TypeChecker,
    moduleSymbol: ts.Symbol,
    resolvedPath: string,
    program?: ts.Program
  ): ScannedInstance[] {
    const cache = this.cacheFor(program);
    const cacheKey = resolvedPath + "::namespaces";
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const results: ScannedInstance[] = [];
    const visited = new Set<ts.Symbol>([moduleSymbol]);
    const walk = (mod: ts.Symbol, prefix: string, depth: number): void => {
      for (const sym of typeChecker.getExportsOfModule(mod)) {
        if (!(sym.flags & ts.SymbolFlags.Alias)) continue;
        const specifier = exportSpecifierOf(this.reexported(typeChecker, sym));
        if (specifier && exportedOfItsFile(specifier)) continue;
        const target = this.targetOf(typeChecker, sym);
        // `export * as Ns from "..."`: the alias's target is a module (its
        // declaration is the source file), not a value or a type.
        if (!(target.flags & ts.SymbolFlags.ValueModule)) continue;
        if (!target.declarations?.some(ts.isSourceFile) || visited.has(target)) continue;
        visited.add(target);
        const path = `${prefix}${sym.getName()}.`;
        for (const member of typeChecker.getExportsOfModule(target)) {
          results.push(
            ...this.scanExport(typeChecker, member, resolvedPath, `${path}${member.getName()}`)
          );
        }
        if (depth < 3) walk(target, path, depth + 1);
      }
    };
    walk(moduleSymbol, "", 1);
    cache.set(cacheKey, results);
    return results;
  }

  /**
   * Clear the program-less fallback cache (used by unit tests). Per-program caches
   * are invalidated automatically when their program is collected.
   */
  clearCache(): void {
    this.fallbackCache.clear();
  }

  /**
   * The typeclass instances one value declaration declares (an `@impl` tag, a
   * `TC<T>` annotation or `derived<TC<T>>()`), read the
   * same way a module scan reads it. Empty when the declaration is not an
   * instance. Used by extension-method resolution to recognise an imported
   * value as an instance and learn the type it is for.
   */
  scanValueDeclaration(
    typeChecker: ts.TypeChecker,
    decl: ts.Node,
    onCheckerFailure?: ScannerCheckerFailure,
    program?: ts.Program
  ): ScannedInstance[] {
    const name = ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) ? decl.name.text : "";
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () =>
      this.scanDeclaration(typeChecker, decl, name, decl.getSourceFile().fileName)
    );
  }

  /**
   * The companions of the type `symbol` (`Money.Eq`), read from its
   * declarations, for a file that hasn't imported it. Not cached.
   */
  scanCompanions(
    typeChecker: ts.TypeChecker,
    symbol: ts.Symbol,
    resolvedPath: string,
    program: ts.Program,
    onCheckerFailure?: ScannerCheckerFailure
  ): ScannedInstance[] {
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () =>
      this.scanExport(typeChecker, symbol, resolvedPath)
    );
  }

  /**
   * The generic instance that the function `decl` declares, or would with a tag:
   * for a message that says it has none. No other scan reads a function without one.
   */
  scanFunction(
    typeChecker: ts.TypeChecker,
    decl: ts.FunctionDeclaration,
    exportName: string,
    program: ts.Program,
    onCheckerFailure?: ScannerCheckerFailure
  ): ScannedInstance[] {
    const { fileName } = decl.getSourceFile();
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () =>
      this.readFunction(typeChecker, decl, exportName, fileName)
    );
  }

  /**
   * By checker, as these are its answers: a program made from the last one keeps the nodes and
   * symbols of a file that didn't change, and those can lead to another declaration then.
   */
  private reexports = new WeakMap<ts.TypeChecker, Reexports>();

  private reexportsOf(checker: ts.TypeChecker): Reexports {
    return getOrCreateWeak(this.reexports, checker, () => ({
      targets: new WeakMap(),
      exportsByName: new WeakMap(),
      modulesNamed: new WeakMap(),
    }));
  }

  private targetOf(checker: ts.TypeChecker, alias: ts.Symbol): ts.Symbol {
    const end = this.reexported(checker, alias);
    if (!(end.flags & ts.SymbolFlags.Alias)) return end;
    const { targets } = this.reexportsOf(checker);
    return getOrCreateWeak(targets, end, () => checker.getAliasedSymbol(end));
  }

  /**
   * What `alias` stands for, as far as `export { … } from "…"` says: something
   * that a module declares, or another alias. It is read from the exports of the
   * modules named, so a package that exports hundreds of names takes a question
   * to the checker for each module, not for each name.
   */
  private reexported(checker: ts.TypeChecker, alias: ts.Symbol): ts.Symbol {
    const { exportsByName, modulesNamed } = this.reexportsOf(checker);
    const seen = new Set<ts.Symbol>();
    let end = alias;
    while (end.flags & ts.SymbolFlags.Alias) {
      const specifier = exportSpecifierOf(end);
      const from = specifier?.parent.parent.moduleSpecifier;
      if (!specifier || !from) return end;
      if (seen.has(end)) return alias; // They go round: the checker says what that is.
      seen.add(end);
      const module = modulesNamed.get(from) ?? checker.getSymbolAtLocation(from);
      if (!module) return end;
      modulesNamed.set(from, module);
      const named = getOrCreateWeak(
        exportsByName,
        module,
        () => new Map(checker.getExportsOfModule(module).map((e) => [e.name, e]))
      ).get(nameExported(specifier));
      if (!named) return end;
      end = named;
    }
    return end;
  }

  /**
   * Scan a single exported symbol for instance annotations.
   * Follows re-exports to find the original declaration with JSDoc tags.
   */
  private scanExport(
    typeChecker: ts.TypeChecker,
    sym: ts.Symbol,
    resolvedPath: string,
    exportName: string = sym.getName()
  ): ScannedInstance[] {
    const results: ScannedInstance[] = [];

    // Follow aliased symbols (re-exports) to their original declarations
    let resolvedSym = sym;
    let declarations: readonly ts.Declaration[] | undefined;
    if (resolvedSym.flags & ts.SymbolFlags.Alias) {
      try {
        const specifier = exportSpecifierOf(this.reexported(typeChecker, sym));
        declarations = specifier && exportedOfItsFile(specifier);
        // A type or a namespace can have more declarations, in other files.
        if (!declarations?.every(isFunctionOrVariable)) declarations = undefined;
        if (!declarations) resolvedSym = this.targetOf(typeChecker, sym);
      } catch (error) {
        // Can't resolve alias — use original symbol
        const decl = sym.declarations?.[0];
        if (decl)
          this.checkerFailed(decl, error, `the re-export '${exportName}' (read as declared)`);
      }
    }

    declarations ??= resolvedSym.getDeclarations();
    if (!declarations || declarations.length === 0) return results;

    for (const decl of declarations) {
      if (ts.isModuleDeclaration(decl)) {
        results.push(...this.scanNamespaceMembers(typeChecker, decl, exportName, resolvedPath));
      } else if (
        ts.isInterfaceDeclaration(decl) ||
        ts.isClassDeclaration(decl) ||
        ts.isTypeAliasDeclaration(decl)
      ) {
        const typeName = exportedCompanionOwner(sym, decl, exportName);
        if (typeName === undefined) continue;
        results.push(
          ...deriveCompanionInstances(
            typeChecker,
            resolvedSym,
            decl,
            typeName,
            resolvedPath,
            this.scanProgram,
            this.checkerFailed
          )
        );
      } else {
        results.push(...this.scanDeclaration(typeChecker, decl, exportName, resolvedPath));
      }
    }

    // A derive companion is found twice in a `.d.ts`: from the type's
    // `@derive` tag and from the companion member's own `@impl` tag.
    const seen = new Set<string>();
    return results.filter((r) => {
      const key = `${r.typeclassName}\0${r.exportName}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /**
   * Instances declared as members of an exported namespace, reachable as
   * `Ns.member`: chiefly the companions `@derive` generates (`namespace Point
   * { export const Eq = ... }`), which carry an `@impl Eq<Point>` tag so that
   * a library's `.d.ts` says what they are, and those of the types and the
   * namespaces in it (`Shop.Item.Eq`). Only members a consumer can
   * reach: exported ones, or every member of an ambient (`declare`)
   * namespace, as in a `.d.ts`, unless an `export {}` in it says otherwise.
   */
  private scanNamespaceMembers(
    typeChecker: ts.TypeChecker,
    decl: ts.ModuleDeclaration,
    exportName: string,
    resolvedPath: string
  ): ScannedInstance[] {
    const { body } = decl;
    // `namespace Shop.Back { … }`
    if (body && ts.isModuleDeclaration(body)) {
      const name = `${exportName}.${body.name.text}`;
      return this.scanNamespaceMembers(typeChecker, body, name, resolvedPath);
    }
    if (!body || !ts.isModuleBlock(body)) return [];
    const ambient =
      (decl.getSourceFile().isDeclarationFile ||
        (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0) &&
      !body.statements.some((s) => ts.isExportDeclaration(s) || ts.isExportAssignment(s));
    const results: ScannedInstance[] = [];
    for (const stmt of body.statements) {
      const isType = isTypeDeclaration(stmt);
      const isNamed = isType || ts.isFunctionDeclaration(stmt) || ts.isModuleDeclaration(stmt);
      if (!isNamed && !ts.isVariableStatement(stmt)) continue;
      const exported =
        ambient || (stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
      if (!exported) continue;
      if (isNamed) {
        if (!stmt.name) continue;
        const name = `${exportName}.${stmt.name.text}`;
        results.push(
          ...(isType
            ? this.deriveCompanionsOf(typeChecker, stmt, name, resolvedPath)
            : ts.isModuleDeclaration(stmt)
              ? this.scanNamespaceMembers(typeChecker, stmt, name, resolvedPath)
              : this.scanDeclaration(typeChecker, stmt, name, resolvedPath))
        );
        continue;
      }
      for (const member of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(member.name)) continue;
        results.push(
          ...this.scanDeclaration(
            typeChecker,
            member,
            `${exportName}.${member.name.text}`,
            resolvedPath
          )
        );
      }
    }
    return results;
  }

  /**
   * Extract instance info from a single declaration node (a variable declaration
   * or statement). Shared by the export-based scan ({@link scanExport}) and the
   * local-file scan ({@link scanLocalFile}), so non-exported instances are found
   * identically to exported ones.
   */
  private scanDeclaration(
    typeChecker: ts.TypeChecker,
    decl: ts.Node,
    exportName: string,
    resolvedPath: string
  ): ScannedInstance[] {
    const results: ScannedInstance[] = [];

    if (ts.isFunctionDeclaration(decl)) {
      return hasImplTag(decl) ? this.readFunction(typeChecker, decl, exportName, resolvedPath) : [];
    }
    if (!ts.isVariableDeclaration(decl) && !ts.isVariableStatement(decl)) return results;

    // JSDoc attaches to the VariableStatement, not the VariableDeclaration.
    // Walk up if needed.
    const stmtNode =
      ts.isVariableDeclaration(decl) && decl.parent?.parent ? decl.parent.parent : decl;

    const varDecl = ts.isVariableDeclaration(decl)
      ? decl
      : ts.isVariableStatement(decl)
        ? decl.declarationList.declarations[0]
        : undefined;
    const typeResult = varDecl
      ? this.extractFromTypeAnnotation(typeChecker, varDecl, exportName, resolvedPath)
      : null;

    // Strategy 1: @impl JSDoc tag (takes precedence for the typeclass name).
    const implResult = this.extractFromImplTag(typeChecker, stmtNode, exportName, resolvedPath);
    // A tag whose typeclass doesn't resolve was reported; the declaration is
    // skipped rather than read from its annotation, which the tag overrides.
    if (implResult === "skipped") return results;
    const doMeta = parseDoMethodsTag(stmtNode);
    if (implResult) {
      if (doMeta) implResult.doMeta = doMeta;
      // The type is the annotation's, which the checker knows: a tag is text.
      // Not for another typeclass: `@impl Foo<X>` on `const v: Bar<Y>` declares
      // no `Foo<Y>`. Nor from `Numeric<any>`, where only the tag says something.
      // `forTypeString` stays the tag's: scope lookups by name
      // (`findScannedInScope`) compare it.
      const sameTypeclass =
        !!typeResult && isSameTypeclass(typeResult, instanceTypeclassRef(implResult));
      const written = typeResult?.forType;
      const named = implResult.forType;
      implResult.origin = varDecl ?? decl;
      // 0.5 took it from the annotation only for a tag with one type that it couldn't read.
      const isOne = implResult.tagArguments?.length === 1;
      const old = named ?? (sameTypeclass && isOne ? written : undefined);
      const before = { ...implResult, forType: old };
      if (written && sameTypeclass) {
        if (named && isTypeConstructor(typeChecker, named)) implResult.writtenType = written;
        else if (!named || !(written.flags & ts.TypeFlags.Any)) implResult.forType = written;
      }
      const now: ScannedInstance =
        implResult.forType === old ? implResult : { ...implResult, before };
      results.push(typeResult || !varDecl ? now : this.withMembers(typeChecker, now, varDecl));
      return results; // @impl tag takes precedence
    }

    // Strategy 2: Type annotation on variable declaration, with a bare tag or
    // without any.
    if (typeResult) {
      if (doMeta) typeResult.doMeta = doMeta;
      if (hasImplTag(stmtNode)) typeResult.detectedVia = "impl-tag";
      // `const x: TC<T> = derived()`: the annotation says what the instance
      // is, and the initializer that it is derived (so a resolver can drop it
      // when its derivation fails, as for `derived<TC<T>>()`).
      if (varDecl && derivedCallOf(varDecl)) typeResult.detectedVia = "derived-call";
      typeResult.origin = varDecl;
      // 0.5 read an annotation with one type only, and a long tag with several only for `implicit()`.
      const isOne = !varDecl?.type || (appliedName(varDecl.type)?.typeArguments ?? []).length < 2;
      const before = { ...typeResult, forType: undefined };
      results.push(isOne ? typeResult : { ...typeResult, before });
      return results;
    }

    // Strategy 3: `const x = derived<TC<T>>()` declares a derived instance;
    // the initializer says what it is, so no @impl tag is needed. In emitted
    // `.d.ts` it is `x: TC<T>`, which Strategy 2 finds. Shape (CLAUDE.md
    // "Resolving things a macro just generated"): this reads the source as
    // written, and that is enough here — the declaration and its
    // `derived<...>()` initializer are in the source before the pass starts;
    // only the initializer's expansion is generated mid-pass, and nothing
    // here depends on it.
    if (results.length === 0 && varDecl) {
      const derivedResult = this.extractFromDerivedCall(
        typeChecker,
        varDecl,
        exportName,
        resolvedPath
      );
      if (derivedResult) results.push(derivedResult);
    }

    return results;
  }

  /** `inst`, whose members are read when a lookup asks for them. */
  private withMembers(
    checker: ts.TypeChecker,
    inst: ScannedInstance,
    decl: ts.VariableDeclaration
  ): ScannedInstance {
    const { scanProgram: program, failureSink: sink } = this;
    if (inst.forType || !inst.typeclass || !program) return inst;
    const read = () => this.typesOfMembers(checker, inst, decl);
    return { ...inst, readMembers: () => this.withFailureSink(checker, sink, program, read) };
  }

  /**
   * The types that the tag of a constant without an annotation names, where the
   * tag has more than a name: `@impl Eq<Set<string>>`. The checker has no type
   * for that text, but it has those of the value's own members. The first of
   * them that the tag names is the type, or else one that it may name. An `any`
   * says nothing.
   */
  private typesOfMembers(
    checker: ts.TypeChecker,
    { typeclass: symbol, typeclassName: name, ...tag }: ScannedInstance,
    decl: ts.VariableDeclaration
  ): MemberTypes | undefined {
    const program = this.scanProgram;
    const written = splitTopLevelTypeArgs(tag.forTypeString);
    const known = tag.tagArguments ?? written.map(() => undefined);
    if (!symbol || !program) return undefined;
    try {
      const uses = known.every(Boolean)
        ? []
        : typeParameterUses(checker, { name, symbol }, checker.getTypeAtLocation(decl), undefined);
      const all = written.map((arg, i) => {
        const seen = known[i] ? [] : (uses[i]?.seen.flatMap((use) => use.type ?? []) ?? []);
        const types = seen.filter((type) => !(type.flags & ts.TypeFlags.Any));
        const answers = types.map((type) => ({ type, is: isNamedInTag(program, arg, type, decl) }));
        const found = answers.find((a) => a.is) ?? answers.find((a) => a.is === undefined);
        return known[i] ?? found?.type;
      });
      return all[0] && { forType: all[0], tagArguments: all.length > 1 ? all : undefined };
    } catch (error) {
      this.checkerFailed(decl, error, `the type of the instance '${tag.exportName}'`);
      return undefined;
    }
  }

  /** The typeclass that a long tag names. */
  private typeclassOfTag(checker: ts.TypeChecker, decl: ts.Node): TypeclassRef | undefined {
    const text = ts.getTextOfJSDocComment(implTagOf(decl)?.comment)?.trim();
    const parsed = text && parseTypeInstantiation(text);
    return parsed
      ? resolveTypeclassNameAt(checker, parsed.base, decl, this.scanProgram)
      : undefined;
  }

  /** The generic instance that a function declares. A tag that can't work makes none: TS9012, where it is. */
  private readFunction(
    typeChecker: ts.TypeChecker,
    decl: ts.FunctionDeclaration,
    exportName: string,
    resolvedPath: string
  ): ScannedInstance[] {
    const program = this.scanProgram;
    let generic: ReturnType<typeof readGenericInstance>;
    try {
      generic = readGenericInstance(
        typeChecker,
        decl,
        (tc) => !!program && isTypeclassDeclared(program, tc),
        this.typeclassOfTag(typeChecker, decl)
      );
    } catch (error) {
      this.checkerFailed(decl, error, `the instance '${exportName}'`);
      return [];
    }
    if (!generic || "fault" in generic) return [];
    const { typeclass, type } = generic.head;
    return [
      {
        typeclassName: typeclass.name,
        typeclass: typeclass.symbol,
        forTypeString: typeChecker.typeToString(type),
        forType: type,
        generic,
        exportName,
        sourceModule: resolvedPath,
        detectedVia: implTagOf(decl) ? "impl-tag" : "type-annotation",
        origin: decl,
      },
    ];
  }

  /**
   * `const x = derived<TC<T>>()`, where `derived` is imported from typesugar
   * (`typesugar` or an `@typesugar/*` package, possibly renamed).
   */
  private extractFromDerivedCall(
    typeChecker: ts.TypeChecker,
    decl: ts.VariableDeclaration,
    exportName: string,
    resolvedPath: string
  ): ScannedInstance | null {
    const init = derivedCallOf(decl);
    if (!init) return null;
    const typeArg = init.typeArguments?.length === 1 ? init.typeArguments[0] : undefined;
    if (
      !typeArg ||
      !ts.isTypeReferenceNode(typeArg) ||
      !ts.isIdentifier(typeArg.typeName) ||
      typeArg.typeArguments?.length !== 1
    ) {
      return null;
    }
    const read = this.readApplied(typeChecker, typeArg, exportName, resolvedPath);
    return read && { ...read, detectedVia: "derived-call", origin: decl };
  }

  /**
   * Scan a source file's TOP-LEVEL declarations for typeclass instances,
   * including **non-exported** ones. This is the local-scope path (PEP-052): a
   * `@impl` const declared in the using file is in scope for that
   * file whether or not it is exported, and must be discoverable without the
   * global registry. Order-independent (scans the whole file).
   *
   * Cached per program, under a `::local` cache-key suffix to avoid collisions
   * with the exports-only {@link scanModule} scan of the same path.
   */
  scanLocalFile(
    typeChecker: ts.TypeChecker,
    sourceFile: ts.SourceFile,
    program?: ts.Program,
    onCheckerFailure?: ScannerCheckerFailure
  ): ScannedInstance[] {
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () => {
      const scanned = this.scanLocalFileImpl(typeChecker, sourceFile, program);
      const { file, declares } = supposed() ?? {};
      const all = this.asSupposed(typeChecker, scanned);
      return declares && file === sourceFile ? [...all, declares] : all;
    });
  }

  /** `scanned`, with the constant whose tag is {@link supposed} to be there, or not, read again. */
  private asSupposed(checker: ts.TypeChecker, scanned: ScannedInstance[]): ScannedInstance[] {
    const { on } = supposed()?.tag ?? {};
    if (!on) return scanned;
    return scanned.flatMap((i) =>
      i.origin === on ? this.scanDeclaration(checker, on, i.exportName, i.sourceModule) : i
    );
  }

  private scanLocalFileImpl(
    typeChecker: ts.TypeChecker,
    sourceFile: ts.SourceFile,
    program?: ts.Program
  ): ScannedInstance[] {
    const cache = this.cacheFor(program);
    const cacheKey = sourceFile.fileName + "::local";
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    const results: ScannedInstance[] = [];
    for (const stmt of sourceFile.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        results.push(
          ...this.scanDeclaration(typeChecker, stmt, stmt.name.text, sourceFile.fileName)
        );
      }
      if (!ts.isVariableStatement(stmt)) continue;
      for (const declaration of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        results.push(
          ...this.scanDeclaration(
            typeChecker,
            declaration,
            declaration.name.text,
            sourceFile.fileName
          )
        );
      }
    }

    cache.set(cacheKey, results);
    return results;
  }

  /**
   * The `@derive` companions of this file's own top-level type declarations
   * (`/** @derive(Eq) *\/ interface P` → `P.Eq`), exported or not, read from
   * the annotations as {@link scanModule} reads another file's
   * ({@link deriveCompanionInstances}).
   *
   * Registry shape (CLAUDE.md "Resolving things a macro just generated"):
   * this reads the pass-start source, which is enough here because the
   * `@derive` annotation is there before the pass starts and the companion's
   * name and type follow from it; a use ABOVE the declaration is visited
   * before the derive expands, so the live `getSynthesized` table can't
   * have it yet. Whether the companion is assigned when the use runs is the
   * caller's question (see `resolveInstance`'s `useSite`).
   */
  scanLocalDeriveCompanions(
    typeChecker: ts.TypeChecker,
    sourceFile: ts.SourceFile,
    program?: ts.Program,
    /**
     * Told when the checker fails on a declaration, which is then skipped:
     * the caller makes it visible (CLAUDE.md: a degraded checker failure
     * must leave a trace). Once per declaration, as the result is cached.
     */
    onCheckerFailure?: ScannerCheckerFailure
  ): ScannedInstance[] {
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () =>
      this.scanLocalDeriveCompanionsImpl(typeChecker, sourceFile, program)
    );
  }

  /** {@link scanLocalDeriveCompanions}, with those of the types that its functions and namespaces declare. */
  scanAllDeriveCompanions(
    typeChecker: ts.TypeChecker,
    sourceFile: ts.SourceFile,
    program: ts.Program,
    onCheckerFailure?: ScannerCheckerFailure
  ): ScannedInstance[] {
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () => {
      const cache = this.cacheFor(program);
      const cacheKey = sourceFile.fileName + "::all-derive";
      const cached = cache.get(cacheKey);
      if (cached) return cached;
      const results = [...this.scanLocalDeriveCompanionsImpl(typeChecker, sourceFile, program)];
      const visit = (node: ts.Node): void => {
        if (isTypeDeclaration(node) && !ts.isSourceFile(node.parent)) {
          results.push(...this.deriveCompanionsOf(typeChecker, node));
        }
        ts.forEachChild(node, visit);
      };
      if (sourceFile.text.includes("@derive")) visit(sourceFile);
      cache.set(cacheKey, results);
      return results;
    });
  }

  private scanLocalDeriveCompanionsImpl(
    typeChecker: ts.TypeChecker,
    sourceFile: ts.SourceFile,
    program?: ts.Program
  ): ScannedInstance[] {
    const cache = this.cacheFor(program);
    const cacheKey = sourceFile.fileName + "::local-derive";
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const results = sourceFile.statements
      .filter(isTypeDeclaration)
      .flatMap((stmt) => this.deriveCompanionsOf(typeChecker, stmt));
    cache.set(cacheKey, results);
    return results;
  }

  private deriveCompanionsOf(
    typeChecker: ts.TypeChecker,
    decl: TypeDeclaration,
    exportName = decl.name?.text,
    resolvedPath = decl.getSourceFile().fileName
  ): ScannedInstance[] {
    const { name } = decl;
    if (!name || !exportName) return [];
    let symbol: ts.Symbol | undefined;
    try {
      symbol = typeChecker.getSymbolAtLocation(name);
    } catch (error) {
      this.checkerFailed(name, error, `'${name.text}'s @derive companions`);
    }
    if (!symbol) return [];
    return deriveCompanionInstances(
      typeChecker,
      symbol,
      decl,
      exportName,
      resolvedPath,
      this.scanProgram,
      this.checkerFailed
    );
  }

  /**
   * The typeclass a type reference names (`Eq` in `: Eq<Point>`), by
   * identity; `{ name }` as written when the checker fails (reported) or
   * resolves no type there.
   */
  private typeclassOfTypeName(
    typeChecker: ts.TypeChecker,
    typeName: ts.EntityName,
    exportName: string
  ): TypeclassRef | undefined {
    try {
      return typeclassRefFromTypeName(typeChecker, typeName);
    } catch (error) {
      this.checkerFailed(typeName, error, `the instance '${exportName}'`);
      return undefined;
    }
  }

  /**
   * Extract instance info from an @impl JSDoc tag. `"skipped"`
   * when the tag's typeclass is not a type in scope at the declaration (or
   * the checker failed on it): reported, and the declaration is no instance.
   * Nothing is matched by the name the tag spells (PEP-060 item 13).
   */
  private extractFromImplTag(
    typeChecker: ts.TypeChecker,
    node: ts.Node,
    exportName: string,
    resolvedPath: string
  ): ScannedInstance | "skipped" | null {
    if (!hasImplTag(node)) return null;
    const tags = ts.getJSDocTags(node);
    for (const tag of tags) {
      const tagName = tag.tagName.text;
      if (tagName !== "impl") continue;
      // A tag in prose or a fenced example is not this declaration's tag.
      if (!isJSDocTagAtLineStart(tag)) continue;

      const comment =
        typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
      if (!comment) continue;

      // Strip surrounding quotes: @impl("Ord<number>") → Ord<number>
      const text = comment.replace(/^["'()\s]+|["'()\s]+$/g, "").trim();
      const parsed = parseTypeInstantiation(text);
      if (!parsed) continue;

      // A synthetic node (a macro's output) has no scope for the checker to
      // read; the macro that made it registers its instances itself.
      if (isSyntheticNode(node)) return "skipped";
      let failed = false;
      let tc: TypeclassRef | undefined;
      try {
        tc = resolveTypeclassNameAt(typeChecker, parsed.base, node, this.scanProgram);
      } catch (error) {
        failed = true;
        this.checkerFailed(node, error, `the instance '${exportName}'`);
      }
      if (!tc) {
        if (!failed) {
          this.checkerFailed(
            node,
            unresolvedTagMessage(tagName, parsed.base),
            `the instance '${exportName}'`,
            "unresolved"
          );
        }
        return "skipped";
      }
      const forType = resolveTypeString(typeChecker, parsed.args, node, this.checkerFailed);
      return {
        typeclassName: tc.name,
        typeclass: tc.symbol,
        typeclassModule: tc.module,
        forTypeString: parsed.args,
        forType,
        tagArguments: forType
          ? undefined
          : splitTopLevelTypeArgs(parsed.args).map(
              (arg) => literalType(typeChecker, arg) ?? resolveTypeString(typeChecker, arg, node)
            ),
        exportName,
        sourceModule: resolvedPath,
        detectedVia: "impl-tag",
      };
    }
    return null;
  }

  /**
   * Extract instance info from an explicit type annotation like `: Ord<number>`.
   */
  private extractFromTypeAnnotation(
    typeChecker: ts.TypeChecker,
    decl: ts.VariableDeclaration,
    exportName: string,
    resolvedPath: string
  ): ScannedInstance | null {
    if (!decl.type) return null;

    const typeNode = decl.type;
    const applied = appliedName(typeNode);
    if (!applied) return null;

    if (!hasImplTag(decl)) {
      // Without a tag, only what looks like a typeclass applied to a type.
      const { typeName, typeArguments: typeArgs } = applied;
      if (!ts.isTypeReferenceNode(typeNode)) return null;
      if (!ts.isIdentifier(typeName) || typeArgs.length !== 1) return null;
      if (!/^[A-Z][a-zA-Z0-9]*$/.test(typeName.text)) return null;
    }
    const read = this.readApplied(typeChecker, typeNode, exportName, resolvedPath);
    return read && { ...read, detectedVia: "type-annotation" };
  }

  /** What `applied`, a typeclass applied to its types or an alias of that, says that `exportName` is. */
  private readApplied(
    typeChecker: ts.TypeChecker,
    applied: ts.TypeNode,
    exportName: string,
    resolvedPath: string
  ): Omit<ScannedInstance, "detectedVia"> | null {
    const named = appliedName(applied);
    if (!named) return null;
    const { typeName, typeArguments: typeArgs } = named;
    // A name that is no type here (nor an import the host can't resolve) is
    // not a typeclass: never matched by its spelling.
    const tc = this.typeclassOfTypeName(typeChecker, typeName, exportName);
    if (!tc || (!tc.symbol && !tc.module)) return null;
    // An alias (`type ShowList<A> = Show<A[]>`) and a defaulted parameter give
    // the typeclass other arguments than the one that is written.
    let all: readonly ts.Type[] = [];
    let resolvedType: ts.Type | undefined;
    let forTypeStr = "";
    try {
      all = typeclassArguments(typeChecker, typeChecker.getTypeFromTypeNode(applied), tc);
      resolvedType = all[0] ?? (typeArgs[0] && typeChecker.getTypeFromTypeNode(typeArgs[0]));
      if (resolvedType) forTypeStr = typeChecker.typeToString(resolvedType);
    } catch (error) {
      forTypeStr = typeArgs[0]?.getText() ?? "";
      const what = `the type of the instance '${exportName}' (matched by name only)`;
      this.checkerFailed(typeArgs[0] ?? applied, error, what);
    }
    // `const x: Something`: no typeclass applied to a type (TS9012, where it is).
    if (!resolvedType && typeArgs.length === 0) return null;
    return {
      typeclassName: tc.name,
      typeclass: tc.symbol,
      typeclassModule: tc.module,
      forTypeString: forTypeStr,
      forType: resolvedType,
      tagArguments: all.length > 1 ? all : undefined,
      exportName,
      sourceModule: resolvedPath,
    };
  }
}

/** `Eq` and its arguments, in `Eq<Item>` and in `import("@typesugar/std").Eq<Item>`. */
export function appliedName(
  type: ts.TypeNode
): { typeName: ts.EntityName; typeArguments: readonly ts.TypeNode[] } | undefined {
  const typeName = ts.isTypeReferenceNode(type)
    ? type.typeName
    : ts.isImportTypeNode(type) && !type.isTypeOf
      ? type.qualifier
      : undefined;
  const { typeArguments = [] } = type as ts.NodeWithTypeArguments;
  return typeName && { typeName, typeArguments };
}

/** `alias` as a name in `export { … }`, if that is all it is. */
function exportSpecifierOf({ declarations }: ts.Symbol): ts.ExportSpecifier | undefined {
  const [only] = declarations ?? [];
  return declarations?.length === 1 && ts.isExportSpecifier(only) ? only : undefined;
}

/** The name that `export { a as b }` takes from where it exports: `a`. */
function nameExported({ propertyName, name }: ts.ExportSpecifier): string {
  return (propertyName ?? name).text;
}

const declaredIn = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly ts.Declaration[]>>();

function isFunctionOrVariable(decl: ts.Declaration): boolean {
  return ts.isFunctionDeclaration(decl) || ts.isVariableDeclaration(decl);
}

/**
 * What the file itself declares by the name that `export { … }` exports, as a
 * bundled `.d.ts` exports all it has. Read from the file, without the checker.
 * Undefined for an import.
 */
function exportedOfItsFile(specifier: ts.ExportSpecifier): readonly ts.Declaration[] | undefined {
  const statement = specifier.parent.parent;
  if (statement.moduleSpecifier || !ts.isSourceFile(statement.parent)) return undefined;
  const file = statement.parent;
  return getOrCreateWeak(declaredIn, file, () => {
    const byName = new Map<string, ts.Declaration[]>();
    const add = (name: ts.Node | undefined, decl: ts.Declaration): void => {
      if (name && ts.isIdentifier(name)) {
        byName.set(name.text, [...(byName.get(name.text) ?? []), decl]);
      }
    };
    for (const s of file.statements) {
      if (ts.isVariableStatement(s)) s.declarationList.declarations.forEach((d) => add(d.name, d));
      else if (ts.isDeclarationStatement(s) && !ts.isImportEqualsDeclaration(s)) add(s.name, s);
    }
    return byName;
  }).get(nameExported(specifier));
}

type TypeDeclaration = ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration;

/** Is it a declaration that `@derive` can stand on? */
export function isTypeDeclaration(node: ts.Node): node is TypeDeclaration {
  return (
    ts.isInterfaceDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isTypeAliasDeclaration(node)
  );
}

/**
 * The name by which a module exports the companions of the type `decl`, which it exports as
 * `exportName` through `exported`. Undefined if it exports the type and no value: the companion
 * is a namespace beside the type, which `export type { Money }` leaves out, and `export default
 * interface Money` too: its own module exports that one as `Money`. In a declaration file `export
 * { type Money }` says what declaration emit saw, before there was a companion.
 */
export function exportedCompanionOwner(
  exported: ts.Symbol,
  decl: ts.Declaration,
  exportName: string
): string | undefined {
  const isOnlyType = (d: ts.Declaration): boolean =>
    ts.isTypeOnlyExportDeclaration(d) && !d.getSourceFile().isDeclarationFile;
  if (exported.declarations?.some(isOnlyType)) return undefined;
  const isDefault = ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Default;
  if (!ts.isInterfaceDeclaration(decl) || !isDefault) return exportName;
  return exported.flags & ts.SymbolFlags.Alias ? undefined : decl.name.text;
}

/**
 * The companions `@derive` gives an exported type, as instances:
 * `/** @derive(Eq) *\/ export interface Point` has `Point.Eq`, an `Eq<Point>`.
 *
 * - In a `.d.ts` (a published library), the companion is a member of the
 *   type's merged namespace. Only a member that is really there counts: the
 *   tag says which typeclasses, the declaration file says what exists (a
 *   derive that failed, or one that emits something other than a companion,
 *   has no member). The member's own `@impl` tag finds it too (the decorator
 *   form leaves no `@derive` in a `.d.ts`); {@link InstanceScanner.scanExport}
 *   drops the duplicate.
 * - In source, the companion does not exist yet: it is generated when the
 *   declaring file is transformed, which may be before or after the file
 *   asking. Registry shape (CLAUDE.md "Resolving things a macro just
 *   generated"): this reads the source as written, which is enough, because
 *   the `@derive` annotation is in the source before any pass starts and the
 *   companion's name and type follow from it (`Type.TC`, for the type
 *   itself). Only derives that generate a companion count: a typeclass with
 *   a GenericDerivation and no derive macro of the same name (the order
 *   expandDeriveDecorator tries them in).
 *
 * The instance's type is the declared type of the type's own symbol (by
 * identity, CLAUDE.md "Deciding what a type is"), never a type looked up by
 * the tag's text.
 */
function deriveCompanionInstances(
  typeChecker: ts.TypeChecker,
  typeSymbol: ts.Symbol,
  decl: TypeDeclaration,
  exportName: string,
  resolvedPath: string,
  program: ts.Program | undefined,
  onFailure: ScannerCheckerFailure
): ScannedInstance[] {
  const names = deriveNamesOf(typeChecker, decl);
  if (names.length === 0) return [];
  const inDeclarationFile = decl.getSourceFile().isDeclarationFile;
  // The derive makes nothing there.
  if (!inDeclarationFile && (isInDeclaration(decl) || isDeriveOff(decl))) return [];
  let forType: ts.Type | undefined;
  try {
    forType = typeChecker.getDeclaredTypeOfSymbol(typeSymbol);
  } catch (error) {
    onFailure(decl.name ?? decl, error, `'${exportName}'s @derive companions`);
    return [];
  }
  const results: ScannedInstance[] = [];
  for (const tc of new Set(names)) {
    // The typeclass the annotation's name means at the declaration.
    let typeclass: TypeclassRef | undefined;
    try {
      typeclass =
        resolveTypeclassNameAt(typeChecker, tc, decl, program) ??
        (inDeclarationFile ? companionImplTypeclass(typeChecker, decl, tc, program) : undefined);
    } catch (error) {
      onFailure(decl.name ?? decl, error, `the typeclass '${tc}' of '${exportName}'s @derive`);
      continue;
    }
    if (inDeclarationFile) {
      const member = typeSymbol.exports?.get(ts.escapeLeadingUnderscores(tc));
      if (!member || !(member.flags & ts.SymbolFlags.Value)) continue;
    } else if (
      !typeclass ||
      !hasGenericDerivation(typeclass) ||
      deriveMacroAt(typeChecker, tc, decl)
    ) {
      // Only a derivation strategy for that declaration (not for a name)
      // builds the `Type.TC` companion; a derive macro of the name runs first.
      continue;
    }
    results.push({
      typeclassName: typeclass?.name ?? tc,
      typeclass: typeclass?.symbol,
      typeclassModule: typeclass?.symbol ? undefined : typeclass?.module,
      forTypeString: decl.name?.text ?? exportName,
      forType,
      exportName: `${exportName}.${tc}`,
      sourceModule: resolvedPath,
      detectedVia: "derived",
      origin: decl,
    });
  }
  return results;
}

/**
 * The typeclasses that `decl` derives ({@link deriveNamesOf}), by identity
 * (PEP-060 item 13): each name resolved at the declaration through the checker
 * ({@link resolveTypeclassNameAt}: imports, renames and forwarding aliases
 * followed), with the name as written, which is the derived companion's
 * member (`Point.Eq`). A name that means no typeclass there derives nothing
 * and is left out; so is one the checker fails on, after `onFailure` is told.
 * Where derives are switched off ({@link isDeriveOff}), none are derived.
 *
 * In a declaration file the name usually means nothing: declaration emit
 * drops an import that only a JSDoc tag used. There the companion member
 * itself says which typeclass it is, by its `@impl import("…").Eq<Point>`
 * tag ({@link companionImplTypeclass}).
 */
export function derivedTypeclassesOf(
  checker: ts.TypeChecker,
  decl: ts.Node,
  program: ts.Program | undefined,
  onFailure: (name: string, error: unknown) => void
): Array<{ name: string; typeclass: TypeclassRef }> {
  const out: Array<{ name: string; typeclass: TypeclassRef }> = [];
  const names = deriveNamesOf(checker, decl);
  const inDeclarationFile = decl.getSourceFile().isDeclarationFile;
  if (names.length === 0 || (!inDeclarationFile && isDeriveOff(decl))) return out;
  for (const name of names) {
    try {
      const typeclass =
        resolveTypeclassNameAt(checker, name, decl, program) ??
        (inDeclarationFile ? companionImplTypeclass(checker, decl, name, program) : undefined);
      if (typeclass) out.push({ name, typeclass });
    } catch (error) {
      onFailure(name, error);
    }
  }
  return out;
}

/**
 * The typeclass the derive companion `<decl>.<member>` of a declaration file
 * declares itself an instance of, by its `@impl` tag, resolved at the member
 * (`/** @impl import("@typesugar/std").Eq<Point> *\/ const Eq: ...`); undefined
 * when there is no such member or tag.
 */
function companionImplTypeclass(
  checker: ts.TypeChecker,
  decl: ts.Node,
  member: string,
  program: ts.Program | undefined
): TypeclassRef | undefined {
  const name = (decl as ts.NamedDeclaration).name;
  if (!name || isSyntheticNode(name)) return undefined;
  const sym = checker.getSymbolAtLocation(name);
  const companion = sym?.exports?.get(ts.escapeLeadingUnderscores(member));
  for (const memberDecl of companion?.declarations ?? []) {
    if (!(companion!.flags & ts.SymbolFlags.Value)) continue;
    for (const tag of ts.getJSDocTags(memberDecl)) {
      if (tag.tagName.text !== "impl" || !isJSDocTagAtLineStart(tag)) continue;
      const comment =
        typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
      const parsed = comment && parseTypeInstantiation(comment.trim());
      if (!parsed) continue;
      const typeclass = resolveTypeclassNameAt(checker, parsed.base, memberDecl, program);
      if (typeclass) return typeclass;
    }
  }
  return undefined;
}

/**
 * The `derived<...>()` call initializing the const `decl`
 * (`const x = derived<TC<T>>()` or `const x: TC<T> = derived()`), where
 * `derived` is imported from typesugar; undefined otherwise.
 */
export function derivedCallOf(decl: ts.VariableDeclaration): ts.CallExpression | undefined {
  let init = decl.initializer;
  while (init && ts.isParenthesizedExpression(init)) init = init.expression;
  if (!init || !ts.isCallExpression(init) || !ts.isIdentifier(init.expression)) return undefined;
  if (!(decl.parent.flags & ts.NodeFlags.Const)) return undefined;
  if (!importsDerivedAs(decl.getSourceFile(), init.expression.text)) return undefined;
  return init;
}

/** Does `sf` import typesugar's `derived` under the local name `local`? */
function importsDerivedAs(sf: ts.SourceFile, local: string): boolean {
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    if (spec !== "typesugar" && !spec.startsWith("@typesugar/")) continue;
    const nb = stmt.importClause?.namedBindings;
    if (!nb || !ts.isNamedImports(nb) || stmt.importClause!.isTypeOnly) continue;
    for (const el of nb.elements) {
      if (el.name.text === local && (el.propertyName ?? el.name).text === "derived") return true;
    }
  }
  return false;
}

// ============================================================================
// Type Resolution Helper
// ============================================================================

/**
 * Every primitive keyword type string this scanner resolves, with the
 * `SyntaxKind` for the synthetic-node fallback AND the `ts.TypeChecker`
 * internal getter name for the fast/safe path — one row per keyword, so a
 * keyword lacking a getter (an omission, not a deliberate gap: every keyword
 * below has one) is visible at a glance rather than split across two tables
 * that must be kept in sync by hand (PEP-052 Wave 5 review fix — the first
 * cut's split `KEYWORD_MAP`/`intrinsicGetters` tables let `object` silently
 * fall through to the unsafe fallback for a full review round before being
 * noticed).
 */
const KEYWORD_TYPES: Record<string, { kind: ts.SyntaxKind; getter: string }> = {
  number: { kind: ts.SyntaxKind.NumberKeyword, getter: "getNumberType" },
  string: { kind: ts.SyntaxKind.StringKeyword, getter: "getStringType" },
  boolean: { kind: ts.SyntaxKind.BooleanKeyword, getter: "getBooleanType" },
  bigint: { kind: ts.SyntaxKind.BigIntKeyword, getter: "getBigIntType" },
  symbol: { kind: ts.SyntaxKind.SymbolKeyword, getter: "getESSymbolType" },
  undefined: { kind: ts.SyntaxKind.UndefinedKeyword, getter: "getUndefinedType" },
  null: { kind: ts.SyntaxKind.NullKeyword, getter: "getNullType" },
  void: { kind: ts.SyntaxKind.VoidKeyword, getter: "getVoidType" },
  never: { kind: ts.SyntaxKind.NeverKeyword, getter: "getNeverType" },
  any: { kind: ts.SyntaxKind.AnyKeyword, getter: "getAnyType" },
  unknown: { kind: ts.SyntaxKind.UnknownKeyword, getter: "getUnknownType" },
  object: { kind: ts.SyntaxKind.ObjectKeyword, getter: "getNonPrimitiveType" },
};

/** The type of a literal that an `@impl` tag names: `"km"`, `1`, `true`. */
function literalType(checker: ts.TypeChecker, text: string): ts.Type | undefined {
  const literal = text.trim();
  if (literal === "true") return checker.getTrueType();
  if (literal === "false") return checker.getFalseType();
  if (/^-?\d+(\.\d+)?$/.test(literal)) return checker.getNumberLiteralType(Number(literal));
  const quoted = /^(["'])([^"'\\]*)\1$/.exec(literal);
  return quoted ? checker.getStringLiteralType(quoted[2]) : undefined;
}

/**
 * Resolve a type name string (e.g., "number", "Point") into a ts.Type.
 *
 * Keywords resolve directly. A plain identifier (`Point` in
 * `/** @impl Show<Point> *\/`) is resolved in the scope of `location` — the
 * instance's own declaration — so an `@impl`-tagged value WITHOUT a
 * `: Show<Point>` annotation is still matchable by type (previously its
 * `forType` stayed undefined and summon/implicits/operators/method sugar
 * could never find it). Anything more complex (`Pair<number, string>`,
 * `number[]`, unions) returns undefined; the scanner then borrows the
 * value's type annotation when it names the same typeclass.
 */
function resolveTypeString(
  typeChecker: ts.TypeChecker,
  typeString: string,
  location?: ts.Node,
  onFailure?: ScannerCheckerFailure
): ts.Type | undefined {
  const trimmed = typeString.trim();
  if (!KEYWORD_TYPES[trimmed] && location && /^[A-Za-z_$][\w$]*$/.test(trimmed)) {
    return resolveTypeNameInScope(typeChecker, trimmed, location, onFailure);
  }
  const failed = (error: unknown): void => {
    if (location) {
      onFailure?.(
        location,
        error,
        `the type '${trimmed}' an @impl tag names (matched by name only)`
      );
    }
  };
  const entry = KEYWORD_TYPES[trimmed];
  if (entry) {
    // Prefer the TypeChecker's internal intrinsic type getter: synthetic
    // keyword nodes created via ts.factory aren't bound to a source file and
    // may resolve to `any` with some TypeChecker instances (see the guard
    // below).
    const tc = typeChecker as any;
    if (typeof tc[entry.getter] === "function") {
      try {
        return tc[entry.getter]();
      } catch (error) {
        failed(error); // then the synthetic-node fallback below
      }
    }
    // Fallback: try synthetic node (works in some TS host configurations).
    // GUARD (found via `symbol`/`unknown`/`object` all silently resolving to
    // `any` on an unbound synthetic node before the intrinsic getters above
    // were added): `any` is bidirectionally assignable to/from every type, so
    // a keyword that isn't itself `any` resolving to `any` here would make
    // `isTypeMatch` treat this instance as matching ANY other instance's
    // type — a false "ambiguous instance" report between unrelated types
    // (e.g. `Show<symbol>` masquerading as a second `Show<number>`). Prefer
    // "can't resolve this type string" (undefined) over a silently-wrong
    // match.
    try {
      const node = ts.factory.createKeywordTypeNode(entry.kind as ts.KeywordTypeSyntaxKind);
      const resolved = typeChecker.getTypeFromTypeNode(node);
      if (entry.kind !== ts.SyntaxKind.AnyKeyword && resolved.flags & ts.TypeFlags.Any) {
        return undefined;
      }
      return resolved;
    } catch (error) {
      failed(error);
      return undefined;
    }
  }
  return undefined;
}

/** The type that the plain name `name` means at `location`, a node of a parsed file. */
function resolveTypeNameInScope(
  typeChecker: ts.TypeChecker,
  name: string,
  location: ts.Node,
  onFailure?: ScannerCheckerFailure
): ts.Type | undefined {
  try {
    let sym = typeChecker.resolveName(name, location, ts.SymbolFlags.Type, false);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = typeChecker.getAliasedSymbol(sym);
    // An import that doesn't resolve is no type.
    if (!sym || !(sym.flags & ts.SymbolFlags.Type)) return undefined;
    return typeChecker.getDeclaredTypeOfSymbol(sym);
  } catch (error) {
    onFailure?.(location, error, `the type '${name}' an @impl tag names (matched by name only)`);
    return undefined;
  }
}

/**
 * Default scanner instance for use across the pipeline.
 *
 * Stored on globalThis (like `globalRegistry` in @typesugar/core) so the ESM
 * and CJS copies of @typesugar/macros share ONE scanner. The transformer
 * (ESM) registers same-pass `@derive` companions via `registerSynthesized`,
 * while macro packages loaded through the CJS macro loader resolve through
 * their own copy of this module; with a per-copy scanner they would never see
 * those companions, and would report a `@derive`d instance as missing.
 */
const INSTANCE_SCANNER_KEY = "__typesugar_instanceScanner__";
export const instanceScanner: InstanceScanner =
  ((globalThis as Record<string, unknown>)[INSTANCE_SCANNER_KEY] as InstanceScanner | undefined) ??
  ((globalThis as Record<string, unknown>)[INSTANCE_SCANNER_KEY] = new InstanceScanner());
