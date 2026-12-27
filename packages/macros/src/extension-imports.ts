/**
 * Which imports of a file provide `receiver.method()` as an extension: the
 * ONE decision shared by the transformer's rewrite (transformer-core
 * `scanImportsForExtension`, which adds the ambiguity report) and the
 * ExtensionMethodCall diagnostic suppression rule, which hides the
 * pre-transform TS2339 exactly when the rewrite happens. The rule used to
 * keep its own copy of the provider rules without the checks below, and
 * suppressed errors on calls the transformer then left as written (a
 * TypeError at run time).
 *
 * An import is a provider when its first parameter accepts the receiver
 * (`receiverMatchesFirstParam`), it can take the rewritten call's argument
 * count when that is known (the receiver plus the call's arguments,
 * `acceptsArgumentCount`), and it is one of (PEP-064):
 * - a function named after the method (`import { clamp }` for
 *   `(42).clamp(0, 100)`): its name says it is meant for that call;
 * - a member of an object or namespace imported by a declaration that opts
 *   in: `import * as X`, or an import carrying a line-start JSDoc
 *   `@extension` tag ({@link hasExtensionImportTag}), which covers every
 *   binding of that declaration. An ordinary method is
 *   never an extension (Scala 3): a member taking `unknown`, `any` or an
 *   unconstrained `T` accepts every receiver, so without this an imported
 *   `log.info(msg: unknown)` turned `user.info()` -- a TS2339 mistake -- into
 *   `log.info(user)`, and the shared suppression rule hid the error;
 * - a member of an imported value declared as a typeclass instance, by an
 *   `@impl` tag or `derived<TC<T>>()` (an instance is meant to supply its
 *   methods), for receivers of its own type ({@link partServed}).
 *
 * A match is used only at a call where its name is still the import binding
 * ({@link isImportExtensionInScopeAt}, applied per call by each consumer).
 *
 * In every case, never:
 * - a type-only binding (`import type`, `{ type X }`): it is erased from the
 *   emit;
 * - a member every value has from the standard library (`bind`, `call`);
 * - a `declare global` stub seen through the value's apparent type;
 * - a member provider when the receiver has a native method of that name.
 *
 * Declaration-side markers (`@extension` on a function)
 * do not qualify an object: they don't survive into a published `.d.ts`,
 * so they would make a package's objects providers in its own repo and not
 * for its users. The import site is the one place that says so.
 *
 * Reads declarations as written (pass-start source and `.d.ts`): an import
 * and what it provides exist before any pass starts, so no same-pass state
 * is involved (CLAUDE.md "Resolving things a macro just generated").
 */

import * as ts from "typescript";
import {
  aliased,
  acceptsArgumentCount,
  declaredOnceAt,
  getOrCreateWeak,
  isJSDocTagAtLineStart,
  isSyntheticNode,
  keepFor,
  receiverMatchesFirstParam,
  rewrittenArgumentCount,
  writtenImportsOf,
  type MacroContext,
  type OfferedMethod,
  type StandaloneExtensionInfo,
  declaresGlobals,
  declaringFiles,
  isDeclaredOnlyInDefaultLib,
  type TypeArguments,
  type TypeclassRef,
  TypeclassRefSet,
} from "@typesugar/core";
import { isDefaultLibMember } from "./default-lib-member.js";
import {
  functionTarget,
  memberTarget,
  sameExtensionTarget,
  type ExtensionTarget,
} from "./extension-target.js";
import type { GenericInstance } from "./generic-instance.js";
import {
  hasImplTag,
  hasLongTag,
  implTagOf,
  instanceScanner,
  isAutomatic,
  mayMakeInstances,
  wholeInstance,
  type ScannedInstance,
  type ScannerCheckerFailure,
} from "./instance-scanner.js";
import { bindingsFor, isPartOfUnion, isSameTypeByIdentity, typesToTry } from "./type-matching.js";
import {
  getTypeclassesDeclaringMethod,
  isHktTypeclass,
  isTypeclassDeclared,
} from "./typeclass-index.js";
import {
  extendedValue,
  isMethodCall,
  sugaredReceiverType,
  sugaredType,
  type RewrittenCall,
  type MethodCall,
  type SugaredTypeHost,
} from "./sugared-types.js";
import { instanceTypeclassRef } from "./typeclass-identity.js";

/** What the decision needs from its caller. */
export interface ExtensionImportEnv {
  checker: ts.TypeChecker;
  /**
   * The program (typeclass index). The transformer always has it. Without
   * one, a `TC<T>`-annotated value of an opted-in import counts as an
   * instance (it then serves only its own type), and no typeclass is HKT.
   */
  program: ts.Program | undefined;
  /** The file whose imports are read. */
  sourceFile: ts.SourceFile;
  /** A degraded checker failure, made visible (CLAUDE.md). */
  warn(node: ts.Node, message: string): void;
  /**
   * Also match an extension that would accept the receiver if the type parameters left in its type
   * were known; what is known of them is in here (`receiverMatchesFirstParam`).
   */
  standsFor?: TypeArguments;
  // remove-in 0.7.0: this, with TS9054
  /**
   * Match what 0.5 did (`receiverMatchesFirstParam`). It didn't look at entries, and took a member of
   * type `any` or `Function` for no method.
   */
  isBefore?: boolean;
  // remove-in 0.7.0: this, with TS9054
  /**
   * The receiver is `it?.last`. Its `undefined` is one of the checker's own, so for 0.5 no instance
   * of an import was for that type.
   */
  isLaterInChain?: boolean;
}

export interface ImportedExtensionMatch {
  ext: StandaloneExtensionInfo;
  importSource: string;
  ident: ts.Identifier;
  /** What the call runs, for de-duplication ({@link extensionTarget}). */
  target: ExtensionTarget | undefined;
}

const providersByMethod = new WeakMap<
  ts.Program,
  WeakMap<ts.SourceFile, Map<string, readonly ExtensionProvider[]>>
>();

/**
 * The imports of `sourceFile` that may provide `methodName` for some receiver: one of that name, or
 * whose value has such a member and may give extensions. One that the checker fails on is among them.
 */
function providersOf(
  sourceFile: ts.SourceFile,
  methodName: string,
  { checker, program }: Pick<ExtensionImportEnv, "checker" | "program">
): readonly ExtensionProvider[] {
  const find = () =>
    providersIn(sourceFile).filter(({ ident, optedIn }) => {
      if (ident.text === methodName) return true;
      try {
        const symbol = importedSymbol(checker, ident);
        // Without an opt-in, its members only count if it is an instance.
        if (!symbol || (!optedIn && !isVariable(symbol) && !mayMakeInstances(symbol))) return false;
        const hasMember = (): boolean => {
          const isIn = (t: ts.Type): boolean => {
            const member = t.getProperty(methodName);
            return !!member && !isDefaultLibMember(member, program);
          };
          if ((optedIn || isVariable(symbol)) && isIn(checker.getTypeOfSymbol(symbol))) return true;
          // A generic instance offers the methods of what it makes.
          return madeBy(checker, symbol).some(isIn) && makesInstance(symbol);
        };
        const declared = declaredOnceAt(symbol);
        if (!declared) return hasMember();
        const what = `what is declared at ${declared.place} has the member ${methodName}`;
        return keepFor(program)(what, declared.file.fileName, hasMember);
      } catch {
        // "Maybe": findImportedExtensionMatches asks again, and warns if it fails.
        return true;
      }
    });
  if (!program) return find();
  const byFile = getOrCreateWeak(providersByMethod, program, () => new WeakMap());
  const byName = getOrCreateWeak(byFile, sourceFile, () => new Map());
  let found = byName.get(methodName);
  if (!found) byName.set(methodName, (found = find()));
  return found;
}

/**
 * Could `sourceFile` have an extension `methodName` for some receiver, imported or its own? Where it
 * has none, the receiver's type needn't be asked. {@link findImportedExtensionMatches} and
 * {@link findLocalExtensionMatches} decide for one receiver.
 */
export const mayHaveExtensionNamed = (
  sourceFile: ts.SourceFile,
  methodName: string,
  env: Pick<ExtensionImportEnv, "checker" | "program">
): boolean =>
  mayHaveLocalExtension(sourceFile, methodName, env) ||
  providersOf(sourceFile, methodName, env).length > 0;

const isVariable = (symbol: ts.Symbol | undefined): boolean =>
  !!symbol && (symbol.flags & ts.SymbolFlags.Variable) !== 0;

const makesInstance = (symbol: ts.Symbol): boolean =>
  !!symbol.declarations?.some((d) => ts.isFunctionDeclaration(d) && implTagOf(d));

const importedSymbols = new WeakMap<
  ts.TypeChecker,
  WeakMap<ts.Identifier, ts.Symbol | undefined>
>();

/** What `ident`, a name that an import gives, stands for. Asked for each method name, so found once. */
function importedSymbol(checker: ts.TypeChecker, ident: ts.Identifier): ts.Symbol | undefined {
  const known = getOrCreateWeak(importedSymbols, checker, () => new WeakMap());
  if (known.has(ident)) return known.get(ident);
  const symbol = aliased(checker, checker.getSymbolAtLocation(ident));
  known.set(ident, symbol);
  return symbol;
}

const madeTypes = new WeakMap<ts.TypeChecker, WeakMap<ts.Symbol, readonly ts.Type[]>>();

/** What the function `symbol` returns, if it may be a generic instance. Found once, as above. */
const madeBy = (checker: ts.TypeChecker, symbol: ts.Symbol): readonly ts.Type[] =>
  getOrCreateWeak(
    getOrCreateWeak(madeTypes, checker, () => new WeakMap()),
    symbol,
    () =>
      mayMakeInstances(symbol)
        ? checker
            .getTypeOfSymbol(symbol)
            .getCallSignatures()
            .map((made) => made.getReturnType())
        : []
  );

/** An import that can provide extensions. */
interface ExtensionProvider {
  readonly ident: ts.Identifier;
  readonly importSource: string;
  readonly optedIn: boolean;
}

const providers = new WeakMap<ts.SourceFile, readonly ExtensionProvider[]>();

/** The names a file's imports give a value, in order. */
const providersIn = (sourceFile: ts.SourceFile): readonly ExtensionProvider[] =>
  getOrCreateWeak(providers, sourceFile, () =>
    writtenImportsOf(sourceFile).flatMap((stmt) => {
      const clause = stmt.importClause;
      // A type-only binding is erased from the emit, so a call through it
      // would throw at run time: never a provider, tag or not.
      if (!clause || clause.isTypeOnly) return [];
      const importSource = ts.isStringLiteral(stmt.moduleSpecifier)
        ? stmt.moduleSpecifier.text
        : "unknown";
      const tagged = hasExtensionImportTag(stmt);
      const { namedBindings, name } = clause;
      const found: ExtensionProvider[] = [];
      if (namedBindings && ts.isNamedImports(namedBindings)) {
        for (const spec of namedBindings.elements) {
          if (!spec.isTypeOnly) found.push({ ident: spec.name, importSource, optedIn: tagged });
        }
      }
      if (namedBindings && ts.isNamespaceImport(namedBindings)) {
        // `import * as X` is itself the opt-in.
        found.push({ ident: namedBindings.name, importSource, optedIn: true });
      }
      if (name) found.push({ ident: name, importSource, optedIn: tagged });
      return found;
    })
  );

/** The typeclass whose method the `method` of `typeclass` is: `Eq`, for the `equals` of an `Ord`. */
function declaringTypeclass(
  { checker, program }: ExtensionImportEnv,
  { symbol }: TypeclassRef,
  method: string
): TypeclassRef | undefined {
  const member = symbol && checker.getDeclaredTypeOfSymbol(symbol).getProperty(method);
  if (!member || !program) return undefined;
  const isIn = (tc: TypeclassRef): boolean =>
    !!tc.symbol?.declarations?.some((d) => member.declarations?.some((m) => m.parent === d));
  return getTypeclassesDeclaringMethod(program, method).find((c) => isIn(c.typeclass))?.typeclass;
}

/** What `instances` say of a call of their `method`: whose instance the lookup is to find. */
function offersOf(
  env: ExtensionImportEnv,
  method: string,
  instances: readonly ScannedInstance[]
): OfferedMethod | undefined {
  const { program } = env;
  const own = instances.map(instanceTypeclassRef);
  // No type of a value names what a `Functor<OptionF>` is for: such an import is called itself.
  if (!program || own.some((tc) => isHktTypeclass(program, tc))) return undefined;
  // As `extend(x).equals(y)`, which asks for an `Eq`. A type can have only an `Ord`.
  const typeclasses = new TypeclassRefSet(
    own.flatMap((tc) => declaringTypeclass(env, tc, method) ?? [])
  );
  const inheriting = own.filter((tc) => !typeclasses.has(tc));
  return { typeclasses: [...typeclasses], inheriting };
}

/** The generic instance that `ident` imports: a function with an `@impl` tag. */
function importedMaker(
  env: ExtensionImportEnv,
  ident: ts.Identifier
): (ScannedInstance & { readonly generic: GenericInstance }) | undefined {
  const { checker, program } = env;
  const symbol = importedSymbol(checker, ident);
  if (!symbol || !mayMakeInstances(symbol)) return undefined;
  const decl = symbol.declarations?.find(ts.isFunctionDeclaration);
  if (!program || !decl || !hasImplTag(decl)) return undefined;
  const warn: ScannerCheckerFailure = (node, error, what) =>
    env.warn(
      ident,
      `typesugar skipped ${what} while checking the import '${ident.text}': ${error}.`
    );
  const made = instanceScanner.scanFunction(checker, decl, ident.text, program, warn);
  return made?.generic && { ...made, generic: made.generic };
}

/**
 * The method that a generic instance offers for a receiver of its type: `box.clone()` with
 * `cloneBox<A>(C: Clone<A>): Clone<Box<A>>` imported. The function has no such member itself.
 */
function offeredByMaker(
  env: ExtensionImportEnv,
  ident: ts.Identifier,
  methodName: string,
  receiverType: ts.Type,
  argumentCount: number | undefined
): Pick<ImportedExtensionMatch, "ext" | "target"> | undefined {
  const { checker } = env;
  const made = importedMaker(env, ident);
  if (!made?.forType) return undefined;
  const { symbol } = instanceTypeclassRef(made);
  const member = symbol && checker.getDeclaredTypeOfSymbol(symbol).getProperty(methodName);
  if (!member) return undefined;
  const signatures = checker.getTypeOfSymbol(member).getCallSignatures();
  if (
    argumentCount !== undefined &&
    !signatures.some((signature) => acceptsArgumentCount(signature, argumentCount))
  ) {
    return undefined;
  }
  // `any`: asked for every value ({@link hasExtensionNamed}).
  const isFor =
    receiverType.flags & ts.TypeFlags.Any ||
    bindingsFor(checker, { type: made.forType, params: made.generic.params }, receiverType);
  const offers = isFor && offersOf(env, methodName, [made]);
  if (!offers) return undefined;
  return {
    ext: { methodName, forType: "", qualifier: ident.text, offers },
    target: functionTarget(env, member, ident),
  };
}

/**
 * Every import of `env.sourceFile` that provides `methodName` for
 * `receiverType`, in import order (see the module comment for the rules).
 * `argumentCount` is what the rewrite would pass (`rewrittenArgumentCount`),
 * or undefined when unknown.
 */
export function findImportedExtensionMatches(
  env: ExtensionImportEnv,
  methodName: string,
  receiverType: ts.Type,
  argumentCount?: number
): ImportedExtensionMatch[] {
  const { checker, sourceFile } = env;
  const matches: ImportedExtensionMatch[] = [];
  /** Instances for a union that the receiver is a part of: for a value that is narrowed from it. */
  const forWhole: ImportedExtensionMatch[] = [];
  if (!sourceFile?.statements) return matches;

  let own: ReturnType<typeof receiverOwnMember> | undefined;

  for (const { ident, importSource, optedIn } of providersOf(sourceFile, methodName, env)) {
    let ext: StandaloneExtensionInfo | undefined;
    let target: ExtensionTarget | undefined;
    let isInstance = false;
    let offers: OfferedMethod | undefined;
    let isForWhole = false;
    try {
      // Most calls are of the receiver's own method, also `ns.find(x)` with `import * as ns`. That
      // takes fewer questions than what the import's function can be called with.
      own ??= receiverOwnMember(env, methodName, receiverType);
      if (own.hasNativeMethod) continue;
      ext = checkImportedSymbolForExtension(
        checker,
        ident,
        methodName,
        receiverType,
        env.program,
        argumentCount,
        env
      );
      if (!ext) {
        const made =
          !own.hasNativeMember &&
          offeredByMaker(env, ident, methodName, receiverType, argumentCount);
        if (made) matches.push({ ...made, importSource, ident });
        continue;
      }
      if (ext.qualifier !== undefined) {
        // A member of an imported object never replaces a native member,
        // callable or not.
        if (own.hasNativeMember) continue;
        const instances = importedInstances(env, ident);
        // Not opted in: only an instance that typesugar may use by itself
        // supplies its members. A `derived<TC<T>>()` counts here as in its
        // published `.d.ts`, where it has a tag.
        if (!optedIn && !instances?.some(isAutomatic)) continue;
        const served = instances ? partServed(env, instances, receiverType) : "all";
        if (!served) continue;
        // The lookup has the type that the receiver is narrowed from, and says if there is none.
        isForWhole = !optedIn && served === "part";
        isInstance = instances !== undefined && instances.length > 0;
        if (!optedIn) offers = offersOf(env, methodName, instances ?? []);
      }
      if (own.hasEntry && !isInstance) continue;
      target = extensionTarget(env, ident, ext, isInstance);
    } catch (error) {
      env.warn(
        ident,
        `typesugar could not check whether the import '${ident.text}' provides '.${methodName}()' ` +
          `(${error}); it is not used as an extension provider.`
      );
      continue;
    }
    const found = isForWhole ? forWhole : matches;
    found.push({ ext: offers ? { ...ext, offers } : ext, importSource, ident, target });
  }
  if (matches.length === 0) matches.push(...forWhole);
  // The lookup decides between all that offer it.
  const offers = matches.flatMap(({ ext }) => ext.offers ?? []);
  const all: OfferedMethod = {
    typeclasses: [...new TypeclassRefSet(offers.flatMap((o) => o.typeclasses))],
    inheriting: [...new TypeclassRefSet(offers.flatMap((o) => o.inheriting))],
  };
  return matches.map((m) => (m.ext.offers ? { ...m, ext: { ...m.ext, offers: all } } : m));
}

// remove-in 0.7.0: from here to importedInstanceBefore, with TS9054
/** An instance that the file imports by name. */
interface ImportedInstance {
  readonly typeclass: TypeclassRef;
  readonly exportName: string;
  readonly declaration: ts.VariableDeclaration;
}

/** What a call of a method runs that no lookup finds: `label`, or `format.label`. */
export interface CalledExtension {
  readonly name: string;
  /** Where it is the method of an instance. */
  readonly instance?: ImportedInstance;
}

/**
 * The extension that `x.label()` at `at` calls, for an `x` of `receiverType`: the file's own first,
 * then an import's. The rewrite reports what is wrong with it. If `env.isBefore`, the one that 0.5
 * called, which took other instances of the imports, and refused the call of an instance's method
 * that a function also was.
 */
export function calledExtension(
  env: ExtensionImportEnv,
  at: ts.Node,
  methodName: string,
  receiverType: ts.Type,
  argumentCount: number | undefined
): CalledExtension | "ambiguous" | undefined {
  const asked = [methodName, receiverType, argumentCount] as const;
  const nameOf = ({ qualifier }: StandaloneExtensionInfo): string =>
    qualifier === undefined ? methodName : `${qualifier}.${methodName}`;
  const location = ts.getParseTreeNode(at) ?? env.sourceFile;
  const own = chooseExtensionMatch(findLocalExtensionMatches(env, location, ...asked)).match;
  if (own) return { name: nameOf(own.ext) };
  const instanceOf = (ident: ts.Identifier): ImportedInstance | undefined => {
    const [instance] = importedInstances(env, ident) ?? [];
    const { origin } = instance ?? {};
    if (!origin || !ts.isVariableDeclaration(origin)) return undefined;
    const typeclass = instanceTypeclassRef(instance);
    return { typeclass, exportName: ident.text, declaration: origin };
  };
  // A parameter or a local of the import's name can hide it at the call.
  const isInScope = (qualifier: string | undefined): boolean =>
    isImportExtensionInScopeAt(env.checker, location, { methodName, forType: "", qualifier });
  const matches = findImportedExtensionMatches(env, ...asked).map((match) => ({
    ...match,
    instance: match.ext.qualifier === undefined ? undefined : instanceOf(match.ident),
  }));
  if (env.isBefore) {
    const instance = importedInstanceBefore(env, ...asked);
    const others = matches.filter((m) => !m.instance && !m.ext.offers);
    const { match, ambiguous } = chooseExtensionMatch(others);
    if (instance ? match : ambiguous) return "ambiguous";
    if (!isInScope(instance?.exportName ?? match?.ext.qualifier)) return undefined;
    if (instance) return { name: `${instance.exportName}.${methodName}`, instance };
    return match && { name: nameOf(match.ext) };
  }
  const { match } = chooseExtensionMatch(matches.filter((m) => isInScope(m.ext.qualifier)));
  // One that only offers the method is for the lookup.
  if (!match || match.ext.offers) return undefined;
  return { name: nameOf(match.ext), instance: match.instance };
}

/**
 * The imported instance whose `methodName` 0.5 called for a receiver of `receiverType`: the first
 * with a long tag, or a tag on its import, that is for the type, or for a union that has all of it.
 */
function importedInstanceBefore(
  env: ExtensionImportEnv,
  methodName: string,
  receiverType: ts.Type,
  argumentCount: number | undefined
): ImportedInstance | undefined {
  const { checker, sourceFile } = env;
  if (env.isLaterInChain) return undefined;
  if (receiverOwnMember(env, methodName, receiverType).hasNativeMember) return undefined;
  const parts = receiverType.isUnion() ? receiverType.types : [receiverType];
  // `"a"` was a `string`, and `"a" | undefined` was itself.
  const isLiteral = parts.every((part) => part.flags & ts.TypeFlags.Literal);
  const receiver = isLiteral ? checker.getBaseTypeOfLiteralType(receiverType) : receiverType;
  const isAmong = (type: ts.Type, types: readonly ts.Type[]): boolean =>
    types.some((t) => isSameTypeByIdentity(checker, type, t, 0));
  const serves = ({ forType }: ScannedInstance): boolean =>
    !!forType &&
    (isAmong(receiver, [forType]) ||
      (forType.isUnion() &&
        (receiver.isUnion() ? receiver.types : [receiver]).every((t) =>
          isAmong(t, forType.types)
        )));
  for (const { ident, optedIn } of providersOf(sourceFile, methodName, env)) {
    const instance = importedInstances(env, ident)?.find(
      (one) => (optedIn || (!!one.origin && hasLongTag(one.origin))) && serves(one)
    );
    const declaration = instance?.origin;
    if (!declaration || !ts.isVariableDeclaration(declaration)) continue;
    const isFor = checkImportedSymbolForExtension(
      checker,
      ident,
      methodName,
      receiverType,
      env.program,
      argumentCount,
      env
    );
    if (!isFor) continue;
    const typeclass = instanceTypeclassRef(instance);
    return { typeclass, exportName: ident.text, declaration };
  }
  return undefined;
}

/**
 * The receiver's own `methodName` member, as the extension decisions see it:
 * whether it has one (a `declare global` stub doesn't count), whether that
 * member is callable, and without one whether an entry is a method
 * ({@link hasMethodEntry}), which comes before an extension but not before an
 * instance. Shared by the import and same-file decisions.
 */
function receiverOwnMember(
  env: ExtensionImportEnv,
  methodName: string,
  receiverType: ts.Type
): { hasNativeMember: boolean; hasNativeMethod: boolean; hasEntry: boolean } {
  // A receiver's OWN method (e.g. Array.prototype.map) must never be
  // redirected to an import: an imported typeclass instance like
  // `parCombinePromise` has a `map(fa, f)` whose first parameter accepts an
  // array, and `arr.map(f)` was being rewritten to
  // `parCombinePromise.map(arr, f)`. Nor to a bare imported function named
  // after the method, when the receiver's own member is callable: the
  // guide's resolution order puts the native property first, and
  // `import { match } from "ts-pattern"` (or typesugar's `match` macro) took
  // over every neverthrow `result.match(onOk, onErr)` in the file
  // (neverthrow case study F12). A bare function may still stand in for a
  // member that can't be called: `range.step(5)` → `step(range, 5)` where
  // `step` is a number field.
  // A `declare global` extension stub (std's `interface Number { clamp }`)
  // is not a native method: it exists only so the call type-checks.
  // The check uses the receiver with `null | undefined` removed: for
  // `host.directoryExists?.bind(host)` the receiver is `F | undefined`, and a
  // union only has the properties of ALL its members, so `bind` was "not
  // native" and the call was offered to every import's `.bind`.
  const { checker, sourceFile } = env;
  let own: ts.Symbol | undefined;
  try {
    own = ownMember(checker, receiverType, methodName);
  } catch {
    // getApparentType can throw on an unusual receiver; the type's own
    // property table is the same question without it (no degradation).
    own = receiverType.getProperty(methodName);
  }
  const hasNativeMember = own !== undefined && !isGlobalAugmentationStub(own);
  let hasNativeMethod = false;
  let hasEntry = false;
  try {
    if (!own) {
      hasEntry = !env.isBefore && hasMethodEntry(checker, receiverType, methodName);
    } else if (hasNativeMember) {
      hasNativeMethod =
        (own.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Function)) !== 0 ||
        isMethod(checker, receiverType, own, env.isBefore);
    }
  } catch (error) {
    // Can't tell: treat the member as a method, so the receiver keeps it.
    hasNativeMethod = true;
    env.warn(
      sourceFile,
      `typesugar could not check whether '.${methodName}' is callable on its receiver ` +
        `(${error}); no imported '${methodName}' replaces it.`
    );
  }
  return { hasNativeMember, hasNativeMethod, hasEntry };
}

function ownMember(checker: ts.TypeChecker, type: ts.Type, name: string): ts.Symbol | undefined {
  return checker.getPropertyOfType(checker.getApparentType(checker.getNonNullableType(type)), name);
}

/**
 * The types of the entries of a `type` whose key can be `name`: `V` for a `Record<string, V>`, and
 * nothing for ``{ [key: `data-${string}`]: V }`` and `label`.
 */
export function entriesNamed(checker: ts.TypeChecker, type: ts.Type, name: string): ts.Type[] {
  const key = checker.getStringLiteralType(name);
  return checker
    .getIndexInfosOfType(checker.getApparentType(checker.getNonNullableType(type)))
    .filter(({ keyType }) => checker.isTypeAssignableTo(key, keyType))
    .map((entry) => entry.type);
}

/**
 * Does an index signature of `type` give a method `name`, as that of `Record<string, () => void>`
 * does? Not one of type `any`: it doesn't say that there is a method, and `row.mapValues(f)` on a
 * `Record<string, any>` of data means the extension.
 */
function hasMethodEntry(checker: ts.TypeChecker, type: ts.Type, name: string): boolean {
  return entriesNamed(checker, type, name).some(
    (entry) => (entry.flags & ts.TypeFlags.Any) === 0 && isCallable(checker, entry)
  );
}

/** Can the member `own` of a `receiver` be called? */
function isMethod(
  checker: ts.TypeChecker,
  receiver: ts.Type,
  own: ts.Symbol,
  // remove-in 0.7.0: this, with TS9054
  isBefore = false
): boolean {
  const type = checker.getTypeOfSymbol(own);
  const target = checker.getNonNullableType(receiver);
  // TypeScript makes one member of type `any` of a number in one part of a union, and an entry of
  // type `any` in another. Neither is a method.
  if (type.flags & ts.TypeFlags.Any && target.isUnion()) {
    return !isBefore && target.types.some((part) => hasOwnMethod(checker, part, own.name));
  }
  return isCallable(checker, type, isBefore);
}

function isCallable(
  checker: ts.TypeChecker,
  member: ts.Type,
  // remove-in 0.7.0: this, with TS9054
  /** 0.5 took a member of type `any` or `Function` for no method. */
  isBefore = false
): boolean {
  const type = checker.getNonNullableType(member);
  if (type.getCallSignatures().length > 0) return true;
  // For a union of unrelated function types, when every member is callable: it
  // has no call signatures of its own.
  return (type.isUnion() ? type.types : [type]).every(
    (t) => t.getCallSignatures().length > 0 || (!isBefore && isUntypedFunction(checker, t))
  );
}

/**
 * Does TypeScript let `type`, which has no call signature, be called with anything? By its own rule:
 * `any`, and what is assignable to the global `Function` and is no class.
 */
function isUntypedFunction(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (type.flags & ts.TypeFlags.Any) return true;
  // `null` too: without `strictNullChecks` it is assignable to everything.
  const { Never, Null, Undefined } = ts.TypeFlags;
  if (type.flags & (Never | Null | Undefined) || type.getConstructSignatures().length > 0) {
    return false;
  }
  const symbol = checker.resolveName("Function", undefined, ts.SymbolFlags.Interface, false);
  return !!symbol && checker.isTypeAssignableTo(type, checker.getDeclaredTypeOfSymbol(symbol));
}

/**
 * Has a value of `type` a method `name` of its own, which no extension replaces? By the test that
 * the extension decisions use ({@link receiverOwnMember}): a field that can't be called is none.
 */
export function hasOwnMethod(checker: ts.TypeChecker, type: ts.Type, name: string): boolean {
  if (!ownMember(checker, type, name)) return hasMethodEntry(checker, type, name);
  return declaresMethod(checker, type, name);
}

/** Does `type` declare a method `name`? An entry isn't one: an instance that fits comes before it. */
export function declaresMethod(checker: ts.TypeChecker, type: ts.Type, name: string): boolean {
  const own = ownMember(checker, type, name);
  return !!own && !isGlobalAugmentationStub(own) && isMethod(checker, type, own);
}

// remove-in 0.7.0: this, with TS9054
/**
 * Has a value of `type` a method `name` of its own that 0.5 took for none: an entry, or a member of
 * type `any` or `Function`? 0.5 called an extension of that name instead.
 */
export function isMethodOnlyNow(checker: ts.TypeChecker, type: ts.Type, name: string): boolean {
  if (!hasOwnMethod(checker, type, name)) return false;
  const own = ownMember(checker, type, name);
  return !own || !isMethod(checker, type, own, true);
}

/**
 * May a value of `type` have a method `name` itself: one that the type declares, or an entry? Then
 * the call is of that where no instance and no extension fits, which is no error.
 */
export function mayHaveMethod(checker: ts.TypeChecker, type: ts.Type, name: string): boolean {
  return declaresMethod(checker, type, name) || mayHaveMethodEntry(checker, type, name);
}

/**
 * May `name` be an entry of a `type` that can be called: `lib.equals(1)` for a `Record<string, any>`?
 * Unlike for {@link hasMethodEntry}, one of type `any` counts.
 */
export function mayHaveMethodEntry(checker: ts.TypeChecker, type: ts.Type, name: string): boolean {
  return entriesNamed(checker, type, name).some((entry) => isCallable(checker, entry));
}

/** Has an array, a string or another of the common built-in values a method `name`? */
export function isBuiltInMethod(checker: ts.TypeChecker, name: string): boolean {
  return ["Array", "String", "Number", "Map", "Set", "Promise"].some((type) => {
    const symbol = checker.resolveName(type, undefined, ts.SymbolFlags.Interface, false);
    return symbol && hasOwnMethod(checker, checker.getDeclaredTypeOfSymbol(symbol), name);
  });
}

/**
 * The match the rewrite uses among `matches` (all the imports that provide one
 * call, or all the file's own `@extension` declarations that do, in source
 * order): the only one; the first when they share a qualifier, or when all are
 * instances that only offer the method; the
 * bare function when every match is the same function reached two ways
 * (`import { head }` and `import * as std`). Otherwise the call is ambiguous:
 * the rewrite reports an error and uses the first. The one rule for this,
 * shared by the rewrite (`scanImportsForExtension`, `resolveLocalExtension`)
 * and {@link extensionImportUses}.
 */
export function chooseExtensionMatch<M extends Pick<ImportedExtensionMatch, "ext" | "target">>(
  matches: readonly M[]
): { match: M | undefined; ambiguous: boolean } {
  if (matches.length <= 1) return { match: matches[0], ambiguous: false };
  // Instances that only offer the method: the lookup says which one is called.
  if (matches.every((m) => m.ext.offers)) return { match: matches[0], ambiguous: false };
  if (new Set(matches.map((m) => m.ext.qualifier ?? "")).size === 1) {
    return { match: matches[0], ambiguous: false };
  }
  const first = matches[0].target;
  if (first && matches.every((m) => m.target && sameExtensionTarget(m.target, first))) {
    return {
      match:
        matches.find((m) => m.ext.qualifier === undefined) ??
        // An import with `@extension` names what is called.
        matches.find((m) => !m.ext.offers) ??
        matches[0],
      ambiguous: false,
    };
  }
  return { match: matches[0], ambiguous: true };
}

/** A call that an extension may be meant by: `p.same(q)`, also where it is written `same(p, q)`. */
export interface ExtensionCallSite {
  readonly method: string;
  /** `p` counts too. Undefined with a spread argument. */
  readonly argumentCount: number | undefined;
  /** Where a name means what it means in the call. */
  readonly at: ts.Node;
}

export function extensionCallSite(call: MethodCall): ExtensionCallSite {
  const { text: method } = call.expression.name;
  return { method, argumentCount: rewrittenArgumentCount(call), at: call };
}

/** The extension calls of a file ({@link extensionCallsOf}). */
export interface ExtensionCalls {
  /** For the type an expression has once the extension calls in it are rewritten. */
  readonly types: SugaredTypeHost;
  /** The imports that provide the method of `call` for a receiver of the type, in import order. */
  importedFor(call: ExtensionCallSite, receiverType: ts.Type): ImportedExtensionMatch[];
  /** The file's own declarations that do, which come before the imports. */
  localFor(call: ExtensionCallSite, receiverType: ts.Type): LocalExtensionMatch[];
  /** Does the import still have its name at `call`? */
  inScope(call: ExtensionCallSite, match: ImportedExtensionMatch): boolean;
}

/**
 * Which extensions the method calls of `env.sourceFile` are for, by the choices of the rewrite
 * and with no macro context. Typeclass method sugar isn't known here.
 */
export function extensionCallsOf(env: ExtensionImportEnv): ExtensionCalls {
  const { checker } = env;
  // Memoized per receiver type, method and argument count (as the
  // transformer's importExtensionCache).
  const matchCache = new Map<ts.Type, Map<string, ImportedExtensionMatch[]>>();
  const importedFor = (
    { method, argumentCount }: ExtensionCallSite,
    receiverType: ts.Type
  ): ImportedExtensionMatch[] => {
    const key = `${method}/${argumentCount ?? "..."}`;
    let byMethod = matchCache.get(receiverType);
    if (!byMethod) matchCache.set(receiverType, (byMethod = new Map()));
    let found = byMethod.get(key);
    if (!found)
      byMethod.set(
        key,
        (found = findImportedExtensionMatches(env, method, receiverType, argumentCount))
      );
    return found;
  };
  const localFor = (
    { method, argumentCount, at }: ExtensionCallSite,
    receiverType: ts.Type
  ): LocalExtensionMatch[] =>
    findLocalExtensionMatches(env, at, method, receiverType, argumentCount);
  const inScope = ({ at }: ExtensionCallSite, m: ImportedExtensionMatch): boolean =>
    isImportExtensionInScopeAt(checker, at, m.ext);
  const isOfTypeclass = (method: string): boolean =>
    !env.program || getTypeclassesDeclaringMethod(env.program, method).length > 0;
  /** The call as the rewrite has it: this file's own extensions come first. */
  const rewrittenCall = (node: MethodCall, receiverType: ts.Type): RewrittenCall | undefined => {
    const call = extensionCallSite(node);
    // `extend(p).show()` calls an instance, which only the macro finds.
    if (extendedValue(checker, node.expression.expression) && isOfTypeclass(call.method)) return {};
    const local = chooseExtensionMatch(localFor(call, receiverType)).match;
    const imported = local
      ? undefined
      : chooseExtensionMatch(importedFor(call, receiverType)).match;
    if (imported && !inScope(call, imported)) return undefined;
    const ext = (local ?? imported)?.ext;
    const provider = local?.declaration.name ?? imported?.ident;
    if (!ext || !provider) return undefined;
    const providerType = checker.getTypeOfSymbolAtLocation(
      checker.getSymbolAtLocation(provider)!,
      provider
    );
    return {
      signatures: extensionCallSignatures(checker, call, ext, providerType, receiverType),
      isLocal: local !== undefined,
    };
  };
  const types: SugaredTypeHost = {
    checker,
    options: env.program?.getCompilerOptions(),
    warn: env.warn,
    rewrittenCall,
    found: new Map(),
  };
  return { types, importedFor, localFor, inScope };
}

/** Which import bindings of a file serve extension calls in it ({@link extensionImportUses}). */
export interface ExtensionImportUses {
  /** Bindings whose MEMBER some call resolves to (`log` for `user.info()` → `log.info(user)`). */
  asMember: ReadonlySet<ts.Identifier>;
  /** Bindings called as a function named after the method (`clamp` for `n.clamp()`). */
  asFunction: ReadonlySet<ts.Identifier>;
  /** The file's own `@extension` declarations (function, object or namespace) that some call uses. */
  own: ReadonlySet<ts.Symbol>;
}

/**
 * The import bindings and the own `@extension` declarations of
 * `env.sourceFile` that serve at least one `recv.method()` call in it, for the
 * ExtensionImport suppression rule (TypeScript doesn't count an extension call
 * as a use of what provides it).
 *
 * Each call is decided by {@link findImportedExtensionMatches} and
 * {@link chooseExtensionMatch}, as the rewrite decides it; only calls whose
 * method name an import could provide (a binding's own name, or a property
 * of its value) are asked. A receiver the checker can't type because it is
 * itself an extension call (`(1).to(5).reversed().toArray()`) gets the
 * provider's return type, as the rewrite recovers it; a receiver still
 * `any` or `never` is skipped, as the rewrite skips it. Calls in a scope opted
 * out of extensions (`isOptedOut`) are skipped: the rewrite leaves them.
 * An own declaration is decided by {@link findLocalExtensionMatches} and the
 * same {@link chooseExtensionMatch}.
 * Not modelled: a same-file `@extension` function the rewrite prefers over
 * an import (the live registry is the transformer's), so an import that
 * loses to one still counts as used.
 *
 * Reads the file as written (pass-start source): the calls and imports exist
 * before any pass starts (CLAUDE.md "Resolving things a macro just
 * generated"). A checker failure on one call is warned and that call skipped.
 */
export function extensionImportUses(
  env: ExtensionImportEnv,
  isOptedOut: (call: ts.CallExpression) => boolean = () => false
): ExtensionImportUses {
  const { checker, sourceFile } = env;
  const asMember = new Set<ts.Identifier>();
  const asFunction = new Set<ts.Identifier>();
  const own = new Set<ts.Symbol>();
  const candidates = new Set<string>();
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    for (const ident of importClauseBindings(stmt.importClause)) {
      candidates.add(ident.text);
      try {
        const sym = checker.getSymbolAtLocation(ident);
        if (!sym) continue;
        for (const prop of checker.getTypeOfSymbol(sym).getProperties()) {
          candidates.add(prop.name);
        }
        const made = importedMaker(env, ident);
        const typeclass = made && instanceTypeclassRef(made).symbol;
        for (const prop of typeclass
          ? checker.getDeclaredTypeOfSymbol(typeclass).getProperties()
          : []) {
          candidates.add(prop.name);
        }
      } catch (error) {
        env.warn(
          ident,
          `typesugar could not read the members of the import '${ident.text}' (${error}); ` +
            `extension calls through them are not counted as uses of it.`
        );
      }
    }
  }
  if (candidates.size === 0 && localExtensionDeclarations(sourceFile).length === 0)
    return { asMember, asFunction, own };

  const calls = extensionCallsOf(env);
  const { types: host, importedFor: matchesFor, localFor: localMatchesFor, inScope } = calls;
  /**
   * The type of the receiver of `call` as the rewrite recovers it (the same walk,
   * {@link sugaredType}). The walk here doesn't know typeclass method sugar,
   * which the rewrite does (`p.clone().shout()`). Where it stops at a method call
   * whose method is not a member of ITS receiver, that may be why, and
   * the receiver's own type (an error type, which every extension accepts)
   * is returned: every match then counts, so `check` doesn't fail on
   * code the build compiles (it may hide a real unused import there).
   *
   * Otherwise a receiver that is still `any`/`never` has no type here, as the
   * rewrite skips it (`isTypeReliable`): `any` accepts every first
   * parameter, so a declared `any` value (`JSON.parse(s).info()`) would
   * make every provider "used".
   */
  const receiverOf = (call: MethodCall): { type: ts.Type; isKnown: boolean } | undefined => {
    const receiver = call.expression.expression;
    const { type, unknown } = sugaredReceiverType(host, call);
    if (type) return { type, isKnown: true };
    if (!isMethodCall(unknown)) return undefined;
    const on = sugaredType(host, unknown.expression.expression).type;
    if (!on || checker.getApparentType(on).getProperty(unknown.expression.name.text)) {
      return undefined;
    }
    return { type: checker.getTypeAtLocation(receiver), isKnown: false };
  };

  /**
   * Add the imports the rewrite calls for `call`: the first match, unless a
   * local shadows it at the call (the rewrite then leaves the call). When
   * the call is ambiguous, an error is reported on it and every candidate
   * in scope counts, so the unused report doesn't pile on. So do all that only
   * offer the method: the lookup can choose any of them.
   */
  const addImported = (call: MethodCall): void => {
    const receiver = receiverOf(call);
    if (!receiver) return;
    const site = extensionCallSite(call);
    const matches = matchesFor(site, receiver.type);
    const { match, ambiguous } = chooseExtensionMatch(matches);
    const isTheOne = match && !match.ext.offers && !ambiguous && receiver.isKnown;
    for (const m of isTheOne ? [match] : matches) {
      if (inScope(site, m)) (m.ext.qualifier === undefined ? asFunction : asMember).add(m.ident);
    }
  };

  /** Add the own declaration `call` uses, by the receiver's type as {@link receiverOf} has it. */
  const addOwn = (call: MethodCall): void => {
    const receiver = receiverOf(call);
    if (!receiver) return;
    const matches = localMatchesFor(extensionCallSite(call), receiver.type);
    // As for the imports: every candidate counts when the call is ambiguous,
    // which is an error of its own.
    const { match, ambiguous } = chooseExtensionMatch(matches);
    for (const { declaration } of match && !ambiguous ? [match] : matches) {
      const symbol = checker.getSymbolAtLocation(declaration.name);
      // A call inside the declaration doesn't keep it alive. TypeScript says
      // the same of `f()` in `f`, but counts `Ops.f()` in a `const Ops`.
      if (symbol && !ts.findAncestor(call, (n) => !!symbol.declarations?.some((d) => d === n)))
        own.add(symbol);
    }
  };

  const visit = (node: ts.Node): void => {
    if (isMethodCall(node) && !isOptedOut(node)) {
      const callee = node.expression;
      try {
        if (mayHaveLocalExtension(sourceFile, callee.name.text, env)) addOwn(node);
        if (candidates.has(callee.name.text)) addImported(node);
      } catch (error) {
        env.warn(
          callee,
          `typesugar could not check whether '.${callee.name.text}()' is an extension call ` +
            `(${error}); it is not counted as a use of what provides it.`
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { asMember, asFunction, own };
}

/** Every name an import clause binds (default, namespace and named). */
export function importClauseBindings(clause: ts.ImportClause): ts.Identifier[] {
  const out: ts.Identifier[] = [];
  if (clause.name) out.push(clause.name);
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamespaceImport(bindings)) out.push(bindings.name);
  if (bindings && ts.isNamedImports(bindings))
    for (const el of bindings.elements) out.push(el.name);
  return out;
}

/**
 * The `@extension` tags on `sourceFile`'s imports that did nothing in this
 * transform: no named or default binding of the tagged declaration was the
 * qualifier of an extension call the rewrite emitted (`usedQualifiers`,
 * recorded by the transformer as it rewrites: live same-pass state, read
 * after the whole file has been visited). The qualifiers are names, which
 * identify the binding: the rewrite records only calls through an import,
 * and uses one only where its name at the call is that import binding
 * ({@link isImportExtensionInScopeAt}). A function named after the method,
 * or an `import * as X` namespace, needs no tag, so their use doesn't count.
 * Reported as a warning, like an inactive `@derive` (audit F23): a tag that
 * silently does nothing is worse than one that says so.
 */
export function inactiveExtensionImportTags(
  sourceFile: ts.SourceFile,
  usedQualifiers: ReadonlySet<string>
): ts.JSDocTag[] {
  const out: ts.JSDocTag[] = [];
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    const tag = extensionImportTag(stmt);
    if (!tag) continue;
    // Named and default bindings: a namespace import needs no tag.
    const named = importClauseBindings(stmt.importClause).filter(
      (b) => !ts.isNamespaceImport(b.parent)
    );
    if (!named.some((b) => usedQualifiers.has(b.text))) out.push(tag);
  }
  return out;
}

/**
 * The signatures that an extension call can be made with: those of `ext`, a
 * member of the value whose type is `calleeValueType` or that value itself, that
 * take the receiver and as many arguments as the call has (any number with a spread
 * argument). One without type parameters comes first, as all of its return type
 * is known. What the call returns is for `resultOfCall` to say. Shared by the rewrite's chain recovery
 * (transformer-core `rewrittenExtensionCall`) and {@link extensionImportUses}, so
 * both pick the same overload.
 */
export function extensionCallSignatures(
  checker: ts.TypeChecker,
  { argumentCount, at }: ExtensionCallSite,
  ext: StandaloneExtensionInfo,
  calleeValueType: ts.Type,
  receiverType: ts.Type
): readonly ts.Signature[] {
  let fnType = calleeValueType;
  if (ext.qualifier !== undefined) {
    const prop = fnType.getProperty(ext.methodName);
    if (!prop) return [];
    fnType = checker.getTypeOfSymbolAtLocation(prop, at);
  }
  const sigs = fnType
    .getCallSignatures()
    .filter(
      (sig) =>
        (argumentCount === undefined || acceptsArgumentCount(sig, argumentCount)) &&
        receiverMatchesFirstParam(checker, receiverType, sig)
    );
  const plain = sigs.find((sig) => !sig.getTypeParameters()?.length);
  return plain ? [plain, ...sigs.filter((sig) => sig !== plain)] : sigs;
}

/**
 * Does the import extension `ext` (a {@link findImportedExtensionMatches}
 * result) still name the import at `location`? The rewrite emits
 * `log.info(user)` / `shout(s)` at the call site, so a local that shadows
 * the import there (`function f() { const log = {...}; user.info(); }`)
 * would be called instead. The name in scope at `location` must be declared
 * by an import (the binding itself; an import has no other declarations of
 * that name in a module). A synthetic `location` is outside the checker's
 * contract (CLAUDE.md) and answers true: it has no scope of its own and the
 * file's top level has the import. Shared by the rewrite, the
 * ExtensionMethodCall rule and {@link extensionImportUses}. Checker failures
 * propagate to the caller.
 */
export function isImportExtensionInScopeAt(
  checker: ts.TypeChecker,
  location: ts.Node,
  ext: StandaloneExtensionInfo
): boolean {
  if (isSyntheticNode(location)) return true;
  // A node with no parent chain (rebuilt by `factory.update*`) has no scope
  // the checker can be asked about either; the file's top level has the import.
  const sf = location.getSourceFile() as ts.SourceFile | undefined;
  if (!sf) return true;
  const rootName = ext.qualifier ?? ext.methodName;
  // Cheap first: only a non-import declaration of that name somewhere in the
  // file can shadow the import.
  if (!nonImportDeclaredNames(sf).has(rootName)) return true;
  const sym = checker.resolveName(
    rootName,
    location,
    ts.SymbolFlags.Value | ts.SymbolFlags.Alias,
    false
  );
  return (
    sym?.declarations?.some(
      (d) => ts.isImportSpecifier(d) || ts.isImportClause(d) || ts.isNamespaceImport(d)
    ) ?? false
  );
}

const declaredNamesCache = new WeakMap<ts.SourceFile, ReadonlySet<string>>();
/**
 * Every name a non-import declaration of `sf` binds, at any depth (variables
 * and binding patterns, parameters, functions, classes, enums, namespaces,
 * `import x =`). Syntax only, and a superset: a name in it may shadow an
 * import somewhere, which the caller then asks the checker about.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): a scan of the
 * file as parsed, cached per SourceFile. A declaration a macro synthesizes
 * mid-pass is not in it; that is safe here, since the question is whether
 * the USER's code shadows an import at a call the user wrote, and the
 * checker (the slow path) can't see synthesized declarations either.
 */
function nonImportDeclaredNames(sf: ts.SourceFile): ReadonlySet<string> {
  let names = declaredNamesCache.get(sf);
  if (names) return names;
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isBindingElement(node) ||
        ts.isParameter(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node) ||
        ts.isImportEqualsDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      found.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  declaredNamesCache.set(sf, (names = found));
  return names;
}

/**
 * A declaration of a file that supplies extension methods in that same file:
 * a module-level function (or function-valued `const`), or a namespace or
 * `const` object of functions, marked `@extension` (decorator or line-start
 * JSDoc tag). Found from the file as written, see
 * {@link localExtensionDeclarations}.
 */
export interface LocalExtensionDeclaration {
  /** A FunctionDeclaration, VariableDeclaration or ModuleDeclaration. */
  declaration: ts.Declaration;
  /** The declaration's name. */
  name: ts.Identifier;
  /**
   * An object or namespace whose members are the extensions (`NumOps.clamp(n)`
   * for `n.clamp()`). Unset when the syntax doesn't say what a `const` holds
   * (`Object.freeze({ … })`, a `declare const`): the checker decides at the call.
   */
  isObject?: boolean;
  /**
   * The names of an `@extension` namespace's exported functions, or of the
   * properties of a `const`'s object literal. Unset when not known from the
   * syntax (a spread or computed property).
   */
  members?: ReadonlySet<string>;
}

const localExtensionCache = new WeakMap<ts.SourceFile, readonly LocalExtensionDeclaration[]>();

/** Is `node` marked `@extension`, with a JSDoc tag at a real tag position? */
export function hasExtensionMarker(node: ts.Node): boolean {
  return ts
    .getJSDocTags(node)
    .some((t) => t.tagName.text === "extension" && isJSDocTagAtLineStart(t));
}

/**
 * The `@extension` declarations of `sf` (PEP-060 D2): its module-level
 * functions, function-valued `const`s, `const` objects and namespaces marked
 * `@extension`, at the top level or inside a namespace.
 *
 * These are the only extensions a file gets without importing them, and only
 * in that file: another file gets an extension by importing the function
 * (or, for an object, by an import carrying the `@extension` tag; PEP-064),
 * never through a table keyed by the method's name.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): derived from
 * the declarations as written, which exist before any pass starts, and cached
 * per SourceFile; nothing is registered while a file is transformed, so the
 * order files are transformed in doesn't matter.
 */
export function localExtensionDeclarations(
  sf: ts.SourceFile
): readonly LocalExtensionDeclaration[] {
  const cached = localExtensionCache.get(sf);
  if (cached) return cached;
  const found: LocalExtensionDeclaration[] = [];
  const scan = (statements: readonly ts.Statement[]) => {
    for (const stmt of statements) {
      if (ts.isFunctionDeclaration(stmt)) {
        if (stmt.name && hasExtensionMarker(stmt)) {
          found.push({ declaration: stmt, name: stmt.name, isObject: false });
        }
      } else if (ts.isVariableStatement(stmt)) {
        const marked = hasExtensionMarker(stmt);
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && (marked || hasExtensionMarker(decl))) {
            const shape = variableShape(decl);
            if (shape) found.push({ declaration: decl, name: decl.name, ...shape });
          }
        }
      } else if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name)) {
        const body = stmt.body;
        if (!body || !ts.isModuleBlock(body)) continue;
        if (hasExtensionMarker(stmt)) {
          const members = new Set<string>();
          for (const m of body.statements) {
            if (ts.isFunctionDeclaration(m) && m.name && hasExportModifierFlag(m)) {
              members.add(m.name.text);
            }
          }
          found.push({ declaration: stmt, name: stmt.name, isObject: true, members });
        }
        scan(body.statements);
      }
    }
  };
  scan(sf.statements);
  localExtensionCache.set(sf, found);
  return found;
}

/**
 * What is wrong with an `@extension` variable that is not a function, or
 * undefined for a `const` object with at least one function that takes a
 * receiver. The rewrite reads the same declaration (`variableShape`).
 */
export function extensionObjectProblem(
  ctx: Pick<MacroContext, "typeChecker" | "program">,
  target: ts.VariableDeclaration,
  type: ts.Type
): string | undefined {
  const name = (target.name as ts.Identifier).text;
  const functions = type
    .getProperties()
    // An array's or a Date's own methods are not extensions, as at the call.
    .filter((p) => !isDefaultLibMember(p, ctx.program))
    .flatMap((p) => ctx.typeChecker.getTypeOfSymbolAtLocation(p, target).getCallSignatures());
  if (functions.length === 0) {
    const what = "@extension variable must be a function or an object of functions";
    // `const Ops: Record<string, F> = { ... }`: the type hides the names.
    return type.getStringIndexType()
      ? `${what}. The type annotation of '${name}' hides the names of its functions: ` +
          `write \`{ ... } satisfies T\` instead of \`${name}: T\``
      : what;
  }
  if (!functions.some((sig) => sig.getParameters().length > 0)) {
    return `No function of the @extension object '${name}' has a parameter (the receiver type)`;
  }
  if ((ts.getCombinedNodeFlags(target) & ts.NodeFlags.Const) === 0) {
    return (
      `An @extension object must be declared with const: '${name}' could hold another ` +
      `object when an extension method is called. Write \`const ${name} = ...\``
    );
  }
  return undefined;
}

/**
 * What an `@extension` variable supplies, as far as the syntax says: itself (a
 * function), or the members of its object literal, seen through `as const`,
 * `satisfies` and parentheses. Nothing for a `let` or `var` object, which may
 * hold another object by the time of the call (the attribute macro reports it).
 */
function variableShape(
  decl: ts.VariableDeclaration
): Pick<LocalExtensionDeclaration, "isObject" | "members"> | undefined {
  const isConst = (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0;
  let init = decl.initializer;
  while (
    init &&
    (ts.isParenthesizedExpression(init) ||
      ts.isAsExpression(init) ||
      ts.isSatisfiesExpression(init) ||
      ts.isTypeAssertionExpression(init))
  ) {
    init = init.expression;
  }
  if (init && ts.isObjectLiteralExpression(init)) {
    if (!isConst) return undefined;
    const members = new Set<string>();
    for (const p of init.properties) {
      if (!p.name || ts.isComputedPropertyName(p.name)) return { isObject: true };
      members.add(p.name.text);
    }
    return { isObject: true, members };
  }
  const isFunction = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
  return { isObject: isFunction || !isConst ? false : undefined };
}

function hasExportModifierFlag(node: ts.Node): boolean {
  return (ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
}

/**
 * Could a same-file `@extension` declaration of `sf` supply `.methodName()`?
 * A pre-filter by name; the checker is asked only for the members of a value
 * whose syntax doesn't list them.
 */
export function mayHaveLocalExtension(
  sf: ts.SourceFile,
  methodName: string,
  { checker, program }: Pick<ExtensionImportEnv, "checker" | "program">
): boolean {
  return localExtensionDeclarations(sf).some((d) => {
    if (!localCandidateFor(d, methodName)) return false;
    if (d.isObject === false || d.members || d.name.text === methodName) return true;
    try {
      if (isFunctionValue(d, checker)) return false; // and it isn't named `methodName`
      const member = checker.getTypeAtLocation(d.name).getProperty(methodName);
      return member !== undefined && !isDefaultLibMember(member, program);
    } catch {
      // "Maybe": findLocalExtensionMatches asks again, and warns if it fails.
      return true;
    }
  });
}

function localCandidateFor(d: LocalExtensionDeclaration, methodName: string): boolean {
  if (d.isObject === false) return d.name.text === methodName;
  return d.members === undefined || d.members.has(methodName);
}

/**
 * Is the declaration a function, by its syntax or (`Object.assign(f, { … })`, a
 * memoizer's result) by its type? It then supplies itself only: its properties
 * are the function's own, as the attribute macro reads the same declaration.
 */
function isFunctionValue(d: LocalExtensionDeclaration, checker: ts.TypeChecker): boolean {
  return (
    d.isObject === false ||
    (d.isObject === undefined && checker.getTypeAtLocation(d.name).getCallSignatures().length > 0)
  );
}

export interface LocalExtensionMatch {
  ext: StandaloneExtensionInfo;
  /** The `@extension` declaration supplying it. */
  declaration: LocalExtensionDeclaration;
  /** What the call runs, for de-duplication ({@link extensionTarget}). */
  target: ExtensionTarget | undefined;
}

/**
 * The same-file `@extension` declarations of `env.sourceFile` that provide
 * `.methodName()` for `receiverType` at `location`, in declaration order.
 *
 * Decided by identity and types, not by the receiver's printed type name: the
 * function (or namespace member) named after the method must accept the
 * receiver as its first parameter and take `argumentCount` arguments when
 * that is known (the same check an imported function gets), and the name the
 * rewrite will emit must resolve at `location` to that very declaration (a
 * parameter or local of the same name shadows it). A receiver's own callable
 * member always wins; a namespace or object never replaces any own member (the import
 * rules, {@link findImportedExtensionMatches}).
 *
 * `location` must be a node of the program (the call, or the file for a
 * synthesized call). Checker failures are reported through `env.warn` and the
 * declaration is skipped.
 */
export function findLocalExtensionMatches(
  env: ExtensionImportEnv,
  location: ts.Node,
  methodName: string,
  receiverType: ts.Type,
  argumentCount?: number
): LocalExtensionMatch[] {
  const candidates = localExtensionDeclarations(env.sourceFile).filter((d) =>
    localCandidateFor(d, methodName)
  );
  if (candidates.length === 0) return [];
  const own = receiverOwnMember(env, methodName, receiverType);
  if (own.hasNativeMethod || own.hasEntry) return [];
  const { hasNativeMember } = own;
  const { checker } = env;
  const matches: LocalExtensionMatch[] = [];
  for (const d of candidates) {
    if (d.isObject && hasNativeMember) continue;
    try {
      const ext = checkImportedSymbolForExtension(
        checker,
        d.name,
        methodName,
        receiverType,
        env.program,
        argumentCount,
        env
      );
      if (!ext) continue;
      if (ext.qualifier !== undefined && (hasNativeMember || isFunctionValue(d, checker))) continue;
      const meaning = ts.SymbolFlags.Value | ts.SymbolFlags.Alias;
      const bound = checker.resolveName(d.name.text, location, meaning, false);
      if (!bound?.declarations?.includes(d.declaration)) continue;
      matches.push({ ext, declaration: d, target: extensionTarget(env, d.name, ext) });
    } catch (error) {
      env.warn(
        d.name,
        `typesugar could not check whether the @extension '${d.name.text}' provides ` +
          `'.${methodName}()' (${error}); it is not used for that call.`
      );
    }
  }
  return matches;
}

// remove-in 0.7.0: this, with TS9054
/** Can more than one import or declaration of the file have an extension `methodName`? Read by name. */
export function hasSeveralExtensionsNamed(env: ExtensionImportEnv, methodName: string): boolean {
  const { sourceFile } = env;
  const own = localExtensionDeclarations(sourceFile).filter((d) =>
    localCandidateFor(d, methodName)
  );
  return own.length + providersOf(sourceFile, methodName, env).length > 1;
}

/** Is there an extension `methodName` in `env.sourceFile`, imported or its own, for a value of any type? */
export function hasExtensionNamed(env: ExtensionImportEnv, methodName: string): boolean {
  return (
    mayHaveLocalExtension(env.sourceFile, methodName, env) ||
    findImportedExtensionMatches(env, methodName, env.checker.getAnyType()).length > 0
  );
}

/**
 * Does `decl` carry the import-site opt-in, a JSDoc `@extension` tag at a
 * real tag position (PEP-064)?
 *
 * ```ts
 * /** @extension *\/
 * import { log } from "./logger";
 * user.info(); // → log.info(user)
 * ```
 *
 * Reads the import declaration as written: nothing a pass generates adds or
 * removes one (CLAUDE.md "Resolving things a macro just generated").
 */
export function hasExtensionImportTag(decl: ts.ImportDeclaration): boolean {
  return extensionImportTag(decl) !== undefined;
}

/** The import-site `@extension` tag of `decl`, if it has one ({@link hasExtensionImportTag}). */
function extensionImportTag(decl: ts.ImportDeclaration): ts.JSDocTag | undefined {
  return ts
    .getJSDocTags(decl)
    .find((tag) => tag.tagName.text === "extension" && isJSDocTagAtLineStart(tag));
}

/**
 * Check if an imported identifier provides an extension method: a function
 * named `methodName`, or a member of that name (not a default-lib member or
 * a `declare global` stub), whose first parameter accepts the receiver and
 * which can take `argumentCount` arguments when that is given.
 *
 * The count matters because a generic first parameter accepts almost any
 * receiver: remeda's one-parameter `isArray<T>(data: ArrayLike<unknown> | T)`
 * matched `Array.isArray(c)`, which became `isArray(Array, c)` (remeda case
 * study F9). An import that can't take the call is not a candidate, so the
 * native method is called.
 */
export function checkImportedSymbolForExtension(
  typeChecker: ts.TypeChecker,
  ident: ts.Identifier,
  methodName: string,
  receiverType: ts.Type,
  program?: ts.Program,
  argumentCount?: number,
  { standsFor, isBefore }: Pick<ExtensionImportEnv, "standsFor" | "isBefore"> = {}
): StandaloneExtensionInfo | undefined {
  const symbol = typeChecker.getSymbolAtLocation(ident);
  if (!symbol) return undefined;

  // Where a name is declared nothing has narrowed its type.
  const identType = typeChecker.getTypeOfSymbol(symbol);
  const fits = (sig: ts.Signature) =>
    (argumentCount === undefined || acceptsArgumentCount(sig, argumentCount)) &&
    receiverMatchesFirstParam(typeChecker, receiverType, sig, standsFor, isBefore);

  if (ident.text === methodName) {
    for (const sig of identType.getCallSignatures()) {
      if (fits(sig)) {
        return { methodName, forType: "", qualifier: undefined };
      }
    }
  }

  const prop = identType.getProperty(methodName);
  if (!prop) return undefined;
  // A member every value has from the standard library (`Function.prototype.
  // bind/call/apply`, `Object.prototype.toString`, ...) is not an extension
  // provided by the import: `describe.bind` / `head.bind` must never become
  // candidates for `fn.bind(x)`.
  if (isDefaultLibMember(prop, program)) return undefined;
  // Nor is a `declare global` stub seen through the value's apparent type:
  // std's `LT` (a number) has `clamp` only because std augments
  // `interface Number { clamp(...) }` so that `(150).clamp(0, 100)`
  // type-checks, and `LT.clamp` made that call ambiguous with the real
  // `clamp` import.
  if (isGlobalAugmentationStub(prop)) return undefined;

  const propType = typeChecker.getTypeOfSymbol(prop);
  for (const sig of propType.getCallSignatures()) {
    if (fits(sig)) {
      return { methodName, forType: "", qualifier: ident.text };
    }
  }

  return undefined;
}

/**
 * Is every declaration of `prop` inside a `declare global { ... }` block?
 *
 * Libraries like @typesugar/std declare their extension methods on the
 * built-in interfaces (`interface Number { clamp(...) }`) purely so
 * `(42).clamp(0, 100)` type-checks; those stubs never exist at runtime, so
 * they must not count as the receiver's "own" method.
 */
export function isGlobalAugmentationStub(prop: ts.Symbol): boolean {
  if (isDeclaredOnlyInDefaultLib(prop) || !declaringFiles(prop).every(declaresGlobals))
    return false;
  const decls = prop.getDeclarations();
  if (!decls || decls.length === 0) return false;
  return decls.every((d) => {
    for (let n: ts.Node | undefined = d.parent; n; n = n.parent) {
      if (ts.isModuleDeclaration(n) && (n.flags & ts.NodeFlags.GlobalAugmentation) !== 0)
        return true;
    }
    return false;
  });
}

/**
 * What an extension match runs, for de-duplication ({@link ExtensionTarget}):
 * the function that `ident` names, or the member of its value.
 *
 * For a typeclass instance (`isInstance`) it is the typeclass's member:
 * `eqNumber.equals` and `ordNumber.equals` are both `Eq`'s.
 */
function extensionTarget(
  env: ExtensionImportEnv,
  ident: ts.Identifier,
  ext: StandaloneExtensionInfo,
  isInstance = false
): ExtensionTarget | undefined {
  const { checker } = env;
  const symbol = checker.getSymbolAtLocation(ident);
  if (!symbol) return undefined;
  if (ext.qualifier === undefined) return functionTarget(env, symbol, ident);
  if (!isInstance) return memberTarget(env, symbol, ident, ext.methodName);
  const member = checker.getTypeOfSymbol(symbol).getProperty(ext.methodName);
  return member && functionTarget(env, member, ident);
}

/**
 * The typeclass instances the imported value `ident` is, as the instance
 * scanner reads them (empty: not an instance). Undefined when the check
 * failed, after a warning: the value is then not treated as an instance, so
 * an opted-in import stays an ordinary extension object, and an import that
 * is not opted in provides nothing.
 */
function importedInstances(
  env: ExtensionImportEnv,
  ident: ts.Identifier
): ScannedInstance[] | undefined {
  const checker = env.checker;
  try {
    let sym = checker.getSymbolAtLocation(ident);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    const decl = sym?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl)) return [];
    return instanceScanner
      .scanValueDeclaration(
        checker,
        decl,
        (node, error, what, kind) =>
          env.warn(
            node.getSourceFile?.() === env.sourceFile ? node : ident,
            `typesugar skipped ${what} while checking the import '${ident.text}' as a typeclass ` +
              (kind === "unresolved"
                ? `instance: ${error}.`
                : `instance: the type checker failed (${error}).`)
          ),
        env.program
      )
      .filter(
        (inst) =>
          inst.detectedVia !== "type-annotation" ||
          !env.program ||
          // The instance's typeclass by declaration (PEP-060 item 13).
          isTypeclassDeclared(env.program, instanceTypeclassRef(inst))
      );
  } catch (error) {
    env.warn(
      ident,
      `typesugar could not check whether the import '${ident.text}' is a typeclass instance (${error}); it is not treated as one.`
    );
    return undefined;
  }
}

/**
 * May an imported value that is the typeclass `instances` (as
 * {@link importedInstances} reads them; empty: not an instance) serve
 * `receiver.method()` as an object extension provider? "all" where it is for
 * the receiver's type, "part" where it is for a union that this is a part of.
 *
 * An opted-in extension object (`EffectExt`) serves any receiver its
 * member's first parameter accepts, but a typeclass instance is FOR one
 * type, whether or not its import is opted in. With
 * `@impl Show<Color>` on a numeric enum, `number` is assignable to `Color`,
 * so `n.show()` on `n: number` became `showColor.show(n)`. An instance
 * serves only receivers of its own instance type, compared by identity
 * (CLAUDE.md "Deciding what a type is"): the same type, or the same symbol
 * after alias resolution with identical type arguments. A literal receiver
 * (`Color.Red`, `3`) counts as one of its base type too.
 * A receiver can be NARROWED from a union: for `@impl Describe<Shape>` with
 * `type Shape = Circle | Square`, `t.describe()` where
 * `if (t.kind === "circle")` made `t` a `Circle` ({@link isPartOfUnion}).
 * Only an opted-in import serves it by this alone. For any other the
 * instance lookup decides, which reads the type that `t` is declared with: a
 * value that is only ever a `Circle` has no `Describe<Shape>`, as in `summon`.
 * A receiver that only matches the instance's type by shape is left
 * to the typeclass method-sugar path, which applies its own instance policy.
 *
 * What counts as an instance is read by the instance scanner, the same way
 * instance resolution reads it (an `@impl` tag,
 * `derived<TC<T>>()`, or a `TC<T>` annotation naming a declared typeclass);
 * any other value (empty `instances`) is not affected. An instance of a higher-kinded typeclass
 * (`@impl Functor<OptionF>`) is for a type constructor, not a type, so this
 * check does not apply to it and it keeps the plain first-parameter match.
 * An instance whose type the scanner could not resolve serves nothing here.
 */
function partServed(
  env: ExtensionImportEnv,
  instances: readonly ScannedInstance[],
  receiverType: ts.Type
): "all" | "part" | undefined {
  // `any`: asked for every value ({@link hasExtensionNamed}).
  if (instances.length === 0 || receiverType.flags & ts.TypeFlags.Any) return "all";
  const checker = env.checker;
  const receivers = typesToTry(checker, receiverType);
  const isForAll = instances.some((inst) => {
    const tc = instanceTypeclassRef(inst);
    if (env.program && isHktTypeclass(env.program, tc)) return true;
    const { forType } = wholeInstance(inst);
    return !!forType && receivers.some((r) => isSameTypeByIdentity(checker, r, forType, 0));
  });
  if (isForAll) return "all";
  const isForPart = instances
    .map((inst) => wholeInstance(inst).forType)
    .some((forType) => forType && receivers.some((r) => isPartOfUnion(checker, r, forType)));
  return isForPart ? "part" : undefined;
}
