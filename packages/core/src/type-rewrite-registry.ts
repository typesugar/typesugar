/**
 * Type rewrites: how an `@opaque` / `@adt` type erases at runtime.
 *
 * PEP-060 D2 (decided 2026-12-06): a type's rewrite is found from the VALUE'S
 * TYPE, resolved through the checker to the declaration that made it opaque.
 * There is no build-wide table keyed by a type name. Instead:
 *
 * - **Providers** ({@link registerTypeRewriteProvider}) derive an entry from a
 *   declaration itself: the `@opaque` interface in a project source file, an
 *   `@adt` type alias, an `@opaque`-tagged type in a published `.d.ts`.
 *   transformer-core registers the built-in ones (as fallbacks); tests and
 *   tools may add their own, which take precedence. A provider is a function
 *   of the declaration, not a name.
 * - **A per-Program index** ({@link getTypeRewriteForType},
 *   {@link getTypeRewriteForSymbol}, {@link getProgramTypeRewrites}) is built
 *   lazily the first time a program is asked, by running the providers over
 *   the interface and type-alias declarations of the program's files. It is a
 *   cache keyed by `ts.Program` and then by declaration node, so two packages
 *   that each declare an `@opaque Option` get two entries that can never be
 *   confused, and the answer does not depend on which file was transformed
 *   first.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): the index is a
 * scan of the program's declarations as written, bound once per program. That
 * is safe here because nothing a provider reads is synthesized by a pass: the
 * `@opaque`/`@adt` tag, the declaration and its companion functions are all in
 * the source before any pass starts.
 *
 * Consumers: the transformer (method/constructor/accessor erasure), the
 * TypeRewriteAssignment diagnostic suppression rule.
 *
 * @see PEP-012 — Type Macros (@opaque)
 * @see PEP-060 item 6 / D2 — state and cross-file semantics
 */

import * as ts from "typescript";
import { declaringFiles } from "./checker-internals.js";
import { sharedAcrossBuilds } from "./shared-state.js";

// ---------------------------------------------------------------------------
// Rewrite sub-entry interfaces
// ---------------------------------------------------------------------------

/**
 * Describes how a constructor call for an opaque type is erased at runtime.
 *
 * - `"identity"`: erase to the argument itself (e.g., `Some(x)` → `x`)
 * - `"constant"`: erase to a constant value (e.g., `None` → `null`)
 * - `"custom"`: erase to an arbitrary expression in {@link value}
 */
export interface ConstructorRewrite {
  readonly kind: "identity" | "constant" | "custom";
  /** The constant or custom expression. Required for `"constant"` and `"custom"`. */
  readonly value?: string;
}

/**
 * Describes how a property access on an opaque type is erased at runtime.
 *
 * - `"identity"`: erase to the receiver itself (e.g., `x.value` → `x`)
 * - `"custom"`: erase to an arbitrary expression in {@link value}
 */
export interface AccessorRewrite {
  readonly kind: "identity" | "custom";
  /** The custom expression. Required for `"custom"`. */
  readonly value?: string;
}

/**
 * Describes how a method call on an @opaque type can be inlined to a
 * null-check expression instead of a standalone function call.
 *
 * - `"null-check-apply"`: `opt != null ? fn(opt) : null` (map, flatMap)
 * - `"null-check-predicate"`: `opt != null && pred(opt) ? opt : null` (filter)
 * - `"null-coalesce-call"`: `opt != null ? opt : defaultFn()` (getOrElse)
 * - `"null-coalesce-value"`: `opt != null ? opt : defaultVal` (getOrElseStrict)
 * - `"fold"`: `opt != null ? onSome(opt) : onNone()` (fold, match)
 */
export interface MethodInlinePattern {
  readonly kind:
    | "null-check-apply"
    | "null-check-predicate"
    | "null-coalesce-call"
    | "null-coalesce-value"
    | "fold";
}

// ---------------------------------------------------------------------------
// TypeRewriteEntry
// ---------------------------------------------------------------------------

/**
 * A type rewrite describing how an opaque type
 * maps to its underlying runtime representation, including method,
 * constructor, and accessor erasure rules.
 */
export interface TypeRewriteEntry {
  /**
   * The declared type name (unparameterized, e.g. "Option"). For messages
   * and verbose output only: entries are found by declaration, never by name.
   */
  readonly typeName: string;

  /**
   * A string representation of the underlying type that the opaque type
   * erases to at runtime. Used for display/audit purposes.
   *
   * For generic types, type parameters appear as-is (e.g., "T | null").
   */
  readonly underlyingTypeText: string;

  /**
   * Optional callback that checks whether a given TypeScript type (as a
   * string from `checker.typeToString()`) matches the underlying
   * representation.
   *
   * When not provided, the diagnostic suppression rule falls back to structural
   * assignability checking via the type checker.
   */
  readonly matchesUnderlying?: (typeText: string) => boolean;

  /**
   * Where a consumer imports the companion functions from. Either a module
   * specifier the provider chose (a package subpath such as
   * `@typesugar/fp/data/option`, which module resolution maps to the
   * declaring file), or the absolute path of the declaring source file, from
   * which the transformer computes a specifier per consumer by module
   * resolution (the consumer's own import of that file, a relative path, or
   * the subpath another package's `exports` resolves to it). Never a
   * specifier guessed from a file path.
   *
   * @example "@typesugar/fp/data/option"
   */
  readonly sourceModule?: string;

  /**
   * Absolute path of the file that declares the type and its companion
   * constructors/functions (a `.ts` source for a same-project `@opaque`/`@adt`,
   * or the `.d.ts` that carries the `@opaque` tag for a library type).
   *
   * Constructor and constant references (`Some(x)`, `None`) are erased only
   * when the symbol they resolve to (through import aliases) is declared in
   * this file, and a `transparent` type is left alone inside it.
   */
  readonly declarationFile: string;

  /**
   * Method name → standalone function name that implements it.
   * The transformer rewrites `x.method(args)` to `fn(x, args)`.
   */
  readonly methods?: ReadonlyMap<string, string>;

  /**
   * Methods with a companion function that no file can import, as `"moduleResolution": "node10"`
   * doesn't read the `exports` of the package that has it. A call of one is an error (TS9228).
   */
  readonly unreachableMethods?: ReadonlySet<string>;

  /**
   * Constructor name → rewrite rule.
   * The transformer erases constructor calls according to the rule.
   */
  readonly constructors?: ReadonlyMap<string, ConstructorRewrite>;

  /**
   * Property name → rewrite rule.
   * The transformer erases property accesses according to the rule.
   */
  readonly accessors?: ReadonlyMap<string, AccessorRewrite>;

  /**
   * Whether the type is transparent within its defining file.
   * When `true`, the transformer skips rewriting inside {@link sourceModule}.
   */
  readonly transparent?: boolean;

  /**
   * Method name → inline pattern for zero-cost method erasure.
   * When present, the transformer inlines the method body as a null-check
   * expression instead of emitting a standalone function call.
   */
  readonly methodInlines?: ReadonlyMap<string, MethodInlinePattern>;
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

/** A declaration that can carry a type rewrite. */
export type TypeRewriteDeclaration = ts.InterfaceDeclaration | ts.TypeAliasDeclaration;

/**
 * Derives the rewrite a declaration makes, from the declaration itself.
 */
export interface TypeRewriteProvider {
  /** For diagnostics and verbose output. */
  readonly name: string;
  /**
   * Cheap pre-filter: may `sourceFile` declare anything this provider
   * derives (e.g. its text contains `@opaque`)? Files for which every
   * provider answers `false` are not walked. Defaults to `true`.
   */
  readonly mayDeclareIn?: (sourceFile: ts.SourceFile, program: ts.Program) => boolean;
  /**
   * Consulted only after every non-fallback provider has declined a
   * declaration. The built-in providers are fallbacks, so a provider a tool
   * or test registers overrides them for the declarations it answers,
   * whatever order they were registered in.
   */
  readonly fallback?: boolean;
  /**
   * The type an `@opaque` interface's tag names, as its comment has it. Read
   * before any entry is derived: what one type's tag means can depend on
   * another's (`representation-probe.ts`).
   */
  readonly representation?: (
    declaration: ts.InterfaceDeclaration,
    program: ts.Program
  ) => string | undefined;
  /** The entry `declaration` makes, or `undefined` when it makes none. */
  readonly derive: (
    declaration: TypeRewriteDeclaration,
    program: ts.Program
  ) => TypeRewriteEntry | undefined;
}

// Shared by the CJS and ESM builds: `./macros` entries register providers
// (F20). `version` is bumped on every provider change, so a program's index
// is rebuilt.
const providerState = sharedAcrossBuilds("typeRewriteProviders@1", () => ({
  list: [] as TypeRewriteProvider[],
  version: 0,
}));
const providers = providerState.list;

/**
 * Add a provider. Returns a function that removes it again. Registering the
 * same provider object twice is a no-op (a module loaded twice).
 */
export function registerTypeRewriteProvider(provider: TypeRewriteProvider): () => void {
  if (!providers.includes(provider)) {
    providers.push(provider);
    providerState.version++;
  }
  return () => {
    const i = providers.indexOf(provider);
    if (i >= 0) {
      providers.splice(i, 1);
      providerState.version++;
    }
  };
}

/** Is any provider registered (so a declaration missing from the index was declined)? */
export function hasTypeRewriteProviders(): boolean {
  return providers.length > 0;
}

// ---------------------------------------------------------------------------
// What a module exports, through the checker
// ---------------------------------------------------------------------------

/**
 * The names `sourceFile` exports, each mapped to the symbol it resolves to
 * after following aliases. Read through the checker, so every way of
 * exporting counts: `export function f`, `export const c`, an export list
 * (`declare function f(); export { f, g as h }`, the shape bundled `.d.ts`
 * files have), and re-exports from another module. Keys are the EXPORTED
 * names (what a consumer imports); the symbols are the declarations'.
 *
 * Empty for a script (a file with no imports or exports): nothing in it can
 * be imported.
 */
export function getModuleExportSymbols(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile
): Map<string, ts.Symbol> {
  const out = new Map<string, ts.Symbol>();
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) return out;
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    let target = exported;
    if (target.flags & ts.SymbolFlags.Alias) {
      try {
        target = checker.getAliasedSymbol(target);
      } catch {
        continue; // an export that resolves nowhere exports no declaration
      }
    }
    out.set(exported.getName(), target);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Per-program index
// ---------------------------------------------------------------------------

interface ProgramIndex {
  readonly version: number;
  /** Declaration node → entry. Identity-keyed: never a name. */
  readonly byDeclaration: Map<ts.Node, TypeRewriteEntry>;
  readonly entries: readonly TypeRewriteEntry[];
  /** Entries declared in each file, for constructor/constant resolution. */
  readonly byFile: Map<ts.SourceFile, TypeRewriteEntry[]>;
}

const indexes = new WeakMap<ts.Program, ProgramIndex>();

/**
 * Every interface and type alias in `sourceFile`, at any depth: top level,
 * namespaces of every shape (`namespace A { namespace B {} }`, dotted
 * `namespace A.B {}`, whose outer body is the inner ModuleDeclaration rather
 * than a block), `declare global` / `declare module` blocks, and local
 * declarations inside functions. Only files a provider's `mayDeclareIn`
 * accepts are walked, so the full walk is cheap.
 */
function candidateDeclarations(sourceFile: ts.SourceFile): TypeRewriteDeclaration[] {
  const out: TypeRewriteDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return out;
}

/** Every `@opaque` interface of `program`, with the type its tag names. */
export function declaredRepresentations(
  program: ts.Program
): ReadonlyMap<ts.InterfaceDeclaration, string> {
  const out = new Map<ts.InterfaceDeclaration, string>();
  const active = providers.filter((p) => p.representation);
  for (const sourceFile of program.getSourceFiles()) {
    const relevant = active.filter((p) => !p.mayDeclareIn || p.mayDeclareIn(sourceFile, program));
    if (relevant.length === 0) continue;
    for (const declaration of candidateDeclarations(sourceFile)) {
      if (!ts.isInterfaceDeclaration(declaration)) continue;
      for (const provider of relevant) {
        const text = provider.representation!(declaration, program);
        if (text) out.set(declaration, text);
      }
    }
  }
  return out;
}

/** A build of the index that threw: the result is partial and is not cached. */
class IndexBuildFailure {
  constructor(readonly message: string) {}
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildIndex(program: ts.Program): ProgramIndex & { failure?: IndexBuildFailure } {
  const byDeclaration = new Map<ts.Node, TypeRewriteEntry>();
  const byFile = new Map<ts.SourceFile, TypeRewriteEntry[]>();
  const entries: TypeRewriteEntry[] = [];
  let failure: IndexBuildFailure | undefined;
  // Non-fallback providers first, each group in registration order.
  const active = [...providers.filter((p) => !p.fallback), ...providers.filter((p) => p.fallback)];
  if (active.length > 0) {
    try {
      for (const sourceFile of program.getSourceFiles()) {
        const relevant = active.filter(
          (p) => !p.mayDeclareIn || p.mayDeclareIn(sourceFile, program)
        );
        if (relevant.length === 0) continue;
        for (const declaration of candidateDeclarations(sourceFile)) {
          for (const provider of relevant) {
            let entry: TypeRewriteEntry | undefined;
            try {
              entry = provider.derive(declaration, program);
            } catch (error) {
              // Degrade visibly (CLAUDE.md), and don't cache a result that is
              // missing this declaration: a later lookup builds again.
              failure ??= new IndexBuildFailure(
                `${provider.name}: could not derive the rewrite of ` +
                  `'${declaration.name.text}' in ${sourceFile.fileName}: ${errorText(error)}`
              );
            }
            if (!entry) continue;
            byDeclaration.set(declaration, entry);
            entries.push(entry);
            const list = byFile.get(sourceFile);
            if (list) list.push(entry);
            else byFile.set(sourceFile, [entry]);
            break;
          }
        }
      }
    } catch (error) {
      // The walk itself failed (no checker yet, an unbound node, ...).
      failure ??= new IndexBuildFailure(
        `could not build the type-rewrite index: ${errorText(error)}`
      );
    }
  }
  return { version: providerState.version, byDeclaration, byFile, entries, failure };
}

/**
 * A build that threw is retried on the next lookup, this many times per
 * program; after that its partial result is cached, so a deterministic
 * failure costs one rebuild per lookup only for a few lookups.
 */
const MAX_INDEX_BUILD_ATTEMPTS = 3;
const failedBuilds = new WeakMap<ts.Program, { version: number; attempts: number }>();

function indexFor(program: ts.Program): ProgramIndex {
  const cached = indexes.get(program);
  if (cached && cached.version === providerState.version) return cached;
  const built = buildIndex(program);
  if (!built.failure) {
    failedBuilds.delete(program);
    indexes.set(program, built);
    return built;
  }
  const previous = failedBuilds.get(program);
  const attempts = previous && previous.version === built.version ? previous.attempts + 1 : 1;
  failedBuilds.set(program, { version: built.version, attempts });
  const final = attempts >= MAX_INDEX_BUILD_ATTEMPTS;
  // One line per attempt, so the user sees what was skipped (CLAUDE.md).
  console.warn(
    `[typesugar] ${built.failure.message}` +
      (final
        ? ` (attempt ${attempts}; keeping the partial index for this program)`
        : ` (attempt ${attempts}; not cached, retried on the next lookup)`)
  );
  if (final) indexes.set(program, built);
  else indexes.delete(program);
  return built;
}

/**
 * Every rewrite `program`'s declarations make. For cheap pre-filters only
 * (is there any? does any have a constructor or accessor of this name?):
 * which entry applies to a value is decided by {@link getTypeRewriteForType}.
 */
export function getProgramTypeRewrites(program: ts.Program): readonly TypeRewriteEntry[] {
  return indexFor(program).entries;
}

/** The rewrites declared in `sourceFile` (a file of `program`). */
export function getTypeRewritesDeclaredIn(
  program: ts.Program,
  sourceFile: ts.SourceFile
): readonly TypeRewriteEntry[] {
  return indexFor(program).byFile.get(sourceFile) ?? [];
}

/** Every declaration of `program` that makes a rewrite, with the rewrite. */
export function getTypeRewriteDeclarations(
  program: ts.Program
): ReadonlyMap<ts.Node, TypeRewriteEntry> {
  return indexFor(program).byDeclaration;
}

/** The rewrite `declaration` makes, if any. */
export function getTypeRewriteForDeclaration(
  program: ts.Program,
  declaration: ts.Node
): TypeRewriteEntry | undefined {
  return indexFor(program).byDeclaration.get(declaration);
}

/**
 * The rewrite of the type `symbol` names, by declaration identity: the symbol
 * is followed through import aliases, then each of its declarations is looked
 * up in the index. A same-named symbol declared elsewhere never matches.
 */
export function getTypeRewriteForSymbol(
  program: ts.Program,
  symbol: ts.Symbol
): TypeRewriteEntry | undefined {
  const index = indexFor(program);
  if (index.entries.length === 0) return undefined;
  let target = symbol;
  if (target.flags & ts.SymbolFlags.Alias) {
    try {
      target = program.getTypeChecker().getAliasedSymbol(target) ?? target;
    } catch {
      // An unresolvable alias names no declaration we index.
    }
  }
  if (!declaringFiles(target).some((f) => index.byFile.has(f))) return undefined;
  for (const declaration of target.declarations ?? []) {
    const entry = index.byDeclaration.get(declaration);
    if (entry) return entry;
  }
  return undefined;
}

/**
 * The rewrite of `type`: its alias symbol first (`type Opt<A> = ...` tagged
 * `@opaque`/`@adt`), then its own symbol (an `@opaque interface`). An alias
 * of an opaque type (`type MyOpt<A> = Option<A>`) is not itself tagged, so it
 * falls through to the interface it resolves to.
 */
export function getTypeRewriteForType(
  program: ts.Program,
  type: ts.Type
): { entry: TypeRewriteEntry; symbol: ts.Symbol } | undefined {
  if (indexFor(program).entries.length === 0) return undefined;
  for (const symbol of [type.aliasSymbol, type.getSymbol()]) {
    if (!symbol) continue;
    const entry = getTypeRewriteForSymbol(program, symbol);
    if (entry) return { entry, symbol };
  }
  return undefined;
}

/**
 * The rewrites that decide what `.name` is on a value of `type`, each by
 * declaration identity. `rewrites` says whether an entry has a rewrite for
 * `name`. More than one means that several erased types declare it, and the
 * caller has to know that they agree. Empty when `name` stays as written, or
 * when no rewrite is right for every value of `type`:
 *
 * - an intersection (`Option<A> & Brand`) has the rewrites of its members, but
 *   none if a member declares a `name` that isn't rewritten;
 * - a union has a rewrite only when every member has one;
 * - a type parameter has its constraint's.
 */
export function getMemberRewrites(
  program: ts.Program,
  type: ts.Type,
  name: string,
  rewrites: (entry: TypeRewriteEntry) => boolean
): readonly TypeRewriteEntry[] {
  const checker = program.getTypeChecker();
  // Not getPropertyOfType: it gives every object type the members of `Object`.
  const declares = (t: ts.Type): boolean =>
    checker.getPropertiesOfType(t).some((p) => p.name === name);
  const entriesOf = (t: ts.Type, depth: number): ReadonlySet<TypeRewriteEntry> => {
    const none: ReadonlySet<TypeRewriteEntry> = new Set();
    const own = getTypeRewriteForType(program, t)?.entry;
    if (own) return rewrites(own) ? new Set([own]) : none;
    if (depth > 8) return none;
    if (t.isUnionOrIntersection()) {
      const all = new Set<TypeRewriteEntry>();
      for (const member of t.types) {
        const entries = entriesOf(member, depth + 1);
        if (entries.size === 0 && (t.isUnion() || declares(member))) return none;
        for (const entry of entries) all.add(entry);
      }
      return all;
    }
    if (t.flags & ts.TypeFlags.Instantiable) {
      const constraint = checker.getBaseConstraintOfType(t);
      if (constraint && constraint !== t) return entriesOf(constraint, depth + 1);
    }
    return none;
  };
  return [...entriesOf(type, 0)];
}

/**
 * Every type a value of `type` may be under: itself, or for a union, an
 * intersection, a type parameter or an interface that extends others, its
 * parts, its constraint and its bases. Stops below a type `visit` answers
 * `true` for.
 */
export function forEachTypeWithin(
  checker: ts.TypeChecker,
  type: ts.Type,
  visit: (type: ts.Type) => boolean
): void {
  const seen = new Set<ts.Type>();
  const walk = (t: ts.Type): void => {
    if (seen.has(t)) return;
    seen.add(t);
    if (visit(t)) return;
    if (t.isUnionOrIntersection()) {
      t.types.forEach(walk);
    } else if (t.flags & ts.TypeFlags.Instantiable) {
      const constraint = checker.getBaseConstraintOfType(t);
      if (constraint) walk(constraint);
    } else if (t.symbol && t.symbol.flags & ts.SymbolFlags.Interface) {
      const declared = checker.getDeclaredTypeOfSymbol(t.symbol);
      if (declared.isClassOrInterface()) checker.getBaseTypes(declared).forEach(walk);
    }
  };
  walk(type);
}

/**
 * The rewrites a value of `type` may be under (see {@link forEachTypeWithin}),
 * each by declaration identity, like {@link getTypeRewriteForType}.
 */
export function getTypeRewritesWithin(
  program: ts.Program,
  type: ts.Type
): readonly TypeRewriteEntry[] {
  const found = new Set<TypeRewriteEntry>();
  forEachTypeWithin(program.getTypeChecker(), type, (t) => {
    const entry = getTypeRewriteForType(program, t)?.entry;
    if (entry) found.add(entry);
    return entry !== undefined;
  });
  return [...found];
}
