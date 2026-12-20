/**
 * Does the code around a macro want a literal type from an expression inside it?
 *
 * TypeScript keeps `"failed"` in `Box({ type: "failed" })` a literal where the
 * type it goes to has literals in it (`const x: Box<State> = …`), and widens it
 * to `string` elsewhere. It doesn't see through a macro: in
 * `const x: Promise<Box<State>> = let: { … } yield: Box({ type: "failed" })` or
 * `match(m).case(…).then(Box("low"))` the source's checker infers the argument
 * by itself. So this goes outward from the expression to the declared type its
 * value ends up in, and looks for a literal there.
 */

import * as ts from "typescript";
import type { MacroContextImpl } from "@typesugar/core";

/**
 * - `no`: no declared type, or one without literals.
 * - `seen`: one with literals, which the source's checker also goes by.
 * - `unseen`: one with literals, on the other side of a macro or a generic call.
 */
export type LiteralContext = "no" | "seen" | "unseen";

/** From the type of the outer value to the part of it the inner one is. */
type Step = "element" | "returned" | "unknown" | { property: string };

export function literalContextOf(ctx: MacroContextImpl, node: ts.Expression): LiteralContext {
  const checker = ctx.typeChecker;
  const path: Step[] = [];
  let seen = true;
  let n: ts.Node = node;
  const answer = (type: ts.Type | undefined): LiteralContext =>
    !type || !project(checker, type, path).some((t) => holdsLiteralType(ctx, t))
      ? "no"
      : seen
        ? "seen"
        : "unseen";
  const outward = (to: ts.Node, ...steps: Step[]): void => {
    path.unshift(...steps);
    n = to;
  };
  while (n.parent) {
    const { parent }: ts.Node = n;
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      if (parent.expression !== n) {
        const parameter = parameterFor(checker, parent, n as ts.Expression);
        const wanted = answer(parameter?.type);
        if (wanted !== "no" || parameter?.generic === false) return wanted;
      }
      // What the result has of the argument is the function's to say.
      seen = false;
      outward(parent, "unknown");
    } else if (ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) {
      if (!ts.isConstTypeReference(parent.type)) {
        return answer(checker.getTypeFromTypeNode(parent.type));
      }
      outward(parent);
    } else if (
      ts.isVariableDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isParameter(parent)
    ) {
      return parent.type ? answer(checker.getTypeFromTypeNode(parent.type)) : "no";
    } else if (ts.isArrayLiteralExpression(parent)) {
      outward(parent, "element");
    } else if (ts.isPropertyAssignment(parent)) {
      outward(parent.parent, propertyStep(parent.name));
    } else if (ts.isConditionalExpression(parent)) {
      if (parent.condition === n) return "no";
      outward(parent);
    } else if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      if (op === ts.SyntaxKind.EqualsToken && parent.right === n) {
        return answer(checker.getTypeAtLocation(parent.left));
      }
      const passes =
        op === ts.SyntaxKind.QuestionQuestionToken ||
        op === ts.SyntaxKind.BarBarToken ||
        ((op === ts.SyntaxKind.CommaToken || op === ts.SyntaxKind.AmpersandAmpersandToken) &&
          parent.right === n);
      if (!passes) return "no";
      outward(parent);
    } else if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)) {
      outward(parent);
    } else if (
      ts.isAwaitExpression(parent) ||
      ts.isPropertyAccessExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent)
    ) {
      outward(ts.isSpreadAssignment(parent) ? parent.parent : parent, "unknown");
    } else if (ts.isJsxExpression(parent) || ts.isYieldExpression(parent)) {
      return answer(checker.getContextualType(n as ts.Expression));
    } else if (ts.isArrowFunction(parent) || ts.isReturnStatement(parent)) {
      const fn = ts.isArrowFunction(parent) ? parent : ts.findAncestor(parent, ts.isFunctionLike);
      if (!fn) return "no";
      if (fn.type) return answer(checker.getTypeFromTypeNode(fn.type));
      if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
        outward(fn, "returned");
      } else if (ts.isMethodDeclaration(fn) && ts.isObjectLiteralExpression(fn.parent)) {
        outward(fn.parent, propertyStep(fn.name), "returned");
      } else if (ts.isGetAccessorDeclaration(fn) && ts.isObjectLiteralExpression(fn.parent)) {
        outward(fn.parent, propertyStep(fn.name));
      } else {
        return "no";
      }
    } else if (ts.isExpressionStatement(parent)) {
      const slot = valueSlotOf(parent);
      if (!slot) return "no";
      seen = false;
      outward(slot, "unknown");
    } else {
      return "no";
    }
  }
  return "no";
}

function propertyStep(name: ts.PropertyName): Step {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)
    ? { property: name.text }
    : "unknown";
}

/**
 * The declared type of the parameter `argument` is for. (The checker's
 * contextual type has the type parameters already replaced by what the
 * argument gave them.) `generic`: what its type parameters stand for is
 * decided further out.
 */
function parameterFor(
  checker: ts.TypeChecker,
  call: ts.CallExpression | ts.NewExpression,
  argument: ts.Expression
): { type: ts.Type | undefined; generic: boolean } | undefined {
  const declaration = checker.getResolvedSignature(call)?.declaration;
  if (!declaration || ts.isJSDocSignature(declaration)) return undefined;
  const { parameters, parent } = declaration;
  const index = call.arguments?.indexOf(argument) ?? -1;
  const generic =
    !!declaration.typeParameters?.length ||
    ((ts.isClassLike(parent) || ts.isInterfaceDeclaration(parent)) &&
      !!parent.typeParameters?.length);
  const last = parameters[parameters.length - 1];
  if (last?.dotDotDotToken && index >= parameters.length - 1) {
    return {
      type: checker.getIndexTypeOfType(checker.getTypeAtLocation(last), ts.IndexKind.Number),
      generic,
    };
  }
  const parameter = parameters[index];
  return { type: parameter && checker.getTypeAtLocation(parameter), generic };
}

/** What the preprocessor puts where a comprehension was (arrow-comprehension-preprocess.ts). */
const VALUE_SLOT = /^__letyield_\d+$/;

/**
 * Where the value of a comprehension goes. `const x: T = let: { … } yield: e`
 * reaches the transformer as `let: { … } yield: e; const x: T = __letyield_0`,
 * and an arrow's body or a `return` as `…; return __letyield_0`: the name there.
 */
function valueSlotOf(statement: ts.ExpressionStatement): ts.Identifier | undefined {
  // `yield: e` or `yield: { e }`
  const label = ts.isBlock(statement.parent) ? statement.parent.parent : statement.parent;
  if (!ts.isLabeledStatement(label)) return undefined;
  const { parent } = label;
  if (!ts.isBlock(parent) && !ts.isSourceFile(parent) && !ts.isModuleBlock(parent)) {
    return undefined;
  }
  const reader = parent.statements
    .slice(parent.statements.indexOf(label) + 1)
    .find((s) => !ts.isEmptyStatement(s));
  if (!reader) return undefined;
  const read = ts.isReturnStatement(reader)
    ? [reader.expression]
    : ts.isVariableStatement(reader)
      ? reader.declarationList.declarations.map((d) => d.initializer)
      : [];
  return read.find((e): e is ts.Identifier => !!e && ts.isIdentifier(e) && VALUE_SLOT.test(e.text));
}

/** The part of `type` at `path`; as near to it as the types lead. */
function project(checker: ts.TypeChecker, type: ts.Type, path: readonly Step[]): ts.Type[] {
  let at = [type];
  for (const step of path) {
    if (step === "unknown") break;
    const next = at
      .flatMap((t) => (t.isUnion() ? t.types : [t]))
      .flatMap((t): ts.Type[] => {
        if (step === "returned") return t.getCallSignatures().map((s) => s.getReturnType());
        const part =
          step === "element"
            ? checker.getIndexTypeOfType(t, ts.IndexKind.Number)
            : propertyType(checker, t, step.property);
        return part ? [part] : [];
      });
    if (next.length === 0) break;
    at = next;
  }
  return at;
}

function propertyType(checker: ts.TypeChecker, t: ts.Type, name: string): ts.Type | undefined {
  const property = checker.getPropertyOfType(t, name);
  return property
    ? checker.getTypeOfSymbol(property)
    : checker.getIndexTypeOfType(t, ts.IndexKind.String);
}

/** Types belong to one program, so an answer holds for as long as the type does. */
const answers = new WeakMap<ts.Type, boolean>();

/** Is there a literal type in `type`: `"a" | "b"`, `Box<State>`, `() => "a"`? */
function holdsLiteralType(ctx: MacroContextImpl, type: ts.Type): boolean {
  const cached = answers.get(type);
  if (cached !== undefined) return cached;
  const checker = ctx.typeChecker;
  const { TypeFlags } = ts;
  const literal =
    TypeFlags.StringLiteral |
    TypeFlags.NumberLiteral |
    TypeFlags.BigIntLiteral |
    TypeFlags.BooleanLiteral |
    TypeFlags.TemplateLiteral |
    TypeFlags.StringMapping;
  const primitive =
    TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.BooleanLike;
  const visited = new Set<ts.Type>();
  const search = (t: ts.Type, depth: number): boolean => {
    // `boolean` is `true | false` and an enum the union of its members.
    if (t.flags & (TypeFlags.Boolean | TypeFlags.Enum)) return false;
    if (t.flags & TypeFlags.EnumLiteral && t.isUnion()) return false;
    if (t.flags & (literal | TypeFlags.EnumLiteral)) return true;
    // Deep or wide enough to be a library's own types.
    if (depth > 6 || visited.size > 500 || visited.has(t)) return false;
    visited.add(t);
    const inner = (parts: readonly ts.Type[]): boolean => parts.some((p) => search(p, depth + 1));
    if (t.isUnion()) {
      const booleans = t.types.filter((p) => p.flags & TypeFlags.BooleanLiteral);
      return inner(booleans.length > 1 ? t.types.filter((p) => !booleans.includes(p)) : t.types);
    }
    if (t.isIntersection()) return inner(t.types);
    if (t.flags & TypeFlags.TypeParameter) {
      // `<T extends string>` infers the literal.
      const constraint = checker.getBaseConstraintOfType(t);
      return !!constraint && ((constraint.flags & primitive) !== 0 || search(constraint, depth));
    }
    if (!(t.flags & TypeFlags.Object)) return false;
    if (
      (t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference &&
      inner(checker.getTypeArguments(t as ts.TypeReference))
    ) {
      return true;
    }
    if (t.aliasTypeArguments && inner(t.aliasTypeArguments)) return true;
    if (inner(t.getCallSignatures().map((s) => s.getReturnType()))) return true;
    // `Date`, `Array`: nothing of theirs but their type arguments is asked for.
    const declared = t.symbol?.declarations ?? [];
    if (declared.some((d) => ctx.program.isSourceFileDefaultLibrary(d.getSourceFile()))) {
      return false;
    }
    return (
      inner(checker.getPropertiesOfType(t).map((p) => checker.getTypeOfSymbol(p))) ||
      inner(checker.getIndexInfosOfType(t).map((i) => i.type))
    );
  };
  const result = search(type, 0);
  answers.set(type, result);
  return result;
}
