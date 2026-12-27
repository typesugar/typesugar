/**
 * Say in a `.d.ts` which parameters a call fills in.
 *
 * `on: Connection<C> = implicit()` is declared as `on?: Connection<C>`: a declaration has no
 * defaults, so a project that uses the package would leave the instance out, and the function
 * fail when it runs. The tag `/** @implicit *\/` before the parameter stays in the declaration
 * (`isImplicitParameter` reads it). It is added to the copy that is printed for the check and
 * the declarations; the JavaScript hasn't got it.
 */

import * as ts from "typescript";
import { isSyntheticNode, leadingTag } from "@typesugar/core";
import { IMPLICIT_TAG, isImplicitDefault } from "@typesugar/macros";

/** `file`, a printed copy or the source itself, with the tags. `file` itself if it needs none. */
export function tagImplicitParameters(checker: ts.TypeChecker, file: ts.SourceFile): ts.SourceFile {
  if (!file.text.includes("implicit") || /\.[cm]?jsx?$/.test(file.fileName)) return file;
  const isUntagged = (node: ts.Node): node is ts.ParameterDeclaration =>
    ts.isParameter(node) &&
    isImplicitDefault(node.initializer, checker) &&
    (isSyntheticNode(node) || leadingTag(node, IMPLICIT_TAG) === undefined);

  // The way down to each is rebuilt, and nothing else. A stack: an expression can be
  // thousands of levels deep.
  const above = new Set<ts.Node>();
  const parents = new Map<ts.Node, ts.Node>();
  const stack: ts.Node[] = [file];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (isUntagged(node)) {
      for (let at: ts.Node | undefined = node; at && !above.has(at); at = parents.get(at)) {
        above.add(at);
      }
    }
    ts.forEachChild(node, (child) => {
      parents.set(child, node);
      stack.push(child);
    });
  }
  if (above.size === 0) return file;

  const visit = (node: ts.Node): ts.Node => {
    if (!above.has(node)) return node;
    const visited = ts.visitEachChild(node, visit, undefined);
    return isUntagged(node) ? withTag(visited as ts.ParameterDeclaration) : visited;
  };
  return visit(file) as ts.SourceFile;
}

/**
 * `type`, the inferred type of `value`, with the tags for the functions in it:
 * `{ show<A>(a: A, S: Show<A> = implicit()) {…} }`. TypeScript writes an inferred type
 * without the comments of the source, so it is written as an annotation. Undefined
 * where `value` is no object literal with such a function.
 */
export function tagInferredType(
  checker: ts.TypeChecker,
  value: ts.Expression | undefined,
  type: () => ts.TypeNode | undefined
): ts.TypeNode | undefined {
  const object = value && unwrap(value);
  if (!object || !ts.isObjectLiteralExpression(object) || !hasImplicit(checker, object)) {
    return undefined;
  }
  const inferred = type();
  return inferred && tagMembers(checker, object, inferred);
}

/** `value` without what keeps its inferred type: brackets, `satisfies` and `as const`. */
function unwrap(value: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isSatisfiesExpression(value) ||
    (ts.isAsExpression(value) && ts.isConstTypeReference(value.type))
  ) {
    value = value.expression;
  }
  return value;
}

type Func = ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression;

/** The functions and the objects of an object literal, by name. */
function membersOf(object: ts.ObjectLiteralExpression) {
  const members = new Map<string, Func | ts.ObjectLiteralExpression>();
  for (const property of object.properties) {
    const value = ts.isPropertyAssignment(property) ? unwrap(property.initializer) : property;
    const name = property.name && nameText(property.name);
    if (name === undefined) continue;
    if (
      ts.isMethodDeclaration(value) ||
      ts.isArrowFunction(value) ||
      ts.isFunctionExpression(value) ||
      ts.isObjectLiteralExpression(value)
    ) {
      members.set(name, value);
    } else members.delete(name);
  }
  return members;
}

const nameText = (name: ts.PropertyName): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)
    ? name.text
    : undefined;

function hasImplicit(checker: ts.TypeChecker, object: ts.ObjectLiteralExpression): boolean {
  return [...membersOf(object).values()].some((member) =>
    ts.isObjectLiteralExpression(member)
      ? hasImplicit(checker, member)
      : member.parameters.some((p) => isImplicitDefault(p.initializer, checker))
  );
}

function tagMembers(
  checker: ts.TypeChecker,
  object: ts.ObjectLiteralExpression,
  type: ts.TypeNode
): ts.TypeNode {
  if (!ts.isTypeLiteralNode(type)) return type;
  const { factory } = ts;
  const members = membersOf(object);
  const parametersOf = (func: Func, parameters: readonly ts.ParameterDeclaration[]) =>
    parameters.map((p, i) =>
      isImplicitDefault(func.parameters[i]?.initializer, checker) ? withTag(p) : p
    );
  return factory.createTypeLiteralNode(
    type.members.map((member) => {
      const name = member.name && nameText(member.name);
      const from = name === undefined ? undefined : members.get(name);
      if (!from) return member;
      const inner = ts.isPropertySignature(member) ? member.type : undefined;
      if (ts.isObjectLiteralExpression(from)) {
        return inner
          ? withType(member as ts.PropertySignature, tagMembers(checker, from, inner))
          : member;
      }
      if (ts.isMethodSignature(member)) {
        return factory.updateMethodSignature(
          member,
          member.modifiers,
          member.name,
          member.questionToken,
          member.typeParameters,
          factory.createNodeArray(parametersOf(from, member.parameters)),
          member.type
        );
      }
      if (!inner || !ts.isFunctionTypeNode(inner)) return member;
      const parameters = factory.createNodeArray(parametersOf(from, inner.parameters));
      const func = factory.updateFunctionTypeNode(
        inner,
        inner.typeParameters,
        parameters,
        inner.type
      );
      return withType(member as ts.PropertySignature, func);
    })
  );
}

const withType = (member: ts.PropertySignature, type: ts.TypeNode): ts.PropertySignature =>
  ts.factory.updatePropertySignature(
    member,
    member.modifiers,
    member.name,
    member.questionToken,
    type
  );

function withTag(param: ts.ParameterDeclaration): ts.ParameterDeclaration {
  const { modifiers, dotDotDotToken, name, questionToken, type, initializer } = param;
  const copy = ts.factory.createParameterDeclaration(
    modifiers,
    dotDotDotToken,
    name,
    questionToken,
    type,
    initializer
  );
  ts.setTextRange(ts.setOriginalNode(copy, param), param);
  const kind = ts.SyntaxKind.MultiLineCommentTrivia;
  return ts.addSyntheticLeadingComment(copy, kind, `* @${IMPLICIT_TAG} `, false);
}
