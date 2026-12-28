/**
 * Where typesugar's `implicit()` runs, and throws, because no call fills it in: the calls fill in
 * a parameter that is `= implicit()` and nothing else, which they can see
 * ({@link transformImplicitsCall}).
 *
 * A default that never is one is reported where it is written (TS9016): a call in another package
 * sees only the `.d.ts`, which says nothing of it. What a call does about one that is filled in is
 * reported at the call: it passes `undefined` (TS9017). A use of the function as a value, under a
 * type that doesn't show the parameter, hides it from every call of that value (TS9018).
 */

import * as ts from "typescript";
import {
  forEachDescendant,
  getOrCreateWeak,
  hasRestParameter,
  isSyntheticNode,
  keepFor,
  type MacroContext,
  TS9016,
  TS9017,
  TS9018,
} from "@typesugar/core";
import { mayDeclareImplicits } from "./implicit-files.js";
import {
  isImplicitDefault,
  isImplicitParameter,
  isNamedType,
  isRequiredArgument,
  unfilledDefault,
} from "./implicit-names.js";
import {
  type FillableCall,
  isInComment,
  takesInstance,
  valueParameters,
} from "./implicit-params.js";

type Report = (
  at: ts.Node,
  name: ts.Node,
  why: string,
  help: string,
  severity?: "error" | "warning"
) => void;

/** TS9016, for each default of `decl` that calls `implicit()` and that no call fills in. */
export function reportUnfillableDefaults(ctx: MacroContext, decl: ts.SignatureDeclaration): void {
  if (isSyntheticNode(decl)) return;
  const report: Report = (at, name, why, help, severity = "error") =>
    ctx
      .diagnostic({ ...TS9016, severity })
      .at(at)
      .withArgs({ name: name.getText() })
      .note(why)
      .help(help)
      .emit();
  valueParameters(decl).forEach((param, i) => {
    const typeclass = param.type?.getText() ?? "…";
    reportInPattern(ctx, param.name, report);
    const problem = unfilledDefault(param.initializer, ctx.typeChecker);
    if (problem === "throws") {
      const why = "The default does more than call implicit()";
      const help = "Write `= implicit()`, and pass an instance where another one is meant";
      report(param.initializer!, param.name, why, help);
    } else if (problem) {
      const why = "Its `implicit` isn't known to be typesugar's. If it is, no call fills it in";
      const help = `Re-export it: export { implicit } from "typesugar"`;
      report(param.initializer!, param.name, why, help, "warning");
    } else if (isImplicitDefault(param.initializer, ctx.typeChecker)) {
      const added = `${param.name.getText()}?: Implicit<${typeclass}>`;
      for (const overload of overloadsOf(ctx.typeChecker, decl)) {
        const seen = ctx.typeChecker.getSignatureFromDeclaration(overload);
        if (!seen || !hidesParameter(ctx.typeChecker, seen, i)) continue;
        const why = "Only the implementation has the parameter. Calls see this overload";
        const at = valueParameters(overload)[i] ?? overload;
        report(at, param.name, why, `Add it here: ${added}`);
      }
      const place = placeOf(ctx.typeChecker, decl);
      const hiding = place?.signatures.find((s) => hidesParameter(ctx.typeChecker, s, i));
      if (place && hiding && !isRequiredByOne(ctx.typeChecker, decl, place.type, i)) {
        const type = ctx.typeChecker.typeToString(place.type);
        const why = `Calls see the type of its place, \`${type}\`, which doesn't show it`;
        const help = isInComment(hiding.getDeclaration())
          ? `Write that type as in TypeScript, and add it: (…, ${added}) => …`
          : `Add it to that type: ${added}`;
        report(param, param.name, why, help);
      }
    }
  });
}

/** Does `seen`, which is what calls see, leave out that they fill in its parameter `i`? */
function hidesParameter(checker: ts.TypeChecker, seen: ts.Signature, i: number): boolean {
  // For a union, TypeScript combines signatures, and what it makes has no declaration of its own.
  const same = seen.parameters[i]?.valueDeclaration ?? valueParameters(seen.getDeclaration())[i];
  return !same || canBeLeftOut(checker, same);
}

/** Does one member of the union `type` require its parameter `i`? Every call of the union, at `at`, then passes it. */
function isRequiredByOne(checker: ts.TypeChecker, at: ts.Node, type: ts.Type, i: number): boolean {
  const requiresIt = ({ parameters }: ts.Signature): boolean => {
    const d = parameters[i]?.valueDeclaration;
    if (!d || canBeLeftOut(checker, d)) return false;
    return !ts.isParameter(d) || isRequiredArgument(checker, at, d, parameters[i]);
  };
  const all = checker.getNonNullableType(type);
  const members = all.isUnion() ? all.types.map((member) => member.getCallSignatures()) : [];
  return members.some((overloads) => overloads.length > 0 && overloads.every(requiresIt));
}

/** Can a call leave out the parameter that `d` declares, with nothing to fill it in? */
function canBeLeftOut(checker: ts.TypeChecker, d: ts.Declaration): boolean {
  if (ts.isJSDocParameterTag(d)) {
    const type = d.typeExpression?.type;
    return d.isBracketed || (!!type && ts.isJSDocOptionalType(type)) || isRest(d);
  }
  if (!ts.isParameter(d)) return false;
  return (isRest(d) || checker.isOptionalParameter(d)) && !isImplicitParameter(d, checker);
}

/** Does `d` declare a rest parameter: `...r: T[]`, or `...T` in a comment? */
function isRest(d: ts.Declaration): boolean {
  if (!ts.isParameter(d) && !ts.isJSDocParameterTag(d)) return false;
  const type = ts.isParameter(d) ? d.type : d.typeExpression?.type;
  return (ts.isParameter(d) && !!d.dotDotDotToken) || (!!type && ts.isJSDocVariadicType(type));
}

/** The type that a function expression gets from where it is: `F` in `const f: F = (a) => …`. */
function placeOf(checker: ts.TypeChecker, decl: ts.SignatureDeclaration) {
  if (!ts.isArrowFunction(decl) && !ts.isFunctionExpression(decl)) return undefined;
  const type = placeTypeOf(checker, decl);
  const signatures = type && checker.getNonNullableType(type).getCallSignatures();
  return type && { type, signatures: signatures!.filter((s) => s.getDeclaration()) };
}

/** Those in `{ S = implicit() }`. */
function reportInPattern(ctx: MacroContext, name: ts.BindingName, report: Report): void {
  if (ts.isIdentifier(name)) return;
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue;
    reportInPattern(ctx, element.name, report);
    const { initializer: init } = element;
    if (!isImplicitDefault(init, ctx.typeChecker) && !unfilledDefault(init, ctx.typeChecker)) {
      continue;
    }
    const why = "It is part of a destructured parameter";
    report(element, element.name, why, "Make it a parameter of its own");
  }
}

/**
 * TS9018, for a function or class that is used as a value of a type without the parameter that calls
 * of it fill in: `const make: (p: Pool) => Transactor = fromPool`, `make(HashSet<number>)`. What
 * calls that value leaves it out.
 */
export function reportHiddenInstance(ctx: MacroContext, value: ts.Expression): void {
  if (!isPassedOn(value) || isSyntheticNode(value) || !programHasImplicits(ctx)) return;
  const { typeChecker: checker } = ctx;
  const own = checker.getTypeAtLocation(value);
  // One overload without an instance may be the one that the place calls: that isn't an error.
  const [signature] =
    [own.getCallSignatures(), own.getConstructSignatures()].find(
      (all) => all.length > 0 && all.every((s) => takesInstance(checker, s))
    ) ?? [];
  if (!signature) return;
  const isClass = !own.getCallSignatures().includes(signature);
  const place = placeTypeOf(checker, value);
  if (!place) return;
  const type = checker.getNonNullableType(place);
  const calls = (type.isUnion() ? type.types : [type]).flatMap((t) =>
    isClass ? t.getConstructSignatures() : t.getCallSignatures()
  );
  if (calls.length === 0) return;
  const params = valueParameters(signature.getDeclaration());
  const index = params.findIndex((p) => isImplicitParameter(p, checker));
  const isGiven = (call: ts.Signature): boolean => {
    if (hasRestParameter(call)) return true;
    const same = call.parameters[index];
    const d = same?.valueDeclaration;
    return !!same && !(d && canBeLeftOut(checker, d));
  };
  if (calls.some(isGiven)) return;
  const args = calls[0].parameters.slice(0, index).map(argumentName).join(", ");
  const text = value.getText();
  ctx
    .diagnostic(TS9018)
    .at(value)
    .withArgs({ function: text, name: params[index].name.getText() })
    .note(
      `It is used as \`${checker.typeToString(type)}\`, and nothing fills it in for a call of that`
    )
    .help(
      isClass
        ? `Pass a class that extends it: class extends ${text} { constructor(${args}) { super(${args}); } }`
        : `Write a function that calls it: (${args}) => ${text}(${args})`
    )
    .emit();
}

/**
 * The type by which others use `value`, where its place says one. A `satisfies` isn't such a place, as it
 * only checks: `{ g: make } satisfies Api` keeps the type of `make`. The one around it can be, as in
 * `const api: Api = { g: make } satisfies Api`.
 */
function placeTypeOf(checker: ts.TypeChecker, value: ts.Expression): ts.Type | undefined {
  const holders: ts.Node[] = [value];
  for (let next = holderOf(value); next; next = holderOf(next)) holders.push(next);
  if (!holders.some(ts.isSatisfiesExpression)) return checker.getContextualType(value);
  let type = checker.getContextualType(holders.at(-1) as ts.Expression);
  for (let i = holders.length - 1; type && i > 0; i--) {
    type = partOf(checker, checker.getNonNullableType(type), holders[i], holders[i - 1]);
  }
  return type;
}

/** What `type`, that of `holder`, says of `part` in it ({@link holderOf}). Nothing where that isn't plain. */
function partOf(
  checker: ts.TypeChecker,
  type: ts.Type,
  holder: ts.Node,
  part: ts.Node
): ts.Type | undefined {
  const member = (name: string, kind: ts.IndexKind): ts.Type | undefined => {
    const symbol = checker.getPropertyOfType(type, name);
    return symbol
      ? checker.getTypeOfSymbolAtLocation(symbol, holder)
      : checker.getIndexTypeOfType(type, kind);
  };
  if (ts.isObjectLiteralExpression(holder) && !ts.isSpreadAssignment(part)) {
    const { name } = part as ts.ObjectLiteralElementLike;
    const symbol = name && checker.getSymbolAtLocation(name);
    return symbol && member(symbol.name, ts.IndexKind.String);
  }
  if (ts.isArrayLiteralExpression(holder)) {
    const index = holder.elements.indexOf(part as ts.Expression);
    const isAfterSpread = holder.elements.slice(0, index + 1).some(ts.isSpreadElement);
    return isAfterSpread ? undefined : member(String(index), ts.IndexKind.Number);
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

/** What the help calls the parameter `p` of the place: it can be `{ a }` there, or have no name in a comment. */
function argumentName(p: ts.Symbol, i: number): string {
  const { valueDeclaration: d } = p;
  return d && ts.isParameter(d) && !(d.name && ts.isIdentifier(d.name)) ? `arg${i + 1}` : p.name;
}

/** The overloads that `decl` has the code of. */
function overloadsOf(
  checker: ts.TypeChecker,
  decl: ts.SignatureDeclaration
): readonly ts.SignatureDeclaration[] {
  if (ts.isConstructorDeclaration(decl)) {
    return decl.parent.members.filter(
      (m) => ts.isConstructorDeclaration(m) && !m.body
    ) as ts.ConstructorDeclaration[];
  }
  if (!ts.isFunctionDeclaration(decl) && !ts.isMethodDeclaration(decl)) return [];
  const all = (decl.name && checker.getSymbolAtLocation(decl.name)?.declarations) ?? [];
  return all.filter(
    (d): d is ts.FunctionDeclaration | ts.MethodDeclaration =>
      (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) && !d.body
  );
}

/**
 * TS9017, for each argument for a parameter that calls fill in, and that is `undefined` or may be:
 * then the default runs. `args` are the arguments that line up with `decl`'s parameters.
 */
export function reportUndefinedInstances(
  ctx: MacroContext,
  callExpr: FillableCall,
  decl: ts.SignatureDeclaration,
  args: readonly ts.Expression[]
): void {
  const { typeChecker: checker } = ctx;
  valueParameters(decl).forEach((param, i) => {
    const arg = args[i];
    if (!arg || !isImplicitParameter(param, checker)) return;
    if (args.slice(0, i + 1).some(ts.isSpreadElement) || isSyntheticNode(arg)) return;
    const { Any, Undefined, Void } = ts.TypeFlags;
    const type = checker.getTypeAtLocation(arg);
    const members = type.isUnion() ? type.types : [type];
    const without = members.filter((t) => t.flags & (Undefined | Void));
    if (type.flags & Any || without.length === 0) return;
    const isSure = without.length === members.length;
    ctx
      .diagnostic(isSure ? TS9017 : { ...TS9017, severity: "warning" })
      .at(callExpr)
      .withArgs({
        value: isSure ? "`undefined`" : "What may be `undefined`",
        name: param.name.getText(),
      })
      .help(isSure ? "Leave the argument out" : "Pass an instance that is always there")
      .emit();
  });
}

const programsWithImplicits = new WeakMap<ts.Program, boolean>();

/**
 * Does any function of the program have a parameter that a call gets an instance for? If none does,
 * which function each call calls needn't be asked.
 *
 * Derived from the declarations, per program: a macro adds no such parameter. What is found about a
 * file is kept for the next program while it can't see a change.
 */
export function programHasImplicits({
  program,
  typeChecker: checker,
}: Pick<MacroContext, "program" | "typeChecker">): boolean {
  return getOrCreateWeak(programsWithImplicits, program, () => {
    const files = program.getSourceFiles().filter((file) => mayDeclareImplicits(program, file));
    return files.some((file) =>
      keepFor(program)("implicit parameters", file.fileName, () =>
        possibleParameters(file).some((param) => isImplicitParameter(param, checker))
      )
    );
  });
}

const possible = new WeakMap<ts.SourceFile, readonly ts.ParameterDeclaration[]>();

/** What a file's functions take whose default calls something, or whose type names one. */
const possibleParameters = (file: ts.SourceFile): readonly ts.ParameterDeclaration[] =>
  getOrCreateWeak(possible, file, () => {
    const found: ts.ParameterDeclaration[] = [];
    forEachDescendant(file, (node) => {
      if (!ts.isParameter(node)) return;
      const { initializer, type } = node;
      const isPossible =
        (initializer && has(initializer, ts.isCallExpression)) || (type && has(type, isNamedType));
      if (isPossible) found.push(node);
    });
    return found;
  });

/** Is `node`, or something in it, `one`? */
const has = (node: ts.Node, one: (n: ts.Node) => boolean): boolean =>
  one(node) || ts.forEachChild(node, (child) => has(child, one)) === true;
