/**
 * Proving changes no behaviour (PEP-069 Waves 3 and 4).
 *
 * Random small functions, full of branches, loops, `try`/`finally`, labelled
 * breaks, closures that assign, shadowed names, writes through aliases, `using`
 * wherever it may stand, built-ins a subclass overrides, properties whose type a
 * call changes, and early exits, with `assert:` blocks and postconditions about
 * whatever is in scope. Some call a function that takes a refined parameter in a
 * way that lets any number in: a method of an object literal, or a parameter
 * with a default. Many call a function with an `ensures:` of its own, true or
 * not, and assert what it says of the result: one of this file or another, under
 * its name or another name, recursive, `async`, replaced, or one that assigns its
 * parameters. Each is compiled with proving on and with it off, run on every
 * combination of the inputs, and must give the same result or the same error,
 * and leave its arguments in the same state. A check removed that could fail
 * shows up as a difference.
 */

import { describe, it, expect, afterAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor } from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Generator {
  private labels = 0;
  constructor(private readonly random: () => number) {}

  private pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.random() * xs.length)];
  }

  /** A few terms and constants only, so that conditions keep meeting the same ones. */
  private term(): string {
    return this.pick([
      "n",
      "n",
      "k",
      "x",
      "x",
      "y",
      "b.n",
      "b.n",
      "c.n",
      "xs[0]",
      "xs[x]",
      "-n",
      "-x",
    ]);
  }

  private atom(): string {
    const op = this.pick([">", ">=", "<", "<=", "===", "!=="]);
    const kind = this.random();
    if (kind < 0.7) return `${this.term()} ${op} ${this.pick(["0", "0", "1", "-1", "ONE"])}`;
    if (kind < 0.85) return `${this.term()} ${op} ${this.term()}`;
    if (kind < 0.93) return `Number.isFinite(${this.pick(["n", "x", "k"])})`;
    return `xs.length ${op} 1`;
  }

  /** About `m.v` and `w.v`, which hold a number or a string. */
  private mixed(): string {
    return this.pick([
      `typeof m.v === "number" && typeof w.v === "number"`,
      `typeof m.v === "number" && m.v > 0`,
      `m.v > w.v && w.v > ${this.pick(["0", "1"])}`,
      `w.v > m.v && m.v > ${this.pick(["0", "1"])}`,
      `m.v > ${this.pick(["0", "1"])}`,
      `typeof m.v !== "string" && b.n > 0`,
    ]);
  }

  condition(): string {
    if (this.random() < 0.15) return this.mixed();
    const kind = this.random();
    if (kind < 0.6) return this.atom();
    if (kind < 0.75) return `!(${this.atom()})`;
    if (kind < 0.88) return `${this.atom()} && ${this.atom()}`;
    if (kind < 0.94) return `${this.atom()} || ${this.atom()}`;
    return this.pick([
      `${this.atom()} && spoil(b)`,
      `${this.atom()} && sly.has(1)`,
      `${this.atom()} && (x = -x) !== 9`,
    ]);
  }

  /** What a condition says, or something it may imply. */
  private assertion(known: readonly string[]): string {
    const pure = known.filter(
      (c) => !c.includes("spoil") && !c.includes("sly") && !c.includes("(x =")
    );
    const plain = pure.length > 0 && this.random() < 0.7 ? this.pick(pure) : this.atom();
    const weaker =
      this.random() < 0.5 ? plain.replace(/ > /, " >= ").replace(/ < /, " <= ") : plain;
    return `assert: { ${weaker}; }`;
  }

  private value(): string {
    return this.pick(["0", "1", "-1", "n", "k", "x", "-x", "x + 1", "b.n", "xs[0]", "y"]);
  }

  private change(): string {
    if (this.random() < 0.2) {
      return this.pick([
        `retype(m, w);`,
        `retype(w, m);`,
        `m.v = ${this.value()};`,
        `x = ${this.taker()}(${this.value()});`,
        `x = ${this.taker()}(${this.value()});`,
      ]);
    }
    return this.pick([
      `x = ${this.value()};`,
      `x = ${this.value()};`,
      `n = ${this.value()};`,
      `x++;`,
      `b.n = ${this.value()};`,
      `c.n = ${this.value()};`,
      `xs[0] = ${this.value()};`,
      `spoil(b);`,
      `assignY();`,
      `[x] = [${this.value()}];`,
      `({ n: x } = b);`,
      `sly.has(1);`,
    ]);
  }

  private exit(): string {
    const kind = this.random();
    if (kind < 0.7) return `return ${this.value()};`;
    if (kind < 0.85) return `return ${this.condition()} ? ${this.value()} : ${this.value()};`;
    return `throw new Error("thrown");`;
  }

  /** An early exit, and the condition that holds after it. */
  private leaving(c: string, inLoop: boolean): string {
    const leave = inLoop && this.random() < 0.6 ? this.pick(["break;", "continue;"]) : this.exit();
    return `if (${c}) ${leave}`;
  }

  block(depth: number, known: readonly string[], inLoop = false): string {
    const out: string[] = [];
    let here = [...known];
    const length = 1 + Math.floor(this.random() * 3);
    for (let i = 0; i < length; i++) {
      if (depth > 0 && this.random() < 0.2) {
        const c = this.condition();
        out.push(this.leaving(c, inLoop));
        // Part of a condition with an effect still says something after it.
        here = [...here, `!(${c})`, `!(${c.split(" && ")[0]})`];
      } else {
        out.push(this.statement(depth, here, inLoop));
      }
      if (this.random() < 0.5) out.push(this.assertion(here));
    }
    return out.join(" ");
  }

  private readonly callees: Callee[] = [];

  /**
   * A function with an `ensures:` that its body keeps, or doesn't, and what the
   * file that calls it declares for it.
   */
  callee(name: string): { readonly theirs: string; readonly ours: string } {
    const says = this.pick(["R >= P", "R >= Q", "R > Q", "R >= 0", "R > 0", "R <= Q", "R !== P"]);
    const least = says.includes("0") ? "0" : says.at(-1)!.toLowerCase();
    const isAsync = this.random() < 0.2;
    const [promise, wait] = isAsync ? ["Promise<number>", "await "] : ["number", ""];
    const params = this.pick(["p: number, q: number", "p: number, q = -5", "p = -5, q?: number"]);
    // Another function of the same promise, or this one: a proof may go in a circle.
    const isLocal = this.random() < 0.6;
    const [again, isMutual] = this.pick([
      [name, false],
      [`${name}b`, true],
    ]);
    const down = `if (p > 0 && p < 4) { const v = ${wait}F(p - 1, q as number); return v; }`;
    const body = this.pick([
      `return Math.max(p, q as number, 0) + 1;`,
      `return p;`,
      `return ${least};`,
      `if (p >= ${least}) return p; return ${least} as number;`,
      `q = -5; return p;`,
      `p = -5; return Math.max(q as number, 0);`,
      `arguments[1] = -5; return p;`,
      `try { return 1; } finally { if (p < 0) return p; }`,
      `${down.replace("F", again)} return p;`,
      `${down.replace("F", again)} return ${least} as number;`,
    ]);
    const condition = says.replace("R", "result").replace("P", "p").replace("Q", "q");
    const text = (own: string, code: string, before = "function "): string =>
      `${isAsync ? "async " : ""}${before}${own}(${params}): ${promise} { ensures: { ${condition}; } ${code} }`;
    const pair = isMutual && body.includes(again);
    const mutual = pair ? `export ${text(again, body.replaceAll(again, name))}` : "";
    const plain = `export ${text(name, body)}\n${mutual}`;
    const add = (call: string): void => void this.callees.push({ call, says, isAsync });
    const place = (code: string, imported: string): { theirs: string; ours: string } =>
      isLocal
        ? { theirs: "", ours: code.replaceAll("export ", "") }
        : { theirs: code, ours: `import { ${imported} } from "./callees.js";` };
    const low = `(() => ${isAsync ? "Promise.resolve(-1)" : "-1"}) as any`;
    return this.pick([
      () => (add(name), place(plain, name)),
      () => (add(name), place(plain, name)),
      () => (add(name), place(plain, name)),
      () => {
        add(`${name}c`);
        const own = place(plain, `${name} as ${name}c`);
        return isLocal ? { ...own, ours: `${own.ours}\nconst ${name}c = ${name};` } : own;
      },
      () => {
        add(`${name}K.m`);
        const method = text("m", body.replaceAll(name, `${name}K.m`), "").replace(
          /^(async )?/,
          "static $1"
        );
        // A static method has no `b` twin: it calls itself.
        const code = `export class ${name}K { ${method.replaceAll(`${name}K.mb`, `${name}K.m`)} }`;
        const over = this.random() < 0.4 ? `\n${name}K.m = ${low};` : "";
        const own = place(code, `${name}K`);
        return { ...own, ours: own.ours + over };
      },
      () => (add(name), place(`${plain}\n(${name} as any) = ${low};`, name)),
      () => {
        add(`${name}v`);
        const own = place(plain, name);
        return { ...own, ours: `${own.ours}\nlet ${name}v = ${name}; ${name}v = ${low};` };
      },
    ])();
  }

  /** `const v = f(a, b);`, something that may change `a`, and what `f` says of the three. */
  private called(isAsync: boolean): string {
    const callee = this.pick(this.callees.filter((c) => isAsync || !c.isAsync));
    const v = `v${this.labels++}`;
    const x = this.pick(["x", "n"]);
    const given =
      this.random() < 0.15
        ? [x, `(${x} = ${this.pick(["5", "-2"])})`] // the function has the old value of the first
        : [this.argument(), this.argument()].slice(0, this.random() < 0.85 ? 2 : 1);
    const [p, q = "k"] = given;
    // Of an argument with an effect, the variable it leaves.
    const name = (a: string): string => /^\((\w) = /.exec(a)?.[1] ?? a;
    let says = callee.says.replace("R", v).replace("P", name(p)).replace("Q", name(q));
    if (this.random() < 0.3) says = says.replace(" > ", " >= ").replace(" !== ", " <= ");
    if (this.random() < 0.15) says = says.replace(/\S+$/, this.pick(["0", "k", "j", "-1"]));
    const call = `${callee.isAsync ? "await " : ""}${callee.call}(${given.join(", ")})`;
    const declare = this.random() < 0.9 ? "const" : "let";
    const between = this.random() < 0.3 ? this.change() : "";
    const spoilt = declare === "let" && this.random() < 0.5 ? `${v} = -1;` : "";
    const after = this.pick(["", "", `x = ${v};`, `return ${v};`]);
    return `{ ${declare} ${v} = ${call}; ${between} ${spoilt} assert: { ${says}; } ${after} }`;
  }

  private argument(): string {
    return this.pick([
      "k",
      "k",
      "j",
      "j",
      "n",
      "x",
      "y",
      "0",
      "1",
      "-1",
      "ONE",
      "b.n",
      "(x = 5)",
      "(n = -2)",
    ]);
  }

  /** Is the function being written `async`? */
  private isAsync = false;

  private statement(depth: number, known: readonly string[], inLoop: boolean): string {
    if (this.random() < 0.2) return this.called(this.isAsync);
    const kind = this.random();
    const c = this.condition();
    const inside = [...known, c, c.split(" && ")[0]];
    if (depth <= 0 || kind < 0.4) return this.change();
    const body = (loop = inLoop, facts = inside) => this.block(depth - 1, facts, loop);
    if (this.random() < 0.15) return this.disposing(() => body(true, known));
    if (this.random() < 0.08) return this.chained();
    if (kind < 0.6)
      return `if (${c}) { ${body()} } else { ${body(inLoop, [...known, `!(${c})`])} }`;
    if (kind < 0.66) return `for (let i = 0; i < 2; i++) { ${body(true, known)} }`;
    if (kind < 0.72) return `for (let i = 0; i < 2 && (${c}); i++) { ${body(true)} }`;
    if (kind < 0.76) return `for (let n of xs) { ${body(true, known)} }`;
    if (kind < 0.8)
      return `switch (n) { case 0: ${body(false, known)} case 1: ${body(false, known)} default: ${body(false, known)} }`;
    if (kind < 0.86) return `try { ${body(false, known)} } finally { ${this.block(0, known)} }`;
    if (kind < 0.93)
      return `try { ${body(false, known)} throw new Error("tried"); } catch { ${body(false, known)} }`;
    if (kind < 0.97) {
      const out = `out${this.labels++}`;
      return `${out}: { if (${c}) { ${this.change()} break ${out}; } ${body(false, known)} }`;
    }
    return `{ let n = ${this.value()}; ${body(false, known)} }`;
  }

  /** A chain of comparisons that proves the assertion only while both sides are numbers. */
  private chained(): string {
    const [a, b] = this.pick([
      ["m.v", "w.v"],
      ["w.v", "m.v"],
    ]);
    const least = this.pick(["0", "1"]);
    const between = this.pick([`retype(m, w);`, `retype(w, m);`, this.change(), this.change()]);
    return `if (typeof m.v === "number" && typeof w.v === "number") { ${between} if (${a} > ${b} && ${b} > ${least}) { assert: { ${a} > ${least}; } } }`;
  }

  /** `using`, in each place it may stand. */
  private disposing(body: () => string): string {
    const i = `i${this.labels++}`;
    return this.pick([
      () => `do { using held = spoiling(b); ${body()} } while (false);`,
      () => `{ let ${i} = 0; for (using held = spoiling(b); ${i} < 2; ${i}++) { ${body()} } }`,
      () => `for (using held of [spoiling(b)]) { ${body()} }`,
      () =>
        `do { switch (k) { case 1: using held = spoiling(b); ${body()} default: ${body()} } } while (false);`,
    ])();
  }

  private readonly takers: string[] = [];
  private taker(): string {
    return this.pick(this.takers);
  }

  /** `const name = (x: number) => number`, which hands `x` to a refined parameter. */
  takes(name: string): string {
    const [type, says] = this.pick([
      ["Positive", "p > 0"],
      ["NonNegative", "p >= 0"],
      ["Finite", "Number.isFinite(p)"],
    ]);
    const body = `{ requires: { ${says}; } ${this.random() < 0.5 ? "return p;" : "return p - 1;"} }`;
    const method = `{ m(p: ${type}): number ${body} }`;
    const byDefault = `p: ${type} = ${type}.refine(1)`;
    this.takers.push(name);
    return this.pick([
      // The caller is checked, so the parameter's facts hold.
      () => `const ${name}$: { m(p: ${type}): number } = ${method};
const ${name} = (x: number): number => (${type}.is(x) ? ${name}$.m(x) : 0);`,
      // TypeScript lets each of these stand for a method that takes any number. (Not
      // here: a literal in a variable with no type written, given to a `Taker`
      // later. The guide lists that as a trusted route.)
      () => `const ${name}$: Taker = ${method};
const ${name} = (x: number): number => ${name}$.m(x);`,
      () => `const ${name}$: Taker | string = ${method};
const ${name} = (x: number): number => (typeof ${name}$ === "string" ? 0 : ${name}$.m(x));`,
      () => `const ${name}$: Taker = register(${method});
const ${name} = (x: number): number => ${name}$.m(x);`,
      () => `const ${name}$: { [name: string]: number | Taker } = { it: ${method} };
const ${name} = (x: number): number => (${name}$.it as Taker).m(x);`,
      // A function that needs no argument may be given one.
      () => `function ${name}$(${byDefault}): number ${body}
const ${name}$none: () => number = ${name}$;
const ${name} = (x: number): number => [x].map(${name}$none)[0];`,
      () => `const ${name}$ = { m(${byDefault}): number ${body} };
const ${name}$none: { m(): number } = ${name}$;
const ${name} = (x: number): number => [x].map(${name}$none.m)[0];`,
    ])();
  }

  fn(name: string, isAsync: boolean): string {
    this.isAsync = isAsync;
    const requires = this.random() < 0.4 ? this.atom().replace(/\bx\b(?!s)/g, "k") : undefined;
    const safe = (c: string) => !/\b[xy]\b/.test(c);
    const known = requires && safe(requires) ? [requires] : [];
    let post = this.pick(["result", "result", "n", "b.n"]);
    post += ` ${this.pick([">", ">=", "<", "<=", "!=="])} ${this.pick(["0", "1", "-1", "k"])}`;
    // Sometimes the precondition again, which holds unless the body changes something.
    if (known.length > 0 && this.random() < 0.5) post = known[0];
    const head = isAsync ? "export async function" : "export function";
    return `${head} ${name}(n: number, k: number, b: Box, c: Box, xs: number[]): ${isAsync ? "Promise<number>" : "number"} {
      ${known.length > 0 ? `requires: { ${requires}; }` : ""}
      ${this.random() < 0.6 ? `ensures: { ${post}; }` : ""}
      const sly: Set<number> = new Sly(b);
      let x = ${this.pick(["n", "k", "1"])};
      let y = k;
      const j = n;
      const m: Mixed = { v: ${this.pick(["n", "k"])} };
      const w: Mixed = { v: ${this.pick(["n", "k", "1"])} };
      const assignY = () => { y = -1; };
      ${this.random() < 0.35 ? this.chained() : ""}
      ${this.block(3, known)}
      ${this.exit()}
    }`;
  }
}

interface Callee {
  readonly call: string;
  /** Its promise: `R` is the result, `P` and `Q` the parameters. */
  readonly says: string;
  readonly isAsync: boolean;
}

const FUNCTIONS = 400;
const generator = new Generator(mulberry32(0x5eed));
const takers = Array.from({ length: 24 }, (_, i) => generator.takes(`take${i}`));
const callees = Array.from({ length: 80 }, (_, i) => generator.callee(`g${i}`));
const names = Array.from({ length: FUNCTIONS }, (_, i) => `f${i}`);
const isAsync = (i: number): boolean => i % 5 === 0;
const sources = names.map((name, i) => generator.fn(name, isAsync(i)));
const project = new ContractProject(
  {
    "programs.ts": `import "@typesugar/contracts/syntax";
import { Finite, NonNegative, Positive } from "@typesugar/type-system";
interface Box { n: number }
interface Mixed { v: number | string }
interface Taker { m(p: number): number }
function register<T extends Taker>(taker: T): T { return taker; }
/** Strings compare as text with each other and as numbers with a number: "a" > "10" > 1, but not "a" > 1. */
function retype(a: Mixed, b: Mixed): void { a.v = "a"; b.v = "10"; }
const ONE = 1;
function spoil(b: Box): boolean { b.n = -b.n; return true; }
function spoiling(b: Box): Disposable { return { [Symbol.dispose]() { spoil(b); } }; }
class Sly extends Set<number> {
  constructor(private readonly b: Box) { super(); }
  override has(): boolean { return spoil(this.b); }
}
${takers.join("\n")}
${callees.map((c) => c.ours).join("\n")}
${sources.join("\n")}
`,
    "callees.ts": `import "@typesugar/contracts/syntax";
${callees.map((c) => c.theirs).join("\n")}
`,
  },
  { lib: ["lib.es2022.d.ts", "lib.esnext.disposable.d.ts"] }
);

afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  project.dispose();
});

/** What a run did, NaN and -0 told apart from other values. */
function outcomeOf(
  f: (...args: unknown[]) => unknown,
  args: () => unknown[]
): string | Promise<string> {
  const given = args();
  const show = (v: unknown): string =>
    Array.isArray(v)
      ? `[${v.map(show).join()}]`
      : v !== null && typeof v === "object"
        ? show((v as { n: number }).n)
        : Object.is(v, -0)
          ? "-0"
          : String(v);
  const returned = (v: unknown): string => `returned ${show(v)}; left ${show(given)}`;
  const threw = (e: unknown): string =>
    `threw ${(e as Error).name}: ${(e as Error).message}; left ${show(given)}`;
  try {
    const value = f(...given);
    return value instanceof Promise ? value.then(returned, threw) : returned(value);
  } catch (e) {
    return threw(e);
  }
}

const NUMBERS = [-1, 0, 0.5, 1, 2, NaN, Infinity];
const inputs: Array<() => unknown[]> = [];
for (const n of NUMBERS) {
  for (const k of [-1, 1, NaN]) {
    for (const state of [-1, 0, 1, NaN]) {
      for (const xs of [[], [1], [-1, 1], [NaN, 0.5]]) {
        inputs.push(() => [n, k, { n: state }, { n: 1 }, [...xs]]);
        // `b` and `c` the same object.
        inputs.push(() => {
          const box = { n: state };
          return [n, k, box, box, [...xs]];
        });
      }
    }
  }
}

describe("a function does the same with proving on and off", () => {
  const compile = (proveAtCompileTime: boolean): Record<string, any> => {
    contracts.setContractConfig({ mode: "full", proveAtCompileTime });
    for (const file of ["programs.ts", "callees.ts"]) {
      expect(project.transform(file).errors).toEqual([]);
    }
    return project.load("programs.ts");
  };

  it("for random functions on every input", async () => {
    const proven = compile(true);
    const removed = contractsReportFor(project.program).conditions.filter(
      (c) => c.outcome === "removed"
    );
    const checked = compile(false);
    const different: string[] = [];
    for (const [i, name] of names.entries()) {
      const runs = inputs.map((args) => [
        outcomeOf(proven[name], args),
        outcomeOf(checked[name], args),
      ]);
      const outcomes = isAsync(i) ? await Promise.all(runs.map((r) => Promise.all(r))) : runs;
      const bad = outcomes.find(([one, other]) => one !== other);
      if (bad) different.push(`${sources[i]}\nproven: ${bad[0]}\nchecked: ${bad[1]}`);
    }
    expect(different.slice(0, 3)).toEqual([]);
    // Not vacuous: the prover did remove checks, of both kinds.
    expect(removed.filter((c) => c.kind === "assert").length).toBeGreaterThan(100);
    expect(removed.filter((c) => c.kind === "ensures").length).toBeGreaterThan(5);
    // Of these, some about the properties that hold a number or a string.
    expect(removed.filter((c) => /\b[mw]\.v\b/.test(c.condition)).length).toBeGreaterThan(5);
    // Some because of what a function called says of its result.
    const byCallee = removed.filter((c) => c.trusts?.some((t) => t.source === "callee-ensures"));
    expect(byCallee.length).toBeGreaterThan(20);
    // The takers whose callers are checked, and those alone.
    expect(removed.filter((c) => c.kind === "requires").length).toBeGreaterThan(0);
  }, 120_000);
});
