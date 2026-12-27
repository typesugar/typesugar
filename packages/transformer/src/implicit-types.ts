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
  isImplicitDefault,
  mayUseImplicit,
  typeclassNodeOf,
} from "@typesugar/macros";

/** `file`, one of `program` as the macros left it, with those types. `file` itself if it needs none. */
export function withImplicitTypes(program: ts.Program, file: ts.SourceFile): ts.SourceFile {
  if (!mayUseImplicit(program) || /\.[cm]?jsx?$/.test(file.fileName)) return file;
  const checker = program.getTypeChecker();
  const isLeft = (node: ts.Node): node is LeftParameter =>
    ts.isParameter(node) &&
    node.type !== undefined &&
    isImplicitDefault(node.initializer, checker) &&
    typeclassNodeOf(node, checker) === node.type;
  const paths = pathsTo(file, isLeft);
  if (paths.size === 0) return file;
  const visit = (node: ts.Node): ts.Node => {
    if (!paths.has(node)) return node;
    const visited = ts.visitEachChild(node, visit, undefined);
    return isLeft(node) ? withType(visited as LeftParameter, implicitType(checker, node)) : visited;
  };
  return visit(file) as ts.SourceFile;
}

/** One with a default and a type that isn't `Implicit<…>` yet. */
type LeftParameter = ts.ParameterDeclaration & {
  readonly type: ts.TypeNode;
  readonly initializer: ts.Expression;
};

/** `import("typesugar").Implicit<Show<A>>`: the file's own names don't matter then. */
function implicitType(checker: ts.TypeChecker, { type, initializer }: LeftParameter): ts.TypeNode {
  const { factory } = ts;
  const module = factory.createStringLiteral(implicitPackage(checker, initializer));
  return factory.createImportTypeNode(
    factory.createLiteralTypeNode(module),
    undefined,
    factory.createIdentifier("Implicit"),
    [type]
  );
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
