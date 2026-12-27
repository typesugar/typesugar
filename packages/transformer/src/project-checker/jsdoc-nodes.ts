/**
 * The types and declarations that a JavaScript file writes in its comments. TypeScript 6 leaves them
 * in the comment: a `@property` is a tag. 7 also makes the nodes that TypeScript source would have
 * (a `PropertySignature`), which it calls reparsed, and those are what its checker knows. They
 * have the place of the tag or type they were made from.
 */

import * as ts from "typescript";
import type { Api, Node7 } from "./api.js";

const { SyntaxKind } = ts;

/** What each kind of reparsed node is made from, where that has another kind in TypeScript 6. */
const MADE_FROM: Partial<Record<string, readonly ts.SyntaxKind[]>> = {
  JSTypeAliasDeclaration: [SyntaxKind.JSDocTypedefTag, SyntaxKind.JSDocCallbackTag],
  PropertySignature: [SyntaxKind.JSDocPropertyTag, SyntaxKind.JSDocParameterTag],
  Parameter: [SyntaxKind.JSDocParameterTag, SyntaxKind.JSDocThisTag],
  TypeLiteral: [SyntaxKind.JSDocTypeLiteral],
  FunctionType: [SyntaxKind.JSDocSignature],
  // An `@overload`.
  FunctionDeclaration: [SyntaxKind.JSDocSignature],
  MethodDeclaration: [SyntaxKind.JSDocSignature],
  Constructor: [SyntaxKind.JSDocSignature],
};

/** Those that start at the tag in TypeScript 6, and at the first line about them in 7. */
export const STARTS_AT_TAG: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.JSDocTypeLiteral,
  SyntaxKind.JSDocSignature,
]);

export class JSDocNodes {
  private readonly sources = new Map<number, readonly ts.SyntaxKind[]>();
  private readonly reparsed: number;

  /** `kinds6` has TypeScript 6's number for each of 7's kinds. */
  constructor(
    ast: Api["ast"],
    private readonly kinds6: ReadonlyMap<number, ts.SyntaxKind>
  ) {
    for (const [name, kinds] of Object.entries(MADE_FROM)) {
      if (kinds) this.sources.set((ast.SyntaxKind as never)[name], kinds);
    }
    this.reparsed = ast.NodeFlags.Reparsed;
  }

  isReparsed(node: Node7): boolean {
    return (node.flags & this.reparsed) !== 0;
  }

  /** Is it reparsed, or the `x as T` that 7 makes of `/** @type {T} *\/ (x)`, whose `x` is in both? */
  isOnlyIn7(node: Node7): boolean {
    if (this.isReparsed(node)) return true;
    const kind = this.kinds6.get(node.kind);
    if (kind !== SyntaxKind.AsExpression && kind !== SyntaxKind.SatisfiesExpression) return false;
    return this.isReparsed((node as unknown as { type: Node7 }).type);
  }

  /**
   * The nodes in the comments of a file, with those that 7 made from them. It is kept as long as
   * the file, over edits of others, so nothing here may lead to a program.
   */
  ofFile(file: ts.SourceFile, file7: Node7): CommentNodes {
    const nodes = new Map<number, ts.Node[]>();
    const visit = (node: ts.Node, isInComment: boolean): void => {
      if (isInComment) add(nodes, placeIn7(node).end, node);
      for (const doc of (node as { jsDoc?: readonly ts.Node[] }).jsDoc ?? []) visit(doc, true);
      ts.forEachChild(node, (child) => visit(child, isInComment));
    };
    visit(file, false);

    const made = new Map<number, Node7[]>();
    const visit7 = (node: Node7, isInMade: boolean): void => {
      const isIn = isInMade || this.isReparsed(node);
      if (isIn) add(made, node.end, node);
      node.forEachChild((child) => visit7(child, isIn));
    };
    visit7(file7, false);

    return {
      madeFrom: (node) => {
        const { end } = placeIn7(node);
        // An overload's declaration in 7 has the name of the function, which isn't in a comment.
        if (!nodes.get(end)?.includes(node)) return undefined;
        return made.get(end)?.find((node7) => this.isMadeFrom(node, node7));
      },
      sourceOf: (node7) => nodes.get(node7.end)?.find((node) => this.isMadeFrom(node, node7)),
    };
  }

  /** Was `node7` made from `node`, or is it the same node inside one that was? They end alike. */
  private isMadeFrom(node: ts.Node, node7: Node7): boolean {
    const isAtSamePlace = placeIn7(node).pos === node7.pos;
    if (isAtSamePlace && node.kind === this.kinds6.get(node7.kind)) return true;
    return (
      (isAtSamePlace || STARTS_AT_TAG.has(node.kind)) &&
      this.isReparsed(node7) &&
      (this.sources.get(node7.kind)?.includes(node.kind) ?? false) &&
      !hasLostName(node, node7)
    );
  }
}

export interface CommentNodes {
  /** What 7 made from a node of a comment, if anything. */
  madeFrom(node: ts.Node): Node7 | undefined;
  /** The node of a comment that 7 made a node from. */
  sourceOf(node7: Node7): ts.Node | undefined;
}

/** What 7 makes from an `@overload` or a `@this` is at the tag's name. */
function placeIn7(node: ts.Node): ts.TextRange {
  if (ts.isJSDocThisTag(node)) return node.tagName;
  return isJSDocOverload(node) ? (node.parent as ts.JSDocOverloadTag).tagName : node;
}

/**
 * Does 7 have no name for what `node` names? In `@property {function(): void} done` it stops reading
 * at the bracket, and goes on with a property without a name.
 */
function hasLostName(node: ts.Node, node7: Node7): boolean {
  const textOf = (of: unknown) => (of as { name?: { text?: string } }).name?.text;
  return textOf(node7) === "" && textOf(node) !== "";
}

export function isJSDocOverload(node: ts.Node): boolean {
  return ts.isJSDocSignature(node) && ts.isJSDocOverloadTag(node.parent);
}

function add<Node>(to: Map<number, Node[]>, end: number, node: Node): void {
  const others = to.get(end);
  if (others) others.push(node);
  else to.set(end, [node]);
}
