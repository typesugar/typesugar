/**
 * What `invariant` compiles to. Each case expands the macro, runs the printed
 * result, and compares it with calling the runtime function.
 */
import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { HygieneContext } from "../src/hygiene.js";
import { MacroContextImpl } from "../src/context.js";
import { invariant, invariantMacro } from "../src/safety.js";

function expandInvariant(call: string): string {
  const sf = ts.createSourceFile("test.ts", call, ts.ScriptTarget.Latest, true);
  const program = ts.createProgram(
    ["test.ts"],
    { noLib: true, noResolve: true },
    { ...ts.createCompilerHost({}), getSourceFile: (name) => (name === "test.ts" ? sf : undefined) }
  );
  const ctx = new MacroContextImpl(
    program,
    program.getTypeChecker(),
    sf,
    ts.factory,
    undefined as unknown as ts.TransformationContext,
    new HygieneContext()
  );
  const statement = sf.statements[0] as ts.ExpressionStatement;
  const node = statement.expression as ts.CallExpression;
  const out = invariantMacro.expand(ctx, node, node.arguments);
  expect(ctx.getDiagnostics()).toEqual([]);
  return ts.createPrinter().printNode(ts.EmitHint.Expression, out, sf);
}

type AsyncBody = (...args: unknown[]) => Promise<unknown>;
const AsyncFunction = (async () => {}).constructor as new (...src: string[]) => AsyncBody;
const GeneratorFunction = function* () {}.constructor as new (
  ...src: string[]
) => (...args: unknown[]) => Generator<unknown, unknown, unknown>;

function thrownMessage(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (e) {
    return (e as Error).message;
  }
}

/** The message thrown by the expansion of `invariant(ok, <message>)`, and by the runtime function. */
function messages(message: string, value: unknown) {
  const js = expandInvariant(`invariant(ok, ${message})`);
  return {
    compiled: thrownMessage(() => new Function("ok", "value", js)(false, value)),
    runtime: thrownMessage(() => invariant(false, value as string | undefined)),
  };
}

describe("invariant expansion", () => {
  it("allows await in the message", async () => {
    const js = expandInvariant("invariant(ok, await describe())");
    const run = new AsyncFunction("ok", "describe", js);
    await expect(run(false, async () => "from await")).rejects.toThrow("from await");
  });

  it("allows yield in the message", () => {
    const js = expandInvariant("invariant(ok, yield 1)");
    const generator = new GeneratorFunction("ok", js)(false);
    generator.next();
    expect(() => generator.next("from yield")).toThrow("from yield");
  });

  it("evaluates the message only when the condition is false", () => {
    const js = expandInvariant("invariant(ok, describe())");
    let calls = 0;
    const describeState = () => `call ${++calls}`;
    new Function("ok", "describe", js)(true, describeState);
    expect(calls).toBe(0);
    expect(() => new Function("ok", "describe", js)(false, describeState)).toThrow("call 1");
  });

  it.each([
    ["undefined", undefined],
    ["value", undefined],
    ["value", ""],
    ["value", "given"],
  ])(
    "invariant(false, %s) with value %j throws what the runtime function throws",
    (text, value) => {
      const { compiled, runtime } = messages(text, value);
      expect(runtime).toBeDefined();
      expect(compiled).toBe(runtime);
    }
  );

  it("throws the literal, or the default when there is no message", () => {
    const literal = expandInvariant('invariant(ok, "Division by zero")');
    expect(() => new Function("ok", literal)(false)).toThrow("Division by zero");
    const none = expandInvariant("invariant(ok)");
    expect(() => new Function("ok", none)(false)).toThrow("Invariant violation");
    expect(thrownMessage(() => new Function("ok", none)(true))).toBeUndefined();
  });
});
