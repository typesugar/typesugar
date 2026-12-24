/**
 * The type whose fields a mapped type goes over (TypeScript 6's `modifiersType`), which 7
 * doesn't give: `T` in `{ [K in keyof T]: … }` and in `Pick<T, K>`.
 */

import * as ts from "typescript";
import { isInstantiable, usesParameter } from "@typesugar/core";

export interface MappedType extends ts.ObjectType {
  readonly typeParameter?: ts.Type;
  readonly constraintType?: ts.Type;
  readonly templateType?: ts.Type;
}

/**
 * Undefined for a mapped type over other keys, like `Record`, and null for one that goes over
 * a type's fields where nothing says for certain which type that is.
 */
export function sourceOfMapped(
  type: MappedType,
  checker: ts.TypeChecker
): ts.Type | null | undefined {
  const declaration = type.symbol?.declarations?.find(ts.isMappedTypeNode);
  if (!declaration) return undefined;
  const written = keyofOperand(declaration.typeParameter.constraint, checker);
  if (!written) return written;
  const { constraintType, templateType, typeParameter } = type;
  if (constraintType && constraintType.flags & ts.TypeFlags.Index) {
    return (constraintType as ts.IndexType).type;
  }
  if (!written.usesParameter) return written.type;

  // `T[K]`, with what `T` stands for in it.
  const field = declaration.type;
  if (
    field &&
    ts.isIndexedAccessTypeNode(field) &&
    checker.getTypeFromTypeNode(field.objectType) === written.type
  ) {
    const parts = templateType?.isUnion() ? templateType.types : [templateType];
    for (const part of parts) {
      if (!part || !(part.flags & ts.TypeFlags.IndexedAccess)) continue;
      const { objectType, indexType } = part as ts.IndexedAccessType;
      if (indexType.symbol === typeParameter?.symbol) return objectType;
    }
  }
  return argumentFor(written.type, type, declaration, checker) ?? null;
}

/** What the alias that `type` was made by, or one that this alias stands for, was given for `parameter`. */
function argumentFor(
  parameter: ts.Type,
  type: ts.Type,
  declaration: ts.MappedTypeNode,
  checker: ts.TypeChecker
): ts.Type | undefined {
  let alias = type.aliasSymbol?.declarations?.find(ts.isTypeAliasDeclaration);
  let given: readonly (ts.Type | undefined)[] = type.aliasTypeArguments ?? [];
  const seen = new Set<ts.Node>();
  while (alias && !seen.has(alias)) {
    seen.add(alias);
    const parameters = alias.typeParameters?.map((p) => checker.getTypeAtLocation(p)) ?? [];
    let body = alias.type;
    while (ts.isParenthesizedTypeNode(body)) body = body.type;
    if (body === declaration) return given[parameters.indexOf(parameter)];
    if (!ts.isTypeReferenceNode(body)) return undefined;
    const before = given;
    given = (body.typeArguments ?? []).map((node) => {
      const at = parameters.indexOf(checker.getTypeFromTypeNode(node));
      if (at >= 0) return before[at];
      return mentionsParameter(node, checker) ? undefined : checker.getTypeFromTypeNode(node);
    });
    let named = checker.getSymbolAtLocation(body.typeName);
    if (named && named.flags & ts.SymbolFlags.Alias) named = checker.getAliasedSymbol(named);
    alias = named?.declarations?.find(ts.isTypeAliasDeclaration);
  }
  return undefined;
}

/**
 * `T` in `keyof T`, or in `K` where it is declared as `K extends keyof T`; undefined for
 * other keys, and null where they are `keyof` something that isn't written there.
 */
function keyofOperand(
  keys: ts.TypeNode | undefined,
  checker: ts.TypeChecker
): { type: ts.Type; usesParameter: boolean } | null | undefined {
  while (keys && ts.isParenthesizedTypeNode(keys)) keys = keys.type;
  if (keys && ts.isTypeReferenceNode(keys)) {
    const { flags, symbol } = checker.getTypeFromTypeNode(keys);
    if (flags & ts.TypeFlags.TypeParameter) {
      keys = symbol?.declarations?.find(ts.isTypeParameterDeclaration)?.constraint;
      while (keys && ts.isParenthesizedTypeNode(keys)) keys = keys.type;
    }
  }
  if (!keys) return undefined;
  if (ts.isTypeOperatorNode(keys) && keys.operator === ts.SyntaxKind.KeyOfKeyword) {
    const type = checker.getTypeFromTypeNode(keys.type);
    if (type.flags & ts.TypeFlags.Any) return undefined;
    return { type, usesParameter: mentionsParameter(keys.type, checker) };
  }
  // By another name: `type Keys<T> = keyof T`.
  const over = checker.getTypeFromTypeNode(keys);
  if (!(over.flags & ts.TypeFlags.Index)) return undefined;
  const { type } = over as ts.IndexType;
  return type.flags & ts.TypeFlags.TypeParameter ? { type, usesParameter: true } : null;
}

/** Does `node` name a type parameter, or something whose type is made with one? */
function mentionsParameter(node: ts.TypeNode, checker: ts.TypeChecker): boolean {
  const visit = (n: ts.Node): boolean => {
    if (n.kind === ts.SyntaxKind.ThisType) return true;
    if (ts.isTypeReferenceNode(n) || ts.isTypeQueryNode(n)) {
      const type = checker.getTypeFromTypeNode(n);
      if (isInstantiable(type)) return true;
      // `type Row = Partial<T> & Person`, inside a function with a `T`.
      const name = ts.isTypeQueryNode(n) ? n.exprName : n.typeName;
      if (isLocal(name, checker) && usesParameter(checker, type)) return true;
    }
    return ts.forEachChild(n, visit) ?? false;
  };
  return visit(node);
}

/** Is `name` declared inside a function or a class, whose type parameters it can use? */
function isLocal(name: ts.EntityName, checker: ts.TypeChecker): boolean {
  while (ts.isQualifiedName(name)) name = name.left;
  if (name.text === "this") return true;
  const hasOwn = (n: ts.Node) => ts.isFunctionLike(n) || ts.isClassLike(n);
  const declarations = checker.getSymbolAtLocation(name)?.declarations ?? [];
  return declarations.some((d) => ts.findAncestor(d.parent, hasOwn) !== undefined);
}
