/** `/** @decidable("runtime", "algebra") *\/` states what the decorator and the bare words state. */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import "@typesugar/contracts/macros";
import { getRefinementDeclaration } from "@typesugar/contracts/macros";
import { transformCode } from "../../transformer/src/pipeline.js";

function factsOf(comment: string) {
  const file = "/virtual/decidable-facts.ts";
  const text = `${comment}\ntype Neg = number;\n`;
  const options: ts.CompilerOptions = { noLib: true, noResolve: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name, target) =>
    name === file ? ts.createSourceFile(name, text, target, true) : undefined;
  const program = ts.createProgram([file], options, host);
  const [alias] = program.getSourceFile(file)!.statements;
  const facts = getRefinementDeclaration(program, alias as ts.TypeAliasDeclaration);
  return {
    decidability: facts?.decidability,
    strategy: facts?.preferredStrategy,
    problems: facts?.problems,
  };
}

function errorsOf(tag: string): string[] {
  return transformCode(
    `import "@typesugar/contracts";\n/** ${tag} */\nexport type Neg = number;\n`,
    { fileName: "/virtual/decidable-tag.ts" }
  )
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => d.message);
}

describe("@decidable as a JSDoc tag with arguments", () => {
  it.each([
    ['@decidable("runtime", "linear")', "@decidable runtime linear"],
    ['@decidable("compile-time") when it can be', "@decidable compile-time"],
    ['@decidable(\n * "runtime",\n * "type"\n * )', "@decidable runtime type"],
  ])("%s states what %s states", (list, words) => {
    const facts = factsOf(`/**\n * ${list}\n */`);
    expect(facts.problems).toEqual([]);
    expect(facts.decidability).toBeDefined();
    expect(facts).toEqual(factsOf(`/**\n * ${words}\n */`));
  });

  it("leaves the tag in the output once, for a .d.ts to say it", () => {
    const { code } = transformCode(
      `import "@typesugar/contracts";\n/** @decidable("runtime", "linear") */\nexport type Neg = number;\n`,
      { fileName: "/virtual/decidable-output.ts" }
    );
    expect(code.match(/@decidable.*/g)).toEqual(['@decidable("runtime", "linear") */']);
  });

  it("accepts both ways of writing it", () => {
    expect(errorsOf('@decidable("runtime", "linear")')).toEqual([]);
    expect(errorsOf("@decidable runtime linear")).toEqual([]);
  });

  it.each([
    ['@decidable("sometimes")', /invalid decidability "sometimes"/],
    ['@decidable("runtime", "guess")', /invalid strategy "guess"/],
    ['@decidable("runtime", "type", 1)', /1-2 arguments/],
    ["@decidable(true)", /must be a string/],
    ["@decidable(runtime)", /quote it: "runtime"/],
  ])("reports %s", (tag, message) => {
    expect(errorsOf(tag)).toEqual([expect.stringMatching(message)]);
    expect(factsOf(`/** ${tag} */`)).toMatchObject({ decidability: undefined });
    expect(factsOf(`/** ${tag} */`).problems).toHaveLength(1);
  });
});
