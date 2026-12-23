/**
 * The literal arguments of a JSDoc macro tag: `/** @cfgAttr("debug") *\/`.
 *
 * A tag is text the user wrote in a comment, so nothing type-checks it. It can
 * hold string, number and boolean literals, and objects and lists of them;
 * anything else is a {@link JSDocTagArguments.problem}, never evaluated. The
 * text is scanned with TypeScript's scanner and the literals are built with
 * the node factory.
 *
 * This is a reading of the tag in the source (CLAUDE.md, "derive from the
 * declaration"): nothing in it comes from a macro.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";

export interface JSDocTagArguments {
  /** The arguments, as synthetic literals. Empty with no list, or with a problem. */
  readonly args: readonly ts.Expression[];
  /** Was an argument list written, `@effect(...)` rather than `@effect` or prose? */
  readonly written: boolean;
  /** Where the list ends in the file, after its `)`. */
  readonly end?: number;
  /**
   * What a tag can't hold, and a node at its place in the file to report it at.
   * `reason` is the message without its general advice, for a caller with a better one.
   */
  readonly problem?: { readonly message: string; readonly reason?: string; readonly at: ts.Node };
}

/**
 * Is `decorator` the one made from a JSDoc tag, for a macro that gives the two
 * forms a different meaning? It has the tag's place in the file, and a
 * synthetic expression.
 */
export function isJSDocTagDecorator(decorator: ts.Decorator): boolean {
  return !isSyntheticNode(decorator) && isSyntheticNode(decorator.expression);
}

/**
 * Is `decorator` made from a JSDoc tag with no list directly after its name,
 * `@effect Clears the cache.`? For a macro whose name is also a word people
 * write in documentation.
 */
export function isJSDocTagWithoutList(decorator: ts.Decorator, file: ts.SourceFile): boolean {
  return (
    isJSDocTagDecorator(decorator) &&
    !/^@[^\s(]+\(/.test(file.text.slice(decorator.pos, decorator.end))
  );
}

const NONE: JSDocTagArguments = { args: [], written: false };

/**
 * Read the argument list that directly follows the name of `tag`. Text after
 * the list is description. A list after a space, `@pure (no input or output)`,
 * may be description too: it is an argument list only when it reads as one.
 *
 * It reads the comment and not `tag.comment`, which has the text without its
 * positions, and stops at an `@` even in a string.
 */
export function readJSDocTagArguments(tag: ts.JSDocTag): JSDocTagArguments {
  let comment: ts.Node | undefined = tag.parent;
  while (comment && comment.kind !== ts.SyntaxKind.JSDoc) comment = comment.parent;
  let root: ts.Node | undefined = comment;
  while (root && !ts.isSourceFile(root)) root = root.parent;
  if (!comment || !root || tag.pos < 0) return NONE;

  const { text } = root;
  const start = tag.tagName.end;
  const reader = new ArgumentReader(tag.tagName.text, text, start, comment.end - "*/".length);
  if (!reader.at(ts.SyntaxKind.OpenParenToken)) return NONE;
  const spaced = text[start] !== "(";
  try {
    const args = reader.list(ts.SyntaxKind.CloseParenToken);
    return { args, written: true, end: reader.tokenEnd };
  } catch (error) {
    if (!(error instanceof NotLiteral)) throw error;
    if (spaced) return NONE;
    const at = ts.setTextRange(ts.factory.createIdentifier(""), error);
    // So that `getSourceFile()` finds the file.
    (at as { parent: ts.Node }).parent = tag;
    return {
      args: [],
      written: true,
      problem: { message: error.message, reason: error.reason, at },
    };
  }
}

class NotLiteral {
  constructor(
    readonly message: string,
    readonly pos: number,
    readonly end: number,
    readonly reason?: string
  ) {}
}

class ArgumentReader {
  private readonly scanner: ts.Scanner;
  private invalid = false;

  constructor(
    private readonly tagName: string,
    private readonly text: string,
    private readonly start: number,
    private readonly end: number
  ) {
    this.scanner = ts.createScanner(
      ts.ScriptTarget.Latest,
      /* skipTrivia */ true,
      ts.LanguageVariant.Standard,
      text,
      () => (this.invalid = true),
      start,
      end - start
    );
    this.next();
  }

  at(kind: ts.SyntaxKind): boolean {
    return this.scanner.getToken() === kind;
  }

  get tokenEnd(): number {
    return this.scanner.getTokenEnd();
  }

  private next(): void {
    this.invalid = false;
    this.scanner.scan();
    // The `*` a line of the comment starts with is not part of the tag.
    while (this.at(ts.SyntaxKind.AsteriskToken) && this.scanner.hasPrecedingLineBreak()) {
      this.scanner.scan();
    }
  }

  /** The values up to `close`, from the bracket that opens the list. */
  list(close: ts.SyntaxKind): ts.Expression[] {
    const values: ts.Expression[] = [];
    this.elements(close, () => values.push(this.value()));
    return values;
  }

  private elements(close: ts.SyntaxKind, element: () => void): void {
    this.next();
    while (!this.at(close)) {
      element();
      if (this.at(ts.SyntaxKind.CommaToken)) this.next();
    }
    // The last list has no token after it that matters.
    if (close !== ts.SyntaxKind.CloseParenToken) this.next();
  }

  private value(): ts.Expression {
    const { scanner } = this;
    const start = scanner.getTokenStart();
    const value = this.literal(start);
    // `"a" + b`: the literal is only the start of an expression.
    if (!this.atEndOfValue()) this.fail(start);
    return value;
  }

  private atEndOfValue(): boolean {
    return (
      this.at(ts.SyntaxKind.CommaToken) ||
      this.at(ts.SyntaxKind.CloseParenToken) ||
      this.at(ts.SyntaxKind.CloseBracketToken) ||
      this.at(ts.SyntaxKind.CloseBraceToken)
    );
  }

  private literal(start: number): ts.Expression {
    const { scanner } = this;
    const { factory } = ts;
    switch (scanner.getToken()) {
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral: {
        // A line break in backticks would bring the comment's ` * ` with it.
        const source = scanner.getTokenText();
        if (scanner.isUnterminated() || this.invalid || /[\r\n]/.test(source)) this.fail(start);
        return this.take(factory.createStringLiteral(scanner.getTokenValue()));
      }
      case ts.SyntaxKind.MinusToken: {
        this.next();
        if (!this.at(ts.SyntaxKind.NumericLiteral)) this.fail(start);
        return factory.createPrefixUnaryExpression(
          ts.SyntaxKind.MinusToken,
          this.number(start) as ts.NumericLiteral
        );
      }
      case ts.SyntaxKind.NumericLiteral:
        return this.number(start);
      case ts.SyntaxKind.TrueKeyword:
        return this.take(factory.createTrue());
      case ts.SyntaxKind.FalseKeyword:
        return this.take(factory.createFalse());
      case ts.SyntaxKind.OpenBracketToken:
        return factory.createArrayLiteralExpression(this.list(ts.SyntaxKind.CloseBracketToken));
      case ts.SyntaxKind.OpenBraceToken: {
        const properties: ts.PropertyAssignment[] = [];
        this.elements(ts.SyntaxKind.CloseBraceToken, () => properties.push(this.property()));
        return factory.createObjectLiteralExpression(properties);
      }
      default:
        return this.fail(start);
    }
  }

  private number(start: number): ts.Expression {
    if (this.invalid) this.fail(start);
    return this.take(ts.factory.createNumericLiteral(this.scanner.getTokenValue()));
  }

  private property(): ts.PropertyAssignment {
    const { scanner } = this;
    const { factory } = ts;
    const start = scanner.getTokenStart();
    const value = scanner.getTokenValue();
    let name: ts.PropertyName;
    // Any word may be a key, `default` too.
    if (scanner.isIdentifier() || scanner.isReservedWord()) name = factory.createIdentifier(value);
    else if (this.invalid || scanner.isUnterminated()) return this.fail(start);
    else if (this.at(ts.SyntaxKind.StringLiteral)) name = factory.createStringLiteral(value);
    else if (this.at(ts.SyntaxKind.NumericLiteral)) name = factory.createNumericLiteral(value);
    else return this.fail(start);
    this.next();
    if (!this.at(ts.SyntaxKind.ColonToken)) this.fail(start);
    this.next();
    return factory.createPropertyAssignment(name, this.value());
  }

  private take<T extends ts.Expression>(literal: T): T {
    this.next();
    return literal;
  }

  /** Report the expression that starts at `start`, or the list when it has no end. */
  private fail(start: number): never {
    const { scanner, tagName } = this;
    const opening = new Set([
      ts.SyntaxKind.OpenParenToken,
      ts.SyntaxKind.OpenBracketToken,
      ts.SyntaxKind.OpenBraceToken,
    ]);
    const closing = new Set([
      ts.SyntaxKind.CloseParenToken,
      ts.SyntaxKind.CloseBracketToken,
      ts.SyntaxKind.CloseBraceToken,
    ]);
    scanner.resetTokenState(start);
    let end = start;
    let depth = 0;
    for (;;) {
      this.next();
      const token = scanner.getToken();
      if (token === ts.SyntaxKind.EndOfFileToken || scanner.isUnterminated()) {
        throw new NotLiteral(
          `The argument list of @${tagName} doesn't end in this comment. Close it with ")".`,
          this.start - tagName.length - 1,
          this.start
        );
      }
      if (depth === 0 && (token === ts.SyntaxKind.CommaToken || closing.has(token))) break;
      if (opening.has(token)) depth++;
      else if (closing.has(token)) depth--;
      else if (token === ts.SyntaxKind.TemplateHead) {
        // To the end of the template: its text isn't tokens.
        this.skipTemplate();
      }
      end = scanner.getTokenEnd();
    }
    const written = this.text.slice(start, end);
    const problem = !written
      ? "an argument is missing"
      : `\`${written.replace(/\s*\n\s*\*?\s*/g, " ")}\` isn't one`;
    const isName = /^[A-Za-z_$][\w$.-]*$/.test(written);
    const quote =
      isName && written !== "null" && written !== "undefined"
        ? ` If it is text, quote it: "${written}".`
        : "";
    const reason =
      `A JSDoc tag can pass only string, number and boolean literals, and objects and lists of them, ` +
      `and ${problem}.`;
    throw new NotLiteral(
      `${reason}${quote} For any other expression, write @${tagName} as a decorator on a class ` +
        `or class member, or use a function call.`,
      start,
      written ? end : start + 1,
      reason
    );
  }

  /** From a template's head to its tail, over the expressions in it. */
  private skipTemplate(): void {
    const { scanner } = this;
    let braces = 0;
    for (;;) {
      this.next();
      const token = scanner.getToken();
      if (token === ts.SyntaxKind.EndOfFileToken) return;
      if (token === ts.SyntaxKind.OpenBraceToken) braces++;
      else if (token === ts.SyntaxKind.TemplateHead) this.skipTemplate();
      else if (token === ts.SyntaxKind.CloseBraceToken && braces-- === 0) {
        braces = 0;
        const rest = scanner.reScanTemplateToken(/* isTaggedTemplate */ false);
        if (rest === ts.SyntaxKind.TemplateTail || scanner.isUnterminated()) return;
      }
    }
  }
}
