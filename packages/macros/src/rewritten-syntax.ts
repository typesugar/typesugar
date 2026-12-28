/**
 * What in a function or method body the transformer rewrites where the body is
 * written, for the features that copy a body's source (inlining an instance's
 * method, specializing a function, `forward()` advice).
 *
 * The copy is never visited. So a `requires:` block in it checked nothing, a
 * macro call threw, `k.twice()` was "not a function", and `p === q` compared
 * references. A body with any of these is called instead, which is always
 * correct.
 *
 * Each question is put to the function the rewrite itself decides by, for the
 * file the body is written in: extension methods to extension-imports.ts,
 * operators to operator-chain-types.ts, `@opaque` members to core's
 * index of type rewrites. All read declarations, so transform order doesn't
 * matter (CLAUDE.md, "Resolving things a macro just generated").
 */

import * as ts from "typescript";
import {
  getTypeRewritesWithin,
  globalRegistry,
  isDeriveName,
  isInOptedOutScope,
  isJSDocTagAtLineStart,
  isSyntheticNode,
  rewrittenArgumentCount,
  tagParts,
  type MacroContext,
  linkedType,
} from "@typesugar/core";
import {
  findImportedExtensionMatches,
  findLocalExtensionMatches,
  entriesNamed,
} from "./extension-imports.js";
import { unfilledImplicitCallee } from "./implicit-params.js";
import type { InliningCheckerFailure } from "./instance-extraction.js";
import { askingContext } from "./instance-resolver.js";
import {
  operatorRewriteKind,
  operatorRewriteResult,
  type OperatorChainHooks,
} from "./operator-chain-types.js";
import { isMadeWithSugar } from "./sugared-types.js";
import { activatedMethodTypeclasses, operatorActivation } from "./syntax-activation.js";
import { getMethodCandidates } from "./typeclass-index.js";

/** What {@link rewrittenSyntax} asks about a body: the checker, and the program its types are from. */
export interface RewriteCheckHost extends Pick<MacroContext, "typeChecker" | "program"> {
  /**
   * Is this callee one of the macros the file it is in imports (`name` as
   * written)? Absent: an imported callee named like a macro counts as one.
   */
  isMacro?: (callee: ts.Identifier | ts.PropertyAccessExpression, name: string) => boolean;
  /**
   * The copy gets its dictionaries filled in, so an operator that calls one
   * (`a + b` with `S: Semigroup<A>` in scope) is not left as written.
   */
  fillsDictionaries?: boolean;
}

/**
 * Why a copy of `body` would not do what the body does, as the clause of a
 * message, or undefined when it would: "it uses the block 'requires:', which
 * typesugar rewrites only in the function itself".
 */
export function rewrittenSyntax(
  host: RewriteCheckHost,
  body: ts.Node,
  onCheckerFailure?: InliningCheckerFailure
): string | undefined {
  let found: string | undefined;
  const visit = (n: ts.Node): void => {
    // TypeScript counts the `mk(x)` of `extends mk(x)` as a type node too.
    if (found || (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n))) return;
    try {
      const tag = n === body ? undefined : macroTag(n);
      const what = tag ? `the tag '@${tag.tagName.text}'` : rewrittenNode(host, n);
      found = what && `it uses ${what}, which typesugar rewrites only in the function itself`;
      const undeclared = found ? undefined : undeclaredCallee(host, n);
      if (undeclared) found = `it uses '${undeclared}', which nothing declares`;
      const isCall = ts.isCallExpression(n) || ts.isNewExpression(n);
      if (!found && isCall && !isSyntheticNode(n)) {
        const callee = unfilledImplicitCallee(host, n);
        found =
          callee &&
          `its body calls ${callee} without its = implicit() argument, which the ` +
            `specialized copy could not pass on`;
      }
    } catch (error) {
      onCheckerFailure?.(n, error);
      found = `the type checker failed on a part of it`; // can't tell: call it
    }
    if (!found) ts.forEachChild(n, visit);
  };
  visit(body);
  return found;
}

/** What a call or a tagged template may name a macro with. */
function calleesOf(node: ts.CallExpression | ts.TaggedTemplateExpression): Set<ts.Expression> {
  if (ts.isCallExpression(node)) return new Set([node.expression]);
  // gql.billing`...` is a use of the macro `gql` (`memberTags`).
  const base = tagParts(node.tag)?.base;
  return new Set(base ? [node.tag, base] : [node.tag]);
}

/**
 * The name `node` calls, or tags a template with, when nothing declares it (an
 * import left out). That is an error where the body is written: a copy would
 * repeat it at each call, or not, by which macros other files had loaded.
 */
function undeclaredCallee(host: RewriteCheckHost, node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node) && !ts.isTaggedTemplateExpression(node)) return undefined;
  for (const c of calleesOf(node)) {
    if (!ts.isIdentifier(c) || isSyntheticNode(c)) continue;
    if (!host.typeChecker.getSymbolAtLocation(c)) return c.text;
  }
  return undefined;
}

/** What the transformer rewrites at `node` itself (not inside it), as text for a message. */
function rewrittenNode(host: RewriteCheckHost, node: ts.Node): string | undefined {
  // A loop's label is JavaScript's own: no label macro takes a loop.
  if (ts.isLabeledStatement(node)) {
    return ts.isIterationStatement(node.statement, true)
      ? undefined
      : `the block '${node.label.text}:'`;
  }
  if (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)) {
    for (const c of calleesOf(node)) {
      if ((ts.isIdentifier(c) || ts.isPropertyAccessExpression(c)) && isMacro(host, c))
        return `the macro '${ts.isIdentifier(c) ? c.text : c.getText()}'`;
    }
  }
  if (ts.isDecorator(node)) {
    return isSyntheticNode(node) ? "a decorator" : `the decorator '${node.getText()}'`;
  }
  // The rest asks for types: a synthetic node is outside the checker's
  // contract (CLAUDE.md).
  if (isSyntheticNode(node) || !node.parent) return undefined;
  if (ts.isPropertyAccessExpression(node)) {
    return isSuppliedMember(host, node) ? `'.${node.name.text}'` : undefined;
  }
  if (host.program && (ts.isBinaryExpression(node) || ts.isPrefixUnaryExpression(node))) {
    const instance = operatorInstance(host.program, node);
    if (!instance || (instance === "dictionary" && host.fillsDictionaries)) return undefined;
    const operator = ts.isBinaryExpression(node) ? node.operatorToken.kind : node.operator;
    return `the operator '${ts.tokenToString(operator)}'`;
  }
  return undefined;
}

/**
 * A JSDoc tag on the declaration `node` that may run a macro. By the tag's name
 * alone, whatever the file imports: where it runs none, the body is called and
 * not copied, which is as correct. Not a tag on a member, which most macros
 * leave as documentation, and not one that runs nothing anywhere.
 */
function macroTag(node: ts.Node): ts.JSDocTag | undefined {
  if (!ts.isDeclarationStatement(node) && !ts.isVariableStatement(node)) return undefined;
  const [comment] = ((node as { jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? []).slice(-1);
  return comment?.tags?.find(
    (tag) =>
      (isDeriveName(tag.tagName.text) ||
        globalRegistry
          .getCandidates(tag.tagName.text, "attribute")
          .some((m) => m.kind === "attribute" && m.form !== "decorator" && m.form !== "retired")) &&
      isJSDocTagAtLineStart(tag)
  );
}

/** What an operator is rewritten to call, in the file it is written in, if anything. Throws when it can't tell. */
export function operatorInstance(
  program: ts.Program,
  node: ts.BinaryExpression | ts.PrefixUnaryExpression
): "dictionary" | "instance" | undefined {
  return operatorRewriteKind(...asRewritten(program, node));
}

/** The type of `node` once it is rewritten; true for a type that isn't the instance's. Throws when it can't tell. */
export function operatorResult(
  program: ts.Program,
  node: ts.BinaryExpression
): ts.Type | true | undefined {
  return operatorRewriteResult(...asRewritten(program, node));
}

/** What the rewrite of an operator asks with, in the file that `node` is written in. */
function asRewritten<N extends ts.Node>(program: ts.Program, node: N) {
  const sourceFile = node.getSourceFile();
  const { activated, tracker } = operatorActivation(program, sourceFile);
  const hooks: OperatorChainHooks = {
    optedOut: (at) =>
      isInOptedOutScope(sourceFile, at, tracker, "operators") ||
      isInOptedOutScope(sourceFile, at, tracker, "extensions"),
    warn: failed,
  };
  return [askingContext(program, sourceFile), node, activated, hooks] as const;
}

/** For a lookup that would warn and go on: it can't tell, so the body is called. */
function failed(_node: ts.Node, message: string): never {
  throw new Error(message);
}

/**
 * Is `callee` a macro: a name (or a namespace's member) that the file imports,
 * under its own name or another, from a macro's package, or a member of such an
 * export (`config.when`)? Without `host.isMacro`, by the names of the registered
 * expression and tagged-template macros: an imported name, one that the project
 * doesn't declare, or any member called what such a member is. A false positive
 * only costs an inlining.
 */
function isMacro(
  host: RewriteCheckHost,
  callee: ts.Identifier | ts.PropertyAccessExpression
): boolean {
  const name = ts.isIdentifier(callee) ? callee : callee.name;
  // A synthetic callee is outside the checker's contract (CLAUDE.md): by name.
  if (isSyntheticNode(callee)) return ts.isIdentifier(callee) && isMacroName(name.text);
  const checker = host.typeChecker;
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol && ts.isIdentifier(callee)) return false; // `undeclaredCallee`
  if (host.isMacro) return host.isMacro(callee, name.text);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    const seen = new Set<ts.Symbol>();
    for (let s: ts.Symbol | undefined = symbol; s && !seen.has(s); ) {
      if (isMacroName(s.name)) return true;
      seen.add(s);
      s = s.flags & ts.SymbolFlags.Alias ? checker.getImmediateAliasedSymbol(s) : undefined;
    }
    return false;
  }
  if (ts.isPropertyAccessExpression(callee) && !isNamespace(checker, callee.expression)) {
    return globalRegistry.getAll().some((macro) => macro.name.endsWith(`.${name.text}`));
  }
  if (!isMacroName(name.text)) return false; // Before the declarations: to read them parses their files.
  return (symbol?.getDeclarations() ?? []).every((d) => d.getSourceFile().isDeclarationFile);
}

/** Is `expression` a namespace import (`import * as T from "typesugar"`)? */
function isNamespace(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  const symbol = ts.isIdentifier(expression) && checker.getSymbolAtLocation(expression);
  return (
    !!symbol &&
    (symbol.flags & ts.SymbolFlags.Alias) !== 0 &&
    (checker.getAliasedSymbol(symbol).flags & ts.SymbolFlags.ValueModule) !== 0
  );
}

function isMacroName(name: string): boolean {
  return (
    globalRegistry.getCandidates(name, "expression").length > 0 ||
    globalRegistry.getCandidates(name, "tagged-template").length > 0
  );
}

/**
 * Is the member `access` names one the transformer supplies, by the receiver's
 * type at the read? A method or accessor of an `@opaque` type; an
 * extension method, also one that replaces a member the type has (a `declare
 * global` stub, `Range`'s own `step`); or a method the type doesn't have (a
 * typeclass method written as one). Another library's `declare global` member
 * is its own.
 */
function isSuppliedMember(host: RewriteCheckHost, access: ts.PropertyAccessExpression): boolean {
  const { typeChecker: checker, program } = host;
  const name = access.name.text;
  const sourceFile = access.getSourceFile();
  const type = linkedType(checker, access, checker.getTypeAtLocation(access.expression));
  const receiver = checker.getNonNullableType(type);
  if (receiver.flags & ts.TypeFlags.Never) return false;
  // What a supplied member returned (`const d = (3).plus(1); d.plus(n)`), or a part of it: the
  // transformer finds out its type and rewrites the member (`sugaredType`).
  if (receiver.flags & ts.TypeFlags.Any) {
    return isMadeWithSugar(checker, access.expression, (call) =>
      isSuppliedMember(host, call.expression)
    );
  }
  const isCalled = ts.isCallExpression(access.parent) && access.parent.expression === access;

  for (const entry of program ? getTypeRewritesWithin(program, receiver) : []) {
    // Members of a transparent type are left as written in its own file.
    if (entry.transparent && entry.declarationFile === sourceFile.fileName) continue;
    if ((isCalled ? entry.methods : entry.accessors)?.has(name)) return true;
  }
  if (!isCalled) return false;

  const call = access.parent as ts.CallExpression;
  const env = { checker, program, sourceFile, warn: failed };
  const count = rewrittenArgumentCount(call);
  if (findLocalExtensionMatches(env, call, name, type, count).length > 0) return true;
  const own = ts.isIdentifier(access.expression) ? access.expression.text : undefined;
  if (
    findImportedExtensionMatches(env, name, type, count).some(
      // `R.sort(xs)` through `import * as R` is a call, not `sort(R, xs)`.
      ({ ext }) => own === undefined || ext.qualifier !== own
    )
  ) {
    return true;
  }

  if (checker.getPropertyOfType(checker.getApparentType(receiver), name)) return false;
  if (entriesNamed(checker, receiver, name).length > 0) {
    // `row.save()` on a `Record<string, any>` calls an entry, unless a typeclass
    // whose method syntax the file activates has a method of that name.
    const activated = program && activatedMethodTypeclasses(program, sourceFile);
    return !!activated && getMethodCandidates(program, activated, name).length > 0;
  }
  return !checker.getSymbolAtLocation(access.name);
}
