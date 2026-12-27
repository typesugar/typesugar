/**
 * The two syntax trees of a file: TypeScript 6's, which macros read and rewrite,
 * and 7's, which its checker is asked about. A node's counterpart is the one of
 * the same kind at the same position, under the counterpart of its parent.
 */

import * as ts from "typescript";
import { getOrCreateWeak } from "@typesugar/core";
import type { Api, Node7, Sync } from "./api.js";
import type { Failures } from "./failure.js";
import { type CommentNodes, JSDocNodes, STARTS_AT_TAG } from "./jsdoc-nodes.js";
import { isParsed } from "./lazy-file.js";

type Handle = NonNullable<Sync.Symbol["valueDeclaration"]>;

/** Kinds with another name in 7. */
const RENAMED: Record<string, string> = {
  EndOfFile: "EndOfFileToken",
  JSDocUnknownTag: "JSDocTag",
};

/** The `A.B<C>` of an `extends` or `implements`: an expression in TypeScript 6, a type in 7. */
const HERITAGE: Record<number, string> = {
  [ts.SyntaxKind.ExpressionWithTypeArguments]: "TypeReference",
  [ts.SyntaxKind.PropertyAccessExpression]: "QualifiedName",
};

/** The counterparts of the nodes of one file, as far as they were looked for. */
interface Pairs {
  readonly file7: Node7;
  readonly to7: Map<ts.Node, Node7>;
  readonly to6: Map<Node7, ts.Node>;
  isBroken?: boolean;
  /** Of a JavaScript file. */
  comments?: CommentNodes;
}

function pair({ to7, to6 }: Pairs, node: ts.Node, node7: Node7): void {
  to7.set(node, node7);
  to6.set(node7, node);
}

/** For the whole process: after an edit, both programs have most files as they were. */
const pairsOfFiles = new WeakMap<ts.SourceFile, Pairs>();

/** By the `ast` of a TypeScript 7. */
const kindsOf = new WeakMap<Api["ast"], ReturnType<typeof numbersOfKinds>>();

function numbersOfKinds(ast: Api["ast"]) {
  const kinds6 = new Map<number, ts.SyntaxKind>();
  const kinds7 = new Map<ts.SyntaxKind, number>();
  const heritage = new Map<ts.SyntaxKind, number>();
  const six = ts.SyntaxKind as unknown as Record<string, number>;
  for (const [name, kind] of Object.entries(ast.SyntaxKind)) {
    if (typeof kind !== "number" || /^(First|Last)[A-Z]/.test(name)) continue;
    const kind6 = six[RENAMED[name] ?? name];
    if (kind6 === undefined) continue;
    kinds6.set(kind, kind6);
    kinds7.set(kind6, kind);
  }
  for (const [kind6, name] of Object.entries(HERITAGE)) {
    heritage.set(Number(kind6), (ast.SyntaxKind as never)[name]);
  }
  return { kinds6, kinds7, heritage };
}

export class Nodes {
  private readonly kinds6: ReadonlyMap<number, ts.SyntaxKind>;
  private readonly kinds7: ReadonlyMap<ts.SyntaxKind, number>;
  private readonly heritage: ReadonlyMap<ts.SyntaxKind, number>;
  private readonly files = new Map<ts.SourceFile, Pairs>();
  private readonly docs: JSDocNodes;

  constructor(
    private readonly program: ts.Program,
    private readonly program7: Sync.Program,
    ast: Api["ast"],
    private readonly failures: Failures
  ) {
    ({
      kinds6: this.kinds6,
      kinds7: this.kinds7,
      heritage: this.heritage,
    } = getOrCreateWeak(kindsOf, ast, () => numbersOfKinds(ast)));
    this.docs = new JSDocNodes(ast, this.kinds6);
    // As TypeScript 6 does when it makes a checker: a macro can read a `parent` before it asks
    // anything, and the parser sets only a few. A file that isn't parsed yet is bound when it is.
    program
      .getSourceFiles()
      .filter(isParsed)
      .forEach((file) => this.bind(file));
  }

  /** TypeScript 6's number for a kind; undefined for a kind it doesn't have. */
  kindOf(node: Node7): ts.SyntaxKind | undefined {
    return this.kinds6.get(node.kind);
  }

  /** 7's number for a kind. */
  kind7Of(kind: ts.SyntaxKind): number | undefined {
    return this.kinds7.get(kind);
  }

  /**
   * The counterpart of a node, or of the one it was made from. Undefined for a node that
   * a macro made, for which TypeScript 6 has no answer either, and for one that only one
   * of the two parsers made of a syntax error, with which the command fails anyway.
   */
  of(from: ts.Node | undefined): Node7 | undefined {
    const node = from && ts.getParseTreeNode(from);
    if (!node) return undefined;
    const file = node.getSourceFile() as ts.SourceFile | undefined; // none in a tree that isn't a file's
    if (!file || (!this.files.has(file) && this.program.getSourceFile(file.fileName) !== file)) {
      const at = file ? ` at ${placeOf(file, node.pos)}` : "";
      throw this.failures.record(
        `it was asked about the ${ts.SyntaxKind[node.kind]}${at} of a tree that isn't the program's`
      );
    }
    // Its checker knows what it made from a comment, not the same node in the comment, which is
    // that node's pair below.
    const made = isJavaScript(file) && this.comments(file).madeFrom(node);
    if (made) return made;
    const pairs = this.file(file);
    const known = pairs.to7.get(node);
    if (known) return known;
    // 7 has no node for the gap in `[, x]`, and it has no type.
    if (ts.isOmittedExpression(node)) return undefined;

    // Down from the nearest ancestor that is known.
    const path: ts.Node[] = [];
    let at: ts.Node = node;
    for (; !pairs.to7.has(at); at = at.parent) path.push(at);
    let found = pairs.to7.get(at);
    for (let i = path.length - 1; found && i >= 0; i--) {
      this.pairChildren(pairs, path[i].parent, found);
      found = pairs.to7.get(path[i]);
    }
    if (found || this.isBroken(file)) return found;
    if (isUnreadComment(node)) return undefined;
    throw this.failures.record(
      `it has no counterpart of the ${ts.SyntaxKind[node.kind]} at ${placeOf(file, node.pos)}`
    );
  }

  /** The node of TypeScript 6 that an answer names. Undefined after a syntax error, as for `of`. */
  from(handle: Handle): ts.Node | undefined {
    if (this.kinds6.get(handle.kind) === ts.SyntaxKind.SourceFile) return this.fileOf(handle);
    const node7 = this.failures.ask("reading a declaration", () => handle.resolve());
    if (!node7)
      throw this.failures.record(`it names a node of ${handle.path} that it doesn't have`);
    const file = this.fileOf(handle);
    const pairs = this.file(file);
    const { to6 } = pairs;
    const known = to6.get(node7);
    if (known) return known;

    const path: Node7[] = [];
    let at: Node7 = node7;
    for (; at && !to6.has(at); at = at.parent) path.push(at);
    const source = isJavaScript(file) && this.comments(file).sourceOf(node7);
    if (source) {
      to6.set(node7, source);
      return source;
    }
    let found = at && to6.get(at);
    for (let i = path.length - 1; found && i >= 0; i--) {
      if (i > 0 && this.docs.isOnlyIn7(path[i])) continue;
      const child = this.childLike(found, path[i]);
      if (child) pair(pairs, child, path[i]);
      found = child;
    }
    if (found || this.isBroken(file)) return found;
    throw this.failures.record(
      `it names a node at ${placeOf(file, node7.pos)} that TypeScript 6 doesn't have`
    );
  }

  /** The file of a node that an answer names, without reading the node. */
  fileOf(handle: Handle): ts.SourceFile {
    const file = this.program.getSourceFileByPath(handle.path as string as ts.Path);
    if (file) return file;
    throw this.failures.record(
      `it names a declaration in ${handle.path}, which typesugar didn't load`
    );
  }

  /**
   * Whether 7 reports a syntax error in a file: the two go on after one in different ways.
   * What TypeScript 6 reports doesn't count, as it may be syntax that it doesn't know.
   */
  private isBroken(file: ts.SourceFile): boolean {
    return (this.file(file).isBroken ??= this.failures.ask(
      "reading a file's syntax errors",
      () => this.program7.getSyntacticDiagnostics(file.fileName).length > 0
    ));
  }

  /** Has the binder give a file's nodes their parents, symbols and locals, unless it has. */
  private bind(file: ts.SourceFile): void {
    const { bindSourceFile } = ts as unknown as {
      bindSourceFile(file: ts.SourceFile, options: ts.CompilerOptions): void;
    };
    bindSourceFile(file, this.program.getCompilerOptions());
  }

  /** The counterpart of a file, whose text has to be the same. */
  private file(file: ts.SourceFile): Pairs {
    const known = this.files.get(file);
    if (known) return known;
    const file7 = this.failures.ask("reading a file", () =>
      this.program7.getSourceFile(file.fileName)
    );
    if (!file7) throw this.failures.record(`it didn't load ${file.fileName}`);
    const before = pairsOfFiles.get(file);
    if (before?.file7 === file7) {
      this.files.set(file, before);
      return before;
    }
    // A declaration file comes from the disk for both; reading its text here costs more
    // than matching it does.
    const isSame = file.isDeclarationFile ? file7.end === file.end : file7.text === file.text;
    if (!isSame) throw this.failures.record(`it read another text of ${file.fileName}`);
    const to7 = new Map<ts.Node, Node7>([[file, file7]]);
    const pairs = { file7, to7, to6: new Map<Node7, ts.Node>([[file7, file]]) };
    this.files.set(file, pairs);
    pairsOfFiles.set(file, pairs);
    return pairs;
  }

  private comments(file: ts.SourceFile): CommentNodes {
    const pairs = this.file(file);
    return (pairs.comments ??= this.docs.ofFile(file, pairs.file7));
  }

  private isPair(node: ts.Node, node7: Node7): boolean {
    if (node.end !== node7.end) return false;
    const isSameKind = node.kind === this.kinds6.get(node7.kind);
    // 7 counts the space before a comment as part of it.
    if (isSameKind && (ts.isJSDoc(node) || STARTS_AT_TAG.has(node.kind))) return true;
    return node.pos === node7.pos && (isSameKind || this.heritage.get(node.kind) === node7.kind);
  }

  /** Pairs all the children at once: a file's nodes are mostly asked about together. */
  private pairChildren(pairs: Pairs, parent: ts.Node, parent7: Node7): void {
    const children7: Node7[] = [];
    const add = (child: Node7): void => {
      if (this.docs.isOnlyIn7(child)) child.forEachChild(add);
      else children7.push(child);
    };
    parent7.forEachChild(add);
    const docs7 = (parent7 as { jsDoc?: readonly Node7[] }).jsDoc;
    if (docs7) children7.push(...docs7);
    let next = 0;
    for (const child of childrenOf(parent)) {
      // The two list them in the same order, as a rule.
      const same = children7[next];
      if (same && this.isPair(child, same)) {
        next++;
        pair(pairs, child, same);
        continue;
      }
      const index = children7.findIndex((child7) => this.isPair(child, child7));
      if (index < 0) continue;
      pair(pairs, child, children7[index]);
      next = index + 1;
    }
  }

  private childLike(parent: ts.Node, node7: Node7): ts.Node | undefined {
    if (ts.isSourceFile(parent)) {
      const { statements } = parent;
      let low = 0;
      let high = statements.length - 1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        const statement = statements[middle];
        if (statement.pos === node7.pos && statement.end === node7.end) {
          return this.isPair(statement, node7) ? statement : undefined;
        }
        if (statement.pos < node7.pos || statement.end < node7.end) low = middle + 1;
        else high = middle - 1;
      }
    }
    return childrenOf(parent).find((child) => this.isPair(child, node7));
  }
}

export function isJavaScript(file: ts.SourceFile): boolean {
  return (file.flags & ts.NodeFlags.JavaScriptFile) !== 0;
}

/**
 * Is it in a comment, and not a type that 7 has to know? A few tags have no kind of their own there,
 * such as `@author`, and have no type in either. 7 doesn't read a type written as
 * `function(string): number`, and can lose others of the comment with it: in a TypeScript file,
 * where they mean nothing, that is all. For a JavaScript file, see `unreadType`.
 */
function isUnreadComment(node: ts.Node): boolean {
  const comment = ts.findAncestor(node, ts.isJSDoc);
  if (!comment) return false;
  return !ts.findAncestor(node, ts.isTypeNode) || hasFunctionType(comment);
}

function hasFunctionType(node: ts.Node): boolean {
  return ts.isJSDocFunctionType(node) || ts.forEachChild(node, hasFunctionType) === true;
}

function childrenOf(node: ts.Node): ts.Node[] {
  const children: ts.Node[] = [];
  ts.forEachChild(node, (child) => void children.push(child));
  const docs = (node as { jsDoc?: readonly ts.Node[] }).jsDoc;
  if (docs) children.push(...docs);
  return children;
}

export function placeOf(file: ts.SourceFile, position: number): string {
  const { skipTrivia } = ts as unknown as { skipTrivia(text: string, position: number): number };
  const at = skipTrivia(file.text, position);
  const { line, character } = file.getLineAndCharacterOfPosition(at);
  return `${file.fileName}:${line + 1}:${character + 1}`;
}
