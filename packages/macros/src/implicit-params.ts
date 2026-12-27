/**
 * How a call's arguments line up with a function's `= implicit()` parameters.
 * Apart from implicits.ts (the macro), which resolves instances, so that code
 * the resolver depends on can ask.
 */

import * as ts from "typescript";
import {
  isSyntheticNode,
  leadingTag,
  packageNameOfSourceFile,
  packageNameOfSpecifier,
  getOrCreateWeak,
  type MacroContext,
} from "@typesugar/core";

/**
 * Is an initializer a call to typesugar's `implicit()`? With a checker, by
 * what the callee resolves to; without one, by its name as written.
 */
export function isImplicitDefault(
  init: ts.Expression | undefined,
  checker?: ts.TypeChecker
): boolean {
  const name = init && calledName(init);
  return name !== undefined && isImplicitName(name, checker);
}

/** A call whose `= implicit()` parameters are filled in. */
export type FillableCall = ts.CallExpression | ts.NewExpression;

/** What a parameter with `= implicit()` has in a `.d.ts`, which has no defaults. */
export const IMPLICIT_TAG = "implicit";

/**
 * Does a call that leaves `param` out get an instance for it? Its default says so, and in a
 * published `.d.ts` its tag: `use<A>(a: A, /** @implicit *\/ S?: Show<A>)`. The tag is matched
 * by name: a `.d.ts` can't import it. In a source file it says nothing.
 */
export function isImplicitParameter(
  param: ts.ParameterDeclaration,
  checker?: ts.TypeChecker
): boolean {
  if (param.initializer) return isImplicitDefault(param.initializer, checker);
  if (!param.questionToken || isSyntheticNode(param)) return false;
  if (!param.getSourceFile().isDeclarationFile) return false;
  let isTagged = tagged.get(param);
  if (isTagged === undefined) {
    tagged.set(param, (isTagged = leadingTag(param, IMPLICIT_TAG) !== undefined));
  }
  return isTagged;
}

const tagged = new WeakMap<ts.ParameterDeclaration, boolean>();

function isImplicitName(name: ts.Identifier, checker?: ts.TypeChecker, depth = 0): boolean {
  const symbol = checker && !isSyntheticNode(name) && checker.getSymbolAtLocation(name);
  // A name nothing declares: the file needs an import, which is reported.
  return symbol ? isImplicitSymbol(checker, symbol, depth) : name.text === "implicit";
}

/** The packages that export `implicit`. */
const IMPLICIT_PACKAGES: ReadonlySet<string | undefined> = new Set([
  "typesugar",
  "@typesugar/macros",
  "@typesugar/typeclass",
]);

/** The declaration `symbol` stands for, or the import nothing resolves. */
function declarationsOf(checker: ts.TypeChecker, symbol: ts.Symbol): readonly ts.Declaration[] {
  for (let depth = 0; symbol.flags & ts.SymbolFlags.Alias && depth < 20; depth++) {
    const next = checker.getImmediateAliasedSymbol(symbol);
    // `declare module "typesugar";` has no `implicit` to go to, only itself.
    if (!next?.declarations?.length || next.declarations.every(ts.isModuleDeclaration)) break;
    symbol = next;
  }
  return symbol.declarations ?? [];
}

/** Does the module specifier `from` name a package that exports `implicit`? */
function isImplicitPackage(from: ts.Expression | undefined): boolean {
  return (
    from !== undefined &&
    ts.isStringLiteral(from) &&
    IMPLICIT_PACKAGES.has(packageNameOfSpecifier(from.text))
  );
}

function isImplicitSymbol(checker: ts.TypeChecker, symbol: ts.Symbol, depth = 0): boolean {
  const decls = declarationsOf(checker, symbol);
  const [decl] = decls;
  if (!decl) return false;
  if (ts.isImportSpecifier(decl) || ts.isExportSpecifier(decl)) {
    // The host can't resolve the module (the playground): the import names it.
    const statement = ts.isImportSpecifier(decl) ? decl.parent.parent.parent : decl.parent.parent;
    const from = statement.moduleSpecifier;
    // A file that exports what it can't find: `export * from "typesugar"`.
    const file = from && ts.isStringLiteral(from) && from.text.startsWith(".");
    return (
      (decl.propertyName ?? decl.name).text === "implicit" && (file || isImplicitPackage(from))
    );
  }
  if (decls.length === 1 && depth < 5) {
    if (ts.isBindingElement(decl)) return isImplicitBinding(checker, decl, depth + 1);
    if (ts.isShorthandPropertyAssignment(decl)) {
      const value = checker.getShorthandAssignmentValueSymbol(decl);
      return value !== undefined && isImplicitSymbol(checker, value, depth + 1);
    }
    const forwarded = forwardedName(decl);
    if (forwarded) return isImplicitName(forwarded, checker, depth + 1);
  }
  const name = ts.getNameOfDeclaration(decl);
  return (
    name !== undefined &&
    ts.isIdentifier(name) &&
    name.text === "implicit" &&
    decls.every((d) => IMPLICIT_PACKAGES.has(declaringPackage(d)) || isAmbientStandIn(d))
  );
}

/** The package whose module `decl` is in, or is declared in (`declare module "typesugar"`). */
function declaringPackage(decl: ts.Declaration): string | undefined {
  const module = ts.findAncestor(decl, ts.isModuleDeclaration)?.name;
  return module && ts.isStringLiteral(module)
    ? packageNameOfSpecifier(module.text)
    : packageNameOfSourceFile(decl.getSourceFile());
}

/** Is `implicit` in `const { implicit } = sugar` typesugar's? */
function isImplicitBinding(
  checker: ts.TypeChecker,
  element: ts.BindingElement,
  depth: number
): boolean {
  const from = element.parent.parent;
  const key = element.propertyName ?? element.name;
  if (!ts.isVariableDeclaration(from) || !from.initializer || !ts.isIdentifier(key)) return false;
  const property = checker.getTypeAtLocation(from.initializer).getProperty(key.text);
  if (property) return isImplicitSymbol(checker, property, depth);
  // `import * as sugar from "typesugar"`, which the host can't resolve.
  const namespace = checker.getSymbolAtLocation(from.initializer)?.declarations?.[0];
  return (
    key.text === "implicit" &&
    namespace !== undefined &&
    ts.isNamespaceImport(namespace) &&
    isImplicitPackage(namespace.parent.parent.moduleSpecifier)
  );
}

/**
 * The function a declaration only passes on: `real` in `const implicit = real`,
 * in `function implicit<T>(): T { return real<T>(); }`, and in a property or a
 * method that says the same. Not in an instance's method: a subclass can have
 * another.
 */
function forwardedName(decl: ts.Declaration): ts.Identifier | undefined {
  const instance =
    ts.isClassLike(decl.parent) && !(ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Static);
  const value =
    ts.isVariableDeclaration(decl) ||
    ts.isPropertyAssignment(decl) ||
    ts.isPropertyDeclaration(decl)
      ? decl.initializer && withoutAssertions(decl.initializer)
      : decl;
  if (!value || instance) return undefined;
  if (!isFunctionWithBody(value)) return nameOf(value);
  if (!value.body || !ts.isBlock(value.body)) return value.body && calledName(value.body);
  const [first] = value.body.statements;
  return first && ts.isReturnStatement(first) && first.expression
    ? calledName(first.expression)
    : undefined;
}

/** A function whose code can be read where it is declared. */
function isFunctionWithBody(
  node: ts.Node
): node is
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

/**
 * What is wrong with a default that {@link isImplicitDefault} doesn't take for
 * typesugar's `implicit()`, if anything: `"throws"` when it calls typesugar's
 * and does more than that (`given ?? implicit()`), or calls a function that
 * does, which nothing fills in; `"unknown"` when it calls an `implicit` with
 * no code to look at (`export declare function implicit<T>(): T;` in a `.d.ts`).
 */
export function unfilledDefault(
  init: ts.Expression | undefined,
  checker: ts.TypeChecker
): "throws" | "unknown" | undefined {
  if (!init || isSyntheticNode(init) || isImplicitDefault(init, checker)) return undefined;
  if (callsImplicit(checker, init)) return "throws";
  const name = calledName(init);
  let symbol = name && checker.getSymbolAtLocation(name);
  let decl = symbol && declarationsOf(checker, symbol)[0];
  if (decl && ts.isShorthandPropertyAssignment(decl)) {
    symbol = checker.getShorthandAssignmentValueSymbol(decl);
    decl = symbol && declarationsOf(checker, symbol)[0];
  }
  if (!name || !decl) return undefined;
  const code = isFunctionWithBody(decl)
    ? decl.body
    : ts.isVariableDeclaration(decl) ||
        ts.isPropertyAssignment(decl) ||
        ts.isPropertyDeclaration(decl)
      ? decl.initializer
      : undefined;
  if (code) return callsImplicit(checker, code) ? "throws" : undefined;
  // An interface's method of that name is that interface's own.
  const exported =
    ts.isFunctionDeclaration(decl) ||
    ts.isVariableDeclaration(decl) ||
    ts.isImportSpecifier(decl) ||
    ts.isExportSpecifier(decl);
  return exported && name.text === "implicit" ? "unknown" : undefined;
}

/** By checker: which names are `implicit` can depend on another file. */
const implicitCallers = new WeakMap<ts.TypeChecker, WeakMap<ts.Node, boolean>>();

/** Is there a call to typesugar's `implicit()` in `code` that nothing fills in? */
function callsImplicit(checker: ts.TypeChecker, code: ts.Node): boolean {
  // The default of a function inside it is filled in at that function's calls.
  const calls = (n: ts.Node): boolean =>
    (ts.isCallExpression(n) && isImplicitDefault(n, checker)) ||
    ts.forEachChild(n, (c) => (!ts.isParameter(c) && calls(c)) || undefined) === true;
  const byNode = getOrCreateWeak(implicitCallers, checker, () => new WeakMap<ts.Node, boolean>());
  return getOrCreateWeak(byNode, code, () => calls(code));
}

/** `e` without parentheses and what only states its type: `real()` in `(real() as T)`. */
function withoutAssertions(e: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isTypeAssertionExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}

/** The name `expression` calls, if it is a call. */
export function calledName(expression: ts.Expression): ts.Identifier | undefined {
  const call = withoutAssertions(expression);
  return ts.isCallExpression(call) ? nameOf(call.expression) : undefined;
}

/** `implicit` in `implicit` and `typesugar.implicit`. */
function nameOf(node: ts.Node): ts.Identifier | undefined {
  const name = ts.isPropertyAccessExpression(node) ? node.name : node;
  return ts.isIdentifier(name) ? name : undefined;
}

/**
 * A function that is said to exist without a module that has it
 * (`declare function implicit<T>(): T;`, or a global in a `.d.ts`): nothing
 * could run there, so it can only stand for typesugar's.
 */
function isAmbientStandIn(decl: ts.Declaration): boolean {
  if (!ts.isFunctionDeclaration(decl) && !ts.isVariableDeclaration(decl)) return false;
  const statement = ts.isVariableDeclaration(decl) ? decl.parent.parent : decl;
  if (ts.isModuleBlock(statement.parent)) {
    return (statement.parent.parent.flags & ts.NodeFlags.GlobalAugmentation) !== 0;
  }
  const file = decl.getSourceFile();
  return file.isDeclarationFile
    ? !ts.isExternalModule(file)
    : (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0;
}

/**
 * The parameters a call's arguments line up with: the declared parameters
 * without a leading `this` parameter, which is a type annotation and takes no
 * argument (`function f(this: T, x: A)` is called as `f(x)`).
 */
export function valueParameters(decl: ts.SignatureDeclaration): readonly ts.ParameterDeclaration[] {
  const first = decl.parameters[0];
  return first && ts.isIdentifier(first.name) && first.name.escapedText === "this"
    ? decl.parameters.slice(1)
    : decl.parameters;
}

/**
 * For `f.call(thisArg, ...args)`, the declaration of `f`. The checker resolves
 * such a call to `Function.prototype.call`, whose declaration has no
 * `= implicit()` parameters, so without this `f`'s stay unfilled. Only an `f`
 * with one call signature, called through the standard library's `call` (not
 * an object's own `call` method), and with no spread arguments. Throws where
 * the checker does.
 */
export function implicitCallTarget(
  { typeChecker, program }: Pick<MacroContext, "typeChecker" | "program">,
  callExpr: ts.CallExpression
): ts.SignatureDeclaration | undefined {
  const callee = callExpr.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "call") return undefined;
  if (isSyntheticNode(callee) || callExpr.arguments.some(ts.isSpreadElement)) return undefined;
  const signatures = typeChecker.getTypeAtLocation(callee.expression).getCallSignatures();
  if (signatures.length !== 1) return undefined;
  const target = signatures[0].getDeclaration() as ts.SignatureDeclaration | undefined;
  if (!target?.parameters) return undefined;
  const call = typeChecker.getSymbolAtLocation(callee.name)?.declarations?.[0];
  if (!call || !program.isSourceFileDefaultLibrary(call.getSourceFile())) return undefined;
  return target;
}

/**
 * The name `call` calls, when the call leaves an `= implicit()` parameter
 * unfilled (`sortWith(items)`): the transformer adds the argument at the call,
 * so a copy of the call would run `implicit()`.
 */
export function unfilledImplicitCallee(
  host: Pick<MacroContext, "typeChecker" | "program">,
  call: FillableCall
): string | undefined {
  const checker = host.typeChecker;
  const through = ts.isCallExpression(call) ? implicitCallTarget(host, call) : undefined;
  const decl =
    through ??
    (checker.getResolvedSignature(call)?.getDeclaration() as ts.SignatureDeclaration | undefined);
  if (!decl?.parameters) return undefined;
  const { count: filled } = filledArguments(checker, call.arguments ?? []);
  // `f.call(thisArg, x)` fills f's first parameter with its second argument.
  const missing = valueParameters(decl).slice(through ? Math.max(filled - 1, 0) : filled);
  if (!missing.some((p) => isImplicitParameter(p, checker))) return undefined;
  const callee = through
    ? (call.expression as ts.PropertyAccessExpression).expression
    : call.expression;
  return ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : "a call";
}

/** Can `e` be written twice: a variable, `this`, or a property of one that isn't a getter? */
function isSameEachTime(checker: ts.TypeChecker, e: ts.Expression): boolean {
  if (isSyntheticNode(e)) return false;
  if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (!ts.isPropertyAccessExpression(e) || e.questionDotToken) return false;
  const property = checker.getSymbolAtLocation(e.name);
  return (
    property !== undefined &&
    !(property.flags & ts.SymbolFlags.Accessor) &&
    isSameEachTime(checker, e.expression)
  );
}

/**
 * `args` with each spread of a tuple variable, or a property that holds one,
 * written out: `f(args[0], args[1])` for `f(...args)`. An element the tuple doesn't have is `undefined`, which
 * takes the parameter's default as a missing argument does. Undefined when a
 * spread is anything else: its elements can't be named without running it twice.
 */
export function spreadWrittenOut(
  { typeChecker, factory }: Pick<MacroContext, "typeChecker" | "factory">,
  args: readonly ts.Expression[]
): ts.Expression[] | undefined {
  const out: ts.Expression[] = [];
  for (const arg of args) {
    if (!ts.isSpreadElement(arg)) {
      out.push(arg);
      continue;
    }
    const { expression } = arg;
    if (!isSameEachTime(typeChecker, expression)) return undefined;
    const type = typeChecker.getTypeAtLocation(expression);
    if (!typeChecker.isTupleType(type)) return undefined;
    const tuple = (type as ts.TypeReference).target as ts.TupleType;
    if (tuple.hasRestElement) return undefined;
    for (let i = 0; i < tuple.fixedLength; i++) {
      out.push(factory.createElementAccessExpression(expression, i));
    }
  }
  return out;
}

/**
 * The first `= implicit()` parameter that a call of a function with `signature` leaves for
 * typesugar to fill, where its first `before` arguments aren't in `call` (`same(p, q)` for
 * `p.same(q)`).
 */
export function implicitLeft(
  checker: ts.TypeChecker,
  signature: ts.Signature,
  before: number,
  call: ts.CallExpression
): ts.ParameterDeclaration | undefined {
  const decl = signature.getDeclaration() as ts.SignatureDeclaration | undefined;
  if (!decl?.parameters) return undefined;
  const filled = filledArguments(checker, call.arguments).count;
  return valueParameters(decl)
    .slice(before + filled)
    .find((parameter) => isImplicitParameter(parameter, checker));
}

/**
 * How many leading parameters a call's arguments are sure to fill, and
 * whether they fill no more than that. A spread argument (`f(...args)`) fills
 * as many as its tuple type's required elements, not one: TypeScript only
 * accepts a spread into non-rest parameters when it is a tuple. An argument
 * after one with optional elements fills the parameter TypeScript checks it
 * against, which is the one after all of them. A spread of anything else (an
 * array into a rest parameter) ends the count, so later parameters count as
 * unfilled: the cautious answer, which keeps dictionary passing.
 */
export function filledArguments(
  checker: ts.TypeChecker,
  args: readonly ts.Expression[]
): { count: number; exact: boolean } {
  let count = 0;
  let most = 0;
  for (const arg of args) {
    if (!ts.isSpreadElement(arg)) {
      count = ++most;
      continue;
    }
    if (isSyntheticNode(arg.expression)) return { count, exact: false };
    const type = checker.getTypeAtLocation(arg.expression);
    if (!checker.isTupleType(type)) return { count, exact: false };
    const tuple = (type as ts.TypeReference).target as ts.TupleType;
    if (count === most) count += tuple.minLength;
    most += tuple.fixedLength;
    if (tuple.hasRestElement) return { count, exact: false };
  }
  return { count, exact: count === most };
}
