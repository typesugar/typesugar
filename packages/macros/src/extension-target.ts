/**
 * Which function an extension call would run, so that one function reached by
 * two names counts as one extension, and two functions count as two.
 *
 * Followed through the code as written: names, imports, `const a = b`, `a.b`,
 * `const { b } = a`, `Object.freeze(a)`, and an object literal with its
 * spreads. Whatever can't be followed (a call, a condition, a getter, a class
 * instance, a `const` of a declaration file) is a value of its own, and its
 * member is known only as "the member `tag` of that value".
 *
 * So one function may be taken for two, which is an error that the user sees.
 * Two are taken for one, without a word, where a member is assigned after the
 * object was copied, and where a type hides what the code does: a spread whose
 * type leaves the member out, a getter declared as a property.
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
    const member = importedMember(env, symbol, at, steps + 1);
    if (member) return member;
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
    if (ts.isBindingElement(declaration) && !canChange(declaration)) {
      return unpackedValue(env, declaration, steps + 1);
    }
  }
  return valueAt(declaration);
}

/** The value that `const { a, b: c } = object` gives to one of its names. */
function unpackedValue(env: TargetEnv, element: ts.BindingElement, steps: number): ExtensionTarget {
  const from = element.parent.parent;
  const name = element.propertyName ?? element.name;
  if (
    ts.isObjectBindingPattern(element.parent) &&
    ts.isVariableDeclaration(from) &&
    from.initializer &&
    !element.dotDotDotToken &&
    !element.initializer &&
    ts.isIdentifier(name)
  ) {
    return copiedMember(env, from.initializer, name.text, element, steps);
  }
  return valueAt(element);
}

/**
 * What an import reaches where the checker says only which member of a type it
 * is, which other values share: the export of a module that is one value
 * (`import { head } from "lodash"`, with `export = _`), or an exported
 * expression (`export default First.tag`).
 */
function importedMember(
  env: TargetEnv,
  alias: ts.Symbol,
  at: ts.Node,
  steps: number
): ExtensionTarget | undefined {
  let symbol: ts.Symbol | undefined = alias;
  for (let step = steps; symbol && step < MAX_STEPS; step++) {
    const link: AliasLink | undefined = symbol.declarations?.find(isAliasLink);
    if (!link) return undefined;
    if (ts.isExportAssignment(link)) return copiedValue(env, link.expression, step + 1);
    const name: string = ts.isImportClause(link)
      ? "default"
      : (link.propertyName ?? link.name).text;
    const from = ts.isImportClause(link)
      ? link.parent.moduleSpecifier
      : ts.isImportSpecifier(link)
        ? link.parent.parent.parent.moduleSpecifier
        : link.parent.parent.moduleSpecifier;
    if (from) {
      const module: ts.Symbol | undefined = env.checker.getSymbolAtLocation(from);
      const whole = module?.exports?.get(ts.InternalSymbolName.ExportEquals as ts.__String);
      if (whole && name !== "default") {
        return memberOf(env, namedValue(env, whole, at, step + 1), name, step + 1);
      }
      // The default import of such a module is the value itself.
      symbol = whole ?? (module && env.checker.tryGetMemberInModuleExports(name, module));
    } else {
      symbol = env.checker.getExportSpecifierLocalTargetSymbol(link as ts.ExportSpecifier);
    }
  }
  return undefined;
}

type AliasLink = ts.ImportSpecifier | ts.ExportSpecifier | ts.ImportClause | ts.ExportAssignment;

const isAliasLink = (node: ts.Node): node is AliasLink =>
  ts.isImportSpecifier(node) ||
  ts.isExportSpecifier(node) ||
  ts.isImportClause(node) ||
  ts.isExportAssignment(node);

/** The value that `expression` gives to what it initializes. */
function copiedValue(env: TargetEnv, expression: ts.Expression, steps: number): ExtensionTarget {
  const value = withoutTypeSyntax(expression);
  if (steps < MAX_STEPS) {
    if (ts.isIdentifier(value)) {
      const symbol = env.checker.getSymbolAtLocation(value);
      if (symbol) return snapshot(namedValue(env, symbol, value, steps + 1), value);
    } else if (ts.isPropertyAccessExpression(value)) {
      return copiedMember(env, value.expression, value.name.text, value, steps + 1);
    } else if (
      ts.isElementAccessExpression(value) &&
      ts.isStringLiteralLike(value.argumentExpression)
    ) {
      return copiedMember(env, value.expression, value.argumentExpression.text, value, steps + 1);
    } else if (ts.isCallExpression(value) && isObjectFreeze(env, value)) {
      return copiedValue(env, value.arguments[0], steps + 1);
    }
  }
  return valueAt(value);
}

/** What `copy` holds: the member `name` of the value of `object`. */
function copiedMember(
  env: TargetEnv,
  object: ts.Expression,
  name: string,
  copy: ts.Node,
  steps: number
): ExtensionTarget {
  const member = env.checker.getTypeAtLocation(object).getProperty(name);
  if (member && member.flags & ts.SymbolFlags.GetAccessor) return valueAt(copy);
  const value = copiedValue(env, object, steps + 1);
  return snapshot(memberOf(env, value, name, steps + 1), copy);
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

/** A `let`, a `var`, a parameter or a getter: read again, it can be another value. */
function canChange(declaration: ts.Node): boolean {
  if (ts.isParameter(declaration) || ts.isGetAccessor(declaration)) return true;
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
      return copiedMember(env, property.expression, name, property, steps + 1);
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

/** Does a value of `type` have the member `name`? "maybe": some of its values can. */
function hasMember(env: TargetEnv, type: ts.Type, name: string): "yes" | "no" | "maybe" {
  const answers = (type.isUnion() ? type.types : [type]).map((t): "yes" | "no" | "maybe" => {
    if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable))
      return "maybe";
    const member = t.getProperty(name);
    if (member) return member.flags & ts.SymbolFlags.Optional ? "maybe" : "yes";
    return env.checker.getIndexInfosOfType(t).length > 0 || saysNothing(t) ? "maybe" : "no";
  });
  return answers.every((a) => a === answers[0]) ? answers[0] : "maybe";
}

/** `object`, `{}` and an empty interface take any object. The type of an object literal is its own. */
function saysNothing(type: ts.Type): boolean {
  if (type.flags & ts.TypeFlags.NonPrimitive) return true;
  if (!(type.flags & ts.TypeFlags.Object) || type.getProperties().length > 0) return false;
  const symbol = type.symbol as ts.Symbol | undefined;
  return !symbol || (symbol.flags & (ts.SymbolFlags.TypeLiteral | ts.SymbolFlags.Interface)) !== 0;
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
