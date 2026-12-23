/**
 * What running code can change, for the inliner (BUILD-TIME ONLY).
 *
 * Substituting an argument for a parameter reads it where the body uses it,
 * not at the call. That is the same value unless something in between can
 * write to it, so the inliner asks two things here: can this argument change
 * ({@link canChange}), and can this part of the body write ({@link mayWrite})?
 *
 * Both answer yes when they can't tell; the argument is then evaluated first,
 * as the call does. Everything is read from declarations the user wrote,
 * found through the checker, and cached by declaration.
 *
 * Getters, and the conversions an operator runs (`valueOf`), count as reads.
 */

import * as ts from "typescript";
import {
  assignmentTargets,
  isConstVariable,
  isOwnTarget,
  isSyntheticNode,
  skipErasures,
  type MacroContext,
} from "@typesugar/core";
import type { DictMethodMap } from "./specialize.js";

/** The methods of the instance that a name in the source refers to, if it is a known one. */
export type InstanceMethodsOf = (name: ts.Identifier) => DictMethodMap | undefined;

/** A function being run: its parameters stand for `args`, which belong to `caller`. */
export interface Frame {
  readonly fn: ts.Node;
  readonly args: readonly ts.Expression[];
  readonly caller?: Frame;
  /** Set once the answer depends on `args`, so holds for this call only. */
  usesArgs?: boolean;
}

/** Per context (one per file): the functions known to write or not, whatever they are given. */
const answers = new WeakMap<MacroContext, Map<ts.Node, boolean>>();

/** Functions followed for one question before it is answered yes: they can call each other without end. */
const MAX_FUNCTIONS = 200;

/** Can running `node`, a part of `frame.fn`, change anything `frame.fn` did not make itself? */
export function mayWrite(
  ctx: MacroContext,
  node: ts.Node,
  frame: Frame,
  methodsOf: InstanceMethodsOf | undefined,
  running: ReadonlySet<ts.Node> = new Set([frame.fn]),
  followed: { count: number } = { count: 0 }
): boolean {
  const { program, typeChecker: checker } = ctx;
  if (!(checker as ts.TypeChecker | undefined)) return true;

  const visit = (n: ts.Node): boolean => {
    if (ts.isTypeNode(n)) return false;
    if (
      ts.isDeleteExpression(n) ||
      ts.isAwaitExpression(n) ||
      ts.isYieldExpression(n) ||
      ts.isTaggedTemplateExpression(n) ||
      ts.isClassLike(n) ||
      // `using`: disposing of it runs code.
      (ts.isVariableDeclarationList(n) && (n.flags & ts.NodeFlags.Using) !== 0) ||
      assignsNestedArrayPattern(n)
    ) {
      return true;
    }
    if (assignmentTargets(n).some((target) => !isOwnTarget(program, target, frame.fn))) return true;
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && callWrites(n)) return true;
    if (iteratesIn(n) && !readsHeldValues(ctx, n)) return true;
    // A function written here counts as run here: it is, or it is passed on.
    return ts.forEachChild(n, visit) ?? false;
  };

  const callWrites = (call: ts.CallExpression | ts.NewExpression): boolean => {
    if (isSyntheticNode(call)) return true;
    const args = call.arguments ?? [];
    if (calledDeclarations(call).every((d) => isReadOnlyBuiltin(ctx, d))) {
      return args.some((a) =>
        !ts.isSpreadElement(a) && isCallable(a)
          ? runs(a, [], frame)
          : !isReadOnlyArgument(ctx, call, a)
      );
    }
    if (ts.isNewExpression(call) || args.some(ts.isSpreadElement)) return true;
    return runs(call.expression, args, frame);
  };

  /** What is called: for a method of a union, that of each member; `undefined` if it isn't clear. */
  const calledDeclarations = (
    call: ts.CallExpression | ts.NewExpression
  ): readonly (ts.Declaration | undefined)[] => {
    const callee = skipErasures(call.expression);
    if (ts.isPropertyAccessExpression(callee)) {
      const declarations = checker.getSymbolAtLocation(callee.name)?.declarations ?? [];
      return declarations.length > 0 ? declarations : [undefined];
    }
    // `f: typeof isNaN` has the built-in's type, and is any function.
    return ts.isIdentifier(callee) && isFromLib(callee)
      ? [checker.getResolvedSignature(call)?.declaration]
      : [undefined];
  };

  const isFromLib = (name: ts.Identifier): boolean => {
    // Packages add members to `interface String`: only the variable says which value it is.
    const declarations = declarationsOf(ctx, name).filter((d) => !ts.isInterfaceDeclaration(d));
    return (
      declarations.length > 0 &&
      declarations.every((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()))
    );
  };

  const isCallable = (e: ts.Expression): boolean => {
    if (isSyntheticNode(e)) return true;
    const type = checker.getTypeAtLocation(e);
    return (
      (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 ||
      (type.isUnion() ? type.types : [type]).some((t) => t.getCallSignatures().length > 0)
    );
  };

  /** Can calling the function `callee`, an expression of `owner`, with `args` of `frame` write? */
  const runs = (
    callee: ts.Expression,
    args: readonly ts.Expression[],
    owner: Frame | undefined
  ): boolean => {
    const e = sourceOf(skipErasures(callee));
    if (!e) return true;
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
      // A function of the caller's is written there; one of `owner`'s was counted with it.
      if (owner === frame) return false;
      if (++followed.count > MAX_FUNCTIONS) return true;
      const scope = owner ?? { fn: e, args: [] };
      return partsOf(e).some((part) => mayWrite(ctx, part, scope, methodsOf, running, followed));
    }
    if (ts.isPropertyAccessExpression(e)) {
      const receiver = argumentFor(skipErasures(e.expression), owner);
      const name = receiver && sourceOf(skipErasures(receiver.e));
      if (!name || !ts.isIdentifier(name)) return true;
      const method = methodsOf?.(name)?.methods.get(e.name.text);
      const fn = method && (method.declaration ?? method.node);
      return !fn || functionWrites(fn, args);
    }
    if (!ts.isIdentifier(e)) return true;
    const passed = argumentFor(e, owner);
    if (!passed) return true;
    if (passed.e !== e) return runs(passed.e, args, passed.owner);
    const declarations = declarationsOf(ctx, e);
    const [declaration] = declarations;
    if (declarations.length !== 1 || declaration.getSourceFile() !== ctx.sourceFile) {
      return !isReadOnlyFunction(e);
    }
    const fn =
      ts.isVariableDeclaration(declaration) && isConstVariable(declaration)
        ? declaration.initializer && skipErasures(declaration.initializer)
        : declaration;
    return !fn || functionWrites(fn, args);
  };

  /** `String`, `Number`, ... passed by name. */
  const isReadOnlyFunction = (e: ts.Identifier): boolean => {
    const signatures = checker.getTypeAtLocation(e).getCallSignatures();
    return (
      isFromLib(e) &&
      signatures.length > 0 &&
      signatures.every((s) => s.declaration && isReadOnlyBuiltin(ctx, s.declaration))
    );
  };

  /** What `e`, an expression of `owner`, is when it names a parameter: the argument given for it. */
  const argumentFor = (
    e: ts.Expression,
    owner: Frame | undefined
  ): { e: ts.Expression; owner: Frame | undefined } | undefined => {
    if (!owner || !ts.isIdentifier(e) || isSyntheticNode(e)) return { e, owner };
    const declaration = declarationsOf(ctx, e)[0];
    if (!declaration || !ts.isParameter(declaration)) return { e, owner };
    if (!isFunction(owner.fn)) return undefined;
    const index = owner.fn.parameters.filter((p) => !isThis(p)).indexOf(declaration);
    if (index < 0 || declaration.dotDotDotToken || !ts.isIdentifier(declaration.name)) {
      return undefined;
    }
    if (isAssigned(ctx, declaration)) return undefined;
    owner.usesArgs = true;
    const arg = owner.args[index];
    return arg && argumentFor(skipErasures(arg), owner.caller);
  };

  const functionWrites = (fn: ts.Node, args: readonly ts.Expression[]): boolean => {
    let known = answers.get(ctx);
    if (!known) answers.set(ctx, (known = new Map()));
    const answer = known.get(fn);
    if (answer !== undefined) return answer;
    // One that calls itself is not followed.
    if (running.has(fn) || !isFunction(fn) || !fn.body || fn.asteriskToken) return true;
    if (++followed.count > MAX_FUNCTIONS) return true;
    const inner: Frame = { fn, args, caller: frame };
    const within = new Set([...running, fn]);
    const writes = partsOf(fn).some((part) =>
      mayWrite(ctx, part, inner, methodsOf, within, followed)
    );
    if (!inner.usesArgs && followed.count <= MAX_FUNCTIONS) known.set(fn, writes);
    return writes;
  };

  return visit(node);
}

function isFunction(
  node: ts.Node
): node is
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node)
  );
}

/** What calling `fn` evaluates: its parameters' defaults and patterns, and its body. */
function partsOf(fn: ts.SignatureDeclaration & { readonly body?: ts.Node }): ts.Node[] {
  return fn.body ? [...fn.parameters, fn.body] : [...fn.parameters];
}

function isThis(p: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(p.name) && p.name.escapedText === "this";
}

/** The expression in the source that `e` is or copies; undefined when it is generated. */
function sourceOf(e: ts.Expression): ts.Expression | undefined {
  const source = ts.getOriginalNode(e);
  if (source.kind !== e.kind || isSyntheticNode(source) || !source.getSourceFile())
    return undefined;
  return source as ts.Expression;
}

function declarationsOf(ctx: MacroContext, name: ts.Identifier): readonly ts.Declaration[] {
  const { typeChecker } = ctx as Partial<MacroContext>;
  if (!typeChecker) return [];
  let symbol =
    name.parent && ts.isShorthandPropertyAssignment(name.parent)
      ? typeChecker.getShorthandAssignmentValueSymbol(name.parent)
      : typeChecker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = typeChecker.getAliasedSymbol(symbol);
  return symbol?.declarations ?? [];
}

/** Does `n` itself take values from an iterator: `...xs`, `for (const x of xs)`, `const [a] = xs`? */
function iteratesIn(n: ts.Node): boolean {
  return (
    ts.isSpreadElement(n) ||
    ts.isForOfStatement(n) ||
    ts.isArrayBindingPattern(n) ||
    (isPlainAssignment(n) && ts.isArrayLiteralExpression(n.left))
  );
}

function isPlainAssignment(n: ts.Node): n is ts.BinaryExpression {
  return ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}

/** `[[a]] = xs`, `({ p: [a] } = o)`, `for ([a] of xs)`: what the inner pattern iterates isn't written. */
function assignsNestedArrayPattern(n: ts.Node): boolean {
  const hasArray = (part: ts.Node): boolean =>
    ts.isArrayLiteralExpression(part) || (ts.forEachChild(part, hasArray) ?? false);
  if (ts.isForOfStatement(n)) {
    return !ts.isVariableDeclarationList(n.initializer) && hasArray(n.initializer);
  }
  if (!isPlainAssignment(n)) return false;
  const { left } = n;
  if (!ts.isArrayLiteralExpression(left) && !ts.isObjectLiteralExpression(left)) return false;
  return ts.forEachChild(left, hasArray) ?? false;
}

/** Does `n`, which takes values from an iterator, take them from something that holds them? */
function readsHeldValues(ctx: MacroContext, n: ts.Node): boolean {
  const typeOf = (part: ts.Node): ts.Type | undefined =>
    isSyntheticNode(part) ? undefined : ctx.typeChecker.getTypeAtLocation(part);
  if (ts.isSpreadElement(n) || ts.isForOfStatement(n))
    return holdsItsValues(ctx, typeOf(n.expression));
  if (ts.isBinaryExpression(n)) return holdsItsValues(ctx, typeOf(n.right));
  // A pattern's own type is only what it asks for.
  const declaration = n.parent;
  if (!ts.isVariableDeclaration(declaration)) return holdsItsValues(ctx, typeOf(declaration));
  if (declaration.initializer) return holdsItsValues(ctx, typeOf(declaration.initializer));
  const loop = declaration.parent.parent;
  const looped = ts.isForOfStatement(loop) ? typeOf(loop.expression) : undefined;
  if (!looped || !holdsItsValues(ctx, looped)) return false;
  // A map gives pairs.
  return (
    /^(Readonly)?Map$/.test(looped.getSymbol()?.name ?? "") ||
    holdsItsValues(ctx, looped.getNumberIndexType())
  );
}

const COLLECTIONS: ReadonlySet<string> = new Set(["Set", "ReadonlySet", "Map", "ReadonlyMap"]);
/** Lib types, besides arrays, that hold the values iterating them gives. */
const HOLDERS: ReadonlySet<string> = new Set([
  ...COLLECTIONS,
  ...["String", "ArrayIterator", "MapIterator", "SetIterator"],
]);

/** Does iterating a `type` only read values it holds? A generator runs code instead. */
function holdsItsValues(ctx: MacroContext, type: ts.Type | undefined): boolean {
  if (!type) return false;
  const { program, typeChecker: checker } = ctx;
  return (type.isUnion() ? type.types : [type]).every((member) => {
    const t = checker.getApparentType(member);
    if (checker.isArrayType(t) || checker.isTupleType(t)) return true;
    const symbol = t.getSymbol();
    return (
      symbol !== undefined &&
      HOLDERS.has(symbol.name) &&
      (symbol.declarations ?? []).some((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()))
    );
  });
}

/** Lib interfaces whose members read an iterable given to them, or move a regular expression. */
const USES_ARGUMENTS: ReadonlySet<string> = new Set([
  ...["ArrayConstructor", "MapConstructor", "SetConstructor", "String"],
]);

/** Can the read-only built-in that `call` calls be given `arg`, no function, and still write nothing? */
function isReadOnlyArgument(
  ctx: MacroContext,
  call: ts.CallExpression | ts.NewExpression,
  arg: ts.Expression
): boolean {
  const owner = ctx.typeChecker.getResolvedSignature(call)?.declaration?.parent;
  if (!owner || !ts.isInterfaceDeclaration(owner)) return false;
  if (!USES_ARGUMENTS.has(owner.name.text)) {
    // Functions may be among the values spread into an array's method.
    return !ts.isSpreadElement(arg) || READ_ONLY.has(owner.name.text);
  }
  if (isSyntheticNode(arg) || ts.isSpreadElement(arg)) return false;
  if (ts.isRegularExpressionLiteral(arg)) return true;
  if (ts.isObjectLiteralExpression(arg)) {
    // `{ length: 3 }`, but not one with an iterator or a `valueOf`.
    return arg.properties.every(
      (p) =>
        (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
        !ts.isComputedPropertyName(p.name) &&
        isPrimitive(ctx.typeChecker.getTypeAtLocation(p.name))
    );
  }
  const type = ctx.typeChecker.getTypeAtLocation(arg);
  return isPrimitive(type) || holdsItsValues(ctx, type);
}

function isPrimitive(type: ts.Type): boolean {
  return (type.isUnion() ? type.types : [type]).every((t) => (t.flags & PRIMITIVE) !== 0);
}

const PRIMITIVE =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.VoidLike |
  ts.TypeFlags.Null;

/** Lib interfaces with no member that writes to anything but what it makes. */
const READ_ONLY: ReadonlySet<string> = new Set([
  ...["String", "Number", "Boolean", "BigInt", "Math"],
  ...["StringConstructor", "NumberConstructor", "BooleanConstructor", "BigIntConstructor"],
  ...["ArrayConstructor", "MapConstructor", "SetConstructor", "DateConstructor"],
  "ErrorConstructor",
]);
/** Methods of {@link COLLECTIONS} that only read. */
const COLLECTION_READS: ReadonlySet<string> = new Set([
  ...["entries", "forEach", "get", "has", "keys", "values"],
]);

/** Is this a function of the standard library that writes nothing itself? Functions it is given may. */
function isReadOnlyBuiltin(ctx: MacroContext, declaration: ts.Node | undefined): boolean {
  const { program, typeChecker: checker } = ctx;
  if (!declaration || !program.isSourceFileDefaultLibrary(declaration.getSourceFile()))
    return false;
  if (!ts.isInterfaceDeclaration(declaration.parent)) return false;
  const owner = declaration.parent.name.text;
  if (READ_ONLY.has(owner)) return true;
  if (!ts.isMethodSignature(declaration) || !ts.isIdentifier(declaration.name)) return false;
  if (COLLECTIONS.has(owner)) return COLLECTION_READS.has(declaration.name.text);
  if (owner === "Date") return !declaration.name.text.startsWith("set");
  if (owner !== "Array" && owner !== "ReadonlyArray") return false;
  // What an array has that a read-only one doesn't is what writes to it.
  const symbol = checker.resolveName("ReadonlyArray", declaration, ts.SymbolFlags.Interface, false);
  return symbol?.members?.has(declaration.name.escapedText) ?? false;
}

/** Per file: the names in it that something assigns after their declaration. */
const assignedNames = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly ts.Identifier[]>>();

function assignedIn(file: ts.SourceFile): ReadonlyMap<string, readonly ts.Identifier[]> {
  const known = assignedNames.get(file);
  if (known) return known;
  const names = new Map<string, ts.Identifier[]>();
  const visit = (n: ts.Node): void => {
    for (const target of assignmentTargets(n)) {
      if (ts.isIdentifier(target)) {
        const others = names.get(target.text);
        if (others) others.push(target);
        else names.set(target.text, [target]);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  assignedNames.set(file, names);
  return names;
}

/** Does something in its file assign what `d` declares, after the declaration? */
function isAssigned(ctx: MacroContext, d: ts.Declaration): boolean {
  const name = ts.getNameOfDeclaration(d);
  if (!name || !ts.isIdentifier(name)) return false;
  const assigned = assignedIn(d.getSourceFile()).get(name.text) ?? [];
  return assigned.some((a) => declarationsOf(ctx, a).includes(d));
}

/**
 * Can a variable be assigned where its file doesn't show it: declared by a
 * `.d.ts` or `declare`, a global, or a namespace's export (`N.v = 1`)?
 */
function isWritableElsewhere(ctx: MacroContext, d: ts.Declaration): boolean {
  if (!ts.isVariableDeclaration(d) || isConstVariable(d)) return false;
  const file = d.getSourceFile();
  if (ctx.program.isSourceFileDefaultLibrary(file)) return false;
  if (file.isDeclarationFile || (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) !== 0) {
    return true;
  }
  const scope = d.parent.parent.parent;
  return ts.isSourceFile(scope)
    ? !ts.isExternalModule(file)
    : ts.isModuleBlock(scope) && (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export) !== 0;
}

const constantNames = new WeakSet<ts.Identifier>();

/** `name`, which the inliner made for a `const` it declares. */
export function constantName(name: ts.Identifier): ts.Identifier {
  constantNames.add(name);
  return name;
}

/**
 * Can the value of `e`, which has no effect itself, be different after
 * something else has run? Yes for a property, and for a variable that is
 * assigned somewhere. A copy of a name says nothing about its variable, so
 * that is yes too, unless it is a {@link constantName}.
 */
export function canChange(ctx: MacroContext, e: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return true;
  if (ts.isIdentifier(e)) {
    if (constantNames.has(e)) return false;
    const name = sourceOf(e);
    if (!name) return true;
    return declarationsOf(ctx, name as ts.Identifier).some(
      (d) => isAssigned(ctx, d) || isWritableElsewhere(ctx, d)
    );
  }
  return ts.forEachChild(e, (part) => !ts.isTypeNode(part) && canChange(ctx, part)) ?? false;
}
