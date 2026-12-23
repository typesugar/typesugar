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
  /** Do arms with these patterns take every value, as the chain sees it? */
  covers: (patterns: readonly ts.Expression[]) => boolean;
}

/** Why there is no fix, and the handler it is about. */
interface Obstacle {
  why: string;
  arm?: HandlerArm;
}

/** Report the call; `dispatch` is why there is none when the runtime dispatches it. */
export function reportHandlerForm(
  ctx: MacroContext,
  call: ts.CallExpression,
  dispatch: HandlerDispatch | string
): void {
  if (isSyntheticNode(call)) return;
  const found: Obstacle | DiagnosticFix =
    typeof dispatch === "string"
      ? { why: dispatch }
      : isProgramFile(ctx)
        ? chainFix(ctx, call, dispatch)
        : { why: "This file was rewritten before it was checked" };
  reportRetiredForm(ctx, call.expression, {
    form: "`match(value, { … })`",
    instead: "write `match(value).case(…).then(…)`",
    ...("why" in found
      ? { help: `${found.why}. By hand: ${example(ctx, call, dispatch, found.arm)}` }
      : {
          fix: found,
          help:
            "The fix is only offered: an exported type is taken from this result, and the chain " +
            "gives it the literal types of its arms.",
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
      `\`.case(${print(tagPattern("kind", tag, []))}).as(v).then(…)\` for one with a property that is.`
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
    print(dispatch.discriminant === undefined ? tag : tagPattern(dispatch.discriminant, tag, []))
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
  discriminant: string,
  tag: ts.Expression,
  fields: readonly ts.ObjectLiteralElementLike[]
): ts.Expression {
  const isName = /^[A-Za-z_$][\w$]*$/.test(discriminant);
  const key = isName ? discriminant : f.createStringLiteral(discriminant);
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
      return discriminant === undefined ? literal : tagPattern(discriminant, literal, fields);
    });
  const linksOf = (patterns: readonly ts.Expression[], name?: string) =>
    tags
      ? `.case(${patterns.map((p) => printFixNode(p, sf)).join(").or(")})` +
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
): DiagnosticFix | Obstacle {
  const { sourceFile: sf } = ctx;
  const [value, handlers] = call.arguments as unknown as [ts.Expression, ts.Expression];
  const fallback = dispatch.arms.findIndex((a) => !a.tags);
  if (dispatch.arms.length === 0) return { why: "It has no handlers" };
  if (call.typeArguments) return { why: "The chain takes no type arguments" };
  if (fallback >= 0 && fallback < dispatch.arms.length - 1) {
    return { why: "`_` isn't the last handler", arm: dispatch.arms[fallback] };
  }
  const arms: Arm[] = [];
  for (const arm of dispatch.arms) {
    const written = armOf(ctx, call, dispatch, arm);
    if (typeof written === "string") return { why: written, arm };
    arms.push(written);
  }
  if (fallback < 0 && !dispatch.covers(arms.flatMap((a) => a.patterns))) {
    return { why: "The chain can't tell that this is every case, and needs an `.else(…)`" };
  }
  const results = arms.map((a) => resultType(ctx, a));
  // The chain's own function is then async, and unwraps a promise that an arm gives.
  if (suspends(value) && !results.every((t) => t && unionMembers(t).every(isPrimitive))) {
    return { why: "The chain would also wait for the result of its arm, as the value has `await`" };
  }
  const edits = chainEdits(sf, call, value, handlers, dispatch.arms, arms);
  if (typeof edits === "string") return { why: edits };
  return {
    id: "handlers-to-chain",
    description: "Write the handlers as the arms of a chain",
    preferred: true,
    safe:
      staysSame(ctx.typeChecker, ctx.typeChecker.getTypeAtLocation(call), results) ||
      !isExportedFrom(ctx, call),
    edits,
  };
}

/** The edits of the chain, or why a comment has no place in it. */
function chainEdits(
  sf: ts.SourceFile,
  call: ts.CallExpression,
  value: ts.Expression,
  handlers: ts.Expression,
  handlerArms: readonly HandlerArm[],
  arms: readonly Arm[]
): FixEdit[] | string {
  const { text } = sf;
  const nodes = handlerArms.map((a) => a.node);
  const nl = newLineOf(sf);
  const edits: FixEdit[] = [];
  const edit = (start: number, end: number, newText: string) =>
    edits.push({ file: sf.fileName, start, end, newText });
  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line;
  const startsLine = (n: ts.Node) => {
    const start = n.getStart(sf);
    return sf.getLineAndCharacterOfPosition(start).character === indentAt(sf, start).length;
  };
  const outer = indentAt(sf, call.getStart(sf));
  const first = nodes.find(startsLine);
  const own = first
    ? indentAt(sf, first.getStart(sf))
    : outer + (outer.includes("\t") ? "\t" : "  ");
  const indentOf = (n: ts.Node) => (startsLine(n) ? indentAt(sf, n.getStart(sf)) : own);
  /** What is between two arms: the author's lines, or a line break. */
  const between = (trivia: string) =>
    trivia.includes("\n")
      ? trivia.replace(/^[ \t]+(?=\r?\n)/, "")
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
  const lost = "A comment has no place in the chain";
  const brace = handlers.getStart(sf);
  if (commentsIn(sf, value.end, brace).length > 0) return lost;
  edit(
    value.end,
    nodes[0].getStart(sf),
    `)${between(text.slice(brace + 1, nodes[0].getStart(sf)))}`
  );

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
    let above = "";
    if (next) {
      const comma = next.getFullStart() - 1;
      close += text.slice(body.end, comma) + between(text.slice(comma + 1, next.getStart(sf)));
      edit(end, next.getStart(sf), close);
    } else {
      // A comment here would come before what follows the call: `// one;`.
      for (const comment of commentsIn(sf, body.end, call.end)) {
        if (lineOf(comment.start) !== lineOf(body.end)) return lost;
        above += text.slice(comment.start, comment.end) + nl + indentOf(node);
      }
      edit(end, call.end, close + (isOperand ? ")" : ""));
    }
    edit(node.getStart(sf), start, `${above}${arm.links}${arm.isElse ? ".else(" : ".then("}`);
  }
  return joinTouchingEdits(edits);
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

/** Does `node` wait, in the function it is in? */
function suspends(node: ts.Node): boolean {
  if (ts.isAwaitExpression(node) || ts.isYieldExpression(node)) return true;
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  return ts.forEachChild(node, suspends) === true;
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

/** Is `type` also what a chain of arms with these results has? In doubt, no. */
function staysSame(
  checker: ts.TypeChecker,
  type: ts.Type,
  results: readonly (ts.Type | undefined)[]
): boolean {
  if (results.every((t) => t === type)) return true;
  const parts = results.flatMap((t) => (t ? unionMembers(t) : []));
  const members = unionMembers(type);
  return (
    !results.includes(undefined) &&
    [...parts, ...members].every(isPrimitive) &&
    parts.every((t) => checker.isTypeAssignableTo(t, type)) &&
    members.every((m) => parts.some((t) => checker.isTypeAssignableTo(m, t)))
  );
}

/**
 * Can the type of `from` become part of the type of an export, through
 * declarations that don't write their own? In doubt, yes.
 */
function isExportedFrom(ctx: MacroContext, from: ts.Node, seen = new Set<ts.Node>()): boolean {
  let child = from;
  for (let n = from.parent; n; child = n, n = n.parent) {
    if (ts.isReturnStatement(n) || ts.isYieldExpression(n)) {
      const owner = ts.findAncestor(n, ts.isFunctionLike);
      if (!owner) return true;
      [child, n] = [n, owner];
    }
    if (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) {
      if (child === n.expression) return false;
    } else if (ts.isVariableDeclaration(n) || ts.isFunctionLike(n)) {
      if (n.type && child !== n.type) return false;
      if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) continue;
      if (ts.isMethodDeclaration(n) && ts.isObjectLiteralExpression(n.parent)) continue;
      if (!ts.isVariableDeclaration(n) && !ts.isFunctionDeclaration(n)) return true;
      if (ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Export) return true;
      const { name } = n;
      if (!name || !ts.isIdentifier(name)) return true;
      if (seen.has(n)) return false;
      seen.add(n);
      const uses = usesOf(ctx, n as ts.Declaration & { name: ts.Identifier });
      return uses.some((use) => isExportedFrom(ctx, use, seen));
    } else if (ts.isParameter(n) || ts.isPropertyDeclaration(n)) {
      return !n.type || child === n.type;
    } else if (assignmentTargets(n).some((t) => takesItsType(ctx, t))) {
      return true;
    } else if (ts.isClassLike(n) || (ts.isForOfStatement(n) && child === n.expression)) {
      return true;
    } else if (ts.isExportAssignment(n) || ts.isTypeAliasDeclaration(n)) {
      return true;
    } else if (ts.isInterfaceDeclaration(n) || ts.isExportDeclaration(n)) {
      return true;
    } else if (ts.isStatement(n)) {
      // What a labeled block gives is the macro's to say.
      return ts.findAncestor(n, ts.isLabeledStatement) !== undefined;
    }
  }
  return true;
}

/** Is `target` declared without a type (`let x;`), so that what is assigned gives it one? */
function takesItsType({ typeChecker }: MacroContext, target: ts.Expression): boolean {
  const declaration = typeChecker.getSymbolAtLocation(target)?.valueDeclaration;
  return (
    !!declaration &&
    (ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration)) &&
    !declaration.type &&
    !declaration.initializer
  );
}
