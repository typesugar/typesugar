/**
 * What declares a name, read from the file's own code by the scopes it has. A macro looks at
 * every call and every name, and few of them can matter to it: this rules the others out without
 * asking the type checker, which has to infer the types around a name to answer.
 *
 * It says where a name is declared, never what its type is, and it says nothing where the file
 * alone can't tell: a global, a member of an enum or a namespace, code of a script. For the code
 * as written: a node that a macro made has no place in it.
 */

import * as ts from "typescript";
import { forEachDescendant, isSyntheticNode } from "./ast-utils.js";
import { getOrCreateWeak } from "./weak-cache.js";

/** A declaration with a name that code in its scope can use. */
export type Binding = ts.NamedDeclaration & { readonly name: ts.Identifier };

interface Declared {
  /** The code that the name is for. */
  readonly scope: ts.Node;
  readonly binding: Binding;
}

interface Bindings {
  /** By name. Undefined for a name whose scope isn't told here. */
  readonly declared: ReadonlyMap<string, readonly Declared[] | undefined>;
  /** What each use was found to stand for: many macros look at the same names. */
  readonly found: Map<ts.Identifier, Binding | undefined>;
}

const bindingsOfFiles = new WeakMap<ts.SourceFile, Bindings>();

/**
 * The declaration in its file, or the import, that `name` stands for where it is used. An import
 * may not be what the name is used as: the file doesn't say whether it is a value or a type.
 */
export function bindingOf(name: ts.Identifier): Binding | undefined {
  if (isSyntheticNode(name)) return undefined;
  const file = name.getSourceFile() as ts.SourceFile | undefined;
  if (!file) return undefined;
  const { declared, found } = getOrCreateWeak(bindingsOfFiles, file, () => ({
    declared: ts.isExternalModule(file) && !isJavaScript(file) ? bindingsIn(file) : new Map(),
    found: new Map(),
  }));
  if (!found.has(name)) found.set(name, bindingAmong(declared.get(name.text), name));
  return found.get(name);
}

function bindingAmong(
  declared: readonly Declared[] | undefined,
  name: ts.Identifier
): Binding | undefined {
  const isUsable = declared && usableFor(name);
  if (!isUsable) return undefined;
  for (let node: ts.Node = name.parent; node; node = node.parent) {
    const found = declared.find(({ scope, binding }) => scope === node && isUsable(binding));
    if (found) return found.binding;
    // Another block of the namespace can have the name, and an enum its members. A decorator
    // doesn't see what the declaration it is on does.
    if (ts.isModuleBlock(node) || ts.isEnumDeclaration(node) || ts.isDecorator(node)) break;
  }
  return undefined;
}

/** There a comment can declare a name. */
const isJavaScript = (file: ts.SourceFile): boolean => /\.[cm]?jsx?$/.test(file.fileName);

/**
 * Is `expression` a value that the code makes while it runs, or a member of one: a parameter's,
 * an element of a list, what a call returns? Then it is no macro and no namespace of macros.
 */
export function isMadeAtRunTime(expression: ts.Node, depth = 0): boolean {
  if (depth > 32 || isSyntheticNode(expression)) return false;
  const follow = (e: ts.Node) => isMadeAtRunTime(e, depth + 1);
  if (ts.isIdentifier(expression)) {
    const binding = bindingOf(expression);
    return !!binding && isVariableOfRunTime(binding, follow);
  }
  if (
    ts.isPropertyAccessExpression(expression) ||
    ts.isElementAccessExpression(expression) ||
    ts.isAwaitExpression(expression) ||
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAssertionExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  ) {
    return follow(expression.expression);
  }
  if (ts.isCallExpression(expression)) return !loadsModule(expression);
  if (ts.isConditionalExpression(expression)) {
    return follow(expression.whenTrue) && follow(expression.whenFalse);
  }
  if (ts.isBinaryExpression(expression)) return follow(expression.left) && follow(expression.right);
  return ts.isExpression(expression);
}

function isVariableOfRunTime(
  binding: ts.NamedDeclaration,
  follow: (e: ts.Expression) => boolean
): boolean {
  const variable = ts.isBindingElement(binding)
    ? ts.walkUpBindingElementsAndPatterns(binding)
    : binding;
  if (ts.isParameter(variable)) return true;
  return (
    ts.isVariableDeclaration(variable) && (!variable.initializer || follow(variable.initializer))
  );
}

/** `import("x")` and `require("x")`. */
const loadsModule = ({ expression }: ts.CallExpression): boolean =>
  expression.kind === ts.SyntaxKind.ImportKeyword ||
  (ts.isIdentifier(expression) && expression.text === "require");

/** Which declarations `name` can stand for where it is. Undefined where it isn't a use of one. */
function usableFor(name: ts.Identifier): ((binding: Binding) => boolean) | undefined {
  const { parent } = name;
  if (ts.isTypeReferenceNode(parent)) return isType;
  if (ts.isTypeQueryNode(parent)) return isValue;
  if (ts.isExpressionWithTypeArguments(parent)) {
    const clause = parent.parent;
    if (!ts.isHeritageClause(clause)) return isValue;
    const isOfClass = ts.isClassLike(clause.parent);
    return isOfClass && clause.token === ts.SyntaxKind.ExtendsKeyword ? isValue : isType;
  }
  return isExpression(name, parent) ? isValue : undefined;
}

function isExpression(name: ts.Identifier, parent: ts.Node): boolean {
  if (
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isExportAssignment(parent) ||
    ts.isBreakOrContinueStatement(parent) ||
    ts.isLabeledStatement(parent)
  ) {
    return false;
  }
  if (ts.isPropertyAccessExpression(parent)) {
    if (parent.expression !== name) return false;
    // `interface A extends N.B`: a type, though written as an expression.
    let access: ts.Node = parent;
    while (ts.isPropertyAccessExpression(access.parent)) access = access.parent;
    return !ts.isExpressionWithTypeArguments(access.parent);
  }
  const { name: own, initializer } = parent as { name?: ts.Node; initializer?: ts.Node };
  if (own === name) return false;
  return initializer === name || ts.isComputedPropertyName(parent) || isInCode(parent);
}

const isInCode = (parent: ts.Node): boolean =>
  (ts.isExpression(parent) && !ts.isMetaProperty(parent) && !ts.isJsxOpeningLikeElement(parent)) ||
  ts.isTemplateSpan(parent) ||
  ts.isSpreadAssignment(parent) ||
  ts.isCaseClause(parent) ||
  (ts.isStatement(parent) && !ts.isImportEqualsDeclaration(parent));

const isImported = (binding: ts.Node): boolean =>
  ts.isImportSpecifier(binding) || ts.isImportClause(binding) || ts.isNamespaceImport(binding);

/** Has it a value, or a type, that its name stands for? */
const isValue = (binding: ts.Node): boolean =>
  !ts.isInterfaceDeclaration(binding) &&
  !ts.isTypeAliasDeclaration(binding) &&
  !ts.isTypeParameterDeclaration(binding);

const isType = (binding: ts.Node): boolean =>
  !isValue(binding) ||
  isImported(binding) ||
  ts.isClassLike(binding) ||
  ts.isEnumDeclaration(binding);

function bindingsIn(file: ts.SourceFile): Bindings["declared"] {
  const found = new Map<string, Declared[] | undefined>();
  forEachDescendant(file, (node) => {
    if (ts.isIdentifier(node)) return;
    const { name } = node as { name?: ts.Node };
    if (!name || !ts.isIdentifier(name) || !isBinding(node)) return;
    const scope = scopeOf(node);
    if (!scope) found.set(name.text, undefined);
    else if (!found.has(name.text)) found.set(name.text, [{ scope, binding: node }]);
    else found.get(name.text)?.push({ scope, binding: node });
  });
  return found;
}

const isBinding = (node: ts.Node): node is Binding =>
  ts.isVariableDeclaration(node) ||
  ts.isParameter(node) ||
  ts.isBindingElement(node) ||
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isClassLike(node) ||
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  ts.isEnumDeclaration(node) ||
  ts.isModuleDeclaration(node) ||
  ts.isImportEqualsDeclaration(node) ||
  ts.isTypeParameterDeclaration(node) ||
  isImported(node);

/** The code that can use the name `binding` declares. */
function scopeOf(binding: ts.Node): ts.Node | undefined {
  if (ts.isBindingElement(binding)) return scopeOf(ts.walkUpBindingElementsAndPatterns(binding));
  if (ts.isFunctionExpression(binding) || ts.isClassExpression(binding)) return binding;
  // A namespace can be one of types, which leaves its name to a value; `infer T` is for a branch.
  if (ts.isModuleDeclaration(binding) || ts.isImportEqualsDeclaration(binding)) return undefined;
  if (isImported(binding)) return binding.getSourceFile();
  const { parent } = binding;
  if (ts.isInferTypeNode(parent)) return undefined;
  if (!ts.isVariableDeclarationList(parent)) {
    return ts.isCaseOrDefaultClause(parent) ? parent.parent : parent;
  }
  if (!(parent.flags & ts.NodeFlags.BlockScoped)) return ts.findAncestor(parent, holdsVar);
  const { parent: around } = parent;
  if (!ts.isVariableStatement(around)) return around;
  return ts.isCaseOrDefaultClause(around.parent) ? around.parent.parent : around.parent;
}

/** The code that a `var` in it is for. */
const holdsVar = (node: ts.Node): boolean =>
  ts.isSourceFile(node) ||
  ts.isModuleBlock(node) ||
  ts.isClassStaticBlockDeclaration(node) ||
  (ts.isBlock(node) && ts.isFunctionLike(node.parent));
