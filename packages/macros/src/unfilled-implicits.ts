/**
 * Where typesugar's `implicit()` runs, and throws, because no call fills it in: the calls fill in
 * a parameter that is `= implicit()` and nothing else, which they can see
 * ({@link transformImplicitsCall}).
 *
 * A default that never is one is reported where it is written (TS9016): a call in another package
 * sees only the `.d.ts`, which says nothing of it. What a call does about one that is filled in is
 * reported at the call: it passes `undefined` (TS9017). For the function as a value, see
 * hidden-instances.ts.
 */

import * as ts from "typescript";
import { isSyntheticNode, type MacroContext, TS9016, TS9017 } from "@typesugar/core";
import { placeTypeOf } from "./hidden-instances.js";
import { isImplicitDefault, isImplicitParameter, unfilledDefault } from "./implicit-names.js";
import {
  canBeLeftOut,
  type FillableCall,
  isInComment,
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
      if (place && hiding) {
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
  const same = seen.parameters[i]?.valueDeclaration;
  return !same || canBeLeftOut(checker, same);
}

/** The type that a function expression gets from where it is: `F` in `const f: F = (a) => …`. */
function placeOf(checker: ts.TypeChecker, decl: ts.SignatureDeclaration) {
  if (!ts.isArrowFunction(decl) && !ts.isFunctionExpression(decl)) return undefined;
  const type = placeTypeOf(checker, decl);
  if (!type) return undefined;
  const signatures = signaturesIn(checker, type);
  return { type, signatures: signatures.filter((s) => s.getDeclaration()) };
}

/**
 * The signatures of each member of `type`, or of what a type parameter extends. Not those that
 * TypeScript combines for a call of a union: a value that is narrowed to one member is called as
 * that one.
 */
function signaturesIn(checker: ts.TypeChecker, type: ts.Type): readonly ts.Signature[] {
  const own = checker.getNonNullableType(type);
  const constraint = checker.getBaseConstraintOfType(own) ?? own;
  return constraint.isUnion()
    ? constraint.types.flatMap((member) => signaturesIn(checker, member))
    : constraint.getCallSignatures();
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
