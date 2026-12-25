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
  isTypeNodeNameableAt,
  leftmostIdentifier,
  symbolOfPrintedName,
  typeToPortableTypeNode,
  type MacroContext,
} from "@typesugar/core";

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

  const signature = call && checker.getResolvedSignature(call);
  const isOwnSignature = signature?.declaration === fn;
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
  const write = (type: ts.Type): ts.TypeNode | undefined => {
    const { program, sourceFile } = ctx;
    const node =
      bareDefaultInstantiation(checker, ctx.factory, type, sourceFile) ??
      typeToPortableTypeNode(program, checker, sourceFile, type, sourceFile);
    if (!node || !isTypeNodeNameableAt(checker, node, sourceFile) || namesTypeOfCall(node, call)) {
      unwritable ??= checker.typeToString(type);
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
  let computed: string | undefined;

  if (named.size > 0) {
    if (!isOwnSignature) {
      return `its declared type hides what '${[...named][0].name}' is at the call`;
    }
    const types = checker.getTypeArgumentsForResolvedSignature(signature!);
    fn.typeParameters!.forEach((declared, i) => {
      const symbol = checker.getSymbolAtLocation(declared.name);
      if (!symbol || !named.has(symbol)) return;
      const type = types?.[i];
      if (!type) {
        unwritable ??= declared.name.text;
        return;
      }
      // `same(eq, 1, 2)` infers `1 | 2`. As `number`, calls with other numbers
      // share the copy, where nothing can tell the difference.
      const widens = !call!.typeArguments && onlyTakes(checker, fn, declared, symbol, leftOut);
      const written = widens ? checker.getBaseTypeOfLiteralType(type) : type;
      if (computesWith(checker, fn, symbol, written)) {
        computed ??= declared.name.text;
        return;
      }
      const node = write(written);
      if (node) typeArguments.set(symbol, node);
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
    // A function given the type `() => void` may return something.
    const returned = checker.getReturnTypeOfSignature(signature);
    if (!fn.type && !(returned.flags & ts.TypeFlags.Void)) returnType = write(returned);
  }
  if (computed) {
    return `its types are computed from '${computed}', which gives another type for the one at the call`;
  }
  if (unwritable) {
    return `the type '${unwritable}' can't be written at the top of the module, where a copy goes`;
  }
  return { typeArguments, parameters, returnType, key: key.join(";") };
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
  const decl = sym?.declarations?.find(
    (d): d is ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.ClassDeclaration =>
      (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassDeclaration(d)) &&
      (d.typeParameters?.length ?? 0) > 0
  );
  const params = decl?.typeParameters;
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
 * Does a type in `fn` say something else once `type` is written for its type
 * parameter? `A extends string ? X : Y` asks each member of a union `A`, but a
 * written union as a whole; `{ [K in keyof A]: … }` maps an array `A` to an
 * array, but a written one to an object.
 */
function computesWith(
  checker: ts.TypeChecker,
  fn: CopiedFunction,
  typeParameter: ts.Symbol,
  type: ts.Type
): boolean {
  const isIt = (n: ts.TypeNode): boolean =>
    ts.isTypeReferenceNode(n) && checker.getSymbolAtLocation(n.typeName) === typeParameter;
  const isObject = !!(type.flags & ts.TypeFlags.Object) && !checker.isArrayLikeType(type);
  const visit = (n: ts.Node): boolean => {
    if (ts.isConditionalTypeNode(n) && isIt(n.checkType) && !isObject) return true;
    if (ts.isMappedTypeNode(n) && !isObject) {
      const keys = n.typeParameter.constraint;
      if (keys && ts.isTypeOperatorNode(keys) && isIt(keys.type)) return true;
    }
    return ts.forEachChild(n, visit) ?? false;
  };
  return ts.forEachChild(fn, visit) ?? false;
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
