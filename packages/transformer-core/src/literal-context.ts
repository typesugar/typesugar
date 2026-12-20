/**
 * Which type is a literal in an erased constructor's argument wanted as?
 *
 * TypeScript keeps `"failed"` in `Box({ type: "failed" })` a literal where the
 * type it goes to has one there (`const x: Box<State> = …`), and widens it to
 * `string` elsewhere. The source's checker has decided that for a call it sees
 * in its place, and its answer stands. It can't for one inside a macro: in
 * `const x: Promise<Box<State>> = let: { … } yield: Box({ type: "failed" })` or
 * `match(m).case(…).then(Box("low"))` the context stops at the macro. There
 * the checker is asked what the whole macro expression is wanted as, and that
 * type is followed back to the call. Past an ordinary call
 * (`level(Box("").value)`) it can't be followed: how the result depends on
 * the argument is the function's to say. Then the answer is "maybe".
 */

import * as ts from "typescript";
import type { MacroContextImpl } from "@typesugar/core";
import { generatedScopesOf } from "./generated-scope.js";

type Types = readonly ts.Type[];

/** What a value is wanted as. */
export interface Wanted {
  /** What the source's checker inferred for it. */
  readonly inferred: Types;
  /**
   * What that checker sees it go to. `inferred` follows from it, but is `any`
   * for the whole of `[u.level, "low"]` where `u` is.
   */
  readonly context: Types;
  /** The types it goes to past the macros around it, which that checker didn't see. */
  readonly beyond: Types;
  /** It goes somewhere past those macros that can't be told. */
  readonly untold: boolean;
  /** A literal or a tuple may be wanted there. */
  readonly maybe: boolean;
}

/** Nothing that the source's checker didn't know. */
export const NOTHING: Wanted = {
  inferred: [],
  context: [],
  beyond: [],
  untold: false,
  maybe: false,
};

/**
 * From the types of an outer value to those of one inside it; undefined where
 * they don't say.
 */
type Step = (types: Types) => Types | undefined;

const untold: Step = () => undefined;

/**
 * The type argument that `make<A>(a: A): Box<A>` infers from the argument at
 * `position` of `call`, read from a `Box<…>`. Undefined for any other signature.
 */
export function argumentOfResult(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
  position = 0
): { index: number; of(type: ts.Type): ts.Type | undefined } | undefined {
  const declaration = checker.getResolvedSignature(call)?.declaration;
  if (!declaration || ts.isJSDocSignature(declaration)) return undefined;
  const signature = checker.getSignatureFromDeclaration(declaration);
  const parameter = signature?.parameters[position];
  if (!signature || !parameter) return undefined;
  const returned = signature.getReturnType();
  const index = typeArgumentsOf(checker, returned).indexOf(checker.getTypeOfSymbol(parameter));
  if (index < 0) return undefined;
  const same = (t: ts.Type): boolean =>
    returned.aliasSymbol
      ? t.aliasSymbol === returned.aliasSymbol
      : returned.symbol !== undefined && t.symbol === returned.symbol;
  return { index, of: (t) => (same(t) ? typeArgumentsOf(checker, t)[index] : undefined) };
}

/** What the source's checker took the argument of the constructor call `node` for. */
function inferredArgument(ctx: MacroContextImpl, node: ts.CallExpression): Types {
  const checker = ctx.typeChecker;
  const inferred = argumentOfResult(checker, node)?.of(checker.getTypeAtLocation(node));
  return inferred ? [inferred] : [];
}

/**
 * What the argument of the constructor call `node` is wanted as: by the
 * source's checker, and `beyond` the macros around the call.
 */
export function wantedArgument(
  ctx: MacroContextImpl,
  node: ts.CallExpression,
  beyond: Wanted
): Wanted {
  const type = ctx.typeChecker.getContextualType(node);
  const seen = type ? follow(ctx, [type], [argumentStep(ctx.typeChecker, node, 0)]) : NOTHING;
  return {
    ...beyond,
    inferred: inferredArgument(ctx, node),
    context: seen.beyond,
    maybe: beyond.maybe || seen.maybe,
  };
}

/** What the argument of `node` is wanted as on the other side of the macros around it. */
export function wantedThroughMacros(ctx: MacroContextImpl, node: ts.CallExpression): Wanted {
  const checker = ctx.typeChecker;
  const scopes = generatedScopesOf(ctx);
  let wanted = NOTHING;
  const path: Step[] = [argumentStep(checker, node, 0)];
  const ask = (e: ts.Expression): void => {
    const type = checker.getContextualType(e);
    if (!type) return;
    const found = follow(ctx, [type], path);
    wanted = {
      ...NOTHING,
      beyond: [...wanted.beyond, ...found.beyond],
      untold: wanted.untold || found.untold,
      maybe: wanted.maybe || found.maybe,
    };
  };
  /** In the code a macro was given; and past the macro call it was given to. */
  let crossing = false;
  let crossed = false;
  let n: ts.Node = node;
  const outward = (to: ts.Node, ...steps: Step[]): void => {
    path.unshift(...steps);
    n = to;
  };
  while (n.parent) {
    const { parent }: ts.Node = n;
    crossing ||= scopes.isGivenToMacro(n);
    const inChain = isCallee(n, parent) || ts.isPropertyAccessExpression(parent);
    if (crossed && !inChain) {
      ask(n as ts.Expression);
      crossing = crossed = false;
    }
    if (crossed) {
      // `match(m).case(…).then(Box("low")).else(…)`: still the macro's.
      outward(parent);
    } else if (inChain) {
      outward(parent, untold);
    } else if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      const position = parent.arguments!.indexOf(n as ts.Expression);
      if (crossing) outward(parent, macroResultStep(checker));
      else if (ts.isNewExpression(parent)) outward(parent, untold);
      else outward(parent, argumentStep(checker, parent, position));
      crossed = crossing;
    } else if (
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition !== n) ||
      (ts.isBinaryExpression(parent) && passesOperand(parent, n)) ||
      (ts.isAsExpression(parent) && ts.isConstTypeReference(parent.type))
    ) {
      outward(parent);
    } else if (
      ts.isAwaitExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent)
    ) {
      outward(ts.isSpreadAssignment(parent) ? parent.parent : parent, untold);
    } else if (ts.isArrayLiteralExpression(parent)) {
      const i = parent.elements.indexOf(n as ts.Expression);
      const known = !parent.elements.slice(0, i + 1).some(ts.isSpreadElement);
      outward(parent, known ? (types) => elementOf(checker, types, i) : untold);
    } else if (ts.isPropertyAssignment(parent)) {
      outward(parent.parent, propertyStep(checker, parent.name));
    } else if (
      (ts.isArrowFunction(parent) && parent.body === n) ||
      ts.isReturnStatement(parent) ||
      ts.isYieldExpression(parent)
    ) {
      const fn = ts.isArrowFunction(parent) ? parent : ts.findAncestor(parent, ts.isFunctionLike);
      if (!fn || fn.type) break;
      const returned = ts.isYieldExpression(parent) ? untold : returnStep(checker, fn);
      if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
        outward(fn, returned);
      } else if (
        (ts.isMethodDeclaration(fn) || ts.isGetAccessorDeclaration(fn)) &&
        ts.isObjectLiteralExpression(fn.parent)
      ) {
        const property = propertyStep(checker, fn.name);
        outward(fn.parent, property, ...(ts.isMethodDeclaration(fn) ? [returned] : []));
      } else {
        break;
      }
    } else if (ts.isExpressionStatement(parent)) {
      const slot = valueSlotOf(parent);
      if (!slot) break;
      outward(slot, macroResultStep(checker));
      ask(slot);
      crossing = crossed = false;
    } else {
      // A declaration, an assignment, a cast: the source's checker goes by it.
      break;
    }
  }
  return wanted;
}

function isCallee(n: ts.Node, parent: ts.Node): boolean {
  return (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === n;
}

/** `a ?? b`, `a || b`, the right of `a && b` and `a, b`: the result can be the operand `n`. */
function passesOperand(parent: ts.BinaryExpression, n: ts.Node): boolean {
  const op = parent.operatorToken.kind;
  return (
    op === ts.SyntaxKind.QuestionQuestionToken ||
    op === ts.SyntaxKind.BarBarToken ||
    ((op === ts.SyntaxKind.CommaToken || op === ts.SyntaxKind.AmpersandAmpersandToken) &&
      parent.right === n)
  );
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

/** Where `path` leads from `types`. */
function follow(ctx: MacroContextImpl, types: Types, path: readonly Step[]): Wanted {
  let at = types;
  for (const step of path) {
    const next = step(at);
    if (!next) return { ...NOTHING, untold: at.length > 0, maybe: holdsLiteralType(ctx, at) };
    at = next;
  }
  return { ...NOTHING, beyond: at };
}

const membersOf = (types: Types): Types => types.flatMap((t) => (t.isUnion() ? t.types : [t]));

function typeArgumentsOf(checker: ts.TypeChecker, t: ts.Type): Types {
  if (t.aliasTypeArguments) return t.aliasTypeArguments;
  const reference = (t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference;
  return t.flags & ts.TypeFlags.Object && reference
    ? checker.getTypeArguments(t as ts.TypeReference)
    : [];
}

/** To an argument of `Some(…)`: `State` from an `Option<State>`. */
function argumentStep(checker: ts.TypeChecker, call: ts.CallExpression, position: number): Step {
  const argument = argumentOfResult(checker, call, position);
  if (!argument) return untold;
  return (types) => {
    const found = new Set([...types, ...membersOf(types)].flatMap((t) => argument.of(t) ?? []));
    return found.size > 0 ? [...found] : undefined;
  };
}

/**
 * To the code a macro was given from what its expansion gives: an arm of
 * `match` is that itself, and a `yield` what its `Promise<…>` or `Option<…>` holds.
 */
function macroResultStep(checker: ts.TypeChecker): Step {
  return (types) => {
    const members = [...types, ...membersOf(types)];
    return [...new Set([...members, ...members.flatMap((t) => typeArgumentsOf(checker, t))])];
  };
}

function returnStep(checker: ts.TypeChecker, fn: ts.SignatureDeclaration): Step {
  const modifiers = ts.canHaveModifiers(fn) ? ts.getModifiers(fn) : undefined;
  const isAsync = modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
  if ((fn as ts.FunctionLikeDeclaration).asteriskToken) return untold;
  return (types) => {
    const returned = membersOf(types)
      .flatMap((t) => t.getCallSignatures())
      .map((s) => s.getReturnType());
    return isAsync ? returned.flatMap((t) => checker.getAwaitedType(t) ?? []) : returned;
  };
}

function propertyStep(checker: ts.TypeChecker, name: ts.PropertyName): Step {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)
    ? (types) => propertyOf(checker, types, name.text)
    : untold;
}

function propertyOf(checker: ts.TypeChecker, types: Types, name: string): Types {
  return membersOf(types).flatMap((t) => {
    if (t.flags & ts.TypeFlags.Any) return t;
    const property = checker.getPropertyOfType(t, name);
    return property
      ? checker.getTypeOfSymbol(property)
      : (checker.getIndexTypeOfType(t, ts.IndexKind.String) ?? []);
  });
}

/** Undefined for what isn't an array, like an `Iterable`. */
function elementOf(checker: ts.TypeChecker, types: Types, index: number): Types | undefined {
  const any = types.filter((t) => t.flags & ts.TypeFlags.Any);
  const objects = membersOf(types).filter((t) => t.flags & ts.TypeFlags.Object);
  const arrays = objects.filter((t) => checker.isArrayType(t) || checker.isTupleType(t));
  if (arrays.length < objects.length) return undefined;
  const elements = arrays.flatMap((t) => {
    const at = checker.isTupleType(t) && checker.getPropertyOfType(t, String(index));
    return at
      ? checker.getTypeOfSymbol(at)
      : (checker.getIndexTypeOfType(t, ts.IndexKind.Number) ?? []);
  });
  return [...any, ...elements];
}

/** What the property `name` of an object literal wanted as `wanted` is wanted as. */
export function wantedProperty(ctx: MacroContextImpl, wanted: Wanted, name: string): Wanted {
  const of = (types: Types): Types => propertyOf(ctx.typeChecker, types, name);
  return {
    ...wanted,
    inferred: of(wanted.inferred),
    context: of(wanted.context),
    beyond: of(wanted.beyond),
  };
}

/** What the element at `index` of an array literal wanted as `wanted` is wanted as. */
export function wantedElement(ctx: MacroContextImpl, wanted: Wanted, index: number): Wanted {
  const of = (types: Types): Types | undefined => elementOf(ctx.typeChecker, types, index);
  const beyond = of(wanted.beyond);
  return {
    inferred: of(wanted.inferred) ?? [],
    context: of(wanted.context) ?? [],
    beyond: beyond ?? [],
    untold: wanted.untold || !beyond,
    maybe: wanted.maybe || (!beyond && holdsLiteralType(ctx, wanted.beyond)),
  };
}

/** The types that decide whether a literal in the value stays one. */
function goesTo({ inferred, context, beyond }: Wanted): Types {
  const isAny = inferred.some((t) => t.flags & ts.TypeFlags.Any);
  return [...inferred, ...(isAny ? context : []), ...beyond];
}

/** Does the code past the macros say, or may it, what the value is wanted as? */
export function hasContext({ beyond, untold }: Wanted): boolean {
  return untold || beyond.some((t) => !(t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)));
}

/** The one function type a function is wanted as past the macros, if that is clear. */
export function wantedFunction({ beyond }: Wanted): ts.Type | undefined {
  const functions = new Set(membersOf(beyond).filter((t) => t.getCallSignatures().length > 0));
  const [only] = functions;
  return functions.size === 1 && only.getCallSignatures().length === 1 ? only : undefined;
}

/** Is an array literal wanted as a tuple? */
export function wantsTuple(ctx: MacroContextImpl, wanted: Wanted): boolean | "maybe" {
  const types = membersOf(goesTo(wanted));
  const { maybe } = wanted;
  return types.some((t) => ctx.typeChecker.isTupleType(t)) || (maybe && "maybe");
}

const { TypeFlags } = ts;
const KINDS = [
  {
    like: TypeFlags.StringLike,
    literal: TypeFlags.StringLiteral | TypeFlags.TemplateLiteral | TypeFlags.StringMapping,
  },
  { like: TypeFlags.NumberLike, literal: TypeFlags.NumberLiteral },
  { like: TypeFlags.BigIntLike, literal: TypeFlags.BigIntLiteral },
  { like: TypeFlags.BooleanLike, literal: TypeFlags.BooleanLiteral },
] as const;

/** Is a literal of the type kind `like` (`StringLike`) wanted as a literal? */
export function wantsLiteral(
  ctx: MacroContextImpl,
  wanted: Wanted,
  like: ts.TypeFlags
): boolean | "maybe" {
  const types = goesTo(wanted);
  const asLiteral = KINDS.some(
    (kind) => (kind.like & like) !== 0 && types.some((t) => hasLiteral(ctx, t, kind))
  );
  return asLiteral || (wanted.maybe && "maybe");
}

function hasLiteral(
  ctx: MacroContextImpl,
  t: ts.Type,
  { like, literal }: { like: ts.TypeFlags; literal: ts.TypeFlags }
): boolean {
  // `boolean` is `true | false`, and an enum the union of its members.
  if (t.flags & (TypeFlags.Boolean | TypeFlags.Enum)) return false;
  if (t.isUnion()) {
    if (t.flags & TypeFlags.EnumLiteral) return false;
    const booleans = t.types.filter((p) => p.flags & TypeFlags.BooleanLiteral);
    return t.types.some(
      (p) => !(booleans.length > 1 && booleans.includes(p)) && hasLiteral(ctx, p, { like, literal })
    );
  }
  if (t.isIntersection()) return t.types.some((p) => hasLiteral(ctx, p, { like, literal }));
  if (t.flags & TypeFlags.TypeParameter) {
    // `<T extends string>` infers the literal.
    const constraint = ctx.typeChecker.getBaseConstraintOfType(t);
    return !!constraint && (constraint.flags & like) !== 0;
  }
  return (t.flags & literal) !== 0;
}

/** Types belong to one program, so an answer holds for as long as the type does. */
const shaped = new WeakMap<ts.Type, boolean>();

/**
 * Does, or may, a literal in the value have another type than the source's
 * checker gives it, for what is wanted past the macros?
 */
export function shapesLiterals(ctx: MacroContextImpl, { beyond, maybe }: Wanted): boolean {
  return maybe || holdsLiteralType(ctx, beyond);
}

/** Is there a literal or a tuple in one of `types`, at any depth? */
function holdsLiteralType(ctx: MacroContextImpl, types: Types): boolean {
  const checker = ctx.typeChecker;
  const visited = new Set<ts.Type>();
  const search = (t: ts.Type, depth: number): boolean => {
    if (KINDS.some((kind) => hasLiteral(ctx, t, kind)) || checker.isTupleType(t)) return true;
    if (visited.has(t)) return false;
    // Too deep or wide to look through: there may be.
    if (depth > 8 || visited.size > 500) return true;
    visited.add(t);
    const inner = (parts: Types): boolean => parts.some((p) => search(p, depth + 1));
    if (t.isUnionOrIntersection()) return inner(t.types);
    if (!(t.flags & TypeFlags.Object)) return false;
    const typeArguments = typeArgumentsOf(checker, t);
    if (inner(typeArguments)) return true;
    // Of `Date` or `Array`, only the type arguments are the user's.
    const declared = t.symbol?.declarations ?? [];
    if (declared.some((d) => ctx.program.isSourceFileDefaultLibrary(d.getSourceFile()))) {
      return false;
    }
    // Not the methods of an `Option<A>`: `zip` gives a tuple, whatever `A` is.
    const members = checker
      .getPropertiesOfType(t)
      .filter((p) => typeArguments.length === 0 || !(p.flags & ts.SymbolFlags.Method));
    return (
      inner(members.map((p) => checker.getTypeOfSymbol(p))) ||
      inner(t.getCallSignatures().map((s) => s.getReturnType())) ||
      inner(checker.getIndexInfosOfType(t).map((i) => i.type))
    );
  };
  return types.some((t) => {
    let answer = shaped.get(t);
    if (answer === undefined) {
      visited.clear();
      shaped.set(t, (answer = search(t, 0)));
    }
    return answer;
  });
}
