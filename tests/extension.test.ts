/**
 * Tests for standalone extension call building. Which extension a call uses
 * is decided per file (imports and same-file `@extension` declarations);
 * there is no registry to test (PEP-060 D2).
 */

import { describe, it, expect } from "vitest";
import { buildStandaloneExtensionCall, type StandaloneExtensionInfo } from "@typesugar/macros";
import * as ts from "typescript";

describe("buildStandaloneExtensionCall", () => {
  const factory = ts.factory;

  it("should build qualified call: Namespace.method(receiver, args)", () => {
    const ext: StandaloneExtensionInfo = {
      methodName: "clamp",
      forType: "number",
      qualifier: "NumberExt",
    };

    const receiver = factory.createNumericLiteral(42);
    const min = factory.createNumericLiteral(0);
    const max = factory.createNumericLiteral(100);

    const result = buildStandaloneExtensionCall(factory, ext, receiver, [min, max]);

    expect(ts.isCallExpression(result)).toBe(true);

    // Print to verify structure
    const printer = ts.createPrinter();
    const sourceFile = ts.createSourceFile("", "", ts.ScriptTarget.Latest);
    const text = printer.printNode(ts.EmitHint.Expression, result, sourceFile);
    expect(text).toBe("NumberExt.clamp(42, 0, 100)");
  });

  it("should build bare call: method(receiver, args)", () => {
    const ext: StandaloneExtensionInfo = {
      methodName: "clamp",
      forType: "number",
      qualifier: undefined,
    };

    const receiver = factory.createNumericLiteral(42);
    const min = factory.createNumericLiteral(0);
    const max = factory.createNumericLiteral(100);

    const result = buildStandaloneExtensionCall(factory, ext, receiver, [min, max]);

    const printer = ts.createPrinter();
    const sourceFile = ts.createSourceFile("", "", ts.ScriptTarget.Latest);
    const text = printer.printNode(ts.EmitHint.Expression, result, sourceFile);
    expect(text).toBe("clamp(42, 0, 100)");
  });

  it("should build call with no extra args: method(receiver)", () => {
    const ext: StandaloneExtensionInfo = {
      methodName: "isPrime",
      forType: "number",
      qualifier: "NumberExt",
    };

    const receiver = factory.createNumericLiteral(7);
    const result = buildStandaloneExtensionCall(factory, ext, receiver, []);

    const printer = ts.createPrinter();
    const sourceFile = ts.createSourceFile("", "", ts.ScriptTarget.Latest);
    const text = printer.printNode(ts.EmitHint.Expression, result, sourceFile);
    expect(text).toBe("NumberExt.isPrime(7)");
  });
});
