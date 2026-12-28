/**
 * Would a new typeclass instance be used where another one is now? The
 * resolver takes an instance whose type is mutually assignable with the one it
 * needs, so an `Eq<A>` put in scope also serves a `B` of the same shape, whose
 * own derivation (its name, its optional fields) was used before.
 *
 * What a file needs instances for is read from the source as written, through
 * the checker: nothing here looks for something a macro generated.
 */

import * as ts from "typescript";
import {
  declaringFiles,
  deriveNamesOf,
  isSyntheticNode,
  type MacroContext,
  type TypeclassRef,
  recordProjectRead,
} from "@typesugar/core";
import { scanWarnings, servesAnotherType } from "./instance-resolver.js";

/** The types a file may resolve an instance for. */
interface Uses {
  /** Named to a typeclass (`Eq<B>`), and all that those are made of. */
  needed: Set<ts.Type>;
  /** Operands of an operator, and receivers of a member their type lacks. */
  operands: Set<ts.Type>;
  /** Something could not be read. */
  unknown: boolean;
}

/** Per program, file and typeclass (by its declaration). */
const cache = new WeakMap<ts.Program, WeakMap<ts.SourceFile, Map<ts.Symbol | undefined, Uses>>>();

/** A generic type can hold ever larger instantiations of itself; past this many, give up. */
const MAX_TYPES = 5000;

/** Operators no typeclass takes over. */
const NATIVE_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.CommaToken,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.EqualsToken,
]);

const NULLISH = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

/** The files that see a new instance: only `ctx`'s own, or all of the project's. */
export type InstanceReach = "file" | "project";

/**
 * Could an instance of `typeclass` for `type`, newly in scope, serve anything
 * but `type` itself there? True as well when that can't be told.
 */
export function mayCaptureOtherTypes(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  type: ts.Type | undefined,
  reach: InstanceReach
): boolean {
  if (!type) return true;
  const checker = ctx.typeChecker;
  if (reach === "project") recordProjectRead();
  const files =
    reach === "file"
      ? [ctx.sourceFile]
      : ctx.program
          .getSourceFiles()
          .filter((f) => !f.isDeclarationFile && !ctx.program.isSourceFileFromExternalLibrary(f));
  const serves = (t: ts.Type) => servesAnotherType(checker, t, type, scanWarnings(ctx));
  // An operator is native until its operand has an instance: `a === b` on the
  // type itself, or on a member of the union it is, changes meaning too.
  const servesOperand = (t: ts.Type) =>
    t === type || serves(t) || (type.isUnion() && checker.isTypeAssignableTo(t, type));
  return files.some((sf) => {
    const uses = usesOf(ctx, sf, typeclass);
    return uses.unknown || [...uses.needed].some(serves) || [...uses.operands].some(servesOperand);
  });
}

function usesOf(ctx: MacroContext, sf: ts.SourceFile, typeclass: TypeclassRef): Uses {
  let byFile = cache.get(ctx.program);
  if (!byFile) cache.set(ctx.program, (byFile = new WeakMap()));
  let byTypeclass = byFile.get(sf);
  if (!byTypeclass) byFile.set(sf, (byTypeclass = new Map()));
  const known = byTypeclass.get(typeclass.symbol);
  if (known) return known;

  const checker = ctx.typeChecker;
  const uses: Uses = { needed: new Set(), operands: new Set(), unknown: false };

  /**
   * `type` and, as a derivation reads them, its members, elements and fields. A list and
   * not recursion: a generic type that grows would run out of stack before {@link MAX_TYPES}.
   */
  const need = (outermost: ts.Type): void => {
    const pending = [outermost];
    while (pending.length > 0 && !uses.unknown) {
      const type = pending.pop()!;
      if (uses.needed.has(type)) continue;
      if (uses.needed.size >= MAX_TYPES) uses.unknown = true;
      uses.needed.add(type);
      if (type.isUnionOrIntersection()) pending.push(...type.types);
      pending.push(...(type.aliasTypeArguments ?? typeArgumentsOf(checker, type)));
      const symbol: ts.Symbol | undefined = type.aliasSymbol ?? type.symbol;
      const ofProject =
        symbol && declaringFiles(symbol).some((f) => !ctx.program.isSourceFileDefaultLibrary(f));
      if (!ofProject || !(type.flags & ts.TypeFlags.Object)) continue;
      for (const p of checker.getPropertiesOfType(type)) {
        if (!(p.flags & ts.SymbolFlags.Method)) {
          pending.push(checker.getTypeOfSymbolAtLocation(p, sf));
        }
      }
    }
  };
  /** The arguments of `Eq<B>`: of any typeclass, as one may be derived through another. */
  const needInstance = (type: ts.Type): void => {
    // `typesugar` re-exports some typeclasses as an alias of the interface.
    if (type.symbol && isTypeclass(type.symbol, typeclass)) {
      typeArgumentsOf(checker, type).forEach(need);
    }
    if (type.aliasSymbol && isTypeclass(type.aliasSymbol, typeclass)) {
      type.aliasTypeArguments?.forEach(need);
    }
  };
  const operand = (e: ts.Expression): void => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(e));
    uses.operands.add(type);
    if (type.isUnion()) type.types.forEach((t) => uses.operands.add(t));
  };
  const isNullish = (e: ts.Expression) => (checker.getTypeAtLocation(e).flags & NULLISH) !== 0;

  const visit = (n: ts.Node): void => {
    if (isSyntheticNode(n)) return;
    if (ts.isTypeReferenceNode(n) || ts.isExpressionWithTypeArguments(n)) {
      needInstance(checker.getTypeFromTypeNode(n));
    } else if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      // An omitted `= implicit()` argument, whatever says so: any parameter.
      const signature = checker.getResolvedSignature(n);
      if (!signature) uses.unknown = true;
      for (const p of signature?.parameters ?? []) {
        needInstance(checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(p, n)));
      }
    } else if (ts.isBinaryExpression(n) && !NATIVE_OPERATORS.has(n.operatorToken.kind)) {
      if (!isNullish(n.left) && !isNullish(n.right)) [n.left, n.right].forEach(operand);
    } else if (ts.isPrefixUnaryExpression(n) && n.operator !== ts.SyntaxKind.ExclamationToken) {
      operand(n.operand);
    } else if (ts.isPropertyAccessExpression(n) && !checker.getSymbolAtLocation(n.name)) {
      // A typeclass's method on a value: an instance for the receiver.
      need(checker.getNonNullableType(checker.getTypeAtLocation(n.expression)));
    } else if (
      (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isClassDeclaration(n)) &&
      n.name &&
      deriveNamesOf(checker, n).length > 0
    ) {
      need(checker.getTypeAtLocation(n.name));
    }
    ts.forEachChild(n, visit);
  };
  try {
    visit(sf);
  } catch (error) {
    scanWarnings(ctx)(sf, error, "a check for other types a new instance would serve");
    uses.unknown = true;
  }
  byTypeclass.set(typeclass.symbol, uses);
  return uses;
}

function typeArgumentsOf(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  const isReference =
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0;
  return isReference ? checker.getTypeArguments(type as ts.TypeReference) : [];
}

/** `typeclass` itself, by identity, or another declaration tagged `@typeclass`. */
function isTypeclass(symbol: ts.Symbol, typeclass: TypeclassRef): boolean {
  return (
    symbol === typeclass.symbol ||
    !!symbol.declarations?.some((d) =>
      ts.getJSDocTags(d).some((tag) => tag.tagName.text === "typeclass")
    )
  );
}
