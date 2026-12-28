/**
 * What is typesugar's `implicit()`, and its type `Implicit<…>`, under whatever name: by what the
 * name resolves to (CLAUDE.md "What a name means in a file"). So also which parameters a call fills
 * in, and which defaults would throw.
 */

import * as ts from "typescript";
import {
  declaringFiles,
  isDefaultLibFile,
  isSyntheticNode,
  packageNameOfSourceFile,
  packageNameOfSpecifier,
  getOrCreateWeak,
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

/**
 * Has `call` to pass `param` itself? An `undefined` in its place would hide that it forgets it.
 * `symbol` is the parameter in the call's signature, where its type can be the `void` that makes
 * TypeScript let it be left out.
 */
export function isRequiredArgument(
  checker: ts.TypeChecker,
  call: ts.Node,
  param: ts.ParameterDeclaration,
  symbol: ts.Symbol | undefined
): boolean {
  if (isImplicitParameter(param, checker) || checker.isOptionalParameter(param)) return false;
  const type = symbol
    ? checker.getTypeOfSymbolAtLocation(symbol, call)
    : checker.getTypeAtLocation(param);
  const types = type.isUnion() ? type.types : [type];
  return !types.some((t) => t.flags & ts.TypeFlags.Void);
}

/** A type by its name. A declaration has `import("./show").Show<A>` where its file doesn't import `Show`. */
export type NamedTypeNode =
  | ts.TypeReferenceNode
  | (ts.ImportTypeNode & { readonly qualifier: ts.EntityName });

/** `Show` in `Show<A>` and in `import("./show").Show<A>`. */
export function typeNameOf(node: NamedTypeNode): ts.EntityName {
  return ts.isTypeReferenceNode(node) ? node.typeName : node.qualifier;
}

export function isNamedType(node: ts.Node): node is NamedTypeNode {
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
export function insideImplicit(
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
  const decls = aliasDeclarationsOf(type, checker);
  if (decls ? declareOurs("Implicit", decls) : isNamedImplicit(type))
    return type.typeArguments?.[0];
  const alias = decls?.find(ts.isTypeAliasDeclaration);
  return alias && insideImplicit(alias.type, checker, depth + 1) && type;
}

/** {@link insideImplicit} for a type: `Show<number>` for what a call has, `Implicit<Show<number>> | undefined`. */
export function insideImplicitType(checker: ts.TypeChecker, type: ts.Type): ts.Type {
  const given = checker.getNonNullableType(type);
  const { aliasSymbol: alias, aliasTypeArguments } = given;
  const isImplicit =
    alias?.name === "Implicit" && declareOurs("Implicit", declarationsOf(checker, alias));
  return (isImplicit && aliasTypeArguments?.[0]) || given;
}

/**
 * What declares the alias that `node` names, or the import that nothing resolves; undefined where
 * nothing declares the name. None for another type, or an alias of TypeScript's library: neither leads
 * to `Implicit`, and with the project's checker (PEP-072) the file would be parsed to say what it is.
 */
function aliasDeclarationsOf(
  node: NamedTypeNode,
  checker?: ts.TypeChecker
): readonly ts.Declaration[] | undefined {
  const name = lastNameOf(node);
  const symbol = checker && !isSyntheticNode(name) && checker.getSymbolAtLocation(name);
  if (!symbol) return undefined;
  const named = resolved(checker, symbol);
  const isAlias = (named.flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Alias)) !== 0;
  if (!isAlias || declaringFiles(named).some(isDefaultLibFile)) return [];
  return named.declarations ?? [];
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
 * that comes from a file of the project (`export { implicit } from "typesugar"`), or from a
 * constant (`const auto = implicit`), what that has it from.
 */
export function implicitPackage(checker: ts.TypeChecker, init: ts.Expression): string {
  const name = calledName(init);
  return (name && packageOfName(checker, name)) ?? "typesugar";
}

/** Is `name` typesugar's `implicit`, under whatever name? */
function isImplicitName(name: ts.Identifier, checker?: ts.TypeChecker): boolean {
  // Without a checker, by its name as written.
  return checker ? packageOfName(checker, name) !== undefined : name.text === "implicit";
}

/** The package that `name` has typesugar's `implicit` from, if it is that. */
function packageOfName(
  checker: ts.TypeChecker,
  name: ts.Identifier,
  depth = 0
): string | undefined {
  const symbol = isSyntheticNode(name) ? undefined : checker.getSymbolAtLocation(name);
  if (symbol) return packageOfSymbol(checker, symbol, depth);
  // A name nothing declares: the file needs an import, which is reported.
  return name.text === "implicit" ? "typesugar" : undefined;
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
    if (!next || declaringFiles(next).length === 0) return;
    // `declare module "typesugar";` has no `implicit` to go to, only itself.
    const isModule = (next.flags & ts.SymbolFlags.Module) !== 0;
    if (isModule && next.declarations?.every(ts.isModuleDeclaration)) return;
    yield (symbol = next);
  }
}

/** What `symbol` stands for, or the import nothing resolves. */
const resolved = (checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol =>
  [...aliasesOf(checker, symbol)].at(-1)!;

/** The declarations of what `symbol` stands for ({@link resolved}). */
const declarationsOf = (checker: ts.TypeChecker, symbol: ts.Symbol): readonly ts.Declaration[] =>
  resolved(checker, symbol).declarations ?? [];

/** Does the module specifier `from` name a package that exports `implicit`? */
function isImplicitPackage(from: ts.Node | undefined): boolean {
  return (
    from !== undefined &&
    ts.isStringLiteral(from) &&
    IMPLICIT_PACKAGES.has(packageNameOfSpecifier(from.text))
  );
}

/** {@link packageOfName} for what a name resolves to: the first package on the way that exports it. */
function packageOfSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  depth: number
): string | undefined {
  const through = [...aliasesOf(checker, symbol)].map((s) => s.declarations ?? []);
  const last = packageOfDeclarations(checker, through.at(-1) ?? [], depth);
  if (!last) return undefined;
  const homes = through.map(([decl]) => decl && declaringPackage(decl));
  return homes.find((home) => IMPLICIT_PACKAGES.has(home)) ?? last;
}

function packageOfDeclarations(
  checker: ts.TypeChecker,
  decls: readonly ts.Declaration[],
  depth: number
): string | undefined {
  const [decl] = decls;
  if (decls.length === 1 && depth < 5) {
    if (ts.isBindingElement(decl)) return packageOfBinding(checker, decl, depth + 1);
    if (ts.isShorthandPropertyAssignment(decl)) {
      const value = checker.getShorthandAssignmentValueSymbol(decl);
      return value && packageOfSymbol(checker, value, depth + 1);
    }
    const forwarded = forwardedName(decl);
    if (forwarded) return packageOfName(checker, forwarded, depth + 1);
  }
  return declareOurs("implicit", decls) ? "typesugar" : undefined;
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

/** {@link packageOfName} for `implicit` in `const { implicit } = sugar`. */
function packageOfBinding(
  checker: ts.TypeChecker,
  element: ts.BindingElement,
  depth: number
): string | undefined {
  const from = element.parent.parent;
  const key = element.propertyName ?? element.name;
  if (!ts.isVariableDeclaration(from) || !from.initializer || !ts.isIdentifier(key)) {
    return undefined;
  }
  const property = checker.getTypeAtLocation(from.initializer).getProperty(key.text);
  if (property) return packageOfSymbol(checker, property, depth);
  // `import * as sugar from "typesugar"`, which the host can't resolve.
  const namespace = checker.getSymbolAtLocation(from.initializer)?.declarations?.[0];
  const isOurs =
    key.text === "implicit" &&
    namespace !== undefined &&
    ts.isNamespaceImport(namespace) &&
    isImplicitPackage(namespace.parent.parent.moduleSpecifier);
  return isOurs ? "typesugar" : undefined;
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
export function nameOf(node: ts.Node): ts.Identifier | undefined {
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
