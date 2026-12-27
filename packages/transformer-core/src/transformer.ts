/**
 * @typesugar/transformer-core - MacroTransformer class
 *
 * This is the core macro expansion class extracted from @typesugar/transformer
 * for browser compatibility. It has ZERO Node.js dependencies.
 *
 * Implementation is split across focused modules:
 *   - transformer-utils.ts: pure utility functions
 *   - import-resolution.ts: import tracking, cleanup, and macro resolution
 *   - specialization.ts: auto-specialization and return-type specialization
 *   - macro-helpers.ts: JSDoc macros, decorator parsing/sorting, derives
 *   - rewriting.ts: extension methods, operators, HKT, tagged templates
 */

import * as ts from "typescript";
import { removeRequiredGuard } from "./required-guard.js";

import {
  hasImplicitParams,
  reportHiddenInstance,
  reportUnfillableDefaults,
  transformImplicitsCall,
  type FillableCall,
  functionCallTarget,
  buildImplicitScopeFromDecl,
  SpecializationCache,
  type ImplicitScope,
  isExtendFallbackCall,
  isImportExtensionInScopeAt,
} from "@typesugar/macros";

import {
  createCodePrinter,
  eraseTo,
  undoAfter,
  checkedAsWrittenWith,
  eraseStatement,
  type LeftOut,
  tagParts,
  decoratorMacro,
  MacroContextImpl,
  globalRegistry,
  type MacroDefinition,
  type StandaloneExtensionInfo,
  ExpressionMacro,
  AttributeMacro,
  globalResolutionScope,
  isDeriveName,
  isInOptedOutScope,
  isMacroOptedOut,
  isProjectSource,
  isSyntheticNode,
  labeledStatementsIn,
  preserveSourceMap,
  ExpansionTracker,
  isRemoveExpression,
  getRemoveComment,
  TS9222,
  resolveModuleInProgram,
  rewrittenArgumentCount,
} from "@typesugar/core";

import {
  detachedContinuation,
  getActivatedLabeledBlock,
  getActivatedTriggerLabel,
  emitLabelSyntaxNotActivatedHint,
  namedLabelImports,
  reportLabelImportProblems,
  unimportedTriggerLabelOffers,
} from "./label-activation.js";

import {
  isDirective,
  createMacroErrorExpression as createMacroErrorExpr,
  createMacroErrorStatement as createMacroErrorStmt,
  updateNodeDecorators,
} from "./transformer-utils.js";
import {
  collapseLabelValues,
  expandLabeledBlock,
  isWrappedLabelValue,
  labelValueReturnedBy,
  startsWithComment,
  unwrapLabelValue,
  reportUnfilledLabelValues,
  valueSlotAt,
  errorCount,
} from "./label-value.js";
import { reportRetiredDirective, reportRetiredImports } from "./retired-names.js";

import {
  recordMacroImport,
  cleanupMacroImports,
  runsReexportingFile,
  removeErasableSyntaxImports,
  removeLabelImports,
  resolveModuleSpecifier,
  findImportModuleForName,
  moduleMatchesMacro,
  fallbackNameLookupWithImports,
  lookupMacroByName,
  resolveSymbolToMacro,
  resolveMacroFromSymbol as resolveMacroFromSymbolFn,
  isNodeInProgram,
  scanImportsForExtension,
  reportInactiveExtensionImportTags,
  commentPlaceholderFor,
} from "./import-resolution.js";

import {
  tryAutoSpecialize as tryAutoSpecializeFn,
  tryReturnTypeDrivenSpecialize as tryReturnTypeDrivenSpecializeFn,
  isAloneAt,
  tryInlineDerivedInstanceCall as tryInlineDerivedInstanceCallFn,
  eliminateDeadDerivedInstances as eliminateDeadDerivedInstancesFn,
  type StatementTemps,
} from "./specialization.js";

import {
  applyMemberTags,
  hasJSDocMacroTags as hasJSDocMacroTagsFn,
  tryExpandJSDocMacros as tryExpandJSDocMacrosFn,
  jsDocSources,
  isJSDocTagAtLineStart,
  parseDecorator,
  type JSDocExpansionOut,
} from "./macro-helpers.js";
import { expandAttributeSources, type AttributeSource } from "./attribute-dispatch.js";
import { reportDecoratorForms } from "./retired-decorators.js";

import {
  tryExpandTaggedTemplate as tryExpandTaggedTemplateFn,
  tryExpandTypeMacro as tryExpandTypeMacroFn,
  tryRewriteExtensionMethod as tryRewriteExtensionMethodFn,
  reportNothingExtends,
  reportUnrewrittenSugaredReceiverCall,
  tryTransformHKTDeclaration as tryTransformHKTDeclarationFn,
  tryRewriteTypeclassOperator as tryRewriteTypeclassOperatorFn,
  tryRewriteTypeclassUnaryOperator as tryRewriteTypeclassUnaryOperatorFn,
  tryRewriteOpaqueMethodCall as tryRewriteOpaqueMethodCallFn,
  reportUnreachableOpaqueMethod,
  tryEraseOpaqueConstructorCall as tryEraseOpaqueConstructorCallFn,
  tryEraseOpaqueConstantRef as tryEraseOpaqueConstantRefFn,
} from "./rewriting.js";
import {
  tryEraseOpaqueAccessor as tryEraseOpaqueAccessorFn,
  finishErasure,
  finishExponent,
} from "./opaque-accessor.js";
import { chainsOf } from "./optional-chain.js";
import { writtenCallsOf } from "./written-calls.js";

import {
  reportWrittenMethod,
  tryResolveTypeclassMethod as tryResolveTypeclassMethodFn,
} from "./method-sugar.js";
import { generatedScopesOf } from "./generated-scope.js";
import { tagMacroOutput } from "./origin-tags.js";

/**
 * A short name for the macro invocation `node`, for messages about errors in
 * its output only (origin-tags.ts): the callee of a call, the tag of a
 * tagged template, the operator of an operator rewrite, else the kind of
 * node. Never used to decide what a node is.
 */
function invocationName(node: ts.Node): string {
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (ts.isIdentifier(callee)) return callee.text;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  }
  if (ts.isTaggedTemplateExpression(node)) {
    const tag = tagParts(node.tag);
    if (tag) return tag.base.text;
  }
  if (ts.isBinaryExpression(node)) return ts.tokenToString(node.operatorToken.kind) ?? "operator";
  if (ts.isPrefixUnaryExpression(node)) return ts.tokenToString(node.operator) ?? "operator";
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isIdentifier(node)) return node.text;
  const decorators = ts.canHaveDecorators(node) ? ts.getDecorators(node) : undefined;
  const first = decorators?.[0]?.expression;
  if (first) {
    const callee = ts.isCallExpression(first) ? first.expression : first;
    if (ts.isIdentifier(callee)) return `@${callee.text}`;
  }
  const tag = ts.getJSDocTags(node)[0];
  if (tag) return `@${tag.tagName.text}`;
  return ts.SyntaxKind[node.kind] ?? "macro";
}

/**
 * Does the output reference a name: some identifier in `output` spelled
 * `name`, other than a property name after a dot (`x.name` never reads the
 * binding). Over-inclusive on purpose — a false "yes" only keeps an import.
 */
function referencedNames(output: readonly ts.Node[]): (name: string) => boolean {
  const names = new Set<string>();
  // An explicit stack: an output file can hold an expression thousands of
  // levels deep. A property access contributes only its object, so a `.name`
  // is skipped by position, never by node identity (one identifier object
  // may sit in both a `.name` and a value position).
  const stack: ts.Node[] = [...output];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (ts.isIdentifier(n)) names.add(n.text);
    else if (ts.isPropertyAccessExpression(n)) stack.push(n.expression);
    else ts.forEachChild(n, (child) => void stack.push(child));
  }
  return (name) => names.has(name);
}

function withoutParentheses(node: ts.Expression | undefined): ts.Expression | undefined {
  return node && ts.isParenthesizedExpression(node) ? withoutParentheses(node.expression) : node;
}

/** Is `e` plain data: a literal, or an array or object literal of them? */
function isData(e: ts.Node): boolean {
  if (ts.isArrayLiteralExpression(e)) return e.elements.every(isData);
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.every((p) => ts.isPropertyAssignment(p) && isData(p.initializer));
  }
  if (ts.isPrefixUnaryExpression(e)) return isData(e.operand);
  if (ts.isNewExpression(e)) {
    // `new Uint8Array([…])`, as macros write the values that have no literal.
    return isSyntheticNode(e.expression) && (e.arguments ?? []).every(isData);
  }
  return (
    ts.isLiteralExpression(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(e) && e.text === "undefined")
  );
}

/**
 * For a macro that computed plain data from plain data (`includeJson("./a.json")`, `typeInfo<T>()`):
 * the check reads the call, whose type is the one the macro declares. The data's own can be
 * narrower, so that reading a member it happens not to have is an error.
 */
function leftOutOfData(expansion: ts.Expression, call: ts.CallExpression): LeftOut | undefined {
  if (!isSyntheticNode(expansion) || !isData(expansion) || !call.arguments.every(isData)) {
    return undefined;
  }
  return { plain: call.arguments };
}

/** Was `call`, whose place in the output has `output`, expanded? If not, an error was reported. */
function isExpanded(call: ts.CallExpression, output: ts.Expression | undefined): boolean {
  const out = withoutParentheses(output);
  return !!out && out !== call && !(ts.isCallExpression(out) && out.expression === call.expression);
}

class MacroTransformer {
  private additionalStatements: ts.Statement[] = [];

  private symbolMacroCache = new Map<string, MacroDefinition | null>();

  private macroImportSpecifiers = new Map<
    ts.ImportDeclaration,
    Set<ts.ImportSpecifier | "namespace" | "default">
  >();

  /** Names the applied JSDoc tags spelled, whose imports the map above cannot see. */
  private appliedTagNames = new Set<string>();

  /** Qualifiers of the object extension calls this file's rewrite emitted (PEP-064). */
  private extensionQualifiersUsed = new Set<string>();

  private importExtensionCache = new Map<
    ts.Type,
    Map<string, StandaloneExtensionInfo | undefined>
  >();

  private implicitScopeStack: ImplicitScope[] = [];

  private specCache = new SpecializationCache();
  /**
   * The statement of a statement list being visited, and the `const`s an
   * inlined operator chain in it binds before it (tryInlineDerivedInstanceCall).
   */
  private statementTemps: StatementTemps | undefined;

  private inlinedInstanceNames = new Set<string>();

  /**
   * Decorators whose attribute macro already threw. They stay on the node
   * (so the error is visible) but are never re-expanded when the node is
   * re-visited -- otherwise the re-visit throws again, unboundedly
   * (deep-review core #13).
   */
  private failedDecorators = new WeakSet<ts.Decorator>();

  /**
   * What the macro of a contract block made of a function or method, so a
   * result that still has the label isn't expanded forever. Not the function
   * it was made from (unless that is the result): the copies a macro makes
   * share the functions in their body, and each needs its own expansion.
   */
  private implicitLabelApplied = new WeakSet<ts.Node>();
  /** Functions, as written, whose labels that aren't imported have been reported. */
  private labelsHinted = new WeakSet<ts.Node>();

  /**
   * Arguments visited ahead of derived-instance inlining (see
   * `withPreVisitedArgs`), consumed once by `visit` so the normal descent
   * does not expand them a second time.
   */
  private preVisitedArgs = new Map<ts.Node, ts.Node>();

  /** Does the type check read a macro's call where the JavaScript has its expansion (`checkAsWritten`)? */
  private keepsMacroCalls = false;

  /** Each expands an expression that isn't in the JavaScript, once (`expandLast`). */
  private readonly leftForLast: (() => ts.Expression)[] = [];

  /** What {@link leftForLast} made. */
  private onlyChecked: ts.Expression[] = [];

  constructor(
    private ctx: MacroContextImpl,
    private verbose: boolean,
    private expansionTracker?: ExpansionTracker
  ) {}

  private printNodeSafe(node: ts.Node): string | undefined {
    try {
      const printer = createCodePrinter({});
      return printer.printNode(ts.EmitHint.Unspecified, node, this.ctx.sourceFile);
    } catch {
      return undefined;
    }
  }

  /**
   * Warn at each import of a marker module whose `@syntax-operators` /
   * `@syntax-methods` tag names no type in that module: it activates nothing,
   * since activation is by the typeclass's declaration (PEP-060 item 13).
   * The scan may have read the program's copy of this file; the warning goes
   * on this file's import of the same module.
   */
  private reportUnresolvedSyntaxMarkers(): void {
    const sf = this.ctx.sourceFile;
    for (const u of globalResolutionScope.getUnresolvedSyntaxMarkers(sf.fileName)) {
      const spec = u.importDeclaration.moduleSpecifier;
      const text = ts.isStringLiteral(spec) ? spec.text : undefined;
      const here =
        u.importDeclaration.getSourceFile() === sf
          ? u.importDeclaration
          : sf.statements.find(
              (st): st is ts.ImportDeclaration =>
                ts.isImportDeclaration(st) &&
                ts.isStringLiteral(st.moduleSpecifier) &&
                st.moduleSpecifier.text === text
            );
      this.ctx.reportWarning(
        here ?? sf,
        u.reason === "unresolved"
          ? `The @${u.tag} ${u.name} tag of '${text}' activates nothing: '${u.name}' is not a ` +
              `type in that module. The module must declare, import or re-export the typeclass ` +
              `(\`export type { ${u.name} } from "..."\`).`
          : `The @${u.tag} ${u.name} tag of '${text}' is on an \`export … from\` statement, ` +
              `which a .d.ts bundler drops comments from: the published marker would activate ` +
              `nothing. Put the tag on an exported declaration ` +
              `(\`export const __syntax_${u.name} = true;\`).`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Implicit scope management
  // ---------------------------------------------------------------------------

  private getCurrentImplicitScope(): ImplicitScope | undefined {
    if (this.implicitScopeStack.length === 0) return undefined;
    // Outermost first, so a lookup from the end finds the innermost parameter.
    return { entries: this.implicitScopeStack.flatMap((scope) => scope.entries) };
  }

  private visitImplicitParamsFunction(node: ts.FunctionLikeDeclaration): ts.Node | ts.Node[] {
    if (this.verbose) {
      const name =
        ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
          ? (node.name as ts.Identifier | undefined)?.text
          : undefined;
      console.log(`[typesugar] Entering function with implicit params: ${name ?? "(anonymous)"}`);
    }

    const scope = buildImplicitScopeFromDecl(node, this.ctx.typeChecker);
    this.implicitScopeStack.push(scope);

    try {
      const transformed = this.tryTransform(node);
      if (transformed !== undefined) {
        tagMacroOutput(transformed, node, invocationName(node));
        return transformed;
      }

      return ts.visitEachChild(node, this.visit.bind(this), this.ctx.transformContext);
    } finally {
      this.implicitScopeStack.pop();
    }
  }

  /** What `ctx.declareOnce` made for `container`, whose statements are `statements`. */
  private onceDeclarations(
    container: ts.Node,
    statements: readonly ts.Statement[]
  ): ts.Statement[] {
    const original = ts.getOriginalNode(container);
    return this.ctx.fileBindingCache.getOnceDeclarations(original, statements, referencedNames);
  }

  /**
   * Does `statement` import values from a file of this project? Not `import "./setup.js"`,
   * which is written first to run first.
   */
  private importsOwnFile(statement: ts.Statement): boolean {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      return false;
    }
    const { importClause, moduleSpecifier } = statement;
    if (!importClause || importClause.isTypeOnly) return false;
    const { program, sourceFile } = this.ctx;
    const file = resolveModuleInProgram(program, moduleSpecifier.text, sourceFile);
    // One that isn't found stays where it is.
    return !file || isProjectSource(program, file);
  }

  /** `added` before `statements`, after the comments of the first: a file's header stays at its start. */
  private withCommentsFirst(
    added: readonly ts.Statement[],
    [first, ...rest]: readonly ts.Statement[]
  ): ts.Statement[] {
    const original = ts.getOriginalNode(first) as ts.Statement;
    const comments = commentPlaceholderFor(this.ctx.factory, original);
    if (!ts.isImportDeclaration(first) || !ts.getSyntheticLeadingComments(comments)?.length) {
      return [...added, first, ...rest];
    }
    const { modifiers, importClause, moduleSpecifier, attributes } = first;
    const bare = this.ctx.factory.createImportDeclaration(
      modifiers,
      importClause,
      moduleSpecifier,
      attributes
    );
    ts.setTextRange(ts.setOriginalNode(bare, first), first);
    ts.setEmitFlags(bare, ts.EmitFlags.NoLeadingComments);
    return [comments, ...added, bare, ...rest];
  }

  /**
   * Place each module-level alias `ctx.referenceModuleBinding` handed out
   * (`const __showNumber_ts0__ = showNumber;`, for a reference emitted where
   * a local shadows `showNumber`) right after the top-level statement that
   * declares the binding, so it is initialized exactly when the binding is.
   * Only aliases the output still references; one whose declaration can't be
   * found in the output is an error at the reference (never a dangling name).
   */
  private insertModuleAliases(
    statements: ts.Statement[],
    isReferenced: (name: string) => boolean
  ): ts.Statement[] {
    const isOnlyChecked = this.namesOnlyChecked(isReferenced);
    const aliases = this.ctx.fileBindingCache.getPendingModuleAliases(
      (name) => isReferenced(name) || isOnlyChecked(name)
    );
    if (aliases.length === 0) return statements;
    const f = this.ctx.factory;
    const after = new Map<number, ts.Statement[]>();
    for (const { alias, symbol, at } of aliases) {
      // The top-level statements declaring the binding, as written.
      const declared = new Set<ts.Node>();
      for (const d of symbol.declarations ?? []) {
        let n: ts.Node = d;
        while (n.parent && !ts.isSourceFile(n.parent)) n = n.parent;
        if (n.parent === this.ctx.sourceFile) declared.add(n);
      }
      let index = -1;
      statements.forEach((s, i) => {
        // The namespace that a derive writes for a type declares the name too.
        const isCompanion = ts.isModuleDeclaration(s) && s.name.text === symbol.name;
        if (isCompanion || declared.has(s) || declared.has(ts.getOriginalNode(s))) index = i;
      });
      if (index < 0) {
        this.ctx.reportError(
          at && !isSyntheticNode(at) ? at : this.ctx.sourceFile,
          `typesugar needs to reference the module-level '${symbol.name}' here, where a ` +
            `local of the same name shadows it, but could not place an alias for it. ` +
            `Rename the local.`
        );
        continue;
      }
      const decl = f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [
            f.createVariableDeclaration(
              alias,
              undefined,
              undefined,
              f.createIdentifier(symbol.name)
            ),
          ],
          ts.NodeFlags.Const
        )
      );
      const list = after.get(index) ?? [];
      list.push(isOnlyChecked(alias) ? eraseStatement(decl) : decl);
      after.set(index, list);
    }
    if (after.size === 0) return statements;
    const out: ts.Statement[] = [];
    statements.forEach((s, i) => {
      out.push(s);
      const extra = after.get(i);
      if (extra) out.push(...extra);
    });
    return out;
  }

  /** The names that only the code of {@link onlyChecked} refers to. */
  private namesOnlyChecked(isReferenced: (name: string) => boolean): (name: string) => boolean {
    if (this.onlyChecked.length === 0) return () => false;
    const isInIt = referencedNames(this.onlyChecked);
    return (name) => isInIt(name) && !isReferenced(name);
  }

  private tryTransformImplicitsCall(node: FillableCall): ts.Expression | undefined {
    const currentScope = this.getCurrentImplicitScope();
    const result = transformImplicitsCall(this.ctx, node, currentScope);
    if (result) {
      if (this.verbose) {
        let funcName = "";
        if (ts.isIdentifier(node.expression)) {
          funcName = node.expression.text;
        } else if (ts.isPropertyAccessExpression(node.expression)) {
          funcName = node.expression.name.text;
        }
        const fromScope = currentScope ? " (with propagation)" : "";
        console.log(`[typesugar] Filling implicit parameters for call: ${funcName}()${fromScope}`);
      }
      // The completed call is auto-specialized exactly as the explicit call
      // `f(x, inst)` would be (same tryAutoSpecializeFn path, same fallbacks).
      // This deliberately supersedes the PEP-056 parity choice in commit
      // 7210ac66, which kept implicit calls as plain dictionary passing
      // (Dean's decision 2026-10-19).
      // A call through `f.call(thisArg, ...)` keeps dictionary passing: the
      // specializer resolves the callee `f.call`, which has no body.
      const autoSpecResult =
        ts.isCallExpression(result) && !functionCallTarget(this.ctx, node)
          ? tryAutoSpecializeFn(this.ctx, this.verbose, this.specCache, result)
          : undefined;
      if (autoSpecResult !== undefined) {
        return preserveSourceMap(this.visitRewrittenCall(autoSpecResult, result), node);
      }
      // Not specializable: use visitEachChild (not visitNode) so the
      // arguments get visited for nested macro expansion, but the call
      // itself is not re-fed through tryTransform (which would fill it in
      // and attempt specialization a second time).
      const visited = ts.visitEachChild(
        result,
        this.visit.bind(this),
        this.ctx.transformContext
      ) as ts.Expression;
      return preserveSourceMap(visited, node);
    }
    return undefined;
  }

  // ---------------------------------------------------------------------------
  // Import tracking — delegates to import-resolution.ts
  // ---------------------------------------------------------------------------

  private recordMacroImport(originalSymbol: ts.Symbol): void {
    recordMacroImport(this.macroImportSpecifiers, originalSymbol);
  }

  // ---------------------------------------------------------------------------
  // Import-scoped macro resolution — delegates to import-resolution.ts
  // ---------------------------------------------------------------------------

  private resolveExtensionFromImports(
    node: ts.CallExpression,
    methodName: string,
    receiverType: ts.Type,
    scopeAt?: ts.Node
  ): StandaloneExtensionInfo | undefined {
    // The file being transformed, not `node.getSourceFile()`: a call that a
    // macro rebuilt with `factory.update*` (extend()'s fallback, a re-visited
    // macro result) keeps its source range but has no parent chain, so
    // getSourceFile() returned undefined and import-scoped extensions were
    // never found for it.
    const sourceFile = this.ctx.sourceFile;

    let methodCache = this.importExtensionCache.get(receiverType);
    if (!methodCache) {
      methodCache = new Map();
      this.importExtensionCache.set(receiverType, methodCache);
    }

    // Keyed by the argument count too: whether an import can take the
    // rewritten call depends on it (remeda case study F9).
    const argumentCount = rewrittenArgumentCount(node);
    const key = `${methodName}/${argumentCount ?? "..."}`;
    let result: StandaloneExtensionInfo | undefined;
    if (methodCache.has(key)) {
      result = methodCache.get(key);
    } else {
      result = scanImportsForExtension(
        this.ctx,
        sourceFile,
        methodName,
        receiverType,
        node,
        argumentCount
      );
      methodCache.set(key, result);
    }
    // Per call site, after the per-type cache: a local that shadows the
    // import here would be what the rewritten call names. Asked at the
    // call's parse-tree node: a call rebuilt by `factory.update*` has no
    // parent chain of its own, and one a macro built from scratch has no
    // parse-tree node, so the file's top level is asked instead.
    if (result) {
      const location: ts.Node = scopeAt ?? ts.getParseTreeNode(node) ?? sourceFile;
      try {
        if (!isImportExtensionInScopeAt(this.ctx.typeChecker, location, result)) return undefined;
      } catch (error) {
        this.ctx.reportWarning(
          node,
          `typesugar skipped extension method '${methodName}' rewrite: could not check that ` +
            `the import providing it is in scope (${error}).`
        );
        return undefined;
      }
    }
    return result;
  }

  private resolveMacroFromSymbol(
    node: ts.Node,
    macroName: string,
    kind: MacroDefinition["kind"]
  ): MacroDefinition | undefined {
    return resolveMacroFromSymbolFn(
      this.ctx.typeChecker,
      this.ctx.sourceFile,
      this.symbolMacroCache,
      node,
      macroName,
      kind,
      (symbol) => this.recordMacroImport(symbol),
      this.ctx.program
    );
  }

  // ---------------------------------------------------------------------------
  // Main visitor
  // ---------------------------------------------------------------------------

  visit(node: ts.Node): ts.Node | ts.Node[] {
    const scopes = generatedScopesOf(this.ctx);
    if (!scopes.enter(node)) return this.visitInScope(node);
    try {
      return this.visitInScope(node);
    } finally {
      scopes.leave();
    }
  }

  private visitInScope(node: ts.Node): ts.Node | ts.Node[] {
    const preVisited = this.preVisitedArgs.get(node);
    if (preVisited !== undefined) {
      this.preVisitedArgs.delete(node);
      return preVisited;
    }

    // Without a stack frame of its own for every node: expressions nest deeply.
    const chains = chainsOf(this.ctx);
    return chains.concern(node)
      ? chains.visit(node, (part) => this.visitNode(part))
      : this.visitNode(node);
  }

  private visitNode(node: ts.Node): ts.Node | ts.Node[] {
    if (ts.isCaseOrDefaultClause(node) && node.statements.some(ts.isLabeledStatement)) {
      return this.visitClause(node);
    }
    // A synthetic one is output: `match:` keeps its label on a switch that is left by name.
    if (ts.isLabeledStatement(node) && !isSyntheticNode(node) && !this.dispatchedLabels.has(node)) {
      const visited = this.visitUnbracedLabel(node);
      if (visited) return visited;
    }

    // Skip synthetic subtrees (pos === -1) entirely.  These come from macro
    // expansion output (e.g. assert IIFE, derive companions).  The type checker
    // crashes on their unbound symbols, and they don't contain further macros.
    // Exception: source-file, block, and module-block nodes that may contain a
    // mix of real and synthetic children need to be descended into.
    if (node.pos === -1 && !ts.isSourceFile(node) && !ts.isBlock(node) && !ts.isModuleBlock(node)) {
      return ts.visitEachChild(node, this.visit.bind(this), this.ctx.transformContext);
    }

    if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
      return this.visitStatementContainer(node);
    }

    // Block-bodied arrows go through the same implicit-scope / tryTransform
    // dispatch as every other function-like node (they used to return early
    // here, skipping both); the comprehension-body simplification below is
    // applied to the RESULT of that normal visit.
    if (ts.isArrowFunction(node) && ts.isBlock(node.body)) {
      return this.simplifyLabelValueArrow(this.visitDispatch(node));
    }

    if (ts.isBinaryExpression(node) && ts.isBinaryExpression(node.left)) {
      return this.visitLeftNestedBinary(node);
    }

    // A labeled block in the middle of an expression, in the arrow the text
    // rewrite put around it: leave only its value.
    if (isWrappedLabelValue(node)) {
      const visited = this.visitDispatch(node);
      if (Array.isArray(visited)) return visited;
      return unwrapLabelValue(this.ctx, visited, node) ?? visited;
    }

    return this.visitDispatch(node);
  }

  /**
   * A left-nested binary chain (`"a" + "b" + ... + "z"`, `1 + 1 + ... + 1`:
   * each level's LEFT operand is the next binary expression), visited with a
   * loop instead of one recursion per level. Recursing through `visit` →
   * `visitDispatch` → `ts.visitEachChild` → `visitNode` for each level
   * overflowed the stack at a depth of about 2,000 (generated code — long
   * string concatenations, big literal tables — goes deeper, and tsc's own
   * checker and printer handle such chains iteratively).
   *
   * Same steps, in the same order, as the recursive visit: top-down, each
   * level gets `visitDispatch`'s per-node step (`tryTransform`; a binary
   * expression has no implicit parameters or trigger labels) before any of
   * its children are visited, and the first level something transforms (or
   * one `visit` treats specially: pre-visited, synthetic, or not a binary
   * expression) ends the descent and is visited as usual. Then bottom-up,
   * each level's right operand is visited after its whole left subtree, as
   * `visitEachChild` does, and the level is rebuilt with
   * `updateBinaryExpression` (which returns the original node when nothing
   * changed).
   */
  private visitLeftNestedBinary(root: ts.BinaryExpression): ts.Node | ts.Node[] {
    const visitor = this.visit.bind(this);
    const spine: ts.BinaryExpression[] = [];
    let n: ts.Expression = root;
    let bottom: ts.Expression;
    for (;;) {
      if (
        !ts.isBinaryExpression(n) ||
        n.pos === -1 ||
        (spine.length > 0 && this.preVisitedArgs.has(n))
      ) {
        bottom = ts.visitNode(n, visitor, ts.isExpression)!;
        break;
      }
      const transformed = this.tryTransform(n);
      if (transformed !== undefined) {
        tagMacroOutput(transformed, n, invocationName(n));
        bottom = ts.visitNode(n, () => transformed, ts.isExpression)!;
        break;
      }
      spine.push(n);
      n = n.left;
    }
    let result = bottom;
    for (let i = spine.length - 1; i >= 0; i--) {
      const level = spine[i];
      const right = ts.visitNode(level.right, visitor, ts.isExpression)!;
      result = finishExponent(
        this.ctx.factory,
        this.ctx.factory.updateBinaryExpression(level, result, level.operatorToken, right)
      );
    }
    return result;
  }

  private visitDispatch(node: ts.Node): ts.Node | ts.Node[] {
    // contracts #6: requires:/ensures: trigger labels are only applied to
    // function and method declarations. Elsewhere they would silently run as
    // a plain labeled block, so say so.
    this.reportUnsupportedTriggerLabels(node);

    if (
      ts.isFunctionDeclaration(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node)
    ) {
      reportUnfillableDefaults(this.ctx, node);
      if (hasImplicitParams(node, this.ctx.typeChecker)) {
        return this.visitImplicitParamsFunction(node);
      }
    }

    if (
      ts.isIdentifier(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isExpressionWithTypeArguments(node)
    ) {
      reportHiddenInstance(this.ctx, node);
    }

    const transformed = this.tryTransform(node);
    if (transformed !== undefined) {
      // PEP-060 item 3 policy 2: the expanded-program check places an error
      // only in this output at `node` (origin-tags.ts).
      tagMacroOutput(transformed, node, invocationName(node));
      return chainsOf(this.ctx).finishCall(node, transformed);
    }

    const visited = ts.visitEachChild(node, this.visit.bind(this), this.ctx.transformContext);
    if (ts.isVariableStatement(node)) this.tagDerivedInstance(node, visited);
    return chainsOf(this.ctx).finish(node, finishErasure(this.ctx, node, visited));
  }

  /** Tags of labeled blocks whose expansion failed, and reported it. */
  private failedLabelValues = new Set<string>();
  /** The labeled statements dispatched so far: one that a macro gave back is not tried again. */
  private dispatchedLabels = new WeakSet<ts.LabeledStatement>();
  /** The detached continuations reported: `if (c) seq: … else seq: … yield: …` has one. */
  private detachedLabels = new WeakSet<ts.LabeledStatement>();

  /**
   * Simplify arrow bodies of the shape
   *   (params) => { const __labelvalue_N = EXPR; return __labelvalue_N; }
   * to
   *   (params) => EXPR
   * This cleans up the block `arrow-comprehension-preprocess.ts` makes of a
   * labeled block used as an arrow's body, once it has expanded.
   */
  private simplifyLabelValueArrow(visited: ts.Node | ts.Node[]): ts.Node | ts.Node[] {
    if (!Array.isArray(visited) && ts.isArrowFunction(visited) && ts.isBlock(visited.body)) {
      const simplified = labelValueReturnedBy(visited.body);
      if (simplified) {
        return this.ctx.factory.updateArrowFunction(
          visited,
          visited.modifiers,
          visited.typeParameters,
          visited.parameters,
          visited.type,
          visited.equalsGreaterThanToken,
          simplified
        );
      }
    }
    return visited;
  }

  /**
   * Report an error for a block-shaped trigger label (e.g. a contract's
   * `requires:` / `assert:`), at any depth, in a function-like node that the
   * implicit trigger-label dispatch does not support (arrow functions,
   * function expressions, constructors, accessors). Only fires when the
   * label's macro is activated for this file, so ordinary labels in files
   * that never imported the macro package stay untouched.
   */
  private reportUnsupportedTriggerLabels(node: ts.Node): void {
    let what: string | undefined;
    if (ts.isArrowFunction(node)) what = "arrow function";
    else if (ts.isFunctionExpression(node)) what = "function expression";
    else if (ts.isConstructorDeclaration(node)) what = "constructor";
    else if (ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node))
      what = "accessor";
    if (!what) return;
    const body = (node as ts.FunctionLikeDeclaration).body;
    if (!body || !ts.isBlock(body) || isSyntheticNode(node)) return;

    for (const stmt of labeledStatementsIn(body)) {
      const macro = getActivatedTriggerLabel(this.ctx, stmt)?.macro;
      if (!macro) continue;
      this.ctx.reportError(
        stmt,
        `\`${stmt.label.text}:\` (@${macro.name}) is only supported directly inside a function ` +
          `declaration or method; in this ${what} it is NOT applied and its conditions are not ` +
          `checked. Move the logic into a function declaration or method.`
      );
    }
  }

  /**
   * The temporaries hoisted before `stmt` go after its leading comments, not
   * between them and the statement (review 7): the comments move onto the
   * first temporary -- except a JSDoc comment right before the statement,
   * which documents the statement and stays on it (`out`, what `stmt` became).
   * Skipped for the first statement of a file (its header comments are
   * emitted with the file, before any temporary, and copying them would
   * print them twice) and for an `out` with no source position (its source
   * comments are not printed from the source range anyway).
   */
  private moveLeadingCommentsAbove(
    stmt: ts.Statement,
    out: ts.Node,
    first: ts.Statement,
    container: ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause
  ): void {
    if (isSyntheticNode(stmt) || isSyntheticNode(out)) return;
    if (ts.isSourceFile(container) && container.statements[0] === stmt) return;
    const text = this.ctx.sourceFile.text;
    const ranges = ts.getLeadingCommentRanges(text, stmt.pos);
    if (!ranges || ranges.length === 0) return;
    const last = ranges[ranges.length - 1];
    const keepDoc =
      last.kind === ts.SyntaxKind.MultiLineCommentTrivia && text.startsWith("/**", last.pos);
    const moved = keepDoc ? ranges.slice(0, -1) : ranges;
    if (moved.length === 0) return;
    for (const r of moved) {
      const raw = text.slice(r.pos, r.end);
      const body =
        r.kind === ts.SyntaxKind.SingleLineCommentTrivia ? raw.slice(2) : raw.slice(2, -2);
      ts.addSyntheticLeadingComment(first, r.kind, body, r.hasTrailingNewLine);
    }
    // Leading comments are printed from the comment range's start: from the
    // JSDoc, or from the statement's first token (none).
    const from = keepDoc ? last.pos : stmt.getStart(this.ctx.sourceFile);
    ts.setCommentRange(out, { pos: from, end: out.end });
  }

  /**
   * A `case` or `default` clause with labels among its statements: they are
   * dispatched as in a block, so that a macro finds its continuation. A clause
   * is no scope of its own, so its statements don't get braces.
   */
  private visitClause(clause: ts.CaseOrDefaultClause): ts.CaseOrDefaultClause {
    const { factory } = this.ctx;
    if (!ts.isCaseClause(clause)) return this.visitStatementContainer(clause);
    const value = ts.visitNode(clause.expression, this.visit.bind(this), ts.isExpression)!;
    const { statements } = this.visitStatementContainer(clause);
    return factory.updateCaseClause(clause, value, statements);
  }

  /**
   * A labeled-block macro where the grammar takes one statement (`if (c) match:
   * switch (x) { ... }`, a loop's body, after another label): expanded in a
   * block, since a macro may return several statements. Undefined when the
   * label is no macro's.
   */
  private visitUnbracedLabel(stmt: ts.LabeledStatement): ts.Node | ts.Node[] | undefined {
    this.dispatchedLabels.add(stmt);
    const label = stmt.label.text;
    const macro = getActivatedLabeledBlock(this.ctx, label, stmt.statement, stmt)?.macro;
    if (!macro) return undefined;
    if (isInOptedOutScope(this.ctx.sourceFile, stmt, globalResolutionScope, "macros")) {
      return undefined;
    }
    const detached = detachedContinuation(stmt, macro);
    if (detached) {
      if (!this.detachedLabels.has(detached)) {
        this.detachedLabels.add(detached);
        this.ctx.reportError(
          detached,
          `'${detached.label.text}:' is not part of the '${label}:' block before it, which ends the ` +
            `statement it is in. Put braces round both: ` +
            `{ ${label}: { ... } ${detached.label.text}: { ... } }`
        );
      }
      return undefined;
    }
    return this.visit(this.ctx.factory.createBlock([stmt], true));
  }

  private visitStatementContainer<
    T extends ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause,
  >(node: T): T;
  private visitStatementContainer(
    node: ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause
  ): ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause {
    return chainsOf(this.ctx).withVariables(() => this.visitStatements(node));
  }

  private visitStatements(
    node: ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause
  ): ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause {
    const statements = Array.from(node.statements);
    const newStatements: ts.Statement[] = [];
    let modified = false;

    // One for the module: a copy made for a call inside a function goes to the
    // top of it too, so the function doesn't make it again each time it runs.
    if (ts.isSourceFile(node)) this.specCache = new SpecializationCache();

    // Track a pending `const x = seq` declaration that should be merged
    // with the following `seq: { ... } yield: { ... }` labeled block macro.
    // When TS parses `const x =\nseq: { ... }`, ASI splits it into two statements:
    //   1. `const x = seq;`  (variable declaration with `seq` identifier as initializer)
    //   2. `seq: { ... }`    (labeled statement)
    // We detect this pattern and merge them: `const x = <expanded chain expression>;`
    let pendingVarDecl:
      | { stmt: ts.VariableStatement; name: ts.BindingName; flags: ts.NodeFlags }
      | undefined;

    for (let i = 0; i < statements.length; i++) {
      const stmt = statements[i];

      // ---------------------------------------------------------------
      // Expression-level do-notation: const x = seq: { ... } yield: { ... }
      //
      // When TS parses `const x =\nseq: { a << e1; b << e2; }\nyield: { a + b }`,
      // it produces these fragments (because `seq` is consumed as identifier initializer):
      //   [i]   VariableStatement: decls=[x=seq, {a}]  (destructuring captures 1st bind name)
      //   [i+1] ExpressionStatement: << e1              (1st bind effect)
      //   [i+2] ExpressionStatement: b << e2            (subsequent binds/maps)
      //   ...
      //   [i+n] LabeledStatement: yield: { a + b }      (continuation)
      //
      // We detect this pattern, reconstruct a synthetic seq: block + yield: continuation,
      // pass them to the macro, and wrap the result in `const x = <expr>`.
      // ---------------------------------------------------------------
      if (ts.isVariableStatement(stmt)) {
        const decls = stmt.declarationList.declarations;
        if (decls.length === 2) {
          const firstDecl = decls[0];
          const secondDecl = decls[1];
          if (
            firstDecl.initializer &&
            ts.isIdentifier(firstDecl.initializer) &&
            firstDecl.initializer.text === "seq" &&
            ts.isObjectBindingPattern(secondDecl.name) &&
            secondDecl.name.elements.length >= 1
          ) {
            const labelName = firstDecl.initializer.text;
            // PEP-052 gate. The head label was consumed as an identifier here,
            // so there is no LabeledStatement to warn at — anchor the TS9224
            // hint on the variable statement itself.
            const macro = getActivatedLabeledBlock(this.ctx, labelName, undefined, stmt)?.macro;
            if (macro) {
              // Extract first bind name from destructuring pattern { a }
              const firstBindName = secondDecl.name.elements[0].name;
              if (ts.isIdentifier(firstBindName)) {
                // Consume fragment statements: << e1, b << e2, if(...), etc.
                // until we hit a yield:/pure:/return: LabeledStatement or end of block
                const fragmentStmts: ts.Statement[] = [];
                let j = i + 1;

                // First fragment: ExpressionStatement with << e1 (the first bind's effect)
                let firstBindEffect: ts.Expression | undefined;
                if (j < statements.length && ts.isExpressionStatement(statements[j])) {
                  const expr = (statements[j] as ts.ExpressionStatement).expression;
                  if (
                    ts.isBinaryExpression(expr) &&
                    expr.operatorToken.kind === ts.SyntaxKind.LessThanLessThanToken
                  ) {
                    // The left side is empty/invalid identifier (from the destructuring split)
                    firstBindEffect = expr.right;
                    j++;
                  }
                }

                if (firstBindEffect) {
                  // Collect remaining bind/map/guard statements
                  while (j < statements.length) {
                    const frag = statements[j];
                    // Stop at yield:/pure:/return: continuation
                    if (
                      ts.isLabeledStatement(frag) &&
                      macro.continuationLabels?.includes(frag.label.text)
                    ) {
                      break;
                    }
                    // Accept ExpressionStatements (binds, maps) and IfStatements (guards)
                    if (ts.isExpressionStatement(frag) || ts.isIfStatement(frag)) {
                      fragmentStmts.push(frag);
                      j++;
                      continue;
                    }
                    break; // Unknown statement type — stop consuming
                  }

                  // Check for yield:/pure:/return: continuation
                  let continuation: ts.LabeledStatement | undefined;
                  if (
                    j < statements.length &&
                    ts.isLabeledStatement(statements[j]) &&
                    macro.continuationLabels?.includes(
                      (statements[j] as ts.LabeledStatement).label.text
                    )
                  ) {
                    continuation = statements[j] as ts.LabeledStatement;
                    j++;
                  }

                  // Reconstruct a synthetic `seq: { a << e1; b << e2; ... }` labeled statement
                  const factory = this.ctx.factory;

                  // Build the first bind: `a << e1;`
                  const firstBindStmt = factory.createExpressionStatement(
                    factory.createBinaryExpression(
                      factory.createIdentifier(firstBindName.text),
                      factory.createToken(ts.SyntaxKind.LessThanLessThanToken),
                      firstBindEffect
                    )
                  );

                  // Combine: first bind + remaining fragments
                  const blockStatements = [firstBindStmt, ...fragmentStmts];
                  const syntheticBlock = factory.createBlock(blockStatements);
                  const syntheticLabel = factory.createLabeledStatement(
                    factory.createIdentifier(labelName),
                    syntheticBlock
                  );

                  if (this.verbose) {
                    console.log(
                      `[typesugar] Reconstructed expression-level ${labelName}:/yield: for const ${firstDecl.name.getText(this.ctx.sourceFile)}`
                    );
                  }

                  try {
                    let expanded = expandLabeledBlock(
                      this.ctx,
                      macro,
                      syntheticLabel,
                      continuation
                    ).statements;

                    // Wrap in variable declaration: const x = <expanded expr>
                    if (expanded.length === 1 && ts.isExpressionStatement(expanded[0])) {
                      const expr = expanded[0].expression;
                      const newDecl = factory.createVariableDeclaration(
                        firstDecl.name,
                        undefined,
                        undefined,
                        expr
                      );
                      const newDeclList = factory.createVariableDeclarationList(
                        [newDecl],
                        stmt.declarationList.flags
                      );
                      expanded = [factory.createVariableStatement(stmt.modifiers, newDeclList)];
                    }

                    for (const s of expanded) {
                      const visited = ts.visitNode(s, this.visit.bind(this));
                      if (visited) {
                        if (Array.isArray(visited)) {
                          newStatements.push(...(visited as ts.Node[]).filter(ts.isStatement));
                        } else {
                          newStatements.push(visited as ts.Statement);
                        }
                      }
                    }

                    // Advance past all consumed statements
                    i = j - 1;
                    modified = true;
                    continue;
                  } catch (error) {
                    this.ctx.reportError(
                      stmt,
                      `Expression-level ${labelName}:/yield: expansion failed: ${error}`
                    );
                  }
                }
              }
            }
          }
        }
      }

      // Check for `const x = seq;` pattern: a variable declaration whose
      // initializer is the identifier `seq` (the block's label).
      // If found, hold it and check if the next statement is a labeled block macro.
      if (ts.isVariableStatement(stmt) && !pendingVarDecl) {
        const decls = stmt.declarationList.declarations;
        if (decls.length === 1) {
          const decl = decls[0];
          if (
            decl.initializer &&
            ts.isIdentifier(decl.initializer) &&
            decl.initializer.text === "seq"
          ) {
            // Peek ahead: is the next statement a labeled block macro with matching label?
            const nextStmt = i + 1 < statements.length ? statements[i + 1] : undefined;
            if (
              nextStmt &&
              ts.isLabeledStatement(nextStmt) &&
              nextStmt.label.text === decl.initializer.text &&
              ts.isBlock(nextStmt.statement) &&
              // PEP-052 gate: an unactivated label must not trigger the merge,
              // or the `const x = seq;` statement would be silently dropped
              // while the labeled block is left unexpanded.
              getActivatedLabeledBlock(this.ctx, nextStmt.label.text, nextStmt.statement, undefined)
            ) {
              // Hold this declaration — will be merged with the macro expansion
              pendingVarDecl = {
                stmt,
                name: decl.name,
                flags: stmt.declarationList.flags,
              };
              modified = true;
              continue; // skip adding to newStatements
            }
          }
        }
      }

      if (ts.isLabeledStatement(stmt)) {
        this.dispatchedLabels.add(stmt);
        const labelName = stmt.label.text;
        // The macro the file's imports bind this label to (PEP-066 §6), and
        // only on the statement that macro expects (a block, or a switch for
        // `match:`): an ordinary loop label that collides with a macro label
        // (`all: for (…)`) must never be hijacked, imported or not.
        const macro = getActivatedLabeledBlock(this.ctx, labelName, stmt.statement, stmt)?.macro;

        if (macro) {
          if (isInOptedOutScope(this.ctx.sourceFile, stmt, globalResolutionScope, "macros")) {
            const visited = ts.visitNode(stmt, this.visit.bind(this));
            if (visited && ts.isStatement(visited)) {
              newStatements.push(visited);
            }
            pendingVarDecl = undefined;
            continue;
          }

          if (this.verbose) {
            console.log(`[typesugar] Expanding labeled block macro: ${labelName}:`);
          }

          let continuation: ts.LabeledStatement | undefined;
          if (macro.continuationLabels && i + 1 < statements.length) {
            const next = statements[i + 1];
            if (ts.isLabeledStatement(next) && macro.continuationLabels.includes(next.label.text)) {
              continuation = next;
              i++;
            }
          }

          const invocationFrom = pendingVarDecl?.stmt;
          // The tag the next statement reads this block's value through, when
          // it was written in expression position (label-value.ts).
          const slot = valueSlotAt(statements, i + 1);
          try {
            const expansion = expandLabeledBlock(this.ctx, macro, stmt, continuation, slot);
            let expanded = expansion.statements;

            // A macro that could not expand returns its main block unchanged,
            // after reporting why (seq:/par: do this on every failure path).
            // The continuation was consumed above: put it back after the
            // block, or the output silently loses it, and the language
            // service, which checks the output, never reports the errors in
            // it (an undefined name in `yield:`) that `check` does. A held
            // `const x = let` goes back in front, in its original place.
            if (expanded.includes(stmt)) {
              if (slot) this.failedLabelValues.add(slot);
              if (pendingVarDecl) {
                expanded = [pendingVarDecl.stmt, ...expanded];
                pendingVarDecl = undefined;
              }
              if (continuation) expanded = [...expanded, continuation];
            }

            // If there's a pending `const x = let`, merge the expanded expression
            // into a variable declaration: `const x = <expanded expression>;`
            if (pendingVarDecl && expanded.length === 1 && ts.isExpressionStatement(expanded[0])) {
              const expr = expanded[0].expression;
              const newDecl = this.ctx.factory.createVariableDeclaration(
                pendingVarDecl.name,
                undefined,
                undefined,
                expr
              );
              const newDeclList = this.ctx.factory.createVariableDeclarationList(
                [newDecl],
                pendingVarDecl.flags
              );
              const newVarStmt = this.ctx.factory.createVariableStatement(
                pendingVarDecl.stmt.modifiers,
                newDeclList
              );
              expanded = [newVarStmt];
              pendingVarDecl = undefined;
            } else if (
              // A value nothing reads. Warn (TS9222): for lazy types (Effect,
              // Iterable) this means side effects never run.
              expansion.discarded
            ) {
              const next = macro.continuationLabels?.[0];
              const form = `${labelName}: { ... }${next ? ` ${next}: { ... }` : ""}`;
              this.ctx
                .diagnostic(TS9222)
                .at(stmt)
                .withArgs({ label: labelName })
                .help(
                  `Assign it (const result = ${form}), ` +
                    `return it, or use it where the value is needed (f(${form})).`
                )
                .emit();
            }

            const firstOut = newStatements.length;
            for (const s of expanded) {
              const visited = ts.visitNode(s, this.visit.bind(this));
              if (visited) {
                if (Array.isArray(visited)) {
                  newStatements.push(...(visited as ts.Node[]).filter(ts.isStatement));
                } else {
                  newStatements.push(visited as ts.Statement);
                }
              }
            }
            // The invocation spans the labeled block, its continuation and a
            // merged `const x = let` before it (origin-tags.ts). `stmt` may be one
            // that `assert:` or `@tailrec` rebuilt, which no parent leads to its file.
            tagMacroOutput(newStatements.slice(firstOut), stmt, `${labelName}:`, {
              start: (invocationFrom ?? stmt).getStart(this.ctx.sourceFile),
              end: (continuation ?? stmt).end,
            });

            if (this.expansionTracker) {
              this.expansionTracker.recordExpansion(
                `${labelName}:`,
                stmt,
                this.ctx.sourceFile,
                "(labeled block)"
              );
            }
          } catch (error) {
            if (slot) this.failedLabelValues.add(slot);
            this.ctx.reportError(stmt, `Labeled block macro expansion failed: ${error}`);
            newStatements.push(
              createMacroErrorStmt(
                this.ctx.factory,
                `typesugar: labeled block '${labelName}:' expansion failed: ${error}`
              )
            );
            pendingVarDecl = undefined;
          }

          modified = true;
          continue;
        }
      }

      // If we had a pending var decl but the next statement wasn't a macro,
      // flush it as-is (it was just a regular `const x = let` — unusual but valid)
      if (pendingVarDecl) {
        const visited = ts.visitNode(pendingVarDecl.stmt, this.visit.bind(this));
        if (visited && ts.isStatement(visited)) {
          newStatements.push(visited);
        }
        pendingVarDecl = undefined;
      }

      const prevTemps = this.statementTemps;
      const temps: StatementTemps = { anchor: stmt, declarations: [] };
      this.statementTemps = temps;
      let visited: ts.Node | ts.Node[];
      try {
        visited = this.visit(stmt);
      } finally {
        this.statementTemps = prevTemps;
      }
      if (temps.declarations.length > 0) {
        newStatements.push(...temps.declarations);
        const out = Array.isArray(visited) ? visited.find((n) => ts.isStatement(n)) : visited;
        if (out) this.moveLeadingCommentsAbove(stmt, out, temps.declarations[0], node);
        modified = true;
      }
      if (visited) {
        if (Array.isArray(visited)) {
          for (const n of visited as ts.Node[]) {
            if (!ts.isStatement(n)) continue;
            if (ts.isExpressionStatement(n) && isRemoveExpression(n.expression)) {
              const comment = getRemoveComment(n.expression);
              if (comment) {
                const empty = this.ctx.factory.createEmptyStatement();
                ts.addSyntheticLeadingComment(
                  empty,
                  ts.SyntaxKind.SingleLineCommentTrivia,
                  comment
                );
                newStatements.push(empty);
              }
              modified = true;
            } else {
              newStatements.push(n);
            }
          }
          modified = true;
        } else if (ts.isStatement(visited)) {
          if (ts.isExpressionStatement(visited) && isRemoveExpression(visited.expression)) {
            const comment = getRemoveComment(visited.expression);
            if (comment) {
              const empty = this.ctx.factory.createEmptyStatement();
              ts.addSyntheticLeadingComment(empty, ts.SyntaxKind.SingleLineCommentTrivia, comment);
              newStatements.push(empty);
            }
            modified = true;
          } else {
            // Collapse synthesized `{ const __labelvalue_N = EXPR; return __labelvalue_N; }`
            // Block statements (from `arrow-comprehension-preprocess.ts`'s
            // `return`-pattern rewrite) back into a single `return EXPR;`.
            let out: ts.Statement = visited;
            if (ts.isBlock(out)) {
              const ret = labelValueReturnedBy(out);
              if (ret) {
                out = this.ctx.factory.createReturnStatement(
                  startsWithComment(ret, this.ctx.sourceFile)
                    ? this.ctx.factory.createParenthesizedExpression(ret)
                    : ret
                );
                modified = true;
              }
            }
            newStatements.push(out);
          }
        }
      }
    }

    const collapsed = collapseLabelValues(this.ctx.factory, newStatements);
    if (collapsed !== newStatements) modified = true;

    // A specialized copy goes to the top of the module, so it can only use what is declared there.
    const onceDeclared = this.onceDeclarations(
      node,
      ts.isSourceFile(node) ? [...collapsed, ...this.specCache.getHoistedDeclarations()] : collapsed
    );
    let cleanedStatements = ts.isSourceFile(node)
      ? cleanupMacroImports(
          this.ctx.factory,
          this.macroImportSpecifiers,
          collapsed,
          this.verbose,
          this.appliedTagNames,
          (decl, macros) =>
            runsReexportingFile(this.ctx.typeChecker, this.ctx.program, decl, macros),
          this.keepsMacroCalls || this.inlinedInstanceNames.size > 0,
          onceDeclared
        )
      : collapsed;
    // `import "typesugar/required";` did its job: this file was transformed.
    if (ts.isSourceFile(node)) {
      cleanedStatements = removeRequiredGuard(this.ctx.factory, cleanedStatements);
    }
    // Only in a file that changed anyway (a nested expansion counts): an
    // unchanged file must stay byte-identical, never reprinted.
    if (
      ts.isSourceFile(node) &&
      (cleanedStatements.length !== node.statements.length ||
        cleanedStatements.some((s, i) => s !== node.statements[i]))
    ) {
      cleanedStatements = removeLabelImports(
        this.ctx.factory,
        cleanedStatements,
        namedLabelImports(this.ctx.sourceFile.fileName)
      );
      cleanedStatements = removeErasableSyntaxImports(this.ctx.factory, cleanedStatements);
    }

    if (ts.isSourceFile(node)) {
      // It is the last of this file, and the names in another are in a scope of their own.
      this.ctx.hygiene.withoutCounting(() => this.expandLeft());
      const hoistedDecls = [...onceDeclared, ...this.specCache.getHoistedDeclarations()];
      const isReferenced = referencedNames([...cleanedStatements, ...hoistedDecls]);
      const isOnlyChecked = this.namesOnlyChecked(isReferenced);
      const cache = this.ctx.fileBindingCache;
      const pendingImports: ts.Statement[] = cache.hasPendingImports()
        ? [
            ...cache.getPendingImports(isReferenced),
            ...cache.getPendingImports(isOnlyChecked).map((i) => eraseStatement(i)),
          ]
        : [];

      if (pendingImports.length > 0 || hoistedDecls.length > 0) {
        // Insert after the leading directive prologue ("use client", "use strict":
        // a directive that is no longer first is ignored) and the leading imports.
        let insertIndex = 0;
        while (
          insertIndex < cleanedStatements.length &&
          isDirective(cleanedStatements[insertIndex])
        ) {
          insertIndex++;
        }
        for (let i = insertIndex; i < cleanedStatements.length; i++) {
          if (
            ts.isImportDeclaration(cleanedStatements[i]) ||
            // placeholder carrying a removed macro import's comments
            cleanedStatements[i].kind === ts.SyntaxKind.NotEmittedStatement
          ) {
            insertIndex = i + 1;
          } else {
            break;
          }
        }

        const leading = cleanedStatements.slice(0, insertIndex);
        // A package can't import this project's files, so it is loaded in full before any of
        // them. In an import cycle, a function of this file can be called while it loads what
        // it imports, and then needs what was added for it.
        const firstOwn = leading.findIndex((s) => this.importsOwnFile(s));
        const isEarly = (s: ts.Statement) => ts.isImportDeclaration(s) && !this.importsOwnFile(s);
        const early = firstOwn < 0 ? [] : pendingImports.filter(isEarly);
        const [before, after] = [leading.slice(0, firstOwn), leading.slice(firstOwn)];
        cleanedStatements = [
          ...(early.length === 0
            ? leading
            : before.length === 0
              ? this.withCommentsFirst(early, after)
              : [...before, ...early, ...after]),
          ...pendingImports.filter((s) => !early.includes(s)),
          ...hoistedDecls,
          ...cleanedStatements.slice(insertIndex),
        ];

        if (this.verbose) {
          if (pendingImports.length > 0) {
            console.log(
              `[typesugar] Injected ${pendingImports.length} aliased import(s) for reference hygiene`
            );
          }
          if (hoistedDecls.length > 0) {
            console.log(
              `[typesugar] Hoisted ${hoistedDecls.length} declaration(s) to the top of the module`
            );
          }
        }

        this.ctx.fileBindingCache.logStats(this.ctx.sourceFile.fileName);
      }
      cleanedStatements = this.insertModuleAliases(cleanedStatements, isReferenced);
    } else if (onceDeclared.length > 0) {
      // Keep a function body's own "use strict" prologue first.
      let prologueEnd = 0;
      while (
        prologueEnd < cleanedStatements.length &&
        isDirective(cleanedStatements[prologueEnd])
      ) {
        prologueEnd++;
      }
      cleanedStatements = [
        ...cleanedStatements.slice(0, prologueEnd),
        ...onceDeclared,
        ...cleanedStatements.slice(prologueEnd),
      ];
    }

    if (ts.isSourceFile(node)) {
      cleanedStatements = eliminateDeadDerivedInstancesFn(
        cleanedStatements,
        this.inlinedInstanceNames,
        this.verbose
      );
    }

    // PEP-064: an `@extension` tag on an import that no rewrite in this file
    // went through. Read after the whole file was visited: the set is what
    // the rewrite recorded during this pass (live same-pass state).
    if (ts.isSourceFile(node) && node === this.ctx.sourceFile) {
      const written = writtenCallsOf(node)?.qualifiers ?? [];
      reportInactiveExtensionImportTags(
        this.ctx,
        new Set([...this.extensionQualifiersUsed, ...written])
      );
      // PEP-066 §6: a label this file's imports give two meanings (TS9227).
      reportLabelImportProblems(this.ctx);
      reportRetiredDirective(this.ctx);
      reportRetiredImports(this.ctx);
      reportUnfilledLabelValues(this.ctx, cleanedStatements, this.failedLabelValues);
      this.reportUnresolvedSyntaxMarkers();
    }

    // Nothing in this container changed: return the node itself. The
    // factory's update* functions compare the NodeArray by reference, so a
    // fresh array of the same statements would make a new node, and a new
    // SourceFile makes the pipeline reprint a file that has no macros (losing
    // its formatting and making every editor position go through a source map
    // instead of identity).
    if (
      cleanedStatements.length === node.statements.length &&
      cleanedStatements.every((s, i) => s === node.statements[i])
    ) {
      return node;
    }

    const factory = this.ctx.factory;
    if (ts.isSourceFile(node)) {
      return factory.updateSourceFile(node, cleanedStatements);
    } else if (ts.isBlock(node)) {
      return factory.updateBlock(node, cleanedStatements);
    } else if (ts.isCaseClause(node)) {
      return factory.updateCaseClause(node, node.expression, cleanedStatements);
    } else if (ts.isDefaultClause(node)) {
      return factory.updateDefaultClause(node, cleanedStatements);
    } else {
      return factory.updateModuleBlock(node, cleanedStatements);
    }
  }

  // ---------------------------------------------------------------------------
  // Macro expansion dispatch
  // ---------------------------------------------------------------------------

  private tryTransform(node: ts.Node): ts.Node | ts.Node[] | undefined {
    // `@opaque` annotations are kept as written in every position (PEP-019's
    // stripping is gone): the text that is type-checked still has what the
    // JavaScript erases, against opaque types as declared (PEP-060 item 3 W2,
    // core's erased-expression.ts), and declarations emitted from the expanded program keep
    // the types the author wrote.

    // `export const cloneFeature = derived<Clone<Feature>>();` expands to the
    // derived object; the declaration keeps the instance type as its
    // annotation, so the expanded program (and a `.d.ts` emitted from it)
    // types the const `Clone<Feature>`, not the object literal's shape.
    if (ts.isVariableDeclaration(node) && !node.type && node.initializer) {
      const annotated = this.tryAnnotateDerivedInstance(node);
      if (annotated !== undefined) return annotated;
    }

    // Chain macro detection: fluent APIs like match(x).case(42).then("yes")
    // Must run before expression macros to intercept the outermost chain call
    // before visitEachChild would expand the root call in isolation.
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const chainResult = this.tryExpandChainMacro(node);
      if (chainResult !== undefined) {
        return chainResult;
      }
    }

    if (ts.isNewExpression(node)) {
      const implicitsResult = this.tryTransformImplicitsCall(node);
      if (implicitsResult !== undefined) return implicitsResult;
    }

    if (ts.isCallExpression(node)) {
      reportWrittenMethod(this.ctx, node);
      const result = this.tryExpandExpressionMacro(node);
      if (result !== undefined) {
        return result;
      }

      const implicitsResult = this.tryTransformImplicitsCall(node);
      if (implicitsResult !== undefined) {
        return implicitsResult;
      }

      // These three rewrites build a new call from the ORIGINAL argument
      // nodes and are not otherwise re-visited, so macros inside those
      // arguments must be expanded here (deep-review core #7).
      const autoSpecResult = tryAutoSpecializeFn(this.ctx, this.verbose, this.specCache, node);
      if (autoSpecResult !== undefined) {
        return this.visitRewrittenCall(autoSpecResult, node);
      }

      // Derived-instance inlining substitutes synthetic (position-free) copies
      // of the argument nodes (cloneWithoutComments), and the visitor skips
      // macro expansion on synthetic nodes, so macros inside the arguments
      // would never expand in the inlined result. Visit the arguments FIRST and inline
      // from a call carrying the visited arguments (deep-review core #7).
      // The visited arguments are memoised so that, if inlining does not
      // fire, the later normal descent reuses them instead of expanding the
      // same macros twice.
      const inlineInput = this.withPreVisitedArgs(node);
      const derivedInlineResult = tryInlineDerivedInstanceCallFn(this.ctx, inlineInput);
      if (derivedInlineResult !== undefined) {
        this.forgetPreVisitedArgs(node);
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression)
        ) {
          this.inlinedInstanceNames.add(node.expression.expression.text);
        }
        return inlineInput === node
          ? derivedInlineResult
          : preserveSourceMap(derivedInlineResult, node);
      }

      const returnTypeResult = tryReturnTypeDrivenSpecializeFn(
        this.ctx,
        this.verbose,
        this.specCache,
        node
      );
      if (returnTypeResult !== undefined) {
        return this.visitRewrittenCall(returnTypeResult, node);
      }
    }

    // Before a decorator or a contract block rebuilds the member.
    if ((ts.isClassElement(node) || ts.isPropertyAssignment(node)) && !this.isJSDocExpanded(node)) {
      this.markJSDocExpanded(node);
      const replaced = applyMemberTags(
        this.ctx,
        this.verbose,
        node,
        this.appliedTagNames,
        this.attributeExpansionRecorder(node)
      );
      // Its decorators, and the macros inside it, are still to expand.
      if (replaced) {
        this.markJSDocExpanded(replaced);
        return this.visit(replaced);
      }
    }

    if (this.hasDecorators(node)) {
      const result = this.tryExpandAttributeMacros(node as ts.HasDecorators);
      if (result !== undefined) {
        return result;
      }
    }

    if (hasJSDocMacroTagsFn(node) && !this.isJSDocExpanded(node)) {
      const jsdocOut: JSDocExpansionOut = {};
      const result = tryExpandJSDocMacrosFn(
        this.ctx,
        this.verbose,
        node,
        this.attributeExpansionRecorder(node),
        jsdocOut,
        this.blockMacroSource(node)
      );
      jsdocOut.appliedTagNames?.forEach((name) => this.appliedTagNames.add(name));
      if (jsdocOut.ranBlock && result === undefined) this.implicitLabelApplied.add(node);
      // Mark even when nothing changed: a VariableDeclaration inherits its
      // statement's JSDoc tags, so a failed `/** @impl */ const x = ...`
      // would otherwise be dispatched again on the descent and report every
      // diagnostic twice (docs review S#29, C#27).
      this.markJSDocExpanded(node);
      if (result !== undefined) {
        // Descend into the (possibly rewritten) target so macros inside a
        // `/** @derive */` class body or `/** @impl */` initializer expand,
        // as the decorator path does (deep-review core #12).
        const [head, ...rest] = Array.isArray(result) ? result : [result];
        // A declaration inside an expanded `/** @impl */ const x = ...`
        // statement inherits the statement's JSDoc tags; mark everything
        // this expansion covered so the descent does not expand it again.
        this.markJSDocExpanded(node);
        this.markJSDocExpanded(head);
        const visitedHead = preserveSourceMap(
          ts.visitEachChild(head, this.visit.bind(this), this.ctx.transformContext),
          node
        );
        // A macro's extra statements may hold macros of their own (derive
        // output and error stubs are final), as on the decorator path.
        const visitedRest = rest.flatMap((stmt) => {
          if (!ts.isStatement(stmt) || !jsdocOut.visitExtras?.has(stmt)) return [stmt];
          const v = this.visit(stmt);
          return Array.isArray(v) ? v : [v];
        });
        return visitedRest.length > 0 ? [visitedHead, ...visitedRest] : visitedHead;
      }
    }

    // Implicitly apply trigger-label attribute macros (e.g. @contract) to
    // functions/methods that contain matching labeled blocks (requires:/ensures:)
    // without an explicit decorator. Must run before descending into the body
    // so the macro can hoist/reposition (e.g. old() snapshots) the labeled blocks.
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      const result = this.tryExpandImplicitLabelMacro(node);
      if (result !== undefined) {
        return result;
      }
    }

    if (ts.isTaggedTemplateExpression(node)) {
      const result = tryExpandTaggedTemplateFn(
        this.ctx,
        this.verbose,
        this.visit.bind(this),
        this.resolveMacroFromSymbol.bind(this),
        node
      );
      if (result !== undefined) {
        if (this.expansionTracker && result !== (node as unknown as ts.Expression)) {
          const tagName = tagParts(node.tag)?.base.text ?? "tagged-template";
          this.expansionTracker.recordExpansion(
            tagName,
            node,
            this.ctx.sourceFile,
            "(tagged template)"
          );
        }
        return result;
      }
    }

    if (ts.isTypeReferenceNode(node)) {
      const result = tryExpandTypeMacroFn(
        this.ctx,
        this.verbose,
        this.visit.bind(this),
        this.resolveMacroFromSymbol.bind(this),
        node
      );
      if (result !== undefined) {
        return result;
      }
    }

    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const errorsBefore = isExtendFallbackCall(node) ? errorCount(this.ctx) : undefined;
      // @opaque type rewrites are checked FIRST, before native/extension
      // methods -- mirrors legacy's tryRewriteExtensionMethod, which checked
      // type rewrites before falling back to standalone extensions.
      const opaqueResult = tryRewriteOpaqueMethodCallFn(
        this.ctx,
        this.verbose,
        this.visit.bind(this),
        this.resolveMacroFromSymbol.bind(this),
        this.resolveExtensionFromImports.bind(this),
        node
      );
      if (opaqueResult !== undefined) {
        if (this.expansionTracker) {
          this.expansionTracker.recordExpansion(
            "opaque-method",
            node,
            this.ctx.sourceFile,
            "(type rewrite)"
          );
        }
        return opaqueResult;
      }

      const result = tryRewriteExtensionMethodFn(
        this.ctx,
        this.verbose,
        this.visit.bind(this),
        this.resolveMacroFromSymbol.bind(this),
        this.resolveExtensionFromImports.bind(this),
        node,
        (ext) => {
          if (ext.qualifier !== undefined) this.extensionQualifiersUsed.add(ext.qualifier);
        }
      );
      if (result !== undefined) {
        if (this.expansionTracker) {
          const methodName = node.expression.name.text;
          this.expansionTracker.recordExpansion(
            methodName,
            node,
            this.ctx.sourceFile,
            "(extension method)"
          );
        }
        return this.expandRewrittenMacroCall(result, node);
      }

      // Typeclass instance-method sugar runs LAST, after extension methods and
      // @opaque type-rewrite erasure -- mirrors the legacy pipeline's
      // precedence (type-rewrite registry, then native/extension methods, then
      // method sugar as the final fallback).
      const methodSugarResult = tryResolveTypeclassMethodFn(
        this.ctx,
        this.verbose,
        this.visit.bind(this),
        this.resolveMacroFromSymbol.bind(this),
        this.resolveExtensionFromImports.bind(this),
        node
      );
      if (methodSugarResult !== undefined) {
        if (this.expansionTracker) {
          const methodName = node.expression.name.text;
          this.expansionTracker.recordExpansion(
            methodName,
            node,
            this.ctx.sourceFile,
            "(typeclass method)"
          );
        }
        return methodSugarResult;
      }

      reportUnreachableOpaqueMethod(
        this.ctx,
        this.resolveMacroFromSymbol.bind(this),
        this.resolveExtensionFromImports.bind(this),
        node
      );
      reportUnrewrittenSugaredReceiverCall(
        this.ctx,
        this.resolveExtensionFromImports.bind(this),
        node
      );
      // `extend(x).m()`: what is reported by now is why nothing was found.
      if (errorsBefore === errorCount(this.ctx)) {
        reportNothingExtends(this.ctx, this.resolveExtensionFromImports.bind(this), node);
      }
    }

    // @opaque constructor call erasure -- `Some(x)` -> `x`, `None()` -> `null`.
    // Dispatched here (after decorators/labels/JSDoc/tagged-templates/type-refs/
    // extension-method rewriting), matching legacy's position -- NOT earlier,
    // alongside auto-specialize/derived-inline/return-type-specialize, so that
    // those checks get first crack at an identifier-callee call expression.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const ctorResult = tryEraseOpaqueConstructorCallFn(
        this.ctx,
        this.verbose,
        this.visit.bind(this),
        node
      );
      if (ctorResult !== undefined) {
        if (this.expansionTracker) {
          this.expansionTracker.recordExpansion(
            "opaque-ctor",
            node,
            this.ctx.sourceFile,
            "(constructor erasure)"
          );
        }
        return ctorResult;
      }
    }

    if (ts.isBinaryExpression(node) || ts.isPrefixUnaryExpression(node)) {
      const result = ts.isBinaryExpression(node)
        ? tryRewriteTypeclassOperatorFn(this.ctx, this.verbose, this.visit.bind(this), node)
        : tryRewriteTypeclassUnaryOperatorFn(this.ctx, this.verbose, this.visit.bind(this), node);
      if (result !== undefined) {
        if (ts.isCallExpression(result)) {
          const inlined = tryInlineDerivedInstanceCallFn(
            this.ctx,
            result,
            node,
            this.statementTemps
          );
          if (inlined !== undefined) {
            if (
              ts.isPropertyAccessExpression(result.expression) &&
              ts.isIdentifier(result.expression.expression)
            ) {
              this.inlinedInstanceNames.add(result.expression.expression.text);
            }
            return inlined;
          }
        }
        return result;
      }
    }

    if (ts.isIdentifier(node)) {
      const opaqueRef = tryEraseOpaqueConstantRefFn(this.ctx, this.verbose, node);
      if (opaqueRef !== undefined) {
        if (this.expansionTracker) {
          this.expansionTracker.recordExpansion(
            "opaque-const",
            node,
            this.ctx.sourceFile,
            "(constant erasure)"
          );
        }
        return opaqueRef;
      }
    }

    // Accessor erasure -- `x.value` -> `x`, also where the value is called
    // (`x.value(1)` -> `x(1)`). A method call was handled above.
    if (ts.isPropertyAccessExpression(node)) {
      const accessorResult = tryEraseOpaqueAccessorFn(
        this.ctx,
        this.verbose,
        this.visit.bind(this),
        node
      );
      if (accessorResult !== undefined) {
        if (this.expansionTracker) {
          this.expansionTracker.recordExpansion(
            node.name.text,
            node,
            this.ctx.sourceFile,
            "(accessor erasure)"
          );
        }
        return accessorResult;
      }
    }

    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      const result = tryTransformHKTDeclarationFn(
        this.ctx,
        this.verbose,
        this.visit.bind(this),
        node
      );
      if (result !== undefined) {
        return result;
      }
    }

    return undefined;
  }

  private jsdocExpanded = new WeakSet<ts.Node>();

  private markJSDocExpanded(node: ts.Node): void {
    this.jsdocExpanded.add(node);
    this.jsdocExpanded.add(ts.getOriginalNode(node));
    if (ts.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) {
        this.jsdocExpanded.add(d);
        this.jsdocExpanded.add(ts.getOriginalNode(d));
      }
    }
  }

  private isJSDocExpanded(node: ts.Node): boolean {
    return this.jsdocExpanded.has(node) || this.jsdocExpanded.has(ts.getOriginalNode(node));
  }

  /**
   * For an `ident.method(args)` call (the only shape derived-instance
   * inlining handles), visit the arguments now and return a call carrying
   * them; the original call when nothing changed. Every visited argument
   * (changed or not) is memoised in `preVisitedArgs` for the normal descent.
   */
  private withPreVisitedArgs(node: ts.CallExpression): ts.CallExpression {
    if (
      !ts.isPropertyAccessExpression(node.expression) ||
      !ts.isIdentifier(node.expression.expression) ||
      node.arguments.length === 0
    ) {
      return node;
    }
    let changed = false;
    const visitedArgs = node.arguments.map((a) => {
      const v = ts.visitNode(a, this.visit.bind(this)) as ts.Expression;
      // Memoise UNCHANGED arguments too: visiting one already ran its
      // rewrites (and reported their diagnostics), so the normal descent must
      // reuse the result rather than visit it again — `log(f(xs, ordX))`
      // reported f's TS9602 twice (docs review C#27).
      this.preVisitedArgs.set(a, v);
      if (v !== a) changed = true;
      return v;
    });
    if (!changed) return node;
    return this.ctx.factory.updateCallExpression(
      node,
      node.expression,
      node.typeArguments,
      visitedArgs
    );
  }

  private forgetPreVisitedArgs(node: ts.CallExpression): void {
    for (const a of node.arguments) this.preVisitedArgs.delete(a);
  }

  /**
   * Visit the result of a call rewrite (inlining / specialisation) so that
   * macros in the reused argument nodes are expanded. Synthetic wrapper
   * nodes are descended into by `visit` without re-running `tryTransform`
   * on them, so this cannot re-trigger the rewrite itself.
   */
  private visitRewrittenCall<T extends ts.Node>(result: T, original: ts.Node): T {
    if ((result as ts.Node) === original) {
      return ts.visitEachChild(result, this.visit.bind(this), this.ctx.transformContext);
    }
    const visited = ts.visitNode(result, this.visit.bind(this));
    return (visited ?? result) as T;
  }

  private hasDecorators(node: ts.Node): node is ts.HasDecorators {
    if (ts.canHaveDecorators(node) && ts.getDecorators(node) !== undefined) {
      return true;
    }
    if (
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isFunctionDeclaration(node) ||
      // `@name const x = ...`: TS parses the decorator into the
      // VariableStatement's modifiers (with a grammar error typesugar owns).
      ts.isVariableStatement(node)
    ) {
      const modifiers = node.modifiers;
      if (modifiers) {
        return modifiers.some((m) => m.kind === ts.SyntaxKind.Decorator);
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Expression macro expansion (kept here due to cache interaction)
  // ---------------------------------------------------------------------------

  /** Is `node` a call of typesugar's `derived`? */
  private isDerivedCall(node: ts.Expression | undefined): node is ts.CallExpression & {
    expression: ts.Identifier;
  } {
    if (!node || !ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return false;
    if (isSyntheticNode(node)) return false;
    const macro = this.resolveMacroFromSymbol(node.expression, node.expression.text, "expression");
    return macro?.name === "derived" && macro.module === "@typesugar/typeclass";
  }

  /**
   * `const x = derived<TC<T>>()` (no annotation): visit the declaration, and
   * when the call was expanded, annotate it with the call's type argument
   * `TC<T>` (the original node; it is in this file). Undefined when the
   * initializer is not a `derived` call, so the caller visits as usual.
   */
  private tryAnnotateDerivedInstance(
    node: ts.VariableDeclaration
  ): ts.VariableDeclaration | undefined {
    const init = withoutParentheses(node.initializer);
    if (!this.isDerivedCall(init) || init.typeArguments?.length !== 1) return undefined;
    const visited = ts.visitEachChild(node, this.visit.bind(this), this.ctx.transformContext);
    // Not expanded (an error was reported): leave the declaration as written.
    if (!isExpanded(init, visited.initializer)) return visited;
    return this.ctx.factory.updateVariableDeclaration(
      visited,
      visited.name,
      visited.exclamationToken,
      init.typeArguments[0],
      visited.initializer
    );
  }

  /**
   * `visited`, the output of a statement with a `derived` call, with an
   * `@impl` tag: only the tag says in a library's `.d.ts` that the constant is
   * an instance (PEP-073). TypeScript reads the last comment block before a
   * declaration, so the tag goes into the constant's own doc comment, if it
   * has one.
   */
  private tagDerivedInstance(node: ts.VariableStatement, visited: ts.Node): void {
    const isDerived = node.declarationList.declarations.some((declaration, i) => {
      const init = withoutParentheses(declaration.initializer);
      return (
        this.isDerivedCall(init) &&
        ts.isVariableStatement(visited) &&
        isExpanded(init, visited.declarationList.declarations[i]?.initializer)
      );
    });
    const hasTag = () =>
      ts.getJSDocTags(node).some((t) => t.tagName.text === "impl" && isJSDocTagAtLineStart(t));
    if (!isDerived || visited === node || hasTag()) return;
    const { text } = this.ctx.sourceFile;
    const comments = ts.getLeadingCommentRanges(text, node.pos) ?? [];
    const last = comments.at(-1);
    if (!last || !text.startsWith("/**", last.pos)) {
      ts.addSyntheticLeadingComment(
        visited,
        ts.SyntaxKind.MultiLineCommentTrivia,
        "* @impl ",
        true
      );
      return;
    }
    // The comments are copied, as one that is in the source can't be changed.
    ts.setEmitFlags(visited, ts.EmitFlags.NoLeadingComments);
    for (const comment of comments) {
      const isBlock = comment.kind === ts.SyntaxKind.MultiLineCommentTrivia;
      let body = text.slice(comment.pos + 2, isBlock ? comment.end - 2 : comment.end);
      if (comment === last) body = `${body.trimEnd()}\n * @impl\n `;
      ts.addSyntheticLeadingComment(visited, comment.kind, body, comment.hasTrailingNewLine);
    }
  }

  private tryExpandExpressionMacro(node: ts.CallExpression): ts.Expression | undefined {
    // Skip synthetic nodes (created by macro expansion) to avoid re-expansion loops.
    if (isSyntheticNode(node)) {
      return undefined;
    }

    if (isInOptedOutScope(this.ctx.sourceFile, node, globalResolutionScope, "macros")) {
      return undefined;
    }

    let macroName: string | undefined;
    let identNode: ts.Node | undefined;

    if (ts.isIdentifier(node.expression)) {
      macroName = node.expression.text;
      identNode = node.expression;
    } else if (ts.isPropertyAccessExpression(node.expression)) {
      if (ts.isIdentifier(node.expression.expression)) {
        if (node.expression.expression.text === "macro") {
          macroName = node.expression.name.text;
          identNode = node.expression.name;
        } else {
          if (this.isMissingMemberOfValue(node.expression)) return undefined;
          macroName = node.expression.name.text;
          identNode = node.expression;
        }
      }
    }

    if (!macroName || !identNode) return undefined;

    const macro = this.resolveMacroFromSymbol(identNode, macroName, "expression") as
      | ExpressionMacro
      | undefined;
    if (!macro) return undefined;
    if (isMacroOptedOut(this.ctx.sourceFile, node, macro)) return undefined;

    if (this.verbose) {
      console.log(`[typesugar] Expanding expression macro: ${macroName}`);
    }

    try {
      // `expandArgumentsFirst` macros (assert()) get their arguments already
      // expanded, and their result is NOT visited again: the arguments in it
      // are done, and a second visit could re-run a rewrite that kept its
      // node's source position (an implicits fill, an updated call).
      if (macro.expandArgumentsFirst) {
        const expandedArgs = node.arguments.map(
          (a) => ts.visitNode(a, this.visit.bind(this)) as ts.Expression
        );
        const argsChanged = expandedArgs.some((a, i) => a !== node.arguments[i]);
        const result = this.ctx.hygiene.withScope(() => macro.expand(this.ctx, node, expandedArgs));
        if (result === node) {
          return argsChanged
            ? this.ctx.factory.updateCallExpression(
                node,
                node.expression,
                node.typeArguments,
                expandedArgs
              )
            : node;
        }
        if (this.expansionTracker) {
          const expandedText = this.printNodeSafe(result);
          if (expandedText) {
            this.expansionTracker.recordExpansion(
              macroName,
              node,
              this.ctx.sourceFile,
              expandedText
            );
          }
        }
        return preserveSourceMap(result, node);
      }

      const result = this.ctx.hygiene.withScope(() => macro.expand(this.ctx, node, node.arguments));

      // A macro that hands back the call itself (comptime with evaluation
      // switched off in the editor, a macro that reported an error) expanded
      // nothing: recording the call as its own "expansion" made the editor
      // show `= comptime(...)` as if it were a value (PEP-060 item 5).
      if (this.expansionTracker && result !== node) {
        const expandedText = this.printNodeSafe(result);
        if (expandedText) {
          this.expansionTracker.recordExpansion(macroName, node, this.ctx.sourceFile, expandedText);
        }
      }

      if (result === node) {
        return ts.visitEachChild(node, this.visit.bind(this), this.ctx.transformContext);
      }
      return this.visitExpansion(result, node, node);
    } catch (error) {
      this.ctx.reportError(node, `Macro expansion failed: ${error}`);
      return createMacroErrorExpr(
        this.ctx.factory,
        `typesugar: expansion of '${macroName}' failed: ${error}`
      );
    }
  }

  /**
   * What the macro call `call` expanded to, with the macros in it expanded too. `source` is
   * where the code came from: `call`, or the extension call it was rewritten from.
   */
  private visitExpansion(
    expansion: ts.Expression,
    call: ts.CallExpression,
    source: ts.CallExpression
  ): ts.Expression {
    const visit = this.visit.bind(this);
    const leftOut = checkedAsWrittenWith(expansion) ?? leftOutOfData(expansion, call);
    if (!leftOut) {
      return preserveSourceMap(ts.visitNode(expansion, visit) as ts.Expression, source);
    }
    // The call and the expansion have the same other arguments, each visited once.
    const args = call.arguments.map((a) => {
      if (leftOut.plain?.includes(a)) return () => a;
      if (leftOut.unused?.includes(a)) return this.expandLast(a);
      const visited = ts.visitNode(a, visit) as ts.Expression;
      this.preVisitedArgs.set(a, visited);
      return () => visited;
    });
    const value = ts.visitNode(expansion, visit) as ts.Expression;
    this.forgetPreVisitedArgs(call);
    this.keepsMacroCalls = true;
    const { factory } = this.ctx;
    let written: ts.Expression | undefined;
    const keep = () =>
      (written ??= preserveSourceMap(
        factory.updateCallExpression(
          call,
          call.expression,
          call.typeArguments,
          args.map((arg) => arg())
        ),
        source
      ));
    return preserveSourceMap(
      eraseTo(factory, preserveSourceMap(value, source), keep, {
        isAlone: isAloneAt(source),
      }),
      source
    );
  }

  /**
   * `e`, which isn't in the JavaScript, with its macros expanded for the type check: when the rest
   * of the file is done, so that a name, an import or a report of the rest never depends on it.
   */
  private expandLast(e: ts.Expression): () => ts.Expression {
    const scopes = [...this.implicitScopeStack];
    let expanded: ts.Expression | undefined;
    const expand = () => (expanded ??= undoAfter(() => this.expandForCheck(e, scopes)));
    this.leftForLast.push(expand);
    return expand;
  }

  /** Expands what {@link expandLast} left. */
  private expandLeft(): void {
    for (const expand of this.leftForLast) this.onlyChecked.push(expand());
  }

  /**
   * In a transformer and a context of their own: nothing it declares, imports or reports goes into
   * the output, except the names of {@link onlyChecked}, for the checked text. What it registers for
   * the code after it is undone (`undoAfter`).
   */
  private expandForCheck(e: ts.Expression, scopes: ImplicitScope[]): ts.Expression {
    const { program, typeChecker, sourceFile, factory, transformContext, hygiene } = this.ctx;
    const ctx = new MacroContextImpl(
      program,
      typeChecker,
      sourceFile,
      factory,
      transformContext,
      hygiene,
      this.ctx.fileBindingCache,
      false,
      true
    );
    const inner = new MacroTransformer(ctx, false);
    inner.implicitScopeStack = scopes;
    const expanded = ts.visitNode(e, inner.visit.bind(inner)) as ts.Expression;
    inner.expandLeft();
    this.onlyChecked.push(...inner.onlyChecked);
    return expanded;
  }

  /**
   * An extension rewrite's call, `name(value, ...)` for `value.name(...)`,
   * when `name` is an imported expression macro: expanded like any other
   * call to that macro. The rewritten call is synthetic, which the visitor
   * otherwise never expands, so `shape.match(handlers)` stayed a runtime
   * call to `match` (neverthrow case study F12). The callee is the file's own
   * import binding (the rewrite checks it is in scope here), so the macro is
   * resolved by the file's imports, as for any synthetic node. Through a
   * namespace import the callee is `ns.name`: the macro is the export of the
   * module `ns` binds (by symbol, see namespaceMemberMacro). Expanded once:
   * the result is visited as an expansion, never fed back here.
   */
  private expandRewrittenMacroCall(
    result: ts.Expression,
    original: ts.CallExpression
  ): ts.Expression {
    if (!ts.isCallExpression(result)) return result;
    const callee = result.expression;
    let macroName: string;
    let macro: ExpressionMacro | undefined;
    let recordImport: () => void;
    if (ts.isIdentifier(callee)) {
      macroName = callee.text;
      macro = this.resolveMacroFromSymbol(callee, macroName, "expression") as
        | ExpressionMacro
        | undefined;
      recordImport = () => this.recordImportBindingNamed(macroName);
    } else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      macroName = callee.name.text;
      const found = this.namespaceMemberMacro(callee.expression.text, macroName);
      macro = found?.macro;
      recordImport = () => {
        if (found) this.recordMacroImport(found.namespaceSymbol);
      };
    } else {
      return result;
    }
    if (!macro || isMacroOptedOut(this.ctx.sourceFile, original, macro)) return result;
    if (this.verbose) {
      console.log(`[typesugar] Expanding expression macro via extension call: ${macroName}`);
    }
    try {
      const expanded = this.ctx.hygiene.withScope(() =>
        macro.expand(this.ctx, result, result.arguments)
      );
      if (expanded === result) return result;
      // The callee is synthetic, so resolveMacroFromSymbol took the by-name
      // path and never recorded the import; record the file's own import
      // binding here so cleanupMacroImports drops it like it does for a
      // direct `name(value, ...)` call.
      recordImport();
      if (this.expansionTracker) {
        const expandedText = this.printNodeSafe(expanded);
        if (expandedText) {
          this.expansionTracker.recordExpansion(
            macroName,
            original,
            this.ctx.sourceFile,
            expandedText
          );
        }
      }
      return this.visitExpansion(expanded, result, original);
    } catch (error) {
      this.ctx.reportError(original, `Macro expansion failed: ${error}`);
      return createMacroErrorExpr(
        this.ctx.factory,
        `typesugar: expansion of '${macroName}' failed: ${error}`
      );
    }
  }

  /**
   * The expression macro `name` exported by the module that this file's
   * namespace import `qualifier` (`import * as qualifier from "..."`) binds.
   * Resolved by symbol: the namespace binding is a real node of the program's
   * source file, its module's export `name` is looked up through the checker,
   * and that export is resolved to a macro as a direct call's callee is.
   */
  private namespaceMemberMacro(
    qualifier: string,
    name: string
  ): { macro: ExpressionMacro; namespaceSymbol: ts.Symbol } | undefined {
    const checker = this.ctx.typeChecker;
    for (const stmt of this.ctx.sourceFile.statements) {
      if (!ts.isImportDeclaration(stmt)) continue;
      const bindings = stmt.importClause?.namedBindings;
      if (!bindings || !ts.isNamespaceImport(bindings) || bindings.name.text !== qualifier)
        continue;
      if (isSyntheticNode(bindings) || !isNodeInProgram(this.ctx.program, bindings))
        return undefined;
      try {
        const namespaceSymbol = checker.getSymbolAtLocation(bindings.name);
        if (!namespaceSymbol) return undefined;
        const moduleSymbol =
          namespaceSymbol.flags & ts.SymbolFlags.Alias
            ? checker.getAliasedSymbol(namespaceSymbol)
            : namespaceSymbol;
        const exported = checker.tryGetMemberInModuleExports(name, moduleSymbol);
        if (!exported) return undefined;
        const macro = resolveSymbolToMacro(
          checker,
          this.ctx.sourceFile,
          exported,
          name,
          "expression"
        );
        return macro ? { macro: macro as ExpressionMacro, namespaceSymbol } : undefined;
      } catch (error) {
        this.ctx.reportWarning(
          bindings,
          `typesugar could not check whether '${qualifier}.${name}' is a macro ` +
            `(${error}); the extension call is left as a run-time call.`
        );
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * Record the file's named import whose local name is `localName` as a macro
   * import. The specifier is a real node of the program's source file, so the
   * checker is asked about it, never about a synthetic node.
   */
  private recordImportBindingNamed(localName: string): void {
    for (const stmt of this.ctx.sourceFile.statements) {
      if (!ts.isImportDeclaration(stmt)) continue;
      const bindings = stmt.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      const spec = bindings.elements.find((e) => e.name.text === localName);
      if (!spec) continue;
      if (isSyntheticNode(spec) || !isNodeInProgram(this.ctx.program, spec)) return;
      const symbol = this.ctx.typeChecker.getSymbolAtLocation(spec.name);
      if (symbol) this.recordMacroImport(symbol);
      return;
    }
  }

  /**
   * `value.name(...)` where `value` is a value (not a namespace or module
   * import) whose type has no member `name`: never a macro call. The checker
   * has no symbol for a missing member, and macro resolution then falls back
   * to the NAME, so with `match` imported, `shape.match({...})` was expanded
   * as the `match` macro with `shape.match(...)` as its call (neverthrow case
   * study F12). Left alone, the call is an extension call or the checker's
   * "property does not exist". A namespace receiver (`std.match(x)`) and a
   * receiver the checker can't see keep the name-based resolution.
   */
  private isMissingMemberOfValue(access: ts.PropertyAccessExpression): boolean {
    if (isSyntheticNode(access) || !isNodeInProgram(this.ctx.program, access)) return false;
    const checker = this.ctx.typeChecker;
    try {
      if (checker.getSymbolAtLocation(access)) return false;
      let receiver = checker.getSymbolAtLocation(access.expression);
      if (!receiver) return false;
      if (receiver.flags & ts.SymbolFlags.Alias) receiver = checker.getAliasedSymbol(receiver);
      return (receiver.flags & ts.SymbolFlags.Module) === 0;
    } catch (error) {
      this.ctx.reportWarning(
        access,
        `typesugar could not check whether '.${access.name.text}' is a member of its receiver ` +
          `(${error}); resolving it as a macro by name.`
      );
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Chain macro expansion (fluent API support, e.g. match(x).case().then().else())
  // ---------------------------------------------------------------------------

  /**
   * The root call of a fluent chain (`match(x)` in `match(x).case(p).then(r)`):
   * walk down links, calls whose callee is a property of another call. A
   * namespace-qualified root (`std.match(x)`, callee a property of an
   * identifier) is a root, not a link.
   */
  private findChainRoot(node: ts.CallExpression): ts.CallExpression | undefined {
    let current: ts.Expression = node;
    while (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      ts.isCallExpression(current.expression.expression)
    ) {
      current = current.expression.expression;
    }
    return ts.isCallExpression(current) ? current : undefined;
  }

  private isOutermostChainCall(node: ts.CallExpression): boolean {
    const parent = node.parent;
    if (!parent) return true;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.parent &&
      ts.isCallExpression(parent.parent)
    ) {
      return false;
    }
    return true;
  }

  private tryExpandChainMacro(node: ts.CallExpression): ts.Expression | undefined {
    const rootCall = this.findChainRoot(node);
    if (!rootCall) return undefined;

    // `match(x)…` or, through a namespace import, `std.match(x)…`: resolved
    // by the callee's symbol either way.
    const rootCallee = rootCall.expression;
    let macroName: string;
    if (ts.isIdentifier(rootCallee)) {
      macroName = rootCallee.text;
    } else if (
      ts.isPropertyAccessExpression(rootCallee) &&
      ts.isIdentifier(rootCallee.expression)
    ) {
      // `value.match(...)` on a value without that member is an extension
      // call, never a chain root resolved by name (as in
      // tryExpandExpressionMacro).
      if (this.isMissingMemberOfValue(rootCallee)) return undefined;
      macroName = rootCallee.name.text;
    } else {
      return undefined;
    }

    const macro = this.resolveMacroFromSymbol(rootCallee, macroName, "expression") as
      | ExpressionMacro
      | undefined;
    if (!macro?.chainable) return undefined;
    if (isMacroOptedOut(this.ctx.sourceFile, node, macro)) return undefined;

    if (macro.chainable === "first" && node !== rootCall) {
      const { expression: on } = node.expression as ts.PropertyAccessExpression;
      if (on !== rootCall) return undefined;
    } else if (!this.isOutermostChainCall(node)) return undefined;

    if (isInOptedOutScope(this.ctx.sourceFile, node, globalResolutionScope, "macros")) {
      return undefined;
    }

    if (this.verbose) {
      console.log(`[typesugar] Expanding chain macro: ${macroName}`);
    }

    try {
      const result = this.ctx.hygiene.withScope(() =>
        macro.expand(this.ctx, node, Array.from(rootCall.arguments))
      );

      if (this.expansionTracker) {
        const expandedText = this.printNodeSafe(result);
        if (expandedText) {
          this.expansionTracker.recordExpansion(macroName, node, this.ctx.sourceFile, expandedText);
        }
      }

      if (result === (node as ts.Expression)) {
        // The macro has said what is wrong with the chain: its own call isn't expanded again alone.
        const visitInChain = (n: ts.Node): ts.VisitResult<ts.Node | undefined> => {
          const isPart = n === rootCall || (n.pos === node.pos && n.end >= rootCall.end);
          if (!isPart) return this.visit(n);
          const visit = n === rootCall ? this.visit.bind(this) : visitInChain;
          return ts.visitEachChild(n, visit, this.ctx.transformContext);
        };
        return visitInChain(node) as ts.Expression;
      }
      const visited = ts.visitNode(result, this.visit.bind(this)) as ts.Expression;
      return preserveSourceMap(visited, node);
    } catch (error) {
      this.ctx.reportError(node, `Chain macro expansion failed: ${error}`);
      return createMacroErrorExpr(
        this.ctx.factory,
        `typesugar: chain expansion of '${macroName}' failed: ${error}`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Attribute macro expansion (kept here due to decorator update + visit interaction)
  // ---------------------------------------------------------------------------

  /** Records an attribute expansion on `node` in the expansion tracker, when there is one. */
  private attributeExpansionRecorder(
    node: ts.Node
  ): ((macroName: string, expanded: ts.Node) => void) | undefined {
    const tracker = this.expansionTracker;
    if (!tracker) return undefined;
    return (macroName, expanded) => {
      const expandedText = this.printNodeSafe(expanded);
      if (expandedText) {
        tracker.recordExpansion(macroName, node, this.ctx.sourceFile, expandedText);
      }
    };
  }

  private tryExpandAttributeMacros(node: ts.HasDecorators): ts.Node | ts.Node[] | undefined {
    let decorators = ts.getDecorators(node);
    if (!decorators || decorators.length === 0) {
      if (
        ts.isFunctionDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isVariableStatement(node)
      ) {
        const nodeWithModifiers = node as
          | ts.FunctionDeclaration
          | ts.InterfaceDeclaration
          | ts.TypeAliasDeclaration
          | ts.VariableStatement;
        if (nodeWithModifiers.modifiers) {
          const modifierDecorators = nodeWithModifiers.modifiers.filter(
            (m): m is ts.Decorator => m.kind === ts.SyntaxKind.Decorator
          );
          if (modifierDecorators.length > 0) {
            decorators = modifierDecorators as unknown as readonly ts.Decorator[];
          }
        }
      }
    }
    if (!decorators || decorators.length === 0) return undefined;

    if (isInOptedOutScope(this.ctx.sourceFile, decorators[0], globalResolutionScope, "macros")) {
      return undefined;
    }

    // A decorated `const`: the macro's target is its (single) declaration, as
    // for the JSDoc form (tryExpandJSDocMacros); the statement is rebuilt below.
    const asNode = node as ts.Node;
    const varStmt = ts.isVariableStatement(asNode) ? asNode : undefined;
    if (varStmt && varStmt.declarationList.declarations.length !== 1) {
      this.ctx.reportError(
        decorators[0],
        "typesugar: a decorator on a variable statement needs exactly one declaration " +
          "(write `@macro const x = ...;`, one per statement)"
      );
      return undefined;
    }
    const declaration: ts.Node = varStmt ? varStmt.declarationList.declarations[0] : node;

    // The decorators that name a macro, as sources for the shared dispatcher
    // (attribute-dispatch.ts). The others stay.
    const sources = new Map<ts.Decorator, AttributeSource>();
    for (const decorator of decorators) {
      const { macroName, args, identNode } = parseDecorator(decorator);
      const macro =
        identNode && isNodeInProgram(this.ctx.program, identNode)
          ? decoratorMacro(this.ctx.typeChecker, identNode)
          : { name: macroName, isDerive: isDeriveName(macroName) };
      if (!macro) continue;
      sources.set(decorator, {
        macroName: macro.name,
        isDerive: macro.isDerive,
        macro: macro.isDerive ? undefined : this.attributeMacro(macro.name, identNode),
        args,
        identNode,
        decorator,
        reportAt: decorator,
        optOutAt: decorator,
      });
    }
    // With them the macros of its JSDoc tags: a node that a macro rebuilt has no
    // JSDoc to read them from.
    const hasTags = hasJSDocMacroTagsFn(node) && !this.isJSDocExpanded(node);
    if (hasTags) this.markJSDocExpanded(node);
    const tags = hasTags ? jsDocSources(this.ctx, node, [...sources.values()]) : undefined;
    const named = [...(tags?.sources ?? []), ...sources.values()];
    const expansion = expandAttributeSources(
      this.ctx,
      this.verbose,
      declaration,
      declaration,
      named,
      {
        block: named.length > 0 ? this.blockMacroSource(node, named) : undefined,
        accepts: tags?.accepts,
        isFailed: ({ decorator }) => this.failedDecorators.has(decorator),
        markFailed: ({ decorator }) => this.failedDecorators.add(decorator),
        recordExpansion: this.attributeExpansionRecorder(node),
      }
    );
    let currentNode = expansion.target;
    const extraStatements = expansion.extras;
    const attributeExtras = expansion.visitExtras;
    const remainingDecorators = decorators.filter((d) => {
      const source = sources.get(d);
      return !source || expansion.unhandled.includes(source);
    });
    const wasTransformed = expansion.transformed;
    for (const name of tags?.appliedTagNames(expansion) ?? []) this.appliedTagNames.add(name);

    if (!wasTransformed) return undefined;
    reportDecoratorForms(this.ctx, node, expansion.expanded);

    if (varStmt) {
      const f = this.ctx.factory;
      const otherModifiers = (varStmt.modifiers ?? []).filter((m) => !ts.isDecorator(m));
      if (ts.isVariableDeclaration(currentNode)) {
        currentNode = f.updateVariableStatement(
          varStmt,
          [...remainingDecorators, ...otherModifiers],
          f.updateVariableDeclarationList(varStmt.declarationList, [currentNode])
        );
      } else if (!ts.isStatement(currentNode)) {
        this.ctx.reportError(
          decorators[0],
          `typesugar: attribute macro on a const returned a ${ts.SyntaxKind[currentNode.kind]}, ` +
            "expected a VariableDeclaration or a statement"
        );
        return undefined;
      }
    } else if (remainingDecorators.length !== decorators.length) {
      currentNode = updateNodeDecorators(this.ctx.factory, currentNode, remainingDecorators);
    }
    if (expansion.ranBlock) this.implicitLabelApplied.add(currentNode);

    let visited: ts.Node;
    try {
      visited = ts.visitNode(currentNode, this.visit.bind(this)) as ts.Node;
    } catch (error) {
      this.ctx.reportError(node, `Visiting attribute macro result failed: ${error}`);
      visited = ts.visitEachChild(node, this.visit.bind(this), this.ctx.transformContext);
    }
    const mappedNode = preserveSourceMap(visited, node);

    if (extraStatements.length > 0) {
      const visitedExtras: ts.Statement[] = [];
      for (const stmt of extraStatements) {
        if (!attributeExtras.has(stmt)) {
          visitedExtras.push(stmt);
          continue;
        }
        try {
          const v = this.visit(stmt);
          for (const n of Array.isArray(v) ? v : [v]) {
            if (ts.isStatement(n)) visitedExtras.push(n);
          }
        } catch (error) {
          this.ctx.reportError(node, `Visiting attribute macro result failed: ${error}`);
          visitedExtras.push(stmt);
        }
      }
      return [mappedNode, ...visitedExtras];
    }

    return mappedNode;
  }

  /**
   * The macro a decorator names. The bare-name fallback picks among same-named
   * macros of several modules by the file's imports (lookupMacroByName), as
   * every other bare-name site does.
   */
  private attributeMacro(name: string, ident?: ts.Identifier): AttributeMacro | undefined {
    const resolved = ident && this.resolveMacroFromSymbol(ident, ident.text, "attribute");
    return (resolved ?? lookupMacroByName(this.ctx.sourceFile, name, "attribute")) as
      | AttributeMacro
      | undefined;
  }

  // ---------------------------------------------------------------------------
  // Implicit trigger-label attribute macros (e.g. @contract's requires:/ensures:)
  // (kept here due to decorator synthesis + visit interaction, same as above)
  // ---------------------------------------------------------------------------

  /**
   * Implicitly apply a trigger-label attribute macro (e.g. @contract) to a
   * function/method whose body contains a matching labeled block at any depth
   * (`requires:` at the top, `assert:` inside an `if`), as if it were
   * explicitly decorated. The macro decides where each label may stand.
   *
   * This makes the documented contract-block form work without an explicit
   * `@contract` decorator. It only fires when a package registering a macro
   * with matching `triggerLabels` is loaded (e.g. @typesugar/contracts), so
   * ordinary labeled statements are unaffected unless that package is imported.
   */
  private tryExpandImplicitLabelMacro(
    node: ts.FunctionDeclaration | ts.MethodDeclaration
  ): ts.Node | undefined {
    const macro = this.blockMacro(node);
    if (!macro) return undefined;

    if (this.verbose) {
      console.log(`[typesugar] Implicitly applying @${macro.name} via trigger label`);
    }

    const factory = this.ctx.factory;
    const decorator = factory.createDecorator(factory.createIdentifier(macro.name));

    let currentNode: ts.Node;
    try {
      currentNode = this.ctx.hygiene.withScope(() =>
        macro.expand(this.ctx, decorator, node as ts.Declaration, [])
      ) as ts.Node;
      if (Array.isArray(currentNode)) {
        currentNode = currentNode[0];
      }
    } catch (error) {
      this.ctx.reportError(node, `Implicit @${macro.name} expansion failed: ${error}`);
      return undefined;
    }

    this.implicitLabelApplied.add(currentNode);

    let visited: ts.Node;
    try {
      visited = ts.visitNode(currentNode, this.visit.bind(this)) as ts.Node;
    } catch (error) {
      this.ctx.reportError(node, `Visiting implicit @${macro.name} result failed: ${error}`);
      visited = ts.visitEachChild(node, this.visit.bind(this), this.ctx.transformContext);
    }
    const mapped = preserveSourceMap(visited, node);

    if (this.expansionTracker) {
      const expandedText = this.printNodeSafe(mapped);
      if (expandedText) {
        this.expansionTracker.recordExpansion(macro.name, node, this.ctx.sourceFile, expandedText);
      }
    }

    return mapped;
  }

  /** The macro of a function's contract block, unless it ran. `named` are the function's own. */
  private blockMacro(
    node: ts.FunctionDeclaration | ts.MethodDeclaration,
    named: readonly AttributeSource[] = []
  ): AttributeMacro | undefined {
    const body = node.body;
    if (!body) return undefined;
    const original = ts.getOriginalNode(node);
    if (this.implicitLabelApplied.has(node) || this.implicitLabelApplied.has(original)) {
      return undefined;
    }
    // A macro that rebuilt the function left its labels in it.
    const isHinted = this.labelsHinted.has(original);
    this.labelsHinted.add(original);

    // Find the first labeled statement of the function whose label the file's
    // imports bind to a trigger-label attribute macro (PEP-066 §6). Only
    // contract-block-shaped bodies qualify (`label: { ... }` or
    // `label: (result) => { ... }`), so ordinary loop/break labels like
    // `requires: for (...)` are never hijacked.
    let macro: AttributeMacro | undefined;
    const hintedUnactivated = new Set<AttributeMacro>();
    for (const stmt of labeledStatementsIn(body)) {
      const activated = getActivatedTriggerLabel(this.ctx, stmt);
      if (activated) {
        macro = activated.macro;
        break;
      }
      // Not imported. Keep scanning (a later label may be imported), but
      // hint at most once per macro (a `requires:`/`ensures:` pair is one
      // missing import). An explicit `/** @contract */` tag is its own
      // opt-in (the JSDoc dispatch applies the macro), so no hint. Nor for a
      // decorator that names it.
      if (isHinted) continue;
      const offers = unimportedTriggerLabelOffers(this.ctx, stmt).filter(
        (m) =>
          !hintedUnactivated.has(m) &&
          !named.some((source) => source.macro === m) &&
          !ts.getJSDocTags(node).some((t) => t.tagName.text === m.name && isJSDocTagAtLineStart(t))
      );
      if (offers.length > 0) {
        for (const m of offers) hintedUnactivated.add(m);
        emitLabelSyntaxNotActivatedHint(this.ctx, stmt, stmt.label.text, offers);
      }
    }
    if (!macro) return undefined;

    if (isInOptedOutScope(this.ctx.sourceFile, node, globalResolutionScope, "macros")) {
      return undefined;
    }
    return macro;
  }

  /**
   * The macro of `node`'s contract block, as a source to dispatch with the
   * macros of its tags and decorators (`named`), which may have to run after it.
   */
  private blockMacroSource(
    node: ts.Node,
    named?: readonly AttributeSource[]
  ): AttributeSource | undefined {
    if (!ts.isFunctionDeclaration(node) && !ts.isMethodDeclaration(node)) return undefined;
    const macro = this.blockMacro(node, named);
    if (!macro) return undefined;
    const { factory } = this.ctx;
    return {
      macroName: macro.name,
      isDerive: false,
      macro,
      args: [],
      decorator: factory.createDecorator(factory.createIdentifier(macro.name)),
      reportAt: node,
      optOutAt: node,
    };
  }
}

// Export the MacroTransformer class
export { MacroTransformer };
