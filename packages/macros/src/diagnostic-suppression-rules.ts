/**
 * Built-in diagnostic suppression rules for @typesugar/macros
 *
 * Every rule here is registered by `registerAllDiagnosticSuppressionRules`
 * (diagnostic-suppression-registration.ts, whose
 * `ALL_DIAGNOSTIC_SUPPRESSION_RULE_NAMES` is the complete list, with core's
 * MacroGenerated); each `create*Rule` below documents what it suppresses.
 *
 * (The former NewtypeAssignment rule was removed in 2026-10: since
 * @typesugar/type-system's `UnwrapNewtype` reads a phantom base slot,
 * `wrap<T>()` and the newtype constructors type-check with no suppression.)
 *
 * Every rule must only hide a diagnostic the transformer will actually make
 * valid: an extra red squiggle is far less harmful than a hidden real bug.
 *
 * @see PEP-011 Waves 3-5
 */

import ts from "typescript";
import type {
  DiagnosticSuppressionContext,
  DiagnosticSuppressionRule,
  LabelBinding,
  MacroContext,
  TypeRewriteEntry,
  TypeclassRef,
} from "@typesugar/core";
import {
  TypeclassRefSet,
  getTypeRewriteForType,
  isDiagnosticSuppressionAuditEnabled,
  isErrorType,
  isSyntheticNode,
  isInDeclaration,
  linkedType,
  rewrittenArgumentCount,
  globalResolutionScope,
  ResolutionScopeTracker,
  scanImportsForScope,
  deriveMacroAt,
  forEachDescendant,
  isInOptedOutScope,
  deriveNamesOf,
  isImportUsedByJSDocTag,
  isLabelValueTag,
  isLabelValueWrapper,
  isWriteTarget,
  packageNameOfFile,
  packageOfSpecifier,
  symbolReadBy,
} from "@typesugar/core";
import { getTypeclassesForMethod } from "./typeclass.js";
import {
  getOperatorCandidates,
  getTypeclassesDeclaringMethod,
  type MethodCandidate,
} from "./typeclass-index.js";
import { getOperatorString } from "./operators.js";
import { isDeriveOff } from "./derive-opt-out.js";
import { derivedTypeclassesOf } from "./instance-scanner.js";
import { resolveInstance } from "./instance-resolver.js";
import {
  chooseExtensionMatch,
  extensionImportUses,
  findImportedExtensionMatches,
  importClauseBindings,
  findLocalExtensionMatches,
  localExtensionDeclarations,
  isImportExtensionInScopeAt,
  type ExtensionImportEnv,
  type ExtensionImportUses,
} from "./extension-imports.js";
import { hasGenericDerivation } from "./auto-derive.js";
import {
  chainBinary,
  isPrimitiveByFlags,
  PRIMITIVE_RESULT_OPERATORS,
  operatorRewriteResult,
  rewrittenOperandType,
  type OperatorChainHooks,
} from "./operator-chain-types.js";
import {
  activatedMethodTypeclasses,
  activatedOperatorTypeclasses,
  operatorActivation,
} from "./syntax-activation.js";

/**
 * Create the ExtensionMethodCall diagnostic suppression rule.
 *
 * Suppresses TS2339 (and TS2551, the same error with a "did you mean"
 * suggestion: `user.info()` where `user` has `infos`) when the "missing"
 * property is a typeclass's method (`p.equals(q)`), or an extension method that
 * the transformer will rewrite at emit time. TypeScript is given most extension
 * calls as function calls (transformer-core's function-calls.ts), so this is for
 * a host that doesn't do that, and for what is left (an extension on what a
 * typeclass's method returns). Of extensions, checks both:
 * - The standalone extension registry (from `@extension`)
 * - Import-scoped resolution (any imported function whose name matches and whose
 *   first parameter accepts the receiver type, generic parameters erased to
 *   their constraints as the transformer matches them)
 *
 * TS2551 is the same error when the type has a member with a similar name
 * (`xs.sortBy(...)` on an array: "Did you mean 'sort'?"; remeda case study
 * F8).
 *
 * Also suppresses TS7006 on an untyped parameter of a callback passed to such
 * a call (`eff.map((x) => x * 2)`), which has no contextual type until the
 * call is rewritten.
 */
export function createExtensionMethodCallRule(): DiagnosticSuppressionRule {
  return {
    name: "ExtensionMethodCall",
    errorCodes: [2339, 2551, 7006],

    shouldSuppress(
      diagnostic: ts.Diagnostic,
      checker: ts.TypeChecker,
      sourceFile: ts.SourceFile,
      context?: DiagnosticSuppressionContext
    ): boolean {
      if (diagnostic.start === undefined || diagnostic.length === undefined) {
        return false;
      }

      if (diagnostic.code === 7006) {
        return isCallbackOfRewrittenCall(diagnostic, checker, sourceFile, context);
      }

      // Extract the property name from the diagnostic message.
      // TS2339 message format: "Property 'X' does not exist on type 'Y'."
      // TS2551 adds " Did you mean 'Z'?".
      const messageText = flattenMessage(diagnostic.messageText);
      const propertyName = extractPropertyName(messageText);
      if (!propertyName) return false;

      // Find the AST node at the diagnostic position — should be the property name
      // in a property access expression (e.g., the `clamp` in `(42).clamp(...)`)
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length);
      if (!node) return false;

      // Walk up to the PropertyAccessExpression
      const propAccess = findPropertyAccess(node);
      if (!propAccess) return false;

      // Verify the property name matches what the diagnostic reports
      if (propAccess.name.text !== propertyName) return false;

      // The rewrite handles calls only: a property read (`const f = user.info`)
      // is left as written, so its error stands.
      const call = propAccess.parent;
      if (!ts.isCallExpression(call) || call.expression !== propAccess) return false;

      return isRewrittenMethodCall(propAccess, checker, sourceFile, context);
    },
  };
}

/**
 * Is `recv.method` (a property the receiver's type lacks) a call the
 * transformer rewrites: a same-file `@extension` or an imported extension,
 * or typeclass method sugar?
 */
function isRewrittenMethodCall(
  propAccess: ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  context: DiagnosticSuppressionContext | undefined
): boolean {
  const propertyName = propAccess.name.text;
  const receiver = propAccess.expression;
  // No value that a function can be given: the call is left as it is.
  if (receiver.kind === ts.SyntaxKind.SuperKeyword) return false;
  let receiverType: ts.Type;
  try {
    receiverType = linkedType(checker, propAccess, checker.getTypeAtLocation(receiver));
  } catch (e) {
    if (isDiagnosticSuppressionAuditEnabled()) {
      console.error(`[DiagnosticSuppression] ExtensionMethodCall: ${e}`);
    }
    return false;
  }

  const typeName = checker.typeToString(receiverType);

  // The rewrite skips extension functions and typeclass method sugar in a
  // scope opted out of extensions ("use no typesugar extensions"; rewriting.ts
  // checkMethodCallDispatchGuards, method-sugar.ts tryResolveTypeclassMethod),
  // so the TS2339 stands there.
  if (
    isInOptedOutScope(
      sourceFile,
      propAccess,
      scopeTrackerOf(sourceFile, context?.program),
      "extensions"
    )
  ) {
    return false;
  }

  // The rewrite passes the receiver plus the call's arguments; a provider
  // that can't take them is not one (remeda case study F9).
  const call = propAccess.parent;
  const argumentCount =
    ts.isCallExpression(call) && call.expression === propAccess
      ? rewrittenArgumentCount(call)
      : undefined;

  // 1. This file's own `@extension` declarations (the rewrite's same-file
  // decision, findLocalExtensionMatches).
  const env: ExtensionImportEnv = {
    checker,
    program: context?.program,
    sourceFile,
    warn: (_node, message) => reportCheckerFailure("ExtensionMethodCall", message),
  };
  if (
    findLocalExtensionMatches(env, propAccess, propertyName, receiverType, argumentCount).length
  ) {
    return true;
  }

  // 2. Import-scoped resolution: scan imports for a matching function.
  if (
    resolveExtensionFromImports(
      sourceFile,
      propertyName,
      receiverType,
      checker,
      context?.program,
      propAccess,
      argumentCount
    )
  ) {
    return true;
  }

  // 3. Typeclass instance method (derived / @impl): e.g. `p.equals(q)` is
  // rewritten by the transformer to `Point.Eq.equals(p, q)`. Suppress the
  // pre-transform TS2339 when the method belongs to a typeclass whose
  // method syntax is active here (as the rewrite requires) and that the
  // receiver's type derives.
  if (
    resolveTypeclassInstanceMethod(
      propertyName,
      typeName,
      receiverType,
      checker,
      sourceFile,
      context?.program
    )
  ) {
    return true;
  }

  // 4. Typeclass instance method over a PRIMITIVE: e.g. `n.equals(m)` for
  // `n: number` is rewritten to `eqNumber.equals(n, m)` when Eq method
  // syntax is active AND an Eq<number> instance is in scope; decided by
  // the same scope resolution the rewrite uses.
  return resolvePrimitiveTypeclassMethod(
    propertyName,
    typeName,
    receiverType,
    checker,
    sourceFile,
    context?.program
  );
}

/**
 * TS7006 ("Parameter implicitly has an 'any' type") on an untyped parameter
 * of a callback passed to a method call the transformer rewrites
 * (`eff.map((x) => x * 2)` with `EffectExt` imported). Before expansion the
 * call is an error (TS2339, suppressed above), so the callback gets no
 * contextual type; after expansion (`EffectExt.map(eff, (x) => x * 2)`) it
 * does. Only when the receiver's type has no such property of its own, so a
 * real method's callback is never affected. The callback may sit inside an
 * array or object literal argument (remeda's `xs.sortBy([(u) => u.score,
 * "desc"])`, F8): the literal gets its contextual type from the same call.
 */
function isCallbackOfRewrittenCall(
  diagnostic: ts.Diagnostic,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  context: DiagnosticSuppressionContext | undefined
): boolean {
  const node = findNodeAtPosition(sourceFile, diagnostic.start!, diagnostic.length ?? 1);
  if (!node || isSyntheticNode(node)) return false;
  const param = ts.isParameter(node) ? node : node.parent;
  if (!param || !ts.isParameter(param) || param.type) return false;
  const fn = param.parent;
  if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return false;
  const arg = enclosingLiteralArgument(fn);
  const call = arg.parent;
  if (!call || !ts.isCallExpression(call) || !call.arguments.includes(arg)) return false;
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  try {
    const receiverType = checker.getTypeAtLocation(callee.expression);
    const own = checker.getPropertyOfType(
      checker.getApparentType(checker.getNonNullableType(receiverType)),
      callee.name.text
    );
    if (own && !isGlobalAugmentationStubSymbol(own)) return false;
  } catch (e) {
    reportCheckerFailure("ExtensionMethodCall callback", e);
    return false;
  }
  return isRewrittenMethodCall(callee, checker, sourceFile, context);
}

/**
 * The outermost expression `fn` is an element or property value of, through
 * parenthesised, array literal and object literal (property assignment)
 * levels; `fn` itself when it is none of those.
 */
function enclosingLiteralArgument(fn: ts.Expression): ts.Expression {
  let node: ts.Expression = fn;
  for (;;) {
    const parent: ts.Node = node.parent;
    if (ts.isParenthesizedExpression(parent) || ts.isArrayLiteralExpression(parent)) {
      node = parent;
    } else if (
      ts.isPropertyAssignment(parent) &&
      parent.initializer === node &&
      ts.isObjectLiteralExpression(parent.parent)
    ) {
      node = parent.parent;
    } else {
      return node;
    }
  }
}

/** Is every declaration of `prop` inside a `declare global { ... }` block (std's stubs)? */
function isGlobalAugmentationStubSymbol(prop: ts.Symbol): boolean {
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
 * Check whether `methodName` is a typeclass method the transformer will
 * rewrite for a PRIMITIVE receiver: `n.equals(m)` for `n: number` becomes
 * `eqNumber.equals(n, m)` when Eq method syntax is active in this file AND an
 * `Eq<number>` instance resolves from its scope, the same resolution the
 * rewrite uses (method-sugar.ts: `resolveInstance`, literal receivers widened
 * by the checker). Activation alone isn't enough: with
 * `import "@typesugar/std/syntax/eq"` and no instance in scope the call is
 * left as written, a TypeError at run time, and `typesugar build` used to
 * hide its TS2339 while `typesugar check` reported it. Primitive by the
 * type's flags, not its printed name.
 */
function resolvePrimitiveTypeclassMethod(
  methodName: string,
  _typeName: string,
  receiverType: ts.Type,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  program: ts.Program | undefined
): boolean {
  // The rewrite resolves the instance from scope (method-sugar.ts), so this
  // does too: without the program it can't, and suppresses nothing.
  if (!program) return false;
  const candidates = typeclassesForMethod(methodName, program);
  if (!candidates) return false;

  const primitive =
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.StringLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike;
  if (!(receiverType.flags & primitive)) return false;
  const ctx = { typeChecker: checker, program, sourceFile } as unknown as MacroContext;

  for (const candidate of candidates) {
    const tc = candidate.typeclass;
    if (!isMethodSyntaxActive(sourceFile, tc, program)) continue;
    try {
      // A literal receiver (`(7).equals(7)`) is retried with its base type,
      // widened by the checker, as the rewrite does. The typeclass by identity.
      let r = resolveInstance(ctx, tc, receiverType);
      const widened = checker.getBaseTypeOfLiteralType(receiverType);
      if (!r && widened !== receiverType) r = resolveInstance(ctx, tc, widened);
      if (r?.kind === "resolved") return true;
    } catch (e) {
      if (isDiagnosticSuppressionAuditEnabled()) {
        console.error(`[DiagnosticSuppression] resolvePrimitiveTypeclassMethod: ${e}`);
      }
    }
  }
  return false;
}

/**
 * The typeclasses declaring `methodName`. With the program, every
 * `@typeclass` in it (plus the built-in seed), read from the declarations
 * as the rewrite reads them (method-sugar.ts: `getMethodCandidates`): the
 * standard definitions alone missed a typeclass the file defines itself, so
 * its `.show()` was a TS2339 under `typesugar check` although the transform
 * rewrites it. Without the program, the standard definitions.
 */
function typeclassesForMethod(
  methodName: string,
  program: ts.Program | undefined
): MethodCandidate[] | undefined {
  // Without a program, std's typeclasses, by (module, name).
  if (!program) {
    return getTypeclassesForMethod(methodName)?.map((e) => ({
      typeclass: { module: "@typesugar/std", name: e.typeclass },
      method: e.method,
    }));
  }
  const found = getTypeclassesDeclaringMethod(program, methodName);
  return found.length > 0 ? found : undefined;
}

/**
 * Whether `tc`'s method syntax is active in `sourceFile`, as the rewrite
 * decides it (method-sugar.ts): an activation import, or the typeclass
 * defined in the file, by identity. The transformer leaves the method call as
 * written otherwise, so its TS2339 is real.
 */
function isMethodSyntaxActive(
  sourceFile: ts.SourceFile,
  tc: TypeclassRef,
  program: ts.Program | undefined
): boolean {
  // `typesugar check` filters diagnostics BEFORE it runs the transform, so
  // the global scope may not have this file yet: with the program, the
  // activation is computed the way the transform pass computes it.
  if (program && activatedMethodTypeclasses(program, sourceFile).has(tc)) return true;
  return (
    globalResolutionScope.isMethodSyntaxActivated(sourceFile.fileName, tc) ||
    globalResolutionScope.getDefinedTypeclasses(sourceFile.fileName).has(tc)
  );
}

/**
 * Check whether `methodName` is a typeclass method that the receiver's type
 * derives — i.e. the transformer will rewrite `recv.methodName(...)` to the
 * companion call `Type.TC.methodName(recv, ...)`.
 *
 * This is decided from the AST (the receiver type's declaration carries a
 * `@derive(...)` decorator or `@derive` JSDoc tag), NOT from the
 * instance registry: `typesugar check` runs with `noEmit`, so the transformer
 * never runs and the registry is empty at diagnostic-filter time. The annotation
 * is always present in the source, so it is the reliable signal — and it works
 * for both the decorator and JSDoc trigger forms.
 */
function resolveTypeclassInstanceMethod(
  methodName: string,
  _typeName: string,
  receiverType: ts.Type,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  program: ts.Program | undefined
): boolean {
  const candidates = typeclassesForMethod(methodName, program);
  if (!candidates) return false;
  const active = new TypeclassRefSet(
    candidates.map((c) => c.typeclass).filter((tc) => isMethodSyntaxActive(sourceFile, tc, program))
  );
  if (active.size === 0) return false;

  const symbol = receiverType.getSymbol() ?? receiverType.aliasSymbol;
  const declarations = symbol?.getDeclarations();
  if (!declarations) return false;

  for (const decl of declarations) {
    for (const derived of derivedTypeclassesAt(checker, decl, program)) {
      if (active.has(derived.typeclass)) return true;
    }
  }
  return false;
}

/**
 * The typeclasses a declaration's `@derive(...)` derives, by identity
 * ({@link derivedTypeclassesOf}); a checker failure is reported under the
 * audit flag and that name left out.
 */
function derivedTypeclassesAt(
  checker: ts.TypeChecker,
  decl: ts.Node,
  program: ts.Program | undefined
): Array<{ name: string; typeclass: TypeclassRef }> {
  return derivedTypeclassesOf(checker, decl, program, (_name, e) =>
    reportCheckerFailure("DeriveAnnotation", e)
  );
}

/**
 * Does the code in `node` name a value that a derive still has to make, or a class, namespace or
 * module that lacks one?
 *
 * `@derive(Eq)` on `Point` makes a companion, `namespace Point { export const Eq = ... }`, for
 * `Point.Eq.equals(a, b)`, and `@derive(Destructure)` a constructor, for `Point(1, 2)`. As written
 * there is neither, so TypeScript has no type for it or for what is made of it: `Point.Eq`,
 * `{ ...Shop }.Item`, `[1].map(Point)[0].x`. It can't judge that code before it is expanded.
 *
 * By identity: the declarations of the symbol that the checker gives, and their `@derive` decorators
 * or JSDoc tags. What only names a type (`p: Point`), or imports or exports one, isn't such code, nor
 * is the use of a class or namespace for what it has as written: `new Box()`, or `Shop.open()`. A type
 * whose derive makes a value where there is one, `const Point = 1`, is.
 *
 * `names`, to be quicker: those of {@link namesOfDerivedValues}. No other can be one. With them, the
 * import of a constructor that a derive makes counts too, as TypeScript has no type for its name.
 */
export function usesDerivedValue(
  checker: ts.TypeChecker,
  node: ts.Node,
  names?: ReadonlySet<string>
): boolean {
  const file = node.getSourceFile();
  if (names && node === file && !mayName(file, names)) return false;
  let isFound = false;
  const known = new Map<ts.Symbol | undefined, boolean>([[undefined, false]]);
  const isLacking = (symbol: ts.Symbol | undefined): boolean => {
    let answer = known.get(symbol);
    if (answer === undefined) known.set(symbol, (answer = lacksDerivedValue(checker, symbol!)));
    return answer;
  };
  const isUse = (name: ts.Identifier, symbol: ts.Symbol | undefined): boolean =>
    isLacking(symbol) && !isUsedAsWritten(checker, name, symbol!);
  const isUseOfName = (n: ts.Identifier): boolean => {
    if (isDerivableDeclaration(n.parent) && n.parent.name === n) {
      return isMadeBesideOther(checker, n.parent);
    }
    if (ts.isModuleDeclaration(n.parent)) return false;
    if (isOfType(n) || isWriteTarget(n)) {
      // Only the constructor of a variant, `Circle`, which isn't declared. Not by its symbol: to ask
      // for that of the `y` in `y = 1` would mark `y` as used.
      const { Type, Value, Namespace } = ts.SymbolFlags;
      const isDeclared = checker.resolveName(n.text, n, Type | Value | Namespace, false);
      return !isDeclared && isDerivedInScope(checker, n);
    }
    const symbol = symbolReadBy(checker, n);
    // What is only a type isn't the symbol of its name where that is read as a value.
    const { Type, Namespace } = ts.SymbolFlags;
    return (
      isUse(n, symbol) ||
      isUse(n, checker.resolveName(n.text, n, Type | Namespace, true)) ||
      (!symbol && isDerivedInScope(checker, n))
    );
  };
  forEachDescendant(node, (n) => {
    if (isFound) return false;
    switch (n.kind) {
      case ts.SyntaxKind.ImportDeclaration:
      case ts.SyntaxKind.ExportDeclaration:
        isFound = !!names && namesWhatIsMissing(checker, n as ImportOrExport, names);
        return false;
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
        // `import("./shapes.js")`, and `typeof import("./shapes.js")`
        if (isOfType(n)) return;
        isFound = isLacking(checker.getSymbolAtLocation(n));
        return;
      case ts.SyntaxKind.ThisKeyword:
      case ts.SyntaxKind.MetaProperty:
        isFound = isClassThatLacks(checker, n);
        return;
      case ts.SyntaxKind.Identifier: {
        const name = n as ts.Identifier;
        // `typeof this.Eq` has an identifier.
        if (name.text === "this") isFound = isClassThatLacks(checker, n);
        else if (!names || names.has(name.text)) isFound = isUseOfName(name);
      }
    }
  });
  return isFound;
}

type ImportOrExport = ts.ImportDeclaration | ts.ExportDeclaration;

/** Does `statement` import, or export again, one of `names` that nothing declares: a constructor? */
function namesWhatIsMissing(
  checker: ts.TypeChecker,
  statement: ImportOrExport,
  names: ReadonlySet<string>
): boolean {
  const clause = ts.isImportDeclaration(statement)
    ? statement.importClause?.namedBindings
    : statement.exportClause;
  if (!clause || ts.isNamespaceImport(clause) || ts.isNamespaceExport(clause)) return false;
  return clause.elements.some(({ name, propertyName = name }: ts.ImportOrExportSpecifier) => {
    if (!names.has(propertyName.text)) return false;
    const symbol = checker.getSymbolAtLocation(name);
    return !symbol || !targetOf(checker, symbol).declarations;
  });
}

/**
 * Can code in `file` name one of `names`, or a module: `import("./shapes.js")`? A type that derives
 * has its own name there, so `this` in a class that does needs no more.
 */
function mayName(file: ts.SourceFile, names: ReadonlySet<string>): boolean {
  // What the parser and the program collected
  const { identifiers, imports } = file as {
    identifiers?: ReadonlyMap<string, string>;
    imports?: readonly ts.StringLiteralLike[];
  };
  if (!identifiers || !imports) return true;
  const isOfStatement = ({ parent }: ts.Node): boolean =>
    ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent);
  if (!imports.every(isOfStatement)) return true;
  for (const name of names) if (identifiers.has(name)) return true;
  return false;
}

/**
 * Is `node` a class whose derives make a member, without its name, and not there for what it has as
 * written: the `this` of a static member, or a `new.target`?
 */
function isClassThatLacks(checker: ts.TypeChecker, node: ts.Node): boolean {
  const cls = classItselfAt(node);
  if (!cls || !ts.isClassDeclaration(cls) || isReadForWhatItHas(checker, node)) return false;
  return companionMembersOf(checker, cls).length > 0;
}

/** The class that `node`, a `this` or a `new.target`, is: not the `this` of what isn't static. */
function classItselfAt(node: ts.Node): ts.ClassLikeDeclaration | undefined {
  const isTarget = ts.isMetaProperty(node);
  if (isTarget && node.keywordToken !== ts.SyntaxKind.NewKeyword) return undefined;
  const member = ts.findAncestor(node, ts.isClassElement);
  if (!member || !ts.isClassLike(member.parent)) return undefined;
  const isStatic =
    ts.isClassStaticBlockDeclaration(member) || hasModifier(member, ts.SyntaxKind.StaticKeyword);
  return isTarget || isStatic ? member.parent : undefined;
}

/**
 * Is there another value where a derive on `decl` puts its companion: `const Point = 1`, or an
 * import, beside `interface Point`, or the `static Eq` of a class that derives `Eq`? (One beside a
 * constructor, `const destructurePoint = 1`, is an error of the derive itself, which makes nothing.)
 */
function isMadeBesideOther(checker: ts.TypeChecker, decl: DerivableDeclaration): boolean {
  if (!decl.name) return false;
  const members = companionMembersOf(checker, decl);
  if (members.length === 0) return false;
  const own = checker.getSymbolAtLocation(decl.name)?.exports;
  if (members.some((m) => own?.has(ts.escapeLeadingUnderscores(m)))) return true;
  const other = checker.resolveName(decl.name.text, decl, ts.SymbolFlags.Value, true);
  if (!other) return false;
  const exportOf = (d: ts.Declaration): ts.ModifierFlags =>
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.ExportDefault;
  // `namespace Point` can't be merged with the companion of an `export interface Point`.
  const canBeAddedTo = (d: ts.Declaration): boolean =>
    d === decl ||
    ts.isInterfaceDeclaration(d) ||
    (ts.isModuleDeclaration(d) && exportOf(d) === exportOf(decl));
  return !other.declarations?.every(canBeAddedTo);
}

/**
 * Is `symbol` a class or namespace that `name` only uses for what it has as written: `new Box()`,
 * `box instanceof Box`, `Box.zero`?
 */
function isUsedAsWritten(checker: ts.TypeChecker, name: ts.Identifier, symbol: ts.Symbol): boolean {
  if (!isValue(targetOf(checker, symbol))) return false;
  const isMember = ts.isPropertyAccessExpression(name.parent) && name.parent.name === name;
  return isReadForWhatItHas(checker, isMember ? name.parent : name);
}

/** Is `value`, a class or namespace, there to be made, tested for, or read a member of that it has? */
function isReadForWhatItHas(checker: ts.TypeChecker, value: ts.Node): boolean {
  const { parent } = value;
  if (ts.isNewExpression(parent)) return parent.expression === value;
  if (ts.isBinaryExpression(parent)) {
    return parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && parent.right === value;
  }
  // What lacks one itself, as the `Item` of `Shop.Item`, is looked at for its own name.
  if (!ts.isPropertyAccessExpression(parent)) return false;
  return (
    checker.getSymbolAtLocation(parent.name) !== undefined && !isInheritedInstead(checker, parent)
  );
}

/** Is `access` the `Dog.Clone` that `Dog` inherits as written, where it derives one of its own? */
function isInheritedInstead(
  checker: ts.TypeChecker,
  { expression, name: { text } }: ts.PropertyAccessExpression
): boolean {
  const cls = checker.getTypeAtLocation(expression).symbol as ts.Symbol | undefined;
  if (!cls || !(cls.flags & ts.SymbolFlags.Class)) return false;
  if (cls.exports?.has(ts.escapeLeadingUnderscores(text))) return false;
  return expandedDeclarations(cls).some(
    (d) => ts.isClassDeclaration(d) && companionMembersOf(checker, d).includes(text)
  );
}

/** Is `name` read in a type, and not as a value: `p: Shop.Item`, but not `typeof Shop`? */
function isOfType(name: ts.Node): boolean {
  while (ts.isQualifiedName(name.parent)) name = name.parent;
  const { parent } = name;
  if (ts.isLiteralTypeNode(parent))
    return !ts.isImportTypeNode(parent.parent) || !parent.parent.isTypeOf;
  return ts.isPartOfTypeNode(name);
}

/**
 * The names of what {@link usesDerivedValue} looks for in the code of `program`: of the types that
 * derive, of what is made beside them, of the namespaces around them, and of the imports and exports
 * of any of these. Empty if nothing derives.
 */
export function namesOfDerivedValues(program: ts.Program): ReadonlySet<string> {
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles().filter((file) => !file.isDeclarationFile);
  const names = new Set<string>();
  for (const file of files) {
    // `@derive`, or the older `@deriving`
    if (!file.text.includes("deriv")) continue;
    forEachDescendant(file, (node) => {
      if (!isDerivableDeclaration(node) || deriveNamesOf(checker, node).length === 0) return;
      if (node.name) names.add(node.name.text);
      for (const name of namesGeneratedBy(checker, node)) names.add(name);
      for (let around = node.parent; around; around = around.parent) {
        if (ts.isModuleDeclaration(around)) names.add(around.name.text);
      }
    });
  }
  if (names.size === 0) return names;

  names.add(ts.InternalSymbolName.Default);
  const known = new Map<ts.Symbol, boolean>();
  const isLacking = (symbol: ts.Symbol): boolean => {
    const target = targetOf(checker, symbol);
    let answer = known.get(target);
    if (answer === undefined) known.set(target, (answer = lacksDerivedValue(checker, target)));
    return answer;
  };
  for (const name of files.flatMap(aliasNamesIn)) {
    if (names.has(name.text)) continue;
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol && isLacking(symbol)) names.add(name.text);
  }
  return names;
}

/** The names that `file` gives to what it imports or exports again. (`import V = Shop.Vec` is a use.) */
function aliasNamesIn(file: ts.SourceFile): ts.Identifier[] {
  const names: Array<ts.ModuleExportName | undefined> = [];
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      const { name, namedBindings } = statement.importClause ?? {};
      names.push(name);
      if (namedBindings && ts.isNamespaceImport(namedBindings)) names.push(namedBindings.name);
      else names.push(...(namedBindings?.elements ?? []).map((element) => element.name));
    } else if (ts.isExportDeclaration(statement)) {
      const { exportClause } = statement;
      if (exportClause && ts.isNamespaceExport(exportClause)) names.push(exportClause.name);
      else names.push(...(exportClause?.elements ?? []).map((element) => element.name));
    }
  }
  return names.filter((name): name is ts.Identifier => !!name && ts.isIdentifier(name));
}

/**
 * Does a derive still have to make a value of `symbol`, in it or in what it exports: the constructor
 * of a type, the `Eq` of a type or a class, or `Circle` and `Item` in a namespace or module?
 */
function lacksDerivedValue(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  seen = new Set<ts.Symbol>()
): boolean {
  symbol = targetOf(checker, symbol);
  if (seen.has(symbol)) return false;
  seen.add(symbol);
  const isLacking = expandedDeclarations(symbol).some((d) => {
    if (isDerivableDeclaration(d)) return isNameOfDerivedValue(checker, d);
    // A namespace of types is no value, unless a derive makes one in it.
    return generatesValue(checker, [d], undefined, isValue(symbol));
  });
  if (isLacking) return true;
  if (!(symbol.flags & ts.SymbolFlags.Module)) return false;
  return [...checker.getExportsOfModule(symbol), ...allExportedBy(checker, symbol)].some((s) =>
    lacksDerivedValue(checker, s, seen)
  );
}

/** What `symbol` is, or what it stands for if it is an import or `export { Vec }`. */
function targetOf(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The modules that `module` has an `export * from "…"` of, also an `export type *` if asked. */
function allExportedBy(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  withTypeOnly = true
): ts.Symbol[] {
  const all = module.exports?.get(ts.InternalSymbolName.ExportStar)?.declarations ?? [];
  return all.filter(ts.isExportDeclaration).flatMap(({ moduleSpecifier, isTypeOnly }) => {
    if (!moduleSpecifier || (isTypeOnly && !withTypeOnly)) return [];
    return checker.getSymbolAtLocation(moduleSpecifier) ?? [];
  });
}

/** Does a derive make a value `name` that `module` exports, also through an `export *`? */
function exportsGeneratedValue(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  name: string,
  seen = new Set<ts.Symbol>()
): boolean {
  if (seen.has(module)) return false;
  seen.add(module);
  return (
    generatesValue(checker, module.declarations ?? [], name) ||
    allExportedBy(checker, module).some((m) => exportsGeneratedValue(checker, m, name, seen))
  );
}

/** Does a derive on a type in scope at `id` declare a value of its name? */
function isDerivedInScope(checker: ts.TypeChecker, id: ts.Identifier): boolean {
  for (let scope: ts.Node = id; scope; scope = scope.parent) {
    if (generatesValue(checker, [scope], id.text, false)) return true;
    if (!ts.isModuleDeclaration(scope)) continue;
    // What the other blocks of the namespace export is in scope too.
    const blocks = checker.getSymbolAtLocation(scope.name)?.declarations ?? [];
    if (generatesValue(checker, blocks, id.text)) return true;
  }
  return false;
}

/**
 * Create the DerivedDeclarationReference diagnostic suppression rule.
 *
 * A derive that declares values next to the type (`@derive(Destructure)`:
 * the constructor function `Point` or `Circle` and the instance
 * `destructurePoint`) declares them only in the expanded program. Checked as
 * written, the source reports them:
 * - TS2305 / TS2614 / TS2724 "Module has no exported member" on
 *   `import { Circle } from "./shapes"` and `export { Circle } from
 *   "./shapes"` (re-exporting them from an index file made the declaration
 *   emit, which stops on errors in the source, fail);
 * - under `verbatimModuleSyntax` / `isolatedModules`, TS1484 ("'Vec' is a
 *   type and must be imported using a type-only import") on `import { Vec }`
 *   and TS1205 ("Re-exporting a type ... requires using 'export type'") on
 *   `export { Vec } from "./vec"`, for a type whose derives make it a value:
 *   its companion (`namespace Vec { export const Eq = ... }`) or a value of
 *   its own name (`@derive(Destructure)`'s constructor). `export type` would
 *   remove the companion from the JavaScript, so the value form is the right
 *   one. The same for `export default Vec` (TS1284, TS1291, TS1292),
 *   `export = Vec` (TS1282) and `import V = Shop.Vec` (TS1269, TS1288).
 *
 * Suppressed only for a name the derive itself says it declares (its
 * `generatedNames`, from the same plan its expansion uses) on the declaration
 * the reference resolves to: the module the specifier imports from, or this
 * file's own derived types. TS1484 /
 * TS1205 and those like them are decided by identity: the symbol the checker resolves the
 * specifier to, followed through every alias, is a derived type declared in
 * source ({@link isDerivedValueSymbol}).
 */
export function createDerivedDeclarationReferenceRule(): DiagnosticSuppressionRule {
  return {
    name: "DerivedDeclarationReference",
    errorCodes: [...TYPE_AS_VALUE_CODES, 2305, 2614, 2724],

    shouldSuppress(
      diagnostic: ts.Diagnostic,
      checker: ts.TypeChecker,
      sourceFile: ts.SourceFile
    ): boolean {
      if (diagnostic.start === undefined || diagnostic.length === undefined) return false;
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length);
      if (!node) return false;
      if (TYPE_AS_VALUE_CODES.includes(diagnostic.code)) {
        // Reported on the specifier (`Vec as V`), or its only identifier.
        const spec = ts.isIdentifier(node) ? node.parent : node;
        if (!spec || !isImportOrExport(spec)) return false;
        if (isSyntheticNode(spec) || ("isTypeOnly" in spec && spec.isTypeOnly)) return false;
        try {
          if (!ts.isExportSpecifier(spec)) {
            return isDerivedValueName(
              checker,
              ts.isExportAssignment(spec) ? spec.expression : spec.name,
              false
            );
          }
          return isDerivedValueExport(checker, spec, false);
        } catch (e) {
          reportCheckerFailure("DerivedDeclarationReference", e);
          return false;
        }
      }
      if (!ts.isIdentifier(node)) return false;
      try {
        const spec = node.parent;
        if (!spec || (!ts.isImportSpecifier(spec) && !ts.isExportSpecifier(spec))) return false;
        const exported = spec.propertyName ?? spec.name;
        if (!ts.isIdentifier(exported)) return false;
        const declaration = ts.isImportSpecifier(spec)
          ? spec.parent.parent.parent
          : spec.parent.parent;
        const moduleSpecifier = declaration.moduleSpecifier;
        if (!moduleSpecifier) return false;
        const module = checker.getSymbolAtLocation(moduleSpecifier);
        return !!module && exportsGeneratedValue(checker, module, exported.text);
      } catch (e) {
        if (isDiagnosticSuppressionAuditEnabled()) {
          console.error(`[DiagnosticSuppression] DerivedDeclarationReference: ${e}`);
        }
        return false;
      }
    },
  };
}

/** A type is exported, or imported, as a value would be (18042, 18043: by a JavaScript file). */
const TYPE_AS_VALUE_CODES: readonly number[] = [
  1205, 1269, 1282, 1284, 1288, 1291, 1292, 1484, 18042, 18043,
];

function isImportOrExport(
  node: ts.Node
): node is
  | (ts.ImportClause & { readonly name: ts.Identifier })
  | ts.ImportSpecifier
  | ts.ExportSpecifier
  | ts.ExportAssignment
  | ts.ImportEqualsDeclaration {
  return (
    (ts.isImportClause(node) && !!node.name) ||
    ts.isImportSpecifier(node) ||
    ts.isExportSpecifier(node) ||
    ts.isExportAssignment(node) ||
    ts.isImportEqualsDeclaration(node)
  );
}

type DerivableDeclaration = ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration;

function isDerivableDeclaration(node: ts.Node): node is DerivableDeclaration {
  return (
    ts.isInterfaceDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isTypeAliasDeclaration(node)
  );
}

/** The value names the derives on `decl` declare (each derive's `generatedNames`). */
function namesGeneratedBy(checker: ts.TypeChecker, decl: DerivableDeclaration): string[] {
  const names: string[] = [];
  if (isDeriveOff(decl)) return names;
  for (const derive of deriveNamesOf(checker, decl)) {
    const macro = deriveMacroAt(checker, derive, decl);
    if (macro?.generatedNames) names.push(...macro.generatedNames(checker, decl));
  }
  return names;
}

/**
 * The members of the companion that the derives on `decl` make: the `Eq` of `namespace Vec { export
 * const Eq = ... }`, for each typeclass with a GenericDerivation and no derive macro of the same name
 * (the order expandDeriveDecorator tries them in, as the instance scanner decides). Which typeclasses
 * is read from the annotation (syntax), as everywhere before expansion.
 */
function companionMembersOf(checker: ts.TypeChecker, decl: DerivableDeclaration): string[] {
  return derivedTypeclassesAt(checker, decl, undefined)
    .filter((d) => hasGenericDerivation(d.typeclass) && !deriveMacroAt(checker, d.name, decl))
    .map((d) => d.name);
}

/**
 * Does a derive on `decl` make the type's own name a value? Either it has a companion, or a derive
 * macro declares a value of that name (`@derive(Destructure)`'s constructor `Point`).
 */
function ownNameIsDerivedValue(checker: ts.TypeChecker, decl: DerivableDeclaration): boolean {
  if (companionMembersOf(checker, decl).length > 0) return true;
  return !!decl.name && namesGeneratedBy(checker, decl).includes(decl.name.text);
}

/**
 * Does a derive make the name of `decl` a value: one of its own, or the one of a union beside it?
 * `@derive(Destructure)` on `type Shape = Circle | Dot` makes the constructor of `interface Circle`.
 */
function isNameOfDerivedValue(checker: ts.TypeChecker, decl: DerivableDeclaration): boolean {
  if (ownNameIsDerivedValue(checker, decl)) return true;
  const scope = ts.isModuleBlock(decl.parent) ? decl.parent.parent : decl.parent;
  return !!decl.name && generatesValue(checker, [scope], decl.name.text, false);
}

/**
 * Is `symbol` (an import or export alias is followed to its target) a type
 * that only its derives make a value, so that importing or re-exporting it as
 * a value is right? Decided by identity: the declarations of the symbol the
 * checker resolves, never a name. A symbol that is a value already (a class, or
 * a type of a `.d.ts`, which declares the companion) needs nothing. Nor is it one
 * through an `import type` or `export type`. A namespace that holds only types is
 * one if a derive makes a value in it. `inOrder`: as the JavaScript has it, where an
 * alias that is above what it reads isn't one ({@link isAboveTarget}).
 */
export function isDerivedValueSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  inOrder = true,
  seen = new Set<ts.Symbol>()
): boolean {
  const target = valueTargetOf(checker, symbol, inOrder);
  if (!target || isValue(target) || seen.has(target)) return false;
  seen.add(target);
  const declarations = expandedDeclarations(target);
  return (
    declarations.some((d) => isDerivableDeclaration(d) && isNameOfDerivedValue(checker, d)) ||
    generatesValue(checker, declarations) ||
    (declarations.some(ts.isModuleDeclaration) &&
      checker
        .getExportsOfModule(target)
        .some((exported) => isDerivedValueSymbol(checker, exported, inOrder, seen)))
  );
}

/** Do the derives in one of `scopes`, a namespace or file, declare a value for the others (of that name)? */
function generatesValue(
  checker: ts.TypeChecker,
  scopes: readonly ts.Node[],
  name?: string,
  exportedOnly = true
): boolean {
  return scopes.some((scope) => {
    if (!ts.isSourceFile(scope) && !ts.isModuleDeclaration(scope)) return false;
    if (isInDeclaration(scope)) return false;
    const names = generatedValueNames(checker, scope, exportedOnly);
    return name === undefined ? names.size > 0 : names.has(name);
  });
}

/** The declarations of `symbol` whose derives are code. */
function expandedDeclarations({ declarations = [] }: ts.Symbol): ts.Declaration[] {
  return declarations.filter((d) => !isInDeclaration(d));
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && !!node.modifiers?.some((m) => m.kind === kind);
}

/** Is `symbol` a value in the JavaScript as TypeScript writes it? Not a namespace with only `const enum`s. */
function isValue({ flags, declarations = [] }: ts.Symbol): boolean {
  const { Value, ValueModule } = ts.SymbolFlags;
  if (flags & Value & ~ValueModule) return true;
  return (
    !!(flags & ValueModule) &&
    declarations.some((d) => !ts.isModuleDeclaration(d) || isInstantiatedModule(d, false))
  );
}

/** TypeScript's own answer, not in its types: is `namespace` in the JavaScript (its `const enum`s too)? */
export function isInstantiatedModule(
  namespace: ts.ModuleDeclaration,
  preserveConstEnums: boolean
): boolean {
  const internal = ts as unknown as { isInstantiatedModule: typeof isInstantiatedModule };
  return internal.isInstantiatedModule(namespace, preserveConstEnums);
}

/** What `symbol` is an alias for, if a value could come through every import and export between. */
function valueTargetOf(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  /** Not through an alias that reads it too early ({@link isAboveTarget}), as the JavaScript has it. */
  inOrder: boolean
): ts.Symbol | undefined {
  const seen = new Set<ts.Symbol>();
  let target: ts.Symbol | undefined = symbol;
  while (target && target.flags & ts.SymbolFlags.Alias) {
    if (seen.has(target) || isTypeOnlyAlias(checker, target)) return undefined;
    seen.add(target);
    const alias = target.declarations?.find(ts.isImportEqualsDeclaration);
    target = checker.getImmediateAliasedSymbol(target);
    if (inOrder && alias && target && isAboveTarget(alias, target)) return undefined;
  }
  return target;
}

/**
 * Is `alias`, `import Item = Shop.Item` in a namespace, above all that declares `Shop.Item`? There
 * is no value yet where it reads it, so an `export import Item = Shop.Item` that is there for the type
 * isn't written: it would throw. TypeScript says nothing of that, so `check` doesn't either. One of the
 * file itself is moved below it (companion-exports.ts).
 */
function isAboveTarget(
  alias: ts.ImportEqualsDeclaration,
  { declarations = [] }: ts.Symbol
): boolean {
  if (ts.isSourceFile(alias.parent)) return false;
  const file = alias.getSourceFile();
  return declarations.every((d) => d.getSourceFile() === file && d.pos > alias.pos);
}

/** `import type`, `export type { … }`, or what is read from one or comes through an `export type *`. */
function isTypeOnlyAlias(checker: ts.TypeChecker, alias: ts.Symbol): boolean {
  return !!alias.declarations?.some((d) => {
    if (ts.isTypeOnlyImportOrExportDeclaration(d)) return true;
    if (ts.isImportEqualsDeclaration(d)) {
      let from = d.moduleReference;
      while (ts.isQualifiedName(from)) {
        from = from.left;
        const symbol = checker.getSymbolAtLocation(from);
        if (symbol && !valueTargetOf(checker, symbol, false)) return true;
      }
      return false;
    }
    if (!ts.isImportSpecifier(d) && !ts.isExportSpecifier(d)) return false;
    const { moduleSpecifier } = ts.isImportSpecifier(d) ? d.parent.parent.parent : d.parent.parent;
    const module = moduleSpecifier && checker.getSymbolAtLocation(moduleSpecifier);
    return !!module && isOnlyTypeOf(checker, module, (d.propertyName ?? d.name).text);
  });
}

/** Does `module` export `name` through nothing but an `export type * from "…"`? */
function isOnlyTypeOf(checker: ts.TypeChecker, module: ts.Symbol, name: string): boolean {
  const exports = (m: ts.Symbol) => checker.getExportsOfModule(m).some((s) => s.name === name);
  const seen = new Set<ts.Symbol>();
  const isExportedValue = (from: ts.Symbol): boolean => {
    if (seen.has(from) || !exports(from)) return false;
    seen.add(from);
    if (from.exports?.has(ts.escapeLeadingUnderscores(name))) return true;
    return allExportedBy(checker, from, false).some(isExportedValue);
  };
  return exports(module) && !isExportedValue(module);
}

/** What is in a namespace: of `namespace A.B`, the `namespace B`. */
export function statementsOf({ body }: ts.ModuleDeclaration): readonly ts.Node[] {
  return !body ? [] : ts.isModuleBlock(body) ? body.statements : [body];
}

/** {@link isDerivedValueSymbol} for what a name means: `Point`, or `Shop.Item`. */
export function isDerivedValueName(
  checker: ts.TypeChecker,
  name: ts.Node,
  inOrder = true
): boolean {
  const symbol = checker.getSymbolAtLocation(name);
  return !!symbol && isDerivedValueSymbol(checker, symbol, inOrder);
}

/** {@link isDerivedValueSymbol} for what `export { Point }` exports, also from another module. */
export function isDerivedValueExport(
  checker: ts.TypeChecker,
  specifier: ts.ExportSpecifier,
  inOrder = true
): boolean {
  // The target of `export { Point } from "./x.js"` doesn't say that `x.ts` has an `export type *`.
  const exported = checker.getSymbolAtLocation(specifier.name);
  if (exported && isTypeOnlyAlias(checker, exported)) return false;
  const symbol = checker.getExportSpecifierLocalTargetSymbol(specifier);
  return symbol !== undefined && isDerivedValueSymbol(checker, symbol, inOrder);
}

/**
 * Every value name the derives in a file or a namespace declare for it (only
 * exported ones if asked), from each derive's `generatedNames`, plus the name
 * of each type a derive gives a companion. For checks and emit steps that see
 * the source before those values exist.
 */
export function generatedValueNames(
  checker: ts.TypeChecker,
  scope: ts.SourceFile | ts.ModuleDeclaration,
  exportedOnly: boolean
): Set<string> {
  const names = new Set<string>();
  for (const stmt of ts.isSourceFile(scope) ? scope.statements : statementsOf(scope)) {
    if (!isDerivableDeclaration(stmt)) continue;
    if (exportedOnly && !hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) continue;
    for (const name of namesGeneratedBy(checker, stmt)) names.add(name);
    // `export default interface Point` exports it as the default only.
    if (exportedOnly && hasModifier(stmt, ts.SyntaxKind.DefaultKeyword)) continue;
    if (stmt.name && ownNameIsDerivedValue(checker, stmt)) names.add(stmt.name.text);
  }
  return names;
}

// ---------------------------------------------------------------------------
// Standalone registry lookup with type widening
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Message parsing
// ---------------------------------------------------------------------------

const TS2339_PATTERN = /^Property '([^']+)' does not exist on type /;

function extractPropertyName(message: string): string | undefined {
  const match = TS2339_PATTERN.exec(message);
  return match?.[1];
}

function flattenMessage(messageText: string | ts.DiagnosticMessageChain): string {
  if (typeof messageText === "string") return messageText;
  return messageText.messageText;
}

// ---------------------------------------------------------------------------
// AST navigation
// ---------------------------------------------------------------------------

function findNodeAtPosition(
  sourceFile: ts.SourceFile,
  start: number,
  length: number
): ts.Node | undefined {
  function visit(node: ts.Node): ts.Node | undefined {
    if (node.getStart(sourceFile) <= start && node.getEnd() >= start + length) {
      const child = ts.forEachChild(node, visit);
      return child ?? node;
    }
    return undefined;
  }
  return ts.forEachChild(sourceFile, visit);
}

/**
 * Walk up from a node to find the enclosing PropertyAccessExpression.
 * The diagnostic position is on the property name identifier, so we need
 * to go up to the PropertyAccessExpression to get the receiver.
 */
function findPropertyAccess(node: ts.Node): ts.PropertyAccessExpression | undefined {
  let current: ts.Node | undefined = node;
  // Walk up at most 3 levels (identifier → propAccess or identifier → propAccess.name context)
  for (let i = 0; i < 3 && current; i++) {
    if (ts.isPropertyAccessExpression(current)) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Import-scoped extension resolution: the transformer's own decision
// ---------------------------------------------------------------------------

/**
 * Does an import of this file provide `methodName` for `receiverType`, as the
 * transformer decides it (findImportedExtensionMatches, extension-imports.ts,
 * which its `scanImportsForExtension` calls): an object is a provider only
 * when its import opts in (a JSDoc `@extension` tag, `import * as X`) or it
 * is a declared typeclass instance (PEP-064), and default-lib members,
 * `declare global` stubs and typeclass instances for another type never
 * are. This rule used to keep its own copy of the provider rules without
 * those checks and suppressed TS2339 on calls the transformer then left as
 * written.
 */
function resolveExtensionFromImports(
  sourceFile: ts.SourceFile,
  methodName: string,
  receiverType: ts.Type,
  checker: ts.TypeChecker,
  program: ts.Program | undefined,
  location: ts.Node,
  argumentCount: number | undefined
): boolean {
  const env: ExtensionImportEnv = {
    checker,
    program,
    sourceFile,
    warn: (_node, message) => reportCheckerFailure("ExtensionMethodCall", message),
  };
  // The rewrite's choice, and only while a local doesn't shadow it here.
  const { match } = chooseExtensionMatch(
    findImportedExtensionMatches(env, methodName, receiverType, argumentCount)
  );
  if (!match) return false;
  try {
    return isImportExtensionInScopeAt(checker, location, match.ext);
  } catch (e) {
    reportCheckerFailure("ExtensionMethodCall", `import scope check failed: ${e}`);
    return false;
  }
}

// ===========================================================================
// Shared helpers
// ===========================================================================

/** Leave a visible trace when a checker call fails and the rule degrades (CLAUDE.md). */
const reportedCheckerFailures = new Set<string>();
function reportCheckerFailure(where: string, e: unknown): void {
  if (isDiagnosticSuppressionAuditEnabled()) {
    console.error(`[DiagnosticSuppression] ${where}: ${e}`);
    return;
  }
  if (reportedCheckerFailures.has(where)) return;
  reportedCheckerFailures.add(where);
  console.warn(
    `[typesugar] diagnostic suppression (${where}) skipped a diagnostic after a type-checker ` +
      `failure: ${e instanceof Error ? e.message : String(e)}`
  );
}

/**
 * Extract source and target types from an assignment or argument context.
 *
 * Handles:
 * - Variable declarations: `const x: TargetType = sourceExpr`
 * - Assignments: `x = sourceExpr` (where x has a declared type)
 * - Call arguments: `fn(sourceExpr)` where param has TargetType
 */
function extractAssignmentTypes(
  node: ts.Node,
  checker: ts.TypeChecker
): { sourceType: ts.Type; targetType: ts.Type } | undefined {
  // Walk up to find the relevant parent context
  let current: ts.Node | undefined = node;

  for (let i = 0; i < 10 && current; i++) {
    // Variable declaration: const x: T = expr
    if (ts.isVariableDeclaration(current) && current.initializer && current.type) {
      try {
        const targetType = checker.getTypeFromTypeNode(current.type);
        const sourceType = checker.getTypeAtLocation(current.initializer);
        return { sourceType, targetType };
      } catch (e) {
        if (isDiagnosticSuppressionAuditEnabled()) {
          console.error(`[DiagnosticSuppression] extractAssignmentTypes: ${e}`);
        }
        return undefined;
      }
    }

    // Variable declaration without explicit type annotation — target inferred
    if (ts.isVariableDeclaration(current) && current.initializer && !current.type) {
      try {
        const targetType = checker.getTypeAtLocation(current.name);
        const sourceType = checker.getTypeAtLocation(current.initializer);
        if (targetType !== sourceType) {
          return { sourceType, targetType };
        }
      } catch (e) {
        if (isDiagnosticSuppressionAuditEnabled()) {
          console.error(`[DiagnosticSuppression] extractAssignmentTypes: ${e}`);
        }
        return undefined;
      }
    }

    // Binary expression (assignment): x = expr
    if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      try {
        const targetType = checker.getTypeAtLocation(current.left);
        const sourceType = checker.getTypeAtLocation(current.right);
        return { sourceType, targetType };
      } catch (e) {
        if (isDiagnosticSuppressionAuditEnabled()) {
          console.error(`[DiagnosticSuppression] extractAssignmentTypes: ${e}`);
        }
        return undefined;
      }
    }

    // Call expression argument: fn(expr) — match the argument to its parameter
    if (ts.isCallExpression(current) && current.arguments.length > 0) {
      const argResult = matchCallArgument(current, node, checker);
      if (argResult) return argResult;
    }

    // Return statement: return expr (in a function with declared return type)
    if (ts.isReturnStatement(current) && current.expression) {
      try {
        const sourceType = checker.getTypeAtLocation(current.expression);
        const fn = findEnclosingFunction(current);
        if (fn?.type) {
          const targetType = checker.getTypeFromTypeNode(fn.type);
          return { sourceType, targetType };
        }
      } catch (e) {
        if (isDiagnosticSuppressionAuditEnabled()) {
          console.error(`[DiagnosticSuppression] extractAssignmentTypes: ${e}`);
        }
        return undefined;
      }
    }

    // Property assignment in object literal: { key: expr }
    if (ts.isPropertyAssignment(current) && current.initializer) {
      try {
        const contextualType = checker.getContextualType(current.initializer);
        if (contextualType) {
          const sourceType = checker.getTypeAtLocation(current.initializer);
          return { sourceType, targetType: contextualType };
        }
      } catch (e) {
        if (isDiagnosticSuppressionAuditEnabled()) {
          console.error(`[DiagnosticSuppression] extractAssignmentTypes: ${e}`);
        }
        return undefined;
      }
    }

    current = current.parent;
  }

  return undefined;
}

/**
 * For a call expression, find which argument the diagnostic node corresponds to
 * and return the source (argument) and target (parameter) types.
 */
function matchCallArgument(
  call: ts.CallExpression,
  diagNode: ts.Node,
  checker: ts.TypeChecker
): { sourceType: ts.Type; targetType: ts.Type } | undefined {
  let argIndex = -1;
  for (let i = 0; i < call.arguments.length; i++) {
    const arg = call.arguments[i];
    if (arg === diagNode || isDescendantOf(diagNode, arg)) {
      argIndex = i;
      break;
    }
  }
  if (argIndex < 0) return undefined;

  try {
    const sig = checker.getResolvedSignature(call);
    if (!sig) return undefined;

    const params = sig.getParameters();
    if (argIndex >= params.length) return undefined;

    const paramType = checker.getTypeOfSymbolAtLocation(params[argIndex], call);
    const argType = checker.getTypeAtLocation(call.arguments[argIndex]);
    return { sourceType: argType, targetType: paramType };
  } catch (e) {
    if (isDiagnosticSuppressionAuditEnabled()) {
      console.error(`[DiagnosticSuppression] matchCallArgument: ${e}`);
    }
    return undefined;
  }
}

function isDescendantOf(child: ts.Node, ancestor: ts.Node): boolean {
  let current: ts.Node | undefined = child.parent;
  while (current) {
    if (current === ancestor) return true;
    current = current.parent;
  }
  return false;
}

function findEnclosingFunction(
  node: ts.Node
): ts.FunctionDeclaration | ts.MethodDeclaration | ts.ArrowFunction | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isMethodDeclaration(current) ||
      (ts.isArrowFunction(current) && !isLabelValueWrapper(current))
    ) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

// ===========================================================================
// Rule 2: TypeRewriteAssignment — suppress TS2322/TS2345/TS2355 for @opaque
// ===========================================================================

/**
 * Create the TypeRewriteAssignment diagnostic suppression rule.
 *
 * Suppresses TS2322, TS2345, and TS2355 when one side of an assignment is a
 * type with a type rewrite (an `@opaque`/`@adt` declaration, PEP-012, found
 * through the program's type-rewrite index) and the other side matches its
 * underlying representation.
 *
 * At runtime, an `@opaque` type IS its underlying type — the opaque interface
 * only exists in the type system. So assignments like
 * `const o: Option<number> = nullableValue` are safe when `Option<T>` maps to
 * `T | null`.
 *
 * @see PEP-011 Wave 5
 * @see PEP-012 — Type Macros (`@opaque`)
 */
export function createTypeRewriteAssignmentRule(): DiagnosticSuppressionRule {
  return {
    name: "TypeRewriteAssignment",
    errorCodes: [2322, 2345, 2355],

    shouldSuppress(
      diagnostic: ts.Diagnostic,
      checker: ts.TypeChecker,
      sourceFile: ts.SourceFile,
      context?: DiagnosticSuppressionContext
    ): boolean {
      if (diagnostic.start === undefined || diagnostic.length === undefined) {
        return false;
      }
      // Opaque types are found by declaration through the program's
      // type-rewrite index; without the program nothing is suppressed.
      const program = context?.program;
      if (!program) return false;

      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length);
      if (!node) return false;

      // TS2355 is special: "A function whose declared type is neither 'void' nor 'any'
      // must return a value." — the diagnostic is on the function declaration, not an
      // assignment. We handle it by checking if the return type is a registered opaque
      // type (the function returns the underlying type implicitly).
      if (diagnostic.code === 2355) {
        return checkReturnTypeRewrite(node, checker, program);
      }

      // For TS2322/TS2345, extract source and target from the assignment context.
      const types = extractAssignmentTypes(node, checker);
      if (!types) return false;

      const { sourceType, targetType } = types;

      return checkTypeRewriteAssignability(sourceType, targetType, checker, program);
    },
  };
}

/**
 * Check whether source→target assignment is valid because one side is a
 * registered opaque type and the other matches its underlying representation.
 *
 * The opaque side is identified by its SYMBOL (name + declaring file), the way
 * the transformer's symbol-scoped erasure identifies it (commit c96a5925), not
 * by the `typeToString` text: an unrelated same-named `Option` from another
 * module must not borrow a registered entry. The underlying template is then
 * instantiated with the type's real arguments, matched to the declaration's
 * own type-parameter names (deep-review macros-other #18: a hardcoded
 * `T, U, V, ...` positional list left fp's `Option<A>` unsubstituted).
 */
function checkTypeRewriteAssignability(
  sourceType: ts.Type,
  targetType: ts.Type,
  checker: ts.TypeChecker,
  program: ts.Program
): boolean {
  // Case 1: target is an opaque type, source matches its underlying
  const target = resolveTypeRewrite(targetType, checker, program);
  if (target) {
    for (const st of collectTypeTextVariants(
      sourceType,
      checker.typeToString(sourceType),
      checker
    )) {
      if (matchesRewriteUnderlying(st, target)) return true;
    }
  }

  // Case 2: source is an opaque type, target matches its underlying
  const source = resolveTypeRewrite(sourceType, checker, program);
  if (source) {
    for (const tt of collectTypeTextVariants(
      targetType,
      checker.typeToString(targetType),
      checker
    )) {
      if (matchesRewriteUnderlying(tt, source)) return true;
    }
  }

  return false;
}

interface ResolvedTypeRewrite {
  entry: TypeRewriteEntry;
  /** `underlyingTypeText` with the type's arguments substituted for its parameters. */
  underlyingText: string;
}

function matchesRewriteUnderlying(candidateText: string, rewrite: ResolvedTypeRewrite): boolean {
  if (rewrite.entry.matchesUnderlying && rewrite.entry.matchesUnderlying(candidateText)) {
    return true;
  }
  return isUnderlyingMatch(candidateText, rewrite.underlyingText);
}

/**
 * Find the type-rewrite entry for `type` by the declaration its symbol
 * resolves to (`@typesugar/core`'s per-Program index; never by name), and
 * instantiate the entry's underlying template with the type's arguments.
 */
function resolveTypeRewrite(
  type: ts.Type,
  checker: ts.TypeChecker,
  program: ts.Program
): ResolvedTypeRewrite | undefined {
  const found = getTypeRewriteForType(program, type);
  if (!found) return undefined;
  const { entry, symbol } = found;
  const declarations = symbol.getDeclarations() ?? [];

  // Type parameters, by name, from the declaration itself.
  let paramNames: string[] = [];
  for (const decl of declarations) {
    if (
      (ts.isInterfaceDeclaration(decl) ||
        ts.isTypeAliasDeclaration(decl) ||
        ts.isClassDeclaration(decl)) &&
      decl.typeParameters
    ) {
      paramNames = decl.typeParameters.map((tp) => tp.name.text);
      break;
    }
  }

  // The arguments of the declaration the entry came from: an untagged alias
  // of an opaque type (`type MyOpt<A> = Option<A>`) resolves to the interface,
  // whose arguments are the reference's, not the alias's.
  let typeArgs: readonly ts.Type[] = [];
  if (type.aliasSymbol && type.aliasSymbol === symbol) {
    typeArgs = type.aliasTypeArguments ?? [];
  } else if (
    type.flags & ts.TypeFlags.Object &&
    (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
  ) {
    typeArgs = checker.getTypeArguments(type as ts.TypeReference);
  }

  const substitutions = new Map<string, string>();
  for (let i = 0; i < paramNames.length && i < typeArgs.length; i++) {
    substitutions.set(paramNames[i], checker.typeToString(typeArgs[i]));
  }
  return {
    entry,
    underlyingText: substituteTypeParams(entry.underlyingTypeText, substitutions),
  };
}

/**
 * Replace whole-word type-parameter names in a type text, all at once (so
 * `<A, B>` instantiated as `<B, A>` cannot substitute twice). This compares
 * type texts for matching only; no code is generated from the result.
 */
function substituteTypeParams(
  template: string,
  substitutions: ReadonlyMap<string, string>
): string {
  if (substitutions.size === 0) return template;
  const names = [...substitutions.keys()].map((n) => n.replace(/[$]/g, "\\$&"));
  const pattern = new RegExp(`(?<![\\w$])(?:${names.join("|")})(?![\\w$])`, "g");
  return template.replace(pattern, (m) => substitutions.get(m) ?? m);
}

/**
 * Collect type name variants for matching: the literal form, the widened
 * base type, and stripped generics.
 */
function collectTypeTextVariants(
  type: ts.Type,
  typeText: string,
  checker: ts.TypeChecker
): string[] {
  const variants = [typeText];

  // Widen literal types: "user@test.com" → string, 42 → number, true → boolean
  try {
    const baseType = checker.getBaseTypeOfLiteralType(type);
    const baseName = checker.typeToString(baseType);
    if (baseName !== typeText && !variants.includes(baseName)) {
      variants.push(baseName);
    }
  } catch (e) {
    if (isDiagnosticSuppressionAuditEnabled()) {
      console.error(`[DiagnosticSuppression] collectTypeTextVariants: ${e}`);
    }
  }

  return variants;
}

/**
 * Check if a type text matches an underlying type text representation.
 *
 * Handles simple cases like exact match and normalized whitespace comparison.
 * For complex cases (union types with different orderings, etc.), the
 * `matchesUnderlying` callback on the registry entry should be used.
 */
function isUnderlyingMatch(candidateText: string, underlyingText: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  if (norm(candidateText) === norm(underlyingText)) return true;

  // Handle union type ordering: "null | T" vs "T | null"
  const normalizeParts = (s: string) =>
    s
      .split("|")
      .map((p) => p.trim())
      .sort()
      .join(" | ");

  if (normalizeParts(candidateText) === normalizeParts(underlyingText)) return true;

  return false;
}

// ===========================================================================
// JSDocDeriveImport — an import a JSDoc macro tag uses is not unused
// ===========================================================================

/**
 * "'X' is declared but its value is never read" (6133), "All imports in
 * import declaration are unused" (6192), "'X' is declared but never used"
 * (6196).
 */
const UNUSED_IMPORT_CODES: readonly number[] = [6133, 6192, 6196];

/**
 * Create the JSDocDeriveImport diagnostic suppression rule.
 *
 * A JSDoc `/** @derive Eq *\/` applies only when the file imports `Eq`
 * (audit/FABLE-AUDIT-2026-11.md F23), but TypeScript doesn't count a JSDoc
 * tag as a use, so under `noUnusedLocals` that import is reported unused —
 * the moment the user writes what typesugar asks for. The macro does use it:
 * the import is what activates the derive. The same goes for the typeclass and
 * the types an `@impl` tag spells (`@impl Show<Option<P>>`) and
 * for a macro imported for its tag (`import { tailrec }`, `/** @tailrec *\/`).
 * Suppressed only when a tag in the same file uses every name the reported
 * import (or specifier) binds.
 */
export function createJSDocDeriveImportRule(): DiagnosticSuppressionRule {
  return {
    name: "JSDocDeriveImport",
    errorCodes: UNUSED_IMPORT_CODES,

    shouldSuppress(
      diagnostic: ts.Diagnostic,
      checker: ts.TypeChecker,
      sourceFile: ts.SourceFile
    ): boolean {
      if (diagnostic.start === undefined) return false;
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length ?? 1);
      const reported = node ? reportedImportBindings(node) : [];
      return reported.length > 0 && reported.every((b) => isImportUsedByJSDocTag(b, checker));
    },
  };
}

// ===========================================================================
// LabelImport — a named import of a label is not unused (PEP-066 §6)
// ===========================================================================

/**
 * Create the LabelImport diagnostic suppression rule.
 *
 * `import { seq as doSeq } from "@typesugar/std/syntax/do"` brings the label
 * `doSeq:` into the file. TypeScript doesn't count a label as a use of the
 * import (labels live in their own namespace), so under `noUnusedLocals` the
 * import is reported unused the moment the user writes what PEP-066 asks
 * for. The transform consumes it and elides it from the output. Suppressed
 * only when every name the reported import (or specifier) binds is a label
 * the file's imports bind (`scanImportsForScope`'s label table).
 */
export function createLabelImportRule(): DiagnosticSuppressionRule {
  return {
    name: "LabelImport",
    errorCodes: UNUSED_IMPORT_CODES,

    shouldSuppress(diagnostic, _checker, sourceFile, context): boolean {
      if (diagnostic.start === undefined || !context?.program) return false;
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length ?? 1);
      const reported = node ? reportedImportBindings(node) : [];
      if (reported.length === 0) return false;
      const bindings = fileLabelScan(context.program, sourceFile).bindings;
      // The binding records where its specifier is (the label table holds no
      // nodes); the same program's file, so the positions agree.
      return reported.every((b) => {
        if (!ts.isImportSpecifier(b.parent)) return false;
        const span = bindings.get(b.text)?.specifierSpan;
        return span?.start === b.parent.getStart(sourceFile) && span.end === b.parent.end;
      });
    },
  };
}

// ===========================================================================
// ExtensionImport — an import that serves extension calls is not unused
// ===========================================================================

/**
 * Create the ExtensionImport diagnostic suppression rule (PEP-064 Wave 2).
 *
 * TypeScript doesn't count an extension call that is still written as a method
 * (see {@link createExtensionMethodCallRule}) as a use of the import that
 * provides it, so under `noUnusedLocals` `import { clamp }` used only as
 * `n.clamp(0, 1)`, or a tagged `/** @extension *\/ import { log }` used only
 * as `user.info()`, is reported unused (6133/6192/6196). After expansion the
 * import is used (`clamp(n, 0, 1)`, `log.info(user)`). Suppressed only when
 * EVERY binding the diagnostic reports serves at least one extension call in
 * the file, decided per call by the rewrite's own decision
 * (`extensionImportUses` → `findImportedExtensionMatches`), or is a name a
 * JSDoc macro tag uses (the JSDocDeriveImport case, so a declaration whose
 * bindings are split between the two is covered).
 *
 * A file's own `@extension` function, object or namespace is the same case:
 * 6133 on its name (on each signature's, for overloads), or 6199 on a
 * statement whose variables are all unused.
 */
export function createExtensionImportRule(): DiagnosticSuppressionRule {
  // Per checker, then per file: a watch rebuild can reuse a SourceFile in a
  // new program, whose checker answers differently.
  const usesByChecker = new WeakMap<ts.TypeChecker, WeakMap<ts.SourceFile, ExtensionImportUses>>();
  return {
    name: "ExtensionImport",
    errorCodes: [...UNUSED_IMPORT_CODES, ALL_VARIABLES_UNUSED],

    shouldSuppress(
      diagnostic: ts.Diagnostic,
      checker: ts.TypeChecker,
      sourceFile: ts.SourceFile,
      context?: DiagnosticSuppressionContext
    ): boolean {
      if (diagnostic.start === undefined) return false;
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length ?? 1);
      const reported = node ? reportedImportBindings(node) : [];
      const program = context?.program;
      const env: ExtensionImportEnv = {
        checker,
        program,
        sourceFile,
        warn: (_node, message) => reportCheckerFailure("ExtensionImport", message),
      };
      const ownNames =
        node && reported.length === 0 && localExtensionDeclarations(sourceFile).length > 0
          ? reportedNames(node, diagnostic.code)
          : [];
      if (reported.length === 0 && ownNames.length === 0) return false;
      let perFile = usesByChecker.get(checker);
      if (!perFile) usesByChecker.set(checker, (perFile = new WeakMap()));
      let uses = perFile.get(sourceFile);
      if (!uses) {
        // The rewrite skips calls in a scope opted out of extensions.
        const tracker = scopeTrackerOf(sourceFile, program);
        uses = extensionImportUses(env, (call) =>
          isInOptedOutScope(sourceFile, call, tracker, "extensions")
        );
        perFile.set(sourceFile, uses);
      }
      const used = uses;
      if (ownNames.length > 0) {
        return ownNames.every((name) => {
          const symbol = checker.getSymbolAtLocation(name);
          return symbol !== undefined && used.own.has(symbol);
        });
      }
      // A binding a JSDoc macro tag uses counts too: TypeScript reports one
      // TS6192 over `import { Eq, clamp }` when `Eq` serves only a tag and
      // `clamp` only an extension call, and neither rule alone covers both.
      return reported.every(
        (b) => used.asMember.has(b) || used.asFunction.has(b) || isImportUsedByJSDocTag(b, checker)
      );
    },
  };
}

/** "All variables are unused": one report for `const A = …, B = …;`. */
const ALL_VARIABLES_UNUSED = 6199;

/** The names an unused report at `node` is about, when it isn't on an import. */
function reportedNames(node: ts.Node, code: number): ts.Node[] {
  if (code !== ALL_VARIABLES_UNUSED) return ts.isIdentifier(node) ? [node] : [];
  const list = ts.isVariableStatement(node)
    ? node.declarationList
    : ts.findAncestor(node, ts.isVariableDeclarationList);
  return list ? list.declarations.map((d) => d.name) : [];
}

/**
 * The file's opt-out scopes, for `isInOptedOutScope`: the
 * program's cached scan, or a fresh one without a program.
 */
function scopeTrackerOf(
  sourceFile: ts.SourceFile,
  program: ts.Program | undefined
): ResolutionScopeTracker {
  if (program) return operatorActivation(program, sourceFile).tracker;
  let tracker = programlessScopeTrackers.get(sourceFile);
  if (!tracker) {
    tracker = new ResolutionScopeTracker();
    scanImportsForScope(sourceFile, tracker);
    programlessScopeTrackers.set(sourceFile, tracker);
  }
  return tracker;
}
const programlessScopeTrackers = new WeakMap<ts.SourceFile, ResolutionScopeTracker>();

/**
 * The import bindings an unused-import diagnostic at `node` is about (none:
 * not an import), shared by JSDocDeriveImport and ExtensionImport.
 */
function reportedImportBindings(node: ts.Node): ts.Identifier[] {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isImportSpecifier(n)) return [n.name];
    if (ts.isNamespaceImport(n)) return [n.name];
    if (ts.isImportClause(n)) {
      // The default binding alone, or the whole clause.
      if (n.name && node === n.name) return [n.name];
      return importClauseBindings(n);
    }
    if (ts.isImportDeclaration(n))
      return n.importClause ? importClauseBindings(n.importClause) : [];
    if (ts.isImportEqualsDeclaration(n)) return [n.name];
    if (ts.isStatement(n)) return [];
  }
  return [];
}

// ===========================================================================
// Rule 7: MacroCallChain — suppress errors inside typesugar match() chains
// ===========================================================================

/** "Object is possibly 'null'" and friends (TS2531-2533, TS18047-18049). */
const POSSIBLY_NULLISH_CODES: readonly number[] = [2531, 2532, 2533, 18047, 18048, 18049];

/** The chain methods the `match` macro parses (std/src/macros/match.ts parseArms). */
const MATCH_CHAIN_METHODS = new Set(["case", "or", "as", "if", "then", "else"]);

/**
 * Create the MacroCallChain diagnostic suppression rule.
 *
 * Applies only to a fluent chain rooted at `@typesugar/std`'s `match` (the
 * callee resolved through imports to that package, as the transformer
 * resolves it — deep-review macros-other #17: any function named `match`,
 * including ts-pattern's, used to qualify, and every TS2339/TS2304 within 20
 * parents was hidden). Within such a chain it suppresses:
 *
 * - TS2339 on a chain method itself (`.case`, `.then`, ... on `never`), which
 *   the macro consumes;
 * - "Cannot find name" (UNBOUND_NAME_CODES) only for a name the arm's own
 *   pattern binds (`.case({ kind: "circle", r })`,
 *   `.case([p, ...rest])`, `.case(Some(x))`, `.as(name)`), used in that arm's
 *   pattern, `.as`, `.if` or `.then`. The transformer emits `const r = ...`
 *   for exactly those names. The pattern's wildcard `_` is fine too; any other
 *   unknown name is a real error.
 * - "possibly null/undefined" (TS2531-2533, TS18047-18049) reported on the
 *   receiver of a chain link (`.case` / `.else` / ...). The fluent chain's
 *   stub types (`FluentMatchArms` in match-runtime.ts) keep a nullish arm
 *   result beside the chain rather than inside it, so continuing after
 *   `.then(null)` makes the receiver possibly null to the checker. The macro
 *   consumes the whole chain, so that receiver never exists at run time.
 *   The same error inside an arm's own argument is real and is not touched
 *   (unless it is about a pattern name, below).
 * - When a pattern name also names an outer declaration (a function `len`
 *   around `.case({ kind: "line", len }).then(len + 1)`, an outer const, a
 *   DOM global), TypeScript checks the arm's uses as that declaration: the
 *   errors that come from its type there (SHADOWED_NAME_CODES, as in
 *   ComprehensionBlock), on the name, a member/call chain starting at it, or
 *   a binary expression with it as an operand. The chain is a blind spot of
 *   the source check, so `typesugar check`/`build` check those uses in the
 *   expansion, against the binding.
 * - The same for the declaration itself: in `const rows = match(b).case({ rows
 *   }).then(rows)`, `rows` is not in its own initializer (SELF_REFERENCE_CODES).
 * - For the same reason, an assignability error (RESULT_TYPE_CODES) on a
 *   value that contains such a chain whose arm RESULT uses a shadowed
 *   pattern name: `.then(name)` is typed, as written, from DOM's
 *   `name: void`, so `return match(u)...then(name)...` was TS2322 against
 *   the function's `string` return type in valid code, and so was
 *   `const v: number[] = xs.map((x) => match(...)...)`. The chain's type as
 *   written is wrong, not the code; the expanded check reports the error
 *   where it was if the expansion's type is wrong too (strict-check.ts
 *   `blindSpotRegions` makes the hidden error's span a blind spot).
 */
export function createMacroCallChainRule(): DiagnosticSuppressionRule {
  return {
    name: "MacroCallChain",
    errorCodes: [
      ...new Set([
        2339,
        NOT_CALLABLE_CLASS,
        ...UNBOUND_NAME_CODES,
        ...POSSIBLY_NULLISH_CODES,
        ...SHADOWED_NAME_CODES,
        ...RESULT_TYPE_CODES,
        ...SELF_REFERENCE_CODES,
      ]),
    ],

    shouldSuppress(
      diagnostic: ts.Diagnostic,
      checker: ts.TypeChecker,
      sourceFile: ts.SourceFile,
      context?: DiagnosticSuppressionContext
    ): boolean {
      if (diagnostic.start === undefined) return false;

      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length ?? 1);
      if (!node || isSyntheticNode(node)) return false;

      if (SELF_REFERENCE_CODES.includes(diagnostic.code)) {
        return !!context?.program && isCycleThroughBoundName(node, context.program);
      }

      if (diagnostic.code === 2339 && isMatchChainMethodName(node, checker, sourceFile)) {
        return true;
      }

      if (diagnostic.code === NOT_CALLABLE_CLASS) {
        const call = notCallableCall(node);
        return call !== undefined && isInCasePattern(call, checker, sourceFile);
      }

      if (POSSIBLY_NULLISH_CODES.includes(diagnostic.code)) {
        // The span is the receiver expression: `<receiver>.case(...)`.
        const access = node.parent;
        if (
          access &&
          ts.isPropertyAccessExpression(access) &&
          access.expression === node &&
          isMatchChainMethodName(access.name, checker, sourceFile)
        ) {
          return true;
        }
      }

      // "Cannot find name" is about the identifier itself. The other codes are
      // what TypeScript reports when a pattern name also names an outer
      // declaration (a function `len` around `.case({ kind: "line", len })`,
      // an outer const, a DOM global): as written, the arm's uses resolve to
      // that declaration and are checked against ITS type. The expansion
      // declares the name (`const len = _s.len`), so those errors are not
      // about the code that runs. The chain is a blind spot of the source
      // check (strict-check.ts BLIND_SPOT_RULES), so `typesugar check` and
      // `build` check the uses in the expansion, against the binding. Same
      // approach as ComprehensionBlock's shadowed names.
      const subjects = UNBOUND_NAME_CODES.includes(diagnostic.code)
        ? ts.isIdentifier(node)
          ? [node]
          : []
        : shadowedNameSubjects(node);
      for (const subject of subjects) {
        if (armThatBinds(subject, checker, sourceFile)) return true;
        if (
          UNBOUND_NAME_CODES.includes(diagnostic.code) &&
          isArmWildcard(subject, checker, sourceFile)
        ) {
          return true;
        }
      }
      if (
        RESULT_TYPE_CODES.includes(diagnostic.code) &&
        hasShadowedArmResult(assignedValue(node), checker, sourceFile)
      ) {
        return true;
      }
      return false;
    },
  };
}

/**
 * "'rows' implicitly has type 'any' because it … is referenced … in its own
 * initializer", and the same for the return type of a function, with a name or
 * without.
 */
const SELF_REFERENCE_CODES: readonly number[] = [7022, 7023, 7024];

/**
 * Does the cycle TypeScript reports at `node` go through a name that a `match`
 * arm binds, which it reads as an outer declaration of the same name? Either
 * the declaration at `node` has such a use in it (`const rows =
 * match(b).case({ kind: "table", rows }).then(rows)`), or a function it calls
 * has one of it. The cycle may be real all the same: the scope of `node` is
 * checked again in the expansion (strict-check.ts `blindSpotRegions`).
 */
function isCycleThroughBoundName(node: ts.Node, program: ts.Program): boolean {
  let owner = node;
  while (
    owner.parent &&
    !ts.isVariableDeclaration(owner) &&
    !ts.isFunctionLike(owner) &&
    !ts.isPropertyDeclaration(owner)
  ) {
    owner = owner.parent;
  }
  // `for (const rows of match(b)…)`: the value is beside the declaration.
  if (ts.isVariableDeclaration(owner) && ts.isForOfStatement(owner.parent.parent)) {
    owner = owner.parent.parent;
  }
  const checker = program.getTypeChecker();
  const goesThrough = (n: ts.Node): boolean => {
    if (ts.isIdentifier(n)) {
      const outer = declarationNamedBy(n, checker);
      return (
        outer !== undefined &&
        (isWithin(n, owner) || isWithin(outer, owner)) &&
        isBoundByMatch(n, outer, program)
      );
    }
    return ts.forEachChild(n, goesThrough) === true;
  };
  return goesThrough(node.getSourceFile());
}

/**
 * "Not assignable" and its variants: what a wrong type of a whole value is
 * reported as where it is returned, assigned, passed or initialized.
 */
const RESULT_TYPE_CODES: readonly number[] = [2322, 2345, 2559, 2739, 2740, 2741, 2769];

/**
 * The value an assignability error at `node` is about: the expression of a
 * `return` (the error is on the keyword), the initializer of the variable,
 * property or parameter whose name it is on, an argument, or `node` itself.
 */
function assignedValue(node: ts.Node): ts.Node {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isReturnStatement(n)) return n.expression ?? node;
    if (
      (ts.isVariableDeclaration(n) ||
        ts.isPropertyDeclaration(n) ||
        ts.isPropertyAssignment(n) ||
        ts.isParameter(n)) &&
      n.initializer
    ) {
      return n.initializer;
    }
    if (ts.isExportAssignment(n)) return n.expression;
    const parent: ts.Node | undefined = n.parent;
    if (
      parent &&
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.includes(n as ts.Expression)
    ) {
      return n;
    }
    if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isFunctionLike(n)) break;
  }
  return node;
}

/**
 * Is there, in `root`, a typesugar `match()` arm whose `.then` result uses a
 * name the arm's pattern binds that ALSO resolves, as written, to an outer
 * declaration (a DOM global, a local function)? Then the chain's type as
 * written comes from that declaration, not from the binding. Which names an
 * arm binds is read from its pattern's syntax; that the chain is typesugar's
 * `match` is decided by symbol (flattenMatchChain); that the name resolves to
 * something is the checker's symbol for it.
 */
function hasShadowedArmResult(
  root: ts.Node,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile
): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === "then"
    ) {
      const chain = flattenMatchChain(n, checker, sourceFile);
      const bound = chain && armBindingsAt(chain.links);
      if (bound && bound.size > 0) {
        for (const arg of n.arguments) {
          if (usesOuterDeclarationOf(arg, bound, checker)) {
            found = true;
            return;
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(root);
  return found;
}

/** Does `expr` read one of `names` that resolves, as written, to a declaration? */
function usesOuterDeclarationOf(
  expr: ts.Node,
  names: ReadonlySet<string>,
  checker: ts.TypeChecker
): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(n) && names.has(n.text) && isValueReference(n)) {
      try {
        const sym =
          n.parent && ts.isShorthandPropertyAssignment(n.parent)
            ? checker.getShorthandAssignmentValueSymbol(n.parent)
            : checker.getSymbolAtLocation(n);
        if (sym) found = true;
      } catch (e) {
        reportCheckerFailure("MacroCallChain", e);
      }
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(expr);
  return found;
}

/** An identifier read as a value: not a property name, member name or declared name. */
function isValueReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if (ts.isPropertyAssignment(p) && p.name === id) return false;
  if (ts.isQualifiedName(p) && p.right === id) return false;
  if (
    (ts.isVariableDeclaration(p) ||
      ts.isParameter(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isBindingElement(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isMethodDeclaration(p)) &&
    p.name === id
  ) {
    return false;
  }
  return true;
}

/**
 * "Cannot find name 'x'", in every form TypeScript has for it. The form depends
 * on what the name resembles, not on the code: with a spelling suggestion
 * (`progress`: "Did you mean 'onprogress'?"), as a member of the enclosing
 * class, as a global of Node, jQuery, a test runner, a later library, the DOM or
 * Bun whose types aren't loaded (`module`, `test`), or as a shorthand property.
 */
const UNRESOLVED_NAME_CODES: readonly number[] = [
  2304, 2552, 2580, 2581, 2582, 2583, 2584, 2591, 2592, 2593, 2662, 2663, 2867, 2868, 18004,
];

/**
 * All TypeScript says of a name with no value where a `match` arm binds it.
 * Besides the above, it may be the name of a type (`number`, `Set` under an old
 * `lib`), of a type-only import or export, of a UMD global (`_`, with lodash's
 * types) or of a namespace.
 */
const UNBOUND_NAME_CODES: readonly number[] = [
  ...UNRESOLVED_NAME_CODES,
  1361,
  1362,
  2585,
  2686,
  2690,
  2693,
  2708,
];

/**
 * "Value of type 'typeof X' is not callable. Did you mean to include 'new'?":
 * a class used as a type or extractor pattern (`.case(Ok(v))`, `case
 * Ok(v):`) is called without `new` as written. The expansion never calls it:
 * the pattern becomes a Destructure instance's test or an `instanceof`
 * (neverthrow case study F8).
 */
const NOT_CALLABLE_CLASS = 2348;

/** The call a TS2348 is about: it spans the whole call, `X(v)`. */
function notCallableCall(node: ts.Node): ts.CallExpression | undefined {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isCallExpression(n)) return n;
    if (!ts.isIdentifier(n) && !ts.isPropertyAccessExpression(n)) return undefined;
  }
  return undefined;
}

/**
 * Is `call` inside the pattern of a typesugar `match()` arm: an argument of
 * a `.case()` or `.or()` link, directly or nested in other patterns
 * (`.case(Ok(Err(e)))`)? Not an arm's result (`.then(Ok(v))`) or guard: the
 * innermost enclosing chain link decides. That the chain is typesugar's
 * `match` is decided by symbol (flattenMatchChain).
 */
function isInCasePattern(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile
): boolean {
  for (let current: ts.Node | undefined = call.parent; current; current = current.parent) {
    if (!ts.isCallExpression(current)) continue;
    if (!current.arguments.some((a) => isWithin(call, a))) continue;
    const callee = current.expression;
    if (!ts.isPropertyAccessExpression(callee)) continue; // a pattern call: keep going
    if (!flattenMatchChain(current, checker, sourceFile)) return false;
    return callee.name.text === "case" || callee.name.text === "or";
  }
  return false;
}

/**
 * The identifiers a shadowing diagnostic at `node` may be about: the name or
 * the member/call chain it starts (diagnosticSubject), or, for an error on a
 * whole binary expression (TS2365 on `len + 1`, TS2367), either operand's.
 */
function shadowedNameSubjects(node: ts.Node): ts.Identifier[] {
  const own = diagnosticSubject(node);
  if (own) return [own];
  if (!ts.isBinaryExpression(node)) return [];
  return [diagnosticSubject(node.left), diagnosticSubject(node.right)].filter(
    (id): id is ts.Identifier => id !== undefined
  );
}

/**
 * The part of a typesugar `match()` chain around `id` (an argument of a chain
 * link) where the arm it belongs to has bound `id`'s name, or undefined. Every
 * enclosing chain link whose arguments contain it, innermost first: a name may
 * be bound by an outer arm and used in a nested match. Which names an arm binds
 * is read from its pattern's syntax; that the chain is typesugar's `match` is
 * decided by symbol (flattenMatchChain).
 */
function armThatBinds(
  id: ts.Identifier,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile
): ts.Expression | undefined {
  for (let current: ts.Node | undefined = id.parent; current; current = current.parent) {
    if (!ts.isCallExpression(current)) continue;
    const argument = current.arguments.find((a) => isWithin(id, a));
    if (!argument) continue;
    const chain = flattenMatchChain(current, checker, sourceFile);
    if (chain && armBindingsAt(chain.links).has(id.text)) return argument;
  }
  return undefined;
}

/** Is `id` the wildcard `_` in the pattern of a typesugar `match()` arm (`.case([_, x])`)? */
function isArmWildcard(
  id: ts.Identifier,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile
): boolean {
  for (let current: ts.Node | undefined = id.parent; current; current = current.parent) {
    if (!ts.isCallExpression(current)) continue;
    const [pattern] = current.arguments;
    if (!pattern || !isWildcardOf(id, pattern)) continue;
    const link = flattenMatchChain(current, checker, sourceFile)?.links.at(-1);
    if (link && PATTERN_LINKS.has(link.method)) return true;
  }
  return false;
}

/** The chain links whose first argument is a pattern. */
const PATTERN_LINKS: ReadonlySet<string> = new Set(["case", "or", "as"]);

interface MatchChainLink {
  method: string;
  args: readonly ts.Expression[];
}

/**
 * Flatten `match(x).case(p).then(r)...` ending at `call` into its links
 * (outermost-last). Returns `undefined` unless `call` is a chain link (not the
 * root `match(x)` call itself) of a chain rooted at typesugar's `match`.
 */
function flattenMatchChain(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile
): { links: MatchChainLink[] } | undefined {
  const links: MatchChainLink[] = [];
  let expr: ts.CallExpression = call;
  for (let i = 0; i < 200; i++) {
    const callee = expr.expression;
    // The root: `match(x)`, or `std.match(x)` through a namespace import (a
    // property of an identifier, where a link is a property of a call).
    const isRoot =
      ts.isIdentifier(callee) ||
      (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression));
    if (isRoot) {
      if (links.length === 0) return undefined; // the root call's own args
      if (!isTypesugarMatch(callee, checker, sourceFile)) return undefined;
      links.reverse();
      return { links };
    }
    if (!ts.isPropertyAccessExpression(callee) || !ts.isCallExpression(callee.expression)) {
      return undefined;
    }
    if (!MATCH_CHAIN_METHODS.has(callee.name.text)) return undefined;
    links.push({ method: callee.name.text, args: expr.arguments });
    expr = callee.expression;
  }
  return undefined;
}

/** Names bound by the arm that the LAST link belongs to. */
function armBindingsAt(links: readonly MatchChainLink[]): Set<string> {
  const names = new Set<string>();
  const last = links[links.length - 1];
  if (last.method === "else") return names;
  // Walk back to the arm's `.case` (an arm is `.case [.or]* [.as] [.if] .then`).
  for (let i = links.length - 1; i >= 0; i--) {
    const link = links[i];
    if (link.method === "then" && i !== links.length - 1) break;
    if (PATTERN_LINKS.has(link.method)) {
      for (const arg of link.args.slice(0, 1)) collectPatternBindings(arg, names);
    }
    if (link.method === "case") break;
  }
  return names;
}

/** Syntactically collect the variable names a match pattern binds. */
function collectPatternBindings(pattern: ts.Expression, out: Set<string>): void {
  for (const id of patternNames(pattern)) {
    if (!isWildcard(id) && id.text !== "undefined") out.add(id.text);
  }
}

/** Is `id`, one of a pattern's names, the wildcard `_`? The shorthand `{ _ }` binds a property `_`. */
function isWildcard(id: ts.Identifier): boolean {
  return id.text === "_" && !ts.isShorthandPropertyAssignment(id.parent);
}

/**
 * The identifiers a match pattern has where a name is bound (mirrors
 * `analyzePattern`/`collectBindings` in std/src/macros/match.ts): bare
 * identifiers, array elements and spreads, object shorthands, property values,
 * and extractor arguments (`Some(x)`), but never an extractor's callee. That
 * includes the wildcard `_`, which binds nothing.
 */
function patternNames(pattern: ts.Expression): ts.Identifier[] {
  if (ts.isIdentifier(pattern)) return [pattern];
  if (ts.isParenthesizedExpression(pattern) || ts.isSpreadElement(pattern)) {
    return patternNames(pattern.expression);
  }
  if (ts.isArrayLiteralExpression(pattern)) return pattern.elements.flatMap(patternNames);
  if (ts.isCallExpression(pattern)) return pattern.arguments.flatMap(patternNames);
  if (!ts.isObjectLiteralExpression(pattern)) return [];
  return pattern.properties.flatMap((prop) => {
    if (ts.isShorthandPropertyAssignment(prop)) return [prop.name];
    if (ts.isPropertyAssignment(prop)) return patternNames(prop.initializer);
    return ts.isSpreadAssignment(prop) ? patternNames(prop.expression) : [];
  });
}

/** Is `id` the wildcard `_` of `pattern`? */
function isWildcardOf(id: ts.Identifier, pattern: ts.Expression): boolean {
  return isWildcard(id) && patternNames(pattern).includes(id);
}

/** Is `node` the name of a chain method (`.case`, `.then`, ...) of a typesugar match chain? */
function isMatchChainMethodName(
  node: ts.Node,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile
): boolean {
  const access = node.parent;
  if (!ts.isIdentifier(node) || !access || !ts.isPropertyAccessExpression(access)) return false;
  if (access.name !== node) return false;
  const call = access.parent;
  if (!call || !ts.isCallExpression(call) || call.expression !== access) return false;
  return flattenMatchChain(call, checker, sourceFile) !== undefined;
}

function isWithin(node: ts.Node, ancestor: ts.Node): boolean {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (n === ancestor) return true;
  }
  return false;
}

/**
 * `std.match` with `import * as std from "@typesugar/std"`: the export `match`
 * of the module the namespace binds, decided as for a bare import (by its
 * declaration's package); when the module doesn't resolve, by the namespace
 * import's module specifier.
 */
function isTypesugarMatchThroughNamespace(
  callee: ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile
): boolean {
  if (callee.name.text !== "match") return false;
  let member: ts.Symbol | undefined;
  let namespace: ts.Symbol | undefined;
  try {
    member = checker.getSymbolAtLocation(callee.name);
    namespace = checker.getSymbolAtLocation(callee.expression);
  } catch (e) {
    reportCheckerFailure("MacroCallChain", e);
    return false;
  }
  const decls = member?.getDeclarations() ?? [];
  if (decls.length > 0) {
    return decls.some((d) => {
      const pkg = packageNameOfFile(d.getSourceFile().fileName);
      return pkg !== undefined && isTypesugarMatchModule(pkg);
    });
  }
  const nsDecl = namespace?.declarations?.[0];
  if (!nsDecl || !ts.isNamespaceImport(nsDecl)) return false;
  const importDecl = nsDecl.parent.parent;
  return (
    ts.isStringLiteral(importDecl.moduleSpecifier) &&
    isTypesugarMatchModule(importDecl.moduleSpecifier.text) &&
    importDecl.getSourceFile() === sourceFile
  );
}

/** Packages whose `match` export is the typesugar macro (match.ts `module`). */
function isTypesugarMatchModule(spec: string): boolean {
  return spec === "@typesugar/std" || spec.startsWith("@typesugar/std/") || spec === "typesugar";
}

/**
 * Does `callee` refer to typesugar's `match` macro? Resolved through import
 * aliases to a declaration in `@typesugar/std` (or the `typesugar` umbrella);
 * when the import cannot be resolved at all, the import specifier decides,
 * as the transformer's name-and-import fallback does. A local or third-party
 * `match` never qualifies.
 */
function isTypesugarMatch(
  callee: ts.Identifier | ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile
): boolean {
  if (ts.isPropertyAccessExpression(callee)) {
    return isTypesugarMatchThroughNamespace(callee, checker, sourceFile);
  }
  let symbol: ts.Symbol | undefined;
  try {
    symbol = checker.getSymbolAtLocation(callee);
  } catch (e) {
    reportCheckerFailure("MacroCallChain", e);
    return false;
  }
  if (!symbol) return false;

  const wasImported = (symbol.flags & ts.SymbolFlags.Alias) !== 0;
  let resolved = symbol;
  if (wasImported) {
    try {
      resolved = checker.getAliasedSymbol(symbol);
    } catch (e) {
      reportCheckerFailure("MacroCallChain", e);
      return false;
    }
  }

  const decls = resolved.getDeclarations() ?? [];
  if (decls.length > 0) {
    if (resolved.getName() !== "match") return false;
    return decls.some((d) => {
      const pkg = packageNameOfFile(d.getSourceFile().fileName);
      return pkg !== undefined && isTypesugarMatchModule(pkg);
    });
  }

  // Unresolvable import: decide by the import declaration's specifier.
  if (!wasImported) return false;
  const importDecl = symbol.declarations?.[0];
  for (let n: ts.Node | undefined = importDecl; n; n = n.parent) {
    if (ts.isImportDeclaration(n)) {
      if (!ts.isStringLiteral(n.moduleSpecifier)) return false;
      const importedName =
        importDecl && ts.isImportSpecifier(importDecl)
          ? (importDecl.propertyName ?? importDecl.name).text
          : undefined;
      return importedName === "match" && isTypesugarMatchModule(n.moduleSpecifier.text);
    }
  }
  return false;
}

// ===========================================================================
// The labels a file imports (PEP-066 §6)
// ===========================================================================

/** A file's import scan: its label table and opt-outs (`scanImportsForScope`). */
interface FileLabelScan {
  tracker: ResolutionScopeTracker;
  bindings: ReadonlyMap<string, LabelBinding>;
}

const fileLabelScanCache = new WeakMap<ts.Program, Map<string, FileLabelScan>>();

/** `sourceFile`'s labels, as its imports bind them; cached per program. */
function fileLabelScan(program: ts.Program, sourceFile: ts.SourceFile): FileLabelScan {
  let perFile = fileLabelScanCache.get(program);
  if (!perFile) {
    perFile = new Map();
    fileLabelScanCache.set(program, perFile);
  }
  const cached = perFile.get(sourceFile.fileName);
  if (cached) return cached;
  const tracker = new ResolutionScopeTracker();
  scanImportsForScope(sourceFile, tracker, program);
  const result = { tracker, bindings: tracker.getLabelBindings(sourceFile.fileName) };
  perFile.set(sourceFile.fileName, result);
  return result;
}

/**
 * The labels (as written in `sourceFile`, renamed ones included) that its
 * imports bind to the label macro `macroName` of package `pkg`. The macro is
 * named by its definition (name and the package of its syntax module); what
 * a label means is decided by the file's imports, not by the label's text.
 */
function labelsBoundTo(
  program: ts.Program,
  sourceFile: ts.SourceFile,
  pkg: string,
  macroName: string
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [label, binding] of fileLabelScan(program, sourceFile).bindings) {
    const { macro } = binding;
    if (
      macro.name === macroName &&
      macro.syntaxModule !== undefined &&
      packageOfSpecifier(macro.syntaxModule) === pkg
    ) {
      out.add(label);
    }
  }
  return out;
}

// ===========================================================================
// Rule 8: MatchSwitch — the `match:` statement form (std match-switch.ts)
// ===========================================================================

interface MatchActivation {
  sourceFile: ts.SourceFile;
  /** The file's names for `match` (renamed imports included; none when it does not import it). */
  labels: ReadonlySet<string>;
  /** The file's opt-out scopes. */
  tracker: ResolutionScopeTracker;
}

/** What `match: switch` (std's `matchSwitch` macro) is in `sourceFile`. */
function matchActivation(program: ts.Program, sourceFile: ts.SourceFile): MatchActivation {
  return {
    sourceFile,
    labels: labelsBoundTo(program, sourceFile, "@typesugar/std", "matchSwitch"),
    tracker: fileLabelScan(program, sourceFile).tracker,
  };
}

// ===========================================================================
// ContractBlock — contracts' `ensures:` result binding and condition messages
// ===========================================================================

/**
 * The labels `sourceFile` imports as contracts' `ensures` (the trigger label
 * of the `contract` macro, `@typesugar/contracts/syntax`).
 */
function ensuresLabels(program: ts.Program, sourceFile: ts.SourceFile): ReadonlySet<string> {
  const out = new Set<string>();
  for (const label of labelsBoundTo(program, sourceFile, "@typesugar/contracts", "contract")) {
    if (fileLabelScan(program, sourceFile).bindings.get(label)?.exportName === "ensures") {
      out.add(label);
    }
  }
  return out;
}

/**
 * The `ensures:` statement `node` is inside, when it is one the contracts
 * macro reads: a labeled statement directly in a function's body
 * (contracts' parseContractBlocks reads only the body's own statements).
 * `labels` are the file's names for `ensures` (renamed imports included).
 */
function enclosingEnsures(
  node: ts.Node,
  labels: ReadonlySet<string>
): ts.LabeledStatement | undefined {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isLabeledStatement(n) && labels.has(n.label.text)) {
      const block = n.parent;
      return ts.isBlock(block) && block.parent && ts.isFunctionLike(block.parent) ? n : undefined;
    }
    // A callback in the condition is passed on the way up; any other function
    // has contract blocks of its own.
    if (ts.isFunctionLike(n) && !isInlineFunction(n)) return undefined;
  }
  return undefined;
}

type InlineFunction = ts.ArrowFunction | ts.FunctionExpression;

function isInlineFunction(node: ts.Node): node is InlineFunction {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

/**
 * The arrow of the arrow form (`ensures: (r) => ...`, or a lone
 * `ensures: { r => ... }`), as contracts' parseEnsuresBlock reads it.
 */
function ensuresArrow(statement: ts.Statement): ts.ArrowFunction | undefined {
  let stmt = statement;
  if (ts.isBlock(stmt)) {
    const stmts = stmt.statements.filter((s) => !ts.isEmptyStatement(s));
    if (stmts.length === 1) stmt = stmts[0];
  }
  return ts.isExpressionStatement(stmt) && ts.isArrowFunction(stmt.expression)
    ? stmt.expression
    : undefined;
}

/**
 * Does the type of `param`, in the condition of an `ensures:` block, come from
 * the returned value once the macro has bound that? `arrow` is the block's
 * {@link ensuresArrow}. It does for the arrow's own parameter, and for one of a
 * callback given to a method of the value, or of something read from it:
 * `result.every((r) => r > 0)`, `result.rows.every((row) => row.every((x) => x > 0))`.
 */
function isTypedByResult(
  checker: ts.TypeChecker,
  param: ts.ParameterDeclaration,
  arrow: ts.ArrowFunction | undefined
): boolean {
  if (param.type) return false;
  const fn = param.parent;
  if (fn === arrow) return arrow.parameters.length === 1;
  if (!isInlineFunction(fn)) return false;
  const argument = enclosingLiteralArgument(fn);
  const call = argument.parent;
  if (!ts.isCallExpression(call) || !call.arguments.includes(argument)) return false;
  let from: ts.Expression = call.expression;
  if (!ts.isPropertyAccessExpression(from) && !ts.isElementAccessExpression(from)) return false;
  while (
    ts.isPropertyAccessExpression(from) ||
    ts.isElementAccessExpression(from) ||
    ts.isCallExpression(from) ||
    ts.isNonNullExpression(from) ||
    ts.isParenthesizedExpression(from)
  ) {
    from = from.expression;
  }
  if (!ts.isIdentifier(from)) return false;
  // What the name is declared as, unless the macro's own `result` hides that.
  const declaration = checker.getSymbolAtLocation(from)?.valueDeclaration;
  let holder: ts.Node | undefined = declaration;
  while (holder && ts.isBindingElement(holder)) holder = holder.parent.parent;
  if (holder && ts.isParameter(holder) && isInlineFunction(holder.parent)) {
    return isTypedByResult(checker, holder, arrow);
  }
  return !arrow && from.text === "result";
}

/** "Left side of comma operator is unused and has no side effects." */
const TS_UNUSED_COMMA_LEFT = 2695;

/**
 * Is `node` the condition of `(condition, "message");`, a statement of a
 * contract block? `labels` are the file's names for the contract labels. A
 * comma anywhere else, a nested one included, is reported.
 */
function isConditionWithMessage(node: ts.Node, labels: ReadonlySet<string>): boolean {
  let left = node;
  while (!isCommaOperator(left.parent) || left.parent.left !== left) {
    if (!left.parent || !ts.isExpression(left.parent)) return false;
    left = left.parent;
  }
  if (!ts.isStringLiteralLike(left.parent.right)) return false;
  let whole: ts.Node = left.parent;
  while (ts.isParenthesizedExpression(whole.parent)) whole = whole.parent;
  // `requires: { (c, "m"); }`, `requires: (c, "m");`, `ensures: (r) => { (c, "m"); }`
  // and `ensures: (r) => (c, "m")`: nothing else is between the two and the label.
  if (ts.isExpressionStatement(whole.parent)) whole = whole.parent;
  if (ts.isBlock(whole.parent)) whole = whole.parent;
  if (ts.isArrowFunction(whole.parent) && whole.parent.body === whole) whole = whole.parent;
  if (ts.isArrowFunction(whole)) {
    if (ts.isExpressionStatement(whole.parent)) whole = whole.parent;
    if (ts.isBlock(whole.parent)) whole = whole.parent;
  }
  return ts.isLabeledStatement(whole.parent) && labels.has(whole.parent.label.text);
}

function isCommaOperator(node: ts.Node | undefined): node is ts.BinaryExpression {
  return (
    node !== undefined &&
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.CommaToken
  );
}

/**
 * Create the ContractBlock diagnostic suppression rule.
 *
 * In a file that activates contract labels (`import
 * "@typesugar/contracts/syntax"`), the contracts macro binds the function's
 * return value inside an `ensures:` block, so the checker's view of the
 * unexpanded block has errors the expansion removes:
 *
 * - "Cannot find name 'result'" (UNRESOLVED_NAME_CODES) for the implicit `result` of the
 *   block and expression forms (`ensures: { result >= 0; }`). Only that name,
 *   only in such a block: any other unknown name, or `result` elsewhere in
 *   the function, is a real error.
 * - TS2448 and TS2454 (used before its declaration, or before it is assigned)
 *   for the same `result`, where the body declares a variable of that name.
 * - TS7006 "Parameter implicitly has an 'any' type", and TS7031, the same for a
 *   name taken out of one, for a parameter written without a type: that of the
 *   arrow form (`ensures: (result) => { ... }`), which the macro binds to the
 *   return value, and that of a callback the value's own methods are given
 *   (`result.every((r) => r > 0)`), which has its type once `result` has one.
 *   If it still has none then, the check of the expanded code says so.
 * - TS2695 "Left side of comma operator is unused" for a condition with a
 *   message (`requires: { (n > 0, "n must be positive"); }`), in any contract
 *   block: the macro turns it into a check and its error.
 *
 * Needs the program in the evaluation context (for the activation check);
 * without it nothing is suppressed.
 */
export function createContractBlockRule(): DiagnosticSuppressionRule {
  return {
    name: "ContractBlock",
    errorCodes: [...UNRESOLVED_NAME_CODES, 2448, 2454, 7006, 7031, TS_UNUSED_COMMA_LEFT],

    shouldSuppress(diagnostic, checker, sourceFile, context): boolean {
      if (diagnostic.start === undefined || !context?.program) return false;
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length ?? 1);
      if (!node || isSyntheticNode(node)) return false;
      if (diagnostic.code === TS_UNUSED_COMMA_LEFT) {
        const { program } = context;
        return isConditionWithMessage(
          node,
          labelsBoundTo(program, sourceFile, "@typesugar/contracts", "contract")
        );
      }
      if (!ts.isIdentifier(node)) return false;
      const labels = ensuresLabels(context.program, sourceFile);
      if (labels.size === 0) return false;
      const ensures = enclosingEnsures(node, labels);
      if (!ensures) return false;
      const arrow = ensuresArrow(ensures.statement);
      if (diagnostic.code === 7006 || diagnostic.code === 7031) {
        let holder: ts.Node = node.parent;
        while (ts.isBindingElement(holder)) holder = holder.parent.parent;
        return ts.isParameter(holder) && isTypedByResult(checker, holder, arrow);
      }
      return !arrow && node.text === "result";
    },
  };
}

type MatchSwitch = ts.LabeledStatement & { statement: ts.SwitchStatement };

/** The `match: switch` `node` is the label of, or a part of. */
function enclosingMatchSwitch(node: ts.Node, act: MatchActivation): MatchSwitch | undefined {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (isMatchSwitch(n, act)) return n;
  }
  return undefined;
}

/** Is `node` a `match: switch` that the macro expands: not where macros are off? */
function isMatchSwitch(node: ts.Node, act: MatchActivation): node is MatchSwitch {
  return (
    ts.isLabeledStatement(node) &&
    act.labels.has(node.label.text) &&
    ts.isSwitchStatement(node.statement) &&
    !isInOptedOutScope(act.sourceFile, node, act.tracker, "macros")
  );
}

/** "Type 'X' is not comparable to type 'Y'": a case label against the switch's subject. */
const TS_NOT_COMPARABLE = 2678;

/** The case clause of a `match:` switch that `node` is in (its label or its statements). */
function enclosingMatchCase(node: ts.Node, act: MatchActivation): ts.CaseClause | undefined {
  const labeled = enclosingMatchSwitch(node, act);
  if (!labeled) return undefined;
  for (let n: ts.Node | undefined = node; n && n !== labeled; n = n.parent) {
    if (ts.isCaseClause(n) && n.parent.parent === labeled.statement) return n;
  }
  return undefined;
}

function unparen(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

/**
 * The pattern of a case label: the label itself, or for a guarded label
 * (`P && cond`, PEP-065) the left-most operand of its `&&` chain (as
 * std's match-switch.ts splitGuard reads it).
 */
function labelPattern(label: ts.Expression): { pattern: ts.Expression; guarded: boolean } {
  let e = unparen(label);
  let guarded = false;
  while (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  ) {
    e = unparen(e.left);
    guarded = true;
  }
  return { pattern: e, guarded };
}

/**
 * A case label that is a pattern (an object/array pattern, an extractor call
 * or type test, or a regex, PEP-065); a bare identifier case is a value, and
 * an unknown one is a real error.
 */
function isPatternLabel(label: ts.Expression): boolean {
  const e = labelPattern(label).pattern;
  return (
    ts.isObjectLiteralExpression(e) ||
    ts.isArrayLiteralExpression(e) ||
    ts.isCallExpression(e) ||
    e.kind === ts.SyntaxKind.RegularExpressionLiteral
  );
}

/** The `match:` case around `id` whose pattern binds its name (guard included), if one does. */
function caseThatBinds(id: ts.Identifier, act: MatchActivation): ts.CaseClause | undefined {
  for (let n: ts.Node | undefined = id; n; n = n.parent) {
    if (!ts.isCaseClause(n) || !isMatchSwitch(n.parent.parent.parent, act)) continue;
    if (!isPatternLabel(n.expression)) continue;
    const bound = new Set<string>();
    collectPatternBindings(labelPattern(n.expression).pattern, bound);
    if (bound.has(id.text)) return n;
  }
  return undefined;
}

/**
 * Is `id` the wildcard `_` in the pattern of a `match:` case? For `case _:`
 * itself the macro has an error of its own, which says to write `default:`.
 */
function isCaseWildcard(id: ts.Identifier, act: MatchActivation): boolean {
  const clause = enclosingMatchCase(id, act);
  return !!clause && isWildcardOf(id, labelPattern(clause.expression).pattern);
}

/** "Duplicate label 'match'." */
const TS_DUPLICATE_LABEL = 1114;

/**
 * Is `label` a duplicate only of `match:` switches around it? The expansion
 * drops their labels, or renames the ones that a `break` in them names.
 */
function duplicatesOnlyMatchSwitches(label: ts.Node, act: MatchActivation): boolean {
  if (!ts.isIdentifier(label) || !ts.isLabeledStatement(label.parent)) return false;
  for (let n = label.parent.parent; n && !ts.isFunctionLike(n); n = n.parent) {
    if (ts.isLabeledStatement(n) && n.label.text === label.text && !isMatchSwitch(n, act)) {
      return false;
    }
  }
  return true;
}

/**
 * Codes TypeScript reports about a guarded label as written (`{ ... } && cond`
 * compared with the scrutinee): the left operand is always truthy (TS2872),
 * and the whole label, a boolean, is not comparable to the scrutinee (TS2678)
 * or has no overlap with it (TS2367).
 */
const TS_ALWAYS_TRUTHY = 2872;

/** Is `node` a guarded `match:` label's comparison that the expansion replaces? */
function isGuardedLabelArtifact(node: ts.Node, code: number, act: MatchActivation): boolean {
  const clause = enclosingMatchCase(node, act);
  if (!clause || !isWithin(node, clause.expression)) return false;
  const { pattern, guarded } = labelPattern(clause.expression);
  if (!guarded) return false;
  if (code === TS_ALWAYS_TRUTHY) return isWithin(node, pattern);
  // TS2678 / TS2367: on the label as a whole (its span starts with the pattern).
  const label = unparen(clause.expression);
  return node.getStart() === label.getStart() && node.end === label.end;
}

/**
 * Create the MatchSwitch diagnostic suppression rule.
 *
 * In a file that activates `match:` (`import "@typesugar/std/syntax/match"`),
 * a `match: switch` is expanded by the macro, so the checker's view of the
 * unexpanded switch has errors the expansion removes:
 *
 * - "Cannot find name" (UNBOUND_NAME_CODES) for a name a case's pattern binds
 *   (`case { type: "Point", coordinates: [x, y] }:`), used in that case's
 *   pattern or its own statements. The expansion declares exactly those
 *   names, in a block around exactly those statements. A name bound by one
 *   case and used in another is still reported: it IS undeclared there. The
 *   pattern's wildcard `_` is fine too.
 * - When such a name also names an outer declaration (the enclosing
 *   function, an outer const, a DOM global), the errors that come from that
 *   declaration's type (SHADOWED_NAME_CODES on the name or a chain/operand
 *   starting at it, RESULT_TYPE_CODES on a value that is the name), as the
 *   MacroCallChain rule does for the fluent chain (PEP-065).
 * - TS2678 ("not comparable") on a pattern label: as written it is an object
 *   literal compared with the scrutinee (`{ kind: "circle" }` lacks the
 *   variant's other fields), which the expansion replaces with tests.
 *   `MatchSwitch` is in strict-check.ts BLIND_SPOT_RULES, so `typesugar
 *   check`/`build` type-check the expansion instead: a misused binding or a
 *   test against a value the type can't have is reported there.
 * - TS2348 ("not callable") on a class used as an extractor pattern
 *   (`case Ok(v):`), which the expansion never calls (NOT_CALLABLE_CLASS).
 * - TS7028 ("Unused label", under `allowUnusedLabels: false`) on the `match`
 *   label itself, which the expansion removes.
 * - TS1114 ("Duplicate label") on a label inside `match:` switches of the same
 *   name.
 * - TS2366 ("Function lacks ending return statement") / TS7030 ("Not all
 *   code paths return a value") on a function whose body ends in a `match:`
 *   switch that cannot complete: its last case ends in `return` or `throw`
 *   and no `break` leaves it. The checker can't see that patterns on an
 *   object cover its type; the macro checks that they do (TS9226 otherwise),
 *   so the end of the function is unreachable. A switch that can complete,
 *   or code around it, is still reported, and so is one that no case may
 *   take because the macro doesn't check its value (alwaysTakesACase).
 *
 * None of this holds for a `match: switch` where macros are off
 * (`"use no typesugar"`): it runs as written.
 *
 * Needs the program in the evaluation context (for the activation check);
 * without it nothing is suppressed.
 */
export function createMatchSwitchRule(): DiagnosticSuppressionRule {
  return {
    name: "MatchSwitch",
    errorCodes: [
      ...new Set([
        ...UNBOUND_NAME_CODES,
        7028,
        2366,
        7030,
        TS_DUPLICATE_LABEL,
        NOT_CALLABLE_CLASS,
        TS_NOT_COMPARABLE,
        TS_ALWAYS_TRUTHY,
        ...SHADOWED_NAME_CODES,
        ...RESULT_TYPE_CODES,
      ]),
    ],

    shouldSuppress(diagnostic, checker, sourceFile, context): boolean {
      if (diagnostic.start === undefined || !context?.program) return false;
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length ?? 1);
      if (!node || isSyntheticNode(node)) return false;
      const act = matchActivation(context.program, sourceFile);
      if (act.labels.size === 0) return false;
      if (diagnostic.code === NOT_CALLABLE_CLASS) {
        // A class in a case's pattern (`case Ok(v):`), not in its statements.
        const call = notCallableCall(node);
        const labeled = call && enclosingMatchSwitch(call, act);
        if (!labeled) return false;
        return labeled.statement.caseBlock.clauses.some(
          (c) => ts.isCaseClause(c) && isWithin(call, c.expression)
        );
      }
      if (diagnostic.code === 2366 || diagnostic.code === 7030) {
        const fn = functionOfEndDiagnostic(node);
        const body = fn?.body;
        if (!body || !ts.isBlock(body)) return false;
        // TypeScript finds the end reachable. If it isn't, that is because of a
        // `match: switch`, the one statement read differently here.
        const takesACase = (st: ts.LabeledStatement): st is MatchSwitch =>
          isMatchSwitch(st, act) && alwaysTakesACase(st.statement, checker);
        return endsAbruptly(body, takesACase);
      }
      if (diagnostic.code === 7028) {
        const labeled = ts.isIdentifier(node) ? enclosingMatchSwitch(node, act) : undefined;
        return !!labeled && node === labeled.label;
      }
      if (diagnostic.code === TS_DUPLICATE_LABEL) return duplicatesOnlyMatchSwitches(node, act);

      if (
        [TS_ALWAYS_TRUTHY, TS_NOT_COMPARABLE, 2367].includes(diagnostic.code) &&
        isGuardedLabelArtifact(node, diagnostic.code, act)
      ) {
        return true;
      }

      if (diagnostic.code === TS_NOT_COMPARABLE) {
        // A pattern label, as written, is an object literal (or call)
        // compared with the scrutinee: `{ kind: "circle" }` lacks the
        // variant's other fields, and a pattern name that also names an
        // outer declaration has that declaration's type. The expansion
        // replaces the comparison; it is checked there (BLIND_SPOT_RULES).
        const clause = enclosingMatchCase(node, act);
        return !!clause && isWithin(node, clause.expression) && isPatternLabel(clause.expression);
      }

      // "Cannot find name" is about the identifier itself. The other codes are
      // what TypeScript reports when a pattern name also names an outer
      // declaration (the enclosing function, an outer const, a DOM global):
      // as written, the case's uses resolve to that declaration and are
      // checked against ITS type. The expansion declares the name, and the
      // switch is a blind spot of the source check, so `typesugar check` and
      // `build` check the uses in the expansion, against the binding (as the
      // MacroCallChain rule does for the fluent chain).
      if (UNBOUND_NAME_CODES.includes(diagnostic.code)) {
        return ts.isIdentifier(node) && (!!caseThatBinds(node, act) || isCaseWildcard(node, act));
      }
      const subjects = RESULT_TYPE_CODES.includes(diagnostic.code)
        ? [diagnosticSubject(assignedValue(node))].filter(
            (id): id is ts.Identifier => id !== undefined
          )
        : shadowedNameSubjects(node);
      return subjects.some((id) => caseThatBinds(id, act) !== undefined);
    },
  };
}

/**
 * The function a "reachable end" diagnostic (TS2366, TS7030) is about: it is
 * reported on the return type annotation, or, without one, on the function's
 * name (an arrow function: the function itself).
 */
function functionOfEndDiagnostic(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (
      ts.isFunctionDeclaration(n) ||
      ts.isMethodDeclaration(n) ||
      ts.isFunctionExpression(n) ||
      ts.isArrowFunction(n) ||
      ts.isGetAccessorDeclaration(n)
    ) {
      const onFunction =
        n === node || n.name === node || (n.type !== undefined && isWithin(node, n.type));
      return onFunction ? n : undefined;
    }
  }
  return undefined;
}

/** Types with values that no list of cases covers. */
const OPEN_TYPES =
  ts.TypeFlags.Any |
  ts.TypeFlags.Unknown |
  ts.TypeFlags.String |
  ts.TypeFlags.Number |
  ts.TypeFlags.BigInt |
  ts.TypeFlags.ESSymbol |
  ts.TypeFlags.TemplateLiteral |
  ts.TypeFlags.NonPrimitive |
  ts.TypeFlags.TypeParameter;

/**
 * Does one of the cases of this `match: switch` always run: is there a
 * `default:`, or does the macro report a value that none handles (TS9226)? Of
 * the types that no list of cases covers, it does so for `string`, `number`,
 * `bigint` and a union, and is silent about the rest ({@link OPEN_TYPES}).
 * Yes too when only the expansion can tell: with an extractor (`Some(v)` and
 * `None` cover even an `any`), an intersection of objects, and a value that has
 * no type as written (a name that an outer pattern binds, an extension call)
 * or is `any` only as written ({@link isDeclaredAny}).
 */
function alwaysTakesACase(sw: ts.SwitchStatement, checker: ts.TypeChecker): boolean {
  const mayTakeAll = (c: ts.CaseOrDefaultClause) =>
    ts.isDefaultClause(c) || ts.isCallExpression(labelPattern(c.expression).pattern);
  if (sw.caseBlock.clauses.some(mayTakeAll)) return true;
  const type = checker.getTypeAtLocation(sw.expression);
  const { String, Number, BigInt } = ts.TypeFlags;
  if (type.isUnion() || type.flags & (String | Number | BigInt)) return true;
  if (isErrorType(type)) return true;
  if (type.flags & ts.TypeFlags.Any && !isDeclaredAny(sw.expression, checker)) return true;
  const isOpen = (t: ts.Type): boolean =>
    t.isUnionOrIntersection() ? t.types.some(isOpen) : (t.flags & OPEN_TYPES) !== 0;
  return !isOpen(checker.getBaseConstraintOfType(type) ?? type);
}

/**
 * Does the source say that this value is `any`: by a cast, or by the declared
 * type of a variable, a field or a call's result? Otherwise TypeScript may
 * only fail to type what a macro rewrites: an operator on two objects, or the
 * parameter of a callback given to an extension method.
 */
function isDeclaredAny(
  e: ts.Expression,
  checker: ts.TypeChecker,
  seen: ReadonlySet<ts.Node> = new Set()
): boolean {
  if (ts.isAsExpression(e) || ts.isTypeAssertionExpression(e)) return true;
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) {
    return isDeclaredAny(e.expression, checker, seen);
  }
  const isAny = (n: ts.Node) => (checker.getTypeAtLocation(n).flags & ts.TypeFlags.Any) !== 0;
  if (ts.isCallExpression(e)) {
    const type = checker.getResolvedSignature(e)?.declaration?.type;
    return type !== undefined && isAny(type);
  }
  if (ts.isPropertyAccessExpression(e)) {
    if (isAny(e.expression)) return isDeclaredAny(e.expression, checker, seen);
  } else if (!ts.isIdentifier(e)) {
    return false;
  }
  let symbol = checker.getSymbolAtLocation(e);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration;
  // `const x = x;` is any too, and has no end.
  if (!declaration || seen.has(declaration)) return false;
  const { type, initializer } = declaration as { type?: ts.Node; initializer?: ts.Expression };
  if (type || !initializer) return type !== undefined;
  return isDeclaredAny(initializer, checker, new Set([...seen, declaration]));
}

/** Which labeled statements are a `match: switch` that always takes a case. */
type TakesACase = (statement: ts.LabeledStatement) => statement is MatchSwitch;

/**
 * Can control leave this switch normally, other than by no case matching?
 * Cases fall through in order, so only the last case can fall off the end; any
 * `break` that targets the switch (an unlabelled one outside nested loops and
 * switches, or `break <label>`) leaves it. Conservative: a last statement it
 * can't prove ends abruptly counts as completing.
 */
function switchCanComplete(
  sw: ts.SwitchStatement,
  label: string | undefined,
  takesACase: TakesACase
): boolean {
  const clauses = sw.caseBlock.clauses;
  const lastClause = clauses[clauses.length - 1];
  if (!lastClause) return true;
  const lastStatement = lastClause.statements[lastClause.statements.length - 1];
  if (!lastStatement || !endsAbruptly(lastStatement, takesACase)) return true;
  return clauses.some((c) => c.statements.some((st) => breaksOut(st, label, false)));
}

/** Is there a `break` in `node` to `label`, or to the statement around `node` when not `nested`? */
function breaksOut(node: ts.Node, label: string | undefined, nested: boolean): boolean {
  if (ts.isBreakStatement(node)) return node.label ? node.label.text === label : !nested;
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  const inner = nested || ts.isIterationStatement(node, false) || ts.isSwitchStatement(node);
  // A `match:` in a `match:` has the same label, and takes the breaks to it.
  const target = ts.isLabeledStatement(node) && node.label.text === label ? undefined : label;
  return ts.forEachChild(node, (c) => breaksOut(c, target, inner)) === true;
}

/** Does `statement` always end with `return` or `throw`? (Conservative.) */
function endsAbruptly(statement: ts.Statement, takesACase: TakesACase): boolean {
  if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true;
  if (ts.isBlock(statement)) {
    const last = statement.statements[statement.statements.length - 1];
    return last !== undefined && endsAbruptly(last, takesACase);
  }
  if (ts.isIfStatement(statement)) {
    return (
      statement.elseStatement !== undefined &&
      endsAbruptly(statement.thenStatement, takesACase) &&
      endsAbruptly(statement.elseStatement, takesACase)
    );
  }
  if (ts.isSwitchStatement(statement)) {
    return (
      statement.caseBlock.clauses.some(ts.isDefaultClause) &&
      !switchCanComplete(statement, undefined, takesACase)
    );
  }
  if (ts.isLabeledStatement(statement)) {
    const { label, statement: inner } = statement;
    return takesACase(statement)
      ? !switchCanComplete(statement.statement, label.text, takesACase)
      : endsAbruptly(inner, takesACase) && !breaksOut(inner, label.text, true);
  }
  return false;
}

// ===========================================================================
// ComprehensionBlock — do-notation's own syntax (std let-yield.ts / par-yield.ts)
// ===========================================================================

/** Continuations of a sequential comprehension (`letYieldMacro.continuationLabels`). */
const SEQ_CONTINUATION_LABELS: ReadonlySet<string> = new Set(["yield", "pure", "return"]);
/** Continuations of a parallel comprehension (`parYieldMacro.continuationLabels`). */
const PAR_CONTINUATION_LABELS: ReadonlySet<string> = new Set(["yield", "pure"]);

interface ComprehensionActivation {
  /** The file's labels for a sequential comprehension (`let`/`seq`, renamed ones included). */
  seqLabels: ReadonlySet<string>;
  /** The file's labels for a parallel one (`par`/`all`, renamed ones included). */
  parLabels: ReadonlySet<string>;
  tracker: ResolutionScopeTracker;
}

/** The comprehension labels `sourceFile` imports (std's `letYield` / `parYield` macros). */
function comprehensionActivation(
  program: ts.Program,
  sourceFile: ts.SourceFile
): ComprehensionActivation {
  return {
    seqLabels: labelsBoundTo(program, sourceFile, "@typesugar/std", "letYield"),
    parLabels: labelsBoundTo(program, sourceFile, "@typesugar/std", "parYield"),
    tracker: fileLabelScan(program, sourceFile).tracker,
  };
}

type ComprehensionKind = "seq" | "par";

/**
 * Is `stmt` a comprehension the transformer expands: an activated
 * `seq:`/`par:` label on a block (transformer.ts dispatches
 * only a label on the statement shape its macro expects), outside an
 * opted-out scope.
 */
function comprehensionKindOf(
  stmt: ts.Node,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): ComprehensionKind | undefined {
  if (!ts.isLabeledStatement(stmt) || !ts.isBlock(stmt.statement)) return undefined;
  const label = stmt.label.text;
  const kind: ComprehensionKind | undefined = act.seqLabels.has(label)
    ? "seq"
    : act.parLabels.has(label)
      ? "par"
      : undefined;
  if (!kind || isInOptedOutScope(sourceFile, stmt, act.tracker, "macros")) return undefined;
  return kind;
}

/** The statement list `stmt` is in, when it is in one. */
function siblingStatements(stmt: ts.Node): readonly ts.Statement[] | undefined {
  const p = stmt.parent;
  if (!p) return undefined;
  if (ts.isBlock(p) || ts.isSourceFile(p) || ts.isModuleBlock(p)) return p.statements;
  if (ts.isCaseClause(p) || ts.isDefaultClause(p)) return p.statements;
  return undefined;
}

/**
 * The comprehension whose continuation (`yield:`/`pure:`/`return:`) `stmt`
 * is: the transformer takes the statement right after the comprehension,
 * when it carries one of the macro's continuation labels.
 */
function comprehensionOfContinuation(
  stmt: ts.Node,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): ts.LabeledStatement | undefined {
  if (!ts.isLabeledStatement(stmt)) return undefined;
  const siblings = siblingStatements(stmt);
  const i = siblings?.indexOf(stmt) ?? -1;
  if (!siblings || i < 1) return undefined;
  const main = siblings[i - 1];
  const kind = comprehensionKindOf(main, sourceFile, act);
  if (!kind || !ts.isLabeledStatement(main)) return undefined;
  const allowed = kind === "seq" ? SEQ_CONTINUATION_LABELS : PAR_CONTINUATION_LABELS;
  return allowed.has(stmt.label.text) ? main : undefined;
}

/**
 * The block of steps `block` is, if any: a comprehension's own block, or a
 * `par:` group directly inside a sequential one's (let-yield.ts
 * extractSteps reads those as parallel groups).
 */
function comprehensionBlockKind(
  block: ts.Node,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): ComprehensionKind | undefined {
  if (!ts.isBlock(block) || !block.parent) return undefined;
  const own = comprehensionKindOf(block.parent, sourceFile, act);
  if (own) return own;
  return isParGroupInComprehension(block.parent, sourceFile, act) ? "par" : undefined;
}

function isParGroupInComprehension(
  stmt: ts.Node,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): boolean {
  if (
    !ts.isLabeledStatement(stmt) ||
    !act.parLabels.has(stmt.label.text) ||
    !ts.isBlock(stmt.statement)
  ) {
    return false;
  }
  const outer = stmt.parent;
  return (
    ts.isBlock(outer) &&
    outer.parent !== undefined &&
    comprehensionKindOf(outer.parent, sourceFile, act) === "seq"
  );
}

/**
 * The binding a step statement makes, read as let-yield.ts / par-yield.ts
 * extractSteps read it: `name << e`, `name << e || alt`, `name << e ?? alt`
 * (a bind; `bind` is the `<<` expression) or `name = e` (a pure map step).
 */
function comprehensionStepBinding(
  stmt: ts.Statement
): { name: ts.Identifier; bind?: ts.BinaryExpression; map?: ts.BinaryExpression } | undefined {
  if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) return undefined;
  const e = stmt.expression;
  const op = e.operatorToken.kind;
  if (op === ts.SyntaxKind.EqualsToken) {
    return ts.isIdentifier(e.left) ? { name: e.left, map: e } : undefined;
  }
  const bind =
    op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken ? e.left : e;
  if (
    ts.isBinaryExpression(bind) &&
    bind.operatorToken.kind === ts.SyntaxKind.LessThanLessThanToken &&
    ts.isIdentifier(bind.left)
  ) {
    return { name: bind.left, bind };
  }
  return undefined;
}

/** The names a step binds for the steps after it (a `par:` group: all of its steps'). */
function namesBoundByStep(
  stmt: ts.Statement,
  out: Set<string>,
  act: ComprehensionActivation
): void {
  if (ts.isLabeledStatement(stmt) && act.parLabels.has(stmt.label.text)) {
    if (ts.isBlock(stmt.statement)) {
      for (const s of stmt.statement.statements) namesBoundByStep(s, out, act);
    }
    return;
  }
  const binding = comprehensionStepBinding(stmt);
  // `_ << e` discards its value: nothing is bound.
  if (binding && binding.name.text !== "_") out.add(binding.name.text);
}

/**
 * The step statement `node` is the binding name of (`user` in `user << e`,
 * `label` in `label = e`), with its binding, when that statement is a step
 * of a comprehension.
 */
function comprehensionStepOfName(
  node: ts.Identifier,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): ReturnType<typeof comprehensionStepBinding> {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isExpressionStatement(n)) {
      const binding = comprehensionStepBinding(n);
      return binding?.name === node && comprehensionBlockKind(n.parent, sourceFile, act)
        ? binding
        : undefined;
    }
    if (!ts.isBinaryExpression(n)) return undefined;
  }
  return undefined;
}

/**
 * The names comprehensions bind that are in scope at `node` after
 * expansion: in a sequential comprehension, those of the steps before the
 * one `node` is in (a `par:` group's steps see none of each other's); in a
 * continuation, those of every step of its comprehension; and so on out
 * through enclosing comprehensions. Undefined when `node` is in none.
 */
function comprehensionNamesInScopeAt(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): Set<string> | undefined {
  const scopes = comprehensionScopesAt(node, sourceFile, act);
  return scopes.length > 0 ? new Set(scopes.flatMap((s) => [...s.names])) : undefined;
}

/** The comprehension blocks and continuations around `node`, innermost first, and what each binds there. */
function comprehensionScopesAt(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): Array<{ scope: ts.Node; names: Set<string> }> {
  const scopes: Array<{ scope: ts.Node; names: Set<string> }> = [];
  let child: ts.Node = node;
  for (let n: ts.Node | undefined = node.parent; n; child = n, n = n.parent) {
    const names = new Set<string>();
    const kind = comprehensionBlockKind(n, sourceFile, act);
    if (kind && ts.isBlock(n)) {
      if (kind === "seq") {
        for (const s of n.statements) {
          if (s === child) break;
          namesBoundByStep(s, names, act);
        }
      }
      scopes.push({ scope: n, names });
      continue;
    }
    const main = comprehensionOfContinuation(n, sourceFile, act);
    if (main && ts.isBlock(main.statement)) {
      for (const s of main.statement.statements) namesBoundByStep(s, names, act);
      scopes.push({ scope: n, names });
    }
  }
  return scopes;
}

/**
 * Does a comprehension around `id` bind its name, with no nearer declaration
 * of that name? `decl` is what the checker finds, which knows nothing of what
 * comprehensions bind: one outside the comprehension is not what `id` names.
 */
function isBoundByComprehension(
  id: ts.Identifier,
  decl: ts.Node | undefined,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): boolean {
  const binding = comprehensionScopesAt(id, sourceFile, act).find((s) => s.names.has(id.text));
  if (!binding) return false;
  for (let n = decl; n; n = n.parent) if (n === binding.scope) return false;
  return true;
}

/** Codes for a label TypeScript rejects or flags: `let`/`yield` are reserved in strict code; unused label. */
const LABEL_CODES: readonly number[] = [1212, 1213, 1214, 7028];
/**
 * What TypeScript reports about a bound name that also names an outer
 * declaration (a DOM global such as `name` or `top`, an outer `const`): it
 * checks the use against THAT declaration's type. A property that type lacks,
 * an argument, a call, possibly-null, an operand, use before declaration.
 */
const SHADOWED_NAME_CODES: readonly number[] = [
  2339, 2551, 2345, 2349, 2351, 2531, 2532, 2533, 18046, 18047, 18048, 18049, 2362, 2363, 2365,
  2367, 2448, 2454, 2488, 2538, 2554, 2769, 7053,
];
/** An arithmetic operand / operator type error (`<<` on a monadic value). */
const BIND_OPERATOR_CODES: readonly number[] = [2362, 2363, 2365];
/** "Right operand of ?? is unreachable": a bind's `<<` is a number to TypeScript, never nullish. */
const BIND_FALLBACK_CODE = 2869;
/** A parameter, destructured name or rest parameter that implicitly has type `any`. */
const IMPLICIT_ANY_PARAMETER_CODES: readonly number[] = [7006, 7019, 7031];
/** An assignment to an outer name a map step (`name = e`) shadows: const, type, non-variable. */
const MAP_ASSIGNMENT_CODES: readonly number[] = [2322, 2539, 2588, 2628, 2629, 2630, 2631, 2632];

/**
 * The identifier a diagnostic at `node` is about: `node` itself, or, for a
 * diagnostic on a property name or a member/call/non-null chain
 * (`user.nme`, `user!.posts[0]`), the identifier the chain starts from.
 */
function diagnosticSubject(node: ts.Node): ts.Identifier | undefined {
  let n: ts.Node = node;
  if (
    ts.isIdentifier(n) &&
    n.parent &&
    ts.isPropertyAccessExpression(n.parent) &&
    n.parent.name === n
  ) {
    n = n.parent.expression;
  }
  for (;;) {
    if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) n = n.expression;
    else if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) n = n.expression;
    else if (ts.isCallExpression(n)) n = n.expression;
    else break;
  }
  return ts.isIdentifier(n) ? n : undefined;
}

/**
 * Is `id` the tag the expression-position preprocessor reads a
 * comprehension's value through (arrow-comprehension-preprocess.ts:
 * `(x) => { COMP; return __labelvalue_N; }`, `COMP; const r = __labelvalue_N;`),
 * in the statement right after that comprehension? The transformer
 * declares it (`const __labelvalue_N = <chain>`). `typesugar check`/`build`
 * drop diagnostics on it when they map positions back (label-expression-gate.ts
 * mapRewrittenDiagnostic); `typesugar watch` serves the rewritten text
 * without that mapping, and reported TS2304 on it.
 */
function isComprehensionValueTag(
  id: ts.Identifier,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): boolean {
  return comprehensionReadBy(id, sourceFile, act) !== undefined;
}

/** The comprehension whose value the tag `id` reads (see {@link isComprehensionValueTag}). */
function comprehensionReadBy(
  id: ts.Identifier,
  sourceFile: ts.SourceFile,
  act: ComprehensionActivation
): ts.LabeledStatement | undefined {
  if (!isLabelValueTag(id.text)) return undefined;
  let stmt: ts.Node = id;
  while (stmt.parent && !siblingStatements(stmt)) stmt = stmt.parent;
  const siblings = siblingStatements(stmt);
  const i = siblings?.indexOf(stmt as ts.Statement) ?? -1;
  if (!siblings || i < 1) return undefined;
  const prev = siblings[i - 1];
  if (ts.isLabeledStatement(prev) && comprehensionKindOf(prev, sourceFile, act)) return prev;
  return comprehensionOfContinuation(prev, sourceFile, act);
}

// A comprehension has no type until it is expanded, so TypeScript's view of the
// source types everything made from its value as `any`. The two questions below
// are answered from the declarations the user wrote (the shape CLAUDE.md calls
// "derive from the declaration"): a name is followed to its declaration by the
// checker, and a comprehension is recognised by what the labels mean in the
// file it is in.

/** `sourceFile` and its comprehension labels, for a node of `program`. */
function comprehensionFileOf(
  node: ts.Node,
  program: ts.Program
): { sourceFile: ts.SourceFile; act: ComprehensionActivation } {
  const sourceFile = node.getSourceFile();
  return { sourceFile, act: comprehensionActivation(program, sourceFile) };
}

function withoutParentheses(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  return expr;
}

/** The declaration `id` names, an import followed to the declaration it imports. */
function declarationNamedBy(id: ts.Identifier, checker: ts.TypeChecker): ts.Node | undefined {
  let symbol =
    ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
      ? checker.getShorthandAssignmentValueSymbol(id.parent)
      : checker.getSymbolAtLocation(id);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return symbol?.valueDeclaration;
}

/**
 * The expression that says what kind of value `expr` is, for a bind
 * (`x << expr`): `expr` itself, unless it names a variable that holds a
 * comprehension. That variable is `any` to the checker, and a comprehension's
 * value is of its first bind's type constructor (a `seq:` over Promises is a
 * Promise), so this is that bind's expression, followed in turn.
 *
 *     const all = par: { a << one; b << two; } yield: a + b;
 *     const more = seq: { got << all; } yield: got;   // got << all: `one`
 *
 * Only a `const` is followed (a reassigned variable may hold something else),
 * and an alias (`const again = all;`) only as far as a comprehension: any other
 * variable has a type of its own, narrowed where `expr` is.
 *
 * `problem` says why nothing can be told about `expr`: the checker's answer for
 * it would be about something else.
 */
export function comprehensionBindSource(
  expr: ts.Expression,
  program: ts.Program
): { source: ts.Expression; problem?: string } {
  const checker = program.getTypeChecker();
  const seen = new Set<ts.Node>();
  let source = expr;
  let next: ts.Expression | undefined = expr;
  while (next) {
    const id = withoutParentheses(next);
    if (isSyntheticNode(id) || !ts.isIdentifier(id)) break;
    const decl = declarationNamedBy(id, checker);
    const here = comprehensionFileOf(id, program);
    if (isBoundByComprehension(id, decl, here.sourceFile, here.act)) {
      return {
        source,
        problem:
          `The type of '${id.text}' is not known here, because an enclosing comprehension binds it. ` +
          (decl
            ? `Rename it, so that it doesn't share its name with an outer variable, and state its type: `
            : `State its type: `) +
          `\`<< (name as SomeType)\`.`,
      };
    }
    if (!decl || seen.has(decl) || !ts.isVariableDeclaration(decl) || decl.type) break;
    seen.add(decl);
    if (!decl.initializer || !ts.isIdentifier(decl.initializer)) break;
    next = decl.initializer;
    const { sourceFile, act } = comprehensionFileOf(decl, program);
    const comprehension = comprehensionReadBy(decl.initializer, sourceFile, act);
    if (!(ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const)) {
      if (!comprehension) break;
      return {
        source,
        problem:
          `The type of '${id.text}' is not known here: it holds a comprehension but can be reassigned. ` +
          `Declare it with \`const\`, or give it a type.`,
      };
    }
    if (comprehension) {
      next = firstBindOf(comprehension.statement, act);
      if (next) source = next;
    }
  }
  return { source };
}

/** The expression of the first `name << expr` in a comprehension's block. */
function firstBindOf(block: ts.Node, act: ComprehensionActivation): ts.Expression | undefined {
  if (!ts.isBlock(block)) return undefined;
  for (const stmt of block.statements) {
    if (ts.isLabeledStatement(stmt) && act.parLabels.has(stmt.label.text)) {
      const inGroup = firstBindOf(stmt.statement, act);
      if (inGroup) return inGroup;
    }
    const bind = comprehensionStepBinding(stmt)?.bind;
    if (bind) return bind.right;
  }
  return undefined;
}

/**
 * Does an arm of a typesugar `match` around `id`, in either form, bind its
 * name? `decl` is what the checker says it names: nothing, or an outer
 * declaration of the same name, but not one within the arm.
 */
function isBoundByMatch(
  id: ts.Identifier,
  decl: ts.Node | undefined,
  program: ts.Program
): boolean {
  const sourceFile = id.getSourceFile();
  const scope =
    armThatBinds(id, program.getTypeChecker(), sourceFile) ??
    caseThatBinds(id, matchActivation(program, sourceFile));
  return scope !== undefined && !(decl && isWithin(decl, scope));
}

/** Is the value of the `match()` chain ending at `call` made from names its arms bind? */
function isMatchOfBoundNames(call: ts.CallExpression, program: ts.Program): boolean {
  const checker = program.getTypeChecker();
  const chain = flattenMatchChain(call, checker, call.getSourceFile());
  if (!chain) return false;
  const usesBoundName = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && isBoundByMatch(node, declarationNamedBy(node, checker), program)) ||
    ts.forEachChild(node, usesBoundName) === true;
  return chain.links.some(({ method, args }) => method === "then" && args.some(usesBoundName));
}

/**
 * Is `expr` made from a comprehension's value or a `match`'s, or from a name one
 * binds, so that it is `any` until that is expanded? Followed through member
 * accesses, calls and `await`, and through a name to its unannotated
 * declaration.
 */
function isUntypedUntilExpanded(
  expr: ts.Expression,
  program: ts.Program,
  seen: Set<ts.Node> = new Set()
): boolean {
  if (seen.has(expr)) return false;
  seen.add(expr);
  if (ts.isCallExpression(expr)) {
    if (isMatchOfBoundNames(expr, program)) return true;
    const callee = withoutParentheses(expr.expression);
    return returnsUntyped(callee, program, seen) || isUntypedUntilExpanded(callee, program, seen);
  }
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isAwaitExpression(expr) ||
    ts.isPropertyAccessExpression(expr) ||
    ts.isElementAccessExpression(expr)
  ) {
    return isUntypedUntilExpanded(expr.expression, program, seen);
  }
  if (!ts.isIdentifier(expr)) return false;
  const { sourceFile, act } = comprehensionFileOf(expr, program);
  if (isComprehensionValueTag(expr, sourceFile, act)) return true;
  let decl = declarationNamedBy(expr, program.getTypeChecker());
  if (isBoundByComprehension(expr, decl, sourceFile, act)) return true;
  if (isBoundByMatch(expr, decl, program)) return true;
  while (decl && ts.isBindingElement(decl)) decl = decl.parent.parent;
  if (!decl) return false;
  if (ts.isParameter(decl)) return isUntypedParameter(decl, program, seen);
  if (!ts.isVariableDeclaration(decl) || decl.type) return false;
  const loop = decl.parent.parent;
  const from = decl.initializer ?? (ts.isForOfStatement(loop) ? loop.expression : undefined);
  return from !== undefined && isUntypedUntilExpanded(from, program, seen);
}

/** Does calling `callee` (a function, or a name of one) return such a value? */
function returnsUntyped(callee: ts.Expression, program: ts.Program, seen: Set<ts.Node>): boolean {
  let fn: ts.Node | undefined = callee;
  if (ts.isIdentifier(callee)) {
    fn = declarationNamedBy(callee, program.getTypeChecker());
    if (fn && ts.isVariableDeclaration(fn)) fn = fn.type ? undefined : fn.initializer;
  }
  if (!fn) return false;
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn) && !ts.isFunctionDeclaration(fn)) {
    return false;
  }
  if (fn.type || !fn.body || seen.has(fn)) return false;
  seen.add(fn);
  if (!ts.isBlock(fn.body)) return isUntypedUntilExpanded(fn.body, program, seen);
  const returned = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
    if (ts.isReturnStatement(node)) {
      return (
        node.expression !== undefined && isUntypedUntilExpanded(node.expression, program, seen)
      );
    }
    return ts.forEachChild(node, returned) === true;
  };
  return returned(fn.body);
}

/**
 * Is `param` an unannotated parameter of a callback passed to a function that
 * is `any` until expanded (`all.then(({ a }) => …)`)? The expansion gives it
 * its type.
 */
function isUntypedParameter(
  param: ts.ParameterDeclaration,
  program: ts.Program,
  seen: Set<ts.Node> = new Set()
): boolean {
  const fn = param.parent;
  if (param.type || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return false;
  let arg: ts.Node = fn;
  while (
    ts.isParenthesizedExpression(arg.parent) ||
    ts.isObjectLiteralExpression(arg.parent) ||
    ts.isPropertyAssignment(arg.parent) ||
    ts.isArrayLiteralExpression(arg.parent)
  ) {
    arg = arg.parent;
  }
  const call = arg.parent;
  return (
    ts.isCallExpression(call) &&
    call.arguments.includes(arg as ts.Expression) &&
    isUntypedUntilExpanded(call.expression, program, seen)
  );
}

/**
 * Create the ComprehensionBlock diagnostic suppression rule.
 *
 * In a file that activates do-notation (`import "@typesugar/std/syntax/do"`,
 * or a package's own marker such as `@typesugar/effect/syntax/do`), a
 * comprehension (`seq:`/`par:` on a block, with the
 * `yield:`/`pure:`/`return:` statement after it) is expanded into a
 * flatMap/map chain, so the checker's view of the unexpanded syntax has
 * errors the expansion removes:
 *
 * - TS1212/TS1213/TS1214 (`let` and `yield` are reserved words in strict
 *   code) and TS7028 (unused label) on the comprehension's labels, its
 *   continuation's, and a `par:` group's inside a `seq:`.
 * - "Cannot find name" (UNRESOLVED_NAME_CODES) for a name a step binds (`user
 *   << e`, `label = e`), at the step itself, in a later step of a sequential
 *   comprehension, or in the continuation: where the expansion declares it.
 *   A name used before the step that binds it, by another step of the same
 *   `par:` group, or outside the comprehension is still reported.
 * - TS2362/TS2363/TS2365 on a bind's `<<` (its operands aren't numbers), and
 *   TS2869 on a `<< e ?? fallback` bind (to TypeScript `<<` is never nullish).
 * - TS2322/TS2588/... on a map step's `name = e` when `name` also names an
 *   outer constant or a value of another type (the step declares a new one).
 * - When a bound name also names an outer declaration (a DOM global such as
 *   `name` or `top`, an outer variable), TypeScript checks its uses as that
 *   declaration: the errors that come from its type there
 *   (SHADOWED_NAME_CODES), on the name or a member/call chain starting at it.
 * - "Cannot find name" on the expression-position preprocessor's `__labelvalue_N` tag in
 *   the statement right after the comprehension (isComprehensionValueTag).
 * - TS7006/TS7019/TS7031 (implicit `any`) on a parameter of a callback passed
 *   to something made from a comprehension's value or from a bound name
 *   (`all.then(({ a }) => …)`), in any file: the value has no type before
 *   expansion, so the parameter has none either (isUntypedParameter). The
 *   expansion is checked there instead (strict-check.ts blindSpotRegions). The
 *   same goes for a name that an arm of a `match` binds, in either form
 *   (`.case({ rows }).then(rows.map((row) => …))`), and for such a match's value.
 *
 * Nothing else is hidden, so an error in a step's own expression is still
 * reported (`fetchUsr(id)`, `fetchAge(42)` against a `string` parameter).
 * Before expansion a bound name has no type, though: an expression that
 * USES one (`fetchAge(user.nme)`) is not type-checked until it is expanded
 * — in the IDE, which checks the expansion, or with `typesugar check
 * --strict`.
 *
 * Needs the program in the evaluation context (for the activation check);
 * without it nothing is suppressed.
 */
export function createComprehensionBlockRule(): DiagnosticSuppressionRule {
  return {
    name: "ComprehensionBlock",
    errorCodes: [
      ...new Set([
        ...LABEL_CODES,
        ...UNRESOLVED_NAME_CODES,
        ...SHADOWED_NAME_CODES,
        ...BIND_OPERATOR_CODES,
        BIND_FALLBACK_CODE,
        ...MAP_ASSIGNMENT_CODES,
        ...IMPLICIT_ANY_PARAMETER_CODES,
      ]),
    ],

    shouldSuppress(diagnostic, _checker, sourceFile, context): boolean {
      if (diagnostic.start === undefined || !context?.program) return false;
      if (IMPLICIT_ANY_PARAMETER_CODES.includes(diagnostic.code)) {
        // Before the label check: the value may come from another file.
        let n: ts.Node | undefined = findNodeAtPosition(
          sourceFile,
          diagnostic.start,
          diagnostic.length ?? 1
        );
        while (n && !ts.isParameter(n) && !ts.isStatement(n)) n = n.parent;
        return (
          !!n && !isSyntheticNode(n) && ts.isParameter(n) && isUntypedParameter(n, context.program)
        );
      }
      const act = comprehensionActivation(context.program, sourceFile);
      if (act.seqLabels.size === 0 && act.parLabels.size === 0) return false;
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length ?? 1);
      if (!node || isSyntheticNode(node)) return false;
      const code = diagnostic.code;

      if (LABEL_CODES.includes(code)) {
        const labeled = node.parent;
        return (
          ts.isIdentifier(node) &&
          labeled !== undefined &&
          ts.isLabeledStatement(labeled) &&
          labeled.label === node &&
          (comprehensionKindOf(labeled, sourceFile, act) !== undefined ||
            comprehensionOfContinuation(labeled, sourceFile, act) !== undefined ||
            isParGroupInComprehension(labeled, sourceFile, act))
        );
      }

      if (BIND_OPERATOR_CODES.includes(code) || code === BIND_FALLBACK_CODE) {
        const bin = code === 2365 || code === BIND_FALLBACK_CODE ? node : node.parent;
        if (bin && ts.isBinaryExpression(bin) && ts.isIdentifier(bin.left)) {
          const at = code === 2362 ? bin.left : code === 2363 ? bin.right : bin;
          const fallbackOk =
            code !== BIND_FALLBACK_CODE ||
            (ts.isBinaryExpression(bin.parent) &&
              bin.parent.left === bin &&
              bin.parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken);
          if (
            at === node &&
            fallbackOk &&
            comprehensionStepOfName(bin.left, sourceFile, act)?.bind === bin
          ) {
            return true;
          }
        }
        if (code === BIND_FALLBACK_CODE) return false;
      }

      if (MAP_ASSIGNMENT_CODES.includes(code) && ts.isIdentifier(node)) {
        if (comprehensionStepOfName(node, sourceFile, act)?.map !== undefined) return true;
      }

      if (!UNRESOLVED_NAME_CODES.includes(code) && !SHADOWED_NAME_CODES.includes(code)) {
        return false;
      }
      // The name a step binds, at that step or where the expansion has it
      // in scope. "Cannot find name" is about the identifier itself; the
      // shadowing errors may be about a chain starting at it.
      const subject = UNRESOLVED_NAME_CODES.includes(code)
        ? ts.isIdentifier(node)
          ? node
          : undefined
        : diagnosticSubject(node);
      if (!subject) return false;
      if (comprehensionStepOfName(subject, sourceFile, act)) return true;
      if (UNRESOLVED_NAME_CODES.includes(code) && isComprehensionValueTag(subject, sourceFile, act))
        return true;
      return comprehensionNamesInScopeAt(subject, sourceFile, act)?.has(subject.text) ?? false;
    },
  };
}

// ===========================================================================
// Rule 6: OperatorOverload — suppress TS2365 for @op operator overloading
// ===========================================================================

/** TypeScript's "This comparison appears to be unintentional because the types '{0}' and '{1}' have no overlap." */
const NO_OVERLAP = 2367;

/**
 * The operator-chain typing's hooks for the diagnostic filter: the opt-out
 * scopes from this file's own scan (as the rewrite's `isOperatorRewriteOptedOut`
 * reads them from the transform's), and checker failures reported once.
 */
function filterChainHooks(
  sourceFile: ts.SourceFile,
  tracker: ResolutionScopeTracker,
  rule: string
): OperatorChainHooks {
  return {
    optedOut: (node) =>
      isInOptedOutScope(sourceFile, node, tracker, "operators") ||
      isInOptedOutScope(sourceFile, node, tracker, "extensions"),
    warn: (_node, message) => reportCheckerFailure(rule, message),
  };
}

/**
 * Which operators of `sourceFile` typesugar rewrites, going by the types that `program` has. Undefined
 * if the file activates none.
 */
export function operatorRewritesIn(
  program: ts.Program,
  sourceFile: ts.SourceFile
): ((operation: ts.BinaryExpression) => boolean) | undefined {
  const { activated, tracker } = operatorActivation(program, sourceFile);
  if (activated.size === 0) return undefined;
  const typeChecker = program.getTypeChecker();
  const ctx = { typeChecker, program, sourceFile } as unknown as MacroContext;
  const hooks = filterChainHooks(sourceFile, tracker, "OperatorOverload");
  return (operation) => operatorRewriteResult(ctx, operation, activated, hooks) !== undefined;
}

/**
 * The binary expression whose LEFT (TS2362) or RIGHT (TS2363) operand is
 * exactly the diagnostic's span: TypeScript reports those at the operand.
 * By position, from the innermost node there up, so `a * b - c`'s TS2362 at
 * `a` is the inner `*`, not the outer `-`.
 */
function binaryOfOperandDiagnostic(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  start: number,
  length: number,
  side: "left" | "right"
): ts.BinaryExpression | undefined {
  for (let cur: ts.Node | undefined = node; cur; cur = cur.parent) {
    if (ts.isBinaryExpression(cur)) {
      const operand = side === "left" ? cur.left : cur.right;
      if (operand.getStart(sourceFile) === start && operand.end === start + length) return cur;
    }
    if (ts.isStatement(cur) || ts.isSourceFile(cur)) break;
  }
  return undefined;
}

/**
 * Create the OperatorOverload diagnostic suppression rule.
 *
 * Suppresses TS2365 ("Operator 'X' cannot be applied to types 'A' and 'B'")
 * only when the transformer's operator rewrite (`tryRewriteTypeclassOperator`)
 * will replace that expression: the file activates (imports or defines) a
 * typeclass mapping the operator via `@op`, the LEFT operand is a
 * non-primitive type, and an instance of that typeclass for the left
 * operand's type is in scope (or the type `@derive`s it). Deep-review
 * macros-other #10: it used to suppress every TS2365 with any object operand
 * (`money + 1`, `[1, 2] + 3`).
 *
 * The operator index needs the `ts.Program`, which the caller must pass in
 * the evaluation context (`filterDiagnostics(..., { program })`); without it
 * nothing is suppressed.
 */
export function createOperatorOverloadRule(): DiagnosticSuppressionRule {
  return {
    name: "OperatorOverload",
    // 2365: `+`, comparisons ("Operator 'X' cannot be applied to types");
    // 2362/2363: the arithmetic operators' left/right operand ("must be of
    // type 'any', 'number', 'bigint' or an enum type"), reported at the
    // operand -- suppressed exactly when the operator is rewritten
    // (operatorRewriteResult, the rewrite's own decision).
    // 2367: `card === cash`, two variants of a union, of which the union's
    // instance can say whether they are equal.
    errorCodes: [2365, 2362, 2363, NO_OVERLAP],

    shouldSuppress(
      diagnostic: ts.Diagnostic,
      checker: ts.TypeChecker,
      sourceFile: ts.SourceFile,
      context?: DiagnosticSuppressionContext
    ): boolean {
      const program = context?.program;
      if (!program) return false;
      if (diagnostic.start === undefined || diagnostic.length === undefined) {
        return false;
      }

      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length);
      if (!node) return false;

      if (diagnostic.code === 2362 || diagnostic.code === 2363) {
        const operandOf = binaryOfOperandDiagnostic(
          node,
          sourceFile,
          diagnostic.start,
          diagnostic.length,
          diagnostic.code === 2362 ? "left" : "right"
        );
        if (!operandOf) return false;
        const { activated, tracker } = operatorActivation(program, sourceFile);
        const ctx = { typeChecker: checker, program, sourceFile } as unknown as MacroContext;
        return (
          operatorRewriteResult(
            ctx,
            operandOf,
            activated,
            filterChainHooks(sourceFile, tracker, "OperatorOverload")
          ) !== undefined
        );
      }

      let binary: ts.BinaryExpression | undefined;
      for (let cur: ts.Node | undefined = node, i = 0; cur && i < 5; cur = cur.parent, i++) {
        if (ts.isBinaryExpression(cur)) {
          binary = cur;
          break;
        }
      }
      if (!binary || isSyntheticNode(binary)) return false;

      const op = getOperatorString(binary.operatorToken.kind);
      if (!op) return false;

      const activated = activatedOperatorTypeclasses(program, sourceFile);
      if (activated.size === 0) return false;
      const candidates = getOperatorCandidates(program, activated, op);
      if (candidates.length === 0) return false;

      // The rewrite's own decision (operatorRewriteResult): operands typed as
      // rewritten (a chain `a * 2 + b`, or a const bound to one, `const p =
      // a * b; p + a`, which TypeScript types number), a non-primitive left
      // type by its flags, one instance from scope, the operands' declared
      // types for a narrowed operand, and a right operand that fits.
      const { tracker } = operatorActivation(program, sourceFile);
      const ctx = { typeChecker: checker, program, sourceFile } as unknown as MacroContext;
      if (
        operatorRewriteResult(
          ctx,
          binary,
          activated,
          filterChainHooks(sourceFile, tracker, "OperatorOverload")
        ) !== undefined
      ) {
        return true;
      }
      if (diagnostic.code === NO_OVERLAP) return false;

      // Not rewritten, but the left operand's type DECLARES `@derive(TC)` for
      // a candidate: the rewrite reports TS9001 at the operator instead
      // (reportDerivedWithoutInstance), which replaces this error.
      try {
        const leftType = checker.getTypeAtLocation(binary.left);
        const rightType = checker.getTypeAtLocation(binary.right);
        const nullish = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
        if ((leftType.flags & nullish) !== 0 || (rightType.flags & nullish) !== 0) return false;
        // Primitive by the type's flags, not its printed name (CLAUDE.md).
        if (isPrimitiveByFlags(leftType) || !(leftType.flags & ts.TypeFlags.Object)) return false;
        // The derived typeclasses by declaration (PEP-060 item 13).
        const declared = new TypeclassRefSet();
        const symbol = leftType.getSymbol() ?? leftType.aliasSymbol;
        for (const decl of symbol?.getDeclarations() ?? []) {
          for (const d of derivedTypeclassesAt(checker, decl, program)) declared.add(d.typeclass);
        }
        return candidates.some((c) => declared.has(c.typeclass));
      } catch (e) {
        reportCheckerFailure("OperatorOverload", e);
        return false;
      }
    },

    // TypeScript types the operator expression as number (an error for `+`),
    // so once its operand errors are gone nothing reports a rewritten value
    // used as a number: `(a * b).toFixed(2)`, `const n: number = a * b`
    // (review 6). Reported here, as the expanded code's error.
    replacementDiagnostics(diagnostic, checker, sourceFile, context) {
      const program = context?.program;
      if (!program || diagnostic.start === undefined || diagnostic.length === undefined) {
        return [];
      }
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length);
      if (!node) return [];
      let binary: ts.BinaryExpression | undefined;
      if (diagnostic.code === 2362 || diagnostic.code === 2363) {
        binary = binaryOfOperandDiagnostic(
          node,
          sourceFile,
          diagnostic.start,
          diagnostic.length,
          diagnostic.code === 2362 ? "left" : "right"
        );
      } else {
        for (let cur: ts.Node | undefined = node, i = 0; cur && i < 5; cur = cur.parent, i++) {
          if (ts.isBinaryExpression(cur)) {
            binary = cur;
            break;
          }
        }
      }
      if (!binary || isSyntheticNode(binary)) return [];
      const misuse = rewrittenValueMisuse(program, checker, sourceFile, binary, "OperatorOverload");
      return misuse ? [misuse] : [];
    },
  };
}

// ===========================================================================
// RewrittenOperatorResult — TS2322/TS2345 on the value of a rewritten operator
// ===========================================================================

/**
 * Create the RewrittenOperatorResult diagnostic suppression rule.
 *
 * TypeScript types `a * b` on two objects as `number` (an arithmetic
 * operator's result, whatever the operands), so the value of a rewritten
 * operator that returns the instance type (`numericRational.mul(a, b)`, a
 * `Rational`) fails where a `Rational` is expected:
 * `rationalToString(a * b)` (TS2345), and `const p: Rational = a * b`, `return
 * a * b`, `{ total: a * b }`, `(x) => x * x` or anywhere else a value goes
 * (TS2322, valueAssignedAt). Suppressed only when the value is such an operator
 * expression -- or a conditional with one as a branch, or a same-file `const` with no annotation bound to one
 * (`const product = a * b; rationalToString(product)`), whose type is its
 * initializer's -- the operator is rewritten (operatorRewriteResult, the
 * rewrite's own decision), and its rewritten type is assignable to the
 * target.
 *
 * In a literal, an arrow body or an argument, TypeScript reports the first
 * part that doesn't fit and stops, so a missing field or a wrong later
 * argument goes unsaid once this error is dropped: `typesugar check`/`build`
 * check those places in the expansion (strict-check.ts BLIND_SPOT_RULES). The
 * editor doesn't.
 *
 * tsc reports only the FIRST failing argument of a call, so suppressing the
 * TS2345 on `g(a * b, 5)`'s `a * b` would hide `5`'s error: the later
 * arguments are re-checked (`replacementDiagnostics`), each typed as
 * rewritten when it is a rewritten operator, and the first that doesn't fit
 * its parameter is reported as tsc would report it on the expanded code.
 *
 * The opposite direction -- a rewritten value where a `number` is expected
 * (`const n: number = a * b`, `(a * b).toFixed(2)`), which TypeScript accepts
 * -- is reported by the OperatorOverload rule, in place of the operand errors
 * it suppresses (see `rewrittenValueMisuse`). Other uses of an unannotated
 * const bound to a rewritten operator (`product.num`) are still typed
 * `number` by TypeScript and are not covered: annotate the const (`const
 * product: Rational = a * b`) to give them the right type.
 */
export function createRewrittenOperatorResultRule(): DiagnosticSuppressionRule {
  return {
    name: "RewrittenOperatorResult",
    errorCodes: [2322, 2345],

    shouldSuppress(
      diagnostic: ts.Diagnostic,
      checker: ts.TypeChecker,
      sourceFile: ts.SourceFile,
      context?: DiagnosticSuppressionContext
    ): boolean {
      const program = context?.program;
      if (!program || diagnostic.start === undefined || diagnostic.length === undefined) {
        return false;
      }
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length);
      if (!node) return false;
      const value = diagnostic.code === 2322 ? valueAssignedAt(node) : argumentContaining(node);
      if (!value) return false;
      const { activated, tracker } = operatorActivation(program, sourceFile);
      if (activated.size === 0) return false;
      const ctx = { typeChecker: checker, program, sourceFile } as unknown as MacroContext;
      const hooks = filterChainHooks(sourceFile, tracker, "RewrittenOperatorResult");
      try {
        if (diagnostic.code === 2322) {
          const target = checker.getContextualType(value);
          return !!target && fitsAsRewritten(ctx, value, target, activated, hooks) === "rewritten";
        }
        // The parameter's type here (for a rest parameter, its element's);
        // for a generic one, as TypeScript inferred it.
        const contextual = checker.getContextualType(value);
        const target =
          contextual && !containsTypeParameter(contextual)
            ? contextual
            : extractAssignmentTypes(node, checker)?.targetType;
        return !!target && fitsAsRewritten(ctx, value, target, activated, hooks) === "rewritten";
      } catch (e) {
        reportCheckerFailure("RewrittenOperatorResult", e);
        return false;
      }
    },

    replacementDiagnostics(diagnostic, checker, sourceFile, context) {
      const program = context?.program;
      if (
        diagnostic.code !== 2345 ||
        !program ||
        diagnostic.start === undefined ||
        diagnostic.length === undefined
      ) {
        return [];
      }
      const node = findNodeAtPosition(sourceFile, diagnostic.start, diagnostic.length);
      const value = node && argumentContaining(node);
      const call = value?.parent;
      if (!value || !call || !(ts.isCallExpression(call) || ts.isNewExpression(call))) return [];
      const args = call.arguments ?? ts.factory.createNodeArray<ts.Expression>();
      const { activated, tracker } = operatorActivation(program, sourceFile);
      const ctx = { typeChecker: checker, program, sourceFile } as unknown as MacroContext;
      const hooks = filterChainHooks(sourceFile, tracker, "RewrittenOperatorResult");
      // Throws propagate: the framework then keeps the original diagnostic.
      // An overloaded callee: the parameter types below are the overload
      // TypeScript chose for the `number` it sees; when some overload takes
      // every argument as rewritten, there is no error (review 7).
      const typeOfArg = (arg: ts.Expression) =>
        rewrittenOperandType(ctx, arg, activated, hooks) ?? judgedArgumentType(checker, arg);
      if (anyOverloadAccepts(checker, call, typeOfArg) === true) return [];
      for (const arg of args.slice(args.indexOf(value) + 1)) {
        // A spread no longer lines arguments up with parameters; tsc's own
        // checks of what follows are unaffected by the suppression anyway.
        if (ts.isSpreadElement(arg)) break;
        if (isSyntheticNode(arg)) continue;
        const target = checker.getContextualType(arg);
        if (!target || containsTypeParameter(target)) continue;
        if (!fitsAsRewritten(ctx, arg, target, activated, hooks)) {
          // `{ amount: a * b }`, `() => a * b`: as written, TypeScript has a
          // `number` inside it. Judged in the expansion (see above).
          if (isLiteralOrFunction(arg) && containsRewritten(ctx, arg, activated, hooks)) continue;
          const actual =
            rewrittenOperandType(ctx, arg, activated, hooks) ?? checker.getTypeAtLocation(arg);
          return [
            expandedCodeError(
              sourceFile,
              arg,
              2345,
              `Argument of type '${checker.typeToString(actual)}' is not assignable to ` +
                `parameter of type '${checker.typeToString(target)}'.`
            ),
          ];
        }
      }
      return [];
    },
  };
}

const RELATIONAL_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);

/**
 * Operators TypeScript rejects an object operand of (TS2362/TS2363/TS2365):
 * arithmetic, bitwise, relational. Not equality, `in`, `instanceof`.
 */
const OPERAND_MUST_BE_PRIMITIVE: ReadonlySet<ts.SyntaxKind> = new Set(
  [...PRIMITIVE_RESULT_OPERATORS].filter(
    (k) =>
      k !== ts.SyntaxKind.EqualsEqualsToken &&
      k !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
      k !== ts.SyntaxKind.ExclamationEqualsToken &&
      k !== ts.SyntaxKind.ExclamationEqualsEqualsToken &&
      k !== ts.SyntaxKind.InKeyword &&
      k !== ts.SyntaxKind.InstanceOfKeyword
  )
);

/**
 * An argument's type for judging it against a parameter: the checker's,
 * except where that type came from the parameter itself (a function or
 * object literal, contextually typed by the overload TypeScript chose):
 * undefined, "not judged" -- taken to fit.
 */
function judgedArgumentType(checker: ts.TypeChecker, arg: ts.Expression): ts.Type | undefined {
  let e = arg;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e) || ts.isObjectLiteralExpression(e)) {
    return undefined;
  }
  if (isSyntheticNode(e)) return undefined;
  return checker.getTypeAtLocation(e);
}

/** The call or construct signatures of `call`'s callee, in declaration order. */
function calleeSignatures(
  checker: ts.TypeChecker,
  call: ts.CallExpression | ts.NewExpression
): readonly ts.Signature[] {
  if (isSyntheticNode(call.expression)) return [];
  const type = checker.getTypeAtLocation(call.expression);
  return checker.getSignaturesOfType(
    type,
    ts.isNewExpression(call) ? ts.SignatureKind.Construct : ts.SignatureKind.Call
  );
}

/**
 * Does `sig` take arguments of `argTypes` (an undefined entry is not judged)?
 * Undefined when it can't be told without inference (a generic signature, a
 * rest parameter that isn't an array).
 */
function signatureAccepts(
  checker: ts.TypeChecker,
  sig: ts.Signature,
  argTypes: readonly (ts.Type | undefined)[]
): boolean | undefined {
  if (sig.typeParameters?.length) return undefined;
  const params = sig.getParameters();
  const paramDecl = (p: ts.Symbol) => {
    const d = p.valueDeclaration;
    return d && ts.isParameter(d) ? d : undefined;
  };
  const last = params.length > 0 ? paramDecl(params[params.length - 1]) : undefined;
  const hasRest = !!last?.dotDotDotToken;
  const fixed = hasRest ? params.length - 1 : params.length;
  let min = 0;
  while (min < fixed) {
    const d = paramDecl(params[min]);
    if (!d || d.questionToken || d.initializer) break;
    min++;
  }
  if (argTypes.length < min || (!hasRest && argTypes.length > fixed)) return false;
  for (let i = 0; i < argTypes.length; i++) {
    const actual = argTypes[i];
    if (!actual) continue;
    let param: ts.Type | undefined;
    if (i < fixed) {
      param = checker.getTypeOfSymbol(params[i]);
    } else {
      param = checker.getIndexTypeOfType(
        checker.getTypeOfSymbol(params[params.length - 1]),
        ts.IndexKind.Number
      );
    }
    if (!param || containsTypeParameter(param)) return undefined;
    if (!checker.isTypeAssignableTo(actual, param)) return false;
  }
  return true;
}

/** Each argument's type per `typeOf`, or undefined when an argument is spread (arguments no longer line up). */
function argumentTypes(
  call: ts.CallExpression | ts.NewExpression,
  typeOf: (arg: ts.Expression) => ts.Type | undefined
): (ts.Type | undefined)[] | undefined {
  const args = call.arguments ?? [];
  if (args.some((a) => ts.isSpreadElement(a))) return undefined;
  return args.map(typeOf);
}

/**
 * For a callee with more than one signature (overloads): does some signature
 * take every argument, typed by `typeOf` (a rewritten operator as rewritten)?
 * True also when one can't be judged (never invent an error). Undefined for
 * a callee with one signature or none, where the contextual type is the
 * parameter's.
 */
function anyOverloadAccepts(
  checker: ts.TypeChecker,
  call: ts.CallExpression | ts.NewExpression,
  typeOf: (arg: ts.Expression) => ts.Type | undefined
): boolean | undefined {
  const sigs = calleeSignatures(checker, call);
  if (sigs.length < 2) return undefined;
  const types = argumentTypes(call, typeOf);
  if (!types) return true;
  return sigs.some((sig) => signatureAccepts(checker, sig, types) !== false);
}

/**
 * `value` (parentheses aside) is a call to an overloaded callee with a
 * rewritten operator among its arguments: the return type of the overload
 * the expanded code resolves to (the first, in declaration order, that takes
 * the arguments as rewritten). Undefined when no argument is rewritten, the
 * callee isn't overloaded, or the choice can't be told.
 */
function overloadReturnTypeWithRewrittenArguments(
  ctx: MacroContext,
  value: ts.Expression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | undefined {
  let call = value;
  while (ts.isParenthesizedExpression(call)) call = call.expression;
  if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) return undefined;
  const checker = ctx.typeChecker;
  const sigs = calleeSignatures(checker, call);
  if (sigs.length < 2) return undefined;
  let rewrittenAny = false;
  const types = argumentTypes(call, (arg) => {
    const t = rewrittenOperandType(ctx, arg, activated, hooks);
    if (t) rewrittenAny = true;
    return t ?? judgedArgumentType(checker, arg);
  });
  if (!types || !rewrittenAny) return undefined;
  for (const sig of sigs) {
    const accepts = signatureAccepts(checker, sig, types);
    if (accepts === undefined) return undefined;
    if (accepts) return checker.getReturnTypeOfSignature(sig);
  }
  return undefined;
}

/** `t` is, or contains at its top level, a type parameter or other not-yet-instantiated type. */
function containsTypeParameter(t: ts.Type): boolean {
  if (t.flags & ts.TypeFlags.Instantiable) return true;
  return t.isUnionOrIntersection() && t.types.some((m) => containsTypeParameter(m));
}

/** An error at `node`, reported the way tsc would report it on the expanded code. */
function expandedCodeError(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  code: number,
  message: string,
  note?: string
): ts.Diagnostic {
  const start = node.getStart(sourceFile);
  return {
    file: sourceFile,
    start,
    length: node.getEnd() - start,
    code,
    category: ts.DiagnosticCategory.Error,
    messageText: note
      ? {
          messageText: message,
          category: ts.DiagnosticCategory.Error,
          code,
          next: [{ messageText: note, category: ts.DiagnosticCategory.Message, code: 0 }],
        }
      : message,
  };
}

/**
 * The error a rewritten operator's value has where TypeScript, typing it as
 * `number`, sees none (review 6): `binary` is rewritten to a method returning
 * the instance type `R` (operatorRewriteResult, the rewrite's own decision),
 * and its value (parentheses aside)
 *
 * - has a property read that `R` lacks (`(a * b).toFixed(2)`): TS2339;
 * - is the operand of an operator that is not itself rewritten (`a * b > 0`),
 *   which then applies to an `R`: TS2365;
 * - flows into a position whose contextual type accepts the `number`
 *   TypeScript sees but not `R` (`const n: number = a * b`, a `number`
 *   parameter, a `number` return): TS2322, or TS2345 for an argument.
 *
 * Contextual types that still contain type parameters are skipped (inference
 * would follow the rewritten type). Undefined when none applies.
 */
function rewrittenValueMisuse(
  program: ts.Program,
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  binary: ts.BinaryExpression,
  rule: string
): ts.Diagnostic | undefined {
  const { activated, tracker } = operatorActivation(program, sourceFile);
  if (activated.size === 0) return undefined;
  const ctx = { typeChecker: checker, program, sourceFile } as unknown as MacroContext;
  const hooks = filterChainHooks(sourceFile, tracker, rule);
  const result = operatorRewriteResult(ctx, binary, activated, hooks);
  if (!result || result === true) return undefined;
  const R = result;
  const op = binary.operatorToken.getText(sourceFile);
  const note =
    `'${op}' here is rewritten by typesugar to a typeclass method that returns ` +
    `'${checker.typeToString(R)}', not a number.`;

  let outer: ts.Expression = binary;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;

  if (ts.isPropertyAccessExpression(parent) && parent.expression === outer) {
    const name = parent.name.text;
    if (!checker.getPropertyOfType(R, name)) {
      return expandedCodeError(
        sourceFile,
        parent.name,
        2339,
        `Property '${name}' does not exist on type '${checker.typeToString(R)}'.`,
        note
      );
    }
    return undefined;
  }
  if (
    ts.isElementAccessExpression(parent) &&
    parent.expression === outer &&
    ts.isStringLiteralLike(parent.argumentExpression)
  ) {
    const name = parent.argumentExpression.text;
    if (!checker.getPropertyOfType(R, name)) {
      return expandedCodeError(
        sourceFile,
        parent.argumentExpression,
        2339,
        `Property '${name}' does not exist on type '${checker.typeToString(R)}'.`,
        note
      );
    }
    return undefined;
  }
  if (ts.isBinaryExpression(parent) && OPERAND_MUST_BE_PRIMITIVE.has(parent.operatorToken.kind)) {
    // The enclosing operator is a chain step: the rewrite decides it.
    if (operatorRewriteResult(ctx, parent, activated, hooks) !== undefined) return undefined;
    const isLeft = parent.left === outer;
    const kind = parent.operatorToken.kind;
    if (kind === ts.SyntaxKind.PlusToken || RELATIONAL_OPERATORS.has(kind)) {
      const other = checker.getBaseTypeOfLiteralType(
        checker.getTypeAtLocation(isLeft ? parent.right : parent.left)
      );
      const [l, r] = isLeft ? [R, other] : [other, R];
      return expandedCodeError(
        sourceFile,
        parent,
        2365,
        `Operator '${parent.operatorToken.getText(sourceFile)}' cannot be applied to types ` +
          `'${checker.typeToString(l)}' and '${checker.typeToString(r)}'.`,
        note
      );
    }
    return expandedCodeError(
      sourceFile,
      outer,
      isLeft ? 2362 : 2363,
      `The ${isLeft ? "left" : "right"}-hand side of an arithmetic operation must be of type ` +
        `'any', 'number', 'bigint' or an enum type.`,
      note
    );
  }

  const target = checker.getContextualType(outer);
  if (!target || containsTypeParameter(target)) return undefined;
  // Only where TypeScript itself reports nothing: the number it sees fits.
  if (!checker.isTypeAssignableTo(checker.getTypeAtLocation(outer), target)) return undefined;
  if (checker.isTypeAssignableTo(R, target)) return undefined;
  const isArgument =
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    (parent.arguments?.includes(outer) ?? false);
  if (isArgument) {
    // With overloads, `target` is the parameter of the overload TypeScript
    // chose for the `number` it sees: another may take `R` (review 7,
    // `f(x: number): string; f(x: Rational): Rational` and `f(a * b)`).
    const typeOfArg = (arg: ts.Expression) =>
      arg === outer
        ? R
        : (rewrittenOperandType(ctx, arg, activated, hooks) ?? judgedArgumentType(checker, arg));
    const verdict = anyOverloadAccepts(
      checker,
      parent as ts.CallExpression | ts.NewExpression,
      typeOfArg
    );
    if (verdict === true) return undefined;
    if (verdict === false) {
      return expandedCodeError(sourceFile, outer, 2769, `No overload matches this call.`, note);
    }
  }
  return isArgument
    ? expandedCodeError(
        sourceFile,
        outer,
        2345,
        `Argument of type '${checker.typeToString(R)}' is not assignable to parameter of ` +
          `type '${checker.typeToString(target)}'.`,
        note
      )
    : expandedCodeError(
        sourceFile,
        // On a field's name, where TypeScript reports it on the expanded code.
        ts.isPropertyAssignment(parent) ? parent.name : outer,
        2322,
        `Type '${checker.typeToString(R)}' is not assignable to type '${checker.typeToString(target)}'.`,
        note
      );
}

/** The call argument that a TS2345 at `node` is about. */
function argumentContaining(node: ts.Node): ts.Expression | undefined {
  for (let cur: ts.Node | undefined = node, i = 0; cur && i < 10; cur = cur.parent, i++) {
    const parent: ts.Node | undefined = cur.parent;
    if (
      parent &&
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.includes(cur as ts.Expression)
    ) {
      return cur as ts.Expression;
    }
  }
  return undefined;
}

/**
 * The expression whose value a TS2322 at `node` is about. TypeScript reports
 * it on what receives the value (a variable's or a field's name, an
 * assignment's left side, a `return`) or, for an array element, an arrow
 * function's body, a `yield` and a branch of a returned conditional, on the
 * value itself. The nearest receiver decides: in `const o: T = { p: a * b }`
 * the error on `p` is about `a * b`, not about the object.
 */
function valueAssignedAt(node: ts.Node): ts.Expression | undefined {
  let cur = node;
  // From the value itself, out to where it goes.
  while (
    ts.isParenthesizedExpression(cur.parent) ||
    (ts.isConditionalExpression(cur.parent) && cur.parent.condition !== cur)
  ) {
    cur = cur.parent;
  }
  // On the whole of these, not on a part.
  if (ts.isReturnStatement(cur)) return cur.expression;
  if (ts.isParameter(cur)) return cur.initializer;
  if (ts.isJsxExpression(cur)) return cur.expression;
  const to = cur.parent;
  if (!to) return undefined;
  if (
    ts.isVariableDeclaration(to) ||
    ts.isPropertyAssignment(to) ||
    ts.isPropertyDeclaration(to) ||
    ts.isParameter(to)
  ) {
    return to.name === cur || to.initializer === cur ? to.initializer : undefined;
  }
  if (ts.isShorthandPropertyAssignment(to)) return to.name;
  if (ts.isBindingElement(to)) return to.name === cur ? to.initializer : undefined;
  if (ts.isJsxAttribute(to)) {
    const given = to.initializer;
    return to.name === cur && given && ts.isJsxExpression(given) ? given.expression : undefined;
  }
  if (ts.isJsxExpression(to)) return to.expression;
  if (ts.isBinaryExpression(to) && to.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return to.right;
  }
  if (ts.isReturnStatement(to) || ts.isYieldExpression(to)) return to.expression;
  if (ts.isArrayLiteralExpression(to)) return cur as ts.Expression;
  // Not the arrow that wraps a label's value: its body isn't the user's.
  if (ts.isArrowFunction(to) && to.body === cur && !isLabelValueWrapper(to)) {
    return cur as ts.Expression;
  }
  return undefined;
}

/** An object or array literal, or a function expression: typed from the parts in it. */
function isLiteralOrFunction(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return (
    ts.isObjectLiteralExpression(e) ||
    ts.isArrayLiteralExpression(e) ||
    ts.isArrowFunction(e) ||
    ts.isFunctionExpression(e)
  );
}

/** Is there an operator in `node` that the transform rewrites? */
function containsRewritten(
  ctx: MacroContext,
  node: ts.Node,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): boolean {
  if (
    ts.isBinaryExpression(node) &&
    operatorRewriteResult(ctx, node, activated, hooks) !== undefined
  ) {
    return true;
  }
  return !!ts.forEachChild(node, (n) => containsRewritten(ctx, n, activated, hooks) || undefined);
}

/**
 * Does `value`, typed as the expanded code has it, fit `target`? "rewritten"
 * when it does and a rewritten operator gives its type (or that of a branch
 * of a conditional, or a side of `??` or `||`), so that TypeScript's own error, about the `number` it
 * sees, is wrong; "as-written" when it does without one; false when it
 * doesn't. By assignability, through the checker.
 */
function fitsAsRewritten(
  ctx: MacroContext,
  value: ts.Expression,
  target: ts.Type,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): "rewritten" | "as-written" | false {
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  if (ts.isConditionalExpression(value)) {
    const whenTrue = fitsAsRewritten(ctx, value.whenTrue, target, activated, hooks);
    const whenFalse = fitsAsRewritten(ctx, value.whenFalse, target, activated, hooks);
    if (!whenTrue || !whenFalse) return false;
    return whenTrue === "rewritten" || whenFalse === "rewritten" ? "rewritten" : "as-written";
  }
  if (
    ts.isBinaryExpression(value) &&
    (value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      value.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
    !isSyntheticNode(value.left)
  ) {
    const { typeChecker } = ctx;
    const right = fitsAsRewritten(ctx, value.right, target, activated, hooks);
    if (!right) return false;
    if (fitsAsRewritten(ctx, value.left, target, activated, hooks) === "rewritten") {
      return "rewritten";
    }
    // The left side is the value only when it isn't null or undefined.
    const left = typeChecker.getNonNullableType(typeChecker.getTypeAtLocation(value.left));
    return typeChecker.isTypeAssignableTo(left, target) && right;
  }
  const rewritten =
    rewrittenOperandType(ctx, value, activated, hooks) ??
    // `f(a * b)` with `f(x: number): string; f(x: Rational): Rational`:
    // TypeScript picked the `number` overload; the rewritten argument
    // picks another, whose return type is the call's (review 7).
    overloadReturnTypeWithRewrittenArguments(ctx, value, activated, hooks);
  if (!rewritten && isSyntheticNode(value)) return false;
  const checker = ctx.typeChecker;
  if (!checker.isTypeAssignableTo(rewritten ?? checker.getTypeAtLocation(value), target)) {
    return false;
  }
  return rewritten ? "rewritten" : "as-written";
}

/**
 * Handle TS2355 by checking if the function's return type is a registered
 * opaque type. If so, the function body may return the underlying type
 * implicitly, which the transformer will handle.
 */
function checkReturnTypeRewrite(
  node: ts.Node,
  checker: ts.TypeChecker,
  program: ts.Program
): boolean {
  const fn = findEnclosingFunctionFromNode(node);
  if (!fn?.type) return false;

  try {
    const returnType = checker.getTypeFromTypeNode(fn.type);
    if (resolveTypeRewrite(returnType, checker, program)) return true;
  } catch (e) {
    if (isDiagnosticSuppressionAuditEnabled()) {
      console.error(`[DiagnosticSuppression] checkReturnTypeRewrite: ${e}`);
    }
    return false;
  }

  return false;
}

/**
 * Find the enclosing function-like declaration from any node.
 * Similar to `findEnclosingFunction` but starts from the node itself.
 */
function findEnclosingFunctionFromNode(
  node: ts.Node
):
  | ts.FunctionDeclaration
  | ts.MethodDeclaration
  | ts.ArrowFunction
  | ts.FunctionExpression
  | undefined {
  let current: ts.Node | undefined = node;
  while (current) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isMethodDeclaration(current) ||
      (ts.isArrowFunction(current) && !isLabelValueWrapper(current)) ||
      ts.isFunctionExpression(current)
    ) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}
