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
  jsDocTagPosition,
  textBesideTag,
  deriveNamesOf,
  isSyntheticNode,
  declaringFiles,
  mayHaveTag,
  aliased,
  fileOfModule,
  recordUndo,
  notedFor,
} from "@typesugar/core";
import { hasGenericDerivation } from "./auto-derive.js";
import { isDeriveExpanded, isDeriveOff } from "./derive-opt-out.js";
import { readGenericInstance, type GenericInstance } from "./generic-instance.js";
import {
  unresolvedTagMessage,
  instanceTypeclassRef,
  isSameTypeclass,
  resolveTypeclassNameAt,
  sameTypeclassRef,
  typeclassRefFromTypeName,
  type TypeclassRef,
} from "./typeclass-identity.js";
import { supposed } from "./supposed.js";
import { isNamedInTag } from "./tag-agreement.js";
import { typeclassArguments, typeParameterUses } from "./type-arguments.js";
import { isTypeDeclaration, needsArguments, type TypeDeclaration } from "./type-declarations.js";
import { isTypeclassDeclared } from "./typeclass-index.js";

/** A variable that a file declares outside any block, by numbers: for another program's tree of the file. */
interface VariablePlace {
  readonly fileName: string;
  readonly statement: number;
  readonly declaration: number;
}

interface ScannedModule {
  readonly typeChecker: ts.TypeChecker;
  readonly moduleSymbol: ts.Symbol;
  readonly resolvedPath: string;
  readonly program: ts.Program | undefined;
}

/** An export with an instance. */
interface ExportPlace {
  readonly name: string;
  /** For a variable, which is then found without a question. */
  readonly at?: VariablePlace;
}

/** An export, and what it stands for after re-exports. */
interface Exported {
  readonly symbol: ts.Symbol;
  readonly target: ts.Symbol;
}

/** An instance of `typeclass`, whose types aren't read yet. */
interface Reading<T = ScannedInstance | undefined> {
  /** By its tag or its written type. Undefined where neither says it for sure. */
  readonly typeclass: TypeclassRef | undefined;
  readonly read: () => T;
}

/** A declaration that may give an instance, which is read when its typeclass is asked for. */
interface Candidate extends Reading<readonly ScannedInstance[]> {
  readonly decl: ts.Node;
  readonly exportName: string;
  readonly resolvedPath: string;
}

/** What `@derive` makes for `decl` is known without its types. */
const companionCandidate = (decl: ts.Node, companion: ScannedInstance): Candidate => ({
  decl,
  exportName: companion.exportName,
  resolvedPath: companion.sourceModule,
  typeclass: instanceTypeclassRef(companion),
  read: () => [companion],
});

/** A typeclass applied to its types, as written. */
interface Applied {
  readonly node: ts.TypeNode;
  readonly typeclass: TypeclassRef;
}

/**
 * Could the declarations of `symbol` give an instance? A variable is one, or a value in a namespace,
 * a function with a tag, or a companion that a type derives. Only the text of their files is read.
 */
function mayGiveInstances(symbol: ts.Symbol): boolean {
  const { Variable, ValueModule, Type, Namespace } = ts.SymbolFlags;
  if (symbol.flags & ValueModule || mayMakeInstances(symbol)) return true;
  if (symbol.flags & Variable && mayBeInstance(symbol)) return true;
  return (symbol.flags & (Type | Namespace)) !== 0 && declaringFiles(symbol).some(mayDerive);
}

/** Could `symbol` be a generic instance, a function with an `@impl` tag? */
export const mayMakeInstances = (symbol: ts.Symbol): boolean =>
  (symbol.flags & ts.SymbolFlags.Function) !== 0 &&
  declaringFiles(symbol).some((file) => mayHaveTag(file, "@impl"));

/** Keeps what `read` finds in a file, asked for each of its exports. A changed file is another SourceFile. */
function oncePerFile<T>(read: (file: ts.SourceFile) => T): (file: ts.SourceFile) => T {
  const known = new WeakMap<ts.SourceFile, T>();
  return (file) => getOrCreateWeak(known, file, () => read(file));
}

/** Can a declaration of the file have a `@derive`? */
const mayDerive = oncePerFile(
  (file) =>
    !file.isDeclarationFile ||
    mayHaveTag(file, "@derive") ||
    mayHaveTag(file, "@deriving") ||
    /(?:^|\*\/|\bexport)[ \t]*@/m.test(file.text) // A decorator, in one written by hand.
);

/** Can the constant `symbol` be an instance: one with a tag, or of a type such as `Eq<Item>`? */
const mayBeInstance = (symbol: ts.Symbol): boolean =>
  declaringFiles(symbol).some(
    (file) =>
      !file.isDeclarationFile ||
      mayHaveTag(file, "@impl") ||
      namesOfAppliedTypes(file).has(symbol.name)
  );

/** Each `eqItem` that the text has as `eqItem: Eq<`, the declarations {@link annotationOf} takes without a tag. */
const namesOfAppliedTypes = oncePerFile(({ text }): ReadonlySet<string> => {
  const gap = String.raw`(?://.*[\r\n\u2028\u2029]|\s|/\*(?:[^*]|\*(?!/))*\*/)*`;
  // The name is looked up from the `:`: a search that starts with a name costs more than a parse.
  const applied = `:(?<=([\\p{ID_Continue}$]+)${gap}:)${gap}[A-Z][a-zA-Z0-9]*${gap}<`;
  return new Set(Array.from(text.matchAll(new RegExp(applied, "gu")), ([, name]) => name));
});

/** For the symbol of a variable and nothing else. */
function placeOfVariable({ declarations = [] }: ts.Symbol): VariablePlace | undefined {
  const [decl, other] = declarations;
  if (other || !ts.isVariableDeclaration(decl) || !ts.isVariableStatement(decl.parent.parent)) {
    return undefined;
  }
  const statement = decl.parent.parent;
  if (!ts.isSourceFile(statement.parent)) return undefined;
  return {
    fileName: statement.parent.fileName,
    statement: statement.parent.statements.indexOf(statement),
    declaration: statement.declarationList.declarations.indexOf(decl),
  };
}

function variableAt(
  program: ts.Program | undefined,
  { fileName, statement, declaration }: VariablePlace
): ts.VariableDeclaration | undefined {
  const found = program?.getSourceFile(fileName)?.statements[statement];
  return found && ts.isVariableStatement(found)
    ? found.declarationList.declarations[declaration]
    : undefined;
}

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
  /** What 0.5 read of a long tag, if that is another type, or none; "nothing" if it wasn't one. */
  before?: ScannedInstance | "nothing";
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
  /** The module that a `@do-instance-module` tag says to import the instance from. */
  homeModule?: string;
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

// remove-in 0.7.0: this and `ScannedInstance.before`, with TS9054
/** `now`, with what 0.5 read as its type, if that is another. */
function withOldReading(now: ScannedInstance, forType: ts.Type | undefined): ScannedInstance {
  return now.forType === forType ? now : { ...now, before: { ...now, forType } };
}

/** Is `type` a generic type without its arguments, which a tag's `Functor<Option>` names? */
export function isTypeConstructor(checker: ts.TypeChecker, type: ts.Type): boolean {
  const symbol = type.aliasSymbol ?? type.symbol;
  return (
    !!symbol?.declarations?.some(needsArguments) && checker.getDeclaredTypeOfSymbol(symbol) === type
  );
}

/**
 * May typesugar use this value by itself? Only with an `@impl` tag, or when a
 * derive makes it. An annotation alone doesn't make an instance (PEP-073).
 */
export function isAutomatic({ detectedVia }: Partial<ScannedInstance>): boolean {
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
  return ts
    .getJSDocTags(taggedNode(target))
    .find((t) => t.tagName.text === "impl" && isJSDocTagAtLineStart(t));
}

/**
 * An `@impl` after other text on its line, which makes it no tag: `/** The links. @impl *\/`. With
 * more beside it than the type of the instance, it is a mention: "so it has no @impl tag".
 */
export function misplacedImplOf(target: ts.Node): ts.JSDocTag | undefined {
  return ts
    .getJSDocTags(taggedNode(target))
    .find(
      (t) =>
        t.tagName.text === "impl" &&
        jsDocTagPosition(t) === "mid-line" &&
        isTextOfImpl(textBesideTag(t))
    );
}

/** Nothing or a type, such as `Ord<number>`. A description (`- by size`) or another tag can follow. */
function isTextOfImpl(text: string): boolean {
  const type = withoutBrackets(text.replace(/(?:^|\s)(?:-\s|@).*$/, ""));
  const named = parseTypeInstantiation(type);
  return type === "" || (!!named && !/\s/.test(named.base) && named.rest === "");
}

/** `Ord<number>` for `("Ord<number>")`. */
const withoutBrackets = (text: string): string => text.replace(/^["'()\s]+|["'()\s]+$/g, "");

/** What the `@impl` tag of a declaration says: `Ord<number>`, also in `@impl("Ord<number>")`. */
export function implTextOf(target: ts.Node): string {
  return withoutBrackets(ts.getTextOfJSDocComment(implTagOf(target)?.comment) ?? "");
}

/** The typeclass and the types that the `@impl` tag of a declaration names, as written: `Ord`, `number`. */
export function tagInstantiation(target: ts.Node): { base: string; args: string } | undefined {
  return parseTypeInstantiation(implTextOf(target));
}

/** Does the `@impl` tag of a declaration say of which typeclass and type it is? */
export function hasLongTag(target: ts.Node): boolean {
  return !!implTextOf(target);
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
 * The specifier in a `@do-instance-module @typesugar/fp` tag, read from the file's text:
 * TypeScript takes the `@` of a scoped package for the start of another tag.
 */
export function parseDoInstanceModuleTag(node: ts.Node): string | undefined {
  const tag = ts.getJSDocTags(node).find((t) => t.tagName.text === "do-instance-module");
  return (tag && textBesideTag(tag).split(/\s/)[0]) || undefined;
}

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

  private failures = 0;
  private checkerFailed = (
    node: ts.Node,
    error: unknown,
    what: string,
    kind: "checker" | "unresolved" = "checker"
  ): void => {
    this.failures++;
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

  private cacheByProgram = new WeakMap<ts.Program, Map<string, unknown>>();
  private fallbackCache = new Map<string, unknown>();

  /** What `find` gives for `key`, which it is asked for once in a program. */
  private once<T>(program: ts.Program | undefined, key: string, find: () => T): T {
    const cache = program
      ? getOrCreateWeak(this.cacheByProgram, program, () => new Map<string, unknown>())
      : this.fallbackCache;
    if (!cache.has(key)) cache.set(key, find());
    return cache.get(key) as T;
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
   * The instances among `candidates`: those of `wanted`, or all. Only these are read, so that a
   * lookup asks the checker nothing about the types of another typeclass's.
   */
  private read(
    checker: ts.TypeChecker,
    candidates: readonly Candidate[],
    wanted: TypeclassRef | undefined
  ): ScannedInstance[] {
    const { on } = supposed()?.tag ?? {};
    const seen = new Set<string>();
    return (
      candidates
        // The constant whose tag is supposed to be there, or not, is looked at again.
        .flatMap((c) =>
          c.decl === on ? (this.candidateOf(checker, on, c.exportName, c.resolvedPath) ?? []) : c
        )
        .filter(({ typeclass }) => !wanted || !typeclass || sameTypeclassRef(typeclass, wanted))
        .flatMap((c) => c.read())
        .filter((inst) => {
          if (wanted && !isSameTypeclass(inst, wanted)) return false;
          // A derive companion is found twice in a `.d.ts`: from the type's
          // `@derive` tag and from the companion member's own `@impl` tag.
          const key = `${inst.typeclassName}\0${inst.exportName}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
    );
  }

  /**
   * Scan a module's exports for typeclass instances.
   *
   * @param typeChecker - The TypeScript type checker
   * @param moduleSymbol - The module's symbol (from typeChecker.getSymbolAtLocation on the module)
   * @param resolvedPath - Resolved file path of the module (used as cache key)
   * @param program - The owning program (cache partition key — pass it in production)
   * @param wanted - The typeclass whose instances are asked for. Without it, those of all
   * @returns Array of discovered instances
   */
  scanModule(
    typeChecker: ts.TypeChecker,
    moduleSymbol: ts.Symbol,
    resolvedPath: string,
    program?: ts.Program,
    onCheckerFailure?: ScannerCheckerFailure,
    wanted?: TypeclassRef
  ): ScannedInstance[] {
    const module = { typeChecker, moduleSymbol, resolvedPath, program };
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () => {
      const candidates = this.once(program, resolvedPath, () => this.candidatesIn(module));
      return this.read(typeChecker, candidates, wanted);
    });
  }

  private candidatesIn(module: ScannedModule): readonly Candidate[] {
    // After an edit elsewhere, only the exports that something was found for are looked at.
    const kept = notedFor<readonly ExportPlace[]>(module.program)(
      "exports with instances",
      module.resolvedPath
    );
    return kept.last
      ? this.scanKept(module, kept.last)
      : this.scanAll(module, (found) => (kept.last = found));
  }

  private scanKept(module: ScannedModule, places: readonly ExportPlace[]): Candidate[] {
    const { typeChecker, moduleSymbol, resolvedPath, program } = module;
    return places.flatMap(({ name, at }) => {
      const variable = at && variableAt(program, at);
      if (variable) return this.candidateOf(typeChecker, variable, name, resolvedPath) ?? [];
      const symbol = this.askExports(module, () =>
        typeChecker.tryGetMemberInModuleExports(name, moduleSymbol)
      );
      return symbol
        ? this.scanExport(typeChecker, this.followed(typeChecker, symbol), resolvedPath)
        : [];
    });
  }

  /** `keep` is told the exports with an instance, and those that the checker failed on. */
  private scanAll(
    module: ScannedModule,
    keep: (found: readonly ExportPlace[]) => void
  ): Candidate[] {
    const { typeChecker, resolvedPath } = module;
    const found: ExportPlace[] = [];
    const candidates = this.exportsOf(module).flatMap((exported) => {
      const { failures } = this;
      const { name } = exported.symbol;
      const theirs = this.scanExport(typeChecker, exported, resolvedPath);
      if (this.failures !== failures) found.push({ name });
      else if (theirs.length > 0) found.push({ name, at: placeOfVariable(exported.target) });
      return theirs;
    });
    keep(found);
    return candidates;
  }

  /** What a module exports. Its instances and its namespaces are both looked for among these. */
  private exportsOf(module: ScannedModule): readonly Exported[] {
    const { typeChecker, moduleSymbol, resolvedPath, program } = module;
    return this.once(program, `${resolvedPath}::exports`, () => {
      const symbols = this.askExports(module, () => typeChecker.getExportsOfModule(moduleSymbol));
      return symbols?.map((symbol) => this.followed(typeChecker, symbol)) ?? [];
    });
  }

  private followed(typeChecker: ts.TypeChecker, symbol: ts.Symbol): Exported {
    try {
      return { symbol, target: aliased(typeChecker, symbol) };
    } catch (error) {
      const decl = symbol.declarations?.[0];
      const what = `the re-export '${symbol.name}' (read as declared)`;
      if (decl) this.checkerFailed(decl, error, what);
      return { symbol, target: symbol };
    }
  }

  private askExports<T>(
    { moduleSymbol, resolvedPath }: ScannedModule,
    ask: () => T
  ): T | undefined {
    try {
      return ask();
    } catch (error) {
      const decl = moduleSymbol?.declarations?.[0];
      if (decl) this.checkerFailed(decl, error, "the exports of this module");
      else console.warn(`[typesugar] instance scan skipped ${resolvedPath}: ${error}`);
      return undefined;
    }
  }

  /**
   * The instances a module exports inside namespace re-exports
   * (`export * as TC from "./typeclasses"`, which may itself re-export
   * `export * as ShowOps from "./show"` → `TC.ShowOps.showNumber`), each
   * reachable by that path from an import of the module. Nested up to three
   * namespaces deep; a module reached twice is scanned once. Kept apart from
   * {@link scanModule} (which every import scan uses): a package's namespaces
   * can hold another typeclass family's same-named instances, so this is only
   * for the typeclass's own package. Namespaces
   * are followed by symbol (each alias's target module), not by name.
   */
  scanNamespaceReexports(
    typeChecker: ts.TypeChecker,
    moduleSymbol: ts.Symbol,
    resolvedPath: string,
    program?: ts.Program,
    onCheckerFailure?: ScannerCheckerFailure,
    wanted?: TypeclassRef
  ): ScannedInstance[] {
    const module = { typeChecker, moduleSymbol, resolvedPath, program };
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () => {
      const find = () => this.candidatesInNamespaces(module);
      const candidates = this.once(program, `${resolvedPath}::namespaces`, find);
      return this.read(typeChecker, candidates, wanted);
    });
  }

  private candidatesInNamespaces(module: ScannedModule): readonly Candidate[] {
    const { typeChecker, resolvedPath } = module;
    const results: Candidate[] = [];
    const visited = new Set<ts.Symbol>([module.moduleSymbol]);
    const walk = (from: ScannedModule, prefix: string, depth: number): void => {
      for (const { symbol, target } of this.exportsOf(from)) {
        if (!(symbol.flags & ts.SymbolFlags.Alias)) continue;
        // `export * as Ns from "..."`: the alias's target is a module (its
        // declaration is the source file), not a value or a type.
        if (!(target.flags & ts.SymbolFlags.ValueModule)) continue;
        const file = fileOfModule(target);
        if (!file || visited.has(target)) continue;
        visited.add(target);
        const path = `${prefix}${symbol.name}.`;
        const inner = { ...module, moduleSymbol: target, resolvedPath: file.fileName };
        for (const member of this.exportsOf(inner)) {
          const name = `${path}${member.symbol.name}`;
          results.push(...this.scanExport(typeChecker, member, resolvedPath, name));
        }
        if (depth < 3) walk(inner, path, depth + 1);
      }
    };
    walk(module, "", 1);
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
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () => {
      const { fileName } = decl.getSourceFile();
      return [...(this.candidateOf(typeChecker, decl, name, fileName)?.read() ?? [])];
    });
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
    onCheckerFailure: ScannerCheckerFailure,
    wanted: TypeclassRef
  ): ScannedInstance[] {
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () => {
      const itself = { symbol, target: symbol };
      return this.read(typeChecker, this.scanExport(typeChecker, itself, resolvedPath), wanted);
    });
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
  ): ScannedInstance | undefined {
    const { fileName } = decl.getSourceFile();
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () =>
      this.readFunction(typeChecker, decl, exportName, fileName)
    );
  }

  /** What an export may give: itself, the members of a namespace, and the companions of a type. */
  private scanExport(
    typeChecker: ts.TypeChecker,
    { symbol, target }: Exported,
    resolvedPath: string,
    exportName: string = symbol.name
  ): Candidate[] {
    // The declarations of anything else aren't read, for which their file may have to be parsed
    // (PEP-072).
    if (!mayGiveInstances(target)) return [];
    return (target.declarations ?? []).flatMap((decl) => {
      if (ts.isModuleDeclaration(decl)) {
        return this.scanNamespaceMembers(typeChecker, decl, exportName, resolvedPath);
      }
      if (!isTypeDeclaration(decl)) {
        return this.candidateOf(typeChecker, decl, exportName, resolvedPath) ?? [];
      }
      return deriveCompanionInstances(
        typeChecker,
        target,
        decl,
        () => (isExportedAsType(typeChecker, symbol) ? undefined : exportName),
        resolvedPath,
        this.scanProgram,
        this.checkerFailed
      ).map((companion) => companionCandidate(decl, companion));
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
  ): Candidate[] {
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
    const membersOf = (
      member: ts.Node,
      { text }: ts.Identifier | ts.StringLiteral
    ): Candidate[] => {
      const name = `${exportName}.${text}`;
      if (ts.isModuleDeclaration(member)) {
        return this.scanNamespaceMembers(typeChecker, member, name, resolvedPath);
      }
      if (!isTypeDeclaration(member)) {
        const found = this.candidateOf(typeChecker, member, name, resolvedPath);
        return found ? [found] : [];
      }
      const companions = this.deriveCompanionsOf(typeChecker, member, name, resolvedPath);
      return companions.map((companion) => companionCandidate(member, companion));
    };
    const results: Candidate[] = [];
    for (const stmt of body.statements) {
      const isNamed =
        isTypeDeclaration(stmt) || ts.isFunctionDeclaration(stmt) || ts.isModuleDeclaration(stmt);
      if (!isNamed && !ts.isVariableStatement(stmt)) continue;
      const exported =
        ambient || (stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
      if (!exported) continue;
      if (isNamed) {
        if (stmt.name) results.push(...membersOf(stmt, stmt.name));
        continue;
      }
      for (const member of stmt.declarationList.declarations) {
        if (ts.isIdentifier(member.name)) results.push(...membersOf(member, member.name));
      }
    }
    return results;
  }

  /**
   * The instance that a function or a constant may declare. Shared by the scan of a module's exports
   * ({@link scanExport}) and that of a file ({@link scanLocalFile}), so that an instance is the same
   * in both.
   */
  private candidateOf(
    typeChecker: ts.TypeChecker,
    decl: ts.Node,
    exportName: string,
    resolvedPath: string
  ): Candidate | undefined {
    const reading = ts.isFunctionDeclaration(decl)
      ? this.functionReading(typeChecker, decl, exportName, resolvedPath)
      : ts.isVariableDeclaration(decl)
        ? this.constantReading(typeChecker, decl, exportName, resolvedPath)
        : undefined;
    if (!reading) return undefined;
    let found: readonly ScannedInstance[] | undefined;
    const read = (): readonly ScannedInstance[] => {
      if (found) return found;
      const inst = reading.read();
      if (!inst) return (found = []);
      const doMeta = parseDoMethodsTag(taggedNode(decl));
      const homeModule = parseDoInstanceModuleTag(taggedNode(decl));
      return (found = [doMeta || homeModule ? { ...inst, doMeta, homeModule } : inst]);
    };
    return { decl, exportName, resolvedPath, typeclass: reading.typeclass, read };
  }

  private functionReading(
    checker: ts.TypeChecker,
    decl: ts.FunctionDeclaration,
    exportName: string,
    resolvedPath: string
  ): Reading | undefined {
    if (!hasImplTag(decl)) return undefined;
    return {
      typeclass: this.typeclassReturned(checker, decl, exportName),
      read: () => this.readFunction(checker, decl, exportName, resolvedPath),
    };
  }

  /** A tag comes before the type beside it, and one that names no typeclass (reported) leaves no instance. */
  private constantReading(
    checker: ts.TypeChecker,
    decl: ts.VariableDeclaration,
    exportName: string,
    resolvedPath: string
  ): Reading | undefined {
    const appliedIn = (node: ts.TypeNode | undefined) =>
      this.applied(checker, decl, node, exportName);
    const readBeside = (type: Applied | undefined) =>
      type && this.readAnnotation(checker, decl, type, exportName, resolvedPath);
    const tag = hasImplTag(decl) ? tagInstantiation(decl) : undefined;
    if (tag) {
      const typeclass = this.typeclassTagged(checker, decl, tag.base, exportName);
      if (!typeclass) return undefined;
      const read = (): ScannedInstance => {
        const annotated = readBeside(appliedIn(annotationOf(decl)));
        const named = { typeclass, args: tag.args };
        return this.readTag(checker, decl, named, annotated, exportName, resolvedPath);
      };
      return { typeclass, read };
    }
    const beside = appliedIn(annotationOf(decl));
    // `const x: Something = derived<Eq<Item>>()`: without arguments, the type may be no instance.
    const isWhole = !!beside && appliedName(beside.node)!.typeArguments.length > 0;
    const derived = isWhole ? undefined : appliedIn(derivedTypeOf(decl));
    if (!beside && !derived) return undefined;
    const readDerived = (): ScannedInstance | undefined => {
      const read = derived && this.readApplied(checker, derived, exportName, resolvedPath);
      return read && { ...read, detectedVia: "derived-call", origin: decl };
    };
    return {
      typeclass: beside && derived ? undefined : (beside ?? derived)!.typeclass,
      read: () => readBeside(beside) ?? readDerived(),
    };
  }

  private typeclasses = new WeakMap<
    ts.TypeChecker,
    WeakMap<ts.Node, Map<string, TypeclassRef | undefined>>
  >();

  /**
   * The typeclass that `name` means beside `decl`: what `find` gives. The instances of a file name a
   * few typeclasses over and over, so it is asked for once in a file or a namespace.
   */
  private typeclassNamed(
    checker: ts.TypeChecker,
    decl: ts.Node,
    name: string,
    find: () => TypeclassRef | undefined
  ): TypeclassRef | undefined {
    const scopes = getOrCreateWeak(this.typeclasses, checker, () => new WeakMap());
    const scope = taggedNode(decl).parent;
    const known = getOrCreateWeak(scopes, scope, () => new Map<string, TypeclassRef | undefined>());
    if (!known.has(name)) known.set(name, find());
    return known.get(name);
  }

  /** The typeclass that `node`, beside `decl`, applies to its types. */
  private applied(
    checker: ts.TypeChecker,
    decl: ts.FunctionDeclaration | ts.VariableDeclaration,
    node: ts.TypeNode | undefined,
    exportName: string
  ): Applied | undefined {
    const typeName = node && appliedName(node)?.typeName;
    if (!typeName) return undefined;
    const find = () => this.typeclassOfTypeName(checker, typeName, exportName);
    const module = ts.isImportTypeNode(node) ? `${node.argument.getText()}.` : "";
    const name = isSyntheticNode(typeName) ? undefined : module + typeName.getText();
    const isOwn =
      ts.isFunctionDeclaration(decl) && decl.typeParameters?.some((p) => p.name.text === name);
    const typeclass =
      name === undefined || isOwn ? find() : this.typeclassNamed(checker, decl, name, find);
    // A name that is no type here, nor an import the host can't resolve, isn't matched by its spelling.
    return typeclass && (typeclass.symbol || typeclass.module) ? { node, typeclass } : undefined;
  }

  /** The typeclass of the instance that a function makes, where the name of its written type says it. */
  private typeclassReturned(
    checker: ts.TypeChecker,
    decl: ts.FunctionDeclaration,
    exportName: string
  ): TypeclassRef | undefined {
    // A long tag can name another: `Eq`, above a function that makes an `Ord<Set<A>>`.
    const typeclass = hasLongTag(decl)
      ? undefined
      : this.applied(checker, decl, decl.type, exportName)?.typeclass;
    // What an alias stands for can be one of its arguments: `type Same<T> = T`.
    const isSure = typeclass?.symbol && !(typeclass.symbol.flags & ts.SymbolFlags.TypeAlias);
    return isSure ? typeclass : undefined;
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
    const parsed = tagInstantiation(decl);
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
  ): ScannedInstance | undefined {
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
      return undefined;
    }
    if (!generic || "fault" in generic) return undefined;
    const { typeclass, type } = generic.head;
    return {
      typeclassName: typeclass.name,
      typeclass: typeclass.symbol,
      forTypeString: typeChecker.typeToString(type),
      forType: type,
      generic,
      exportName,
      sourceModule: resolvedPath,
      detectedVia: implTagOf(decl) ? "impl-tag" : "type-annotation",
      origin: decl,
    };
  }

  /**
   * Scan a source file's TOP-LEVEL declarations for typeclass instances,
   * including **non-exported** ones, and what its namespaces export (`Point.show`). This is the local-scope path (PEP-052): a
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
    onCheckerFailure?: ScannerCheckerFailure,
    wanted?: TypeclassRef
  ): ScannedInstance[] {
    return this.withFailureSink(typeChecker, onCheckerFailure, program, () => {
      const find = () => this.candidatesOf(typeChecker, sourceFile);
      const candidates = this.once(program, `${sourceFile.fileName}::local`, find);
      const all = this.read(typeChecker, candidates, wanted);
      const { file, declares } = supposed() ?? {};
      return declares && file === sourceFile ? [...all, declares] : all;
    });
  }

  private candidatesOf(
    typeChecker: ts.TypeChecker,
    sourceFile: ts.SourceFile
  ): readonly Candidate[] {
    const { fileName } = sourceFile;
    const candidate = (decl: ts.FunctionDeclaration | ts.VariableDeclaration) =>
      decl.name && ts.isIdentifier(decl.name)
        ? (this.candidateOf(typeChecker, decl, decl.name.text, fileName) ?? [])
        : [];
    return sourceFile.statements.flatMap((stmt) => {
      if (ts.isFunctionDeclaration(stmt)) return candidate(stmt);
      if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name)) {
        // What a type derives is in {@link scanDeriveCompanions}.
        return this.scanNamespaceMembers(typeChecker, stmt, stmt.name.text, fileName).filter(
          ({ decl }) => !isTypeDeclaration(decl) && !this.isWrittenDerive(typeChecker, decl)
        );
      }
      return ts.isVariableStatement(stmt)
        ? stmt.declarationList.declarations.flatMap(candidate)
        : [];
    });
  }

  /**
   * Is `decl` what a derive makes, written in the namespace of its type? The text that the check of a
   * file with derived values reads has `namespace Point { export const Eq = … }` below the
   * `@derive(Eq)` of `Point`, and they are one instance.
   */
  private isWrittenDerive(checker: ts.TypeChecker, decl: ts.Node): boolean {
    if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return false;
    const { text } = decl.name;
    const holder = ts.findAncestor(decl, ts.isModuleDeclaration);
    if (!holder) return false;
    const beside = checker.getSymbolAtLocation(holder.name)?.declarations ?? [];
    return beside
      .filter(isTypeDeclaration)
      .flatMap((type) => this.deriveCompanionsOf(checker, type, holder.name.text))
      .some(({ exportName }) => exportName === `${holder.name.text}.${text}`);
  }

  /**
   * The `@derive` companions of the types that this file declares
   * (`/** @derive(Eq) *\/ interface P` → `P.Eq`), exported or not, in its
   * functions and namespaces too, read from the annotations as {@link
   * scanModule} reads another file's ({@link deriveCompanionInstances}).
   *
   * Registry shape (CLAUDE.md "Resolving things a macro just generated"):
   * this reads the pass-start source, which is enough here because the
   * `@derive` annotation is there before the pass starts and the companion's
   * name and type follow from it; a use ABOVE the declaration is visited
   * before the derive expands, so the live `getSynthesized` table can't
   * have it yet. Whether the companion is assigned when the use runs, and
   * whether the use can name it, is the caller's question (see
   * `resolveInstance`'s `useSite`).
   */
  scanDeriveCompanions(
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
      this.once(program, `${sourceFile.fileName}::derive`, () => {
        const results: ScannedInstance[] = [];
        const visit = (node: ts.Node): void => {
          if (isTypeDeclaration(node)) results.push(...this.deriveCompanionsOf(typeChecker, node));
          ts.forEachChild(node, visit);
        };
        // Every form of the tag and the decorator has it, one with another name in its import.
        if (sourceFile.text.includes("deriv")) visit(sourceFile);
        return results;
      })
    );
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
      () => exportName,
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
   * The typeclass that `name` means in the long tag of a constant. Undefined when it is no type in
   * scope there, or the checker fails on it: that is reported, and nothing is matched by the name
   * that the tag spells (PEP-060 item 13).
   */
  private typeclassTagged(
    typeChecker: ts.TypeChecker,
    decl: ts.VariableDeclaration,
    name: string,
    exportName: string
  ): TypeclassRef | undefined {
    const node = taggedNode(decl);
    // A synthetic node (a macro's output) has no scope for the checker to
    // read; the macro that made it registers its instances itself.
    if (isSyntheticNode(node)) return undefined;
    const what = `the instance '${exportName}'`;
    try {
      const typeclass = this.typeclassNamed(typeChecker, decl, `@impl ${name}`, () =>
        resolveTypeclassNameAt(typeChecker, name, node, this.scanProgram)
      );
      if (!typeclass) {
        this.checkerFailed(node, unresolvedTagMessage("impl", name), what, "unresolved");
      }
      return typeclass;
    } catch (error) {
      this.checkerFailed(node, error, what);
      return undefined;
    }
  }

  /** What the long `@impl` tag of a constant says. */
  private readTag(
    typeChecker: ts.TypeChecker,
    decl: ts.VariableDeclaration,
    tag: { readonly typeclass: TypeclassRef; readonly args: string },
    annotated: ScannedInstance | undefined,
    exportName: string,
    resolvedPath: string
  ): ScannedInstance {
    const node = taggedNode(decl);
    const tc = tag.typeclass;
    const named = resolveTypeString(typeChecker, tag.args, node, this.checkerFailed);
    const tagArguments = named
      ? undefined
      : splitTopLevelTypeArgs(tag.args).map(
          (arg) => literalType(typeChecker, arg) ?? resolveTypeString(typeChecker, arg, node)
        );
    const read: ScannedInstance = {
      typeclassName: tc.name,
      typeclass: tc.symbol,
      typeclassModule: tc.module,
      // Also with a type beside it: lookups by name (`findScannedInScope`) compare the tag's.
      forTypeString: tag.args,
      forType: named,
      tagArguments,
      exportName,
      sourceModule: resolvedPath,
      detectedVia: "impl-tag",
      origin: decl,
    };
    // The type is the annotation's, which the checker knows: a tag is text.
    // Not for another typeclass: `@impl Foo<X>` on `const v: Bar<Y>` declares
    // no `Foo<Y>`. Nor from `Numeric<any>`, where only the tag says something.
    const written = annotated && isSameTypeclass(annotated, tc) ? annotated.forType : undefined;
    if (written && named && isTypeConstructor(typeChecker, named)) read.writtenType = written;
    else if (written && !(named && written.flags & ts.TypeFlags.Any)) read.forType = written;
    // 0.5 took it from the annotation only for a tag with one type that it couldn't read.
    const now = withOldReading(read, named ?? (tagArguments?.length === 1 ? written : undefined));
    return annotated ? now : this.withMembers(typeChecker, now, decl);
  }

  /** What the type beside a constant says that it is: `: Ord<number>`. */
  private readAnnotation(
    typeChecker: ts.TypeChecker,
    decl: ts.VariableDeclaration,
    annotation: Applied,
    exportName: string,
    resolvedPath: string
  ): ScannedInstance | undefined {
    const read = this.readApplied(typeChecker, annotation, exportName, resolvedPath);
    if (!read) return undefined;
    // `const x: TC<T> = derived()`: a resolver drops it when its derivation fails, as for
    // `derived<TC<T>>()`.
    const isTagged = hasImplTag(decl);
    const untagged = isTagged ? "impl-tag" : "type-annotation";
    const detectedVia = derivedCallOf(decl) ? "derived-call" : untagged;
    const now: ScannedInstance = { ...read, detectedVia, origin: decl };
    // 0.5 read an annotation with one type only, and a long tag with several only for `implicit()`.
    if (appliedName(annotation.node)!.typeArguments.length < 2) return now;
    return isTagged ? withOldReading(now, undefined) : { ...now, before: "nothing" };
  }

  /** What `applied`, a typeclass applied to its types or an alias of that, says that `exportName` is. */
  private readApplied(
    typeChecker: ts.TypeChecker,
    { node: applied, typeclass: tc }: Applied,
    exportName: string,
    resolvedPath: string
  ): Omit<ScannedInstance, "detectedVia"> | undefined {
    const { typeArguments: typeArgs } = appliedName(applied)!;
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
    if (!resolvedType && typeArgs.length === 0) return undefined;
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

/**
 * The type beside a constant, if it may be a typeclass applied to its types. Without a tag, only what
 * looks like one.
 */
function annotationOf(decl: ts.VariableDeclaration): ts.TypeNode | undefined {
  const { type } = decl;
  const applied = type && appliedName(type);
  if (!applied || hasImplTag(decl)) return applied && type;
  const { typeName, typeArguments } = applied;
  const looksLikeOne =
    ts.isTypeReferenceNode(type) &&
    ts.isIdentifier(typeName) &&
    typeArguments.length > 0 &&
    /^[A-Z][a-zA-Z0-9]*$/.test(typeName.text);
  return looksLikeOne ? type : undefined;
}

/**
 * `TC<T>` in `const x = derived<TC<T>>()`, where `derived` is imported from typesugar (`typesugar` or
 * an `@typesugar/*` package, possibly renamed): the initializer says what the constant is, so it needs
 * no tag. A `.d.ts` has `x: TC<T>` with a tag instead.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): the source as written, which has
 * the declaration and the call before the pass starts. Nothing here depends on the expansion.
 */
function derivedTypeOf(decl: ts.VariableDeclaration): ts.TypeNode | undefined {
  const [type, other] = derivedCallOf(decl)?.typeArguments ?? [];
  return type &&
    !other &&
    ts.isTypeReferenceNode(type) &&
    ts.isIdentifier(type.typeName) &&
    type.typeArguments?.length === 1
    ? type
    : undefined;
}

/**
 * Is what a module exports as `exported` a type only, so that JavaScript has no such export, nor
 * the companions, a namespace beside the type? `export type { Money }` is, and a name that leads
 * there: `export { Money } from "./money.js"`. In a declaration file `export { type Money }` says
 * what declaration emit saw, before there was a companion.
 */
export function isExportedAsType(checker: ts.TypeChecker, exported: ts.Symbol): boolean {
  const isOnlyType = (d: ts.Declaration): boolean =>
    ts.isTypeOnlyImportOrExportDeclaration(d) && !d.getSourceFile().isDeclarationFile;
  let symbol: ts.Symbol | undefined = exported;
  for (const seen = new Set<ts.Symbol>(); symbol && !seen.has(symbol); ) {
    if (symbol.declarations?.some(isOnlyType)) return true;
    if (!(symbol.flags & ts.SymbolFlags.Alias)) return false;
    seen.add(symbol);
    symbol = checker.getImmediateAliasedSymbol(symbol);
  }
  return false;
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
  /** Undefined for a type whose companion can't be read. Asked only if there is one. */
  nameOfType: () => string | undefined,
  resolvedPath: string,
  program: ts.Program | undefined,
  onFailure: ScannerCheckerFailure
): ScannedInstance[] {
  const names = deriveNamesOf(typeChecker, decl);
  const exportName = names.length > 0 ? nameOfType() : undefined;
  if (exportName === undefined) return [];
  const inDeclarationFile = decl.getSourceFile().isDeclarationFile;
  // The derive makes nothing there.
  if (!inDeclarationFile && !isDeriveExpanded(decl)) return [];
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
    const tag = tagInstantiation(memberDecl);
    const typeclass = tag && resolveTypeclassNameAt(checker, tag.base, memberDecl, program);
    if (typeclass) return typeclass;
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
