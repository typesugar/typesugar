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
  createCodePrinter,
  type DiagnosticFix,
  isAssignment,
  isJavaScript,
  isSyntheticNode,
  type MacroContext,
  sourceTextOf,
  TS9018,
} from "@typesugar/core";
import { programHasImplicits } from "./implicit-files.js";
import { isFillableCall, valueParameters } from "./implicit-params.js";
import { writtenType } from "./instance-emission.js";
import { lineOf } from "./instance-messages.js";
import {
  canHoldFunctions,
  findLostInstance,
  type LostInstance,
  type Step,
} from "./lost-instances.js";

type Asking = Pick<MacroContext, "program" | "typeChecker">;

/** What `value` loses in its place, if it has one and TypeScript lets it go there otherwise. */
export function hiddenInstance(ctx: Asking, value: ts.Node): LostInstance | undefined {
  if (!canHoldInstance(value) || isSyntheticNode(value)) return undefined;
  if (!isPassedOn(value) || !mayHavePlace(value)) return undefined;
  if (!programHasImplicits(ctx)) return undefined;
  const { typeChecker: checker } = ctx;
  const own = checker.getTypeAtLocation(value);
  const place = canHoldFunctions(own) ? placeTypeOf(checker, value) : undefined;
  if (!place) return undefined;
  const wanted = checker.getNonNullableType(place);
  const lost = findLostInstance(ctx, own, wanted, membersAfter(checker, value));
  // Else the two don't fit for another reason, which TypeScript reports.
  const isAllowed = lost && (lost.isOther || checker.isTypeAssignableTo(own, place));
  return isAllowed ? lost : undefined;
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

/** TS9018, where `value` loses the instance of a function. */
export function reportHiddenInstance(ctx: MacroContext, value: ts.Node): void {
  const lost = hiddenInstance(ctx, value);
  if (!lost) return;
  const { typeChecker: checker } = ctx;
  const { help, fix } = advice(ctx, value as ts.Expression, lost);
  const used = checker.typeToString(lost.placeType);
  ctx
    .diagnostic(TS9018)
    .at(value)
    .withArgs({
      function: pathText(sourceTextOf(value), lost.path),
      name: lost.param.name.getText(),
    })
    .note(
      lost.isOther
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
        return `${text}.${step.symbol.name}`;
      case "element":
        return `${text}[…]`;
      case "result":
        return `${text}(…)`;
      case "parameter":
        return `${step.symbol.name} of ${text}`;
    }
  }, value);
}

interface Advice {
  readonly help: string;
  readonly fix?: DiagnosticFix;
}

function advice(ctx: MacroContext, value: ts.Expression, lost: LostInstance): Advice {
  const { path, isClass, signature } = lost;
  const text = sourceTextOf(value);
  if (path.length === 0)
    return isClass ? classAdvice(lost, text) : functionAdvice(ctx, value, lost);
  const decl = signature.getDeclaration();
  const { name } = (ts.isConstructorDeclaration(decl) ? decl.parent : decl) as { name?: ts.Node };
  const called = name ? `\`${name.getText()}\`` : "it";
  if (isClass) {
    return {
      help: `Put a class there that extends ${called}, with a constructor that calls super()`,
    };
  }
  const last = path[path.length - 1];
  const written = last.to === "member" ? writtenAt(last.symbol) : undefined;
  if (written) {
    const { text: arrow } = functionText(ctx, lost, sourceTextOf(written), "as printed");
    const { name: member } = (last as Extract<Step, { to: "member" }>).symbol;
    return {
      help: `Write a function where it is put in (${lineOf(written)}): ${member}: ${arrow}`,
    };
  }
  if (path.every(({ to }) => to === "member")) {
    const { text: arrow } = functionText(ctx, lost, pathText(text, path));
    return { help: `Write a function that calls it: ${arrow}` };
  }
  return { help: `Put a function there that calls ${called}` };
}

function classAdvice(lost: LostInstance, text: string): Advice {
  const args = namesOf(lost, text).join(", ");
  const body = `{ constructor(${args}) { super(${args}); } }`;
  return { help: `Pass a class that extends it: class extends ${text} ${body}` };
}

function functionAdvice(ctx: MacroContext, value: ts.Expression, lost: LostInstance): Advice {
  const { typeChecker: checker } = ctx;
  const text = sourceTextOf(value);
  const isInferred = isPlaceInferred(checker, value);
  if (isInferred && placeTypes(checker, value, lost).some((t) => t.flags & ts.TypeFlags.Unknown)) {
    return { help: `Say for which type it is: ${text}<…>` };
  }
  const [forAll] = (lost.signature.typeParameters && lost.place.typeParameters) ?? [];
  if (forAll) {
    const name = forAll.symbol.name;
    return { help: `Say one type in its place, instead of \`${name}\`: an instance is for one` };
  }
  const arrow = functionText(
    ctx,
    lost,
    text,
    isInferred && !isJavaScript(ctx.sourceFile) ? "for the file" : undefined
  );
  const help = `Write a function that calls it: ${arrow.text}`;
  if (!arrow.isWhole || !isNamed(value)) return { help };
  const { parent } = value;
  const file = value.getSourceFile();
  const isShorthand = ts.isShorthandPropertyAssignment(parent);
  const newText = isShorthand || isAlone(value) ? arrow.text : `(${arrow.text})`;
  const fix: DiagnosticFix = {
    id: "write-function",
    description: `Write ${arrow.text}`,
    preferred: true,
    // Who takes an argument can compare it with another one: `removeEventListener`.
    safe: !isFillableCall(parent),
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

/** `(a) => labelOf(a)`. It isn't whole if a type of it can't be written in the file. */
function functionText(
  ctx: MacroContext,
  lost: LostInstance,
  called: string,
  types?: "as printed" | "for the file"
): { readonly text: string; readonly isWhole: boolean } {
  const { typeChecker: checker, sourceFile } = ctx;
  const names = namesOf(lost, called);
  const typeTexts = types
    ? placeTypes(checker, sourceFile, lost).map((type) => {
        if (types === "as printed") return checker.typeToString(type);
        const node = writtenType(ctx, type, sourceFile);
        return node && typePrinter.printNode(ts.EmitHint.Unspecified, node, sourceFile);
      })
    : [];
  const params = names.map((name, i) => (typeTexts[i] ? `${name}: ${typeTexts[i]}` : name));
  const text = `(${params.join(", ")}) => ${called}(${names.join(", ")})`;
  return { text, isWhole: !typeTexts.includes(undefined) };
}
const typePrinter = createCodePrinter({ removeComments: true });

/** How many parameters come before the instance, and are in the place too. */
const countOf = ({ index, place }: LostInstance): number =>
  Math.min(index, place.parameters.length);

function placeTypes(checker: ts.TypeChecker, at: ts.Node, lost: LostInstance): readonly ts.Type[] {
  const params = lost.place.parameters.slice(0, countOf(lost));
  return params.map((p) => checker.getTypeOfSymbolAtLocation(p, at));
}

/** Those of the function's own parameters, which can be `{ a }` or a name that `called` has. */
function namesOf(lost: LostInstance, called: string): readonly string[] {
  const taken = new Set(called.split(/[^\w$]+/));
  return valueParameters(lost.signature.getDeclaration())
    .slice(0, countOf(lost))
    .map(({ name }, i) =>
      ts.isIdentifier(name) && !taken.has(name.text) ? name.text : `arg${i + 1}`
    );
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
  const functions = all(type, ts.isFunctionTypeNode);
  const calledWith =
    functions.length > 0
      ? functions.flatMap((f) => f.parameters.flatMap((p) => p.type ?? []))
      : [type];
  return calledWith.some((t) => all(t, isOwn).length > 0);
}

/** `node` and what is in it, where `one` is right. */
function all<T extends ts.Node>(
  node: ts.Node,
  one: ((n: ts.Node) => n is T) | ((n: ts.Node) => boolean)
): readonly T[] {
  const found: T[] = [];
  const visit = (n: ts.Node): void => {
    if (one(n)) found.push(n as T);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/**
 * The type by which others use `value`, where its place says one. A `satisfies` isn't such a place, as it
 * only checks: `{ g: make } satisfies Api` keeps the type of `make`. The one around it can be, as in
 * `const api: Api = { g: make } satisfies Api`.
 */
export function placeTypeOf(checker: ts.TypeChecker, value: ts.Expression): ts.Type | undefined {
  const holders: ts.Node[] = [value];
  for (let next = holderOf(value); next; next = holderOf(next)) holders.push(next);
  if (!holders.some(ts.isSatisfiesExpression)) return writtenPlaceType(checker, value);
  let type = checker.getContextualType(holders.at(-1) as ts.Expression);
  for (let i = holders.length - 1; type && i > 0; i--) {
    type = partOf(checker, checker.getNonNullableType(type), holders[i], holders[i - 1]);
  }
  return type;
}

/** TypeScript's contextual type, and that of what is spread into an array, which it doesn't give. */
function writtenPlaceType(checker: ts.TypeChecker, value: ts.Expression): ts.Type | undefined {
  const { parent } = value;
  if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent)) {
    return writtenPlaceType(checker, parent.parent);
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
  /** From `{ [key: string]: F }`, or a pattern: `` Record<`on${string}`, F> ``. */
  const indexed = (name: string): ts.Type | undefined => {
    const key = checker.getStringLiteralType(name);
    const infos = checker.getIndexInfosOfType(type);
    return infos.find(({ keyType }) => checker.isTypeAssignableTo(key, keyType))?.type;
  };
  if (ts.isObjectLiteralExpression(holder) && !ts.isSpreadAssignment(part)) {
    const { name } = part as ts.ObjectLiteralElementLike;
    const symbol = name && checker.getSymbolAtLocation(name);
    return symbol && (member(symbol.name) ?? indexed(symbol.name));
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
    ts.isConditionalExpression(parent) ||
    (ts.isBinaryExpression(parent) && canGive(parent, node)) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isSpreadElement(parent) ||
    ts.isObjectLiteralExpression(parent) ||
    ts.isSpreadAssignment(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isShorthandPropertyAssignment(parent) ||
    (ts.isAsExpression(parent) && ts.isConstTypeReference(parent.type)) ||
    (ts.isArrowFunction(parent) && parent.body === node && !parent.type);
  return isPart ? parent : undefined;
}

/**
 * Can the place of `value` say a type, as far as the syntax shows? Most can't, such as that of
 * `const n = size(links)`, and the checker needn't be asked about those.
 */
function mayHavePlace(value: ts.Node): boolean {
  const { parent } = value;
  const holder = holderOf(value);
  if (holder) return saysType(holder) || mayHavePlace(holder);
  if (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent)) return saysType(parent);
  if (ts.isReturnStatement(parent) || ts.isYieldExpression(parent)) {
    const around = ts.findAncestor(parent, ts.isFunctionLike);
    return !!around && saysType(around);
  }
  if (ts.isAwaitExpression(parent)) return mayHavePlace(parent);
  if (ts.isTemplateSpan(parent)) return ts.isTaggedTemplateExpression(parent.parent.parent);
  return (
    ts.isCallExpression(parent) ||
    ts.isNewExpression(parent) ||
    ts.isArrowFunction(parent) ||
    ts.isParameter(parent) ||
    ts.isBindingElement(parent) ||
    ts.isJsxExpression(parent) ||
    ts.isJsxSpreadAttribute(parent) ||
    ts.isAssertionExpression(parent) ||
    (isAssignment(parent) && parent.right === value)
  );
}

/** Is the type of a variable, or of what a function gives, written at it? In JavaScript, in a comment. */
const saysType = (node: ts.Node): boolean =>
  !!(node as { type?: ts.TypeNode }).type ||
  !!(ts.isFunctionLike(node) ? ts.getJSDocReturnType(node) : ts.getJSDocType(node));

/** Can `value` be for a place that has a type? Not the function of a call, a name of something, or a type. */
function isPassedOn(value: ts.Expression): boolean {
  const { parent } = value;
  // `extends Names<string>` makes a class, and doesn't pass that one on.
  if (!parent || ts.isTypeNode(parent) || ts.isHeritageClause(parent)) return false;
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name === value;
  const { name, propertyName, tagName, tag } = parent as Partial<
    Record<"name" | "propertyName" | "tagName" | "tag", ts.Node>
  >;
  if ([name, propertyName, tagName, tag].includes(value)) return false;
  const isUsedHere =
    ts.isCallExpression(parent) ||
    ts.isNewExpression(parent) ||
    ts.isPropertyAccessExpression(parent) ||
    ts.isElementAccessExpression(parent);
  return !isUsedHere || parent.expression !== value;
}
