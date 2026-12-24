/**
 * The type whose fields a mapped type goes over (TypeScript 6's `modifiersType`), which 7
 * doesn't give: `T` in `{ [K in keyof T]: … }` and in `Pick<T, K>`.
 */

import * as ts from "typescript";

export interface MappedType extends ts.ObjectType {
  readonly typeParameter?: ts.Type;
  readonly constraintType?: ts.Type;
  readonly templateType?: ts.Type;
}

/** Undefined for a mapped type over other keys, and where nothing says what `T` stands for. */
export function sourceOfMapped(type: MappedType, checker: ts.TypeChecker): ts.Type | undefined {
  const declaration = type.symbol?.declarations?.find(ts.isMappedTypeNode);
  const written = declaration && keyofOperand(declaration.typeParameter.constraint, checker);
  if (!written) return undefined;
  const { constraintType, templateType, typeParameter } = type;
  if (constraintType && constraintType.flags & ts.TypeFlags.Index) {
    return (constraintType as ts.IndexType).type;
  }

  // `T[K]`, with what `T` stands for in it.
  const field = declaration.type;
  if (
    field &&
    ts.isIndexedAccessTypeNode(field) &&
    checker.getTypeFromTypeNode(field.objectType) === written
  ) {
    const parts = templateType?.isUnion() ? templateType.types : [templateType];
    for (const part of parts) {
      if (!part || !(part.flags & ts.TypeFlags.IndexedAccess)) continue;
      const { objectType, indexType } = part as ts.IndexedAccessType;
      if (indexType.symbol === typeParameter?.symbol) return objectType;
    }
  }
  if (!(written.flags & ts.TypeFlags.TypeParameter)) return written;

  // An argument of the alias the type was made by.
  const alias = type.aliasSymbol?.declarations?.find(ts.isTypeAliasDeclaration);
  const at = alias?.typeParameters?.findIndex((p) => checker.getTypeAtLocation(p) === written);
  const argument = at === undefined ? undefined : type.aliasTypeArguments?.[at];
  if (argument) return argument;

  // The one interface or object type that declares every field.
  const fields = type.getProperties();
  const owner = fields[0]?.declarations?.[0].parent;
  const isWhole = fields.every((f) => f.declarations?.some((d) => d.parent === owner));
  const hasFields =
    owner &&
    (ts.isInterfaceDeclaration(owner) || ts.isClassLike(owner) || ts.isTypeLiteralNode(owner));
  return hasFields && isWhole ? checker.getTypeAtLocation(owner) : undefined;
}

/** `T` in `keyof T`, or in `K` where it is declared as `K extends keyof T`. */
function keyofOperand(keys: ts.TypeNode | undefined, checker: ts.TypeChecker): ts.Type | undefined {
  while (keys && ts.isParenthesizedTypeNode(keys)) keys = keys.type;
  if (keys && ts.isTypeReferenceNode(keys)) {
    const { flags, symbol } = checker.getTypeFromTypeNode(keys);
    if (!(flags & ts.TypeFlags.TypeParameter)) return undefined;
    keys = symbol?.declarations?.find(ts.isTypeParameterDeclaration)?.constraint;
  }
  if (!keys || !ts.isTypeOperatorNode(keys) || keys.operator !== ts.SyntaxKind.KeyOfKeyword) {
    return undefined;
  }
  const type = checker.getTypeFromTypeNode(keys.type);
  return type.flags & ts.TypeFlags.Any ? undefined : type;
}
