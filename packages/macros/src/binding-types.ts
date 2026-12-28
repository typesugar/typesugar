/**
 * The types of expressions that use the names a `seq:` or `par:` block binds.
 * Nothing declares those until the block is expanded: the checker gives such
 * a name, and what is read from it, the type `any`, or the type of an outer
 * variable that has the name too.
 */

import * as ts from "typescript";
import { hasRestParameter, isSyntheticNode } from "@typesugar/core";
import { boundByComprehension } from "./diagnostic-suppression-rules.js";
import { BOOLEAN_RESULT_OPERATORS } from "./operators.js";
import { operatorInstance, operatorResult } from "./rewritten-syntax.js";
import { isTypeReference } from "./same-type.js";
import { isSameLiteral } from "./tag-agreement.js";
import { matchTypeParameters, mentions, type ReportParameter } from "./type-arguments.js";

/**
 * Reports `type` for a place of `parameter`: undefined when it isn't known. With
 * `isOuter`, it is what the type would be with the outer variable that a bound name hides.
 */
type Report = (...said: [...Parameters<ReportParameter>, isOuter?: boolean]) => void;

const returned = (signature: ts.Signature): ts.Type => signature.getReturnType();

type CallOrNew = ts.CallExpression | ts.NewExpression;
type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

const isAccess = (e: ts.Expression): e is Access =>
  ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e);

/** The signatures of `callee`, the type of what `e` calls or makes. */
const signaturesFor = (e: CallOrNew, callee: ts.Type | undefined): readonly ts.Signature[] =>
  (ts.isNewExpression(e) ? callee?.getConstructSignatures() : callee?.getCallSignatures()) ?? [];

/** Reads the types of a call's arguments, or of a comprehension's binds. */
export class BindingTypes {
  private readonly checker: ts.TypeChecker;
  /** The types of names, by what they are declared or bound with. Undefined while one is read. */
  private readonly names = new Map<ts.Node, ts.Type | undefined>();
  /** Which operators, and `const`s made with them, are rewritten. Not one that is still being read. */
  private readonly rewritten = new Map<ts.Node, boolean>();

  /** Is it enough to know which type constructor a value has? `Box<any>` says, and `Box.of(x)`, whatever `x` is. */
  private readonly constructorOnly: boolean;

  /** Is a type that rests on a {@link guessesOverload guessed overload} unknown? For an error, which has to be sure. */
  private readonly withoutGuesses: boolean;

  constructor(
    private readonly program: ts.Program,
    { constructorOnly = false, withoutGuesses = false } = {}
  ) {
    this.checker = program.getTypeChecker();
    this.constructorOnly = constructorOnly;
    this.withoutGuesses = withoutGuesses;
  }

  /** {@link matchTypeParameters} of the type `declared` for a parameter, and the argument `value`. */
  match(declared: ts.Type, value: ts.Expression, report: Report): void {
    const { checker } = this;
    const literal = ts.isParenthesizedExpression(value) ? value.expression : value;
    const there = checker.getNonNullableType(declared);
    if (
      !isSyntheticNode(literal) &&
      ts.isObjectLiteralExpression(literal) &&
      !literal.properties.some(ts.isSpreadAssignment)
    ) {
      const values = literal.properties.map((p) =>
        ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) && p.name
      );
      const names = literal.properties.map((p) => p.name && checker.getSymbolAtLocation(p.name));
      for (const property of there.getProperties()) {
        const type = checker.getTypeOfSymbol(property);
        const given = values[names.findIndex((n) => n?.name === property.name)];
        if (given) this.match(type, given, report);
        else matchTypeParameters(checker, type, undefined, report);
      }
      if (there.getProperties().length > 0) return;
    }
    const element = checker.isArrayType(there) && there.getNumberIndexType();
    if (element && !isSyntheticNode(literal) && ts.isArrayLiteralExpression(literal)) {
      for (const e of literal.elements) {
        if (ts.isSpreadElement(e)) this.match(declared, e.expression, report);
        else this.match(element, e, report);
      }
      return;
    }
    const type = this.typeOf(value);
    const outer = type ? undefined : this.asOuter(value)?.type;
    matchTypeParameters(checker, declared, type ?? outer, (...said) =>
      report(...said, outer !== undefined)
    );
  }

  /** The type of a comprehension's bind, or undefined when it can't be told, or is `any`. */
  typeOfBind(value: ts.Expression): ts.Type | undefined {
    // An array, whatever is in it.
    const isArray = !isSyntheticNode(value) && ts.isArrayLiteralExpression(value);
    const type = isArray ? this.checker.getTypeAtLocation(value) : this.typeHere(value);
    return type && type.flags & ts.TypeFlags.Any ? undefined : type;
  }

  /**
   * What `value.map(…)` passes to its callback: the `A` of a `Box<A>`, by the
   * method's own declaration. Undefined when that can't be told, when the
   * value is made with an operator that is rewritten to a typeclass's method,
   * or when it is less than the value holds: `map` may pass a `NonNullable<A>`.
   */
  mappedFrom(value: ts.Expression): ts.Type | undefined {
    if (isSyntheticNode(value) || this.usesRewrittenOperator(value)) return undefined;
    const type = this.typeHere(value);
    const passed = this.passedByMap(type);
    // `Valid<A> | Invalid`, whose one `map` never calls back.
    if (!type || !passed || passed.flags & ts.TypeFlags.Never) return undefined;
    const { checker } = this;
    const held = this.typeArgumentsOf(type);
    const isLess = (than: ts.Type) =>
      checker.isTypeAssignableTo(passed, than) && !checker.isTypeAssignableTo(than, passed);
    return held.includes(passed) || !held.some(isLess) ? passed : undefined;
  }

  /**
   * The type that `value` would have with the outer variable that `name`, a bound
   * name in it, hides: that is the checker's type for it. Undefined when nothing
   * is hidden, or both have the same type.
   */
  asOuter(value: ts.Expression): { name: ts.Identifier; type: ts.Type } | undefined {
    const name = isSyntheticNode(value) ? undefined : this.boundNameIn(value, true);
    return name && { name, type: this.checker.getTypeAtLocation(value) };
  }

  /** The first name in `values` that {@link asOuter} is about. */
  hidingNameIn(values: readonly ts.Expression[]): ts.Identifier | undefined {
    for (const value of values) {
      const outer = this.asOuter(value);
      if (outer) return outer.name;
    }
    return undefined;
  }

  /** Does the type of `value` rest on a name that a comprehension binds? */
  isBound(value: ts.Expression): boolean {
    return !isSyntheticNode(value) && this.boundNameIn(value) !== undefined;
  }

  /** The checker's type of `value`, `any` too, unless it rests on a name that a comprehension binds. */
  typeHere(value: ts.Expression): ts.Type | undefined {
    if (isSyntheticNode(value)) return undefined;
    return this.boundNameIn(value) ? this.typeOf(value) : this.checker.getTypeAtLocation(value);
  }

  /**
   * The first name in `node` that a comprehension binds, or with `isHiding`
   * only one that hides an outer variable of another type, if the checker's type
   * of `node` rests on it. That of `new Box<number>(t)` doesn't, nor that of `load(t)`
   * when all that `load` returns is a `Box<User>`.
   */
  private boundNameIn(node: ts.Node, isHiding = false): ts.Identifier | undefined {
    return this.inTypeOf(node, (name) => {
      if (!ts.isIdentifier(name)) return undefined;
      const bound = boundByComprehension(name, this.program);
      if (!bound || !isHiding) return bound && name;
      if (!bound.hides) return undefined;
      const [own, outer] = [this.typeOfName(name), this.declaredTypeOf(name)];
      return own && outer && isSameLiteral(own, outer) ? undefined : name;
    });
  }

  /** The first answer of `find` for a part of `node`, or itself, that the checker's type of `node` rests on. */
  private inTypeOf<T extends ts.Node | true>(
    node: ts.Node,
    find: (part: ts.Node) => T | false | undefined
  ): T | undefined {
    if (isAlwaysBoolean(node)) return undefined;
    const found = find(node);
    if (found) return found;
    const search = (n: ts.Node) => this.inTypeOf(n, find);
    if (ts.isTypeNode(node)) return undefined;
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      if (node.type) return undefined;
      return ts.isBlock(node.body) ? firstOf(returnedIn(node.body), search) : search(node.body);
    }
    if (ts.isAssertionExpression(node) && !ts.isConstTypeReference(node.type)) return undefined;
    if (ts.isConditionalExpression(node)) return search(node.whenTrue) ?? search(node.whenFalse);
    if (ts.isCallOrNewExpression(node)) {
      const inCallee = search(node.expression);
      if (inCallee || node.typeArguments) return inCallee;
      const inArguments = firstOf(node.arguments ?? [], search);
      if (!inArguments) return undefined;
      const callee = this.checker.getTypeAtLocation(node.expression);
      const says = this.fromSignatures(signaturesFor(node, callee), returned);
      return says ? undefined : inArguments;
    }
    return ts.forEachChild(node, search);
  }

  /**
   * Does the checker's type of `node` rest on an operator, there or in a `const` that it reads,
   * that is rewritten to a typeclass's method? To the checker, `v * w` of two vectors is a number.
   */
  private usesRewrittenOperator(node: ts.Node): boolean {
    const isRewritten = this.inTypeOf(node, (part) => {
      if (ts.isBinaryExpression(part) || ts.isPrefixUnaryExpression(part)) {
        return this.isRewritten(part, () => this.givesInstanceType(part));
      }
      const from =
        ts.isIdentifier(part) && this.checker.getSymbolAtLocation(part)?.valueDeclaration;
      if (!from || !ts.isVariableDeclaration(from) || from.type || !isConst(from)) return false;
      const { initializer } = from;
      return (
        initializer !== undefined &&
        this.isRewritten(from, () => this.usesRewrittenOperator(initializer))
      );
    });
    return isRewritten === true;
  }

  /** What `find` says of `node`, asked once: its answer may rest on `node`, as in `const s = create(() => s.port + 1)`. */
  private isRewritten(node: ts.Node, find: () => boolean): boolean {
    let found = this.rewritten.get(node);
    if (found === undefined) {
      this.rewritten.set(node, false);
      found = find();
      this.rewritten.set(node, found);
    }
    return found;
  }

  private givesInstanceType(operator: ts.BinaryExpression | ts.PrefixUnaryExpression): boolean {
    try {
      return operatorInstance(this.program, operator) !== undefined;
    } catch {
      return true; // It may be: the rewrite of the operator itself says what failed.
    }
  }

  /** The type of `e`, or undefined when it isn't {@link isKnown}. */
  typeOf(e: ts.Expression): ts.Type | undefined {
    const { checker } = this;
    if (isSyntheticNode(e)) return undefined;
    if (ts.isParenthesizedExpression(e)) return this.typeOf(e.expression);
    if (ts.isNonNullExpression(e)) {
      const type = this.typeOf(e.expression);
      return type && checker.getNonNullableType(type);
    }
    const type = checker.getTypeAtLocation(e);
    const isRight = () =>
      !this.boundNameIn(e, true) &&
      !(this.withoutGuesses && this.guessesOverload(e)) &&
      !this.usesRewrittenOperator(e);
    if (this.isKnown(type) && isRight()) return type;
    const followed = this.followed(e);
    return followed && this.isKnown(followed) ? followed : undefined;
  }

  /**
   * Has the checker chosen between overloads in `node` by a bound name, whose type it doesn't
   * know? It takes the first: `Failed` for `load(t)`, with `load(x: string): Failed` and then
   * `load(x: number): Task<User>`. Not when all of them return one type, or one type constructor
   * where that is enough.
   */
  private guessesOverload(node: ts.Node): boolean {
    if (ts.isTypeNode(node)) return false;
    if (ts.isCallOrNewExpression(node)) {
      const callee = this.checker.getTypeAtLocation(node.expression);
      const given = node.arguments ?? [];
      const [first, ...others] = signaturesFor(node, callee)
        .filter((signature) => takes(signature, given.length))
        .map(returned);
      const differ = others.some(
        (type) =>
          type !== first && !(this.constructorOnly && type.symbol && type.symbol === first.symbol)
      );
      if (differ && given.some((argument) => this.boundNameIn(argument))) return true;
    }
    return ts.forEachChild(node, (child) => this.guessesOverload(child)) === true;
  }

  private isKnown(type: ts.Type): boolean {
    if (!this.constructorOnly) return !mentions(this.checker, type, ts.TypeFlags.Any);
    // `A`, `A & Tagged` or `Fields[K]`, of a method's own type parameter.
    const { Any, InstantiableNonPrimitive } = ts.TypeFlags;
    const parts = type.isUnionOrIntersection() ? type.types : [type];
    return !parts.some((part) => part.flags & (Any | InstantiableNonPrimitive));
  }

  /** The declared type of the variable that `name` is to the checker, whatever a test narrows it to. */
  private declaredTypeOf(name: ts.Identifier): ts.Type | undefined {
    const symbol = this.checker.resolveName(name.text, name, ts.SymbolFlags.Value, false);
    return symbol && this.checker.getTypeOfSymbol(symbol);
  }

  /**
   * Does a test around `e` narrow the checker's type of it, which is `declared`
   * without one? What the test says of another type isn't known.
   */
  private isNarrowed(e: ts.Expression, declared: ts.Type | undefined): boolean {
    const isAny = !declared || (declared.flags & ts.TypeFlags.Any) !== 0;
    return !isAny && !isSameLiteral(this.checker.getTypeAtLocation(e), declared);
  }

  /** The type of `e` by what it is made from, each name by its own declaration or step. */
  private followed(e: ts.Expression): ts.Type | undefined {
    if (ts.isIdentifier(e)) {
      return this.isNarrowed(e, this.declaredTypeOf(e)) ? undefined : this.typeOfName(e);
    }
    if (ts.isAwaitExpression(e)) {
      const promised = this.typeOf(e.expression);
      return promised && this.checker.getAwaitedType(promised);
    }
    if (isAccess(e)) return this.typeOfMember(e);
    if (ts.isBinaryExpression(e)) return this.madeByOperator(e);
    if (ts.isCallOrNewExpression(e)) {
      if (ts.isOptionalChain(e)) return undefined;
      const signatures = signaturesFor(e, this.typeOf(e.expression));
      return this.fromSignatures(signatures, returned, { allowOwn: this.constructorOnly });
    }
    return undefined;
  }

  /** The type of `v * w`, for an operator that is rewritten to a method which gives another `V`, and of a sum. */
  private madeByOperator(e: ts.BinaryExpression): ts.Type | undefined {
    try {
      const type = operatorResult(this.program, e);
      if (type) return type === true ? undefined : type;
    } catch {
      return undefined; // The rewrite of the operator itself says what failed.
    }
    return e.operatorToken.kind === ts.SyntaxKind.PlusToken ? this.typeOfSum(e) : undefined;
  }

  /** `n + 1`: a number for two of them, a string if one is. */
  private typeOfSum({ left, right }: ts.BinaryExpression): ts.Type | undefined {
    const { checker } = this;
    const [a, b] = [left, right].map((operand) => {
      const type = this.typeOf(operand);
      return type && checker.getBaseTypeOfLiteralType(type);
    });
    if (!a || !b) return undefined;
    if (a.flags & ts.TypeFlags.String || b.flags & ts.TypeFlags.String) {
      return a.flags & ts.TypeFlags.String ? a : b;
    }
    return a === b && a.flags & (ts.TypeFlags.Number | ts.TypeFlags.BigInt) ? a : undefined;
  }

  private typeOfMember(access: Access): ts.Type | undefined {
    const { expression } = access;
    const declared = this.memberOf(this.checker.getTypeAtLocation(expression), access);
    if (this.isNarrowed(access, declared)) return undefined;
    return this.memberOf(this.typeOf(expression), access);
  }

  /** The type that `access` has when it reads from a value of the type `on`. */
  private memberOf(on: ts.Type | undefined, access: Access): ts.Type | undefined {
    if (!on) return undefined;
    const { checker } = this;
    // `user?.address.street`: where there is no user, the whole chain is undefined.
    const present = ts.isOptionalChain(access) ? checker.getNonNullableType(on) : on;
    const name = nameReadBy(access);
    const property = name === undefined ? undefined : this.propertyOf(present, name);
    const type = property ?? indexedType(present, access);
    const isIndexed = !property && this.program.getCompilerOptions().noUncheckedIndexedAccess;
    return type && (present !== on || isIndexed)
      ? checker.getNullableType(type, ts.TypeFlags.Undefined)
      : type;
  }

  private propertyOf(on: ts.Type | undefined, name: string): ts.Type | undefined {
    const member = on && this.checker.getPropertyOfType(on, name);
    return member && this.checker.getTypeOfSymbol(member);
  }

  /**
   * What `read` gives for each of a method's signatures, if that is one type. The
   * method's own type parameters, which are up to the call, may only be in it
   * with `allowOwn`: `Box<A>`.
   */
  private fromSignatures(
    signatures: readonly ts.Signature[],
    read: (signature: ts.Signature) => ts.Type | undefined,
    { allowOwn = false } = {}
  ): ts.Type | undefined {
    const [type, ...others] = signatures.map((signature) => {
      const own = signature.getTypeParameters() ?? [];
      const type = read(signature);
      let fixed = true;
      if (type && !allowOwn) {
        matchTypeParameters(this.checker, type, undefined, (p) => (fixed &&= !own.includes(p)));
      }
      return fixed ? type : undefined;
    });
    return others.every((t) => t === type) ? type : undefined;
  }

  private typeOfName(name: ts.Identifier): ts.Type | undefined {
    const from =
      boundByComprehension(name, this.program)?.step ??
      this.checker.getSymbolAtLocation(name)?.valueDeclaration;
    if (!from || isSyntheticNode(from) || this.names.has(from)) return from && this.names.get(from);
    this.names.set(from, undefined);
    const type = ts.isBinaryExpression(from)
      ? this.typeOfBinding(from)
      : ts.isVariableDeclaration(from) && !from.type && from.initializer && isConst(from)
        ? this.typeOf(from.initializer)
        : ts.isParameter(from) && !from.type && !from.initializer && !from.dotDotDotToken
          ? this.typeOfCallbackParameter(from)
          : undefined;
    this.names.set(from, type);
    return type;
  }

  /** `b` in `b << value`, which is what the value's `map` passes, and in `b = value`. */
  private typeOfBinding(binding: ts.BinaryExpression): ts.Type | undefined {
    const type = this.typeOf(binding.right);
    if (!type || binding.operatorToken.kind === ts.SyntaxKind.EqualsToken) return type;
    if (hasFallback(binding)) return undefined;
    const passed = this.passedByMap(type) ?? type.getNumberIndexType();
    if (passed) return passed;
    // Without a `map`, which of two type arguments a value holds (`Either<E, A>`) isn't known here.
    const args = this.typeArgumentsOf(type);
    return args.length === 1 ? args[0] : undefined;
  }

  private typeArgumentsOf(type: ts.Type): readonly ts.Type[] {
    if (isTypeReference(type)) return this.checker.getTypeArguments(type);
    return (isOwnAlias(type.aliasSymbol) && type.aliasTypeArguments) || [];
  }

  /** `x` in `b.map((x) => f(x))`. */
  private typeOfCallbackParameter(parameter: ts.ParameterDeclaration): ts.Type | undefined {
    const fn = parameter.parent;
    const call = fn.parent;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) {
      return undefined;
    }
    const at = call.arguments.findIndex((arg) => arg === fn);
    const method = this.typeOfMember(call.expression);
    return this.passedToCallback(method, at, fn.parameters.indexOf(parameter));
  }

  /** What `method` passes as argument `index` to the callback that it takes as argument `at`. */
  private passedToCallback(method: ts.Type | undefined, at: number, index: number) {
    const { checker } = this;
    return this.fromSignatures(method?.getCallSignatures() ?? [], (signature) => {
      const callback = signature.getParameters()[at];
      const [taken] = callback
        ? checker.getNonNullableType(checker.getTypeOfSymbol(callback)).getCallSignatures()
        : [];
      const parameters = taken?.getParameters() ?? [];
      const isRest = index === parameters.length - 1 && hasRestParameter(taken);
      const own = isRest ? undefined : parameters[index];
      return own ? checker.getTypeOfSymbol(own) : undefined;
    });
  }

  private passedByMap(type: ts.Type | undefined): ts.Type | undefined {
    return this.passedToCallback(this.propertyOf(type, "map"), 0, 0);
  }
}

/** Whatever it compares, and with an instance too. */
function isAlwaysBoolean(node: ts.Node): boolean {
  if (ts.isPrefixUnaryExpression(node)) return node.operator === ts.SyntaxKind.ExclamationToken;
  return ts.isBinaryExpression(node) && BOOLEAN_RESULT_OPERATORS.has(node.operatorToken.kind);
}

/** What the function with this body returns, not one inside it. */
function returnedIn(body: ts.Node): ts.Expression[] {
  const returned: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node)) returned.push(...(node.expression ? [node.expression] : []));
    else if (!ts.isFunctionLike(node) && !ts.isClassLike(node)) ts.forEachChild(node, visit);
  };
  visit(body);
  return returned;
}

function firstOf<A, B>(list: readonly A[], find: (item: A) => B | undefined): B | undefined {
  for (const item of list) {
    const found = find(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Can `signature` be called with `count` arguments? */
function takes(signature: ts.Signature, count: number): boolean {
  const parameters = signature.getParameters();
  if (count > parameters.length) return hasRestParameter(signature);
  return parameters.slice(count).every(({ valueDeclaration: declared }) => {
    if (!declared || !ts.isParameter(declared)) return true;
    return declared.questionToken || declared.initializer || declared.dotDotDotToken;
  });
}

/** The name that `access` reads, where it is written: `x` in `p.x` and `p["x"]`, `0` in `pair[0]`. */
function nameReadBy(access: Access): string | undefined {
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  const { argumentExpression: key } = access;
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : undefined;
}

/** What `on` holds for a key that isn't one of its properties, if `access` can read that. */
function indexedType(on: ts.Type, access: Access): ts.Type | undefined {
  const element = ts.isElementAccessExpression(access) ? on.getNumberIndexType() : undefined;
  return element ?? on.getStringIndexType();
}

function isConst({ parent }: ts.VariableDeclaration): boolean {
  return (parent.flags & ts.NodeFlags.Const) !== 0;
}

/** Is `binding` the left of `b << value ?? other`, whose `other` may hold another type? */
function hasFallback(binding: ts.BinaryExpression): boolean {
  const { BarBarToken, QuestionQuestionToken } = ts.SyntaxKind;
  let { parent } = binding;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  return (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === BarBarToken ||
      parent.operatorToken.kind === QuestionQuestionToken)
  );
}

/** Not for `type Many<A> = Option<A[]>`: a value of it holds an `A[]`, not an `A`. */
function isOwnAlias(alias: ts.Symbol | undefined): boolean {
  const declaration = alias?.declarations?.find(ts.isTypeAliasDeclaration);
  return declaration !== undefined && !ts.isTypeReferenceNode(declaration.type);
}
