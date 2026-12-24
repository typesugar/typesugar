/**
 * TS9232 for `match(value, { key: handler })`, and the fix that writes it as
 * the chain `match(value).case(…).then(…)` (PEP-070).
 *
 * The macro has already worked out what the handlers match on. The fix is
 * there only where both forms give the same result; elsewhere the help line
 * says what is in the way, and shows an arm to write by hand.
 */

import * as ts from "typescript";
import {
  assignmentTargets,
  forEachDescendant,
  indentAt,
  isProgramFile,
  isSyntheticNode,
  joinTouchingEdits,
  moduleSpecifierLiteral,
  newLineOf,
  printFixNode,
  reportRetiredForm,
  usesOf,
  type DiagnosticFix,
  type FixEdit,
  type MacroContext,
} from "@typesugar/core";
import { constantOf } from "./match-constant-names.js";
import { resolveExtractor } from "./match-extractors.js";
import { isIdentifierName } from "./match.js";

const f = ts.factory;

/** One handler, as the macro understood it. */
export interface HandlerArm {
  node: ts.ObjectLiteralElementLike;
  /** The tags it takes. Undefined for `_`. */
  tags?: ts.Expression[];
}

/** What the macro knows of a call that it dispatches itself. */
export interface HandlerDispatch {
  arms: readonly HandlerArm[];
  /** The property the tags are values of. None when they are the value itself. */
  discriminant?: string;
  /** Is `field` sure to be there in each value that `arm` takes? */
  isSure: (arm: HandlerArm, field: string) => boolean;
  /** The handlers without `_` take every value, by the type it has at the call. */
  isCovered: boolean;
  /** The same for arms with these patterns, as the chain sees it. */
  covers: (patterns: readonly ts.Expression[]) => boolean;
  /** Does the type at the call leave out cases: those of a wider declaration, or that a handler names? */
  leavesOut: boolean;
}

/** Why there is no fix, and the handler it is about. */
interface Obstacle {
  why: string;
  arm?: HandlerArm;
}

interface ChainFix extends DiagnosticFix {
  /** Why the fix isn't safe. */
  doubt?: string;
}

/** Report the call; `dispatch` is why there is none when the runtime dispatches it. */
export function reportHandlerForm(
  ctx: MacroContext,
  call: ts.CallExpression,
  dispatch: HandlerDispatch | string
): void {
  if (isSyntheticNode(call)) return;
  const found: Obstacle | ChainFix =
    typeof dispatch === "string"
      ? { why: dispatch }
      : // Not in a file whose text was rewritten: the checker's file is then another one.
        isProgramFile(ctx)
        ? chainFix(ctx, call, dispatch)
        : { why: "This file was rewritten before it was checked" };
  reportRetiredForm(ctx, call.expression, {
    form: "`match(value, { … })`",
    instead: "write `match(value).case(…).then(…)`",
    ...("why" in found
      ? { help: `${found.why}. By hand: ${example(ctx, call, dispatch, found.arm)}` }
      : {
          fix: found,
          help: `The fix is only offered: ${found.doubt}.`,
        }),
  });
}

/** The arm to write for `arm`, or for the first handler. */
function example(
  ctx: MacroContext,
  call: ts.CallExpression,
  dispatch: HandlerDispatch | string,
  arm: HandlerArm | undefined
): string {
  const print = (e: ts.Expression) => printFixNode(e, ctx.sourceFile);
  if (typeof dispatch === "string") {
    const tag = f.createStringLiteral("a");
    return (
      `\`.case(${print(tag)}).then(…)\` for a value that is the tag, ` +
      `\`.case(${print(tagPattern(ctx.sourceFile, "kind", tag, []))}).as(v).then(…)\` for one with a property that is.`
    );
  }
  arm ??= dispatch.arms[0];
  if (!arm) return "`.else(…)`.";
  const handler = handlerOf(arm.node);
  const parameter = handler && isFunction(handler) ? handler.parameters[0] : undefined;
  const isNamed = parameter && ts.isIdentifier(parameter.name) && parameter.name.text !== "_";
  const name = isNamed ? parameter.name.getText() : freeName(ctx, call, "v");
  const isBound = parameter !== undefined || (handler && ts.isIdentifier(handler));
  if (!arm.tags) return isBound ? `\`.case(${name}).then(…)\`.` : "`.else(…)`.";
  const patterns = arm.tags.map((tag) =>
    print(
      dispatch.discriminant === undefined
        ? tag
        : tagPattern(ctx.sourceFile, dispatch.discriminant, tag, [])
    )
  );
  if (patterns.length === 0) return "leave it out.";
  return `\`.case(${patterns.join(").or(")})${isBound ? `.as(${name})` : ""}.then(…)\`.`;
}

const isFunction = (e: ts.Node): e is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(e) || ts.isFunctionExpression(e);

function handlerOf(node: ts.ObjectLiteralElementLike): ts.Expression | undefined {
  if (ts.isPropertyAssignment(node)) return node.initializer;
  return ts.isShorthandPropertyAssignment(node) ? node.name : undefined;
}

/** `{ kind: "circle", r }`. A pattern takes a name or a string as its key. */
function tagPattern(
  sf: ts.SourceFile,
  discriminant: string,
  tag: ts.Expression,
  fields: readonly ts.ObjectLiteralElementLike[]
): ts.Expression {
  const key = isIdentifierName(discriminant)
    ? discriminant
    : inFileStyle(sf, f.createStringLiteral(discriminant));
  return f.createObjectLiteralExpression([f.createPropertyAssignment(key, tag), ...fields]);
}

/** `preferred`, or that with a number, where it means nothing at the call. */
function freeName(ctx: MacroContext, call: ts.CallExpression, preferred: string): string {
  const isTaken = (name: string) =>
    ctx.typeChecker.resolveName(name, call, ts.SymbolFlags.Value, /*excludeGlobals*/ false);
  let name = preferred;
  for (let n = 2; isTaken(name); n++) name = `${preferred}${n}`;
  return name;
}

// ============================================================================
// The arm for one handler
// ============================================================================

interface Arm {
  patterns: ts.Expression[];
  /** The links before `.then(`; with `.else`, there is no `.then`. */
  links: string;
  isElse: boolean;
  body: ts.Expression;
  /** What the body is called with: a function's name is its handler's body. */
  argument: string;
  /** The body's start: after `=>`. Undefined for a name. */
  arrowEnd?: number;
}

function armOf(
  ctx: MacroContext,
  call: ts.CallExpression,
  { discriminant, isSure }: HandlerDispatch,
  arm: HandlerArm
): Arm | string {
  const { sourceFile: sf } = ctx;
  const { tags } = arm;
  const key = `\`${arm.node.name!.getText()}\``;
  if (tags?.length === 0) return `No value gets the handler ${key}`;
  if (tags?.some(ts.isVoidExpression)) return "A pattern doesn't take a missing tag";
  const handler = handlerOf(arm.node);
  const patternsWith = (fields: readonly ts.ObjectLiteralElementLike[]) =>
    (tags ?? []).map((tag) => {
      const literal = inFileStyle(sf, tag);
      return discriminant === undefined ? literal : tagPattern(sf, discriminant, literal, fields);
    });
  // `0xff` as it is written.
  const digits = ts.isNumericLiteral(arm.node.name!) ? arm.node.name.getText() : undefined;
  const asWritten = (node: ts.Expression): ts.Expression =>
    digits !== undefined && ts.isNumericLiteral(node)
      ? f.createNumericLiteral(digits)
      : ts.visitEachChild(node, (n) => asWritten(n as ts.Expression), undefined);
  const linksOf = (patterns: readonly ts.Expression[], name?: string) =>
    tags
      ? `.case(${patterns.map((p) => printFixNode(asWritten(p), sf)).join(").or(")})` +
        (name === undefined ? "" : `.as(${name})`)
      : name === undefined
        ? ""
        : `.case(${name})`;

  if (handler && ts.isIdentifier(handler)) {
    const name = freeName(ctx, call, tags ? "c" : "v");
    const patterns = patternsWith([]);
    const links = linksOf(patterns, name);
    return { patterns, links, isElse: false, body: handler, argument: `(${name})` };
  }
  if (!handler || !ts.isArrowFunction(handler) || ts.isBlock(handler.body)) {
    return `The handler ${key} has statements, and \`.then(…)\` takes an expression`;
  }
  const [parameter, second] = handler.parameters;
  if (
    second ||
    handler.modifiers ||
    handler.typeParameters ||
    handler.type ||
    parameter?.type ||
    parameter?.initializer ||
    parameter?.dotDotDotToken ||
    readsOwnContext(handler.body)
  ) {
    return `The handler ${key} is more than a parameter and an expression`;
  }
  const { body } = handler;
  const arrowEnd = handler.equalsGreaterThanToken.end;
  const result = (fields: readonly ts.ObjectLiteralElementLike[], name?: string): Arm => {
    const patterns = patternsWith(fields);
    const isElse = !tags && name === undefined;
    return { patterns, links: linksOf(patterns, name), isElse, body, argument: "", arrowEnd };
  };
  if (!parameter) return result([]);

  const { name: target } = parameter;
  const fields = ts.isIdentifier(target) ? undefined : [...target.elements].filter(isPlainField);
  if (fields) {
    const isPlain =
      ts.isObjectBindingPattern(target) &&
      fields.length === target.elements.length &&
      // A tag is tested, so it can't be bound too, and `.or()` binds nothing.
      (fields.length === 0 || tags?.length === 1) &&
      fields.every((b) => fieldOf(b) !== discriminant && isSure(arm, fieldOf(b)));
    if (!isPlain) return `A pattern can't take the parameter of ${key} apart the same way`;
  }
  const names: readonly Named[] = fields ?? [parameter as Named];
  const isRead = (n: Named) => usesOf(ctx, n).length > 0;
  const written = new Set<ts.Node>();
  forEachDescendant(body, (n) => assignmentTargets(n).forEach((t) => written.add(t)));
  for (const named of names) {
    const { text } = named.name;
    if (usesOf(ctx, named).some((use) => written.has(use))) {
      return `The handler ${key} assigns to \`${text}\`, and an arm's names are constants`;
    }
    // The name in `{ r }` always binds. In `{ radius: r }` it is a pattern of its own.
    const isRenamed = ts.isBindingElement(named) && named.propertyName !== undefined;
    const binds = fields && !isRenamed ? text !== "_" : bindsInPattern(ctx, call, text);
    if (!binds && (isRead(named) || (isRenamed && text !== "_"))) {
      return `\`${text}\` means something else in a pattern`;
    }
  }
  if (!fields) return result([], isRead(names[0]) ? names[0].name.text : undefined);
  return result(
    fields.map(({ name, propertyName }) => {
      if (!propertyName) return f.createShorthandPropertyAssignment(name.text);
      const from = ts.isIdentifier(propertyName)
        ? propertyName.text
        : inFileStyle(sf, propertyName);
      return f.createPropertyAssignment(from, f.createIdentifier(name.text));
    })
  );
}

type Named = ts.Declaration & { readonly name: ts.Identifier };

type PlainField = ts.BindingElement & {
  name: ts.Identifier;
  propertyName?: ts.Identifier | ts.StringLiteral;
};

/** `r`, `radius: r` or `"the radius": r`. */
function isPlainField(e: ts.ArrayBindingElement): e is PlainField {
  return (
    ts.isBindingElement(e) &&
    ts.isIdentifier(e.name) &&
    !e.initializer &&
    !e.dotDotDotToken &&
    (!e.propertyName || ts.isIdentifier(e.propertyName) || ts.isStringLiteral(e.propertyName))
  );
}

const fieldOf = (e: PlainField): string => (e.propertyName ?? e.name).text;

/** A string in the file's quotes, with its letters as they are. */
function inFileStyle<E extends ts.Expression>(sf: ts.SourceFile, literal: E): E | ts.StringLiteral {
  if (!ts.isStringLiteral(literal)) return literal;
  return ts.setEmitFlags(moduleSpecifierLiteral(sf, literal.text), ts.EmitFlags.NoAsciiEscaping);
}

/** `this` or `arguments`, but not that of a function inside `node`. */
function readsOwnContext(node: ts.Node): boolean {
  if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (ts.isIdentifier(node) && node.text === "arguments") return true;
  if (ts.isClassLike(node) || (ts.isFunctionLike(node) && !ts.isArrowFunction(node))) return false;
  return ts.forEachChild(node, readsOwnContext) === true;
}

/** Does `name`, written as a pattern at `call`, bind a new name, with no warning? */
function bindsInPattern(ctx: MacroContext, call: ts.CallExpression, name: string): boolean {
  if (["_", "undefined", "NaN", "Infinity"].includes(name)) return false;
  const { Value, Type, Alias } = ts.SymbolFlags;
  const symbol = ctx.typeChecker.resolveName(name, call, Value | Type | Alias, false);
  if (!symbol) return true;
  if (constantOf(ctx.typeChecker, symbol, call)) return false;
  // An extractor without arguments, such as `None`.
  return !symbol.declarations?.some((d) => {
    const own = ts.getNameOfDeclaration(d);
    return own && ts.isIdentifier(own) && resolveExtractor(ctx, own)?.zeroArg;
  });
}

// ============================================================================
// The whole call
// ============================================================================

function chainFix(
  ctx: MacroContext,
  call: ts.CallExpression,
  dispatch: HandlerDispatch
): ChainFix | Obstacle {
  const { sourceFile: sf } = ctx;
  const [value, handlers] = call.arguments as unknown as [ts.Expression, ts.Expression];
  const fallback = dispatch.arms.findIndex((a) => !a.tags);
  if (dispatch.arms.length === 0) return { why: "It has no handlers" };
  if (call.typeArguments) return { why: "The chain takes no type arguments" };
  if (fallback >= 0 && fallback < dispatch.arms.length - 1) {
    return { why: "`_` isn't the last handler", arm: dispatch.arms[fallback] };
  }
  const arms: Arm[] = [];
  const kept: HandlerArm[] = [];
  const taken = new Set<string>();
  for (const arm of dispatch.arms) {
    // A value goes to the first arm that takes it.
    const isFirst = (tag: ts.Expression) => !taken.has(printFixNode(tag, sf));
    const own = { ...arm, tags: arm.tags?.filter(isFirst) };
    if (arm.tags?.length && own.tags?.length === 0) continue;
    own.tags?.forEach((tag) => taken.add(printFixNode(tag, sf)));
    const written = armOf(ctx, call, dispatch, own);
    if (typeof written === "string") return { why: written, arm };
    arms.push(written);
    kept.push(own);
  }
  const isCovered = dispatch.covers(arms.flatMap((a) => a.patterns));
  if (fallback < 0 && !(dispatch.isCovered && isCovered)) {
    return { why: "The chain can't tell that this is every case, and needs an `.else(…)`" };
  }
  if (suspends(value, ts.isYieldExpression)) return { why: "A chain can't have a `yield`" };
  const results = arms.map((a) => resultType(ctx, a));
  /** In a chain, an arm's value isn't checked against the type that the match goes to. */
  const hasOwnType = ({ body }: Arm, i: number) => {
    const members = results[i] ? unionMembers(results[i]) : [];
    const isDeclared = ts.isIdentifier(body) || ts.isPropertyAccessExpression(body);
    return (
      members.length > 0 &&
      members.every(
        (t) =>
          isPrimitive(t) ||
          t.flags & ts.TypeFlags.Any ||
          (isDeclared && t.flags & ts.TypeFlags.Object)
      )
    );
  };
  // The chain's own function is then async, and unwraps a promise that an arm gives.
  if (
    suspends(value, ts.isAwaitExpression) &&
    !results.every((t) => t && unionMembers(t).every(isPrimitive))
  ) {
    return { why: "The chain would also wait for the result of its arm, as the value has `await`" };
  }
  const edits = chainEdits(sf, call, value, handlers, dispatch.arms, kept, arms);
  if (typeof edits === "string") return { why: edits };
  const label = labelOf(call);
  const doubt =
    dispatch.leavesOut || (fallback >= 0 && isCovered)
      ? "the value's type here leaves out some cases, and the chain doesn't test for those. If the value " +
        "can be one of them all the same, such as after a change in a callback, the result differs"
      : label
        ? `the block \`${label}:\` decides what this result is used for`
        : endsHere(ctx, call, results, arms.every(hasOwnType))
          ? isOffDirective(sf, kept)
            ? "a comment such as `eslint-disable-next-line` is about one line, and the arms get lines of their own"
            : undefined
          : "the chain can have another type (`1 | 2` for `number`), and other code may take its type " +
            "from this result. Check that code after the fix";
  return {
    id: "handlers-to-chain",
    description: "Write the handlers as the arms of a chain",
    preferred: true,
    safe: doubt === undefined,
    doubt,
    edits,
  };
}

/** Does an arm leave the line that a comment for a linter or a compiler is about? */
function isOffDirective(sf: ts.SourceFile, arms: readonly HandlerArm[]): boolean {
  const lines = sf.getLineStarts();
  return arms.some(({ node }) => {
    const start = node.getStart(sf);
    // An arm on a line of its own keeps it.
    if (sf.text.slice(node.pos, start).includes("\n")) return false;
    const { line } = sf.getLineAndCharacterOfPosition(start);
    const around = sf.text.slice(lines[Math.max(line - 1, 0)], lines[line + 1]);
    return /\/[/*].*(disable|ignore|expect)/.test(around);
  });
}

/** The edits of the chain, or why a comment has no place in it. */
function chainEdits(
  sf: ts.SourceFile,
  call: ts.CallExpression,
  value: ts.Expression,
  handlers: ts.Expression,
  handlerArms: readonly HandlerArm[],
  kept: readonly HandlerArm[],
  arms: readonly Arm[]
): FixEdit[] | string {
  const { text } = sf;
  const all = handlerArms.map((a) => a.node);
  const nodes = kept.map((a) => a.node);
  const nl = newLineOf(sf);
  const edits: FixEdit[] = [];
  const edit = (start: number, end: number, newText: string) =>
    edits.push({ file: sf.fileName, start, end, newText });
  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line;
  const lost = "A comment has no place in the chain";
  const startsLine = (n: ts.Node) => {
    const start = n.getStart(sf);
    return sf.getLineAndCharacterOfPosition(start).character === indentAt(sf, start).length;
  };
  const outer = indentAt(sf, call.getStart(sf));
  const first = nodes.find(startsLine);
  const written = first && indentAt(sf, first.getStart(sf));
  // With the braces on lines of their own, the handlers are one level deeper than the arms.
  const braces = indentAt(sf, handlers.getStart(sf));
  const isDeep = written?.startsWith(braces) && startsLine(handlers) && braces !== outer;
  const own = isDeep ? braces : (written ?? outer + (outer.includes("\t") ? "\t" : "  "));
  /** How much each line of the handlers moves to the left. */
  const extra = isDeep ? written!.slice(braces.length) : "";
  const moved = (lines: string) => lines.replaceAll(`\n${braces}${extra}`, `\n${braces}`);
  const indentOf = (n: ts.Node) =>
    startsLine(n) ? moved(`\n${indentAt(sf, n.getStart(sf))}`).slice(1) : own;
  /** What is between two arms: the author's lines, or a line break. */
  const between = (trivia: string) =>
    trivia.includes("\n")
      ? moved(trivia.replace(/^[ \t]+(?=\r?\n)/, ""))
      : nl + own + (trivia.trim() && `${trivia.trim()} `);

  // `match(s, {…}).trim()`: the method is the result's, not a link of the chain.
  const { parent } = call;
  const isOperand =
    (ts.isPropertyAccessExpression(parent) ||
      ts.isElementAccessExpression(parent) ||
      ts.isCallExpression(parent)) &&
    parent.expression === call;
  if (isOperand) {
    const start = call.getStart(sf);
    const statement = ts.findAncestor(call, ts.isStatement);
    // Without semicolons, a line that starts with `(` goes on from the one before.
    if (statement?.getStart(sf) === start) return "The statement would start with `(`";
    edit(start, start, "(");
  }

  const argumentsStart = call.arguments.pos;
  if (/^\s+$/.test(text.slice(argumentsStart, value.getStart(sf)))) {
    edit(argumentsStart, value.getStart(sf), "");
  }
  const brace = handlers.getStart(sf);
  if (commentsIn(sf, value.end, brace).length > 0) return lost;
  edit(
    value.end,
    nodes[0].getStart(sf),
    `)${between(text.slice(brace + 1, nodes[0].getStart(sf)))}`
  );

  for (const [i, node] of all.entries()) {
    if (nodes.includes(node)) continue;
    // Only what is on the line of the arm before it stays.
    const start = nodes.includes(all[i - 1]) ? node.getStart(sf) : node.pos;
    const comments = commentsIn(sf, node.pos, all[i + 1]?.getStart(sf) ?? handlers.end);
    if (comments.some((c) => c.start >= start || lineOf(c.start) !== lineOf(node.pos))) return lost;
  }
  for (const [i, arm] of arms.entries()) {
    const node = nodes[i];
    const next = nodes.at(i + 1);
    const { body, arrowEnd } = arm;
    let start = body.getStart(sf);
    let { end } = body;
    let close = `${arm.argument})`;
    if (commentsIn(sf, node.getStart(sf), arrowEnd ?? start).length > 0) return lost;
    const lead = arrowEnd === undefined ? "" : text.slice(arrowEnd, start);
    const isBroken = lead.includes("\n");
    if (/\S/.test(lead) || (isBroken && lineOf(start) !== lineOf(end))) {
      // The body keeps the line it starts on, and the comment before it.
      start = arrowEnd! + /^[ \t]*/.exec(lead)![0].length;
      if (isBroken) close = nl + indentOf(node) + close;
    } else if (ts.isParenthesizedExpression(body)) {
      const inner = body.expression;
      const isList =
        ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.CommaToken;
      const innerStart = inner.getStart(sf);
      const comments = [...commentsIn(sf, start, innerStart), ...commentsIn(sf, inner.end, end)];
      if (!isList && comments.length === 0) [start, end] = [innerStart, inner.end];
    }
    if (extra) {
      forEachLineStart(sf, start, end, (pos) => {
        if (text.startsWith(braces + extra, pos)) {
          edit(pos + braces.length, pos + braces.length + extra.length, "");
        }
      });
    }
    if (next) {
      // The handler after this one, which may have no arm.
      const following = all[all.indexOf(node) + 1];
      const lines = text.slice(following.pos, following.getStart(sf));
      close += text.slice(body.end, following.pos - 1) + between(lines);
      edit(end, next.getStart(sf), close);
    } else {
      edit(end, call.end, close + (isOperand ? ")" : ""));
      const comments = commentsIn(sf, body.end, call.end);
      if (comments.length > 0) {
        // They stay on the line, after the `;`: a linter's directive is about that line.
        const [rest] = /^;?[ \t]*(?=\r?\n|$)/.exec(text.slice(call.end)) ?? [];
        if (rest === undefined) return lost;
        if (comments.some((c) => lineOf(c.start) !== lineOf(body.end))) return lost;
        const at = call.end + (rest.startsWith(";") ? 1 : 0);
        edit(at, at, comments.map((c) => ` ${text.slice(c.start, c.end)}`).join(""));
      }
    }
    edit(node.getStart(sf), start, `${arm.links}${arm.isElse ? ".else(" : ".then("}`);
  }
  return joinTouchingEdits(edits);
}

/** Call `visit` for each line that starts between two positions, but not inside a template or a string. */
function forEachLineStart(
  sf: ts.SourceFile,
  start: number,
  end: number,
  visit: (pos: number) => void
): void {
  const texts: ts.Node[] = [];
  forEachDescendant(sf, (n) => {
    if (n.end < start || n.pos > end) return false;
    if (ts.isStringLiteralLike(n) || ts.isTemplateLiteralToken(n) || ts.isJsxText(n)) texts.push(n);
  });
  for (const pos of sf.getLineStarts()) {
    const isText = texts.some((n) => n.getStart(sf) < pos && pos < n.end);
    if (pos > start && pos < end && !isText) visit(pos);
  }
}

/** The comments between two tokens. */
function commentsIn(
  sf: ts.SourceFile,
  start: number,
  end: number
): Array<{ start: number; end: number }> {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    /*skipTrivia*/ false,
    sf.languageVariant,
    sf.text,
    undefined,
    start,
    end - start
  );
  const comments = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (
      kind === ts.SyntaxKind.SingleLineCommentTrivia ||
      kind === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      comments.push({ start: scanner.getTokenStart(), end: scanner.getTokenEnd() });
    }
  }
  return comments;
}

/** Does the function that `node` is in wait there, by an `await` or a `yield`? */
function suspends(node: ts.Node, isWait: (n: ts.Node) => boolean): boolean {
  if (isWait(node)) return true;
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  return ts.forEachChild(node, (n) => suspends(n, isWait)) === true;
}

// ============================================================================
// The type of the result
// ============================================================================

const unionMembers = (t: ts.Type): readonly ts.Type[] => (t.isUnion() ? t.types : [t]);

const { StringLike, NumberLike, BigIntLike, BooleanLike, ESSymbolLike } = ts.TypeFlags;
const PRIMITIVE =
  StringLike |
  NumberLike |
  BigIntLike |
  BooleanLike |
  ESSymbolLike |
  ts.TypeFlags.VoidLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Never;
const isPrimitive = (t: ts.Type): boolean => (t.flags & PRIMITIVE) !== 0;

/** The type an arm gives; undefined when that depends on the call. */
function resultType({ typeChecker }: MacroContext, { body, argument }: Arm): ts.Type | undefined {
  // The name in `{ circle }` is the object's property to the checker.
  const symbol = ts.isShorthandPropertyAssignment(body.parent)
    ? typeChecker.getShorthandAssignmentValueSymbol(body.parent)
    : undefined;
  const type = symbol
    ? typeChecker.getTypeOfSymbolAtLocation(symbol, body)
    : typeChecker.getTypeAtLocation(body);
  if (!argument) return type;
  const [signature, ...others] = type.getCallSignatures();
  return others.length > 0 || signature.typeParameters ? undefined : signature.getReturnType();
}

/** The label of the block, or the expression, that `call` is directly in. */
function labelOf(call: ts.CallExpression): string | undefined {
  const near = ts.findAncestor(
    call,
    (n) =>
      ts.isFunctionLike(n) ||
      (ts.isLabeledStatement(n) &&
        (ts.isBlock(n.statement) || ts.isExpressionStatement(n.statement)))
  );
  return near && ts.isLabeledStatement(near) ? near.label.text : undefined;
}

/**
 * Does the type of `node`, the match or a variable that holds its result, end
 * where it is? It goes to a written type, or to a place that takes none from it
 * and accepts a narrower one. Looks only at what is around `node`; for a new
 * variable, also around each use. In doubt, no.
 *
 * `isPlain`: no arm needs the written type to get its own, see `hasOwnType`.
 */
function endsHere(
  ctx: MacroContext,
  node: ts.Node,
  results: readonly (ts.Type | undefined)[],
  isPlain: boolean,
  isUse = false
): boolean {
  const { typeChecker } = ctx;
  const { parent } = node;
  const outer = () => endsHere(ctx, parent, results, isPlain, isUse);

  if (ts.isParenthesizedExpression(parent) || ts.isSatisfiesExpression(parent)) return outer();
  // `!1` is `false`, where `!n` is a `boolean`.
  if (ts.isPrefixUnaryExpression(parent)) return outer();
  if (ts.isConditionalExpression(parent)) return parent.condition === node || outer();
  if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return true;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) {
    return true;
  }
  if (ts.isForStatement(parent)) return parent.condition === node;
  if (ts.isTemplateSpan(parent)) {
    return !keepsLiteral(typeChecker, parent.parent as ts.TemplateExpression);
  }
  if (ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent)) {
    const type = typeChecker.getTypeAtLocation(parent);
    return isPlain && results.every((t) => t && typeChecker.isTypeAssignableTo(t, type));
  }
  if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    if (operator === ts.SyntaxKind.EqualsToken) {
      return (
        isPlain &&
        parent.right === node &&
        ts.isExpressionStatement(parent.parent) &&
        hasWrittenType(ctx, parent.left) &&
        isFilled(typeChecker, parent.left, results)
      );
    }
    return false;
  }
  if (ts.isCallOrNewExpression(parent)) {
    if (parent.expression === node) return false;
    // `const xs = []; xs.push(…)`: the array takes its type from what is added.
    if (ts.isPropertyAccessExpression(parent.expression)) {
      const list = typeChecker.getTypeAtLocation(parent.expression.expression);
      const isList = typeChecker.isArrayType(list);
      const [element] = isList ? typeChecker.getTypeArguments(list as ts.TypeReference) : [];
      if (element && element.flags & ts.TypeFlags.Any) return false;
    }
    const [signature, ...others] = signaturesOf(typeChecker, parent);
    return isPlain && signature !== undefined && others.length === 0 && !signature.typeParameters;
  }
  if (ts.isPropertyDeclaration(parent))
    return isPlain && parent.initializer === node && !!parent.type;
  if (ts.isVariableDeclaration(parent)) {
    if (parent.initializer !== node) return false;
    if (parent.type && !isPlain) return false;
    if (parent.type && isFilled(typeChecker, parent.name, results)) return true;
    if (isUse || !ts.isCallExpression(node) || !ts.isIdentifier(parent.name)) return false;
    const isExported = ts.getCombinedModifierFlags(parent) & ts.ModifierFlags.Export;
    if (isExported && !parent.type) return false;
    return usesOf(ctx, parent as Named & ts.VariableDeclaration).every((use) =>
      endsHere(ctx, use, results, isPlain, true)
    );
  }
  const owner = ts.isReturnStatement(parent) ? ts.findAncestor(parent, ts.isFunctionLike) : parent;
  if (!owner || !ts.isFunctionLike(owner)) return false;
  if (owner.type) return isPlain;
  // A function without a type of its own can go to a written one.
  const isValue = ts.isArrowFunction(owner) || ts.isFunctionExpression(owner);
  return isValue && endsHere(ctx, owner, results, isPlain, true);
}

/**
 * After `let x: "a" | "b" = …`, `x` has the part of its type that the result
 * can be. Is that all of it?
 */
function isFilled(
  checker: ts.TypeChecker,
  target: ts.Node,
  results: readonly (ts.Type | undefined)[]
): boolean {
  const symbol = checker.getSymbolAtLocation(target);
  const type = symbol && checker.getTypeOfSymbol(symbol);
  if (!type?.isUnion()) return true;
  const parts = results.flatMap((t) => (t ? unionMembers(t) : []));
  return type.types.every((m) => parts.some((t) => checker.isTypeAssignableTo(t, m)));
}

/** What the callee of `call` can be called with. */
function signaturesOf(
  checker: ts.TypeChecker,
  call: ts.CallExpression | ts.NewExpression
): readonly ts.Signature[] {
  const callee = checker.getTypeAtLocation(call.expression);
  return ts.isCallExpression(call) ? callee.getCallSignatures() : callee.getConstructSignatures();
}

/** Can `template` have a type such as `x-${"a" | "b"}`, and not `string`? */
function keepsLiteral(checker: ts.TypeChecker, template: ts.TemplateExpression): boolean {
  const { StringLiteral, TemplateLiteral } = ts.TypeFlags;
  const wanted = checker.getContextualType(template);
  if (wanted && unionMembers(wanted).some((t) => t.flags & (StringLiteral | TemplateLiteral))) {
    return true;
  }
  // `T extends string` and `const T` keep it, also from inside an object or a function.
  const isNarrow = (t: ts.TypeParameter) =>
    t.getConstraint() !== undefined ||
    t.symbol.declarations?.some((d) => ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Const) ===
      true;
  const place = ts.findAncestor(template, (n) => {
    if (ts.isAssertionExpression(n)) return ts.isConstTypeReference(n.type);
    if (ts.isTaggedTemplateExpression(n)) return true;
    if (ts.isCallOrNewExpression(n)) {
      return signaturesOf(checker, n).some((s) => s.typeParameters?.some(isNarrow));
    }
    // From here, the value goes no further out. A method can be an object's, and an argument.
    const isEnd =
      ts.isExpressionStatement(n) ||
      ts.isVariableStatement(n) ||
      ts.isFunctionDeclaration(n) ||
      ts.isClassLike(n);
    return isEnd ? "quit" : false;
  });
  return place !== undefined;
}

/** Is `target` declared with a type (`let x: number;`)? */
function hasWrittenType({ typeChecker }: MacroContext, target: ts.Expression): boolean {
  const declaration = typeChecker.getSymbolAtLocation(target)?.valueDeclaration;
  return (
    !!declaration &&
    (ts.isVariableDeclaration(declaration) ||
      ts.isParameter(declaration) ||
      ts.isPropertyDeclaration(declaration) ||
      ts.isPropertySignature(declaration)) &&
    !!declaration.type
  );
}
