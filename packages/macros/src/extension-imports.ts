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
 * - a member of an imported value declared as a typeclass instance by an
 *   `@impl`/`@instance` JSDoc tag (an instance is meant to supply its
 *   methods), for receivers of its own type
 *   ({@link instancesServeReceiver}). Not `derived<TC<T>>()`
 *   untagged: a published `.d.ts` shows them as a plain `TC<T>` annotation,
 *   so they would supply methods from source and not from `dist/`.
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
 * Declaration-side markers (`"use extension"`, `@extension` on a function)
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
  acceptsArgumentCount,
  eraseGenericReturnType,
  isJSDocTagAtLineStart,
  isSyntheticNode,
  receiverMatchesFirstParam,
  rewrittenArgumentCount,
  type StandaloneExtensionInfo,
} from "@typesugar/core";
import { instanceScanner, type ScannedInstance } from "./instance-scanner.js";
import { isHktTypeclass, isTypeclassDeclared } from "./typeclass-index.js";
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
}

export interface ImportedExtensionMatch {
  ext: StandaloneExtensionInfo;
  importSource: string;
  ident: ts.Identifier;
  /** What the call runs, for de-duplication ({@link extensionTarget}). */
  target: ts.Declaration | undefined;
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
  if (!sourceFile?.statements) return matches;

  const { hasNativeMember, hasNativeMethod } = receiverOwnMember(env, methodName, receiverType);

  const consider = (ident: ts.Identifier, importSource: string, optedIn: boolean) => {
    let ext: StandaloneExtensionInfo | undefined;
    let target: ts.Declaration | undefined;
    let isInstance = false;
    try {
      ext = checkImportedSymbolForExtension(
        checker,
        ident,
        methodName,
        receiverType,
        env.program,
        argumentCount
      );
      if (!ext) return;
      if (hasNativeMethod) return;
      if (ext.qualifier !== undefined) {
        // A member of an imported object never replaces a native member,
        // callable or not.
        if (hasNativeMember) return;
        const instances = importedInstances(env, ident);
        // Not opted in: only an instance declared in a form that reads the
        // same from source and from a published `.d.ts` supplies its members:
        // an `@impl`/`@instance` JSDoc tag.
        // `derived<TC<T>>()` is erased to a `TC<T>`
        // annotation in the `.d.ts`, and an annotation alone doesn't open the
        // gate: whether `TC` is a typeclass is read by name
        // (isTypeclassDeclared), and without a program not at all.
        if (!optedIn && !instances?.some(isDeclarationVisibleInstance)) return;
        if (instances && !instancesServeReceiver(env, instances, receiverType)) return;
        isInstance = instances !== undefined && instances.length > 0;
      }
      target = extensionTarget(checker, ident, ext, isInstance);
    } catch (error) {
      env.warn(
        ident,
        `typesugar could not check whether the import '${ident.text}' provides '.${methodName}()' ` +
          `(${error}); it is not used as an extension provider.`
      );
      return;
    }
    matches.push({ ext, importSource, ident, target });
  };

  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const clause = stmt.importClause;
    if (!clause) continue;
    const importSource = ts.isStringLiteral(stmt.moduleSpecifier)
      ? stmt.moduleSpecifier.text
      : "unknown";
    // A type-only binding is erased from the emit, so a call through it
    // would throw at run time: never a provider, tag or not.
    if (clause.isTypeOnly) continue;
    const tagged = hasExtensionImportTag(stmt);
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const spec of clause.namedBindings.elements) {
        if (!spec.isTypeOnly) consider(spec.name, importSource, tagged);
      }
    }
    if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
      // `import * as X` is itself the opt-in.
      consider(clause.namedBindings.name, importSource, true);
    }
    if (clause.name) consider(clause.name, importSource, tagged);
  }
  return matches;
}

/**
 * The receiver's own `methodName` member, as the extension decisions see it:
 * whether it has one (a `declare global` stub doesn't count) and whether that
 * member is callable. Shared by the import and same-file decisions.
 */
function receiverOwnMember(
  env: ExtensionImportEnv,
  methodName: string,
  receiverType: ts.Type
): { hasNativeMember: boolean; hasNativeMethod: boolean } {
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
    own = checker.getPropertyOfType(
      checker.getApparentType(checker.getNonNullableType(receiverType)),
      methodName
    );
  } catch {
    // getApparentType can throw on an unusual receiver; the type's own
    // property table is the same question without it (no degradation).
    own = receiverType.getProperty(methodName);
  }
  const hasNativeMember = own !== undefined && !isGlobalAugmentationStub(own);
  let hasNativeMethod = false;
  if (own && hasNativeMember) {
    try {
      // Callable once `undefined` is removed (an optional method is
      // `F | undefined` under strictNullChecks), or, for a union of
      // unrelated function types, when every member is callable: neither
      // shape has call signatures of its own.
      const memberType = checker.getNonNullableType(checker.getTypeOfSymbol(own));
      hasNativeMethod =
        memberType.getCallSignatures().length > 0 ||
        (memberType.isUnion() && memberType.types.every((t) => t.getCallSignatures().length > 0));
    } catch (error) {
      // Can't tell: treat the member as a method, so the receiver keeps it.
      hasNativeMethod = true;
      env.warn(
        sourceFile,
        `typesugar could not check whether '.${methodName}' is callable on its receiver ` +
          `(${error}); no imported '${methodName}' replaces it.`
      );
    }
  }
  return { hasNativeMember, hasNativeMethod };
}

/**
 * The match the rewrite uses among `matches` (all the imports that provide one
 * call, or all the file's own `@extension` declarations that do, in source
 * order): the only one; the first when they share a qualifier; the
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
  if (new Set(matches.map((m) => m.ext.qualifier ?? "")).size === 1) {
    return { match: matches[0], ambiguous: false };
  }
  const first = matches[0].target;
  if (first && matches.every((m) => m.target === first)) {
    return {
      match: matches.find((m) => m.ext.qualifier === undefined) ?? matches[0],
      ambiguous: false,
    };
  }
  return { match: matches[0], ambiguous: true };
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
        for (const prop of checker.getTypeOfSymbolAtLocation(sym, ident).getProperties()) {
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

  // Memoized per receiver type, method and argument count (as the
  // transformer's importExtensionCache), and per callee: a chain's links are
  // decided once.
  const matchCache = new Map<ts.Type, Map<string, ImportedExtensionMatch[]>>();
  const matchesFor = (callee: ts.PropertyAccessExpression, receiverType: ts.Type) => {
    const methodName = callee.name.text;
    const argumentCount = ts.isCallExpression(callee.parent)
      ? rewrittenArgumentCount(callee.parent)
      : undefined;
    const key = `${methodName}/${argumentCount ?? "..."}`;
    let byMethod = matchCache.get(receiverType);
    if (!byMethod) matchCache.set(receiverType, (byMethod = new Map()));
    let found = byMethod.get(key);
    if (!found)
      byMethod.set(
        key,
        (found = findImportedExtensionMatches(env, methodName, receiverType, argumentCount))
      );
    return found;
  };
  const unreliable = ts.TypeFlags.Any | ts.TypeFlags.Never;
  interface Decision {
    /** The imports the rewrite calls for this call (all candidates when ambiguous). */
    used: ImportedExtensionMatch[];
    /** The type the rewritten call returns, for a chain built on it. */
    returns: ts.Type | undefined;
  }
  const decided = new Map<ts.PropertyAccessExpression, Decision>();
  /**
   * What the rewrite does with `callee(...)`, its receiver's type recovered
   * as the rewrite recovers it ({@link receiverTypeOf}). The rewrite's choice
   * is the first match (also when ambiguous), used only while a local
   * doesn't shadow it at the call; when it is shadowed, the rewrite leaves
   * the call. When ambiguous, an error is reported on the call and every
   * candidate in scope counts, so the unused report doesn't pile on.
   *
   * A receiver still `any`/`never` is skipped, as the rewrite skips it
   * (`isTypeReliable`): `any` accepts every first parameter, so a declared
   * `any` value would otherwise make every provider "used". The exception is
   * a method call receiver whose method is not a member of ITS receiver,
   * which this can't recover but the rewrite may (typeclass method sugar,
   * `p.clone().shout()`): every match then counts, so `check` doesn't fail on
   * code the build compiles (it may hide a real unused import there). A call
   * that returns a declared `any` (`JSON.parse(s).info()`) is skipped.
   */
  const decide = (callee: ts.PropertyAccessExpression, depth: number): Decision => {
    const cached = decided.get(callee);
    if (cached) return cached;
    const receiver = receiverTypeOf(callee.expression, depth);
    let decision: Decision = { used: [], returns: undefined };
    if (!(receiver.type.flags & unreliable)) {
      const matches = matchesFor(callee, receiver.type);
      const { match, ambiguous } = chooseExtensionMatch(matches);
      const chosen =
        match && isImportExtensionInScopeAt(checker, callee, match.ext) ? match : undefined;
      decision = {
        used: ambiguous
          ? matches.filter((m) => isImportExtensionInScopeAt(checker, callee, m.ext))
          : chosen
            ? [chosen]
            : [],
        returns: chosen ? returnTypeOf(chosen, receiver.type, callee) : undefined,
      };
    } else if (receiver.unrecoveredCall) {
      decision = {
        used: matchesFor(callee, receiver.type).filter((m) =>
          isImportExtensionInScopeAt(checker, callee, m.ext)
        ),
        returns: undefined,
      };
    }
    decided.set(callee, decision);
    return decision;
  };
  /**
   * The type of a receiver as the rewrite recovers it
   * (transformer-core `inferSugaredExpressionType`): an extension call's
   * provider return type, through parentheses and through an un-annotated
   * variable of this file it initialises (`const r = (1).to(5); r.rev()`).
   * `unrecoveredCall`: the type stayed unreliable at a method call whose
   * method its receiver lacks, which this doesn't model (typeclass method
   * sugar) and the rewrite may still recover.
   */
  const receiverTypeOf = (
    expr: ts.Expression,
    depth: number
  ): { type: ts.Type; unrecoveredCall: boolean } => {
    const type = checker.getTypeAtLocation(expr);
    if (!(type.flags & unreliable) || depth >= 32) return { type, unrecoveredCall: false };
    if (ts.isParenthesizedExpression(expr)) return receiverTypeOf(expr.expression, depth + 1);
    if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
      const inner = expr.expression;
      const returns = decide(inner, depth + 1).returns;
      if (returns) return { type: returns, unrecoveredCall: false };
      const own = checker
        .getApparentType(checker.getTypeAtLocation(inner.expression))
        .getProperty(inner.name.text);
      return { type, unrecoveredCall: own === undefined };
    }
    if (ts.isIdentifier(expr)) {
      const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
      if (
        decl &&
        ts.isVariableDeclaration(decl) &&
        !decl.type &&
        decl.initializer &&
        ts.isIdentifier(decl.name) &&
        decl.getSourceFile() === sourceFile
      ) {
        return receiverTypeOf(decl.initializer, depth + 1);
      }
    }
    return { type, unrecoveredCall: false };
  };
  const returnTypeOf = (
    m: ImportedExtensionMatch,
    receiverType: ts.Type,
    callee: ts.PropertyAccessExpression
  ): ts.Type | undefined => {
    const sym = checker.getSymbolAtLocation(m.ident);
    if (!sym) return undefined;
    const valueType = checker.getTypeOfSymbolAtLocation(sym, m.ident);
    const call = callee.parent;
    if (!ts.isCallExpression(call)) return undefined;
    return extensionCallReturnType(
      checker,
      m.ident,
      m.ext,
      valueType,
      receiverType,
      rewrittenArgumentCount(call)
    );
  };

  /** Add the own declaration `call` uses, by the receiver's type as {@link receiverTypeOf} has it. */
  const addOwn = (call: ts.CallExpression, callee: ts.PropertyAccessExpression): void => {
    const { type, unrecoveredCall } = receiverTypeOf(callee.expression, 0);
    const known = !(type.flags & unreliable);
    if (!known && !unrecoveredCall) return;
    const name = callee.name.text;
    const matches = findLocalExtensionMatches(env, call, name, type, rewrittenArgumentCount(call));
    // As for the imports: every candidate counts when the call is ambiguous,
    // which is an error of its own, or when its receiver isn't known.
    const { match, ambiguous } = chooseExtensionMatch(matches);
    for (const { declaration } of match && known && !ambiguous ? [match] : matches) {
      const symbol = checker.getSymbolAtLocation(declaration.name);
      // A call inside the declaration doesn't keep it alive. TypeScript says
      // the same of `f()` in `f`, but counts `Ops.f()` in a `const Ops`.
      if (symbol && !ts.findAncestor(call, (n) => !!symbol.declarations?.some((d) => d === n)))
        own.add(symbol);
    }
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      !isOptedOut(node)
    ) {
      const callee = node.expression;
      try {
        if (mayHaveLocalExtension(sourceFile, callee.name.text, env)) addOwn(node, callee);
        if (candidates.has(callee.name.text)) {
          for (const m of decide(callee, 0).used)
            (m.ext.qualifier === undefined ? asFunction : asMember).add(m.ident);
        }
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
 * The type an extension call `recv.m()` rewritten to `ext` returns, for the
 * next link of a chain: `calleeValueType` is the type of the provider value
 * (the function, or the object holding `m`). Among `m`'s signatures whose
 * first parameter accepts `receiverType`, a non-generic one is preferred: a
 * generic one cannot be instantiated through the public checker API, so its
 * return type keeps the signature's own type parameters (`Effect<B, E>`),
 * which is still enough to pick the next extension (its first-parameter
 * match treats type parameters as wildcards); a bare type-parameter return
 * (`A`) is not, nor is `any`/`never`. Only signatures taking `argumentCount`
 * arguments (the receiver plus the call's own; any number with a spread
 * argument) count, and a mapped or
 * deferred return type over the signature's type parameters is erased to
 * their constraints (`eraseGenericReturnType`; remeda case study F6).
 * Shared by the rewrite's chain
 * recovery (transformer-core `inferExtensionCallType`) and
 * {@link extensionImportUses}, so both pick the same overload.
 */
export function extensionCallReturnType(
  checker: ts.TypeChecker,
  location: ts.Node,
  ext: StandaloneExtensionInfo,
  calleeValueType: ts.Type,
  receiverType: ts.Type,
  argumentCount: number | undefined
): ts.Type | undefined {
  let fnType = calleeValueType;
  if (ext.qualifier !== undefined) {
    const prop = fnType.getProperty(ext.methodName);
    if (!prop) return undefined;
    fnType = checker.getTypeOfSymbolAtLocation(prop, location);
  }
  const sigs = fnType
    .getCallSignatures()
    .filter(
      (sig) =>
        (argumentCount === undefined || acceptsArgumentCount(sig, argumentCount)) &&
        receiverMatchesFirstParam(checker, receiverType, sig, location)
    );
  const sig = sigs.find((x) => !x.getTypeParameters()?.length) ?? sigs[0];
  if (!sig) return undefined;
  const ret = eraseGenericReturnType(checker, checker.getReturnTypeOfSignature(sig));
  if (!ret || ret.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Any | ts.TypeFlags.Never)) {
    return undefined;
  }
  return ret;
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
  // file can shadow the import (a scope query copies every global).
  if (!nonImportDeclaredNames(sf).has(rootName)) return true;
  const sym = checker
    .getSymbolsInScope(location, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
    .find((s) => s.getName() === rootName);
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
  /**
   * The declaration (a FunctionDeclaration, VariableDeclaration or
   * ModuleDeclaration); unset for a `registerExtension(s)` argument, whose
   * declaration is what the checker resolves `name` to.
   */
  declaration?: ts.Declaration;
  /** The declaration's name, or the identifier a `registerExtension(s)` call passes. */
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
   * syntax (a `registerExtensions` argument, a spread or computed property).
   */
  members?: ReadonlySet<string>;
  /** The callee of the `registerExtension(s)` call that named it, if that is how. */
  registeredBy?: ts.Identifier;
  /** The export that callee is imported as (`registerExtension` or `registerExtensions`). */
  registeredAs?: "registerExtension" | "registerExtensions";
}

const localExtensionCache = new WeakMap<ts.SourceFile, readonly LocalExtensionDeclaration[]>();

/** Is `node` marked `@extension`: a decorator, or a JSDoc tag at a real tag position? */
function hasExtensionMarker(node: ts.Node): boolean {
  return (
    hasExtensionDecorator(node) ||
    ts.getJSDocTags(node).some((t) => t.tagName.text === "extension" && isJSDocTagAtLineStart(t))
  );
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
      } else if (ts.isExpressionStatement(stmt)) {
        const reg = legacyRegistrationCall(stmt.expression, registrationImports(sf));
        if (reg) found.push(reg);
      }
    }
  };
  scan(sf.statements);
  localExtensionCache.set(sf, found);
  return found;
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

type RegistrationExport = "registerExtension" | "registerExtensions";

/**
 * The local names `sf`'s value imports bind to an export named
 * `registerExtension` / `registerExtensions` (`import { registerExtension as
 * reg }` gives `reg`), with that export name. Syntax only, a candidate
 * filter: which module the import really resolves to is checked through the
 * checker when a call is matched ({@link isTypesugarRegistrationCallee}).
 */
function registrationImports(sf: ts.SourceFile): ReadonlyMap<string, RegistrationExport> {
  const names = new Map<string, RegistrationExport>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (stmt.importClause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      const exported = (el.propertyName ?? el.name).text;
      if (
        !el.isTypeOnly &&
        (exported === "registerExtension" || exported === "registerExtensions")
      ) {
        names.set(el.name.text, exported);
      }
    }
  }
  return names;
}

/**
 * `registerExtensions("T", X)` / `registerExtension("T", f)` (deprecated): the
 * identifier passed, as a same-file provider, when the callee is an import of
 * an export of that name (renaming allowed). That the import is TYPESUGAR's
 * export, not another library's function of the same name, is checked by
 * identity when a call is matched ({@link isTypesugarRegistrationCallee}),
 * and the argument is resolved through the checker then too. The type-name
 * string is not used: whether the provider accepts a receiver is decided
 * from its first parameter's type.
 */
function legacyRegistrationCall(
  expr: ts.Expression,
  imported: ReadonlyMap<string, RegistrationExport>
): LocalExtensionDeclaration | undefined {
  if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression)) return undefined;
  const exported = imported.get(expr.expression.text);
  if (!exported) return undefined;
  const arg = expr.arguments[1];
  if (!arg || !ts.isIdentifier(arg) || !ts.isStringLiteralLike(expr.arguments[0])) return undefined;
  return {
    name: arg,
    isObject: exported === "registerExtensions",
    registeredBy: expr.expression,
    registeredAs: exported,
  };
}

/** The packages that declare typesugar's runtime stubs (and so its macros' exports). */
const TYPESUGAR_STUB_PACKAGES: ReadonlySet<string> = new Set(["@typesugar/macros", "typesugar"]);

const packageNameCache = new Map<string, string | undefined>();

/**
 * The `name` of the package that contains `fileName` (nearest package.json),
 * cached per directory. Without a file system (the browser playground) the
 * package is read from the path: the last `node_modules/<pkg>` segment.
 */
function packageNameOf(fileName: string): string | undefined {
  const normalized = fileName.replace(/\\/g, "/");
  const sys = typeof ts.sys !== "undefined" ? ts.sys : undefined;
  if (!sys) {
    const m = [...normalized.matchAll(/\/node_modules\/((?:@[^/]+\/)?[^/.][^/]*)/g)].pop();
    return m?.[1];
  }
  const seen: string[] = [];
  let dir = normalized.slice(0, normalized.lastIndexOf("/"));
  let name: string | undefined;
  while (dir) {
    if (packageNameCache.has(dir)) {
      name = packageNameCache.get(dir);
      break;
    }
    seen.push(dir);
    const pj = `${dir}/package.json`;
    if (sys.fileExists(pj)) {
      try {
        const parsed = JSON.parse(sys.readFile(pj) ?? "{}") as { name?: unknown };
        name = typeof parsed.name === "string" ? parsed.name : undefined;
      } catch {
        name = undefined;
      }
      break;
    }
    const parent = dir.slice(0, dir.lastIndexOf("/"));
    if (parent === dir) break;
    dir = parent;
  }
  for (const d of seen) packageNameCache.set(d, name);
  return name;
}

/**
 * Does `callee` (the callee of a `registerExtension(s)` statement) resolve to
 * typesugar's own export `exported`? By identity: the import binding is
 * followed through every re-export (`typesugar` re-exports
 * `@typesugar/macros`'s stubs) to the declaration it denotes, which must be
 * the export of that name declared in typesugar's own package. Another
 * library's `registerExtension` is an ordinary function call.
 */
export function isTypesugarRegistrationCallee(
  checker: ts.TypeChecker,
  callee: ts.Identifier,
  exported: RegistrationExport
): boolean {
  const via = checker.getSymbolAtLocation(callee);
  if (!via || !(via.flags & ts.SymbolFlags.Alias)) return false;
  const target = checker.getAliasedSymbol(via);
  if (target.name !== exported) return false;
  const decls = target.declarations ?? [];
  return (
    decls.length > 0 &&
    decls.every((d) => {
      const pkg = packageNameOf(d.getSourceFile().fileName);
      return pkg !== undefined && TYPESUGAR_STUB_PACKAGES.has(pkg);
    })
  );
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
  target: ts.Declaration | undefined;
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
  const { hasNativeMember, hasNativeMethod } = receiverOwnMember(env, methodName, receiverType);
  if (hasNativeMethod) return [];
  const { checker } = env;
  let inScope: ts.Symbol[] | undefined;
  const matches: LocalExtensionMatch[] = [];
  for (const d of candidates) {
    if (d.isObject && hasNativeMember) continue;
    try {
      // The declaration supplying it: as written, or (a `registerExtension(s)`
      // argument) what the checker resolves the argument to, which must be a
      // value of this file, not an import binding: an import supplies
      // extensions only through the import rules (PEP-064).
      let declaration = d.declaration;
      if (!declaration) {
        // Only typesugar's own registerExtension(s), by identity: another
        // library's function of that name is just a call (PR #119 review).
        if (
          !d.registeredBy ||
          !d.registeredAs ||
          !isTypesugarRegistrationCallee(checker, d.registeredBy, d.registeredAs)
        ) {
          continue;
        }
        const sym = checker.getSymbolAtLocation(d.name);
        if (!sym || sym.flags & ts.SymbolFlags.Alias) continue;
        declaration = sym.declarations?.find((x) => x.getSourceFile() === env.sourceFile);
        if (!declaration) continue;
      }
      const ext = checkImportedSymbolForExtension(
        checker,
        d.name,
        methodName,
        receiverType,
        env.program,
        argumentCount
      );
      if (!ext) continue;
      if (ext.qualifier !== undefined && (hasNativeMember || isFunctionValue(d, checker))) continue;
      inScope ??= checker.getSymbolsInScope(location, ts.SymbolFlags.Value | ts.SymbolFlags.Alias);
      const bound = inScope.find((s) => s.getName() === d.name.text);
      if (!bound?.declarations?.includes(declaration)) continue;
      matches.push({ ext, declaration: d, target: extensionTarget(checker, d.name, ext) });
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
  argumentCount?: number
): StandaloneExtensionInfo | undefined {
  const symbol = typeChecker.getSymbolAtLocation(ident);
  if (!symbol) return undefined;

  const identType = typeChecker.getTypeOfSymbolAtLocation(symbol, ident);
  const fits = (sig: ts.Signature) =>
    (argumentCount === undefined || acceptsArgumentCount(sig, argumentCount)) &&
    receiverMatchesFirstParam(typeChecker, receiverType, sig, ident);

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

  const propType = typeChecker.getTypeOfSymbolAtLocation(prop, ident);
  for (const sig of propType.getCallSignatures()) {
    if (fits(sig)) {
      return { methodName, forType: "", qualifier: ident.text };
    }
  }

  return undefined;
}

/** Check if a declaration has the @extension decorator. */
export function hasExtensionDecorator(node: ts.Node): boolean {
  if (!ts.canHaveDecorators(node)) return false;
  const decorators = ts.getDecorators(node);
  if (!decorators) return false;
  for (const decorator of decorators) {
    const expr = decorator.expression;
    if (ts.isIdentifier(expr) && expr.text === "extension") return true;
    if (
      ts.isCallExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "extension"
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Is every declaration of `prop` in a default lib file (`lib.*.d.ts`)? Asked
 * of the program when there is one: a lib file's `/// <reference
 * no-default-lib="true"/>` (`hasNoDefaultLib`) is not something every
 * TypeScript version's lib files carry.
 */
export function isDefaultLibMember(prop: ts.Symbol, program?: ts.Program): boolean {
  const decls = prop.getDeclarations();
  if (!decls || decls.length === 0) return false;
  return decls.every((d) => {
    const sf = d.getSourceFile();
    return program?.isSourceFileDefaultLibrary(sf) || sf.hasNoDefaultLib;
  });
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
 * What an extension match runs, for de-duplication: two matches with the same
 * target run the same function, whatever names lead to it.
 *
 * - A function, or a member that is written once, in an object literal or as a
 *   module's or namespace's export: its declaration, found through imports,
 *   aliases, spreads, shorthand (`{ tag }`) and names (`{ tag: First.tag }`).
 * - A member that only a type names (an interface, a class, the object that a
 *   factory returns): the declaration of the object. `const Hex: Format` and
 *   `const Bin: Format` share the member of `Format`, not its function.
 *   For a typeclass instance (`isInstance`) it is the typeclass's member all
 *   the same: `eqNumber.equals` and `ordNumber.equals` are both `Eq`'s.
 *
 * Compared by declaration, not by symbol: `{ ...First }` and
 * `Object.freeze(First)` have member symbols of their own, declared by First's.
 */
function extensionTarget(
  checker: ts.TypeChecker,
  ident: ts.Identifier,
  ext: StandaloneExtensionInfo,
  isInstance = false
): ts.Declaration | undefined {
  const sym = checker.getSymbolAtLocation(ident);
  if (!sym) return undefined;
  if (ext.qualifier === undefined) return valueNamed(checker, sym);
  if (!isInstance) return memberTarget(checker, sym, ident, ext.methodName);
  const member = checker.getTypeOfSymbolAtLocation(sym, ident).getProperty(ext.methodName);
  return member && valueNamed(checker, member);
}

/** How many names {@link valueNamed} follows: a cycle (`const a = b, b = a`) ends. */
const MAX_NAMES = 16;

/** The declaration that gives `symbol` its value, through aliases and `const a = b`. */
function valueNamed(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  depth = 0
): ts.Declaration | undefined {
  const named = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  // A mapped type's or a spread's member has declarations and no valueDeclaration.
  const declaration = named.valueDeclaration ?? named.declarations?.[0];
  if (!declaration || depth >= MAX_NAMES) return declaration;
  let from: ts.Symbol | undefined;
  if (ts.isShorthandPropertyAssignment(declaration)) {
    from = checker.getShorthandAssignmentValueSymbol(declaration);
  } else if (
    ts.isPropertyAssignment(declaration) ||
    (ts.isVariableDeclaration(declaration) && isConst(declaration))
  ) {
    let value = declaration.initializer;
    while (
      value &&
      (ts.isParenthesizedExpression(value) ||
        ts.isAsExpression(value) ||
        ts.isSatisfiesExpression(value))
    ) {
      value = value.expression;
    }
    if (value && ts.isIdentifier(value)) {
      from = checker.getSymbolAtLocation(value);
    } else if (value && ts.isPropertyAccessExpression(value)) {
      const object = checker.getSymbolAtLocation(value.expression);
      const { expression, name } = value;
      const target = object && memberTarget(checker, object, expression, name.text, depth + 1);
      return target ?? declaration;
    }
  }
  const source = from && valueNamed(checker, from, depth + 1);
  // A copy of a `let` is what the variable held at that moment.
  if (!source || (ts.isVariableDeclaration(source) && !isConst(source))) return declaration;
  return source;
}

function isConst(declaration: ts.VariableDeclaration): boolean {
  return (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0;
}

/** The target ({@link extensionTarget}) of the member `name` of `object`, the value at `at`. */
function memberTarget(
  checker: ts.TypeChecker,
  object: ts.Symbol,
  at: ts.Node,
  name: string,
  depth = 0
): ts.Declaration | undefined {
  const member = checker.getTypeOfSymbolAtLocation(object, at).getProperty(name);
  const holder = valueNamed(checker, object, depth + 1);
  if (!member) return undefined;
  return !holder || isWrittenOnceFor(member, holder)
    ? valueNamed(checker, member, depth + 1)
    : holder;
}

/**
 * Is `member` the one function that `holder` has under that name? A module's
 * or namespace's export is. So is a member of an object literal that is
 * evaluated once for `holder`: not inside a function (a factory) or a field of
 * a class that `holder` is outside of.
 */
function isWrittenOnceFor(member: ts.Symbol, holder: ts.Declaration): boolean {
  if (ts.isSourceFile(holder) || ts.isModuleDeclaration(holder)) return true;
  const written = member.valueDeclaration ?? member.declarations?.[0];
  if (!written) return false;
  if (!ts.isObjectLiteralExpression(written.parent)) {
    // The namespace of a function or a class that it is merged with.
    return ts.isFunctionDeclaration(written) || ts.isVariableDeclaration(written);
  }
  const evaluatedIn = ts.findAncestor(
    written.parent,
    (n) => ts.isFunctionLike(n) || ts.isPropertyDeclaration(n)
  );
  return !evaluatedIn || ts.findAncestor(holder, (n) => n === evaluatedIn) !== undefined;
}

/**
 * An instance form that a published `.d.ts` keeps: an `@impl`/`@instance`
 * JSDoc tag. (`@derive` companions are read from the derived type's own
 * declaration, never an imported variable, so they don't come through here;
 * their methods reach a call through typeclass method sugar.)
 */
function isDeclarationVisibleInstance(inst: ScannedInstance): boolean {
  return inst.detectedVia === "impl-tag";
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
 * `receiver.method()` as an object extension provider?
 *
 * An opted-in extension object (`EffectExt`) serves any receiver its
 * member's first parameter accepts, but a typeclass instance is FOR one
 * type, whether or not its import is opted in. With
 * `@impl Show<Color>` on a numeric enum, `number` is assignable to `Color`,
 * so `n.show()` on `n: number` became `showColor.show(n)`. An instance
 * serves only receivers of its own instance type, compared by identity
 * (CLAUDE.md "Deciding what a type is"): the same type, or the same symbol
 * after alias resolution with identical type arguments. A literal receiver
 * (`Color.Red`, `3`) is widened by the checker to its base type first.
 * A receiver NARROWED from a union instance type is served too: for
 * `@impl Describe<Shape>` with `type Shape = Circle | Square`, `t.describe()`
 * where `if (t.kind === "circle")` made `t` a `Circle` -- each member of the
 * receiver (one, or a union) is, by identity, a member of the instance's
 * union type. Assignability is not used, so enum and number never match each
 * other. A receiver that only matches the instance's type by shape is left
 * to the typeclass method-sugar path, which applies its own instance policy.
 *
 * What counts as an instance is read by the instance scanner, the same way
 * instance resolution reads it (an `@impl`/`@instance` tag,
 * `derived<TC<T>>()`, or a `TC<T>` annotation naming a declared typeclass);
 * any other value (empty `instances`) is not affected. An instance of a higher-kinded typeclass
 * (`@impl Functor<OptionF>`) is for a type constructor, not a type, so this
 * check does not apply to it and it keeps the plain first-parameter match.
 * An instance whose type the scanner could not resolve serves nothing here.
 */
function instancesServeReceiver(
  env: ExtensionImportEnv,
  instances: readonly ScannedInstance[],
  receiverType: ts.Type
): boolean {
  if (instances.length === 0) return true;
  const checker = env.checker;
  const receiver = widenLiteralType(checker, receiverType);
  return instances.some((inst) => {
    const tc = instanceTypeclassRef(inst);
    if (env.program && isHktTypeclass(env.program, tc)) return true;
    const forType = inst.forType;
    if (forType === undefined) return false;
    if (isSameTypeByIdentity(checker, receiver, forType, 0)) return true;
    // A narrowed union receiver: every member of it is a member of the
    // instance's union type, by identity.
    if (!forType.isUnion()) return false;
    const members = receiver.isUnion() ? receiver.types : [receiver];
    return members.every((m) => forType.types.some((u) => isSameTypeByIdentity(checker, m, u, 0)));
  });
}

/** A literal type (or a union of literals) widened to its base type by the checker. */
function widenLiteralType(checker: ts.TypeChecker, t: ts.Type): ts.Type {
  const isLiteral = (m: ts.Type) => (m.flags & ts.TypeFlags.Literal) !== 0;
  if (!(t.isUnion() ? t.types.every(isLiteral) : isLiteral(t))) return t;
  return checker.getBaseTypeOfLiteralType(t);
}

function isReferenceType(type: ts.Type): type is ts.TypeReference {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}

/**
 * Are `a` and `b` the same type by identity: the same type object, or the
 * same declaring symbol (aliases resolved) with pairwise identical type
 * arguments? Never assignability or printed names.
 */
function isSameTypeByIdentity(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  depth: number
): boolean {
  if (a === b) return true;
  if (depth > 8) return false;
  const symbolOf = (t: ts.Type) => {
    const s = t.aliasSymbol ?? t.getSymbol();
    return s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  };
  const sa = symbolOf(a);
  if (!sa || sa !== symbolOf(b)) return false;
  const argsOf = (t: ts.Type): readonly ts.Type[] =>
    t.aliasSymbol
      ? (t.aliasTypeArguments ?? [])
      : isReferenceType(t)
        ? checker.getTypeArguments(t)
        : [];
  const aa = argsOf(a);
  const ba = argsOf(b);
  return (
    aa.length === ba.length &&
    aa.every((t, i) => isSameTypeByIdentity(checker, t, ba[i], depth + 1))
  );
}
