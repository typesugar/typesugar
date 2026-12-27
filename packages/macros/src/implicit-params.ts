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

/** A call whose `= implicit()` parameters are filled in. */
export type FillableCall = ts.CallExpression | ts.NewExpression;

/**
 * Does a call that leaves `param` out get an instance for it? Its default says so, or its type
 * where it has no default (`S?: Implicit<Show<A>>`).
 */
export function isImplicitParameter(
  param: ts.ParameterDeclaration,
  checker?: ts.TypeChecker
): boolean {
  return (
    isImplicitDefault(param.initializer, checker) ||
    insideImplicit(param.type, checker) !== undefined
  );
}

/** A type by its name. A declaration has `import("./show").Show<A>` where its file doesn't import `Show`. */
export type NamedTypeNode =
  | ts.TypeReferenceNode
  | (ts.ImportTypeNode & { readonly qualifier: ts.EntityName });

/** `Show` in `Show<A>` and in `import("./show").Show<A>`. */
export function typeNameOf(node: NamedTypeNode): ts.EntityName {
  return ts.isTypeReferenceNode(node) ? node.typeName : node.qualifier;
}

function isNamedType(node: ts.TypeNode): node is NamedTypeNode {
  return (
    ts.isTypeReferenceNode(node) || (ts.isImportTypeNode(node) && node.qualifier !== undefined)
  );
}

/** The typeclass that a filled in parameter is for: `Show<A>` in `S?: Implicit<Show<A>>`. */
export function typeclassNodeOf(
  { type }: ts.ParameterDeclaration,
  checker?: ts.TypeChecker
): NamedTypeNode | undefined {
  const node = insideImplicit(type, checker) ?? type;
  return node && isNamedType(node) ? node : undefined;
}

/**
 * Has `param` a default `implicit()`, and a type that doesn't say so? A `.d.ts` has no defaults, so
 * nothing would say there that calls fill it in.
 */
export function lacksImplicitType(
  param: ts.ParameterDeclaration,
  checker?: ts.TypeChecker
): boolean {
  return isImplicitDefault(param.initializer, checker) && !insideImplicit(param.type, checker);
}

/**
 * `Show<A>` in the type `Implicit<Show<A>>`, or in a union with that; undefined for another type.
 * For an alias of such a type, its name (`Auto<A>`), which is then reported: it is no typeclass.
 */
function insideImplicit(
  type: ts.TypeNode | undefined,
  checker?: ts.TypeChecker,
  depth = 0
): ts.TypeNode | undefined {
  if (!type || depth > 20) return undefined;
  if (ts.isParenthesizedTypeNode(type)) return insideImplicit(type.type, checker, depth + 1);
  // `S: Implicit<Show<A>> | undefined, a: A`: how a parameter before a required one is declared.
  if (ts.isUnionTypeNode(type)) {
    return type.types.map((t) => insideImplicit(t, checker, depth + 1)).find((t) => t);
  }
  if (!isNamedType(type)) return undefined;
  const decls = typeDeclarationsOf(type, checker);
  if (decls ? declareOurs("Implicit", decls) : isNamedImplicit(type))
    return type.typeArguments?.[0];
  const alias = decls?.find(ts.isTypeAliasDeclaration);
  return alias && insideImplicit(alias.type, checker, depth + 1) && type;
}

/** {@link insideImplicit} for a type: `Show<number>` for what a call has, `Implicit<Show<number>> | undefined`. */
export function insideImplicitType(checker: ts.TypeChecker, type: ts.Type): ts.Type {
  const given = checker.getNonNullableType(type);
  const { aliasSymbol: alias, aliasTypeArguments } = given;
  const isImplicit = alias && declareOurs("Implicit", declarationsOf(checker, alias));
  return (isImplicit && aliasTypeArguments?.[0]) || given;
}

/** What declares the type that `node` names, if something does. */
function typeDeclarationsOf(
  node: NamedTypeNode,
  checker?: ts.TypeChecker
): readonly ts.Declaration[] | undefined {
  const name = lastNameOf(node);
  const symbol = checker && !isSyntheticNode(name) && checker.getSymbolAtLocation(name);
  return symbol ? declarationsOf(checker, symbol) : undefined;
}

/** For a type that nothing resolves: by its name, and by the module that an import type has. */
function isNamedImplicit(node: NamedTypeNode): boolean {
  if (lastNameOf(node).text !== "Implicit") return false;
  if (ts.isTypeReferenceNode(node)) return true;
  return ts.isLiteralTypeNode(node.argument) && isImplicitPackage(node.argument.literal);
}

function lastNameOf(node: NamedTypeNode): ts.Identifier {
  const name = typeNameOf(node);
  return ts.isIdentifier(name) ? name : name.right;
}

/**
 * The package that has the `implicit` of the default `init`, and its type `Implicit`. For one
 * that comes from a file of the project (`export { implicit } from "typesugar"`), what that
 * file has it from.
 */
export function implicitPackage(checker: ts.TypeChecker, init: ts.Expression): string {
  const name = calledName(init);
  const symbol = name && !isSyntheticNode(name) ? checker.getSymbolAtLocation(name) : undefined;
  for (const { declarations: [decl] = [] } of symbol ? aliasesOf(checker, symbol) : []) {
    const home = decl && declaringPackage(decl);
    if (home && IMPLICIT_PACKAGES.has(home)) return home;
  }
  return "typesugar";
}

/** Is `name` typesugar's `implicit`, under whatever name? */
function isImplicitName(name: ts.Identifier, checker?: ts.TypeChecker, depth = 0): boolean {
  const symbol = checker && !isSyntheticNode(name) && checker.getSymbolAtLocation(name);
  // A name nothing declares: the file needs an import, which is reported.
  return symbol ? isImplicitSymbol(checker, symbol, depth) : name.text === "implicit";
}

/** The packages that export both. */
const IMPLICIT_PACKAGES: ReadonlySet<string | undefined> = new Set([
  "typesugar",
  "@typesugar/macros",
  "@typesugar/typeclass",
]);

/** `symbol`, and what each import and export on the way says that it is. */
function* aliasesOf(checker: ts.TypeChecker, symbol: ts.Symbol): Generator<ts.Symbol> {
  yield symbol;
  for (let depth = 0; symbol.flags & ts.SymbolFlags.Alias && depth < 20; depth++) {
    const next = checker.getImmediateAliasedSymbol(symbol);
    // `declare module "typesugar";` has no `implicit` to go to, only itself.
    if (!next?.declarations?.length || next.declarations.every(ts.isModuleDeclaration)) return;
    yield (symbol = next);
  }
}

/** The declaration `symbol` stands for, or the import nothing resolves. */
function declarationsOf(checker: ts.TypeChecker, symbol: ts.Symbol): readonly ts.Declaration[] {
  return [...aliasesOf(checker, symbol)].at(-1)?.declarations ?? [];
}

/** Does the module specifier `from` name a package that exports `implicit`? */
function isImplicitPackage(from: ts.Node | undefined): boolean {
  return (
    from !== undefined &&
    ts.isStringLiteral(from) &&
    IMPLICIT_PACKAGES.has(packageNameOfSpecifier(from.text))
  );
}

function isImplicitSymbol(checker: ts.TypeChecker, symbol: ts.Symbol, depth = 0): boolean {
  const decls = declarationsOf(checker, symbol);
  const [decl] = decls;
  if (decls.length === 1 && depth < 5) {
    if (ts.isBindingElement(decl)) return isImplicitBinding(checker, decl, depth + 1);
    if (ts.isShorthandPropertyAssignment(decl)) {
      const value = checker.getShorthandAssignmentValueSymbol(decl);
      return value !== undefined && isImplicitSymbol(checker, value, depth + 1);
    }
    const forwarded = forwardedName(decl);
    if (forwarded) return isImplicitName(forwarded, checker, depth + 1);
  }
  return declareOurs("implicit", decls);
}

/** Do `decls` declare typesugar's `exported`, or import it from what nothing resolves? */
function declareOurs(exported: "implicit" | "Implicit", decls: readonly ts.Declaration[]): boolean {
  const [decl] = decls;
  if (!decl) return false;
  if (ts.isImportSpecifier(decl) || ts.isExportSpecifier(decl)) {
    // The host can't resolve the module (the playground): the import names it.
    const statement = ts.isImportSpecifier(decl) ? decl.parent.parent.parent : decl.parent.parent;
    const from = statement.moduleSpecifier;
    // A file that exports what it can't find: `export * from "typesugar"`.
    const file = from && ts.isStringLiteral(from) && from.text.startsWith(".");
    return (decl.propertyName ?? decl.name).text === exported && (file || isImplicitPackage(from));
  }
  const name = ts.getNameOfDeclaration(decl);
  return (
    name !== undefined &&
    ts.isIdentifier(name) &&
    name.text === exported &&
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
  callExpr: FillableCall
): ts.SignatureDeclaration | undefined {
  const callee = callExpr.expression;
  if (!ts.isCallExpression(callExpr) || !ts.isPropertyAccessExpression(callee)) return undefined;
  if (callee.name.text !== "call") return undefined;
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
 * What `call` calls (`sortWith()`, `new Sorter()`), when it leaves an `= implicit()` parameter
 * unfilled: the transformer adds the argument at the call,
 * so a copy of the call would run `implicit()`.
 */
export function unfilledImplicitCallee(
  host: Pick<MacroContext, "typeChecker" | "program">,
  call: FillableCall
): string | undefined {
  const checker = host.typeChecker;
  const through = implicitCallTarget(host, call);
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
  const name = nameOf(callee);
  return name ? `${ts.isNewExpression(call) ? "new " : ""}${name.text}()` : "a function";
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
