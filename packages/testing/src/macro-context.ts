/**
 * Test utilities for creating MacroContext instances
 */

import * as ts from "typescript";
import type { MacroContext, ComptimeValue, MacroDiagnostic } from "@typesugar/core";
import {
  HygieneContext,
  FileBindingCache,
  DiagnosticBuilder,
  richToLegacyDiagnostic,
  globalResolutionScope,
} from "@typesugar/core";
import type { DiagnosticDescriptor } from "@typesugar/core";

/** Test context with additional test-specific properties */
export interface TestMacroContext extends MacroContext {
  /** Collected errors during expansion */
  errors: string[];

  /** Collected warnings during expansion */
  warnings: string[];

  /** Files the macro reported reading (`ctx.addDependency`) */
  dependencies: string[];

  /**
   * Import declarations that `ensureImport` / aliased `safeRef` calls have
   * requested so far (what the real transformer would add to the file).
   */
  getPendingImports(): ts.ImportDeclaration[];
}

/**
 * Create a test MacroContext from source code string
 */
export function createMacroTestContext(source: string): TestMacroContext {
  const sourceFile = parseSource(source);
  const program = createTestProgram(sourceFile);
  const typeChecker = program.getTypeChecker();

  const errors: string[] = [];
  const warnings: string[] = [];
  const dependencies: string[] = [];
  const diagnostics: MacroDiagnostic[] = [];

  let uniqueIdCounter = 0;
  const hygiene = new HygieneContext();
  // Same import/conflict bookkeeping as the real MacroContextImpl, so
  // safeRef/ensureImport/tryShortName behave as they do in the transformer.
  const bindings = new FileBindingCache(sourceFile);
  const emittedShortNames = new Set<string>();

  const ctx: TestMacroContext = {
    program,
    typeChecker,
    sourceFile,
    factory: ts.factory,
    transformContext: createTestTransformContext(),
    hygiene,
    errors,
    warnings,
    dependencies,

    // Node creation utilities
    createIdentifier(name: string): ts.Identifier {
      return ts.factory.createIdentifier(name);
    },

    createNumericLiteral(value: number): ts.NumericLiteral {
      return ts.factory.createNumericLiteral(value);
    },

    createStringLiteral(value: string): ts.StringLiteral {
      return ts.factory.createStringLiteral(value);
    },

    createBooleanLiteral(value: boolean): ts.Expression {
      return value ? ts.factory.createTrue() : ts.factory.createFalse();
    },

    createArrayLiteral(elements: ts.Expression[]): ts.ArrayLiteralExpression {
      return ts.factory.createArrayLiteralExpression(elements);
    },

    createObjectLiteral(
      properties: Array<{ name: string; value: ts.Expression }>
    ): ts.ObjectLiteralExpression {
      return ts.factory.createObjectLiteralExpression(
        properties.map((p) => ts.factory.createPropertyAssignment(p.name, p.value))
      );
    },

    parseExpression(code: string): ts.Expression {
      const tempSource = ts.createSourceFile(
        "temp.ts",
        `const __expr = ${code};`,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
      );
      const varStmt = tempSource.statements[0] as ts.VariableStatement;
      const decl = varStmt.declarationList.declarations[0];
      return detachFromParseFile(decl.initializer!);
    },

    parseStatements(code: string): ts.Statement[] {
      const tempSource = ts.createSourceFile(
        "temp.ts",
        code,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
      );
      return tempSource.statements.map(detachFromParseFile);
    },

    // Type utilities
    getTypeOf(node: ts.Node): ts.Type {
      return typeChecker.getTypeAtLocation(node);
    },

    getTypeString(node: ts.Node): string {
      const type = typeChecker.getTypeAtLocation(node);
      return typeChecker.typeToString(type);
    },

    isAssignableTo(source: ts.Type, target: ts.Type): boolean {
      return typeChecker.isTypeAssignableTo(source, target);
    },

    getPropertiesOfType(type: ts.Type): ts.Symbol[] {
      return typeChecker.getPropertiesOfType(type);
    },

    getSymbol(node: ts.Node): ts.Symbol | undefined {
      return typeChecker.getSymbolAtLocation(node);
    },

    // Diagnostics
    reportError(node: ts.Node, message: string): void {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart());
      errors.push(`Error at ${pos.line + 1}:${pos.character + 1}: ${message}`);
      diagnostics.push({ severity: "error", message, node });
    },

    reportWarning(node: ts.Node, message: string): void {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart());
      warnings.push(`Warning at ${pos.line + 1}:${pos.character + 1}: ${message}`);
      diagnostics.push({ severity: "warning", message, node });
    },

    diagnostic(descriptor: DiagnosticDescriptor): DiagnosticBuilder {
      return new DiagnosticBuilder(descriptor, sourceFile, (rich) => {
        const legacy = richToLegacyDiagnostic(rich);
        if (legacy.severity === "error") {
          errors.push(legacy.message);
        } else if (legacy.severity === "warning") {
          warnings.push(legacy.message);
        }
        diagnostics.push(legacy);
      });
    },

    getDiagnostics(): MacroDiagnostic[] {
      return [...diagnostics];
    },

    addDependency(absolutePath: string): void {
      dependencies.push(absolutePath);
    },

    // Nothing is kept here.
    doNotCache(): void {},

    // Compile-time evaluation
    evaluate(node: ts.Node): ComptimeValue {
      if (ts.isNumericLiteral(node)) {
        return { kind: "number", value: parseFloat(node.text) };
      }
      if (ts.isStringLiteral(node)) {
        return { kind: "string", value: node.text };
      }
      if (node.kind === ts.SyntaxKind.TrueKeyword) {
        return { kind: "boolean", value: true };
      }
      if (node.kind === ts.SyntaxKind.FalseKeyword) {
        return { kind: "boolean", value: false };
      }
      if (node.kind === ts.SyntaxKind.NullKeyword) {
        return { kind: "null" };
      }
      if (ts.isArrayLiteralExpression(node)) {
        const elements = node.elements.map((e) => ctx.evaluate(e));
        return { kind: "array", elements };
      }
      return { kind: "error", message: "Cannot evaluate at compile time" };
    },

    isComptime(node: ts.Node): boolean {
      return (
        ts.isNumericLiteral(node) ||
        ts.isStringLiteral(node) ||
        node.kind === ts.SyntaxKind.TrueKeyword ||
        node.kind === ts.SyntaxKind.FalseKeyword ||
        node.kind === ts.SyntaxKind.NullKeyword ||
        ts.isArrayLiteralExpression(node)
      );
    },

    // Unique name generation
    generateUniqueName(prefix: string): ts.Identifier {
      return ts.factory.createIdentifier(`${prefix}_${uniqueIdCounter++}`);
    },

    tryShortName(preferred: string): ts.Identifier {
      if (!emittedShortNames.has(preferred) && !bindings.isNameBound(preferred)) {
        emittedShortNames.add(preferred);
        return ts.factory.createIdentifier(preferred);
      }
      return ctx.generateUniqueName(preferred);
    },

    // Tree-shaking annotation
    markPure<T extends ts.Node>(node: T): T {
      ts.addSyntheticLeadingComment(node, ts.SyntaxKind.MultiLineCommentTrivia, "#__PURE__", false);
      return node;
    },

    // Type confidence (tests assume reliable types by default)
    isTypeReliable(_type: ts.Type): boolean {
      return true;
    },

    assertTypeReliable(node: ts.Node, _purpose: string): ts.Type | null {
      return typeChecker.getTypeAtLocation(node);
    },

    // Reference hygiene: delegate to core's FileBindingCache — `safeRef`
    // aliases on a conflicting binding, `ensureImport` always records an
    // import (aliased on conflict), exactly as in the transformer.
    safeRef(symbol: string, from: string): ts.Identifier {
      return bindings.safeRef(symbol, from);
    },

    ensureImport(symbol: string, from: string): ts.Identifier {
      return bindings.ensureImport(symbol, from);
    },

    getPendingImports(): ts.ImportDeclaration[] {
      return bindings.getPendingImports();
    },

    referenceModuleBinding(name: string, at: ts.Node | undefined): ts.Identifier | undefined {
      return bindings.referenceModuleBinding(typeChecker, sourceFile, name, at, (node, m) =>
        ctx.reportWarning(node, m)
      );
    },

    declareOnce(container, key, label, declare): ts.Identifier {
      return bindings.declareOnce(container, key, label, declare);
    },

    labelBinding(label: string) {
      return globalResolutionScope.getLabelBinding(sourceFile.fileName, label);
    },
  };

  return ctx;
}

/**
 * Make a node parsed from a temporary source file fully synthetic, as the
 * real `MacroContextImpl.parseExpression` does: positions -1 on every node
 * AND token (`ts.forEachChild` visits tokens such as a binary `+`; core's
 * `stripPositions` walks with `visitEachChild`, which skips them). Otherwise
 * printing the node against `ctx.sourceFile` reads literal text and comments
 * at the temporary file's offsets from the wrong file — `quote(ctx)\`1 + 2\``
 * printed as ` + ` (docs review r3 #5). The nodes are freshly parsed and owned
 * here, so resetting them in place is safe. `parent` links are kept.
 */
function detachFromParseFile<T extends ts.Node>(node: T): T {
  const reset = (n: ts.Node): void => {
    ts.setTextRange(n, { pos: -1, end: -1 });
    ts.setCommentRange(n, { pos: -1, end: -1 });
    ts.forEachChild(n, reset);
  };
  reset(node);
  return node;
}

/**
 * Parse a source code string into a SourceFile
 */
export function parseSource(source: string): ts.SourceFile {
  return ts.createSourceFile("test.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/**
 * Create a minimal test program
 */
function createTestProgram(sourceFile: ts.SourceFile): ts.Program {
  const compilerHost: ts.CompilerHost = {
    getSourceFile: (fileName) => {
      if (fileName === "test.tsx") return sourceFile;
      return undefined;
    },
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (fileName) => fileName === "test.tsx",
    readFile: () => undefined,
    directoryExists: () => true,
    getDirectories: () => [],
  };

  return ts.createProgram({
    rootNames: ["test.tsx"],
    options: {
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
      strict: true,
    },
    host: compilerHost,
  });
}

/**
 * Create a minimal transformation context for testing
 */
function createTestTransformContext(): ts.TransformationContext {
  return {
    factory: ts.factory,
    getCompilerOptions: () => ({
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.ESNext,
    }),
    hoistFunctionDeclaration: () => {},
    hoistVariableDeclaration: () => {},
    requestEmitHelper: () => {},
    readEmitHelpers: () => undefined,
    enableSubstitution: () => {},
    enableEmitNotification: () => {},
    isSubstitutionEnabled: () => false,
    isEmitNotificationEnabled: () => false,
    onSubstituteNode: (_: ts.EmitHint, node: ts.Node) => node,
    onEmitNode: () => {},
    startLexicalEnvironment: () => {},
    suspendLexicalEnvironment: () => {},
    resumeLexicalEnvironment: () => {},
    endLexicalEnvironment: () => [],
    addDiagnostic: () => {},
    setLexicalEnvironmentFlags: () => {},
    getLexicalEnvironmentFlags: () => 0,
  } as unknown as ts.TransformationContext;
}
