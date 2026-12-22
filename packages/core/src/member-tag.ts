import * as ts from "typescript";

/** The tag of a tagged template: `base` in base`...`, and the member in base.member`...`. */
export interface TagParts {
  readonly base: ts.Identifier;
  readonly member?: { readonly name: string; readonly node: ts.Node };
}

/**
 * Split a tag that a macro can handle: a name, or one member of it, as
 * `tag.member` or `tag["member"]`. Undefined for any other expression.
 */
export function tagParts(tag: ts.Expression): TagParts | undefined {
  if (ts.isIdentifier(tag)) return { base: tag };
  if (ts.isPropertyAccessExpression(tag) && ts.isIdentifier(tag.expression)) {
    return { base: tag.expression, member: { name: tag.name.text, node: tag.name } };
  }
  if (
    ts.isElementAccessExpression(tag) &&
    ts.isIdentifier(tag.expression) &&
    ts.isStringLiteralLike(tag.argumentExpression)
  ) {
    const node = tag.argumentExpression;
    return { base: tag.expression, member: { name: node.text, node } };
  }
  return undefined;
}
