/**
 * `laws(instance, lawGenerator, options)`, the call form of `@laws` (PEP-070
 * D2): the same `describe` block as the decorator. The expansion is run, and
 * the source as written goes through plain TypeScript.
 */

import { describe, it, expect, afterEach } from "vitest";
import * as ts from "typescript";
import * as path from "path";
// The transformer is a sibling workspace package (not a dependency of
// contracts); import its pipeline from source, as its own tests do.
import { transformCode } from "../../transformer/src/pipeline.js";
import "@typesugar/contracts/macros";
import { setLawsConfig, resetLawsConfig } from "@typesugar/contracts";

const DECLARATIONS = `import { laws, defineLaw, type LawSet } from "@typesugar/contracts";
interface Eq<A> { equals(a: A, b: A): boolean }
interface Semigroup<A> { combine(a: A, b: A): A }
export const log: string[] = [];
const eqNumber: Eq<number> = { equals: (a, b) => { log.push("eq"); return a === b; } };
const arbNumber = { arbitrary: (): number => { log.push("arb"); return log.length; } };
function semigroupLaws<A>(S: Semigroup<A>, E: Eq<A>): LawSet {
  return [
    defineLaw({
      name: "associativity",
      arity: 3,
      check: (...[x, y, z]: unknown[]) => E.equals(
        S.combine(S.combine(x as A, y as A), z as A),
        S.combine(x as A, S.combine(y as A, z as A))
      ),
    }),
  ];
}
`;
const OPTIONS = `{ mode: "property-test", eq: eqNumber, arbitrary: arbNumber, iterations: 7 }`;

function expand(source: string) {
  const r = transformCode(DECLARATIONS + source, { fileName: "laws-call.ts" });
  return { code: r.code, messages: r.diagnostics.map((d) => `${d.severity} ${d.message}`) };
}

/** Run `code` with a `describe`/`it` that records each test's outcome. */
function outcomes(code: string) {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const results: string[] = [];
  const exports: { log: string[] } = { log: [] };
  let suite = "";
  const describeFn = (name: string, fn: () => void) => {
    suite = name;
    fn();
  };
  const itFn = (name: string, fn: () => void) => {
    let outcome = "passed";
    try {
      fn();
    } catch (error) {
      outcome = (error as Error).message;
    }
    results.push(`${suite} > ${name}: ${outcome}`);
  };
  const runtime = { defineLaw: (law: unknown) => law };
  new Function("require", "exports", "describe", "it", js)(
    () => runtime,
    exports,
    describeFn,
    itFn
  );
  return { results, log: exports.log };
}

afterEach(() => resetLawsConfig());

describe("laws(instance, lawGenerator, options)", () => {
  const SUM = `const sum: Semigroup<number> = { combine: (x, y) => x + y };`;
  const MINUS = `const minus: Semigroup<number> = { combine: (x, y) => x - y };`;

  it("gives the tests the decorator gives", () => {
    for (const [name, decl] of [
      ["sum", SUM],
      ["minus", MINUS],
    ]) {
      const call = expand(`${decl}\nlaws(${name}, semigroupLaws, ${OPTIONS});`);
      const decorator = expand(`@laws(semigroupLaws, ${OPTIONS})\n${decl}`);
      expect(call.messages).toEqual([]);
      expect(outcomes(call.code)).toEqual(outcomes(decorator.code));
    }
  });

  it("runs every law `iterations` times, and fails for an instance that breaks one", () => {
    const { code } = expand(`${SUM}\nlaws(sum, semigroupLaws, ${OPTIONS});`);
    const { results, log } = outcomes(code);
    expect(results).toEqual(["sum laws > satisfies associativity: passed"]);
    expect(log.filter((l) => l === "arb")).toHaveLength(21);
    expect(log.filter((l) => l === "eq")).toHaveLength(7);
    const broken = expand(`${MINUS}\nlaws(minus, semigroupLaws, ${OPTIONS});`);
    expect(outcomes(broken.code).results[0]).toMatch(/Law 'associativity' failed for: \[/);
  });

  it("is erased by default, and by { mode: false } whatever the config says", () => {
    const call = `laws(sum, semigroupLaws, { eq: eqNumber, arbitrary: arbNumber });`;
    expect(expand(`${SUM}\n${call}`).code).not.toMatch(/laws\(|describe|void 0/);
    setLawsConfig({ mode: "property-test" });
    expect(expand(`${SUM}\n${call}`).code).toContain('describe("sum laws"');
    const off = `laws(sum, semigroupLaws, { mode: false, eq: eqNumber, arbitrary: arbNumber });`;
    expect(expand(`${SUM}\n${off}`).code).not.toMatch(/laws\(|describe|void 0/);
  });

  it("says what is wrong", () => {
    const missing = expand(`${SUM}\nlaws(sum, semigroupLaws, { mode: "property-test" } as any);`);
    expect(missing.messages).toEqual([expect.stringMatching(/^error .*write them in the call/)]);
    const none = expand(`${SUM}\nlaws(sum, semigroupLaws, { mode: "property-test" });`);
    expect(none.messages).toEqual([expect.stringMatching(/^error .*requires an 'arbitrary'/)]);
    const proof = expand(
      `${SUM}\nlaws(sum, semigroupLaws, { mode: "compile-time", arbitrary: arbNumber });`
    );
    expect(proof.messages).toEqual([
      expect.stringMatching(/^warning .*laws\(\) compile-time mode is not implemented.* sum\./),
    ]);
  });

  it("leaves the decorator's own call alone", () => {
    const { code, messages } = expand(
      `const options = {};\nexport const decorate = [laws(() => []), laws(() => [], options)];`
    );
    expect(messages).toEqual([]);
    expect(code).toContain("[laws(() => []), laws(() => [], options)]");
  });
});

/** Errors of the source as written, under plain TypeScript. */
function tsc(source: string): string[] {
  const fileName = path.resolve(__dirname, "virtual-tsc.ts");
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  const text = DECLARATIONS.replace("@typesugar/contracts", "../src/index.js") + source;
  host.getSourceFile = (f, v, ...rest) =>
    f === fileName ? ts.createSourceFile(f, text, v, true) : read(f, v, ...rest);
  const program = ts.createProgram([fileName], options, host);
  return program
    .getSemanticDiagnostics(program.getSourceFile(fileName)!)
    .map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

describe("laws(instance, lawGenerator, options) under plain tsc", () => {
  const SUM = `const sum: Semigroup<number> = { combine: (x, y) => x + y };\n`;

  it("accepts a call, with `eq` left out for laws that take none", () => {
    expect(
      tsc(`${SUM}laws(sum, semigroupLaws, ${OPTIONS});
class Stack { size = 0 }
laws(new Stack(), (s: { size: number }): LawSet => [], { arbitrary: arbNumber });`)
    ).toEqual([]);
  });

  it("accepts the guide's example, whose laws take typed values", () => {
    const example = `interface Magma<A> {
  combine(a: A, b: A): A;
}

const magmaLaws = <A>(S: Magma<A>, equals: (a: A, b: A) => boolean) => [
  defineLaw({
    name: "associativity",
    arity: 3,
    check: (x: A, y: A, z: A) =>
      equals(S.combine(S.combine(x, y), z), S.combine(x, S.combine(y, z))),
  }),
];

const add: Magma<number> = { combine: (x, y) => x + y };

laws(add, magmaLaws, {
  mode: "property-test",
  eq: (a, b) => a === b,
  arbitrary: { arbitrary: () => Math.floor(Math.random() * 100) },
});`;
    expect(tsc(example)).toEqual([]);
    const { code, messages } = expand(example);
    expect(messages).toEqual([]);
    expect(outcomes(code).results).toEqual(["add laws > satisfies associativity: passed"]);
  });

  // For the last two, TypeScript puts its error on the law generator instead of
  // the option, so only that there is one is checked.
  it.each([
    ["an instance the laws are not for", `laws("text", semigroupLaws, ${OPTIONS});`, /Semigroup</],
    ["no eq", `laws(sum, semigroupLaws, { arbitrary: arbNumber });`, /'eq'|eq:/],
    [
      "an eq of another type",
      `laws(sum, semigroupLaws, { arbitrary: arbNumber, eq: "text" });`,
      /'string' .*Eq</,
    ],
    ["no arbitrary", `laws(sum, semigroupLaws, { eq: eqNumber });`, /^TS/],
    [
      "an unknown mode",
      `laws(sum, semigroupLaws, { mode: "x", eq: eqNumber, arbitrary: arbNumber });`,
      /^TS/,
    ],
  ])("rejects %s", (_name, call, error) => {
    expect(tsc(SUM + call)).toEqual([expect.stringMatching(error)]);
  });
});
