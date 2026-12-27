/**
 * Say in a `.d.ts` which parameters a call fills in.
 *
 * `S: Show<A> = implicit()` would be declared as `S?: Show<A>`: a declaration has no defaults,
 * so a project that uses the package would leave the instance out, and the function throw when
 * it runs. On the copy that is printed for the declarations the parameter's type is
 * `Implicit<Show<A>>` (`@typesugar/macros`), which says it also in the types that TypeScript infers.
 */

import * as ts from "typescript";
import { pathsTo } from "@typesugar/core";
import {
  implicitPackage,
  isImplicitParameter,
  isTypeReference,
  lacksImplicitType,
} from "@typesugar/macros";

/** `file`, one of `program` as the macros left it, with those types. `file` itself if it needs none. */
export function withImplicitTypes(program: ts.Program, file: ts.SourceFile): ts.SourceFile {
  if (/\.[cm]?jsx?$/.test(file.fileName)) return file;
  const checker = program.getTypeChecker();
  const isLacking = (node: ts.Node): node is ts.ParameterDeclaration =>
    ts.isParameter(node) && !!statedType(node) && lacksImplicitType(node, checker);
  const paths = pathsTo(file, isLacking);
  if (paths.size === 0) return file;
  const visit = (node: ts.Node): ts.Node => {
    if (!paths.has(node)) return node;
    const visited = ts.visitEachChild(node, visit, undefined);
    return isLacking(node)
      ? withType(visited as ts.ParameterDeclaration, implicitType(checker, node))
      : visited;
  };
  return visit(file) as ts.SourceFile;
}

/** The type that `param` or its default `implicit<Show<number>>()` has. `(a, S = implicit()) => …` has it from where it is. */
function statedType(param: ts.ParameterDeclaration): ts.TypeNode | undefined {
  const { type, initializer: call } = param;
  return type ?? (call && ts.isCallExpression(call) ? call.typeArguments?.[0] : undefined);
}

/** `import("typesugar").Implicit<Show<A>>`: the file's own names don't matter then. */
function implicitType(checker: ts.TypeChecker, param: ts.ParameterDeclaration): ts.TypeNode {
  const { factory } = ts;
  const type = statedType(param)!;
  const implicit = factory.createImportTypeNode(
    factory.createLiteralTypeNode(
      factory.createStringLiteral(implicitPackage(checker, param.initializer!))
    ),
    undefined,
    factory.createIdentifier("Implicit"),
    [type]
  );
  // `Implicit<Show<A> | null>` has no `null`: it is an intersection.
  return hasNull(checker, type)
    ? factory.createUnionTypeNode([implicit, factory.createLiteralTypeNode(factory.createNull())])
    : implicit;
}

/** Is `null` in `node`, itself or by the name of a type? Without `strictNullChecks` only the text says. */
function hasNull(checker: ts.TypeChecker, node: ts.TypeNode): boolean {
  if (ts.isParenthesizedTypeNode(node)) return hasNull(checker, node.type);
  if (ts.isUnionTypeNode(node)) return node.types.some((part) => hasNull(checker, part));
  if (ts.isLiteralTypeNode(node)) return node.literal.kind === ts.SyntaxKind.NullKeyword;
  const type = checker.getTypeFromTypeNode(node);
  return (type.isUnion() ? type.types : [type]).some((t) => t.flags & ts.TypeFlags.Null);
}

function withType(param: ts.ParameterDeclaration, type: ts.TypeNode): ts.ParameterDeclaration {
  return ts.factory.updateParameterDeclaration(
    param,
    param.modifiers,
    param.dotDotDotToken,
    param.name,
    param.questionToken,
    type,
    param.initializer
  );
}

/** What {@link writesImplicit} looks at, at most: a type can grow without end. */
const MOST_TYPES = 1000;

/**
 * Is there a function with a parameter that calls fill in, in what is written of `type`? Not in
 * a type that has a name: that is written by it. A type that is too big to say counts as one with.
 */
export function writesImplicit(
  checker: ts.TypeChecker,
  type: ts.Type,
  seen = new Set<ts.Type>()
): boolean {
  if (seen.has(type)) return false;
  if (seen.size >= MOST_TYPES) return true;
  seen.add(type);
  const inside = (types: readonly ts.Type[] | undefined): boolean =>
    types?.some((t) => writesImplicit(checker, t, seen)) ?? false;
  if (type.aliasSymbol) return inside(type.aliasTypeArguments);
  if (type.isUnionOrIntersection()) return inside(type.types);
  if (isTypeReference(type) && inside(checker.getTypeArguments(type))) return true;
  const { symbol } = type;
  const { Class, Interface } = ts.SymbolFlags;
  if (!symbol) return false;
  if (symbol.flags & (Class | Interface) && !symbol.declarations?.some(ts.isClassExpression)) {
    return false;
  }
  const signatures = [...type.getCallSignatures(), ...type.getConstructSignatures()];
  return (
    signatures.some(
      (signature) =>
        signature.getDeclaration()?.parameters.some((p) => isImplicitParameter(p, checker)) ||
        inside([signature.getReturnType()])
    ) || inside(type.getProperties().map((property) => checker.getTypeOfSymbol(property)))
  );
}
