/**
 * `widen` and `widenTo` go only where `@widens` says (PEP-069 Wave 2,
 * BUILD-TIME ONLY).
 *
 * Both are identity functions, and their types accept any refined value with
 * the target's base: `widen<Positive>(Negative.refine(-5))` compiles, and the
 * prover would then remove a check that fails. Whether one refined type is a
 * subtype of another is written in its `@widens` tags, which this package
 * reads (`prover/refinement-index.ts`), so the check is registered here.
 *
 * Types are compared by the declarations they resolve to. Calls are found by
 * the export of `@typesugar/type-system` they resolve to.
 */

import * as ts from "typescript";
import {
  ImportedUses,
  refinedBrandOf,
  recordCrossFileRead,
  registerFileCheck,
  type MacroContext,
} from "@typesugar/core";
import { canHoldRefined } from "@typesugar/type-system/macros";
import {
  canWidenRefinement,
  resolveRefinement,
  taggedRefinements,
  type RefinementUse,
} from "../prover/refinement-index.js";

const TYPE_SYSTEM = "@typesugar/type-system";
const WIDENING: ReadonlySet<string> = new Set(["widen", "widenTo"]);

const INSTEAD =
  "Check the value with the target's .refine(), .from() or .safe(), or say that it holds with " +
  `unsafeRefine<T>(value), or unsafeFrozenRefine<T>(value) for a frozen type, from "${TYPE_SYSTEM}".`;

/** Report every `widen` and `widenTo` in the file that no `@widens` tag backs. */
export function checkWidening(ctx: MacroContext): void {
  const { program, sourceFile, typeChecker } = ctx;
  if (!canHoldRefined(program, sourceFile)) return;
  const uses = new ImportedUses(typeChecker, sourceFile, TYPE_SYSTEM, WIDENING);
  if (uses.isEmpty) return;
  const visit = (node: ts.Node): void => {
    const name = uses.at(node);
    if (name) checkUse(ctx, name, node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

function checkUse(ctx: MacroContext, name: string, callee: ts.Node): void {
  const call = callee.parent;
  if (!ts.isCallExpression(call) || call.expression !== callee || call.arguments.length === 0) {
    if (ts.isTypeQueryNode(callee.parent)) return; // `typeof widen`
    ctx.reportError(
      callee,
      `${name} must be called where it is named: used as a value, the type it widens from is ` +
        `unknown, so nothing can check that it widens to the target.`
    );
    return;
  }
  const { typeChecker: checker, program } = ctx;
  const from = checker.getTypeAtLocation(call.arguments[0]);
  const to = checker.getTypeAtLocation(call);
  // `any` is reported where it flows into the argument.
  if (from.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) return;
  if (!(to.flags & ts.TypeFlags.Any) && checker.isTypeAssignableTo(from, to)) return;

  const sources = usesOf(program, from);
  const targets = usesOf(program, to, name === "widen" ? call.typeArguments?.[0] : undefined);
  if (
    sources &&
    targets &&
    sources.every((source) =>
      targets.every((target) => canWidenRefinement(program, source, target))
    )
  ) {
    return;
  }
  const [source, target] = [from, to].map((t) => checker.typeToString(t, call));
  ctx.reportError(
    call,
    sources && targets
      ? `${source} does not widen to ${target}: no @widens tag on ${source}, or on a type it ` +
          `widens to, names ${target}. ${INSTEAD}`
      : `Whether ${source} widens to ${target} cannot be decided: ` +
          `${sources ? target : source} is not a refined type with a @refinement or @widens tag. ` +
          INSTEAD
  );
}

/**
 * The refined declarations `type` may be, one or more for each member of a
 * union; undefined if any member has none.
 *
 * A type built without its alias (`Positive.refine(5)` is a
 * `Refined<number, "Positive">`) is matched against the program's tagged
 * aliases. With several of one shape, all of them count: the value may be any.
 */
function usesOf(
  program: ts.Program,
  type: ts.Type,
  written?: ts.TypeNode
): readonly RefinementUse[] | undefined {
  const named = resolveRefinement(program, type, written);
  if (named) return [named];
  if (type.isUnion()) {
    const members = type.types.map((member) => usesOf(program, member));
    return members.some((m) => m === undefined) ? undefined : members.flatMap((m) => m ?? []);
  }
  if (!refinedBrandOf(type)) return undefined;
  const checker = program.getTypeChecker();
  const matches = taggedRefinements(program).filter(
    (candidate) =>
      checker.isTypeAssignableTo(candidate.type, type) &&
      checker.isTypeAssignableTo(type, candidate.type)
  );
  for (const { use } of matches) {
    recordCrossFileRead(program, use.refinement.declaration.getSourceFile(), "used");
  }
  return matches.length > 0 ? matches.map((m) => m.use) : undefined;
}

registerFileCheck({ module: "@typesugar/contracts", name: "widen", check: checkWidening });
