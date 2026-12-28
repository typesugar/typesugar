/**
 * Defaults that run typesugar's `implicit()`, which throws, because a call
 * doesn't fill them in: only a parameter that is `= implicit()` and nothing
 * else is ({@link transformImplicitsCall}).
 */

import * as ts from "typescript";
import {
  forEachDescendant,
  getOrCreateWeak,
  isSyntheticNode,
  keepFor,
  type MacroContext,
} from "@typesugar/core";
import { mayDeclareImplicits } from "./implicit-files.js";
import {
  isImplicitDefault,
  isImplicitParameter,
  isNamedType,
  unfilledDefault,
} from "./implicit-names.js";
import { type FillableCall, filledArguments, valueParameters } from "./implicit-params.js";

/**
 * Report each parameter that the call of `decl` leaves to a default that would
 * run typesugar's `implicit()`, or may, and that is not filled in. `args` are
 * the arguments that line up with `decl`'s parameters.
 */
export function reportUnfilledDefaults(
  ctx: MacroContext,
  callExpr: FillableCall,
  decl: ts.SignatureDeclaration,
  args: readonly ts.Expression[]
): void {
  const checker = ctx.typeChecker;
  const implementation = implementationOf(checker, decl);
  valueParameters(implementation ?? decl).forEach((param, i) => {
    if (!ts.isIdentifier(param.name)) reportUnfilledElements(ctx, callExpr, param, args, i);
    const overload = implementation && valueParameters(decl)[i];
    const overloaded =
      implementation &&
      isImplicitDefault(param.initializer, checker) &&
      !(overload && isImplicitParameter(overload, checker));
    const problem = overloaded ? "overloaded" : unfilledDefault(param.initializer, checker);
    if (runsImplicit(checker, param)) reportUndefined(ctx, callExpr, param, args, i);
    if (!problem || i < filledArguments(checker, args).count) return;
    const what = `implicit(): '${param.name.getText()}' is not filled in here. `;
    if (problem === "overloaded") {
      ctx.reportError(
        callExpr,
        `${what}The overload that is called doesn't say that calls fill it in. Only the ` +
          `implementation has '= implicit()', where it throws. Write ` +
          `'${param.name.getText()}?: Implicit<${param.type?.getText() ?? "…"}>' in the overload, ` +
          `or pass the instance explicitly.`
      );
    } else if (problem === "throws") {
      ctx.reportError(
        callExpr,
        `${what}Its default does more than call typesugar's implicit(), which throws if it runs. ` +
          `Write '= implicit()' as the default, or pass the instance explicitly.`
      );
    } else {
      ctx.reportWarning(
        callExpr,
        `${what}Its default calls a function named 'implicit' that isn't known to be ` +
          `typesugar's. If it is, re-export it instead: export { implicit } from "typesugar".`
      );
    }
  });
}

/**
 * Has the function with `signature` a parameter that calls fill in, or a default that calls
 * `implicit()` in whatever way? Then a call of it is one to fill in, or to report something about.
 */
export function mayRunImplicit(checker: ts.TypeChecker, signature: ts.Signature): boolean {
  const decl = signature.getDeclaration() as ts.SignatureDeclaration | undefined;
  if (!decl?.parameters) return false;
  const mayRun = (node: ts.ParameterDeclaration | ts.BindingElement): boolean =>
    asksForInstance(checker, node) ||
    (!ts.isIdentifier(node.name) &&
      node.name.elements.some((element) => !ts.isOmittedExpression(element) && mayRun(element)));
  return [decl, implementationOf(checker, decl)].some((d) => d?.parameters.some(mayRun));
}

/** Report the argument for `param` that is `undefined`, or may be: then the default runs. */
function reportUndefined(
  ctx: MacroContext,
  callExpr: FillableCall,
  param: ts.ParameterDeclaration,
  args: readonly ts.Expression[],
  index: number
): void {
  const arg = args[index];
  if (!arg || args.slice(0, index + 1).some(ts.isSpreadElement) || isSyntheticNode(arg)) return;
  const type = ctx.typeChecker.getTypeAtLocation(arg);
  const given = givenFrom(ctx.typeChecker, type);
  if (type.flags & ts.TypeFlags.Any || (given.type && !given.maybe)) return;
  const name = param.name.getText();
  if (given.type) {
    ctx.reportWarning(
      callExpr,
      `implicit(): what is passed for '${name}' may be undefined. Its default, which throws, is ` +
        `not filled in then. Pass an instance that is always there.`
    );
  } else {
    ctx.reportError(
      callExpr,
      `implicit(): undefined is passed for '${name}', so its default runs, which throws. Leave ` +
        `the argument out, or pass an instance.`
    );
  }
}

/** The declaration with the code of the overload `decl`. */
function implementationOf(
  checker: ts.TypeChecker,
  decl: ts.SignatureDeclaration
): ts.SignatureDeclaration | undefined {
  if (isSyntheticNode(decl)) return undefined;
  if (ts.isConstructorDeclaration(decl) && !decl.body) {
    return decl.parent.members.find(
      (m) => ts.isConstructorDeclaration(m) && m.body !== undefined
    ) as ts.ConstructorDeclaration | undefined;
  }
  if (!ts.isFunctionDeclaration(decl) && !ts.isMethodDeclaration(decl)) return undefined;
  if (decl.body || !decl.name) return undefined;
  return checker
    .getSymbolAtLocation(decl.name)
    ?.declarations?.find(
      (d): d is ts.FunctionDeclaration | ts.MethodDeclaration =>
        (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) && d.body !== undefined
    );
}

/** What is given for a name: a type, or undefined for nothing; `maybe` when it can be `undefined`. */
interface Given {
  readonly type: ts.Type | undefined;
  readonly maybe: boolean;
}

/**
 * Report each `S` in a parameter like `{ S = implicit() }` that the call's
 * argument doesn't have, or may not have.
 */
function reportUnfilledElements(
  ctx: MacroContext,
  callExpr: FillableCall,
  param: ts.ParameterDeclaration,
  args: readonly ts.Expression[],
  index: number
): void {
  const arg = args[index];
  if (args.slice(0, index + 1).some(ts.isSpreadElement) || (arg && isSyntheticNode(arg))) return;
  const type = arg && ctx.typeChecker.getTypeAtLocation(arg);
  const found = new Map<ts.BindingElement, "throws" | "maybe">();
  findUnfilled(ctx.typeChecker, param, givenFrom(ctx.typeChecker, type), false, found);
  for (const [{ name }, problem] of found) {
    const what =
      `because it is part of a destructured parameter. Pass it explicitly, or make it a ` +
      `parameter of its own.`;
    if (problem === "throws") {
      ctx.reportError(
        callExpr,
        `implicit(): '${name.getText()}' is not filled in here, so its default throws, ${what}`
      );
    } else {
      ctx.reportWarning(
        callExpr,
        `implicit(): '${name.getText()}' may be undefined here. Its default, which throws, is ` +
          `not filled in, ${what}`
      );
    }
  }
}

function givenFrom(checker: ts.TypeChecker, type: ts.Type | undefined): Given {
  const { Any, Undefined, Void } = ts.TypeFlags;
  if (!type || type.flags & (Undefined | Void)) return { type: undefined, maybe: false };
  const members = type.isUnion() ? type.types : [type];
  return { type, maybe: members.some((t) => (t.flags & (Any | Undefined | Void)) !== 0) };
}

/** Collect what a name or pattern with a default leaves to `implicit()` when it gets `given`. */
function findUnfilled(
  checker: ts.TypeChecker,
  node: ts.ParameterDeclaration | ts.BindingElement,
  { type, maybe }: Given,
  unsure: boolean,
  found: Map<ts.BindingElement, "throws" | "maybe">
): void {
  const { name, initializer: init } = node;
  const problem = unsure || maybe ? "maybe" : "throws";
  if (!type || maybe) {
    if (ts.isBindingElement(node) && runsImplicit(checker, node)) {
      if (found.get(node) !== "throws") found.set(node, problem);
      return;
    }
    if (init && !ts.isIdentifier(name) && !isSyntheticNode(init)) {
      const given = checker.getTypeAtLocation(init);
      findInPattern(checker, name, given, problem === "maybe", found);
    }
  }
  if (type && !ts.isIdentifier(name))
    findInPattern(checker, name, type, problem === "maybe", found);
}

function findInPattern(
  checker: ts.TypeChecker,
  pattern: ts.BindingPattern,
  type: ts.Type,
  unsure: boolean,
  found: Map<ts.BindingElement, "throws" | "maybe">
): void {
  const from = checker.getNonNullableType(type);
  pattern.elements.forEach((element, i) => {
    if (ts.isOmittedExpression(element) || element.dotDotDotToken) return;
    findUnfilled(checker, element, elementOf(checker, from, element, i), unsure, found);
  });
}

/** What `from` has for `element`, the `index`th of its pattern. */
function elementOf(
  checker: ts.TypeChecker,
  from: ts.Type,
  element: ts.BindingElement,
  index: number
): Given {
  const { parent, propertyName, name } = element;
  if (from.flags & ts.TypeFlags.Any) return { type: from, maybe: true };
  const list = ts.isArrayBindingPattern(parent);
  const key = propertyName ?? name;
  const text = list
    ? String(index)
    : ts.isIdentifier(key) || ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)
      ? key.text
      : undefined;
  const property = text === undefined ? undefined : checker.getPropertyOfType(from, text);
  if (property) {
    const given = givenFrom(checker, checker.getTypeOfSymbol(property));
    return property.flags & ts.SymbolFlags.Optional ? { ...given, maybe: true } : given;
  }
  if (from.isUnion()) {
    const [some] = from.types
      .map((member) => elementOf(checker, member, element, index))
      .filter(({ type }) => type !== undefined);
    if (some) return { ...some, maybe: true };
  }
  // `[S]` of a list, `{ S }` of a record, and `{ [key]: S }` may be there.
  const indexed = list ? from.getNumberIndexType() : from.getStringIndexType();
  if (indexed && !checker.isTupleType(from)) return { type: indexed, maybe: true };
  return text === undefined
    ? { type: checker.getTypeAtLocation(name), maybe: true }
    : { type: undefined, maybe: false };
}

/** Does `implicit()` run where a call gives nothing for `node`, and nothing is filled in? */
function runsImplicit(
  checker: ts.TypeChecker,
  node: ts.ParameterDeclaration | ts.BindingElement
): boolean {
  const isFilledIn = ts.isParameter(node)
    ? isImplicitParameter(node, checker)
    : isImplicitDefault(node.initializer, checker);
  return isFilledIn || unfilledDefault(node.initializer, checker) === "throws";
}

/** Does a call that leaves `node` out fill it in, or does its default run `implicit()`, or maybe? */
function asksForInstance(
  checker: ts.TypeChecker,
  node: ts.ParameterDeclaration | ts.BindingElement
): boolean {
  return runsImplicit(checker, node) || unfilledDefault(node.initializer, checker) !== undefined;
}

const programsWithImplicits = new WeakMap<ts.Program, boolean>();

/**
 * Does any function of the program have a parameter that a call gets an instance for, or whose default
 * runs `implicit()`, or may? If none does, no call has anything to fill in or to report, and which
 * function each one calls needn't be asked.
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
    const [declarations, sources] = [true, false].map((is) =>
      files.filter((file) => file.isDeclarationFile === is)
    );
    // The first one found ends the search, and the project's checker (PEP-072) only parses declaration files for it.
    return [...sources, ...declarations].some((file) =>
      keepFor(program)("implicit parameters", file.fileName, () =>
        possibleParameters(file).some((node) => asksForInstance(checker, node))
      )
    );
  });
}

const possible = new WeakMap<
  ts.SourceFile,
  readonly (ts.ParameterDeclaration | ts.BindingElement)[]
>();

/** What a file's functions take whose default calls something, or whose type names one. */
const possibleParameters = (file: ts.SourceFile) =>
  getOrCreateWeak(possible, file, () => {
    const found: (ts.ParameterDeclaration | ts.BindingElement)[] = [];
    forEachDescendant(file, (node) => {
      if (!ts.isParameter(node) && !ts.isBindingElement(node)) return;
      const { initializer } = node;
      const type = ts.isParameter(node) ? node.type : undefined;
      if (
        (initializer && has(initializer, ts.isCallExpression)) ||
        (type && has(type, isNamedType))
      )
        found.push(node);
    });
    return found;
  });

/** Is `node`, or something in it, `one`? */
const has = (node: ts.Node, one: (n: ts.Node) => boolean): boolean =>
  one(node) || ts.forEachChild(node, (child) => has(child, one)) === true;
