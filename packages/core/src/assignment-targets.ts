/**
 * What a syntax node writes to.
 *
 * Shared by everything that asks "can this change that?": the contracts
 * prover (a fact about `x` ends where `x` is assigned) and `@pure` (which may
 * write only to its own locals).
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { canUseCrossFileFacts, recordCrossFileRead } from "./cross-file-facts.js";

/**
 * The places `node` itself assigns: `=` and the compound assignments, `++`,
 * `--`, and a `for…in`/`for…of` that assigns an existing variable. A
 * destructuring pattern gives each place in it. Children are not searched.
 *
 * Each result is an identifier or a property/element access, or, for a shape
 * this does not know, the expression as it stands: treat that as "anything".
 */
export function assignmentTargets(node: ts.Node): ts.Expression[] {
  const out: ts.Expression[] = [];
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  ) {
    collect(node.left, out);
  } else if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    collect(node.operand, out);
  } else if (
    (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
    !ts.isVariableDeclarationList(node.initializer)
  ) {
    collect(node.initializer, out);
  }
  return out;
}

/** Is `node`, an expression of the source, one of the {@link assignmentTargets} of what it is in? */
export function isWriteTarget(node: ts.Expression): boolean {
  return writeOf(node) !== undefined;
}

/** What `node`, an expression of the source, is one of the {@link assignmentTargets} of. */
export function writeOf(node: ts.Expression): ts.Node | undefined {
  for (let by: ts.Node = node.parent; by && !ts.isFunctionLike(by); by = by.parent) {
    const targets = assignmentTargets(by);
    if (targets.length > 0) return targets.includes(node) ? by : undefined;
  }
  return undefined;
}

function collect(target: ts.Expression, out: ts.Expression[]): void {
  if (
    ts.isParenthesizedExpression(target) ||
    ts.isNonNullExpression(target) ||
    ts.isAsExpression(target) ||
    ts.isTypeAssertionExpression(target) ||
    ts.isSatisfiesExpression(target) ||
    ts.isSpreadElement(target)
  ) {
    collect(target.expression, out);
  } else if (ts.isBinaryExpression(target)) {
    collect(target.left, out); // `[a = 1] = xs`: a default
  } else if (ts.isArrayLiteralExpression(target)) {
    for (const element of target.elements) {
      if (!ts.isOmittedExpression(element)) collect(element, out);
    }
  } else if (ts.isObjectLiteralExpression(target)) {
    for (const property of target.properties) {
      if (ts.isPropertyAssignment(property)) collect(property.initializer, out);
      else if (ts.isShorthandPropertyAssignment(property)) out.push(property.name);
      else if (ts.isSpreadAssignment(property)) collect(property.expression, out);
    }
  } else {
    out.push(target);
  }
}

/**
 * Does writing to `target` change only what `scope` made: a variable declared
 * in it, a property of an object it created and holds in a `const`, or an
 * element of a table it created (`d[i][j] = 1`)?
 *
 * Decided through the checker, so a local that shadows an outer name is still
 * a local. Other properties of properties (`o.a.n = 1`) are not `scope`'s own:
 * the inner object may have come from outside.
 */
export function isOwnTarget(program: ts.Program, target: ts.Expression, scope: ts.Node): boolean {
  if (ts.isIdentifier(target)) {
    const declarations = declarationsOf(program, target);
    return declarations.length > 0 && declarations.every((d) => isWithin(d, scope));
  }
  if (!isAccess(target)) return false;
  const holder = skipWrappers(target.expression);
  const made = createdIn(program, holder, scope);
  if (made) return true;
  if (!isAccess(holder)) return false;
  const table = createdIn(program, skipWrappers(holder.expression), scope);
  return table !== undefined && holdsOnlyItsOwn(program, table, scope);
}

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function isAccess(node: ts.Node): node is Access {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

type CreatedConst = ts.VariableDeclaration & { readonly initializer: ts.Expression };

/** The `const` in `scope` that `name` is, if it starts with an object created there. */
function createdIn(
  program: ts.Program,
  name: ts.Expression,
  scope: ts.Node
): CreatedConst | undefined {
  if (!ts.isIdentifier(name)) return undefined;
  const [declaration, ...others] = declarationsOf(program, name);
  return others.length === 0 &&
    declaration !== undefined &&
    isWithin(declaration, scope) &&
    ts.isVariableDeclaration(declaration) &&
    isConstVariable(declaration) &&
    declaration.initializer !== undefined &&
    createsObject(program, declaration.initializer)
    ? (declaration as CreatedConst)
    : undefined;
}

/** Is this a `const` (not `let` or `var`)? */
export function isConstVariable(declaration: ts.VariableDeclaration): boolean {
  return (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0;
}

/** With `imported`, those of what an imported name stands for, not its import. */
function declarationsOf(
  program: ts.Program,
  name: ts.Identifier,
  imported = false
): readonly ts.Declaration[] {
  // The checker can't be asked about a macro-generated name (CLAUDE.md).
  if (isSyntheticNode(name)) return [];
  const checker = program.getTypeChecker();
  const symbol =
    name.parent && ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
  const isAlias = symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0;
  return (imported && isAlias ? checker.getAliasedSymbol(symbol) : symbol)?.declarations ?? [];
}

/** Is `node` within `scope`, and not `scope`'s own name? */
function isWithin(node: ts.Node, scope: ts.Node): boolean {
  for (let n = node.parent; n; n = n.parent) if (n === scope) return true;
  return false;
}

/** `node` without the parentheses, `!` and type assertions around it. */
export function skipWrappers(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

const TYPED_ARRAY = /^(Big)?(Int|Uint|Float)(8|8Clamped|16|32|64)Array(Constructor)?$/;

const ARRAY_COPIES: readonly string[] = [
  ...["concat", "filter", "flat", "flatMap", "map", "slice"],
  ...["toReversed", "toSorted", "toSpliced", "with"],
];
/** Built-in methods that return a new array or object, by lib interface. */
const CREATORS: Readonly<Record<string, readonly string[]>> = {
  Array: ARRAY_COPIES,
  ReadonlyArray: ARRAY_COPIES,
  ArrayConstructor: ["from", "of"],
  ObjectConstructor: ["fromEntries"],
  String: ["split"],
};
/** These return the array they are called on. */
const RETURNS_ITSELF: readonly string[] = ["fill", "reverse", "sort"];

/** A call of a standard library method: the interface that declares it, its name, its arguments. */
interface LibCall {
  readonly owner: string;
  /** Undefined for a call or `new` of the value itself: `Array(3)`. */
  readonly name: string | undefined;
  readonly receiver: ts.Expression | undefined;
  readonly args: readonly ts.Expression[];
}

function libCall(program: ts.Program, node: ts.Expression): LibCall | undefined {
  if ((!ts.isCallExpression(node) && !ts.isNewExpression(node)) || isSyntheticNode(node)) {
    return undefined;
  }
  const called = program.getTypeChecker().getResolvedSignature(node)?.declaration;
  if (!called || !program.isSourceFileDefaultLibrary(called.getSourceFile())) return undefined;
  if (!ts.isInterfaceDeclaration(called.parent)) return undefined;
  const callee = skipWrappers(node.expression);
  const method = !ts.isNewExpression(node) && ts.isPropertyAccessExpression(callee);
  return {
    owner: called.parent.name.text,
    name: method ? callee.name.text : undefined,
    receiver: method ? callee.expression : undefined,
    args: node.arguments ?? [],
  };
}

/**
 * Is `callee` the global `structuredClone`, by its declaration? Both the DOM
 * library and Node's types declare it; Node's are no default library.
 */
export function isStructuredClone(program: ts.Program, callee: ts.Expression): boolean {
  if (!ts.isIdentifier(callee) || callee.text !== "structuredClone") return false;
  const declarations = declarationsOf(program, callee);
  return (
    declarations.length > 0 &&
    declarations.every((d) => {
      const file = d.getSourceFile();
      return (
        program.isSourceFileDefaultLibrary(file) ||
        /[\\/]node_modules[\\/]@types[\\/]node[\\/]/.test(file.fileName)
      );
    })
  );
}

/** Is the value of `expression` an object nothing else can hold yet? */
function createsObject(program: ts.Program, expression: ts.Expression): boolean {
  const node = skipWrappers(expression);
  if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) return true;
  if (ts.isCallExpression(node) && isStructuredClone(program, node.expression)) return true;
  const call = libCall(program, node);
  if (!call) return false;
  const { owner, name, receiver, args } = call;
  if (name === undefined) {
    // `new Array(3)` and `Array(3)`. Not any constructor: `new Object(x)` is `x`,
    // and a typed array made from a buffer is a view of it.
    return (
      owner === "ArrayConstructor" ||
      (TYPED_ARRAY.test(owner) &&
        args.every((a) => {
          const type = isSyntheticNode(a)
            ? undefined
            : program.getTypeChecker().getTypeAtLocation(a);
          return type !== undefined && (isPrimitive(type) || isArray(program, type));
        }))
    );
  }
  if (owner === "ObjectConstructor") {
    // `Object.assign` returns its first argument.
    if (name === "assign") return args.length > 0 && createsObject(program, args[0]);
    // With a prototype, a write can run its setter.
    if (name === "create") return args.length === 1 && args[0].kind === ts.SyntaxKind.NullKeyword;
  }
  if (receiver && (owner === "Array" || TYPED_ARRAY.test(owner)) && RETURNS_ITSELF.includes(name)) {
    return createsObject(program, receiver);
  }
  if (TYPED_ARRAY.test(owner)) {
    return owner.endsWith("Constructor") || ARRAY_COPIES.includes(name);
  }
  return CREATORS[owner]?.includes(name) ?? false;
}

// ---------------------------------------------------------------------------
// Tables: objects that hold only objects `scope` created
// ---------------------------------------------------------------------------

/** Array methods that store their arguments in the array. */
const STORES: readonly string[] = ["fill", "push", "unshift"];
/** Array methods that return the array they are called on. */
const RETURNS_TABLE: readonly string[] = ["copyWithin", ...RETURNS_ITSELF];
/** Array methods that pass the array to their callback, and as which argument. */
const PASSES_TABLE: Readonly<Record<string, number>> = {
  ...Object.fromEntries(
    [
      ...["every", "filter", "find", "findIndex", "findLast", "findLastIndex"],
      ...["flatMap", "forEach", "map", "some"],
    ].map((name) => [name, 2])
  ),
  reduce: 3,
  reduceRight: 3,
};
/** Methods that do neither, and read the table or take elements out of it. */
const ONLY_READS: readonly string[] = [
  ...["at", "concat", "entries", "flat", "includes", "indexOf", "join", "keys", "lastIndexOf"],
  "hasOwnProperty",
  ...["pop", "shift", "slice", "toLocaleString", "toReversed", "toSorted", "toSpliced"],
  ...["toString", "values", "with"],
];

/**
 * Is every object that `table` ever holds one `scope` created? True when it
 * starts with only such objects, and everything written to it directly is one.
 * A table used in any other way (passed on, given another name, returned by a
 * method or handed to its callback) is not followed, so the answer is no, unless
 * its own function returns it.
 */
function holdsOnlyItsOwn(program: ts.Program, table: CreatedConst, scope: ts.Node): boolean {
  if (!startsWithItsOwn(program, table.initializer)) return false;
  const isTable = (node: ts.Node): boolean =>
    ts.isIdentifier(node) &&
    ts.isIdentifier(table.name) &&
    node.text === table.name.text &&
    node !== table.name &&
    declarationsOf(program, node)[0] === table;
  const isPart = (node: ts.Expression): node is Access =>
    isAccess(node) && isTable(skipWrappers(node.expression));

  const visit = (node: ts.Node): boolean => {
    for (const target of assignmentTargets(node)) {
      if (!isPart(target)) continue;
      // `d[i] = []`, `(d[k] ??= {})`. A number from `d[k]++` or `d[k] += 1` is no object.
      const stored = ts.isBinaryExpression(node) && skipWrappers(node.left) === target;
      if (stored ? !isOwnValue(program, node.right) : !isUpdate(node)) return false;
    }
    if (isTable(node)) return keepsTable(program, node as ts.Identifier, functionOf(table));
    return !ts.forEachChild(node, (child) => !visit(child));
  };
  return visit(scope);
}

/**
 * Does the use of `table`, a name for it or a call that returned it, give nothing
 * else a way to it, and store only what is its own function's? The methods are
 * listed, so one that isn't (`splice`, `valueOf`, a later addition to the
 * language) gives the answer no.
 */
function keepsTable(
  program: ts.Program,
  table: ts.Expression,
  owner: ts.Node | undefined
): boolean {
  const use = outermost(table);
  const { parent } = use;
  if (ts.isReturnStatement(parent)) return functionOf(parent) === owner;
  // The value of `d.sort();` goes nowhere.
  if (ts.isCallExpression(table) && ts.isExpressionStatement(parent)) return true;
  if (!isAccess(parent) || parent.expression !== use) return false;
  const call = outermost(parent).parent;
  if (ts.isTaggedTemplateExpression(call)) return false;
  if (!ts.isCallExpression(call) || skipWrappers(call.expression) !== parent) {
    // What is written to `d[i]` is looked at where it is written; not so for `d.sort()[i]`.
    return (
      ts.isIdentifier(table) ||
      (ts.isPropertyAccessExpression(parent) && parent.name.text === "length")
    );
  }
  if (!ts.isPropertyAccessExpression(parent)) return false;
  const name = parent.name.text;
  if (STORES.includes(name) && !call.arguments.every((a) => isOwnValue(program, a))) return false;
  if (RETURNS_TABLE.includes(name)) return keepsTable(program, call, owner);
  if (Object.hasOwn(PASSES_TABLE, name)) {
    const [callback] = call.arguments;
    return callback !== undefined && takesFewer(program, callback, PASSES_TABLE[name]);
  }
  return STORES.includes(name) || ONLY_READS.includes(name);
}

/** Can a call of `callback` not read the argument at `index`? */
export function takesFewer(program: ts.Program, callback: ts.Expression, index: number): boolean {
  let fn: ts.Node = skipWrappers(callback);
  if (ts.isIdentifier(fn)) {
    const [declaration, ...others] = declarationsOf(program, fn, true);
    if (!declaration || others.length > 0) return isPrimitiveMaker(program, fn);
    const isConst = ts.isVariableDeclaration(declaration) && isConstVariable(declaration);
    fn = isConst && declaration.initializer ? skipWrappers(declaration.initializer) : declaration;
  }
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn) && !ts.isFunctionDeclaration(fn)) {
    return false;
  }
  const parameters = fn.parameters.filter((p) => !isThisParameter(p));
  if (!fn.body || parameters.length > index || parameters.some((p) => p.dotDotDotToken)) {
    return false;
  }
  if (ts.isArrowFunction(fn)) return true;
  const source = fn.getSourceFile();
  if (source !== callback.getSourceFile()) {
    // An edit of that body changes the answer, and no type.
    if (!canUseCrossFileFacts(program)) return false;
    recordCrossFileRead(program, source, "used");
  }
  return !mentionsArguments(fn);
}

/** `Boolean`, `Number` and `String`, which keep nothing they are given. */
function isPrimitiveMaker(program: ts.Program, name: ts.Identifier): boolean {
  return (
    ["Boolean", "Number", "String"].includes(name.text) &&
    declarationsOf(program, name).every((d) =>
      program.isSourceFileDefaultLibrary(d.getSourceFile())
    )
  );
}

function isThisParameter(parameter: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(parameter.name) && parameter.name.text === "this";
}

function mentionsArguments(node: ts.Node): boolean {
  if (ts.isIdentifier(node) && node.text === "arguments") return true;
  return ts.forEachChild(node, mentionsArguments) ?? false;
}

/** `node` with the parentheses, `!` and type assertions around it. */
export function outermost(node: ts.Expression): ts.Expression {
  while (ts.isExpression(node.parent) && skipWrappers(node.parent) !== node.parent) {
    node = node.parent;
  }
  return node;
}

function functionOf(node: ts.Node): ts.Node | undefined {
  let n = node.parent;
  while (n && !ts.isFunctionLike(n)) n = n.parent;
  return n;
}

function isUpdate(node: ts.Node): boolean {
  return ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node);
}

/** Does the new object that `initializer` makes hold only new objects and primitives? */
function startsWithItsOwn(program: ts.Program, initializer: ts.Expression): boolean {
  const node = skipWrappers(initializer);
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.every((element) => isOwnValue(program, element));
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(
      (property) => ts.isPropertyAssignment(property) && isOwnValue(program, property.initializer)
    );
  }
  if (ts.isCallExpression(node) && isStructuredClone(program, node.expression)) return true;
  const call = libCall(program, node);
  if (!call) return false;
  const { owner, name, receiver, args } = call;
  // `new Array(n)`; not `new Array(a, b)`.
  if (owner === "ArrayConstructor" && name === undefined) {
    return args.every((a) => isOwnValue(program, a));
  }
  if (owner === "ObjectConstructor" && name === "create") return true;
  if (receiver && owner === "Array" && name === "fill") {
    return startsWithItsOwn(program, receiver) && isOwnValue(program, args[0]);
  }
  // `Array.from({ length: n }, () => [])`, `xs.map(() => [])`
  const isFrom = owner === "ArrayConstructor" && name === "from";
  const isMap = (owner === "Array" || owner === "ReadonlyArray") && name === "map";
  const make = isFrom ? args[1] : isMap ? args[0] : undefined;
  return (
    make !== undefined &&
    ts.isArrowFunction(make) &&
    !ts.isBlock(make.body) &&
    isOwnValue(program, make.body)
  );
}

/** Is `value` a primitive, or an object created right here? */
function isOwnValue(program: ts.Program, value: ts.Expression): boolean {
  if (createsObject(program, value)) return true;
  return !isSyntheticNode(value) && isPrimitive(program.getTypeChecker().getTypeAtLocation(value));
}

export function isPrimitive(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every(isPrimitive);
  // A branded primitive: `string & { __brand: "Id" }`.
  if (type.isIntersection()) return type.types.some(isPrimitive);
  const { TypeFlags } = ts;
  const primitive =
    TypeFlags.NumberLike |
    TypeFlags.StringLike |
    TypeFlags.BigIntLike |
    TypeFlags.BooleanLike |
    TypeFlags.Undefined |
    TypeFlags.Null;
  return (type.flags & primitive) !== 0;
}

function isArray(program: ts.Program, type: ts.Type): boolean {
  const checker = program.getTypeChecker();
  return checker.isArrayType(type) || checker.isTupleType(type);
}
