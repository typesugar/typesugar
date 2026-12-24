/**
 * `laws(instance, lawGenerator, options)`, the call form of `@laws` (PEP-070
 * D2): a function that registers the tests, given the instance's name and the
 * file's own `describe` and `it` by the macro. Expanded code is run, and the
 * source as written goes through plain TypeScript.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
// The transformer is a sibling workspace package (not a dependency of
// contracts); import its pipeline from source, as its own tests do.
import { transformCode } from "../../transformer/src/pipeline.js";
import "@typesugar/contracts/macros";
import * as runtime from "@typesugar/contracts";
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
const OPTIONS = `{ eq: eqNumber, arbitrary: arbNumber, iterations: 7 }`;

function expand(source: string) {
  const r = transformCode(DECLARATIONS + source, { fileName: "laws-call.ts" });
  // TS9232 is the warning about the decorator, which gives the same tests until it is removed.
  const messages = r.diagnostics.filter((d) => d.code !== 9232);
  return { code: r.code, messages: messages.map((d) => `${d.severity} ${d.message}`) };
}

/** `describe` and `it` that note each test's outcome in `results`. */
function runner(results: string[]) {
  let suite = "";
  return {
    describe(name: string, fn: () => void) {
      suite = name;
      fn();
    },
    it(name: string, fn: () => void) {
      let outcome = "passed";
      try {
        fn();
      } catch (error) {
        outcome = (error as Error).message;
      }
      results.push(`${suite} > ${name}: ${outcome}`);
    },
  };
}

/** Run `code`, noting the tests given to the globals and to vitest's exports. */
function outcomes(code: string) {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const results: string[] = [];
  const imported: string[] = [];
  const exports: { log: string[] } = { log: [] };
  for (const [name, fn] of Object.entries(runner(results))) vi.stubGlobal(name, fn);
  const load = (name: string) => (name === "vitest" ? runner(imported) : runtime);
  const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
  const done = new (js.includes("await ") ? AsyncFunction : Function)("require", "exports", js)(
    load,
    exports
  ) as unknown;
  return { results, imported, log: exports.log, done };
}

function run(source: string) {
  const { code, messages } = expand(source);
  expect(messages).toEqual([]);
  return outcomes(code);
}

afterEach(() => {
  resetLawsConfig();
  vi.unstubAllGlobals();
});

const SUM = `const sum: Semigroup<number> = { combine: (x, y) => x + y };\n`;
const MINUS = `const minus: Semigroup<number> = { combine: (x, y) => x - y };\n`;

describe("laws(instance, lawGenerator, options)", () => {
  it("gives the tests the decorator gives", () => {
    for (const [name, decl] of [
      ["sum", SUM],
      ["minus", MINUS],
    ]) {
      const call = run(`${decl}laws(${name}, semigroupLaws, ${OPTIONS});`);
      const decorator = run(
        `@laws(semigroupLaws, ${OPTIONS.replace("{", '{ mode: "property-test",')})\n${decl}`
      );
      expect([call.results, call.log]).toEqual([decorator.results, decorator.log]);
    }
  });

  it("runs every law `iterations` times", () => {
    const { results, log } = run(`${SUM}laws(sum, semigroupLaws, ${OPTIONS});`);
    expect(results).toEqual(["sum laws > satisfies associativity: passed"]);
    expect(log.filter((l) => l === "arb")).toHaveLength(21);
    expect(log.filter((l) => l === "eq")).toHaveLength(7);
    setLawsConfig({ iterations: 3 });
    const configured = run(
      `${SUM}laws(sum, semigroupLaws, { eq: eqNumber, arbitrary: arbNumber });`
    );
    expect(configured.log.filter((l) => l === "eq")).toHaveLength(3);
  });

  it.each([
    ["shorthand", `const eq = eqNumber, arbitrary = arbNumber;`, `{ eq, arbitrary }`],
    ["as const", ``, `{ eq: eqNumber, arbitrary: arbNumber } as const`],
    ["quoted keys", ``, `{ "eq": eqNumber, "arbitrary": arbNumber }`],
    ["a spread", `const base = { eq: eqNumber };`, `{ ...base, arbitrary: arbNumber }`],
    ["a variable", `const o = { eq: eqNumber, arbitrary: arbNumber };`, `o`],
  ])("tests an instance that breaks a law with the options as %s", (_name, before, options) => {
    const { results } = run(`${MINUS}${before}\nlaws(minus, semigroupLaws, ${options});`);
    expect(results).toEqual([
      expect.stringMatching(/^minus laws > satisfies associativity: Law 'associativity' failed/),
    ]);
  });

  it("takes `eq` as a method, and `iterations` from a constant", () => {
    const { results, log } = run(`${SUM}const N = 2;
const eqLaws = (_: unknown, eq: (a: number, b: number) => boolean): LawSet => [
  defineLaw({ name: "eq", arity: 0, check: () => eq(1, 1) }),
];
laws(sum, eqLaws, { eq(a, b) { log.push("own eq"); return a === b; }, arbitrary: arbNumber, iterations: N });`);
    expect(results).toEqual(["sum laws > satisfies eq: passed"]);
    expect(log).toEqual(["own eq", "own eq"]);
  });

  it("takes an instance that is awaited in the call", async () => {
    const { results, done } = run(`const make = async (): Promise<Semigroup<number>> =>
  ({ combine: (x, y) => x + y });
laws(await make(), semigroupLaws, ${OPTIONS});`);
    await done;
    expect(results).toEqual(["await make() laws > satisfies associativity: passed"]);
  });

  it("uses the `describe` and `it` the file imports", () => {
    const { results, imported } = run(`import { describe, it } from "vitest";
${SUM}laws(sum, semigroupLaws, ${OPTIONS});`);
    expect(imported).toEqual(["sum laws > satisfies associativity: passed"]);
    expect(results).toEqual([]);
    // Decided for each call, also where two calls read the same.
    const call = `laws(sum, semigroupLaws, ${OPTIONS});`;
    const { code } = expand(`import { describe, it } from "vitest";
${SUM}${call}\n{ const it = 1; ${call} }`);
    expect(code.match(/\{ (describe|it|name)[^{}]*"sum" \}/g)).toEqual([
      `{ describe, it, name: "sum" }`,
      `{ describe, name: "sum" }`,
    ]);
  });

  it("an instance or law generator that is named `describe` or `it` is not the runner", () => {
    const { results } = run(`const law = defineLaw({ name: "l", arity: 0, check: () => true });
const same = (a: string, b: unknown) => a === b;
const wrap = (a: string, b?: () => void) => {};
const give = (a: unknown, b?: () => void): LawSet => [law];
for (const describe of [same, wrap]) laws(describe, () => [law], { arbitrary: arbNumber });
for (const it of [same, wrap]) laws(it, () => [law], { arbitrary: arbNumber });
for (const it of [give]) laws(1, it, { arbitrary: arbNumber });`);
    expect(results).toEqual([
      ...Array(2).fill("describe laws > satisfies l: passed"),
      ...Array(2).fill("it laws > satisfies l: passed"),
      "1 laws > satisfies l: passed",
    ]);
  });

  it("the decorator's expansion type-checks for laws with typed parameters", () => {
    const { code, messages } =
      expand(`declare const describe: (name: string, fn: () => void) => void;
declare const it: typeof describe;
const typedLaws = (_: unknown) => [defineLaw({ name: "l", arity: 1, check: (x: number) => x > 0 })];
${SUM}
@laws(typedLaws, { mode: "property-test", arbitrary: arbNumber })
const other = sum;`);
    expect(messages).toEqual([]);
    expect(code).toContain('describe("other laws"');
    expect(tsc(code.slice(code.indexOf("declare const describe")))).toEqual([]);
  });

  it.each([
    ["a statement", `laws(oneLaw);`],
    ["options", `laws(oneLaw, { iterations: 5 });`],
    ["parentheses", `(laws(oneLaw));`],
    ["void", `void laws(oneLaw);`],
    ["await", `await laws(oneLaw);`],
    ["an arrow's result", `[1].forEach(() => laws(oneLaw));`],
    ["a constant", `export const decorate = laws(oneLaw);`],
    ["the options left out", `laws({ size: 1 }, oneLaw);`],
  ])("a call with too few arguments is an error: %s", (_name, source) => {
    const { messages } = expand(`const oneLaw = (s: Semigroup<number>): LawSet => [];\n${source}`);
    expect(messages).toEqual([
      expect.stringMatching(
        /^error \[typesugar\] laws takes the instance to test, its laws and the options: laws\(instance, /
      ),
    ]);
  });

  it("the decorator's own call is no error", () => {
    const { messages } = expand(
      `class C {\n  @laws(() => []) a = 1;\n  @(laws(() => [], {})) b = 1;\n}`
    );
    expect(messages.filter((m) => m.includes("takes the instance"))).toEqual([]);
    expect(runtime.laws(() => [], {})).toBeTypeOf("function");
  });
});

describe("laws(instance, lawGenerator, options) without the transformer", () => {
  const call = runtime.laws as (...args: unknown[]) => void;
  const law = { name: "l", arity: 1, check: () => true };
  const someLaws = () => [law];
  const arbitrary = { arbitrary: () => 1 };

  it("runs the same tests, titled with the generator's name", () => {
    const results: string[] = [];
    for (const [name, fn] of Object.entries(runner(results))) vi.stubGlobal(name, fn);
    call({}, someLaws, { arbitrary });
    call({}, () => [{ ...law, check: () => false }], { arbitrary });
    // A promise is no answer, whatever it resolves to.
    call({}, () => [{ ...law, check: async () => true }], { arbitrary });
    call({}, () => [{ ...law, check: () => false }], { arbitrary: { arbitrary: () => 1n } });
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    call({}, () => [{ ...law, check: () => false }], { arbitrary: { arbitrary: () => cycle } });
    // Neither is a promise of a value, which no law could refuse.
    call({}, someLaws, { arbitrary: { arbitrary: async () => 1 } });
    expect(results).toEqual([
      "someLaws laws > satisfies l: passed",
      "instance laws > satisfies l: Law 'l' failed for: [1]",
      "instance laws > satisfies l: Law 'l' failed for: [1]",
      `instance laws > satisfies l: Law 'l' failed for: ["1n"]`,
      "instance laws > satisfies l: Law 'l' failed for: [object]",
      "someLaws laws > satisfies l: laws(): `arbitrary()` must return a value, not a promise of one.",
    ]);
  });

  it.each<[string, unknown[], RegExp]>([
    ["no law generator", [{}, undefined, { arbitrary }], /second argument must be the function/],
    ["no law generator or options", [{}, undefined], /second argument must be the function/],
    ["no options", [{}, someLaws], /`arbitrary` option/],
    ["an arbitrary that makes nothing", [{}, someLaws, { arbitrary: {} }], /`arbitrary` option/],
    ["no iterations", [{}, someLaws, { arbitrary, iterations: 0 }], /positive integer, not 0/],
    ["NaN", [{}, someLaws, { arbitrary, iterations: NaN }], /positive integer, not NaN/],
    ["half", [{}, someLaws, { arbitrary, iterations: 1.5 }], /positive integer, not 1.5/],
    ["no laws", [{}, () => [], { arbitrary }], /gave no laws/],
    ["no arity", [{}, () => [{ ...law, arity: undefined }], { arbitrary }], /`arity` of law 'l'/],
    ["half an arity", [{}, () => [{ ...law, arity: 0.5 }], { arbitrary }], /0 or more, not 0.5/],
    ["a negative arity", [{}, () => [{ ...law, arity: -1 }], { arbitrary }], /0 or more, not -1/],
  ])("%s is an error", (_name, args, message) => {
    for (const [name, fn] of Object.entries(runner([]))) vi.stubGlobal(name, fn);
    expect(() => call(...args)).toThrow(message);
  });

  it.each(["describe", "it"])("no `%s` is an error, also when it names what is tested", (name) => {
    for (const [global, fn] of Object.entries(runner([]))) vi.stubGlobal(global, fn);
    vi.stubGlobal(name, undefined);
    for (const tested of [() => {}, someLaws]) {
      const instance = tested === someLaws ? {} : tested;
      expect(() => call(instance, someLaws, { arbitrary }, { [name]: tested })).toThrow(
        /found no /
      );
    }
  });

  it.each(["describe", "it"])("no `%s` is an error that says what to turn on", (missing) => {
    for (const [name, fn] of Object.entries(runner([]))) vi.stubGlobal(name, fn);
    vi.stubGlobal(missing, undefined);
    expect(() => call({}, someLaws, { arbitrary })).toThrow(/found no .*globals: true/);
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
    .map(
      (d) =>
        `TS${d.code} at ${text.slice(d.start!, d.start! + d.length!)}: ` +
        ts.flattenDiagnosticMessageText(d.messageText, " ")
    );
}

describe("laws(instance, lawGenerator, options) under plain tsc", () => {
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
  eq: (a, b) => a === b,
  arbitrary: { arbitrary: () => Math.floor(Math.random() * 100) },
});`;
    expect(tsc(example)).toEqual([]);
    const { code, messages } = expand(example);
    expect(messages).toEqual([]);
    expect(outcomes(code).results).toEqual(["add laws > satisfies associativity: passed"]);
  });

  it("accepts the example in the module's documentation", () => {
    const file = path.resolve(__dirname, "../src/laws/index.ts");
    const [, example] = /```typescript\n([^]*?)```/.exec(fs.readFileSync(file, "utf8"))!;
    const code = example.replace(/^ \* ?/gm, "").replace(/^import .*$/m, "");
    expect(
      tsc(`declare const eqString: Eq<string>;
declare const arbString: { arbitrary(): string };
declare const ArrayStack: new () => Stack<string>;
${code}`)
    ).toEqual([]);
  });

  it.each([
    [
      "an instance the laws are not for",
      `laws("text", semigroupLaws, ${OPTIONS});`,
      /^TS\d+ at "text": .*Semigroup</,
    ],
    ["no eq", `laws(sum, semigroupLaws, { arbitrary: arbNumber });`, /^TS\d+ at \{.*: .*eq/],
    [
      "an eq of another type",
      `laws(sum, semigroupLaws, { arbitrary: arbNumber, eq: "text" });`,
      /^TS\d+ at eq: .*Eq</,
    ],
    ["no arbitrary", `laws(sum, semigroupLaws, { eq: eqNumber });`, /^TS\d+ at \{.*: .*arbitrary/],
    [
      "no arbitrary, for laws that take only the instance",
      `laws(sum, (s: Semigroup<number>): LawSet => [], {});`,
      /^TS\d+ at \{\}: .*arbitrary/,
    ],
    [
      "a mode, which only the decorator has",
      `laws(sum, semigroupLaws, { mode: "property-test", eq: eqNumber, arbitrary: arbNumber });`,
      /^TS\d+ at mode: /,
    ],
    [
      "laws that take a third argument",
      `laws(sum, (s: Semigroup<number>, e: Eq<number>, n: number): LawSet => [], ${OPTIONS});`,
      /^TS\d+ at \{.*: .*never/,
    ],
  ])("rejects %s", (_name, call, error) => {
    expect(tsc(SUM + call)).toEqual([expect.stringMatching(error)]);
  });
});
