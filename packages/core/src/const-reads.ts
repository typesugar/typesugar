/**
 * Whether a file only reads an object or array it declares with `const`.
 *
 * `const` fixes the binding, not the value: after `limits.max = 9` or
 * `names.push("x")` the initializer no longer says what the constant holds.
 * Compile-time evaluation may use the initializer only when nothing in the file
 * can have changed the value. The uses below are known to be harmless; any
 * other counts as a leak, a place where the value may change. Refusing a
 * harmless use costs the author an `as const`, while missing a change gives a
 * wrong value, so add a use only if nothing can change the value through it.
 *
 * The analysis carries the `depth` of the value it follows: how many levels of
 * objects are left before everything is a primitive. A shallow copy of a value
 * of depth 1 shares nothing with the original. A function or an unknown member
 * makes the depth infinite, because converting such an object to text may run
 * code. Types decide only which members are primitives, and a cast is a leak
 * because the type after it may not fit the value. An object that reached a
 * primitive type through `any` is missed. Other files aren't searched.
 *
 * References are compared by symbol.
 */

import * as ts from "typescript";
import type { ComptimeValue } from "./types.js";
import { forEachDescendant } from "./ast-utils.js";
import { packageNameOfFile } from "./package-identity.js";

/** Array methods whose result holds no element. */
const ARRAY_QUESTIONS = new Set(["includes", "indexOf", "lastIndexOf", "keys"]);

/** Array methods that call a function with (element, index, array). */
const ARRAY_CALLBACKS = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
  "forEach",
  "map",
  "some",
]);

/** Array methods that give one element. */
const ARRAY_ELEMENTS = new Set(["at", "find", "findLast"]);

/** Array methods that give a new array of elements. */
const ARRAY_COPIES = new Set(["concat", "filter", "slice", "toReversed"]);

/** Global functions that are harmless with a primitive argument. */
const CONVERSIONS = new Set(["Boolean", "Number", "String", "parseFloat", "parseInt"]);

const OBJECT_QUESTIONS = new Set(["getOwnPropertyNames", "hasOwn", "isFrozen", "keys"]);

/** The macros that evaluate their argument and leave no reference to it in the output. */
const EVALUATING_MACROS = new Set(["comptime", "staticAssert"]);

export const COMPTIME: ReadonlySet<string> = new Set(["comptime"]);

/** Places where a constant may change. */
type Leaks = ReadonlySet<ts.Node>;
const NONE: Leaks = new Set();

function join(parts: readonly Leaks[]): Leaks {
  const found = parts.filter((p) => p.size > 0);
  return found.length < 2 ? (found[0] ?? NONE) : new Set(found.flatMap((p) => [...p]));
}

type TypeOnlyWrapper =
  | ts.ParenthesizedExpression
  | ts.AsExpression
  | ts.SatisfiesExpression
  | ts.TypeAssertion
  | ts.NonNullExpression;

export function isTypeOnlyWrapper(node: ts.Node): node is TypeOnlyWrapper {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  );
}

function isConstAssertion(node: ts.Node): boolean {
  return ts.isAssertionExpression(node) && ts.isConstTypeReference(node.type);
}

function isCast(node: ts.Node): boolean {
  return ts.isAssertionExpression(node) && !isConstAssertion(node);
}

/** `node` with the parentheses, `!`, `satisfies` and `as const` around it, but no cast. */
function withWrappers(node: ts.Node): ts.Node {
  while (isTypeOnlyWrapper(node.parent) && !isCast(node.parent)) node = node.parent;
  return node;
}

/** Whether `node` is written to: assigned, incremented, deleted, or a destructuring target. */
function isWriteTarget(node: ts.Node): boolean {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      return (
        parent.left === child &&
        op >= ts.SyntaxKind.FirstAssignment &&
        op <= ts.SyntaxKind.LastAssignment
      );
    }
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
      return (
        parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken
      );
    }
    if (ts.isDeleteExpression(parent)) return true;
    if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) {
      return parent.initializer === child;
    }
    const mayBePattern =
      isTypeOnlyWrapper(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === child);
    if (!mayBePattern) return false;
  }
  return false;
}

/** Whether code inside `node` may reach an object or arguments that no name refers to. */
function usesThisOrArguments(node: ts.Node): boolean {
  let found = false;
  forEachDescendant(node, (child) => {
    if (
      child.kind === ts.SyntaxKind.ThisKeyword ||
      child.kind === ts.SyntaxKind.SuperKeyword ||
      (ts.isIdentifier(child) && child.text === "arguments")
    ) {
      found = true;
    }
    return !found;
  });
  return found;
}

const depths = new WeakMap<ComptimeValue, number>();

function depthOf(value: ComptimeValue): number {
  const known = depths.get(value);
  if (known !== undefined) return known;
  let depth = 0;
  if (value.kind === "function" || value.kind === "type" || value.kind === "error") {
    depth = Infinity;
  } else if (value.kind === "array" || value.kind === "object") {
    const members = value.kind === "array" ? value.elements : value.properties.values();
    for (const member of members) depth = Math.max(depth, depthOf(member));
    depth += 1;
  }
  depths.set(value, depth);
  return depth;
}

const identifiersByFile = new WeakMap<ts.SourceFile, Map<string, ts.Identifier[]>>();

/** The file's identifiers by text. The user's source, so nothing a macro adds is missed. */
function identifiersOf(file: ts.SourceFile): Map<string, ts.Identifier[]> {
  const known = identifiersByFile.get(file);
  if (known) return known;
  const byName = new Map<string, ts.Identifier[]>();
  forEachDescendant(file, (node) => {
    if (!ts.isIdentifier(node)) return;
    const same = byName.get(node.text);
    if (same) same.push(node);
    else byName.set(node.text, [node]);
  });
  identifiersByFile.set(file, byName);
  return byName;
}

export class ConstReads {
  /** Leaks by symbol, then by the depth of the value it holds. */
  private readonly leaksBySymbol = new Map<ts.Symbol, Map<number, Leaks>>();

  constructor(private readonly checker: ts.TypeChecker) {}

  /**
   * Why the initializer doesn't tell what the constant holds, or undefined when
   * it does. `value` is what the initializer evaluates to. Uses inside
   * `evaluated`, the expression being worked out, don't count: evaluating a
   * change is an error by itself.
   */
  whyUnknown(
    declaration: ts.VariableDeclaration & { name: ts.Identifier; initializer: ts.Expression },
    value: ComptimeValue,
    evaluated: ts.Node | undefined
  ): string | undefined {
    const { name, initializer } = declaration;
    if (usesThisOrArguments(initializer))
      return "its members use 'this', so reading one may change it";
    // The author's word, even if a cast breaks it.
    if (this.isAsConst(initializer)) return undefined;
    const depth = depthOf(value);
    if (depth <= 1 && this.isReadonlyArray(this.typeOf(name))) return undefined;

    const file = name.getSourceFile();
    for (const leak of this.leaksOf(name, depth)) {
      const exempt =
        evaluated?.getSourceFile() === file &&
        evaluated.pos <= leak.pos &&
        leak.end <= evaluated.end;
      if (exempt) continue;
      const { line } = file.getLineAndCharacterOfPosition(leak.getStart(file));
      return `line ${line + 1} may change it; 'as const' marks it as fixed`;
    }
    return undefined;
  }

  /** `x as const`, also inside `comptime(...)`: TypeScript doesn't allow it around a call. */
  private isAsConst(node: ts.Expression): boolean {
    for (; isTypeOnlyWrapper(node); node = node.expression) if (isConstAssertion(node)) return true;
    if (!ts.isCallExpression(node) || node.arguments.length !== 1) return false;
    if (!ts.isIdentifier(node.expression) || !this.isMacro(node.expression, COMPTIME)) return false;
    const [value] = node.arguments;
    if (!ts.isArrowFunction(value)) return this.isAsConst(value);
    return !ts.isBlock(value.body) && this.isAsConst(value.body);
  }

  /** The leaks of what `name`, a declared name, holds. */
  private leaksOf(name: ts.Identifier, depth: number): Leaks {
    const symbol = this.checker.getSymbolAtLocation(name);
    if (!symbol) return new Set([name]);
    let byDepth = this.leaksBySymbol.get(symbol);
    if (!byDepth) this.leaksBySymbol.set(symbol, (byDepth = new Map()));
    const known = byDepth.get(depth);
    if (known) return known;
    // Names that hold each other can't be told apart from here on.
    byDepth.set(depth, new Set([name]));
    let leaks: Leaks | undefined;
    try {
      leaks = join(
        this.references(symbol, name).map((reference) =>
          this.leavesNoTrace(reference) ? NONE : this.leaksAt(reference, depth)
        )
      );
      return leaks;
    } finally {
      if (leaks) byDepth.set(depth, leaks);
      else byDepth.delete(depth);
    }
  }

  private references(symbol: ts.Symbol, name: ts.Identifier): ts.Identifier[] {
    return (identifiersOf(name.getSourceFile()).get(name.text) ?? []).filter(
      (id) => id !== name && this.referencedSymbol(id) === symbol
    );
  }

  private referencedSymbol(id: ts.Identifier): ts.Symbol | undefined {
    if (ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id) {
      return this.checker.getShorthandAssignmentValueSymbol(id.parent);
    }
    if (ts.isExportSpecifier(id.parent)) {
      return this.checker.getExportSpecifierLocalTargetSymbol(id.parent);
    }
    return this.checker.getSymbolAtLocation(id);
  }

  /** Whether the reference is an export, a type, or inside a macro call that is evaluated away. */
  private leavesNoTrace(id: ts.Identifier): boolean {
    if (ts.isExportSpecifier(id.parent)) return true;
    if (ts.isTypeAliasDeclaration(id.parent) || ts.isInterfaceDeclaration(id.parent)) return true;
    let node: ts.Node = id;
    while (ts.isQualifiedName(node.parent)) node = node.parent;
    if (ts.isTypeQueryNode(node.parent) || ts.isPartOfTypeNode(node)) return true;
    for (; node.parent; node = node.parent) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression !== id &&
        this.isMacro(node.expression, EVALUATING_MACROS)
      ) {
        return true;
      }
    }
    return false;
  }

  /** The leaks of the value of `expression`, `depth` levels deep, where it stands. */
  private leaksAt(expression: ts.Node, depth: number): Leaks {
    const node = withWrappers(expression);
    const parent = node.parent;
    const leak: Leaks = new Set([node]);
    if (isWriteTarget(node)) return leak;
    if (depth <= 0) return NONE;
    /** Converting it to a primitive runs no code of the author's. */
    const converts = depth === Infinity ? leak : NONE;

    if (
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === node
    ) {
      const callee = withWrappers(parent);
      const call = callee.parent;
      if (ts.isCallExpression(call) && call.expression === callee) {
        return this.leaksOfMethodCall(node, parent, call, depth);
      }
      if (isWriteTarget(parent)) return leak;
      if (this.isPrimitive(this.typeOf(parent))) return NONE;
      // Never 0: an inherited method such as `names.push` isn't counted in the depth.
      return this.leaksAt(parent, Math.max(depth - 1, 1));
    }

    // The value goes into a literal: follow the literal.
    if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
      return this.leaksOfHolder(parent, depth + 1);
    }
    if (ts.isShorthandPropertyAssignment(parent)) {
      return this.leaksOfHolder(parent, depth + 1);
    }
    if (ts.isArrayLiteralExpression(parent)) return this.leaksAt(parent, depth + 1);
    if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) {
      if (depth <= 1) return NONE;
      const literal = parent.parent;
      if (ts.isSpreadAssignment(parent)) return this.leaksOfHolder(parent, depth);
      return ts.isArrayLiteralExpression(literal) ? this.leaksAt(literal, depth) : leak;
    }

    if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
      // `any` fits every annotation, so the declared type says nothing.
      const mislabelled = parent.type && this.typeOf(node).flags & ts.TypeFlags.Any;
      return mislabelled ? leak : this.leaksOfBinding(parent.name, depth);
    }
    if (ts.isForOfStatement(parent) && parent.expression === node) {
      if (depth <= 1) return NONE;
      return ts.isVariableDeclarationList(parent.initializer)
        ? this.leaksOfBinding(parent.initializer.declarations[0].name, depth - 1)
        : leak;
    }

    if (ts.isBinaryExpression(parent)) {
      switch (parent.operatorToken.kind) {
        case ts.SyntaxKind.EqualsToken:
        case ts.SyntaxKind.BarBarEqualsToken:
        case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
        case ts.SyntaxKind.QuestionQuestionEqualsToken:
          return leak;
        case ts.SyntaxKind.BarBarToken:
        case ts.SyntaxKind.AmpersandAmpersandToken:
        case ts.SyntaxKind.QuestionQuestionToken:
        case ts.SyntaxKind.CommaToken:
          return this.leaksAt(parent, depth);
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
          return NONE;
        case ts.SyntaxKind.InstanceOfKeyword:
          return leak;
        default:
          return converts;
      }
    }
    if (ts.isConditionalExpression(parent)) {
      return parent.condition === node ? NONE : this.leaksAt(parent, depth);
    }
    if (ts.isTemplateSpan(parent)) {
      return ts.isTaggedTemplateExpression(parent.parent.parent) ? leak : converts;
    }
    if (
      ts.isExpressionStatement(parent) ||
      ts.isTypeOfExpression(parent) ||
      ts.isVoidExpression(parent) ||
      ts.isIfStatement(parent) ||
      ts.isForInStatement(parent) ||
      ts.isExportAssignment(parent) ||
      (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken)
    ) {
      return NONE;
    }
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression !== node) {
      return this.leaksOfArgument(node, parent, depth);
    }
    return leak;
  }

  /** The leaks of the object literal that `member` puts the value in. */
  private leaksOfHolder(
    member: ts.PropertyAssignment | ts.ShorthandPropertyAssignment | ts.SpreadAssignment,
    depth: number
  ): Leaks {
    const literal = member.parent;
    // Reading or converting the literal may run these.
    const mayRunCode = literal.properties.some(
      (p) =>
        (p.name &&
          (ts.isComputedPropertyName(p.name) ||
            ["toJSON", "toString", "valueOf"].includes((p.name as ts.Identifier).text))) ||
        usesThisOrArguments(p)
    );
    if (mayRunCode) return new Set([literal]);
    // Another spread may bring such members in.
    const hasUnknownMembers = literal.properties.some(
      (p) => p !== member && ts.isSpreadAssignment(p)
    );
    return this.leaksAt(literal, hasUnknownMembers ? Infinity : depth);
  }

  /** The leaks through the names `binding` declares, for the ones that hold an object. */
  private leaksOfBinding(binding: ts.BindingName, depth: number): Leaks {
    if (depth <= 0) return NONE;
    if (ts.isIdentifier(binding)) {
      return this.isPrimitive(this.typeOf(binding)) ? NONE : this.leaksOf(binding, depth);
    }
    return join(
      binding.elements.map((element) =>
        ts.isOmittedExpression(element)
          ? NONE
          : this.leaksOfBinding(element.name, element.dotDotDotToken ? depth : depth - 1)
      )
    );
  }

  /** `receiver.name(...)`, with `receiver` the value in question or part of it. */
  private leaksOfMethodCall(
    receiver: ts.Node,
    access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    call: ts.CallExpression,
    depth: number
  ): Leaks {
    const leak: Leaks = new Set([call]);
    if (!ts.isPropertyAccessExpression(access)) return leak;
    const name = access.name.text;

    if (this.isArray(receiver)) {
      const primitives = depth <= 1;
      if (ARRAY_QUESTIONS.has(name)) return NONE;
      if (name === "join" || name === "toString") return depth === Infinity ? leak : NONE;
      if (name === "values") return primitives ? NONE : this.leaksAt(call, depth);
      if (name === "entries") return primitives ? NONE : this.leaksAt(call, depth + 1);
      if (name === "toSorted" || (name === "sort" && this.isNewArray(receiver))) {
        if (primitives) return NONE;
        const [compare] = call.arguments;
        const fn = compare && this.functionOf(compare);
        // Without a comparator, elements are converted to text.
        if (compare ? !fn || usesThisOrArguments(fn) : depth === Infinity) return leak;
        return join([
          this.leaksAt(call, depth),
          ...(fn?.parameters ?? []).map((p) =>
            p.dotDotDotToken ? leak : this.leaksOfBinding(p.name, depth - 1)
          ),
        ]);
      }
      // Without a starting value, the first element is the accumulator.
      if (name === "reduce" || name === "reduceRight") {
        return primitives || call.arguments.length > 1
          ? this.leaksOfCallback(call.arguments[0], depth, 1)
          : leak;
      }
      if (!ARRAY_CALLBACKS.has(name) && !ARRAY_ELEMENTS.has(name) && !ARRAY_COPIES.has(name)) {
        return leak;
      }
      const throughCallback = ARRAY_CALLBACKS.has(name)
        ? this.leaksOfCallback(call.arguments[0], depth)
        : NONE;
      if (primitives) return throughCallback;
      const throughResult = ARRAY_ELEMENTS.has(name)
        ? this.leaksAt(call, depth - 1)
        : ARRAY_COPIES.has(name)
          ? this.leaksAt(call, depth)
          : NONE;
      return join([throughCallback, throughResult]);
    }

    // A function written in the object's own literal, not reaching the object through `this`.
    const [method, ...others] = this.checker.getSymbolAtLocation(access.name)?.declarations ?? [];
    const isOwnFunction =
      method &&
      others.length === 0 &&
      method.parent === this.literalOf(receiver) &&
      (ts.isMethodDeclaration(method) ||
        (ts.isPropertyAssignment(method) &&
          (ts.isArrowFunction(method.initializer) || ts.isFunctionExpression(method.initializer))));
    return isOwnFunction && !usesThisOrArguments(method) ? NONE : leak;
  }

  /** The object literal that `node` is known to hold: an annotated type may come from another one. */
  private literalOf(node: ts.Node): ts.Node | undefined {
    while (isTypeOnlyWrapper(node)) node = node.expression;
    if (ts.isObjectLiteralExpression(node)) return node;
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return undefined;
    const name = ts.isIdentifier(node) ? node : node.name;
    const declaration = this.checker.getSymbolAtLocation(name)?.valueDeclaration;
    if (!declaration) return undefined;
    if (ts.isVariableDeclaration(declaration)) {
      const isKnown = isConst(declaration) && !declaration.type && declaration.initializer;
      return isKnown ? this.literalOf(declaration.initializer) : undefined;
    }
    return ts.isPropertyAccessExpression(node) &&
      ts.isPropertyAssignment(declaration) &&
      declaration.parent === this.literalOf(node.expression)
      ? this.literalOf(declaration.initializer)
      : undefined;
  }

  /** Whether `node` makes an array, so that changing its order changes no other. */
  private isNewArray(node: ts.Node): boolean {
    while (isTypeOnlyWrapper(node)) node = node.expression;
    return (
      ts.isArrayLiteralExpression(node) ||
      (ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ARRAY_COPIES.has(node.expression.name.text) &&
        this.isArray(node.expression.expression))
    );
  }

  /**
   * The leaks through a callback that an array of this depth calls with
   * (element, index, array), after `skipped` other arguments.
   */
  private leaksOfCallback(callback: ts.Expression | undefined, depth: number, skipped = 0): Leaks {
    if (!callback) return NONE;
    const leak: Leaks = new Set([callback]);
    if (ts.isIdentifier(callback) && this.isGlobal(callback, callback.text)) {
      return depth <= 1 && CONVERSIONS.has(callback.text) ? NONE : leak;
    }
    if (
      ts.isPropertyAccessExpression(callback) &&
      ts.isIdentifier(callback.expression) &&
      this.isGlobal(callback.expression, "console")
    ) {
      return depth === Infinity ? leak : NONE;
    }
    const fn = this.functionOf(callback);
    if (!fn || usesThisOrArguments(fn) || fn.parameters.some((p) => p.dotDotDotToken)) return leak;
    // A declared `this` comes first and takes no argument.
    const [element, , array] = fn.parameters
      .filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
      .slice(skipped);
    return join([
      element ? this.leaksOfBinding(element.name, depth - 1) : NONE,
      array ? this.leaksOfBinding(array.name, depth) : NONE,
    ]);
  }

  /** The function `expression` is, when it can be no other. */
  private functionOf(
    expression: ts.Expression
  ): ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | undefined {
    if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return expression;
    if (!ts.isIdentifier(expression)) return undefined;
    const declaration = this.checker.getSymbolAtLocation(expression)?.valueDeclaration;
    if (!declaration) return undefined;
    if (ts.isFunctionDeclaration(declaration)) return declaration.body && declaration;
    const initializer =
      ts.isVariableDeclaration(declaration) && isConst(declaration) && declaration.initializer;
    return initializer && !ts.isIdentifier(initializer) ? this.functionOf(initializer) : undefined;
  }

  /** The leaks of passing `argument` to `call`. */
  private leaksOfArgument(
    argument: ts.Node,
    call: ts.CallExpression | ts.NewExpression,
    depth: number
  ): Leaks {
    const leak: Leaks = new Set([argument]);
    const converts = depth === Infinity ? leak : NONE;
    const { expression: callee, arguments: args = [] } = call;

    if (ts.isIdentifier(callee)) {
      if (!this.isGlobal(callee, callee.text)) return leak;
      if (ts.isNewExpression(call)) {
        return depth <= 1 && (callee.text === "Set" || callee.text === "Map") ? NONE : leak;
      }
      if (callee.text === "Boolean" || callee.text === "structuredClone") return NONE;
      return callee.text === "String" ? converts : leak;
    }

    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return leak;
    const owner = callee.expression;
    const name = callee.name.text;
    if (!this.isGlobal(owner, owner.text)) return leak;
    switch (owner.text) {
      case "console":
        return converts;
      case "JSON": {
        // A replacer function is handed the members.
        const replacer = args[1];
        const hasReplacer = replacer && replacer.kind !== ts.SyntaxKind.NullKeyword;
        return name === "stringify" && !hasReplacer ? converts : leak;
      }
      case "Array":
        if (name === "isArray") return NONE;
        return name === "from" && args.length === 1 ? this.leaksOfCopy(call, depth) : leak;
      case "Object":
        if (OBJECT_QUESTIONS.has(name)) return NONE;
        // The same object.
        if (name === "freeze") return this.leaksAt(call, depth);
        if (name === "values") return this.leaksOfCopy(call, depth);
        if (name === "entries") return depth <= 1 ? NONE : this.leaksAt(call, depth + 1);
        return name === "assign" && args[0] !== argument && depth <= 1 ? NONE : leak;
      default:
        return leak;
    }
  }

  /** `call` gives a new array of the value's members. */
  private leaksOfCopy(call: ts.Node, depth: number): Leaks {
    return depth <= 1 ? NONE : this.leaksAt(call, depth);
  }

  /** Whether `id` is one of typesugar's macros, by the package it is declared in or imported from. */
  isMacro(id: ts.Identifier, names: ReadonlySet<string>): boolean {
    const symbol = this.checker.getSymbolAtLocation(id);
    if (!symbol) return false;
    let name = symbol.name;
    let owner: string | undefined;
    const target =
      symbol.flags & ts.SymbolFlags.Alias ? this.checker.getAliasedSymbol(symbol) : symbol;
    const file = target.declarations?.[0]?.getSourceFile();
    if (file) {
      name = target.name;
      owner = packageNameOfFile(file.fileName);
    } else {
      // An import the program can't resolve.
      const specifier = symbol.declarations?.[0];
      if (!specifier || !ts.isImportSpecifier(specifier)) return false;
      const from = specifier.parent.parent.parent.moduleSpecifier;
      name = (specifier.propertyName ?? specifier.name).text;
      owner = ts.isStringLiteral(from) ? from.text : undefined;
    }
    return names.has(name) && (owner === "typesugar" || owner?.startsWith("@typesugar/") === true);
  }

  /** Whether `id` is the JavaScript global called `name`, not something declared over it. */
  isGlobal(id: ts.Identifier, name: string): boolean {
    if (id.text !== name) return false;
    // Generated code: the checker can't say what the name means there.
    const node = ts.getParseTreeNode(id);
    if (!node) return false;
    const symbol = this.checker.getSymbolAtLocation(node);
    // Without a declaration (`noLib`), nothing in the program shadows it.
    if (!symbol?.declarations?.length) return true;
    if (symbol.flags & ts.SymbolFlags.Alias) return false;
    return symbol.declarations.some((d) => d.getSourceFile().isDeclarationFile);
  }

  private typeOf(node: ts.Node): ts.Type {
    return this.checker.getTypeAtLocation(node);
  }

  private isArray(node: ts.Node): boolean {
    const type = this.checker.getNonNullableType(this.typeOf(node));
    return this.checker.isArrayType(type) || this.checker.isTupleType(type);
  }

  private isReadonlyArray(type: ts.Type): boolean {
    return this.checker.isArrayType(type) && !type.getProperty("push");
  }

  private isPrimitive(type: ts.Type): boolean {
    if (type.isUnion()) return type.types.every((t) => this.isPrimitive(t));
    // A branded primitive: `string & { __brand: "Id" }`.
    if (type.isIntersection()) return type.types.some((t) => this.isPrimitive(t));
    return (
      (type.flags &
        (ts.TypeFlags.StringLike |
          ts.TypeFlags.NumberLike |
          ts.TypeFlags.BooleanLike |
          ts.TypeFlags.BigIntLike |
          ts.TypeFlags.ESSymbolLike |
          ts.TypeFlags.Null |
          ts.TypeFlags.Undefined |
          ts.TypeFlags.Void)) !==
      0
    );
  }
}

/** Whether `declaration` is a plain `const` (`using` sets the same flag bits). */
export function isConst(declaration: ts.VariableDeclaration): boolean {
  return (
    ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const
  );
}
