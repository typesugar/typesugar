/**
 * How a call's arguments line up with a function's `= implicit()` parameters.
 * Apart from implicits.ts (the macro), which resolves instances, so that code
 * the resolver depends on can ask.
 */

import * as ts from "typescript";
import {
  getOrCreateWeak,
  isSyntheticNode,
  packageNameOfSourceFile,
  packageNameOfSpecifier,
  type MacroContext,
} from "@typesugar/core";

/**
 * Is an initializer a call to typesugar's `implicit()`?
 *
 * With a checker, by what the callee resolves to at the parameter: a renamed
 * or namespace import is `implicit`, and a function of the file's own that is
 * called `implicit` is not. Without one, by the file's imports as written: the
 * callers that have no checker only decide whether to look closer.
 */
export function isImplicitDefault(
  init: ts.Expression | undefined,
  checker?: ts.TypeChecker
): boolean {
  if (!init || !ts.isCallExpression(init)) return false;
  const name = calleeName(init.expression);
  if (!name) return false;
  if (!checker || isSyntheticNode(name)) return isWrittenImplicit(name);
  const symbol = checker.getSymbolAtLocation(name);
  // A name nothing declares: the file needs an import, which is reported.
  return symbol ? isImplicitSymbol(checker, symbol) : isWrittenImplicit(name);
}

/** The packages that export `implicit`. */
const IMPLICIT_PACKAGES: ReadonlySet<string | undefined> = new Set([
  "typesugar",
  "@typesugar/macros",
  "@typesugar/typeclass",
]);

function isImplicitSymbol(checker: ts.TypeChecker, symbol: ts.Symbol, depth = 0): boolean {
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const decls = target.declarations ?? [];
  if (decls.length === 0) {
    // The host can't resolve the module (the playground): the import names it.
    const spec = symbol.declarations?.[0];
    if (!spec || !ts.isImportSpecifier(spec)) return false;
    const from = spec.parent.parent.parent.moduleSpecifier;
    return (
      (spec.propertyName ?? spec.name).text === "implicit" &&
      ts.isStringLiteral(from) &&
      IMPLICIT_PACKAGES.has(packageNameOfSpecifier(from.text))
    );
  }
  const forwarded = decls.length === 1 && depth < 5 ? forwardedCallee(decls[0]) : undefined;
  if (forwarded && !isSyntheticNode(forwarded)) {
    const to = checker.getSymbolAtLocation(forwarded);
    return to ? isImplicitSymbol(checker, to, depth + 1) : isWrittenImplicit(forwarded);
  }
  if (target.name !== "implicit") return false;
  return (
    IMPLICIT_PACKAGES.has(packageNameOfSourceFile(decls[0].getSourceFile())) ||
    decls.every(isAmbientStandIn)
  );
}

/** `real` in `const implicit = real` and `function implicit<T>(): T { return real<T>(); }`. */
function forwardedCallee(decl: ts.Declaration): ts.Identifier | undefined {
  const value = ts.isVariableDeclaration(decl) ? decl.initializer : decl;
  if (!value) return undefined;
  const named = calleeName(value);
  if (named) return named;
  if (!ts.isFunctionDeclaration(value) && !ts.isArrowFunction(value)) return undefined;
  let returned: ts.Node | undefined = value.body;
  if (returned && ts.isBlock(returned)) {
    const [first] = returned.statements;
    returned = first && ts.isReturnStatement(first) ? first.expression : undefined;
  }
  return returned && ts.isCallExpression(returned) ? calleeName(returned.expression) : undefined;
}

/** `implicit` in `implicit` and `typesugar.implicit`. */
function calleeName(callee: ts.Node): ts.Identifier | undefined {
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
  return ts.isIdentifier(name) ? name : undefined;
}

/**
 * A declaration that says `implicit` exists but gives no module that has it
 * (`declare function implicit<T>(): T;`, or a global in a `.d.ts`): nothing
 * could run there, so it can only stand for typesugar's.
 */
function isAmbientStandIn(decl: ts.Declaration): boolean {
  const statement = ts.isVariableDeclaration(decl) ? decl.parent.parent : decl;
  if (ts.isModuleBlock(statement.parent)) {
    return (statement.parent.parent.flags & ts.NodeFlags.GlobalAugmentation) !== 0;
  }
  const file = decl.getSourceFile();
  return file.isDeclarationFile
    ? !ts.isExternalModule(file)
    : (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0;
}

const implicitNames = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

/** Is `name` spelled `implicit`, or the local name of an `import { implicit as … }`? */
function isWrittenImplicit(name: ts.Identifier): boolean {
  if (name.text === "implicit") return true;
  const file = name.getSourceFile() as ts.SourceFile | undefined;
  if (!file) return false;
  return getOrCreateWeak(implicitNames, file, () => {
    const names = new Set<string>();
    for (const stmt of file.statements) {
      const bindings = ts.isImportDeclaration(stmt) && stmt.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const el of bindings.elements) {
        if (el.propertyName?.text === "implicit") names.add(el.name.text);
      }
    }
    return names;
  }).has(name.text);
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
