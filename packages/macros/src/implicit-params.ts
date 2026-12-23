/**
 * How a call's arguments line up with a function's `= implicit()` parameters.
 * Apart from implicits.ts (the macro), which resolves instances, so that code
 * the resolver depends on can ask.
 */

import * as ts from "typescript";
import {
  isSyntheticNode,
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
 * The function a declaration only passes on: `real` in `const implicit = real`
 * and in `function implicit<T>(): T { return real<T>(); }`.
 */
function forwardedName(decl: ts.Declaration): ts.Identifier | undefined {
  const value = ts.isVariableDeclaration(decl)
    ? decl.initializer && withoutAssertions(decl.initializer)
    : decl;
  if (!value) return undefined;
  if (!ts.isFunctionDeclaration(value) && !ts.isArrowFunction(value)) return nameOf(value);
  if (!value.body || !ts.isBlock(value.body)) return value.body && calledName(value.body);
  const [first] = value.body.statements;
  return first && ts.isReturnStatement(first) && first.expression
    ? calledName(first.expression)
    : undefined;
}

/**
 * What is wrong with a default that {@link isImplicitDefault} doesn't take for
 * typesugar's `implicit()`, if anything: `"throws"` when it calls a function
 * that calls typesugar's and does more than that, which nothing fills in;
 * `"unknown"` when it calls an `implicit` with no code to look at (`export
 * declare function implicit<T>(): T;` in a `.d.ts`).
 */
export function unfilledDefault(
  init: ts.Expression | undefined,
  checker: ts.TypeChecker
): "throws" | "unknown" | undefined {
  const name = init && calledName(init);
  const symbol = name && !isSyntheticNode(name) && checker.getSymbolAtLocation(name);
  if (!symbol || isImplicitSymbol(checker, symbol)) return undefined;
  const [decl] = declarationsOf(checker, symbol);
  if (!decl) return undefined;
  const imported = ts.isImportSpecifier(decl) || ts.isExportSpecifier(decl);
  if (!imported && !ts.isFunctionDeclaration(decl) && !ts.isVariableDeclaration(decl)) {
    return undefined;
  }
  const code = imported ? undefined : ts.isVariableDeclaration(decl) ? decl.initializer : decl.body;
  if (!code) return name.text === "implicit" ? "unknown" : undefined;
  return getOrCreateWeak(callsImplicit, code, () => {
    // The default of a function inside it is filled in at that function's calls.
    const calls = (n: ts.Node): boolean =>
      (ts.isCallExpression(n) && isImplicitDefault(n, checker)) ||
      ts.forEachChild(n, (c) => (!ts.isParameter(c) && calls(c)) || undefined) === true;
    return code.getSourceFile().text.includes("implicit") && calls(code);
  })
    ? "throws"
    : undefined;
}

const callsImplicit = new WeakMap<ts.Node, boolean>();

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
 * For `f.call(thisArg, ...args)`, the declaration of `f` when it has
 * `= implicit()` parameters. The checker resolves such a call to
 * `Function.prototype.call`, whose declaration has none, so without this
 * the implicits stay unfilled and are `undefined` at run time. Only an `f`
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
  if (!target?.parameters?.some((p) => isImplicitDefault(p.initializer, typeChecker)))
    return undefined;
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
  call: ts.CallExpression
): string | undefined {
  const checker = host.typeChecker;
  const through = implicitCallTarget(host, call);
  const decl =
    through ??
    (checker.getResolvedSignature(call)?.getDeclaration() as ts.SignatureDeclaration | undefined);
  if (!decl?.parameters) return undefined;
  const { count: filled } = filledArguments(checker, call.arguments);
  // `f.call(thisArg, x)` fills f's first parameter with its second argument.
  const missing = valueParameters(decl).slice(through ? Math.max(filled - 1, 0) : filled);
  if (!missing.some((p) => isImplicitDefault(p.initializer, checker))) return undefined;
  const callee = through
    ? (call.expression as ts.PropertyAccessExpression).expression
    : call.expression;
  return ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : "a call";
}

/**
 * `args` with each spread of a tuple variable written out: `f(args[0], args[1])`
 * for `f(...args)`. An element the tuple doesn't have is `undefined`, which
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
    if (!ts.isIdentifier(expression) || isSyntheticNode(expression)) return undefined;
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
