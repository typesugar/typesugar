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
    if (declarations.length > 0 && declarations.every((d) => isWithin(d, fn))) return false;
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
    if (!node || !isTypeNodeNameableAt(checker, node, sourceFile)) {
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

  if (named.size > 0) {
    const types = isOwnSignature
      ? checker.getTypeArgumentsForResolvedSignature(signature!)
      : undefined;
    fn.typeParameters!.forEach((declared, i) => {
      const symbol = checker.getSymbolAtLocation(declared.name);
      if (!symbol || !named.has(symbol)) return;
      const type = types?.[i];
      if (!type) {
        unwritable ??= declared.name.text;
        return;
      }
      // `same(eq, 1, 2)` infers `1 | 2`. As `number`, calls with other numbers
      // share the copy; the return type and the constraint may rely on it.
      const widens =
        !declared.constraint && !call!.typeArguments && !namesType(checker, fn, symbol);
      const node = write(widens ? checker.getBaseTypeOfLiteralType(type) : type);
      if (node) typeArguments.set(symbol, node);
    });
  }

  // `const f: Finder = (xs, x, E) => …`: what the function doesn't say itself,
  // its declared type does.
  if (signature && !isOwnSignature) {
    if (checker.getTypePredicateOfSignature?.(signature)) {
      return "its declared type is a type guard, which a copy can't be given";
    }
    fn.parameters.forEach((p, i) => {
      const symbol = signature.parameters[i];
      if (leftOut.has(p) || p.type || !symbol) return;
      const type = write(checker.getTypeOfSymbolAtLocation(symbol, call!));
      const from = symbol.valueDeclaration;
      const optional = !p.initializer && !!from && ts.isParameter(from) && !!from.questionToken;
      if (type) parameters.set(p, { type, optional });
    });
    if (!fn.type) returnType = write(checker.getReturnTypeOfSignature(signature));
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

/** Does the return type of `fn` name `typeParameter`? */
function namesType(checker: ts.TypeChecker, fn: CopiedFunction, typeParameter: ts.Symbol): boolean {
  const names = (n: ts.Node): boolean =>
    (ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === typeParameter) ||
    (ts.forEachChild(n, names) ?? false);
  return !!fn.type && names(fn.type);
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
