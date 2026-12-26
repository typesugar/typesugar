/**
 * How an optional chain with a call of a function in it starts in the text that TypeScript
 * checks (optional-chain.ts):
 *
 *     it?.constructor.toString().split("").reduce((f) => f, { label }).label(it!, x).trim()
 *
 * Shared by the transformer, which gives it to a call that it makes of a method call, and by
 * the search that writes such calls before the program is parsed (function-calls.ts).
 */

import * as ts from "typescript";
import {
  type ChainLink,
  cloneWithoutComments,
  eraseTo,
  isLink,
  isSyntheticNode,
  linkedType,
  preserveSourceMap,
  questionOf,
} from "@typesugar/core";

/** The type of an expression as written, or undefined where there is none to tell. */
export type TypeOf = (e: ts.Expression) => ts.Type | undefined;

/** How a chain starts in the checked text. */
export interface CheckedStart {
  /** Makes `it?.constructor`, a function for any `it`: TypeScript narrows `it` by it. */
  readonly narrowing?: () => ts.Expression;
  /** Can the value be missing, and is it something else than a name or a property: `find(k)?.label()`? */
  readonly isUnsure: boolean;
}

/** Functions that every value has. A type can have a member of its own with one of the names. */
const FUNCTIONS_OF_ALL = ["constructor", "isPrototypeOf", "propertyIsEnumerable"];

/** What the types of a chain's parts say about it. */
export class ChainTypes {
  constructor(
    private readonly program: ts.Program,
    private readonly checker: ts.TypeChecker,
    private readonly factory: ts.NodeFactory,
    /** What TypeScript has for an expression. */
    private readonly checkedType: TypeOf,
    /** The calls of a method that become calls of a function. */
    private readonly supplied: { has(call: ts.Node): boolean }
  ) {}

  /** The nearest link in `e` whose `?.` can find nothing: that of a supplied method's `()` can't. */
  private questionIn(e: ts.Expression): ChainLink | undefined {
    const link = questionOf(e);
    return link && this.supplied.has(link) ? this.questionIn(link.expression) : link;
  }

  /** Can the value of `e` be `null` or `undefined`, for all that is known? */
  mayBeMissing(e: ts.Expression, typeOf: TypeOf): boolean {
    const type = typeOf(e);
    return !type || this.isNullable(type) || this.mayBeCutShort(e, typeOf);
  }

  /**
   * Can `e` be `undefined` because of a chain in it that was cut short, where its type
   * doesn't say so? One that typesugar recovered doesn't: there is no asking for that type.
   */
  mayBeCutShort(e: ts.Expression, typeOf: TypeOf): boolean {
    if (this.checkedType(e) || ts.isNonNullExpression(e)) return false;
    if (ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e) || ts.isAwaitExpression(e)) {
      return this.mayBeMissing(e.expression, typeOf);
    }
    if (ts.isIdentifier(e)) {
      const declared = this.checker.getSymbolAtLocation(e)?.valueDeclaration;
      const from = declared && ts.isVariableDeclaration(declared) && declared.initializer;
      return !!from && this.mayBeMissing(from, typeOf);
    }
    const question = this.questionIn(e);
    return question !== undefined && this.mayBeMissing(question.expression, typeOf);
  }

  private isNullable(type: ts.Type): boolean {
    return this.checker.getNonNullableType(type) !== type;
  }

  /**
   * How a chain starts in the checked text, for a `?.` that tests `source`. Undefined where
   * nothing can be missing. TypeScript has the plain call then, as it has to: a call by the
   * function's own name is the only one that asserts, or that nothing after it is reached.
   */
  checkedStart(
    rewritten: ts.CallExpression,
    source: ts.Expression,
    typeOf: TypeOf
  ): CheckedStart | undefined {
    const mayBeMissing = this.mayBeMissing(source, typeOf);
    const by = this.narrowingIn(rewritten.expression, typeOf, mayBeMissing);
    if (!by && !mayBeMissing) return undefined;
    // Not by `a` in `a?.find()?.label()`, which can be there with nothing found.
    const isBySource = by !== undefined && by.reference.end >= source.end;
    return { narrowing: by?.text, isUnsure: mayBeMissing && !isBySource };
  }

  /**
   * What TypeScript narrows by the `?.`s of the chain that ends in `last`, as a chain that is a
   * function: `it?.constructor`. By the longest reference in it, which narrows the others.
   */
  private narrowingIn(
    last: ts.Expression,
    typeOf: TypeOf,
    mayBeMissing: boolean
  ): { readonly reference: ts.Expression; readonly text: () => ts.Expression } | undefined {
    for (let link: ts.Expression = last; ts.isOptionalChain(link); link = link.expression) {
      const reference = link.expression;
      // A method that typesugar supplies isn't there to read.
      if (!isLink(link) || this.supplied.has(link)) continue;
      // `it!?.label()` narrows `it`, and is never missing.
      const canStart = mayBeMissing || ts.isNonNullExpression(reference);
      const type = canStart && isReference(reference) ? typeOf(reference) : undefined;
      if (!type || this.isNullable(linkedType(this.checker, link, type))) continue;
      const member = this.functionOf(type);
      if (!member) continue;
      const f = this.factory;
      const question = link.questionDotToken && f.createToken(ts.SyntaxKind.QuestionDotToken);
      const text = (): ts.Expression =>
        f.createPropertyAccessChain(this.known(reference), question, member);
      return { reference, text };
    }
    return undefined;
  }

  /** The name of a member that a value of `type` has if it is there, a function for any value. */
  private functionOf(type: ts.Type): string | undefined {
    const { checker, program } = this;
    const there = checker.getApparentType(checker.getNonNullableType(type));
    return FUNCTIONS_OF_ALL.find((name) => {
      const { declarations = [] } = checker.getPropertyOfType(there, name) ?? {};
      const isOfAll = (d: ts.Declaration): boolean =>
        program.isSourceFileDefaultLibrary(d.getSourceFile());
      return declarations.length > 0 && declarations.every(isOfAll);
    });
  }

  /** The reference `e` once more: `a!.b` for `a.b`, with no error of its own for what is before it. */
  private known(e: ts.Expression): ts.Expression {
    return readAgain(this.factory, e, (access, before) => {
      const type = this.checkedType(access.expression);
      const isThere = type && !this.isNullable(linkedType(this.checker, access, type));
      // Not before a `?.`: a `!` would end the chain, and TypeScript narrows nothing further back.
      return isThere || access.questionDotToken ? before : this.factory.createNonNullChain(before);
    });
  }
}

/**
 * The checked text of `method`, a call that became `value`: a link of its chain, as the method
 * is in the source. `it?.constructor.toString().split("").reduce((f) => f, { label }).label(it!, x)`
 * for `label(it!, x)`, and `[{ label }].pop()?.label(find(k)!, x)` for any other value than a
 * name or a property. The members are ES5's.
 */
export function chainLink(
  f: ts.NodeFactory,
  value: ts.Expression,
  start: CheckedStart,
  method: ts.CallExpression
): ts.Expression {
  const { name } = method.expression as ts.PropertyAccessExpression;
  const root = ts.isCallExpression(value) ? rootOf(value.expression) : undefined;
  // An error for the chain so far would be where the name is, if this had a place of its own.
  const placeless = root && ts.setSourceMapRange(cloneOf(root), undefined);
  const held = placeless
    ? preserveSourceMap(f.createShorthandPropertyAssignment(placeless), name)
    : f.createPropertyAssignment(cloneOf(name), identity(f));
  // An error for the chain so far is where the source's starts, and one for the function is
  // at the method's name.
  const from = startOf(f, held, start, preserveSourceMap(f.createIdentifier("pop"), method));
  const memberOf = (member: ts.MemberName): ts.Expression =>
    heldMember(f, from, preserveSourceMap(cloneOf(member), name), start);
  if (!root || !ts.isCallExpression(value)) {
    return f.createCallChain(memberOf(name), undefined, undefined, [value]);
  }
  const callee = throughHeld(f, value.expression, memberOf(root));
  return f.createCallChain(callee, undefined, value.typeArguments, value.arguments);
}

/**
 * The text of `callee` (`label`, `UserOps.label`) as a member of a chain that starts with `start`,
 * for a source file: what the function is held by is an expression of its own there, which
 * {@link readChainLink} finds. Not on a line that starts with a `[`: it could go on from the one before.
 */
export function chainLinkText(
  callee: ts.Expression,
  start: CheckedStart,
  file: ts.SourceFile
): string {
  const f = ts.factory;
  const root = rootOf(callee);
  if (!root) throw new Error("an extension that is no member of a name");
  const held = f.createPropertyAssignment(cloneOf(root), cloneOf(root));
  const from = startOf(f, held, start, f.createIdentifier("pop"), true);
  const link = throughHeld(f, callee, heldMember(f, from, cloneOf(root), start));
  return ts.createPrinter({ removeComments: true }).printNode(ts.EmitHint.Expression, link, file);
}

/** What {@link chainLinkText} wrote before the `(` of `call`: the function, and how the chain starts. */
export function readChainLink(
  f: ts.NodeFactory,
  call: ts.CallExpression
): { readonly callee: ts.Expression; readonly start: CheckedStart } | undefined {
  const written = writtenLinkOf(call);
  if (!written) return undefined;
  const { root, value, narrowing, isUnsure } = written;
  // It is printed in the place of the name before the `(`, which is at the method's in the source.
  preserveSourceMap(value, root.name);
  const calleeOf = (e: ts.Expression): ts.Expression => {
    if (e === root || !ts.isPropertyAccessExpression(e)) return value;
    const access = f.createPropertyAccessExpression(calleeOf(e.expression), e.name);
    return ts.setTextRange(ts.setOriginalNode(access, e), e);
  };
  return {
    callee: calleeOf(call.expression),
    start: {
      isUnsure,
      narrowing: narrowing && ((): ts.Expression => readAgain(f, narrowing, (_, before) => before)),
    },
  };
}

/** Has `call` what {@link chainLinkText} writes before its `(`? */
export function isChainLink(call: ts.CallExpression): boolean {
  return writtenLinkOf(call) !== undefined;
}

/** Does the chain of `call`, as {@link chainLinkText} wrote it, end where it starts: at `it?.constructor`? */
export function isCutShort(checker: ts.TypeChecker, call: ts.CallExpression): boolean {
  const narrowing = writtenLinkOf(call)?.narrowing;
  const type = narrowing && checker.getTypeAtLocation(narrowing);
  return type !== undefined && checker.getNonNullableType(type) !== type;
}

/** The parts of what {@link chainLinkText} wrote before the `(` of `call`. */
function writtenLinkOf(call: ts.CallExpression):
  | {
      /** The function, or what it is a member of, as a member of the chain and as it is in the file. */
      readonly root: ts.PropertyAccessExpression;
      readonly value: ts.Expression;
      readonly narrowing: ts.Expression | undefined;
      readonly isUnsure: boolean;
    }
  | undefined {
  let root: ts.Expression = call.expression;
  while (ts.isPropertyAccessExpression(root) && ts.isPropertyAccessExpression(root.expression)) {
    root = root.expression;
  }
  if (!ts.isPropertyAccessExpression(root)) return undefined;
  const pop = methodCall(root.expression, "pop");
  const reduce = methodCall(pop?.on ?? root.expression, "reduce");
  const split = reduce && methodCall(reduce.on, "split");
  if (!split) return undefined;
  let holder: ts.Expression | undefined = reduce.args[1];
  if (holder && ts.isArrayLiteralExpression(holder)) holder = holder.elements[0];
  const property = holder && ts.isObjectLiteralExpression(holder) && holder.properties[0];
  if (!property || !ts.isPropertyAssignment(property)) return undefined;
  const narrowing = methodCall(split.on, "toString")?.on;
  return { root, value: property.initializer, narrowing, isUnsure: pop !== undefined };
}

function methodCall(
  e: ts.Expression,
  name: string
): { readonly on: ts.Expression; readonly args: readonly ts.Expression[] } | undefined {
  if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return undefined;
  if (e.expression.name.text !== name) return undefined;
  return { on: e.expression.expression, args: e.arguments };
}

/** What a chain that `start`s so has before the member of `held`. */
function startOf(
  f: ts.NodeFactory,
  held: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
  { narrowing, isUnsure }: CheckedStart,
  pop: ts.Identifier,
  isText = false
): ts.Expression {
  // As links of a chain: anywhere else the factory puts parentheses around one.
  const call = (
    on: ts.Expression,
    name: string | ts.Identifier,
    ...args: ts.Expression[]
  ): ts.Expression =>
    f.createCallChain(f.createPropertyAccessChain(on, undefined, name), undefined, undefined, args);

  const holder = f.createObjectLiteralExpression([held]);
  let from: ts.Expression = isUnsure ? f.createArrayLiteralExpression([holder]) : holder;
  const text = narrowing
    ? call(narrowing(), "toString")
    : // A line that starts with a `[` could go on from the one before.
      isText && f.createStringLiteral("");
  if (text) {
    const first = f.createArrowFunction(
      undefined,
      undefined,
      [f.createParameterDeclaration(undefined, undefined, "f")],
      undefined,
      undefined,
      f.createIdentifier("f")
    );
    from = call(call(text, "split", f.createStringLiteral("")), "reduce", first, from);
  }
  return isUnsure ? call(from, pop) : from;
}

/** `member` of what a chain that starts so holds. */
function heldMember(
  f: ts.NodeFactory,
  from: ts.Expression,
  member: ts.MemberName,
  { isUnsure }: CheckedStart
): ts.Expression {
  const question = isUnsure ? f.createToken(ts.SyntaxKind.QuestionDotToken) : undefined;
  return f.createPropertyAccessChain(from, question, member);
}

/** `callee` (`UserOps.label`) with `held` for its first name. */
function throughHeld(f: ts.NodeFactory, callee: ts.Expression, held: ts.Expression): ts.Expression {
  return ts.isPropertyAccessExpression(callee)
    ? f.createPropertyAccessChain(throughHeld(f, callee.expression, held), undefined, callee.name)
    : held;
}

/** `<V extends unknown>(v: V): V => v`, which a `.tsx` file can have too. */
function identity(f: ts.NodeFactory): ts.Expression {
  const V = f.createTypeReferenceNode("V");
  const unknown = f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
  return f.createArrowFunction(
    undefined,
    [f.createTypeParameterDeclaration(undefined, "V", unknown)],
    [f.createParameterDeclaration(undefined, undefined, "v", undefined, V)],
    V,
    undefined,
    f.createIdentifier("v")
  );
}

/** The reference `e` once more, where `on` makes what an access is on of that once more. */
function readAgain(
  f: ts.NodeFactory,
  e: ts.Expression,
  on: (
    access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    before: ts.Expression
  ) => ts.Expression
): ts.Expression {
  if (ts.isParenthesizedExpression(e)) {
    return preserveSourceMap(f.createParenthesizedExpression(readAgain(f, e.expression, on)), e);
  }
  if (ts.isNonNullExpression(e)) return f.createNonNullChain(readAgain(f, e.expression, on));
  if (!isAccess(e)) return preserveSourceMap(cloneOf(e), e);
  const before = on(e, readAgain(f, e.expression, on));
  const question = e.questionDotToken && f.createToken(ts.SyntaxKind.QuestionDotToken);
  // `this.#u` never has a `?.` before its name, and TypeScript's factory fails on a chain that ends in one.
  const made = !ts.isPropertyAccessExpression(e)
    ? f.createElementAccessChain(before, question, cloneOf(e.argumentExpression))
    : ts.isPrivateIdentifier(e.name)
      ? f.createPropertyAccessExpression(before, cloneOf(e.name))
      : f.createPropertyAccessChain(before, question, cloneOf(e.name));
  // The JavaScript has no such read, so none that typesugar failed to erase.
  return preserveSourceMap(
    eraseTo(f, made, () => made, { isRead: true }),
    e
  );
}

export function cloneOf<T extends ts.Expression>(e: T): T {
  return cloneWithoutComments(e);
}

export function isThis(n: ts.Node): boolean {
  return n.kind === ts.SyntaxKind.ThisKeyword;
}

export function isAccess(
  e: ts.Node
): e is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e);
}

/** `UserOps` in `UserOps.label`, and `label` itself. Undefined for a member of a value. */
function rootOf(callee: ts.Expression): ts.Identifier | undefined {
  while (ts.isPropertyAccessExpression(callee)) callee = callee.expression;
  return ts.isIdentifier(callee) ? callee : undefined;
}

/** Does TypeScript narrow `e` by a test of it: `a`, `this.b`, `a?.b`, `a[0]`, `a[key]`, `a!`? */
function isReference(e: ts.Expression): boolean {
  if (isSyntheticNode(e)) return false;
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) {
    return isReference(e.expression);
  }
  if (ts.isIdentifier(e) || isThis(e) || ts.isMetaProperty(e)) return true;
  const isRead =
    ts.isPropertyAccessExpression(e) ||
    (ts.isElementAccessExpression(e) &&
      (ts.isStringLiteralLike(e.argumentExpression) ||
        ts.isNumericLiteral(e.argumentExpression) ||
        rootOf(e.argumentExpression) !== undefined));
  if (!isRead) return false;
  return e.expression.kind === ts.SyntaxKind.SuperKeyword || isReference(e.expression);
}
