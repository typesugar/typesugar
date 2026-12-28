/**
 * The types of a specialized copy (PEP-074).
 *
 * A copy is a function at the top of the module with no type parameters, so
 * each type the original names has to be written again: a type parameter as
 * the type it has at the call, and any other name only if it means the same
 * at the top of the module.
 */

import * as ts from "typescript";
import {
  canonicalSymbol,
  cloneNodeDeep,
  isJavaScript,
  isSyntheticNode,
  isTypeNodeNameableAt,
  leftmostIdentifier,
  symbolOfPrintedName,
  typeToPortableTypeNode,
  type MacroContext,
} from "@typesugar/core";
import { BindingTypes, isGenericDeclaration } from "@typesugar/macros";
import { isJavaScript } from "./transformer-utils.js";

export type CopiedFunction = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;

/** What a copy of a function writes in place of the types the function names. */
export interface CopiedTypes {
  /** By type parameter of the function: its type at the call. */
  typeArguments: ReadonlyMap<ts.Symbol, ts.TypeNode>;
  /** By parameter: the type of one that the function leaves to its context (`const f: F = (x) => …`). */
  parameters: ReadonlyMap<ts.ParameterDeclaration, { type: ts.TypeNode; optional: boolean }>;
  /** The return type at the call, when the function leaves that to its context too. */
  returnType?: ts.TypeNode;
  /** The types, as text: two calls share a copy only when it is the same. */
  key: string;
}

const TYPE_NAME = ts.SymbolFlags.Type | ts.SymbolFlags.Namespace | ts.SymbolFlags.Alias;
const VALUE_NAME = ts.SymbolFlags.Value | ts.SymbolFlags.Alias;

/**
 * The types of a copy of `fn` for `call`, without the parameters in
 * `leftOut`, or the reason why some can't be written, as the clause of a
 * message. `call` is undefined for one that a macro made: then only a
 * function that needs nothing from its call has types.
 *
 * Names are compared by symbol, never by text.
 */
export function typesOfCopy(
  ctx: MacroContext,
  fn: CopiedFunction,
  call: ts.CallExpression | undefined,
  leftOut: ReadonlySet<ts.ParameterDeclaration>
): CopiedTypes | string {
  const checker = ctx.typeChecker;
  const own = new Set(fn.typeParameters?.map((p) => checker.getSymbolAtLocation(p.name)));
  const named = new Set<ts.Symbol>();
  const unreachable = findTypeName(checker, fn, leftOut, (id, meaning) => {
    const symbol = checker.getSymbolAtLocation(id);
    if (!symbol) return false;
    if (own.has(symbol)) {
      named.add(symbol);
      return false;
    }
    const declarations = symbol.declarations ?? [];
    if (declarations.some((d) => [...leftOut].some((p) => isWithin(d, p)))) return true;
    if (declarations.length > 0 && declarations.every((d) => isDeclaredInside(d, fn))) return false;
    const there = checker.resolveName(id.text, ctx.sourceFile, meaning, false);
    return !there || canonicalSymbol(checker, there) !== canonicalSymbol(checker, symbol);
  });
  if (unreachable) {
    return `the type '${unreachable.text}' can't be named at the top of the module, where a copy goes`;
  }
  // `if (M.is(x))` makes `x` an `A` without naming it. The copy names it (`guardInCopy`).
  const guarded = new Map<ts.Symbol, ts.Node[]>();
  const addGuarded = (n: ts.Node): void => {
    const predicate = ts.isCallExpression(n) && predicateOf(checker, n);
    for (const symbol of predicate ? typeParametersOf(checker, predicate.type) : []) {
      guarded.set(symbol, [...(guarded.get(symbol) ?? []), n]);
    }
    ts.forEachChild(n, addGuarded);
  };
  if (own.size > 0 && fn.body) addGuarded(fn.body);

  const signature = call && checker.getResolvedSignature(call);
  const isOwnSignature = signature?.declaration === fn;
  const usesCall = named.size > 0 || guarded.size > 0 || !isOwnSignature;
  const hiding = usesCall && call && new BindingTypes(ctx.program).hidingNameIn(call.arguments);
  if (hiding) {
    return `a comprehension binds '${hiding.text}', and the call's types are those of the outer one`;
  }
  // The call's types are of one overload; the body was checked with the implementation's.
  if (signature && !isOwnSignature && ts.isFunctionDeclaration(fn)) {
    return "it has overloads, and a copy would have the types of only one";
  }
  if (!signature && (named.size > 0 || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
    if (named.size > 0 || fn.parameters.some((p) => !p.type && !p.initializer && !leftOut.has(p))) {
      return "the call was made by a macro, so its types aren't known";
    }
  }

  const key: string[] = [];
  let unwritable: string | undefined;
  const write = (type: ts.Type, isOptional = false): ts.TypeNode | undefined => {
    const { program, sourceFile } = ctx;
    const node =
      bareDefaultInstantiation(checker, ctx.factory, type, sourceFile) ??
      typeToPortableTypeNode(program, checker, sourceFile, type, sourceFile);
    if (!node || !isTypeNodeNameableAt(checker, node, sourceFile) || namesTypeOfCall(node, call)) {
      if (!isOptional) unwritable ??= checker.typeToString(type);
      return undefined;
    }
    key.push(
      ts
        .createPrinter({ removeComments: true })
        .printNode(ts.EmitHint.Unspecified, node, sourceFile)
    );
    return node;
  };

  const typeArguments = new Map<ts.Symbol, ts.TypeNode>();
  const parameters = new Map<ts.ParameterDeclaration, { type: ts.TypeNode; optional: boolean }>();
  let returnType: ts.TypeNode | undefined;
  let changed: string | undefined;

  if (named.size > 0 || (guarded.size > 0 && isOwnSignature)) {
    if (!isOwnSignature) {
      return `its declared type hides what '${[...named][0].name}' is at the call`;
    }
    const types = checker.getTypeArgumentsForResolvedSignature(signature!);
    fn.typeParameters!.forEach((declared, i) => {
      const symbol = checker.getSymbolAtLocation(declared.name);
      if (!symbol || !(named.has(symbol) || guarded.has(symbol))) return;
      const type = types?.[i];
      if (!named.has(symbol)) {
        // Without this type, the copy only narrows less.
        const node = type && write(type, true);
        if (node) typeArguments.set(symbol, node);
        return;
      }
      if (!type) {
        unwritable ??= declared.name.text;
        return;
      }
      // `same(eq, 1, 2)` infers `1 | 2`. As `number`, calls with other numbers
      // share the copy, where nothing can tell the difference.
      const widens = !call!.typeArguments && onlyTakes(checker, fn, declared, symbol, leftOut);
      const written = widens ? checker.getBaseTypeOfLiteralType(type) : type;
      changed ??= changesWith(checker, fn, declared, symbol, written);
      if (changed) return;
      const node = write(written);
      if (!node) return;
      typeArguments.set(symbol, node);
      const findHidden = (n: ts.Node): string | undefined =>
        n !== declared.name && ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === symbol
          ? nameHiddenAt(checker, node, n, fn, own)
          : ts.forEachChild(n, findHidden);
      const hidden =
        ts.forEachChild(fn, findHidden) ??
        guarded
          .get(symbol)
          ?.map((n) => nameHiddenAt(checker, node, n, fn, own))
          .find((name) => name);
      if (hidden)
        changed = `it has a '${hidden}' of its own, and the '${hidden}' of the call is another one`;
    });
  }

  // `const f: Finder = (xs, x, E) => …`: what the function doesn't say itself,
  // its declared type does.
  if (signature && !isOwnSignature) {
    if (checker.getTypePredicateOfSignature(signature)) {
      return "its declared type is a type guard, which a copy can't be given";
    }
    for (const [i, p] of fn.parameters.entries()) {
      const symbol = signature.parameters[i];
      if (leftOut.has(p) || p.type || !symbol) continue;
      const from = symbol.valueDeclaration;
      const declared = from && ts.isParameter(from) ? from : undefined;
      if (!!declared?.dotDotDotToken !== !!p.dotDotDotToken) {
        return "its declared type has a rest parameter where it has none, or the other way round";
      }
      const type = write(checker.getTypeOfSymbolAtLocation(symbol, call!));
      if (type) {
        parameters.set(p, { type, optional: !p.initializer && !!declared?.questionToken });
      }
    }
    const returned = checker.getReturnTypeOfSignature(signature);
    if (!fn.type) {
      const own = checker.getSignatureFromDeclaration(fn);
      const nothing = ts.TypeFlags.Void | ts.TypeFlags.Undefined;
      if (
        returned.flags & ts.TypeFlags.Void &&
        !(own && checker.getReturnTypeOfSignature(own).flags & nothing)
      ) {
        return "it returns something, and its declared type says 'void'";
      }
      returnType = write(returned);
    }
  }
  if (changed) return changed;
  if (unwritable) {
    return `the type '${unwritable}' can't be written at the top of the module, where a copy goes`;
  }
  return { typeArguments, parameters, returnType, key: key.join(";") };
}

/**
 * The first name in `type`, one that a copy of `fn` writes in place of what stands at `at`,
 * that means something of `fn`'s own there. `except` are the type parameters that the copy
 * doesn't have.
 */
function nameHiddenAt(
  checker: ts.TypeChecker,
  type: ts.TypeNode,
  at: ts.Node,
  fn: CopiedFunction,
  except: { has(symbol: ts.Symbol): boolean }
): string | undefined {
  const { Type, Namespace, Value } = ts.SymbolFlags;
  // The type of a parameter can't name what is in the body.
  const parameter = ts.findAncestor(at, ts.isParameter);
  const { body } = (parameter?.parent ?? {}) as ts.FunctionLikeDeclaration;
  const isSeen = (d: ts.Node) => isDeclaredInside(d, fn) && !(body && isWithin(d, body));
  const find = (n: ts.Node): string | undefined => {
    const name = ts.isTypeReferenceNode(n) ? n.typeName : ts.isTypeQueryNode(n) && n.exprName;
    if (name && (ts.isIdentifier(name) || ts.isQualifiedName(name))) {
      const { text } = leftmostIdentifier(name);
      const ofType = ts.isIdentifier(name) ? Type : Namespace;
      const meaning = ts.isTypeReferenceNode(n) ? ofType : Value;
      const there = checker.resolveName(text, at, meaning, false);
      if (there?.declarations?.some(isSeen) && !except.has(there)) return text;
    }
    return ts.forEachChild(n, find);
  };
  return find(type);
}

/**
 * `t` by its bare name, when it is a generic given exactly its defaults and
 * the name means it at `location`: `Feature`, not
 * `Feature<import("geojson").Geometry, …>`.
 */
function bareDefaultInstantiation(
  checker: ts.TypeChecker,
  f: ts.NodeFactory,
  t: ts.Type,
  location: ts.Node
): ts.TypeNode | undefined {
  const sym = t.aliasSymbol ?? t.symbol;
  // `Array<T>` has none: that is known without its declaration, in a large file of the library.
  const [first] = (!t.aliasSymbol && (t as ts.TypeReference).target?.localTypeParameters) || [];
  if (first && !checker.getDefaultFromTypeParameter(first)) return undefined;
  const params = sym?.declarations?.find(isGenericDeclaration)?.typeParameters;
  if (!sym || !params || !params.every((tp) => tp.default)) return undefined;
  const args = t.aliasSymbol
    ? t.aliasTypeArguments
    : (t as ts.TypeReference).target
      ? checker.getTypeArguments(t as ts.TypeReference)
      : undefined;
  if (!args || args.length < params.length) return undefined;
  const same = (a: ts.Type, b: ts.Type) =>
    checker.isTypeAssignableTo(a, b) && checker.isTypeAssignableTo(b, a);
  if (!params.every((tp, i) => same(args[i], checker.getTypeFromTypeNode(tp.default!)))) {
    return undefined;
  }
  let inScope = checker.resolveName(sym.name, location, ts.SymbolFlags.Type, false);
  if (inScope && inScope.flags & ts.SymbolFlags.Alias) inScope = checker.getAliasedSymbol(inScope);
  return inScope === sym ? f.createTypeReferenceNode(sym.name) : undefined;
}

/**
 * Does `node`, a type written for `call`, name a type parameter of what is
 * around the call, or its `this`? The printed name has no symbol on it in
 * TypeScript 6, so another type of that name at the top would pass for it.
 */
function namesTypeOfCall(node: ts.TypeNode, call: ts.Node | undefined): boolean {
  const around = new Set<string>();
  for (let n = call; n; n = n.parent) {
    if (!ts.isFunctionLike(n) && !ts.isClassLike(n)) continue;
    for (const p of ts.getEffectiveTypeParameterDeclarations(n)) around.add(p.name.text);
  }
  const visit = (n: ts.Node): boolean =>
    ts.isThisTypeNode(n) ||
    (ts.isTypeReferenceNode(n) &&
      ts.isIdentifier(n.typeName) &&
      around.has(n.typeName.text) &&
      !symbolOfPrintedName(n.typeName)) ||
    (ts.forEachChild(n, visit) ?? false);
  return visit(node);
}

/**
 * Does `fn` only take values of its type parameter, as `A`, `A[]` and the like?
 * Then a wider `A` changes nothing for its caller. It does if the return type
 * has an `A`, or a callback gets one, or `A` has a constraint.
 */
function onlyTakes(
  checker: ts.TypeChecker,
  fn: CopiedFunction,
  declared: ts.TypeParameterDeclaration,
  symbol: ts.Symbol,
  leftOut: ReadonlySet<ts.ParameterDeclaration>
): boolean {
  if (declared.constraint) return false;
  const names = (n: ts.Node): boolean =>
    (ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === symbol) ||
    (ts.forEachChild(n, names) ?? false);
  if (fn.type) {
    if (names(fn.type)) return false;
  } else {
    const own = checker.getSignatureFromDeclaration(fn);
    const returned = own && checker.getReturnTypeOfSignature(own);
    const plain = ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Null;
    const literal = ts.TypeFlags.BooleanLike | ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike;
    const parts = returned?.isUnion() ? returned.types : [returned];
    if (!parts.every((t) => t && t.flags & (plain | literal))) return false;
  }
  const isPlain = (n: ts.TypeNode): boolean => {
    if (ts.isArrayTypeNode(n)) return isPlain(n.elementType);
    if (ts.isParenthesizedTypeNode(n) || ts.isTypeOperatorNode(n)) return isPlain(n.type);
    if (ts.isUnionTypeNode(n)) return n.types.every(isPlain);
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName) && names(n.typeName)) return true;
    return !names(n);
  };
  return fn.parameters.every((p) => leftOut.has(p) || !p.type || isPlain(p.type));
}

/**
 * Why something in `fn` has another type once `type` is written for its type
 * parameter, or undefined. `A extends string ? X : Y` asks each member of a
 * union `A`, but a written union as a whole; `{ [K in keyof A]: … }` maps an
 * array `A` to an array and keeps an optional property, but not so when what
 * it maps is written out; and after `typeof x === "string"`, a `number` is
 * `never` where an `A` was `A & string`.
 */
function changesWith(
  checker: ts.TypeChecker,
  fn: CopiedFunction,
  declared: ts.TypeParameterDeclaration,
  typeParameter: ts.Symbol,
  type: ts.Type
): string | undefined {
  const { constraint } = declared;
  const isKeys = !!constraint && isKeyOf(constraint);
  const isIt = (n: ts.TypeNode): boolean =>
    ts.isTypeReferenceNode(n) && checker.getSymbolAtLocation(n.typeName) === typeParameter;
  // `A`, and `A | null` or what is left of it after a test (`A & {}`).
  const isOfIt = (t: ts.Type): boolean =>
    t.isUnionOrIntersection() ? t.types.some(isOfIt) : t.symbol === typeParameter;
  const hasIt = (e: ts.Expression): boolean => isOfIt(checker.getTypeAtLocation(e));
  const isObject = !!(type.flags & ts.TypeFlags.Object) && !checker.isArrayLikeType(type);
  const isBoolean = !!(type.flags & ts.TypeFlags.Boolean);
  const isWide =
    (type.isUnion() && !isBoolean) || !!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
  const isShared = type.isUnion() || !!(type.flags & ts.TypeFlags.Never);

  const isComputed = (n: ts.Node): boolean => {
    if (ts.isConditionalTypeNode(n)) return isShared && isIt(n.checkType);
    if (!ts.isMappedTypeNode(n)) return false;
    const keys = n.typeParameter.constraint;
    if (!keys) return false;
    return isKeyOf(keys) ? !isObject && isIt(keys.type) : isKeys && isIt(keys);
  };
  const isTested = (n: ts.Node): boolean => {
    if (isWide) return false;
    if (ts.isTypeOfExpression(n)) {
      // `return typeof x` narrows nothing.
      const { parent } = n;
      return (ts.isBinaryExpression(parent) || ts.isSwitchStatement(parent)) && hasIt(n.expression);
    }
    if (ts.isCallExpression(n)) {
      const signature = n.arguments.some(hasIt) && checker.getResolvedSignature(n);
      return !!signature && !!checker.getTypePredicateOfSignature(signature);
    }
    if (!ts.isBinaryExpression(n)) return false;
    const { kind } = n.operatorToken;
    if (kind === ts.SyntaxKind.InstanceOfKeyword) return hasIt(n.left);
    return kind === ts.SyntaxKind.InKeyword && hasIt(n.right);
  };
  const visit = (n: ts.Node): string | undefined => {
    if (isComputed(n)) {
      return `its types are computed from '${declared.name.text}', which gives another type for the one at the call`;
    }
    if (isTested(n)) {
      return `it tests which type a value of '${declared.name.text}' has, which a copy for one type can't`;
    }
    return ts.forEachChild(n, visit);
  };
  return ts.forEachChild(fn, visit);
}

/** Is it `keyof T`? */
function isKeyOf(n: ts.TypeNode): n is ts.TypeOperatorNode {
  return ts.isTypeOperatorNode(n) && n.operator === ts.SyntaxKind.KeyOfKeyword;
}

/**
 * The first name in a type of `fn`, outside the parameters in `leftOut`, for
 * which `test` is true. A qualified name (`N.T`) is looked up by its first part.
 */
function findTypeName(
  checker: ts.TypeChecker,
  fn: CopiedFunction,
  leftOut: ReadonlySet<ts.ParameterDeclaration>,
  test: (id: ts.Identifier, meaning: ts.SymbolFlags) => boolean
): ts.Identifier | undefined {
  const visit = (n: ts.Node): ts.Identifier | undefined => {
    if (ts.isParameter(n) && leftOut.has(n)) return undefined;
    if (ts.isTypeReferenceNode(n)) {
      const id = leftmostIdentifier(n.typeName);
      if (test(id, TYPE_NAME)) return id;
    } else if (ts.isTypeQueryNode(n) && !ts.isImportTypeNode(n.exprName)) {
      const id = leftmostIdentifier(n.exprName);
      if (test(id, VALUE_NAME)) return id;
    } else if (
      ts.isExpressionWithTypeArguments(n) &&
      ts.isIdentifier(n.expression) &&
      ts.isHeritageClause(n.parent) &&
      n.parent.token === ts.SyntaxKind.ImplementsKeyword &&
      test(n.expression, TYPE_NAME)
    ) {
      return n.expression;
    }
    return ts.forEachChild(n, visit);
  };
  return ts.forEachChild(fn, visit);
}

function isWithin(node: ts.Node, container: ts.Node): boolean {
  return (
    node.getSourceFile() === container.getSourceFile() &&
    node.pos >= container.pos &&
    node.end <= container.end
  );
}

/**
 * Does a copy of `fn` have the declaration `d` too? Not when `d` is `fn`
 * itself: the copy has another name.
 */
export function isDeclaredInside(d: ts.Node, fn: CopiedFunction): boolean {
  return d !== fn && isWithin(d, fn);
}

/** `n`'s type at the call, when `n` is a type parameter that `types` has one for. */
export function typeArgumentFor(
  checker: ts.TypeChecker,
  n: ts.Node,
  types: ReadonlyMap<ts.Symbol, ts.TypeNode> | undefined
): ts.TypeNode | undefined {
  // Only a name in the source is one of the function's: an inlined method's
  // own `A` is another type, and its body is a copy already.
  if (!types?.size || !ts.isTypeReferenceNode(n) || !ts.isIdentifier(n.typeName)) return undefined;
  if (n.typeName.pos < 0) return undefined;
  const symbol = checker.getSymbolAtLocation(n.typeName);
  const type = symbol && types.get(symbol);
  return type && cloneNodeDeep(type);
}

/** Types that an expression has whether or not they are written: `n + 1` is a `number`. */
const PLAIN_TYPES = new Set([
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.StringKeyword,
  ts.SyntaxKind.BigIntKeyword,
  ts.SyntaxKind.SymbolKeyword,
  ts.SyntaxKind.VoidKeyword,
  ts.SyntaxKind.UndefinedKeyword,
]);

/**
 * Does what `e` is returned from or passed to ask for exactly its `type`? A variable doesn't count,
 * also when its type is written: `const r: Shape = { kind: "none" }` narrows `r` to that value.
 */
function isTypeOfContext(checker: ts.TypeChecker, e: ts.Expression, type: ts.Type): boolean {
  let at: ts.Node = e;
  while (
    ts.isParenthesizedExpression(at.parent) ||
    (ts.isConditionalExpression(at.parent) && at.parent.condition !== at)
  ) {
    at = at.parent;
  }
  const { parent } = at;
  if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === at)) {
    const fn = ts.findAncestor(parent, ts.isFunctionLike);
    if (fn?.type) return checker.getTypeFromTypeNode(fn.type) === type;
    // A callback: `xs.reduce((a, b) => M.combine(a, b))`.
    return !!fn && isArgumentOfPlainCall(checker, fn) && checker.getContextualType(e) === type;
  }
  return isArgumentOfPlainCall(checker, at) && checker.getContextualType(e) === type;
}

/** Is `n` passed to a function that isn't generic? A generic one takes its type from the argument. */
function isArgumentOfPlainCall(checker: ts.TypeChecker, n: ts.Node): boolean {
  if (!ts.isCallExpression(n.parent) || n.parent.expression === n) return false;
  const callee = checker.getResolvedSignature(n.parent)?.declaration;
  return !!callee && !callee.typeParameters?.length;
}

/**
 * The type to write on the instance's code that replaces `call` in a copy.
 * `M.empty()` has the type `A`, but its code `{ kind: "none" }` would have the
 * type `{ kind: string }`, and `0` would be a `0` and not a `number`. Undefined when
 * the code has the type without it, when the type can't be written at the top of the
 * module, and in a JavaScript file.
 */
export function callTypeInCopy(
  ctx: MacroContext,
  call: ts.Expression,
  /** The instance's code. */
  code: ts.Expression,
  /** For an operator that becomes a call: the instance parameter it uses, and its method. */
  operator: { binding: string; method: string } | undefined,
  typeArguments: ReadonlyMap<ts.Symbol, ts.TypeNode>
): ts.TypeNode | undefined {
  const { typeChecker: checker } = ctx;
  if (isSyntheticNode(call) || isJavaScript(ctx.sourceFile)) return undefined;
  if (ts.isExpressionStatement(call.parent)) return undefined;
  const type = operator
    ? resultOfMethod(checker, call, operator.binding, operator.method)
    : checker.getTypeAtLocation(call);
  if (!type) return undefined;
  const isOfContext = isTypeOfContext(checker, call, type);
  if (isOfContext && !isLiteral(code)) return undefined;
  const written = writeForCall(ctx, type, call, typeArguments);
  if (written && PLAIN_TYPES.has(written.kind)) {
    if (!isLiteral(code) || written.kind === ts.SyntaxKind.VoidKeyword) return undefined;
    const isBoolean = written.kind === ts.SyntaxKind.BooleanKeyword;
    return widensLiteral(checker, call, isBoolean) ? undefined : written;
  }
  return isOfContext ? undefined : written;
}

/** `type`, that of something at `at` in the function, as the copy for a call writes it. */
function writeForCall(
  ctx: MacroContext,
  type: ts.Type,
  at: ts.Node,
  typeArguments: ReadonlyMap<ts.Symbol, ts.TypeNode>
): ts.TypeNode | undefined {
  const { typeChecker: checker, program } = ctx;
  const node = typeToPortableTypeNode(program, checker, at.getSourceFile(), type, at);
  if (!node) return undefined;
  const visit = (n: ts.Node): ts.Node => {
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName) && !n.typeArguments) {
      // TypeScript 6 prints a type parameter without its symbol, and only a name that means it here.
      const symbol =
        symbolOfPrintedName(n.typeName) ??
        checker.resolveName(n.typeName.text, at, ts.SymbolFlags.Type, false);
      const atCall = symbol && typeArguments.get(symbol);
      if (atCall) return cloneNodeDeep(atCall);
    }
    return ts.visitEachChild(n, visit, undefined);
  };
  const written = visit(node) as ts.TypeNode;
  const [parameter] = typeArguments.keys();
  let fn = parameter?.declarations?.[0].parent;
  if (!fn) ts.findAncestor(at, (n) => (ts.isFunctionLike(n) && (fn = n), false));
  if (fn && nameHiddenAt(checker, written, at, fn as CopiedFunction, typeArguments))
    return undefined;
  return isTypeNodeNameableAt(checker, written, ctx.sourceFile) ? written : undefined;
}

/** `0`, `-1`, `"a"`, `true`, or a choice between such. */
function isLiteral(e: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(e)) return isLiteral(e.expression);
  if (ts.isPrefixUnaryExpression(e)) return isLiteral(e.operand);
  if (ts.isConditionalExpression(e)) return isLiteral(e.whenTrue) && isLiteral(e.whenFalse);
  const { TrueKeyword, FalseKeyword } = ts.SyntaxKind;
  return ts.isLiteralExpression(e) || e.kind === TrueKeyword || e.kind === FalseKeyword;
}

/** Does a literal in the place of `call` have the type of all its kind there, or does its own not matter? */
function widensLiteral(checker: ts.TypeChecker, call: ts.Expression, isBoolean: boolean): boolean {
  let at: ts.Node = call;
  while (
    ts.isParenthesizedExpression(at.parent) ||
    (ts.isConditionalExpression(at.parent) && at.parent.condition !== at)
  ) {
    at = at.parent;
  }
  const { parent } = at;
  if (ts.isVariableDeclaration(parent)) {
    // `let b = true` narrows `b` to `true`: a boolean is a union.
    return !isBoolean && (!!parent.type || !(ts.getCombinedNodeFlags(parent) & ts.NodeFlags.Const));
  }
  if (ts.isBinaryExpression(parent)) {
    const { kind } = parent.operatorToken;
    if (kind === ts.SyntaxKind.EqualsToken)
      return !isBoolean && ts.isExpressionStatement(parent.parent);
    return !COMPARES_OR_CHOOSES.has(kind);
  }
  // Without a type, a function that returns `0` or `1` returns a `0 | 1`.
  const returnedBy = ts.isReturnStatement(parent)
    ? ts.findAncestor(parent, ts.isFunctionLike)
    : parent;
  if (returnedBy && ts.isFunctionLike(returnedBy)) return !!returnedBy.type;
  // `M.eq(M.zero(), M.one())` may become `0 === 1`.
  if (isArgumentOfPlainCall(checker, at)) {
    return !(checker.getTypeAtLocation(parent).flags & ts.TypeFlags.BooleanLike);
  }
  // `{ ok: true }` picks one type of a union, and `f({ k: "a" })` may infer `"a"`.
  if (ts.isPropertyAssignment(parent)) return !checker.getContextualType(parent.parent);
  if (ts.isArrayLiteralExpression(parent)) return !checker.getContextualType(parent);
  return ts.isTemplateSpan(parent);
}

/** The operators for which TypeScript looks at which literal an operand is. */
const COMPARES_OR_CHOOSES = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.CommaToken,
]);

/** What a type guard says of one of its arguments, as a copy writes it. */
export interface GuardInCopy {
  /** The types of its parameters, one for each argument. */
  parameters: readonly ts.TypeNode[];
  /** Which one it is about. */
  index: number;
  type: ts.TypeNode;
}

/**
 * The type guard that `call` calls. The method's code in its place narrows nothing:
 * TypeScript can't tell what `Object.keys(v).includes("x")` says of `v`. Undefined for
 * another call, when the type can't be written at the top of the module, in a JavaScript
 * file, and for a method whose code narrows by itself (`narrowsByItself`).
 */
export function guardInCopy(
  ctx: MacroContext,
  call: ts.Expression,
  method: ts.Node | undefined,
  typeArguments: ReadonlyMap<ts.Symbol, ts.TypeNode>
): GuardInCopy | undefined {
  const { typeChecker: checker } = ctx;
  if (!ts.isCallExpression(call) || isSyntheticNode(call) || isJavaScript(ctx.sourceFile))
    return undefined;
  if (!method || narrowsByItself(checker, method)) return undefined;
  if (call.arguments.some(ts.isSpreadElement)) return undefined;
  const predicate = predicateOf(checker, call);
  if (!predicate || predicate.parameterIndex >= call.arguments.length) return undefined;
  const type = writeForCall(ctx, predicate.type, call, typeArguments);
  if (!type) return undefined;
  const { parameters: declared } = checker.getResolvedSignature(call)!;
  const parameters = call.arguments.map((_, i) => {
    const own = typeOfParameter(
      checker,
      declared[i],
      (method as ts.FunctionLike).parameters[i],
      call,
      call.arguments[i]
    );
    return (
      (own && writeForCall(ctx, own, call, typeArguments)) ??
      ctx.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword)
    );
  });
  return { parameters, index: predicate.parameterIndex, type };
}

/**
 * The type that the method's code gives its parameter `own`, or else the typeclass's
 * `declared`. Undefined when the code asks for more than the `argument` has
 * (`(v: Point | string)` for an `unknown`), and for a rest parameter.
 */
function typeOfParameter(
  checker: ts.TypeChecker,
  declared: ts.Symbol | undefined,
  own: ts.ParameterDeclaration | undefined,
  call: ts.CallExpression,
  argument: ts.Expression
): ts.Type | undefined {
  const isRest = (d: ts.Node | undefined) => !!d && ts.isParameter(d) && !!d.dotDotDotToken;
  if (!declared || isRest(declared.valueDeclaration) || isRest(own)) return undefined;
  const type = checker.getTypeOfSymbolAtLocation(declared, call);
  if (!own?.type) return type;
  if (isSyntheticNode(own)) return undefined;
  const written = checker.getTypeFromTypeNode(own.type);
  const given = checker.getTypeAtLocation(argument);
  if (checker.isTypeAssignableTo(given, written)) return written;
  // An `A` isn't known to be a `Shape`, but it is one at the call.
  return typeParametersOf(checker, type).length > 0 ? type : undefined;
}

/** The type parameters that `type` is made of: `A` of `A[]`. */
function typeParametersOf(checker: ts.TypeChecker, type: ts.Type): ts.Symbol[] {
  // A set, since a type may be made of itself: `type Json = string | Json[]`. The limit is for
  // one that is made of ever larger ones: `type Grow<T> = T | [Grow<Grow<T>>?]`.
  const parts = new Set([type]);
  for (const part of parts) {
    if (parts.size > 100) break;
    if (part.aliasSymbol) {
      part.aliasTypeArguments?.forEach((t) => parts.add(t));
      continue;
    }
    if (part.isUnionOrIntersection()) part.types.forEach((t) => parts.add(t));
    const isObject = !!(part.flags & ts.TypeFlags.Object);
    if (isObject && (part as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) {
      checker.getTypeArguments(part as ts.TypeReference).forEach((t) => parts.add(t));
    }
  }
  return [...parts].flatMap((t) => (t.flags & ts.TypeFlags.TypeParameter && t.symbol) || []);
}

/** What `binding.method(...)` returns at `at`. */
function resultOfMethod(
  checker: ts.TypeChecker,
  at: ts.Node,
  binding: string,
  method: string
): ts.Type | undefined {
  const symbol = checker.resolveName(binding, at, ts.SymbolFlags.Value, false);
  const member =
    symbol && checker.getPropertyOfType(checker.getTypeOfSymbolAtLocation(symbol, at), method);
  const signatures =
    member &&
    checker.getSignaturesOfType(
      checker.getTypeOfSymbolAtLocation(member, at),
      ts.SignatureKind.Call
    );
  return signatures?.length === 1 ? checker.getReturnTypeOfSignature(signatures[0]) : undefined;
}

/** What the type guard that `call` calls says, if it calls one. */
function predicateOf(
  checker: ts.TypeChecker,
  call: ts.CallExpression
): ts.IdentifierTypePredicate | undefined {
  if (isSyntheticNode(call)) return undefined;
  const signature = checker.getResolvedSignature(call);
  const predicate = signature && checker.getTypePredicateOfSignature(signature);
  return predicate?.kind === ts.TypePredicateKind.Identifier ? predicate : undefined;
}

/**
 * Does the code of `method`, a type guard, narrow what it is given to the same type when it
 * takes the place of a call? It does when the method doesn't say that it is a guard, since
 * TypeScript has read that from the code, and for `typeof v === "string"` and
 * `v instanceof Date`.
 */
function narrowsByItself(checker: ts.TypeChecker, method: ts.Node): boolean {
  if (!ts.isFunctionLike(method) || !method.type) return true;
  if (!ts.isTypePredicateNode(method.type) || !method.type.type) return false;
  const { body } = method as ts.FunctionLikeDeclaration;
  const only = body && ts.isBlock(body) ? body.statements[0] : body;
  const code = only && ts.isReturnStatement(only) ? only.expression : only;
  if (!code || !ts.isBinaryExpression(code)) return false;
  const { left, operatorToken, right } = code;
  const says = method.type.type;
  if (operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
    return (
      ts.isTypeOfExpression(left) &&
      ts.isIdentifier(left.expression) &&
      ts.isStringLiteral(right) &&
      PLAIN_TYPES.has(says.kind) &&
      ts.tokenToString(says.kind) === right.text
    );
  }
  if (operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword) return false;
  if (!ts.isIdentifier(left) || !ts.isIdentifier(right)) return false;
  if (!ts.isTypeReferenceNode(says) || says.typeArguments || isSyntheticNode(right)) return false;
  const [type, value] = [says.typeName, right].map((n) => checker.getSymbolAtLocation(n));
  return !!type && type === value;
}
