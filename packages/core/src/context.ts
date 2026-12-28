/**
 * MacroContext Implementation - Provides utilities for macro expansion
 */

import * as ts from "typescript";
import { isConstVariable, skipWrappers } from "./assignment-targets.js";
import { COMPTIME, ConstReads } from "./const-reads.js";
import { createCodePrinter } from "./code-printer.js";
import { MacroContext, ComptimeValue, MacroDiagnostic } from "./types.js";
import { HygieneContext, globalHygiene, FileBindingCache } from "./hygiene.js";
import { recordFileDependency, recordNotCacheable } from "./file-dependencies.js";
import {
  cloneNodeDeep,
  forEachDescendant,
  isSyntheticNode,
  hasSourceText,
  numberToExpression,
  bigintToExpression,
  propertyNameFor,
} from "./ast-utils.js";
import { sourceTextOf } from "./source-text.js";
import { noteUsedBinding } from "./used-bindings.js";
import {
  DiagnosticBuilder,
  type DiagnosticDescriptor,
  richToLegacyDiagnostic,
} from "./diagnostics.js";
import { globalResolutionScope } from "./resolution-scope.js";
import type { LabelBinding } from "./label-scope.js";

/** Deep enough for a helper function, and well inside the JavaScript stack. */
const MAX_CALL_DEPTH = 200;

/** Expressions worked out for one `evaluate`: a second or two, for a helper that calls itself twice. */
const MAX_STEPS = 1_000_000;

function cannotEvaluate(what: string): ComptimeValue {
  return { kind: "error", message: `Cannot evaluate ${what} at compile time` };
}

function cannotResolve(name: string, why: string): ComptimeValue {
  return { kind: "error", message: `Cannot resolve identifier '${name}' at compile time: ${why}` };
}

/** The first error inside a value: an object holds one for each member that isn't known. */
function errorIn(
  value: ComptimeValue,
  visited = new Set<ComptimeValue>()
): ComptimeValue | undefined {
  if (value.kind === "error") return value;
  if (visited.has(value)) return undefined;
  visited.add(value);
  const parts =
    value.kind === "array"
      ? value.elements
      : value.kind === "object"
        ? value.properties.values()
        : [];
  for (const part of parts) {
    const error = errorIn(part, visited);
    if (error) return error;
  }
  return undefined;
}

function declaresVar(body: ts.ConciseBody): boolean {
  let found = false;
  forEachDescendant(body, (node) => {
    if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
      found = true;
    }
    return !found && !ts.isFunctionLike(node);
  });
  return found;
}

/** The JavaScript value of a primitive, or undefined for anything else. */
function primitiveOf(value: ComptimeValue): { value: unknown } | undefined {
  switch (value.kind) {
    case "number":
    case "string":
    case "boolean":
    case "bigint":
      return value;
    case "null":
      return { value: null };
    case "undefined":
      return { value: undefined };
    default:
      return undefined;
  }
}

/** An optional numeric argument: undefined when left out, null when it isn't a number. */
function optionalNumber(value: ComptimeValue | undefined): number | undefined | null {
  if (!value || value.kind === "undefined") return undefined;
  return value.kind === "number" ? value.value : null;
}

export class MacroContextImpl implements MacroContext {
  private diagnostics: MacroDiagnostic[] = [];
  private scope: Map<string, ComptimeValue> = new Map();

  /** The scope of code in no function. Nothing is added to it. */
  private readonly outsideFunctions = this.scope;
  private _emittedShortNames: Set<string> = new Set();

  /**
   * Shared printer instance for node-to-string conversion.
   * Creating a printer is expensive; reuse across the lifetime of the context.
   */
  private _printer: ts.Printer | undefined;

  /** Hygiene context for scoped identifier generation */
  public readonly hygiene: HygieneContext;

  /**
   * File binding cache for reference hygiene.
   * Built lazily on first safeRef() call.
   */
  private _fileBindingCache: FileBindingCache | undefined;

  /** Whether verbose logging is enabled for hygiene */
  private _verbose: boolean;

  constructor(
    public readonly program: ts.Program,
    public readonly typeChecker: ts.TypeChecker,
    public readonly sourceFile: ts.SourceFile,
    public readonly factory: ts.NodeFactory,
    public readonly transformContext: ts.TransformationContext,
    hygiene?: HygieneContext,
    fileBindingCache?: FileBindingCache,
    verbose = false,
    public readonly isOnlyChecked = false
  ) {
    this.hygiene = hygiene ?? globalHygiene;
    this._fileBindingCache = fileBindingCache;
    this._verbose = verbose;
  }

  /**
   * Get the file binding cache, creating it lazily if needed.
   */
  get fileBindingCache(): FileBindingCache {
    if (!this._fileBindingCache) {
      this._fileBindingCache = new FileBindingCache(this.sourceFile, this._verbose);
    }
    return this._fileBindingCache;
  }

  /**
   * Set the file binding cache (used by transformer to share across contexts).
   */
  setFileBindingCache(cache: FileBindingCache): void {
    this._fileBindingCache = cache;
  }

  /** Lazily-created shared printer instance */
  get printer(): ts.Printer {
    return (this._printer ??= createCodePrinter({
      newLine: ts.NewLineKind.LineFeed,
    }));
  }

  // -------------------------------------------------------------------------
  // Tree-Shaking Annotations
  // -------------------------------------------------------------------------

  markPure<T extends ts.Node>(node: T): T {
    ts.addSyntheticLeadingComment(node, ts.SyntaxKind.MultiLineCommentTrivia, "#__PURE__", false);
    return node;
  }

  // -------------------------------------------------------------------------
  // Node Creation Utilities
  // -------------------------------------------------------------------------

  createIdentifier(name: string): ts.Identifier {
    return this.factory.createIdentifier(name);
  }

  createNumericLiteral(value: number): ts.NumericLiteral {
    return this.factory.createNumericLiteral(value);
  }

  createStringLiteral(value: string): ts.StringLiteral {
    return this.factory.createStringLiteral(value);
  }

  createBooleanLiteral(value: boolean): ts.Expression {
    return value ? this.factory.createTrue() : this.factory.createFalse();
  }

  createArrayLiteral(elements: ts.Expression[]): ts.ArrayLiteralExpression {
    return this.factory.createArrayLiteralExpression(elements);
  }

  createObjectLiteral(
    properties: Array<{ name: string; value: ts.Expression }>
  ): ts.ObjectLiteralExpression {
    const propAssignments = properties.map(({ name, value }) =>
      this.factory.createPropertyAssignment(propertyNameFor(this.factory, name), value)
    );
    return this.factory.createObjectLiteralExpression(propAssignments, true);
  }

  parseExpression(code: string): ts.Expression {
    // Create a temporary source file to parse the expression
    const tempSource = ts.createSourceFile(
      "__macro_temp__.ts",
      `const __expr__ = ${code};`,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );

    // Check for parse errors
    const diags = (tempSource as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
    if (diags && diags.length > 0) {
      throw new Error(`Failed to parse expression: ${code}`);
    }

    // Extract the expression from the variable declaration. Require exactly
    // one statement with exactly one declarator: otherwise `a, b` (two
    // declarators) or `x; sideEffect()` (two statements) would silently lose
    // everything after the first part (deep review core #29). Trailing empty
    // statements (`expr;`) are fine.
    const nonEmpty = tempSource.statements.filter((st) => !ts.isEmptyStatement(st));
    const statement = nonEmpty[0];
    if (nonEmpty.length === 1 && ts.isVariableStatement(statement)) {
      const decls = statement.declarationList.declarations;
      const declaration = decls[0];
      if (decls.length === 1 && declaration.initializer) {
        // A synthesized copy (positions -1, tokens and lists included), so the
        // printer generates fresh text instead of reading the temp file's,
        // and TypeScript's emit resolver doesn't take it for a parse-tree
        // node of the program (it resolved names on the temp file's nodes and
        // queued "Cannot find name" at position -1 — audit F20).
        return cloneNodeDeep(declaration.initializer);
      }
    }

    throw new Error(`Failed to parse expression: ${code}`);
  }

  parseStatements(code: string): ts.Statement[] {
    const tempSource = ts.createSourceFile(
      "__macro_temp__.ts",
      code,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );
    // The parser recovers from errors; returning its recovery would emit
    // broken JS with no diagnostic pointing at the macro. Throw instead — the
    // transformer's expansion catch turns it into a visible macro error
    // (deep review core #29).
    const diags = (tempSource as unknown as { parseDiagnostics?: ts.Diagnostic[] })
      .parseDiagnostics;
    if (diags && diags.length > 0) {
      const first = ts.flattenDiagnosticMessageText(diags[0].messageText, "\n");
      throw new Error(`Failed to parse statements (${first}): ${code}`);
    }
    // Synthesized copies, as in parseExpression.
    return Array.from(tempSource.statements).map((stmt) => cloneNodeDeep(stmt));
  }

  // -------------------------------------------------------------------------
  // Type Utilities
  // -------------------------------------------------------------------------

  getTypeOf(node: ts.Node): ts.Type {
    return this.typeChecker.getTypeAtLocation(node);
  }

  getTypeString(node: ts.Node): string {
    const type = this.getTypeOf(node);
    return this.typeChecker.typeToString(type);
  }

  isAssignableTo(source: ts.Type, target: ts.Type): boolean {
    return this.typeChecker.isTypeAssignableTo(source, target);
  }

  getPropertiesOfType(type: ts.Type): ts.Symbol[] {
    return this.typeChecker.getPropertiesOfType(type);
  }

  getSymbol(node: ts.Node): ts.Symbol | undefined {
    return this.typeChecker.getSymbolAtLocation(node);
  }

  // -------------------------------------------------------------------------
  // Type Confidence
  // -------------------------------------------------------------------------

  isTypeReliable(type: ts.Type): boolean {
    if (type.flags & ts.TypeFlags.Any) {
      return false;
    }
    if (type.flags & ts.TypeFlags.Never) {
      return false;
    }
    return true;
  }

  assertTypeReliable(node: ts.Node, purpose: string): ts.Type | null {
    const type = this.typeChecker.getTypeAtLocation(node);
    if (!this.isTypeReliable(type)) {
      const nodeText = hasSourceText(node)
        ? sourceTextOf(node, this.sourceFile)
        : this.printer.printNode(ts.EmitHint.Expression, node, this.sourceFile);
      // A macro-generated node has no type in the Program the checker was
      // built from, so "fix upstream type errors" would send the user hunting
      // for errors that don't exist (deep review core #48).
      const synthetic = isSyntheticNode(node) || !ts.getParseTreeNode(node);
      this.reportWarning(
        node,
        synthetic
          ? `typesugar skipped ${purpose} because '${nodeText}' is macro-generated code the type checker cannot see.`
          : `typesugar skipped ${purpose} because the type of '${nodeText}' could not be resolved. Fix upstream type errors first.`
      );
      return null;
    }
    return type;
  }

  // -------------------------------------------------------------------------
  // Diagnostics
  // -------------------------------------------------------------------------

  reportError(node: ts.Node, message: string): void {
    this.diagnostics.push({
      severity: "error",
      message,
      node,
    });
  }

  reportWarning(node: ts.Node, message: string): void {
    this.diagnostics.push({
      severity: "warning",
      message,
      node,
    });
  }

  diagnostic(descriptor: DiagnosticDescriptor): DiagnosticBuilder {
    return new DiagnosticBuilder(descriptor, this.sourceFile, (rich) => {
      const legacy = richToLegacyDiagnostic(rich);
      this.diagnostics.push({
        severity: legacy.severity,
        message: legacy.message,
        node: legacy.node,
        suggestion: legacy.suggestion,
        data: legacy.data,
      });
    });
  }

  getDiagnostics(): MacroDiagnostic[] {
    return [...this.diagnostics];
  }

  addDependency(absolutePath: string): void {
    recordFileDependency(absolutePath);
  }

  doNotCache(reason: string): void {
    recordNotCacheable(reason);
  }

  clearDiagnostics(): void {
    this.diagnostics = [];
  }

  // -------------------------------------------------------------------------
  // Compile-Time Evaluation
  // -------------------------------------------------------------------------

  evaluate(node: ts.Node): ComptimeValue {
    const outer = this.evaluatedRoot;
    this.evaluatedRoot = ts.getParseTreeNode(node);
    try {
      const value = this.evaluateNode(node);
      return errorIn(value) ?? value;
    } catch (e) {
      if (e instanceof RangeError) return cannotEvaluate("an expression this deep");
      throw e;
    } finally {
      this.evaluatedRoot = outer;
      // They may count only for this expression, whose own uses of a constant are exempt.
      if (!outer) {
        this.constValues.clear();
        this.steps = 0;
      }
    }
  }

  isComptime(node: ts.Node): boolean {
    try {
      return this.isComptimeNode(node, new Map());
    } catch (e) {
      if (e instanceof RangeError) return false;
      throw e;
    }
  }

  /** `constants` holds the answer for each constant met; false while it is being worked out. */
  private isComptimeNode(node: ts.Node, constants: Map<ts.Node, boolean>): boolean {
    node = skipWrappers(node as ts.Expression);
    const all = (...nodes: ts.Node[]): boolean =>
      nodes.every((n) => this.isComptimeNode(n, constants));

    if (ts.isNumericLiteral(node) || ts.isStringLiteralLike(node)) return true;
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      return true;
    }
    if (ts.isArrayLiteralExpression(node)) return all(...node.elements);
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.every(
        (p) =>
          ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && all(p.initializer)
      );
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      const isAssignment =
        op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
      return !isAssignment && op !== ts.SyntaxKind.CommaToken && all(node.left, node.right);
    }
    if (ts.isPrefixUnaryExpression(node)) {
      return (
        node.operator !== ts.SyntaxKind.PlusPlusToken &&
        node.operator !== ts.SyntaxKind.MinusMinusToken &&
        all(node.operand)
      );
    }
    if (ts.isConditionalExpression(node)) {
      return all(node.condition, node.whenTrue, node.whenFalse);
    }

    // Identifiers are comptime only if they refer to const values
    if (ts.isIdentifier(node)) {
      const declaration = this.symbolOf(node)?.valueDeclaration;
      if (!declaration || !ts.isVariableDeclaration(declaration)) return false;
      if (!isConstVariable(declaration) || !declaration.initializer) return false;
      let known = constants.get(declaration);
      if (known === undefined) {
        constants.set(declaration, false);
        known = all(declaration.initializer);
        constants.set(declaration, known);
      }
      return known;
    }

    return false;
  }

  private _constReads: ConstReads | undefined;
  private get constReads(): ConstReads {
    return (this._constReads ??= new ConstReads(this.program));
  }

  /** The expression `evaluate` was asked for, in the source. */
  private evaluatedRoot: ts.Node | undefined;

  /** Constants whose initializers are being evaluated. */
  private readonly evaluatingConsts = new Set<ts.Symbol>();

  /** The constants this evaluation has worked out. Errors aren't kept: they can depend on where they were met. */
  private readonly constValues = new Map<ts.Symbol, ComptimeValue>();

  /** How many expressions this evaluation has worked out. */
  private steps = 0;

  /** How many compile-time function calls are in progress. */
  private callDepth = 0;

  /**
   * The value of `node`, or an error for anything not modelled here: a caller
   * trusts a value, so skipping a part of the expression would give a wrong one.
   */
  private evaluateNode(node: ts.Node): ComptimeValue {
    if (++this.steps > MAX_STEPS) return cannotEvaluate("an expression that takes this many steps");
    node = skipWrappers(node as ts.Expression);
    // Numeric literals
    if (ts.isNumericLiteral(node)) {
      return { kind: "number", value: parseFloat(node.text) };
    }

    // String literals
    if (ts.isStringLiteral(node)) {
      return { kind: "string", value: node.text };
    }

    // Boolean literals
    if (node.kind === ts.SyntaxKind.TrueKeyword) {
      return { kind: "boolean", value: true };
    }
    if (node.kind === ts.SyntaxKind.FalseKeyword) {
      return { kind: "boolean", value: false };
    }

    // Null/undefined
    if (node.kind === ts.SyntaxKind.NullKeyword) {
      return { kind: "null" };
    }
    if (node.kind === ts.SyntaxKind.UndefinedKeyword) {
      return { kind: "undefined" };
    }

    // Array literals
    if (ts.isArrayLiteralExpression(node)) {
      const elements = node.elements.map((e) => this.evaluateNode(e));
      const hasError = elements.find((e) => e.kind === "error");
      if (hasError) return hasError;
      return { kind: "array", elements };
    }

    // Object literals
    if (ts.isObjectLiteralExpression(node)) {
      return this.evaluateObjectLiteral(node);
    }

    if (ts.isIdentifier(node)) {
      return this.evaluateName(node, this.symbolOf(node));
    }

    // Property access — handle .length, .includes(), etc. on known values
    if (ts.isPropertyAccessExpression(node)) {
      const prop = node.name.text;

      // Well-known globals must be checked BEFORE evaluating the expression,
      // since globals like `Math` aren't const declarations and would fail resolution.
      if (
        ts.isIdentifier(node.expression) &&
        !this.scope.has(node.expression.text) &&
        this.constReads.isGlobal(node.expression, "Math")
      ) {
        const mathProps: Record<string, number> = {
          PI: Math.PI,
          E: Math.E,
          LN2: Math.LN2,
          LN10: Math.LN10,
          LOG2E: Math.LOG2E,
          LOG10E: Math.LOG10E,
          SQRT2: Math.SQRT2,
          SQRT1_2: Math.SQRT1_2,
        };
        if (Object.hasOwn(mathProps, prop)) return { kind: "number", value: mathProps[prop] };
        const mathFns: Record<string, (...args: number[]) => number> = {
          abs: Math.abs,
          ceil: Math.ceil,
          floor: Math.floor,
          round: Math.round,
          sqrt: Math.sqrt,
          pow: Math.pow,
          min: Math.min,
          max: Math.max,
          sign: Math.sign,
          trunc: Math.trunc,
          log: Math.log,
          log2: Math.log2,
          log10: Math.log10,
        };
        if (Object.hasOwn(mathFns, prop)) {
          const fn = mathFns[prop];
          return {
            kind: "function",
            fn: (...args: ComptimeValue[]) => {
              const nums: number[] = [];
              for (const arg of args) {
                if (arg.kind !== "number") return cannotEvaluate(`Math.${prop} of ${arg.kind}`);
                nums.push(arg.value);
              }
              return { kind: "number" as const, value: fn(...nums) };
            },
          };
        }
      }

      const obj = this.evaluateNode(node.expression);
      if (obj.kind === "error") return obj;

      if (obj.kind === "string") {
        if (prop === "length") return { kind: "number", value: obj.value.length };
        if (prop === "trim")
          return {
            kind: "function",
            fn: () => ({ kind: "string" as const, value: obj.value.trim() }),
          };
        if (prop === "toUpperCase")
          return {
            kind: "function",
            fn: () => ({ kind: "string" as const, value: obj.value.toUpperCase() }),
          };
        if (prop === "toLowerCase")
          return {
            kind: "function",
            fn: () => ({ kind: "string" as const, value: obj.value.toLowerCase() }),
          };
        if (prop === "startsWith" || prop === "endsWith" || prop === "includes")
          return {
            kind: "function",
            fn: (search, position) => {
              const at = optionalNumber(position);
              if (search?.kind !== "string" || at === null) {
                return cannotEvaluate(`these arguments of ${prop}`);
              }
              return { kind: "boolean", value: obj.value[prop](search.value, at) };
            },
          };
      }

      if (obj.kind === "array") {
        if (prop === "length") return { kind: "number", value: obj.elements.length };
        if (prop === "includes")
          return {
            kind: "function",
            fn: (search, position) => {
              const from = optionalNumber(position);
              const wanted = primitiveOf(search ?? { kind: "undefined" });
              if (!wanted || from === null) return cannotEvaluate("these arguments of includes");
              // An object or array is never equal to a primitive.
              const values = obj.elements.map((e) => (primitiveOf(e) ?? { value: e }).value);
              return { kind: "boolean", value: values.includes(wanted.value, from) };
            },
          };
      }

      if (obj.kind === "object") {
        const val = obj.properties.get(prop);
        if (val) return val;
      }

      return {
        kind: "error",
        message: `Cannot access property '${prop}' on ${obj.kind} at compile time`,
      };
    }

    // Element access — handle array[0], obj["key"]
    if (ts.isElementAccessExpression(node)) {
      const obj = this.evaluateNode(node.expression);
      if (obj.kind === "error") return obj;
      const idx = this.evaluateNode(node.argumentExpression);
      if (idx.kind === "error") return idx;

      if (obj.kind === "array" && idx.kind === "number") {
        return obj.elements[idx.value] ?? { kind: "undefined" };
      }

      if (obj.kind === "object" && idx.kind === "string") {
        const value = obj.properties.get(idx.value);
        if (value) return value;
        // `o["toString"]` is inherited, not missing.
        if (!(idx.value in Object.prototype)) return { kind: "undefined" };
      }

      return {
        kind: "error",
        message: `Cannot index ${obj.kind} with ${idx.kind} at compile time`,
      };
    }

    // Binary expressions
    if (ts.isBinaryExpression(node)) {
      return this.evaluateBinaryExpression(node);
    }

    // Prefix unary expressions
    if (ts.isPrefixUnaryExpression(node)) {
      return this.evaluatePrefixUnary(node);
    }

    // Conditional expressions (ternary)
    if (ts.isConditionalExpression(node)) {
      const condition = this.evaluateNode(node.condition);
      if (condition.kind === "error") return condition;
      const condValue = this.comptimeToBoolean(condition);
      if (condValue === null) {
        return { kind: "error", message: "Cannot convert to boolean" };
      }
      return condValue ? this.evaluateNode(node.whenTrue) : this.evaluateNode(node.whenFalse);
    }

    // Template literals (simple case)
    if (ts.isTemplateExpression(node)) {
      let result = node.head.text;
      for (const span of node.templateSpans) {
        const value = this.evaluateNode(span.expression);
        if (value.kind === "error") return value;
        const text = this.comptimeToString(value);
        if (text === null) return cannotEvaluate(`the text of a ${value.kind}`);
        result += text + span.literal.text;
      }
      return { kind: "string", value: result };
    }

    if (ts.isNoSubstitutionTemplateLiteral(node)) {
      return { kind: "string", value: node.text };
    }

    // Arrow functions - return as function value for later evaluation
    if (ts.isArrowFunction(node)) {
      // Lexical scope: capture the bindings visible where the arrow is
      // DEFINED, not whatever `this.scope` holds when it is later called
      // (deep review core #45).
      // By reference: a later declaration of that block is visible in the body.
      const definitionScope = this.scope;
      return {
        kind: "function",
        fn: (...args: ComptimeValue[]) => this.callArrow(node, definitionScope, args),
      };
    }

    // typeof expressions — map comptime value kind to JS typeof string
    if (ts.isTypeOfExpression(node)) {
      const operand = this.evaluateNode(node.expression);
      if (operand.kind === "error") return operand;
      const typeMap: Record<string, string> = {
        number: "number",
        string: "string",
        boolean: "boolean",
        bigint: "bigint",
        function: "function",
        null: "object",
        undefined: "undefined",
        array: "object",
        object: "object",
      };
      const result = typeMap[operand.kind];
      if (result) return { kind: "string", value: result };
      return { kind: "error", message: `Cannot determine typeof for ${operand.kind}` };
    }

    // Call expressions - evaluate function calls at compile time
    if (ts.isCallExpression(node)) {
      // Recognise comptime(() => expr) — evaluate the inner function immediately
      if (
        ts.isIdentifier(node.expression) &&
        node.arguments.length === 1 &&
        ts.isArrowFunction(node.arguments[0]) &&
        this.isComptimeMacro(node.expression)
      ) {
        return this.callArrow(node.arguments[0], this.scope, []);
      }

      const fn = this.evaluateNode(node.expression);
      if (fn.kind === "function") {
        const args = node.arguments.map((a) => this.evaluateNode(a));
        const errorArg = args.find((a) => a.kind === "error");
        if (errorArg) return errorArg;
        return fn.fn(...args);
      }
      if (fn.kind === "error") return fn;
    }

    return {
      kind: "error",
      message: `Cannot evaluate node of kind ${ts.SyntaxKind[node.kind]} at compile time`,
    };
  }

  /**
   * An unknown member stays in the object as an error, so the others can still
   * be read; `evaluate` returns the error if it is part of the result.
   */
  private evaluateObjectLiteral(node: ts.ObjectLiteralExpression): ComptimeValue {
    const properties = new Map<string, ComptimeValue>();
    for (const prop of node.properties) {
      if (ts.isSpreadAssignment(prop)) {
        const spread = this.evaluateNode(prop.expression);
        if (spread.kind === "error") return spread;
        if (spread.kind === "object") {
          for (const [key, value] of spread.properties) properties.set(key, value);
        } else if (!primitiveOf(spread) || spread.kind === "string") {
          return cannotEvaluate(`the spread of a ${spread.kind}`);
        }
        continue;
      }

      let value: ComptimeValue;
      if (ts.isPropertyAssignment(prop)) {
        value = this.evaluateNode(prop.initializer);
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        const real = ts.getParseTreeNode(prop);
        value = this.evaluateName(
          prop.name,
          real && this.typeChecker.getShorthandAssignmentValueSymbol(real)
        );
      } else if (ts.isAccessor(prop) && this.scope !== this.outsideFunctions) {
        // Reading it may change what the other members hold, through `this` or a local.
        return cannotEvaluate("an accessor of an object made in a function");
      } else {
        value = cannotEvaluate("a method or accessor");
      }
      const key = this.evaluatePropertyName(prop.name);
      if (typeof key !== "string") return key;
      // Written into a literal, this key sets the prototype instead.
      if (key === "__proto__") return cannotEvaluate("a __proto__ property");
      properties.set(key, value);
    }
    return { kind: "object", properties };
  }

  private evaluatePropertyName(name: ts.PropertyName): string | ComptimeValue {
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
    if (ts.isNumericLiteral(name)) return String(Number(name.text));
    if (ts.isComputedPropertyName(name)) {
      const key = this.evaluateNode(name.expression);
      if (key.kind === "string") return key.value;
      if (key.kind === "number") return String(key.value);
      return key.kind === "error" ? key : cannotEvaluate(`a ${key.kind} as a property name`);
    }
    return cannotEvaluate("this property name");
  }

  /** The value `name` refers to: a parameter or local of the running function, or a constant. */
  private evaluateName(name: ts.Identifier, symbol: ts.Symbol | undefined): ComptimeValue {
    const local = this.scope.get(name.text);
    if (local) return local;

    if (!symbol?.declarations?.length) {
      return name.text === "undefined"
        ? { kind: "undefined" }
        : cannotResolve(name.text, "it has no declaration here");
    }
    const declaration = symbol.valueDeclaration;
    const isConstant =
      declaration &&
      (ts.isEnumMember(declaration) ||
        (ts.isVariableDeclaration(declaration) && isConstVariable(declaration)));
    if (!isConstant || !declaration.initializer) {
      return cannotResolve(name.text, "it isn't a constant with a value in this file");
    }
    const known = this.constValues.get(symbol);
    if (known) return known;
    const value = this.evaluateInitializer(symbol, declaration.initializer);
    if (value.kind === "error") return value;

    if (value.kind === "array" || value.kind === "object") {
      const why = this.constReads.whyUnknown(
        declaration as Parameters<ConstReads["whyUnknown"]>[0],
        value,
        this.evaluatedRoot
      );
      if (why) return cannotResolve(name.text, why);
    }
    this.constValues.set(symbol, value);
    return value;
  }

  private evaluateInitializer(symbol: ts.Symbol, initializer: ts.Expression): ComptimeValue {
    if (this.evaluatingConsts.has(symbol)) {
      return cannotResolve(symbol.name, "its value depends on itself");
    }
    // It sees its own scope, not the running function's parameters.
    const savedScope = this.scope;
    this.scope = this.outsideFunctions;
    this.evaluatingConsts.add(symbol);
    try {
      return this.evaluateNode(initializer);
    } finally {
      this.evaluatingConsts.delete(symbol);
      this.scope = savedScope;
    }
  }

  private symbolOf(name: ts.Identifier): ts.Symbol | undefined {
    const real = ts.getParseTreeNode(name);
    return real && this.typeChecker.getSymbolAtLocation(real);
  }

  /** Whether `name` is the `comptime` macro. An undeclared name can be nothing else. */
  private isComptimeMacro(name: ts.Identifier): boolean {
    if (this.scope.has(name.text)) return false;
    const real = ts.getParseTreeNode(name) as ts.Identifier | undefined;
    if (!real || !this.typeChecker.getSymbolAtLocation(real)) return name.text === "comptime";
    return this.constReads.isMacro(real, COMPTIME);
  }

  private callArrow(
    arrow: ts.ArrowFunction,
    definitionScope: ReadonlyMap<string, ComptimeValue>,
    args: readonly ComptimeValue[]
  ): ComptimeValue {
    if (arrow.modifiers?.length) return cannotEvaluate("an async function");
    if (this.callDepth >= MAX_CALL_DEPTH) return cannotEvaluate("a call this deep");
    // A var belongs to the whole function, wherever it stands and whether or not it runs.
    if (declaresVar(arrow.body)) return cannotEvaluate("a function with a var");
    const savedScope = this.scope;
    this.scope = new Map(definitionScope);
    this.callDepth++;
    try {
      for (const { name } of arrow.parameters) {
        if (!ts.isIdentifier(name)) return cannotEvaluate("a destructured parameter");
        this.scope.set(name.text, cannotResolve(name.text, "it has no value yet"));
      }
      for (const [i, parameter] of arrow.parameters.entries()) {
        let value: ComptimeValue = parameter.dotDotDotToken
          ? { kind: "array", elements: args.slice(i) }
          : (args[i] ?? { kind: "undefined" });
        if (value.kind === "undefined" && parameter.initializer) {
          value = this.evaluateNode(parameter.initializer);
          if (value.kind === "error") return value;
        }
        this.scope.set((parameter.name as ts.Identifier).text, value);
      }
      if (!ts.isBlock(arrow.body)) return this.evaluateNode(arrow.body);
      return this.runStatements(arrow.body.statements) ?? { kind: "undefined" };
    } finally {
      this.callDepth--;
      this.scope = savedScope;
    }
  }

  /** Run a block: the returned value, an error, or undefined when it runs off the end. */
  private runStatements(statements: readonly ts.Statement[]): ComptimeValue | undefined {
    const savedScope = this.scope;
    this.scope = new Map(savedScope);
    try {
      // The block's own names hide outer ones from its first line on.
      for (const statement of statements) {
        const names = ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.map((d) => d.name)
          : (ts.isFunctionDeclaration(statement) ||
                ts.isClassDeclaration(statement) ||
                ts.isEnumDeclaration(statement)) &&
              statement.name
            ? [statement.name]
            : [];
        for (const name of names) {
          if (!ts.isIdentifier(name)) return cannotEvaluate("a destructured variable");
          this.scope.set(name.text, cannotResolve(name.text, "it has no value yet"));
        }
      }
      for (const statement of statements) {
        const result = this.runStatement(statement);
        if (result) return result;
      }
      return undefined;
    } finally {
      this.scope = savedScope;
    }
  }

  private runStatement(statement: ts.Statement): ComptimeValue | undefined {
    if (ts.isReturnStatement(statement)) {
      return statement.expression ? this.evaluateNode(statement.expression) : { kind: "undefined" };
    }
    if (ts.isExpressionStatement(statement)) {
      const result = this.evaluateNode(statement.expression);
      return result.kind === "error" ? result : undefined;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const value: ComptimeValue = declaration.initializer
          ? this.evaluateNode(declaration.initializer)
          : { kind: "undefined" };
        if (value.kind === "error") return value;
        if (ts.isIdentifier(declaration.name)) this.scope.set(declaration.name.text, value);
      }
      return undefined;
    }
    if (ts.isIfStatement(statement)) {
      const condition = this.evaluateNode(statement.expression);
      if (condition.kind === "error") return condition;
      const holds = this.comptimeToBoolean(condition);
      if (holds === null) return cannotEvaluate("this condition");
      const branch = holds ? statement.thenStatement : statement.elseStatement;
      return branch && this.runStatement(branch);
    }
    if (ts.isBlock(statement)) return this.runStatements(statement.statements);
    if (
      ts.isEmptyStatement(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement)
    ) {
      return undefined;
    }
    if (ts.isThrowStatement(statement)) return cannotEvaluate("a call that throws");
    if (ts.isIterationStatement(statement, false)) return cannotEvaluate("a loop");
    return cannotEvaluate("this kind of statement");
  }

  private evaluateBinaryExpression(node: ts.BinaryExpression): ComptimeValue {
    const op = node.operatorToken.kind;

    // Short-circuit evaluation for && and ||
    // These work with ANY types (not just booleans) and return one of the operands
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const left = this.evaluateNode(node.left);
      if (left.kind === "error") return left;
      const leftBool = this.comptimeToBoolean(left);
      if (leftBool === null) {
        return { kind: "error", message: "Cannot convert to boolean in &&" };
      }
      // && returns left if falsy, otherwise evaluates and returns right
      if (!leftBool) return left;
      return this.evaluateNode(node.right);
    }

    if (op === ts.SyntaxKind.BarBarToken) {
      const left = this.evaluateNode(node.left);
      if (left.kind === "error") return left;
      const leftBool = this.comptimeToBoolean(left);
      if (leftBool === null) {
        return { kind: "error", message: "Cannot convert to boolean in ||" };
      }
      // || returns left if truthy, otherwise evaluates and returns right
      if (leftBool) return left;
      return this.evaluateNode(node.right);
    }

    // Nullish coalescing (??) - returns left if not null/undefined, else right
    if (op === ts.SyntaxKind.QuestionQuestionToken) {
      const left = this.evaluateNode(node.left);
      if (left.kind === "error") return left;
      if (left.kind !== "null" && left.kind !== "undefined") return left;
      return this.evaluateNode(node.right);
    }

    if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) {
      return cannotEvaluate("an assignment");
    }

    // For all other operators, evaluate both sides
    const left = this.evaluateNode(node.left);
    const right = this.evaluateNode(node.right);

    if (left.kind === "error") return left;
    if (right.kind === "error") return right;

    // Numeric operations
    if (left.kind === "number" && right.kind === "number") {
      switch (op) {
        case ts.SyntaxKind.PlusToken:
          return { kind: "number", value: left.value + right.value };
        case ts.SyntaxKind.MinusToken:
          return { kind: "number", value: left.value - right.value };
        case ts.SyntaxKind.AsteriskToken:
          return { kind: "number", value: left.value * right.value };
        case ts.SyntaxKind.SlashToken:
          return { kind: "number", value: left.value / right.value };
        case ts.SyntaxKind.PercentToken:
          return { kind: "number", value: left.value % right.value };
        case ts.SyntaxKind.AsteriskAsteriskToken:
          return { kind: "number", value: left.value ** right.value };
        case ts.SyntaxKind.LessThanToken:
          return { kind: "boolean", value: left.value < right.value };
        case ts.SyntaxKind.LessThanEqualsToken:
          return { kind: "boolean", value: left.value <= right.value };
        case ts.SyntaxKind.GreaterThanToken:
          return { kind: "boolean", value: left.value > right.value };
        case ts.SyntaxKind.GreaterThanEqualsToken:
          return { kind: "boolean", value: left.value >= right.value };
        case ts.SyntaxKind.EqualsEqualsToken:
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
          return { kind: "boolean", value: left.value === right.value };
        case ts.SyntaxKind.ExclamationEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
          return { kind: "boolean", value: left.value !== right.value };
        case ts.SyntaxKind.AmpersandToken:
          return { kind: "number", value: left.value & right.value };
        case ts.SyntaxKind.BarToken:
          return { kind: "number", value: left.value | right.value };
        case ts.SyntaxKind.CaretToken:
          return { kind: "number", value: left.value ^ right.value };
        case ts.SyntaxKind.LessThanLessThanToken:
          return { kind: "number", value: left.value << right.value };
        case ts.SyntaxKind.GreaterThanGreaterThanToken:
          return { kind: "number", value: left.value >> right.value };
        case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
          return { kind: "number", value: left.value >>> right.value };
      }
    }

    // String operations
    if (left.kind === "string" && right.kind === "string") {
      switch (op) {
        case ts.SyntaxKind.PlusToken:
          return { kind: "string", value: left.value + right.value };
        case ts.SyntaxKind.EqualsEqualsToken:
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
          return { kind: "boolean", value: left.value === right.value };
        case ts.SyntaxKind.ExclamationEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
          return { kind: "boolean", value: left.value !== right.value };
        case ts.SyntaxKind.LessThanToken:
          return { kind: "boolean", value: left.value < right.value };
        case ts.SyntaxKind.GreaterThanToken:
          return { kind: "boolean", value: left.value > right.value };
      }
    }

    // String + number concatenation
    if (
      (left.kind === "string" && right.kind === "number") ||
      (left.kind === "number" && right.kind === "string")
    ) {
      if (op === ts.SyntaxKind.PlusToken) {
        return { kind: "string", value: `${left.value}${right.value}` };
      }
    }

    // Boolean equality operations (&&/|| are handled above with short-circuit)
    if (left.kind === "boolean" && right.kind === "boolean") {
      switch (op) {
        case ts.SyntaxKind.EqualsEqualsToken:
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
          return { kind: "boolean", value: left.value === right.value };
        case ts.SyntaxKind.ExclamationEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
          return { kind: "boolean", value: left.value !== right.value };
      }
    }

    return {
      kind: "error",
      message: `Cannot apply operator ${ts.tokenToString(op)} to ${left.kind} and ${right.kind}`,
    };
  }

  private evaluatePrefixUnary(node: ts.PrefixUnaryExpression): ComptimeValue {
    const operand = this.evaluateNode(node.operand);
    if (operand.kind === "error") return operand;

    switch (node.operator) {
      case ts.SyntaxKind.MinusToken:
        if (operand.kind === "number") {
          return { kind: "number", value: -operand.value };
        }
        break;
      case ts.SyntaxKind.PlusToken:
        if (operand.kind === "number") {
          return { kind: "number", value: +operand.value };
        }
        break;
      case ts.SyntaxKind.ExclamationToken:
        const boolValue = this.comptimeToBoolean(operand);
        if (boolValue !== null) {
          return { kind: "boolean", value: !boolValue };
        }
        break;
      case ts.SyntaxKind.TildeToken:
        if (operand.kind === "number") {
          return { kind: "number", value: ~operand.value };
        }
        break;
    }

    return {
      kind: "error",
      message: `Cannot apply unary ${ts.SyntaxKind[node.operator]} to ${operand.kind}`,
    };
  }

  private comptimeToBoolean(value: ComptimeValue): boolean | null {
    switch (value.kind) {
      case "boolean":
        return value.value;
      case "number":
        return value.value !== 0 && !Number.isNaN(value.value);
      case "bigint":
        return value.value !== 0n;
      case "string":
        return value.value !== "";
      case "null":
      case "undefined":
        return false;
      case "array":
      case "object":
      case "function":
        return true;
      default:
        return null;
    }
  }

  /** What `String(value)` gives, or null when that isn't known. */
  private comptimeToString(value: ComptimeValue): string | null {
    switch (value.kind) {
      case "string":
        return value.value;
      case "number":
      case "boolean":
      case "bigint":
        return String(value.value); // JS: `${5n}` === "5"
      case "null":
        return "null";
      case "undefined":
        return "undefined";
      case "array": {
        // JS `String([1, [2, 3], null])` → "1,2,3," (null/undefined → "")
        const parts = value.elements.map((e) =>
          e.kind === "null" || e.kind === "undefined" ? "" : this.comptimeToString(e)
        );
        return parts.includes(null) ? null : parts.join(",");
      }
      case "object":
        return value.properties.has("toString") || value.properties.has("valueOf")
          ? null
          : "[object Object]";
      default:
        return null;
    }
  }

  // -------------------------------------------------------------------------
  // Unique Name Generation
  // -------------------------------------------------------------------------

  generateUniqueName(prefix: string): ts.Identifier {
    // Always fresh, from the hygiene context's counters (one source of fresh
    // names, so it can't collide with mangled names), never memoised: two
    // calls with the same prefix in one expansion must not return the same
    // name (deep review core #28).
    return this.factory.createIdentifier(this.hygiene.freshName(prefix));
  }

  tryShortName(preferred: string): ts.Identifier {
    if (!this.nameConflictsWithScope(preferred)) {
      this._emittedShortNames.add(preferred);
      return this.factory.createIdentifier(preferred);
    }
    return this.generateUniqueName(preferred);
  }

  /**
   * Whether `name` is bound anywhere in the file (imports of every form, and
   * declarations/parameters/locals at ANY depth — the file binding cache's
   * conservative all-bindings set), or was already handed out as a short name.
   * Checking only top-level statements let a temp shadow a user parameter or
   * local inside a match arm (deep review core #44).
   */
  private nameConflictsWithScope(name: string): boolean {
    if (this._emittedShortNames.has(name)) return true;
    return this.fileBindingCache.isNameBound(name);
  }

  // -------------------------------------------------------------------------
  // Reference Hygiene
  // -------------------------------------------------------------------------

  safeRef(symbol: string, from: string): ts.Identifier {
    return this.fileBindingCache.safeRef(symbol, from);
  }

  ensureImport(symbol: string, from: string): ts.Identifier {
    return this.fileBindingCache.ensureImport(symbol, from);
  }

  declareOnce(
    container: ts.Node,
    key: string,
    label: string,
    declare: (name: string) => ts.Statement
  ): ts.Identifier {
    return this.fileBindingCache.declareOnce(container, key, label, declare);
  }

  referenceModuleBinding(name: string, at: ts.Node | undefined): ts.Identifier | undefined {
    noteUsedBinding(this.sourceFile, name);
    return this.fileBindingCache.referenceModuleBinding(
      this.typeChecker,
      this.sourceFile,
      name,
      at,
      (node, message) => this.reportWarning(node, message)
    );
  }

  labelBinding(label: string): LabelBinding | undefined {
    return globalResolutionScope.getLabelBinding(this.sourceFile.fileName, label);
  }

  // -------------------------------------------------------------------------
  // Helper: Convert ComptimeValue to TypeScript Expression
  // -------------------------------------------------------------------------

  comptimeValueToExpression(value: ComptimeValue): ts.Expression {
    switch (value.kind) {
      case "number":
        // Negatives/-0/NaN/Infinity are not numeric literals (deep review core #31).
        return numberToExpression(this.factory, value.value);
      case "string":
        return this.createStringLiteral(value.value);
      case "boolean":
        return this.createBooleanLiteral(value.value);
      case "bigint":
        return bigintToExpression(this.factory, value.value);
      case "null":
        return this.factory.createNull();
      case "undefined":
        return this.factory.createIdentifier("undefined");
      case "array":
        return this.createArrayLiteral(
          value.elements.map((e) => this.comptimeValueToExpression(e))
        );
      case "object":
        const props: Array<{ name: string; value: ts.Expression }> = [];
        value.properties.forEach((v, k) => {
          props.push({ name: k, value: this.comptimeValueToExpression(v) });
        });
        return this.createObjectLiteral(props);
      case "error":
        throw new Error(`Cannot convert error value to expression: ${value.message}`);
      default:
        throw new Error(`Cannot convert ${value.kind} to expression`);
    }
  }
}

/**
 * Options for creating a macro context.
 */
export interface CreateMacroContextOptions {
  /** Hygiene context for scoped identifier generation */
  hygiene?: HygieneContext;
  /** Pre-built file binding cache for reference hygiene */
  fileBindingCache?: FileBindingCache;
  /** Enable verbose logging for hygiene */
  verbose?: boolean;
}

/**
 * Create a macro context for a given program and source file.
 *
 * @param program - The TypeScript program
 * @param sourceFile - The source file being processed
 * @param transformContext - The transformation context
 * @param options - Optional configuration (hygiene context, file binding cache, verbose)
 */
export function createMacroContext(
  program: ts.Program,
  sourceFile: ts.SourceFile,
  transformContext: ts.TransformationContext,
  options?: HygieneContext | CreateMacroContextOptions
): MacroContextImpl {
  // Support legacy signature: createMacroContext(program, sourceFile, ctx, hygiene)
  if (options instanceof HygieneContext) {
    return new MacroContextImpl(
      program,
      program.getTypeChecker(),
      sourceFile,
      transformContext.factory,
      transformContext,
      options
    );
  }

  const opts = options ?? {};
  return new MacroContextImpl(
    program,
    program.getTypeChecker(),
    sourceFile,
    transformContext.factory,
    transformContext,
    opts.hygiene,
    opts.fileBindingCache,
    opts.verbose
  );
}

/**
 * Standalone markPure utility for use outside of MacroContext.
 * Use this in places without a MacroContext (e.g., the transformer itself).
 *
 * Bundlers (esbuild, webpack, Rollup) recognize this annotation on call
 * expressions and `new` expressions to indicate they have no side effects
 * and can be dropped if unused.
 */
export function markPure<T extends ts.Node>(node: T): T {
  ts.addSyntheticLeadingComment(node, ts.SyntaxKind.MultiLineCommentTrivia, "#__PURE__", false);
  return node;
}
