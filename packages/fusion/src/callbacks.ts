/**
 * What the macros that compile a chain of callbacks into a loop (`fused()`
 * and a library's `pipe`) need to know about a callback, and the types they
 * write when they move one out of the call that typed it. Build time only.
 *
 * `macro` is the name the warnings start with, such as `fused()`.
 */

import * as ts from "typescript";
import {
  isSyntheticNode,
  portableTypeNode,
  PORTABLE_NODE_BUILDER_FLAGS,
  symbolOfPrintedName,
  typeToPortableTypeNode,
} from "@typesugar/core";
import type { MacroContext } from "@typesugar/core";

export type FunctionLiteral = ts.ArrowFunction | ts.FunctionExpression;

/** `e` without the parentheses around it. */
export function skipParens(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

/** The function literal `e` is, parentheses aside. */
export function functionLiteral(e: ts.Expression): FunctionLiteral | undefined {
  const inner = skipParens(e);
  return ts.isArrowFunction(inner) || ts.isFunctionExpression(inner) ? inner : undefined;
}

export function isThisParameter(p: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(p.name) && p.name.text === "this";
}

/** `(() => { statements })()` */
export function callArrow(statements: readonly ts.Statement[]): ts.Expression {
  const f = ts.factory;
  const arrow = f.createArrowFunction(
    undefined,
    undefined,
    [],
    undefined,
    f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    f.createBlock(statements, true)
  );
  return f.createCallExpression(f.createParenthesizedExpression(arrow), undefined, []);
}

/** `const id: type = init;`, or `let` */
export function declareVariable(
  id: ts.Identifier,
  init: ts.Expression,
  flags: ts.NodeFlags.Const | ts.NodeFlags.Let,
  type?: ts.TypeNode
): ts.Statement {
  const f = ts.factory;
  return f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList([f.createVariableDeclaration(id, undefined, type, init)], flags)
  );
}

/**
 * An `await` / `yield` in `node` that isn't nested in a function of its own,
 * so moving `node` into an arrow would capture it.
 */
export function findSuspension(node: ts.Node): ts.AwaitExpression | ts.YieldExpression | undefined {
  let found: ts.AwaitExpression | ts.YieldExpression | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isAwaitExpression(n) || ts.isYieldExpression(n)) {
      found = n;
      return;
    }
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** Does `fn`'s own body (not nested functions) read `arguments`? */
export function readsArguments(fn: ts.SignatureDeclaration): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(n) && n.text === "arguments") {
      found = true;
      return;
    }
    // An arrow shares its parent's `arguments`; other functions have their own.
    if (n !== fn && ts.isFunctionLike(n) && !ts.isArrowFunction(n)) return;
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(fn, visit);
  return found;
}

/**
 * The function a callback expression is, when that can be read statically: a
 * function literal, or an identifier whose one declaration is a `const`
 * holding a function literal or a function declaration nothing assigns to.
 * With `imported`, an identifier imported from another source file counts too.
 */
export function functionOf(
  macro: string,
  ctx: MacroContext,
  e: ts.Expression,
  { imported = false }: { imported?: boolean } = {}
): FunctionLiteral | ts.FunctionDeclaration | undefined {
  const inner = skipParens(e);
  const literal = functionLiteral(inner);
  if (literal) return literal;
  if (!ts.isIdentifier(inner) || isSyntheticNode(inner)) return undefined;
  try {
    let symbol = ctx.typeChecker.getSymbolAtLocation(inner);
    if (imported && symbol && symbol.flags & ts.SymbolFlags.Alias) {
      symbol = ctx.typeChecker.getAliasedSymbol(symbol);
    }
    const decls = symbol?.getDeclarations();
    if (!symbol || decls?.length !== 1) return undefined;
    const decl = decls[0];
    if (ts.isFunctionDeclaration(decl)) {
      return decl.body && !isAssigned(ctx.typeChecker, symbol, decl.getSourceFile())
        ? decl
        : undefined;
    }
    if (
      ts.isVariableDeclaration(decl) &&
      ts.isIdentifier(decl.name) &&
      decl.initializer &&
      ts.isVariableDeclarationList(decl.parent) &&
      decl.parent.flags & ts.NodeFlags.Const
    ) {
      return functionLiteral(decl.initializer);
    }
    return undefined;
  } catch (err) {
    ctx.reportWarning(
      inner,
      `${macro}: could not read this callback's declaration (${String(err)}); ` +
        `it is treated as a function that may read any argument`
    );
    return undefined;
  }
}

/** Is `symbol` assigned to anywhere in `file`, the file that declares it? */
function isAssigned(checker: ts.TypeChecker, symbol: ts.Symbol, file: ts.SourceFile): boolean {
  let found = false;
  /** Look for `symbol` among the names an assignment to `target` writes. */
  const checkTarget = (target: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(target)) {
      found = checker.getSymbolAtLocation(target) === symbol;
    } else if (ts.isShorthandPropertyAssignment(target)) {
      found = checker.getShorthandAssignmentValueSymbol(target) === symbol;
    } else if (ts.isPropertyAssignment(target)) {
      checkTarget(target.initializer);
    } else if (ts.isObjectLiteralExpression(target)) {
      target.properties.forEach(checkTarget);
    } else if (ts.isArrayLiteralExpression(target)) {
      target.elements.forEach(checkTarget);
    } else if (ts.isSpreadElement(target) || ts.isSpreadAssignment(target)) {
      checkTarget(target.expression);
    } else if (ts.isBinaryExpression(target)) {
      // A default inside a pattern: `[f = g] = xs`.
      checkTarget(target.left);
    } else if (
      ts.isParenthesizedExpression(target) ||
      ts.isAsExpression(target) ||
      ts.isTypeAssertionExpression(target) ||
      ts.isSatisfiesExpression(target) ||
      ts.isNonNullExpression(target)
    ) {
      checkTarget(target.expression);
    }
  };
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      checkTarget(n.left);
    } else if (
      (ts.isForOfStatement(n) || ts.isForInStatement(n)) &&
      !ts.isVariableDeclarationList(n.initializer)
    ) {
      checkTarget(n.initializer);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return found;
}

/**
 * A callback's contextual signature in the source, as a function type node
 * this file can name, with its first `n` parameters (a `this` parameter
 * kept); undefined when it can't be written.
 */
export type SignatureNode = (n: number) => ts.FunctionTypeNode | undefined;

/**
 * The type `e` has where it is written in the source: the call signature of
 * its contextual type (`map`'s parameter type, instantiated for this call:
 * remeda's `(value: User, index: number, data: readonly [User, ...User[]]) => number`).
 *
 * The compiled code binds the callback to a const outside that call, so the
 * const is declared with this type: the callback's parameters get the types
 * they had (no implicit `any`), and the callback is still checked against
 * the step, return type and any parameter the user annotated included, as
 * the source was. Written by the checker's node builder, as this file can
 * name it (core's `portableTypeNode`); undefined when the contextual type
 * isn't one signature or can't be written, and the caller falls back to
 * `withParameterTypes`.
 */
export function contextualSignature(
  macro: string,
  ctx: MacroContext,
  e: ts.Expression
): SignatureNode | undefined {
  const inner = skipParens(e);
  if (isSyntheticNode(inner)) return undefined;
  const checker = ctx.typeChecker;
  const warn = (err: unknown) =>
    ctx.reportWarning(
      inner,
      `${macro}: could not read this callback's type in the call (${String(err)}); ` +
        `the compiled code declares it without that type`
    );
  let signature: ts.Signature | undefined;
  try {
    const signatures = checker.getContextualType(inner)?.getCallSignatures() ?? [];
    signature = signatures.length === 1 ? signatures[0] : undefined;
  } catch (err) {
    warn(err);
    return undefined;
  }
  if (!signature) return undefined;
  const sig = signature;
  return (n) => {
    let node: ts.SignatureDeclaration | undefined;
    try {
      node = checker.signatureToSignatureDeclaration(
        sig,
        ts.SyntaxKind.FunctionType,
        inner,
        PORTABLE_NODE_BUILDER_FLAGS
      );
    } catch (err) {
      warn(err);
      return undefined;
    }
    if (!node || !ts.isFunctionTypeNode(node)) return undefined;
    const thisParams = node.parameters.filter(isThisParameter);
    const params = node.parameters.filter((p) => !isThisParameter(p));
    const cut =
      n >= params.length
        ? node
        : ts.factory.createFunctionTypeNode(
            node.typeParameters,
            [...thisParams, ...params.slice(0, n)],
            node.type
          );
    const portable = portableTypeNode(ctx.program, checker, ctx.sourceFile, cut);
    return portable && ts.isFunctionTypeNode(portable) ? portable : undefined;
  };
}

/**
 * `e` with every parameter that has no type annotation given the type the
 * checker gave it in the source (`(u) => u.age` → `(u: User) => u.age`), when
 * `e` is a function literal. The compiled code binds the callback to a const
 * outside the call that contextually typed it, where an unannotated
 * parameter would be an implicit `any` (TS7006). The type is the checker's,
 * written as this file can name it (`typeToPortableTypeNode`); a parameter
 * whose type can't be written, or has no contextual type at all (the source
 * already reports it), stays as it is. The literal itself isn't changed: the
 * result is a new function node around the source's own body.
 */
export function withParameterTypes(
  macro: string,
  ctx: MacroContext,
  e: ts.Expression,
  written: ts.TypeNode[]
): ts.Expression {
  const fn = functionLiteral(e);
  if (!fn || isSyntheticNode(fn) || fn.parameters.every((p) => p.type || isThisParameter(p)))
    return e;
  const checker = ctx.typeChecker;
  let contextual: ts.Type | undefined;
  try {
    contextual = checker.getContextualType(fn);
  } catch (err) {
    ctx.reportWarning(
      fn,
      `${macro}: could not read this callback's type in the call (${String(err)}); ` +
        `its parameters are written without types`
    );
    return e;
  }
  if (!contextual) return e;
  const f = ts.factory;
  let changed = false;
  const parameters = fn.parameters.map((p) => {
    if (p.type || isSyntheticNode(p) || isThisParameter(p)) return p;
    let type: ts.TypeNode | undefined;
    try {
      type = typeToPortableTypeNode(
        ctx.program,
        checker,
        ctx.sourceFile,
        checker.getTypeAtLocation(p),
        fn
      );
    } catch (err) {
      ctx.reportWarning(
        p,
        `${macro}: could not read this parameter's type (${String(err)}); it is written without one`
      );
      type = undefined;
    }
    if (!type) return p;
    written.push(type);
    changed = true;
    return f.updateParameterDeclaration(
      p,
      p.modifiers,
      p.dotDotDotToken,
      p.name,
      p.questionToken,
      type,
      p.initializer
    );
  });
  if (!changed) return e;
  return ts.isArrowFunction(fn)
    ? f.updateArrowFunction(
        fn,
        fn.modifiers,
        fn.typeParameters,
        parameters,
        fn.type,
        fn.equalsGreaterThanToken,
        fn.body
      )
    : f.updateFunctionExpression(
        fn,
        fn.modifiers,
        fn.asteriskToken,
        fn.name,
        fn.typeParameters,
        parameters,
        fn.type,
        fn.body
      );
}

/**
 * Does every name `type` uses mean the same declaration where `at` is? Names
 * the node binds itself (its type parameters, `infer` names) and names inside
 * `import()` types (resolved from the module) are skipped.
 *
 * The checker's node builder records the symbol each name was printed for, so
 * the comparison is by declaration: a `Box` from inside a callback isn't
 * mistaken for one outside it. TypeScript has no public accessor for that
 * record; a name without one only has to be in scope.
 */
export function namesResolveAt(
  macro: string,
  ctx: MacroContext,
  type: ts.TypeNode,
  at: ts.Node
): boolean {
  if (isSyntheticNode(at)) return true;
  const bound = new Set<string>();
  const collect = (n: ts.Node): void => {
    if (ts.isTypeParameterDeclaration(n)) bound.add(n.name.text);
    ts.forEachChild(n, collect);
  };
  collect(type);
  const leftmost = (n: ts.EntityName | ts.Expression): ts.Identifier | undefined =>
    ts.isIdentifier(n)
      ? n
      : ts.isQualifiedName(n)
        ? leftmost(n.left)
        : ts.isPropertyAccessExpression(n)
          ? leftmost(n.expression)
          : undefined;
  let ok = true;
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    let id: ts.Identifier | undefined;
    let meaning = ts.SymbolFlags.Type | ts.SymbolFlags.Namespace;
    if (ts.isImportTypeNode(n)) {
      n.typeArguments?.forEach(visit);
      return;
    }
    if (ts.isTypeReferenceNode(n)) id = leftmost(n.typeName);
    else if (ts.isExpressionWithTypeArguments(n)) id = leftmost(n.expression);
    else if (ts.isTypeQueryNode(n)) {
      id = leftmost(n.exprName);
      meaning = ts.SymbolFlags.Value | ts.SymbolFlags.Namespace;
    } else if (ts.isComputedPropertyName(n)) {
      id = leftmost(n.expression);
      meaning = ts.SymbolFlags.Value | ts.SymbolFlags.Namespace;
    }
    if (id && !bound.has(id.text)) {
      try {
        const found = ctx.typeChecker.resolveName(id.text, at, meaning, false);
        const printed = symbolOfPrintedName(id);
        ok = !!found && (!printed || sameDeclaration(ctx.typeChecker, found, printed));
      } catch (err) {
        ctx.reportWarning(
          at,
          `${macro}: could not resolve '${id.text}' here (${String(err)}); it is treated as out of scope`
        );
        ok = false;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(type);
  return ok;
}

function sameDeclaration(checker: ts.TypeChecker, a: ts.Symbol, b: ts.Symbol): boolean {
  const target = (s: ts.Symbol) =>
    s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  const [x, y] = [target(a), target(b)];
  return x === y || !!x.declarations?.some((d) => y.declarations?.includes(d));
}
