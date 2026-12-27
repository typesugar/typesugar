/**
 * Which calls can be asked for their instances ({@link decidingInstances})? Such an instance decides
 * types, also those of what other calls are given: `const n = first(xs); pick([n], 1)`. So a call is
 * asked once, when nothing that its own types rest on is open: another such call, or one that the text
 * for the next program has written in another way.
 *
 * It goes by declarations, from the names in a call to what declares them, and on from there. A
 * declaration with a type rests on what that type names, and one without on its value.
 */

import * as ts from "typescript";
import { forEachDescendant } from "@typesugar/core";
import type { FillableCall } from "@typesugar/macros";

export class OpenCalls {
  /** What rests on no open call. It stays so: in a program, calls only stop being open. */
  private readonly closed = new Set<ts.Node>();

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly isProjectFile: (file: ts.SourceFile) => boolean
  ) {}

  /**
   * Those of `open` that can be asked now. Two can rest on each other: in `each(xs, (x) => pick([x], 1))`
   * the type of `x` is from `each`, and `pick` says what the callback gives. Then the outer one is first.
   */
  ready(open: ReadonlySet<FillableCall>): FillableCall[] {
    const found = new Map([...open].map((call) => [call, this.under(call, open)]));
    return [...open].filter((call) =>
      [...found.get(call)!].every((other) => found.get(other)!.has(call) && !isIn(call, other))
    );
  }

  /** The other calls of `open` that `call` rests on, also through others. */
  private under(call: FillableCall, open: ReadonlySet<FillableCall>): Set<FillableCall> {
    const found = new Set<FillableCall>();
    const parts = new Set<ts.Node>(this.partsOf(call));
    let isUnderItself = false;
    const reach = (node: ts.Node): void => {
      const other = node as FillableCall;
      if (!open.has(other) || found.has(other)) return;
      if (other === call) return void (isUnderItself = true);
      found.add(other);
      this.partsOf(other).forEach((part) => parts.add(part));
    };
    // A set also gives what is added while it is gone through.
    for (const part of parts) {
      if (this.closed.has(part)) continue;
      const nodes = [part];
      for (let node = nodes.pop(); node; node = nodes.pop()) {
        reach(node);
        if (!ts.isIdentifier(node)) nodes.push(...typedParts(node));
        else if (!isNameOfDeclaration(node)) {
          for (const { nodes: from, call: given } of this.sourcesOf(node)) {
            from.forEach((source) => parts.add(source));
            if (given) reach(given);
          }
        }
      }
    }
    if (found.size === 0 && !isUnderItself) parts.forEach((part) => this.closed.add(part));
    return found;
  }

  /** What the types of a call rest on: its function, what it is given, and the type of its place. */
  private partsOf(call: FillableCall): ts.Node[] {
    const { expression, typeArguments = [], arguments: args = [] } = call;
    // In `x = first(xs)` for a `let x;`, the call says the type of `x`.
    const place = placeOf(call).nodes.filter(
      (node) => !ts.isIdentifier(node) || !this.declarationsOf(node).some(isWithoutValue)
    );
    return [expression, ...typeArguments, ...args, ...place];
  }

  /** What says the type of `name`. */
  private sourcesOf(name: ts.Identifier): Sources[] {
    return this.declarationsOf(name).map(sourcesOf);
  }

  /** Those in the files of the project. */
  private declarationsOf(name: ts.Identifier): readonly ts.Declaration[] {
    const { checker } = this;
    let symbol = ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return (symbol?.declarations ?? []).filter((d) => this.isProjectFile(d.getSourceFile()));
  }
}

/** What a type is from. */
interface Sources {
  readonly nodes: readonly ts.Node[];
  /** The call whose function says it. */
  readonly call?: FillableCall;
}

const isIn = (node: ts.Node, other: ts.Node): boolean =>
  node.getSourceFile() === other.getSourceFile() && other.pos <= node.pos && node.end <= other.end;

/** What gives `node` a type from outside: a declared type, or the function of a call that it goes to. */
function placeOf(node: ts.Node): Sources {
  let from = node;
  for (let at = node.parent; at && !ts.isSourceFile(at); from = at, at = at.parent) {
    if (ts.isCallExpression(at) || ts.isNewExpression(at)) {
      return at.expression === from ? { nodes: [] } : { nodes: [at.expression], call: at };
    }
    if (ts.isBinaryExpression(at) && isAssignment(at)) return { nodes: [at.left] };
    if (hasType(at)) return { nodes: at.type ? [at.type] : [] };
    if (ts.isStatement(at) && !ts.isReturnStatement(at) && !ts.isBlock(at)) break;
  }
  return { nodes: [] };
}

const isAssignment = ({ operatorToken }: ts.BinaryExpression): boolean =>
  operatorToken.kind === ts.SyntaxKind.EqualsToken;

type Typed =
  | ts.VariableDeclaration
  | ts.ParameterDeclaration
  | ts.PropertyDeclaration
  | ts.AsExpression
  | ts.SatisfiesExpression
  | ts.SignatureDeclaration;

/** Is `node` something that can say the type of the value in it? */
const hasType = (node: ts.Node): node is Typed =>
  ts.isVariableDeclaration(node) ||
  ts.isParameter(node) ||
  ts.isPropertyDeclaration(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isFunctionLike(node);

/** What says the type of what `decl` declares. */
function sourcesOf(decl: ts.Declaration): Sources {
  // `import * as lib`: the names after it say more.
  if (ts.isSourceFile(decl) || ts.isModuleDeclaration(decl)) return { nodes: [] };
  let at: ts.Node = decl;
  while (ts.isBindingElement(at)) at = at.parent.parent;
  if (ts.isParameter(at) && !at.type) return sourcesOfParameter(at);
  if (ts.isVariableDeclaration(at) && ts.isForOfStatement(at.parent.parent)) {
    return { nodes: [at.parent.parent.expression] };
  }
  if (isWithoutValue(at)) return { nodes: valuesOf(at) };
  // JavaScript's `this.x = 1`.
  const isInAssignment = ts.isPropertyAccessExpression(at) && ts.isBinaryExpression(at.parent);
  return { nodes: [isInAssignment ? at.parent : at] };
}

/** Is `node` a `let x;`, `let x = null` or `const xs = []`? Its type is from what it is given later. */
function isWithoutValue(node: ts.Node): node is ts.VariableDeclaration {
  if (!ts.isVariableDeclaration(node) || node.type) return false;
  const { initializer: value } = node;
  if (!value || value.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isArrayLiteralExpression(value)) return value.elements.length === 0;
  return ts.isIdentifier(value) && value.text === "undefined";
}

/** What the variable of `decl` is given: `x = first(xs)`, `xs.push(y)`. */
function valuesOf({ name, parent }: ts.VariableDeclaration): ts.Node[] {
  const isIt = (node: ts.Node): boolean =>
    ts.isIdentifier(name) && ts.isIdentifier(node) && node.text === name.text;
  const values: ts.Node[] = [];
  forEachDescendant(parent.parent.parent, (node) => {
    if (ts.isBinaryExpression(node) && isAssignment(node)) {
      const { left, right } = node;
      if (isIt(ts.isElementAccessExpression(left) ? left.expression : left)) values.push(right);
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      if (isIt(node.expression.expression)) values.push(...node.arguments);
    }
  });
  return values;
}

/** For the `x` of `each(xs, (x) => …)`, what else `each` is given. */
function sourcesOfParameter(parameter: ts.ParameterDeclaration): Sources {
  const { nodes, call } = placeOf(parameter.parent);
  const others = call?.arguments?.filter((arg) => !isIn(parameter, arg) && !isFunction(arg)) ?? [];
  return { nodes: [parameter, ...nodes, ...others], call };
}

const isFunction = (node: ts.Node): boolean =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node);

/** The parts of `node` that say its type: of one with a type only that. */
function typedParts(node: ts.Node): ts.Node[] {
  if (ts.isFunctionLike(node)) {
    const { typeParameters = [], parameters, type } = node;
    const body = "body" in node && !type ? node.body : undefined;
    return [...typeParameters, ...parameters, ...(type ? [type] : []), ...resultsOf(body)];
  }
  const isOfValue =
    ts.isSatisfiesExpression(node) ||
    (ts.isAsExpression(node) && ts.isConstTypeReference(node.type));
  if (hasType(node) && node.type && !isOfValue) return [node.type];
  const parts: ts.Node[] = [];
  ts.forEachChild(node, (child) => void parts.push(child));
  return parts;
}

/** What a function with this body returns or yields. */
function resultsOf(body: ts.Node | undefined): ts.Node[] {
  if (!body || !ts.isBlock(body)) return body ? [body] : [];
  const results: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if ((ts.isReturnStatement(node) || ts.isYieldExpression(node)) && node.expression) {
      results.push(node.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return results;
}

function isNameOfDeclaration(name: ts.Identifier): boolean {
  const { parent } = name;
  if (ts.isPropertyAccessExpression(parent) || ts.isShorthandPropertyAssignment(parent))
    return false;
  return (parent as ts.NamedDeclaration).name === name;
}
