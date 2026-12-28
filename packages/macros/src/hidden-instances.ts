/**
 * TS9018: a function with an instance parameter that is used as a value, in a place whose type
 * doesn't have that parameter. What calls it there leaves the instance out, and typesugar only sees
 * the calls of the function itself. Also one that is in the value: `const api: Api = table`.
 *
 * lost-instances.ts compares the two types. Here is which values are asked about, what the place of
 * one is, and what the error says.
 */

import * as ts from "typescript";
import {
  acceptsError,
  createCodePrinter,
  type DiagnosticFix,
  forEachDescendant,
  globalResolutionScope,
  hasRestParameter,
  isAssignment,
  isInOptedOutScope,
  isJavaScript,
  isSyntheticNode,
  type MacroContext,
  type ResolutionScopeTracker,
  sourceTextOf,
  TS9018,
} from "@typesugar/core";
import { canChange } from "./can-change.js";
import { mayDeclareImplicits } from "./implicit-files.js";
import { isFillableCall, valueParameters } from "./implicit-params.js";
import { writtenType } from "./instance-emission.js";
import { lineOf } from "./instance-messages.js";
import {
  type Asking,
  canHoldFunctions,
  findLostInstance,
  indexedType,
  type LostInstance,
  passedAt,
  type Step,
  whatItHas,
} from "./lost-instances.js";

/**
 * What `value` loses in its place, if it has one and TypeScript lets it go there otherwise. Nothing
 * in code that typesugar leaves alone, as `scopes` says.
 */
export function hiddenInstance(
  ctx: Asking,
  value: ts.Node,
  scopes: ResolutionScopeTracker
): LostInstance | undefined {
  if (!canHoldInstance(value) || isSyntheticNode(value)) return undefined;
  if (!mayHavePlace(value) || isIterated(value)) return undefined;
  // A function comes from the file of the value, or from one that this sees.
  if (!mayDeclareImplicits(ctx.program, value.getSourceFile())) return undefined;
  const { typeChecker: checker } = ctx;
  const type = checker.getTypeAtLocation(value);
  const own = isWithoutNone(value) ? checker.getNonNullableType(type) : type;
  const place = canHoldFunctions(whatItHas(checker, own)) ? placeTypeOf(checker, value) : undefined;
  if (!place) return undefined;
  const wanted = checker.getNonNullableType(place);
  const lost = findLostInstance(ctx, own, wanted, membersAfter(checker, value));
  // Else the two don't fit for another reason, which TypeScript reports.
  const isAllowed = lost && (lost.passesOther || checker.isTypeAssignableTo(own, place));
  return isAllowed && !isInOptedOutScope(value.getSourceFile(), value, scopes) ? lost : undefined;
}

/** `all` in `yield* all`: its place would be all of a `Generator`, and what it gives isn't asked. */
const isIterated = ({ parent }: ts.Node): boolean =>
  ts.isYieldExpression(parent) && !!parent.asteriskToken;

/** Is it left out that `value` can be nothing: `value!`, `value ?? other`? */
function isWithoutNone(value: ts.Node): boolean {
  const { parent } = value;
  if (ts.isParenthesizedExpression(parent)) return isWithoutNone(parent);
  if (ts.isNonNullExpression(parent)) return true;
  if (!ts.isBinaryExpression(parent) || parent.left !== value) return false;
  const { kind } = parent.operatorToken;
  return kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken;
}

/** An expression that isn't put together from others: those have a place of their own. */
function canHoldInstance(node: ts.Node): node is ts.Expression {
  return (
    ts.isIdentifier(node) ||
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isExpressionWithTypeArguments(node) ||
    ts.isCallExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isClassExpression(node) ||
    node.kind === ts.SyntaxKind.ThisKeyword
  );
}

/** The members of an object that are written after `...value`, in place of its own. */
function membersAfter(checker: ts.TypeChecker, value: ts.Expression): ReadonlySet<string> {
  const { parent } = value;
  if (!ts.isSpreadAssignment(parent)) return new Set();
  const { properties } = parent.parent;
  const names = properties
    .slice(properties.indexOf(parent) + 1)
    .flatMap(({ name }) => (name && checker.getSymbolAtLocation(name)?.name) ?? []);
  return new Set(names);
}

/**
 * TS9018, for each value of the file that loses the instance of a function. Also in code that a macro
 * takes away: TypeScript's error about a value is left out wherever `hiddenInstance` finds a loss.
 */
export function reportHiddenInstances(ctx: MacroContext): void {
  forEachDescendant(ctx.sourceFile, (node) => {
    const lost = hiddenInstance(ctx, node, globalResolutionScope);
    if (lost && !acceptsError(ctx.sourceFile, node.getStart(ctx.sourceFile))) {
      report(ctx, node as ts.Expression, lost);
    }
  });
}

function report(ctx: MacroContext, value: ts.Expression, lost: LostInstance): void {
  const { help, fix } = advice(ctx, value, lost);
  const used = ctx.typeChecker.typeToString(lost.placeType);
  ctx
    .diagnostic(TS9018)
    .at(value)
    .withArgs({
      function: pathText(sourceTextOf(value), lost.path),
      name: lost.param.name.getText(),
    })
    .note(
      lost.passesOther
        ? `It is used as \`${used}\`, which passes something else there`
        : `It is used as \`${used}\`, and nothing fills it in for a call of that`
    )
    .help(help)
    .fix(fix)
    .emit();
}

/** The function in `value` as code would get at it: `table.label`, `make(…)`. */
function pathText(value: string, path: readonly Step[]): string {
  return path.reduce((text, step) => {
    switch (step.to) {
      case "member":
        return memberText(text, step.symbol);
      case "element":
        return `${text}[…]`;
      case "result":
        return `${text}(…)`;
      case "parameter":
        return `${step.symbol.name} of ${text}`;
    }
  }, value);
}

/** `table.label`, `table[1]`, `table[key]`. */
function memberText(value: string, member: ts.Symbol): string {
  const key = nameOf(member);
  if (key && ts.isComputedPropertyName(key)) return `${value}${key.getText()}`;
  const isLiteral = key && (ts.isStringLiteral(key) || ts.isNumericLiteral(key));
  return isLiteral ? `${value}[${key.getText()}]` : `${value}.${keyText(member)}`;
}

/**
 * The key of a member as it is written: `[key]`, where the checker's name for it has a number. What
 * is written can also be the name of the function, after `export default`.
 */
function keyText(member: ts.Symbol): string {
  const key = nameOf(member);
  return key && !ts.isIdentifier(key) ? key.getText() : member.name;
}

const nameOf = ({ declarations: [first] = [] }: ts.Symbol): ts.DeclarationName | undefined =>
  first && !isSyntheticNode(first) ? ts.getNameOfDeclaration(first) : undefined;

interface Advice {
  readonly help: string;
  readonly fix?: DiagnosticFix;
}

function advice(ctx: MacroContext, value: ts.Expression, lost: LostInstance): Advice {
  if (lost.path.length > 0) return { help: helpInside(ctx, value, lost) };
  if (!lost.isClass) return functionAdvice(ctx, value, lost);
  const text = sourceTextOf(value);
  const args = namesOf(lost, givenIn(ctx, lost).length, text).join(", ");
  const body = `{ constructor(${args}) { super(${args}); } }`;
  return { help: `Pass a class that extends it: class extends ${text} ${body}` };
}

/** Where the function is in the value. */
function helpInside(ctx: MacroContext, value: ts.Expression, lost: LostInstance): string {
  const { path, isClass, signature } = lost;
  const decl = signature.getDeclaration();
  const name = ts.getNameOfDeclaration(ts.isConstructorDeclaration(decl) ? decl.parent : decl);
  const called = name ? `\`${name.getText()}\`` : "it";
  if (isClass) {
    return `Put a class there that extends ${called}, with a constructor that calls super()`;
  }
  const last = path[path.length - 1];
  const written = last.to === "member" ? writtenAt(last.symbol) : undefined;
  if (last.to === "member" && written) {
    const types = givenIn(ctx, lost).map((type) => ctx.typeChecker.typeToString(type));
    const arrow = arrowText(lost, sourceTextOf(written), types);
    return `Write a function where it is put in (${lineOf(written)}): ${keyText(last.symbol)}: ${arrow}`;
  }
  if (path.every(({ to }) => to === "member")) {
    const text = pathText(sourceTextOf(value), path);
    return `Write a function that calls it: ${arrowText(lost, text, givenIn(ctx, lost).map(noType))}`;
  }
  return `Put a function there that calls ${called}`;
}

function functionAdvice(ctx: MacroContext, value: ts.Expression, lost: LostInstance): Advice {
  const { typeChecker: checker } = ctx;
  const text = sourceTextOf(value);
  const given = givenIn(ctx, lost);
  const isInferred = isPlaceInferred(checker, value);
  if (isInferred && given.some((type) => type.flags & ts.TypeFlags.Unknown)) {
    return { help: `Say for which type it is: ${text}<…>` };
  }
  const [forAll] = (lost.signature.typeParameters && lost.place.typeParameters) ?? [];
  if (forAll) {
    const name = forAll.symbol.name;
    return { help: `Say one type in its place, instead of \`${name}\`: an instance is for one` };
  }
  if (has(value, ts.isAwaitExpression)) {
    return { help: "Keep what it gives in a constant, and write a function that calls that" };
  }
  const saysNoType = isInferred || hasMoreFunctions(checker, value);
  const isTyped = saysNoType && !isJavaScript(ctx.sourceFile);
  const types = given.map(isTyped ? (type) => fileText(ctx, type) : noType);
  const arrow = arrowText(lost, text, types);
  const help = `Write a function that calls it: ${arrow}`;
  const decl = lost.signature.getDeclaration();
  const needsThis = decl.parameters.length > valueParameters(decl).length;
  const canBeCalled = isNamed(value) && (!needsThis || ts.isPropertyAccessExpression(value));
  if (!canBeCalled || (isTyped && types.includes(undefined))) return { help };
  const { parent } = value;
  const file = value.getSourceFile();
  const isShorthand = ts.isShorthandPropertyAssignment(parent);
  const newText = isShorthand || isAlone(value) ? arrow : `(${arrow})`;
  const fix: DiagnosticFix = {
    id: "write-function",
    description: `Write ${arrow}`,
    preferred: true,
    // Who takes an argument can compare it with another one: `removeEventListener`. And the arrow
    // reads `value` when it is called, which can be another function by then.
    safe: !isFillableCall(parent) && !canChange(ctx, value),
    edits: [
      {
        file: file.fileName,
        start: value.getStart(file),
        end: value.end,
        newText: isShorthand ? `${text}: ${newText}` : newText,
      },
    ],
  };
  return { help, fix };
}

/** `(a) => labelOf(a)`, with the types that are given for its parameters, one for each. */
function arrowText(
  lost: LostInstance,
  called: string,
  types: readonly (string | undefined)[]
): string {
  const names = namesOf(lost, types.length, called);
  const params = names.map((name, i) => (types[i] ? `${name}: ${types[i]}` : name));
  return `(${params.join(", ")}) => ${called}(${names.join(", ")})`;
}
const noType = (): undefined => undefined;

/** `type` as the file can write it, if it can. `any` says nothing. */
function fileText(ctx: MacroContext, type: ts.Type): string | undefined {
  const isAny = type.flags & ts.TypeFlags.Any;
  const node = isAny ? undefined : writtenType(ctx, type, ctx.sourceFile);
  return node && typePrinter.printNode(ts.EmitHint.Unspecified, node, ctx.sourceFile);
}
const typePrinter = createCodePrinter({ removeComments: true });

/** What a call in the place passes for the parameters before the instance: the call that passes most. */
function givenIn({ typeChecker }: Asking, lost: LostInstance): readonly ts.Type[] {
  const { Call, Construct } = ts.SignatureKind;
  const calls = typeChecker.getSignaturesOfType(lost.placeType, lost.isClass ? Construct : Call);
  const all = calls.map((place) => {
    const given: ts.Type[] = [];
    for (let i = 0; i < lost.index; i++) {
      const type = passedAt(typeChecker, place, i);
      if (!type) break;
      given.push(type);
    }
    return given;
  });
  return all.reduce((most, given) => (given.length > most.length ? given : most));
}

/** Those of the function's own first parameters, which can be `{ a }` or a name that `called` has. */
function namesOf(lost: LostInstance, count: number, called: string): readonly string[] {
  const taken = new Set(called.split(/[^\w$]+/));
  const params = valueParameters(lost.signature.getDeclaration()).slice(0, count);
  const own = params.map(({ name }) =>
    ts.isIdentifier(name) && !taken.has(name.text) ? name.text : undefined
  );
  return own.map((name, i) => {
    if (name) return name;
    let free = `arg${i + 1}`;
    while (taken.has(free) || own.includes(free)) free += "_";
    return free;
  });
}

/** Can `value` be one of several functions there? Then the place says no type for a parameter. */
function hasMoreFunctions(checker: ts.TypeChecker, value: ts.Expression): boolean {
  const place = placeTypeOf(checker, value);
  const functions = place?.isUnion() && place.types.filter((t) => t.getCallSignatures().length > 0);
  return !!functions && functions.length > 1;
}

/** The function that an object of the program has for `member`, if only its name is there. */
function writtenAt({ valueDeclaration: d }: ts.Symbol): ts.Expression | undefined {
  if (!d || isSyntheticNode(d)) return undefined;
  if (ts.isShorthandPropertyAssignment(d)) return d.name;
  return ts.isPropertyAssignment(d) && isNamed(d.initializer) ? d.initializer : undefined;
}

/** `labelOf`, `o.labelOf`, `labelOf<number>`: no work is done to get at it. */
function isNamed(value: ts.Expression): boolean {
  if (ts.isIdentifier(value) || value.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (ts.isExpressionWithTypeArguments(value)) return isNamed(value.expression);
  return (
    ts.isPropertyAccessExpression(value) && !value.questionDotToken && isNamed(value.expression)
  );
}

/** Can an arrow function be written in the place of `value` without brackets? */
function isAlone(value: ts.Expression): boolean {
  const { parent } = value;
  return (
    isFillableCall(parent) ||
    ts.isVariableDeclaration(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isParameter(parent) ||
    ts.isReturnStatement(parent) ||
    ts.isArrowFunction(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isParenthesizedExpression(parent) ||
    ts.isJsxExpression(parent) ||
    (isAssignment(parent) && parent.right === value)
  );
}

/**
 * Does the called function get from `value` what its own parameter is called with, as `pipe` does
 * (`f: (a: A) => B`)? A function that is written there has to say its types.
 */
function isPlaceInferred(checker: ts.TypeChecker, value: ts.Expression): boolean {
  const { parent: call } = value;
  if (!isFillableCall(call)) return false;
  const decl = checker.getResolvedSignature(call)?.getDeclaration() as
    | ts.SignatureDeclaration
    | undefined;
  if (!decl?.parameters) return false;
  const params = valueParameters(decl);
  const index = call.arguments!.indexOf(value);
  const type = (params[index] ?? params.at(-1))?.type;
  const generic = ts.isConstructorDeclaration(decl) ? decl.parent : decl;
  const own = generic.typeParameters ?? [];
  if (!type || own.length === 0) return false;
  const isOwn = (node: ts.Node): boolean =>
    ts.isTypeReferenceNode(node) &&
    !!checker
      .getSymbolAtLocation(node.typeName)
      ?.declarations?.some((d) => (own as readonly ts.Node[]).includes(d));
  const calledWith: ts.TypeNode[] = [];
  const addParameters = (node: ts.Node): void => {
    if (ts.isFunctionTypeNode(node))
      calledWith.push(...node.parameters.flatMap((p) => p.type ?? []));
  };
  forEachDescendant(type, addParameters);
  const isWithout = !has(type, ts.isFunctionTypeNode);
  return (isWithout ? [type] : calledWith).some((t) => has(t, isOwn));
}

/** Is `node`, or something in it, `one`? */
const has = (node: ts.Node, one: (n: ts.Node) => boolean): boolean =>
  one(node) || ts.forEachChild(node, (child) => has(child, one)) === true;

/**
 * The type by which others use `value`, where its place says one. A `satisfies` isn't such a place, as it
 * only checks: `{ g: make } satisfies Api` keeps the type of `make`. The one around it can be, as in
 * `const api: Api = { g: make } satisfies Api`.
 */
export function placeTypeOf(checker: ts.TypeChecker, value: ts.Expression): ts.Type | undefined {
  const holders: ts.Node[] = [value];
  for (let next = holderOf(value); next; next = holderOf(next)) holders.push(next);
  // TypeScript gives none for what a getter of an object gives: `{ get f() { return make; } }`.
  const isChecked = holders.some(ts.isSatisfiesExpression);
  const written = isChecked ? undefined : writtenPlaceType(checker, value);
  if (written || !(isChecked || holders.some(ts.isGetAccessor))) return written;
  let type = checker.getContextualType(holders.at(-1) as ts.Expression);
  for (let i = holders.length - 1; type && i > 0; i--) {
    type = partOf(checker, checker.getNonNullableType(type), holders[i], holders[i - 1]);
  }
  return type;
}

/** TypeScript's contextual type, and that of what is spread, which it doesn't give. */
function writtenPlaceType(checker: ts.TypeChecker, value: ts.Expression): ts.Type | undefined {
  const { parent } = value;
  if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent)) {
    return writtenPlaceType(checker, parent.parent);
  }
  if (ts.isSpreadElement(parent) && isFillableCall(parent.parent)) {
    const signature = checker.getResolvedSignature(parent.parent);
    if (!signature || !hasRestParameter(signature)) return undefined;
    const last = signature.parameters.length - 1;
    const rest = checker.getTypeOfSymbol(signature.parameters[last]);
    const isInRest = parent.parent.arguments!.indexOf(parent) >= last;
    return isInRest && checker.isArrayType(rest) ? rest : undefined;
  }
  const type = checker.getContextualType(value);
  if (type || !ts.isArrayLiteralExpression(parent)) return type;
  const array = writtenPlaceType(checker, parent);
  return array && checker.getIndexTypeOfType(array, ts.IndexKind.Number);
}

/** What `type`, that of `holder`, says of `part` in it ({@link holderOf}). Nothing where that isn't plain. */
function partOf(
  checker: ts.TypeChecker,
  type: ts.Type,
  holder: ts.Node,
  part: ts.Node
): ts.Type | undefined {
  const member = (name: string): ts.Type | undefined => {
    const symbol = checker.getPropertyOfType(type, name);
    return symbol && checker.getTypeOfSymbolAtLocation(symbol, holder);
  };
  if (ts.isObjectLiteralExpression(holder) && !ts.isSpreadAssignment(part)) {
    const { name } = part as ts.ObjectLiteralElementLike;
    const symbol = name && checker.getSymbolAtLocation(name);
    return symbol && (member(symbol.name) ?? indexedType(checker, type, symbol));
  }
  if (ts.isArrayLiteralExpression(holder)) {
    const index = holder.elements.indexOf(part as ts.Expression);
    if (holder.elements.slice(0, index + 1).some(ts.isSpreadElement)) return undefined;
    return member(String(index)) ?? checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  }
  if (!ts.isFunctionLike(holder) || ts.isAccessor(holder)) return type;
  const [signature, ...others] = type.getCallSignatures();
  // An async function or a generator gives something else than it returns.
  const isPlain =
    !(ts.getCombinedModifierFlags(holder) & ts.ModifierFlags.Async) &&
    !(holder as ts.FunctionLikeDeclaration).asteriskToken;
  return isPlain && others.length === 0 ? signature?.getReturnType() : undefined;
}

/** Can `operation` give the value `side` of its two? `||` and `??` can give both, `&&` and a comma the last. */
function canGive({ operatorToken, right }: ts.BinaryExpression, side: ts.Node): boolean {
  switch (operatorToken.kind) {
    case ts.SyntaxKind.BarBarToken:
    case ts.SyntaxKind.QuestionQuestionToken:
      return true;
    case ts.SyntaxKind.AmpersandAmpersandToken:
    case ts.SyntaxKind.CommaToken:
      return side === right;
    default:
      return false;
  }
}

/** What has the type of `node` in its own, if that is all it is: `{ a: node }`, `c ? node : b`, `() => node`. */
function holderOf(node: ts.Node): ts.Node | undefined {
  const { parent } = node;
  if (ts.isReturnStatement(parent)) {
    const around = ts.findAncestor(parent, ts.isFunctionLike);
    return around && !around.type && !ts.isFunctionDeclaration(around) ? around : undefined;
  }
  const isPart =
    ts.isParenthesizedExpression(parent) ||
    ts.isNonNullExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    (ts.isConditionalExpression(parent) && parent.condition !== node) ||
    (ts.isBinaryExpression(parent) && canGive(parent, node)) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isSpreadElement(parent) ||
    ts.isObjectLiteralExpression(parent) ||
    ts.isSpreadAssignment(parent) ||
    (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
    (ts.isAsExpression(parent) && ts.isConstTypeReference(parent.type)) ||
    (ts.isArrowFunction(parent) && parent.body === node && !parent.type);
  return isPart ? parent : undefined;
}

/**
 * Can the place of `value` say a type, as far as the syntax shows? Most can't, such as that of
 * `const n = size(links)`, and the checker needn't be asked about those. None for the function of a
 * call, a name of something or a type.
 */
function mayHavePlace(value: ts.Node): boolean {
  // Its setter can say it.
  if (ts.isGetAccessor(value)) return true;
  const { parent } = value;
  const holder = holderOf(value);
  if (holder) return saysType(holder) || mayHavePlace(holder);
  if (ts.isReturnStatement(parent) || ts.isYieldExpression(parent)) {
    const around = ts.findAncestor(parent, ts.isFunctionLike);
    if (!around) return false;
    return saysType(around) || (!ts.isFunctionDeclaration(around) && mayHavePlace(around));
  }
  if (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent)) {
    return parent.initializer === value && saysType(parent);
  }
  if (ts.isParameter(parent) || ts.isBindingElement(parent)) return parent.initializer === value;
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return parent.expression !== value;
  if (ts.isTemplateSpan(parent)) return ts.isTaggedTemplateExpression(parent.parent.parent);
  if (ts.isExportAssignment(parent)) return saysType(parent);
  return (
    (ts.isArrowFunction(parent) && parent.body === value) ||
    ts.isJsxExpression(parent) ||
    ts.isJsxSpreadAttribute(parent) ||
    ts.isAssertionExpression(parent) ||
    (isAssignment(parent) && parent.right === value)
  );
}

/** Is the type of a variable, or of what a function gives, written at it? In JavaScript, in a comment. */
const saysType = (node: ts.Node): boolean =>
  !!(node as { type?: ts.TypeNode }).type ||
  !!ts.getJSDocType(node) ||
  (ts.isFunctionLike(node) && !!ts.getJSDocReturnType(node));
