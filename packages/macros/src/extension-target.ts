/**
 * Which function an extension call would run, so that one function reached by
 * two names counts as one extension, and two functions count as two.
 *
 * Followed through the code as written: names, imports, `const a = b`, `a.b`,
 * `Object.freeze(a)`, and an object literal with its spreads. Whatever can't be
 * followed (a call, a condition, a class instance, a `const` of a declaration
 * file) is a value of its own, and its member is known only as "the member
 * `tag` of that value". So two functions are never taken for one. One function
 * may be taken for two, which is an error that the user sees.
 *
 * Not read from the types: a mapped type and `Object.assign` give a new
 * function the original's declaration, and `const Hex: Format` and
 * `const Bin: Format` share the member of `Format`, not its function.
 *
 * Reads the source as written, through the checker (CLAUDE.md "Resolving
 * things a macro just generated"): the caller asks about declarations and
 * imports of the user's, never about what a pass generated.
 */
import * as ts from "typescript";
import { isDefaultLibMember } from "./default-lib-member.js";

/** Where the code is read: the default library's own functions are known by the program. */
export interface TargetEnv {
  readonly checker: ts.TypeChecker;
  readonly program: ts.Program | undefined;
}

/** The value written at `node`, or the member at `path` of it. */
export interface ExtensionTarget {
  readonly node: ts.Node;
  readonly path: string;
}

export function sameExtensionTarget(a: ExtensionTarget, b: ExtensionTarget): boolean {
  return a.node === b.node && a.path === b.path;
}

/** How many steps are followed: a cycle (`const a = b, b = a`) ends. */
const MAX_STEPS = 32;

/** What calling the function `symbol`, as `at` names it, runs. */
export function functionTarget(env: TargetEnv, symbol: ts.Symbol, at: ts.Node): ExtensionTarget {
  return namedValue(env, symbol, at, 0);
}

/** What calling the member `name` of the value `symbol`, as `at` names it, runs. */
export function memberTarget(
  env: TargetEnv,
  symbol: ts.Symbol,
  at: ts.Node,
  name: string
): ExtensionTarget {
  const object = namedValue(env, symbol, at, 0);
  const target = memberOf(env, object, name, 0);
  // `First.tag(x)` and `Copy.tag(x)` run one function, but not on one `this`.
  return usesThis(target.node) ? pathInto(object, name) : target;
}

const valueAt = (node: ts.Node): ExtensionTarget => ({ node, path: "" });

const pathInto = (object: ExtensionTarget, name: string): ExtensionTarget => ({
  node: object.node,
  path: `${object.path}[${JSON.stringify(name)}]`,
});

/** The value of a declaration or import that `at` names, through aliases and `const a = b`. */
function namedValue(
  env: TargetEnv,
  symbol: ts.Symbol,
  at: ts.Node,
  steps: number
): ExtensionTarget {
  const named = symbol.flags & ts.SymbolFlags.Alias ? env.checker.getAliasedSymbol(symbol) : symbol;
  if (named !== symbol && named.flags & ts.SymbolFlags.ClassMember) {
    const whole = exportEqualsOf(env, symbol);
    if (whole) {
      const object = namedValue(env, whole.value, at, steps + 1);
      return memberOf(env, object, whole.name, steps + 1);
    }
  }
  const declaration = named.valueDeclaration ?? named.declarations?.[0];
  if (!declaration) return valueAt(at);
  if (steps < MAX_STEPS) {
    if (ts.isExportAssignment(declaration)) {
      return copiedValue(env, declaration.expression, steps + 1);
    }
    if (ts.isPropertyAssignment(declaration)) {
      return copiedValue(env, declaration.initializer, steps + 1);
    }
    if (ts.isShorthandPropertyAssignment(declaration)) {
      return shorthandValue(env, declaration, steps + 1);
    }
    if (
      ts.isVariableDeclaration(declaration) &&
      ts.isIdentifier(declaration.name) &&
      declaration.initializer &&
      !canChange(declaration)
    ) {
      return copiedValue(env, declaration.initializer, steps + 1);
    }
  }
  return valueAt(declaration);
}

/**
 * The module value and the name in it that an import reaches, where the module
 * exports one value (`import { head } from "lodash"`, with `export = _`): the
 * import names a member of that value's type, which other values can share.
 */
function exportEqualsOf(
  env: TargetEnv,
  alias: ts.Symbol
): { value: ts.Symbol; name: string } | undefined {
  let symbol: ts.Symbol | undefined = alias;
  for (let step = 0; symbol && step < MAX_STEPS; step++) {
    const specifier: ts.ImportSpecifier | ts.ExportSpecifier | undefined =
      symbol.declarations?.find((d) => ts.isImportSpecifier(d) || ts.isExportSpecifier(d));
    if (!specifier) return undefined;
    const name: string = (specifier.propertyName ?? specifier.name).text;
    const from = ts.isImportSpecifier(specifier)
      ? specifier.parent.parent.parent.moduleSpecifier
      : specifier.parent.parent.moduleSpecifier;
    if (from) {
      const module: ts.Symbol | undefined = env.checker.getSymbolAtLocation(from);
      const value = module?.exports?.get(ts.InternalSymbolName.ExportEquals as ts.__String);
      if (value) return { value, name };
      symbol = module && env.checker.tryGetMemberInModuleExports(name, module);
    } else {
      symbol = env.checker.getExportSpecifierLocalTargetSymbol(specifier as ts.ExportSpecifier);
    }
  }
  return undefined;
}

/** The value that `expression` gives to what it initializes. */
function copiedValue(env: TargetEnv, expression: ts.Expression, steps: number): ExtensionTarget {
  const value = withoutTypeSyntax(expression);
  if (steps < MAX_STEPS) {
    if (ts.isIdentifier(value)) {
      const symbol = env.checker.getSymbolAtLocation(value);
      if (symbol) return snapshot(namedValue(env, symbol, value, steps + 1), value);
    } else if (ts.isPropertyAccessExpression(value)) {
      const object = copiedValue(env, value.expression, steps + 1);
      return snapshot(memberOf(env, object, value.name.text, steps + 1), value);
    } else if (ts.isCallExpression(value) && isObjectFreeze(env, value)) {
      return copiedValue(env, value.arguments[0], steps + 1);
    }
  }
  return valueAt(value);
}

function shorthandValue(
  env: TargetEnv,
  property: ts.ShorthandPropertyAssignment,
  steps: number
): ExtensionTarget {
  const symbol = env.checker.getShorthandAssignmentValueSymbol(property);
  return symbol
    ? snapshot(namedValue(env, symbol, property, steps + 1), property)
    : valueAt(property);
}

/** A copy of what can change is what it held at that moment: a value of its own. */
function snapshot(value: ExtensionTarget, copy: ts.Node): ExtensionTarget {
  return canChange(value.node) ? valueAt(copy) : value;
}

/** A `let`, a `var` or a parameter: assigned again, it is another value. */
function canChange(declaration: ts.Node): boolean {
  if (ts.isParameter(declaration)) return true;
  return (
    (ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration)) &&
    (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) === 0
  );
}

/** The value of the member `name` of `object`. */
function memberOf(
  env: TargetEnv,
  object: ExtensionTarget,
  name: string,
  steps: number
): ExtensionTarget {
  const { node, path } = object;
  if (path === "" && steps < MAX_STEPS) {
    if (ts.isObjectLiteralExpression(node)) {
      return literalMember(env, node, name, steps) ?? pathInto(object, name);
    }
    const exported = exportOf(env, node, name);
    if (exported) return namedValue(env, exported, node, steps + 1);
  }
  return pathInto(object, name);
}

/** The export `name` of a module or namespace, also of one merged with a function or a class. */
function exportOf(env: TargetEnv, node: ts.Node, name: string): ts.Symbol | undefined {
  const symbol = ts.isSourceFile(node)
    ? env.checker.getSymbolAtLocation(node)
    : (ts.isModuleDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isClassLike(node)) &&
        node.name
      ? env.checker.getSymbolAtLocation(node.name)
      : undefined;
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Module)) return undefined;
  const exported = env.checker.tryGetMemberInModuleExports(name, symbol);
  return exported && !(exported.flags & ts.SymbolFlags.ClassMember) ? exported : undefined;
}

/**
 * The value of the member `name` of an object literal: its last property that
 * can have that name. Undefined where that can't be read (a computed name, a
 * spread that may or may not have it).
 */
function literalMember(
  env: TargetEnv,
  literal: ts.ObjectLiteralExpression,
  name: string,
  steps: number
): ExtensionTarget | undefined {
  for (const property of [...literal.properties].reverse()) {
    if (ts.isSpreadAssignment(property)) {
      const has = hasMember(env, env.checker.getTypeAtLocation(property.expression), name);
      if (has === "no") continue;
      if (has === "maybe") return undefined;
      const spread = copiedValue(env, property.expression, steps + 1);
      return snapshot(memberOf(env, spread, name, steps + 1), property);
    }
    const written = writtenName(env, property.name);
    if (written === undefined) return undefined;
    if (written !== name) continue;
    if (ts.isPropertyAssignment(property)) {
      return copiedValue(env, property.initializer, steps + 1);
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      return shorthandValue(env, property, steps + 1);
    }
    return valueAt(property);
  }
  return undefined;
}

/** Does a value of `type` have the member `name`? "maybe": only some of its values do. */
function hasMember(env: TargetEnv, type: ts.Type, name: string): "yes" | "no" | "maybe" {
  const answers = (type.isUnion() ? type.types : [type]).map((t): "yes" | "no" | "maybe" => {
    if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable))
      return "maybe";
    const member = t.getProperty(name);
    if (member) return member.flags & ts.SymbolFlags.Optional ? "maybe" : "yes";
    return env.checker.getIndexInfosOfType(t).length > 0 ? "maybe" : "no";
  });
  return answers.every((a) => a === answers[0]) ? answers[0] : "maybe";
}

/** A property's name; "" for a symbol, undefined for a computed name that isn't known. */
function writtenName(env: TargetEnv, name: ts.PropertyName): string | undefined {
  if (!ts.isComputedPropertyName(name)) return name.text;
  const type = env.checker.getTypeAtLocation(name.expression);
  if (type.isStringLiteral() || type.isNumberLiteral()) return String(type.value);
  return type.flags & ts.TypeFlags.ESSymbolLike ? "" : undefined;
}

/** `Object.freeze(x)`, the standard library's: it returns `x`. */
function isObjectFreeze(env: TargetEnv, call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "freeze") return false;
  if (call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0])) return false;
  const symbol = env.checker.getSymbolAtLocation(callee.name);
  return symbol !== undefined && isDefaultLibMember(symbol, env.program);
}

/** `value` in `(value)`, `value as T`, `<T>value`, `value satisfies T` and `value!`. */
function withoutTypeSyntax(expression: ts.Expression): ts.Expression {
  let value = expression;
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isTypeAssertionExpression(value) ||
    ts.isSatisfiesExpression(value) ||
    ts.isNonNullExpression(value)
  ) {
    value = value.expression;
  }
  return value;
}

/** Is `node` a function or method that reads the object it is called on? */
function usesThis(node: ts.Node): boolean {
  const isOwnThis = (n: ts.Node) =>
    ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isObjectLiteralElement(n);
  if (!isOwnThis(node)) return false;
  const visit = (n: ts.Node): boolean => {
    if (n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword) return true;
    if (n !== node && (ts.isFunctionLike(n) || ts.isClassLike(n)) && !ts.isArrowFunction(n)) {
      return false;
    }
    return ts.forEachChild(n, visit) ?? false;
  };
  return visit(node);
}
