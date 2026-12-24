/**
 * Random small functions, full of branches, loops, `try`/`finally`, labelled
 * breaks, closures that assign, shadowed names, writes through aliases, `using`
 * wherever it may stand, built-ins a subclass overrides, properties whose type a
 * call changes, and early exits, with `assert:` blocks and postconditions about
 * whatever is in scope. Some call a function that takes a refined parameter in a
 * way that lets any number in: a method of an object literal, or a parameter
 * with a default. Many call a function with an `ensures:` of its own, true or
 * not, and assert what it says of the result: one of this file or another, under
 * its name or another name, recursive, `async`, replaced, or one that assigns its
 * parameters. With `arrays`, most test something of every element of an array,
 * and then assert it of an element, of another array that may be the same one,
 * or of them all.
 *
 * Each is compiled with proving on and with it off, run on every combination of
 * the inputs, and must give the same result or the same error, and leave its
 * arguments in the same state. A check removed that could fail shows up as a
 * difference.
 *
 * With calls (`judgeRandomCalls`), many call a function that has a `requires:`,
 * often one that what was just tested contradicts. What the build says of each
 * call is held against what its arguments are in every run.
 */

import { expect } from "vitest";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor, type ContractConditionRecord } from "@typesugar/core";
import { ContractProject } from "./contract-project.js";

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
    if (this.hasArrays && this.random() < 0.2) {
      const lists = ["xs", "ys", "qs", "bag.list"];
      return this.pick([
        `${this.pick(lists)}[${this.pick(["0", "1", "2"])}] = ${this.value()};`,
        `xs.length = 0;`,
        `ys.reverse();`,
        `bag.list = [-1];`,
      ]);
    }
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

  private leave(inLoop: boolean): string {
    return inLoop && this.random() < 0.6 ? this.pick(["break;", "continue;"]) : this.exit();
  }

  block(depth: number, known: readonly string[], inLoop = false): string {
    const out: string[] = [];
    let here = [...known];
    const length = 1 + Math.floor(this.random() * 3);
    for (let i = 0; i < length; i++) {
      if (depth > 0 && this.random() < 0.2) {
        const c = this.condition();
        out.push(`if (${c}) ${this.leave(inLoop)}`);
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
  /** Does it test the elements of arrays? */
  private hasArrays = false;
  /** The calls of functions with a `requires:`, if there are to be any. */
  calls?: Call[];

  /** Text that stands for a call, to be written in two ways. */
  private guarded(known: readonly string[]): string {
    const all = Object.keys(NEEDS);
    let needs = this.pick(all);
    let given = [this.argument(), this.argument()];
    // Often about what is known, which may be the opposite.
    const about = known.flatMap((c) => /^(!\()?(\S+) (\S+) ([^\s)]+)\)?$/.exec(c) ?? []);
    if (about.length > 0 && this.random() < 0.6) {
      const at = 5 * Math.floor((this.random() * about.length) / 5);
      const [, isNot, left, op, right] = about.slice(at, at + 5);
      const same = `P ${op} Q`;
      const opposite = all.find((n) => n === `!(${same})`) ?? same;
      needs = Boolean(isNot) === this.random() < 0.8 ? same : opposite;
      given = [left, right];
    }
    this.calls!.push({ needs, given });
    return `<<${this.calls!.length - 1}>>`;
  }

  /** A statement with such a call, in one of the places where it may stand. */
  private guardedCall(known: readonly string[]): string {
    const call = this.guarded(known);
    const later = `later${this.labels++}`;
    return this.pick([
      () => `${call};`,
      () => `${call};`,
      () => `${this.change()} ${call};`,
      () => `if (${call} > 0) { ${this.guarded(known)}; }`,
      () => `${this.condition()} && ${call};`,
      () => {
        const c = this.condition();
        return `x = ${c} ? ${this.guarded([...known, c])} : ${this.guarded([...known, `!(${c})`])};`;
      },
      () => `[1, 2].forEach(() => { ${call}; ${this.random() < 0.3 ? this.change() : ""} });`,
      () => `{ const ${later} = () => ${call}; ${this.change()} ${later}(); }`,
      () => `{ ${later}(); function ${later}(): void { ${call}; } }`,
      () =>
        `switch (k) { case 1: ${call}; case -1: ${this.guarded(["k === -1"])}; break; default: ${this.guarded(["k !== 1"])}; }`,
      () => `new (class { v = ${call}; })();`,
    ])();
  }

  private statement(depth: number, known: readonly string[], inLoop: boolean): string {
    if (this.calls && this.random() < 0.35) return this.guardedCall(known);
    if (this.random() < 0.2) return this.called(this.isAsync);
    const kind = this.random();
    const c = this.condition();
    const inside = [...known, c, c.split(" && ")[0]];
    if (depth <= 0 || kind < 0.4) return this.change();
    const body = (loop = inLoop, facts = inside) => this.block(depth - 1, facts, loop);
    if (this.hasArrays && this.random() < 0.6)
      return this.quantified(() => body(inLoop, known), inLoop);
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

  /** Something that changes an element of `array`, often one a loop has yet to reach. */
  private spoiling(array: string, says: string): string {
    if (/\bx\b/.test(says) && this.random() < 0.6) return `x = ${this.value()};`;
    // Nothing changes `vs`, a frozen array.
    const same =
      array === "vs"
        ? ["xs", "ys", "qs"]
        : array === "ps"
          ? ["qs"]
          : [array, array, "xs", "ys", "bag.list"];
    const a = this.pick(same);
    return this.pick([
      `${a}[1] = -1;`,
      `${a}[1] = -1;`,
      `${a}[0] = -1;`,
      `[${a}[1]] = [-1];`,
      `${a}.fill(-1);`,
      `${a}.pop();`,
      `for (const w of ys) { ${a}[1] = -1; }`,
      `exists(${a}, (e) => (${a}[1] = -1) > e);`,
      `exists(${a}, (e) => (${a}[1] = -1) > e);`,
    ]);
  }

  /** What a predicate says of `E`, an element at `I`. */
  private ofElement(): string {
    const op = this.pick([">", ">", ">=", "<", "<=", "!=="]);
    const one = `E ${op} ${this.pick(["0", "0", "0", "1", "ONE", "k", "j", "x", "x", "b.n", "I"])}`;
    const kind = this.random();
    if (kind < 0.6) return one;
    if (kind < 0.75) return `${one} && E ${this.pick(["< 5", "!== 1", "> -2", "< k"])}`;
    if (kind < 0.85) return `!(${one})`;
    return this.pick([
      `${one} || k > 0`,
      `Number.isFinite(E) && ${one}`,
      `E > 0 && spoil(b)`,
      `forall(ys, (d) => d <= E)`,
      `(xs[1] = -1) < E`,
      `(x = -x) !== 9`,
    ]);
  }

  /** `says` of every element of `array`, under a name that may be a variable's too. */
  private ofAll(array: string, says: string, kind = "forall"): string {
    const e = this.pick(["e", "each", "n", "x"]);
    // A name in the predicate would be the parameter's.
    const name = new RegExp(`\\b${e}\\b`).test(says) ? "e" : e;
    const names = says.includes("I") || this.random() < 0.2 ? `${name}, i` : name;
    return `${kind}(${array}, (${names}) => ${says.replace(/\bE\b/g, name).replace(/\bI\b/g, "i")})`;
  }

  /**
   * A test of every element of an array, and what may follow from it: of an
   * element in a loop or at an index, or of them all. Something may change
   * before, between or after.
   */
  private quantified(body: () => string, inLoop: boolean): string {
    const array = this.pick(["xs", "xs", "xs", "ys", "ps", "vs", "bag.list"]);
    const says =
      this.random() < 0.5 ? this.ofElement() : this.pick(["E > 0", "E > 0", "E >= 0", "E < 5"]);
    const maybe = (p: number): string =>
      this.random() < p ? (this.random() < 0.7 ? this.spoiling(array, says) : this.change()) : "";
    const about = (e: string, i: string): string => {
      const weaker =
        this.random() < 0.3 ? says.replace("E > ", "E >= ").replace("< 5", "< 9") : says;
      const pure = /spoil| = -/.test(weaker) ? "E > 0" : weaker;
      return pure.replace(/\bE\b/g, e).replace(/\bI\b/g, i);
    };
    // Sometimes of another array, which may be the same one.
    const other = (): string =>
      this.random() < 0.85 ? array : this.pick(["xs", "ys", "ps", "vs"]);
    const use = this.pick([
      () => {
        const declare = this.random() < 0.8 ? "const" : "let";
        const at = says.includes("I") ? "0" : "i";
        const checked = `assert: { ${about("v", at)}; }`;
        const inner = `for (const w of ${other()}) { ${maybe(0.3)} assert: { ${about("w", at)}; } }`;
        return `for (${declare} v of ${other()}) { ${maybe(0.1)} ${this.random() < 0.7 ? checked : inner} ${maybe(0.4)} ${this.random() < 0.15 ? checked : ""} ${this.random() < 0.1 ? "return v;" : ""} }`;
      },
      () => {
        const i = this.pick(["0", "0", "1", "x", "k", "j", "n", "n"]);
        const of = other();
        const isIn = this.pick([
          `${of}.length > ${i}`,
          `${of}.length > ${i} && ${i} >= 0`,
          `Number.isInteger(${i}) && ${i} >= 0 && ${i} < ${of}.length`,
          // Each part of that in turn left out.
          `Number.isInteger(${i}) && ${i} >= 0`,
          `Number.isInteger(${i}) && ${i} < ${of}.length`,
          `${i} >= 0 && ${i} < ${of}.length`,
          `!(${i} < 0 || ${i} >= ${of}.length)`,
          `${of}.length !== 0`,
          `${of}.length`,
          `k > 0`,
        ]);
        return `if (${isIn}) { ${maybe(0.15)} assert: { ${about(`${of}[${i}]`, i)}; } }`;
      },
      () => {
        const goal = about("E", "I");
        return `${maybe(0.15)} assert: { ${this.ofAll(other(), goal, this.random() < 0.9 ? "forall" : "exists")}; }`;
      },
      () =>
        `assert: { forall(range(${this.pick(["0", "1", "x"])}, ${array}.length), (i) => ${array}[i] > 0); }`,
    ]);
    const test =
      this.random() < 0.9
        ? this.ofAll(array, says, this.random() < 0.95 ? "forall" : "exists")
        : `forall(range(0, ${array}.length), (i) => ${array}[i] > 0)`;
    const kind = this.random();
    if (kind < 0.25) return `if (!${test}) ${this.leave(inLoop)} ${maybe(0.15)} ${use()} ${use()}`;
    if (kind < 0.3) return `if (!${test}) { ${use()} } ${use()}`;
    if (kind < 0.4) return `${maybe(0.15)} ${use()} ${maybe(0.2)} ${use()}`;
    if (kind < 0.5 && !/spoil| = -/.test(test)) return `assert: { ${test}; } ${use()}`;
    return `if (${test}) { ${maybe(0.15)} ${use()} ${this.random() < 0.3 ? body() : ""} ${use()} }`;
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
        `do { switch (k) { case 1: { using held = spoiling(b); ${body()} } default: ${body()} } } while (false);`,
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

  fn(name: string, isAsync: boolean, hasArrays: boolean): string {
    this.isAsync = isAsync;
    this.hasArrays = hasArrays;
    const requires =
      hasArrays && this.random() < 0.4
        ? this.pick([
            "forall(xs, (e) => e > 0)",
            "forall(ps, (e) => e > 0)",
            "forall(vs, (e) => e > 0)",
            "forall(ys, (e) => e < k)",
          ])
        : this.random() < 0.4
          ? this.atom().replace(/\bx\b(?!s)/g, "k")
          : undefined;
    const safe = (c: string) => !/\b[xy]\b/.test(c);
    const known = requires && safe(requires) ? [requires] : [];
    let post = this.pick(["result", "result", "n", "b.n"]);
    post += ` ${this.pick([">", ">=", "<", "<=", "!=="])} ${this.pick(["0", "1", "-1", "k"])}`;
    // Sometimes the precondition again, which holds unless the body changes something.
    if (known.length > 0 && this.random() < 0.5) post = known[0];
    if (hasArrays && this.random() < 0.3)
      post = this.pick(["xs", "ps", "vs"].map((array) => `forall(${array}, (e) => e > 0)`));
    const head = isAsync ? "export async function" : "export function";
    return `${head} ${name}(n: number, k: number, b: Box, c: Box, xs: number[], ys: number[], ps: Positive[], vs: Vec<Positive, number>): ${isAsync ? "Promise<number>" : "number"} {
      ${known.length > 0 ? `requires: { ${requires}; }` : ""}
      ${this.random() < 0.6 ? `ensures: { ${post}; }` : ""}
      const sly: Set<number> = new Sly(b);
      let x = ${this.pick(["n", "k", "1"])};
      let y = k;
      const j = n;
      const qs: number[] = ps;
      const bag = { list: ${hasArrays ? this.pick(["xs", "ys"]) : "xs"} };
      const m: Mixed = { v: ${this.pick(["n", "k"])} };
      const w: Mixed = { v: ${this.pick(["n", "k", "1"])} };
      const assignY = () => { y = -1; };
      ${this.random() < 0.35 ? this.chained() : ""}
      ${this.block(3, known)}
      ${this.exit()}
    }`;
  }
}

/** What the functions that `Generator.calls` are of need of their `p` and `q`. */
const NEEDS: Readonly<Record<string, string>> = Object.fromEntries(
  [
    ...[">", ">=", "<", "<=", "===", "!=="].flatMap((op) => [`P ${op} Q`, `!(P ${op} Q)`]),
    ...["P > 0", "P < 0", "P < 0 || P > 1", "P >= 0 && Q > 0", "P > 0 && P < Q"],
    ...["P + Q > 0", "P - Q < 1", "P % 2 === 0", "P * 2 > Q", "Math.max(P, 0) === P"],
    ...["Number.isFinite(P)", "P !== 0 || Q !== 0"],
  ].map((says, i) => [says, `need${i}`])
);

interface Call {
  /** A key of `NEEDS`. */
  readonly needs: string;
  readonly given: readonly string[];
}

interface Callee {
  readonly call: string;
  /** Its promise: `R` is the result, `P` and `Q` the parameters. */
  readonly says: string;
  readonly isAsync: boolean;
}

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

/** The arguments `(n, k, b, c, xs, ys, ps, vs)` of a random function. */
function inputs(
  numbers: readonly number[],
  states: readonly number[],
  arrays: ReadonlyArray<readonly number[]>
): Array<() => unknown[]> {
  const out: Array<() => unknown[]> = [];
  for (const n of numbers) {
    for (const k of [-1, 1, NaN]) {
      for (const state of states) {
        for (const xs of arrays) {
          out.push(() => [
            n,
            k,
            { n: state },
            { n: 1 },
            [...xs],
            [...xs, -1],
            [1, 2],
            Object.freeze([1, 2]),
          ]);
          // `b` and `c` the same object, `xs` and `ys` the same array, and `ps`
          // written through a wider type before the call.
          out.push(() => {
            const box = { n: state };
            const both = [...xs];
            return [n, k, box, box, both, both, xs.length > 1 ? [-3] : [], Object.freeze([])];
          });
        }
      }
    }
  }
  return out;
}

const INPUTS = {
  plain: inputs([-1, 0, 0.5, 1, 2, NaN, Infinity], [-1, 0, 1, NaN], [[], [1], [-1, 1], [NaN, 0.5]]),
  arrays: inputs([-1, 0, 0.5, 1, NaN], [-1, 1], [[], [1], [-1, 1], [1, NaN], [2, 1, 0.5]]),
};

interface Options {
  readonly seed: number;
  readonly functions: number;
  readonly arrays: boolean;
}

/** `functions` random functions, and what they use, as a project. */
function writePrograms(options: Options, calls?: Call[]) {
  const generator = new Generator(mulberry32(options.seed));
  generator.calls = calls;
  const takers = Array.from({ length: 24 }, (_, i) => generator.takes(`take${i}`));
  const callees = Array.from({ length: 80 }, (_, i) => generator.callee(`g${i}`));
  const names = Array.from({ length: options.functions }, (_, i) => `f${i}`);
  const isAsync = (i: number): boolean => i % 5 === 0;
  const sources = names.map((name, i) => generator.fn(name, isAsync(i), options.arrays));
  const files = {
    "programs.ts": `import "@typesugar/contracts/syntax";
import { exists, forall, range } from "@typesugar/contracts";
import { Finite, NonNegative, Positive, type Vec } from "@typesugar/type-system";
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
  };
  return { files, names, sources, isAsync };
}

const LIB = { lib: ["lib.es2022.d.ts", "lib.esnext.disposable.d.ts"] };

/**
 * Write `functions` random functions, and compare them with proving on and off.
 * Returns the conditions whose checks were removed.
 */
export async function compareRandomPrograms(
  options: Options
): Promise<readonly ContractConditionRecord[]> {
  const { files, names, sources, isAsync } = writePrograms(options);
  const project = new ContractProject(files, LIB);
  const compile = (proveAtCompileTime: boolean): Record<string, any> => {
    contracts.setContractConfig({ mode: "full", proveAtCompileTime });
    for (const file of ["programs.ts", "callees.ts"]) {
      expect(project.transform(file).errors).toEqual([]);
    }
    return project.load("programs.ts");
  };
  try {
    const proven = compile(true);
    const removed = contractsReportFor(project.program).conditions.filter(
      (c) => c.outcome === "removed"
    );
    const checked = compile(false);
    const different: string[] = [];
    for (const [i, name] of names.entries()) {
      if (different.length === 3) break;
      const runs = INPUTS[options.arrays ? "arrays" : "plain"].map((args) => [
        outcomeOf(proven[name], args),
        outcomeOf(checked[name], args),
      ]);
      const outcomes = isAsync(i) ? await Promise.all(runs.map((r) => Promise.all(r))) : runs;
      const bad = outcomes.find(([one, other]) => one !== other);
      if (bad) different.push(`${sources[i]}\nproven: ${bad[0]}\nchecked: ${bad[1]}`);
    }
    expect(different).toEqual([]);
    return removed;
  } finally {
    contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
    project.dispose();
  }
}

/** What the build said of a call, and how often what it needs was true and false there. */
export interface JudgedCall extends Call {
  readonly said: "broken" | "unknown" | "nothing";
  met: number;
  broken: number;
}

const [BROKEN, UNPROVEN] = [9901, 9902];

/**
 * Write `functions` random functions with calls in them, and hold what the build
 * says of each against every run. `nothing` is a call that is proven, or that the
 * build takes for one that never runs.
 *
 * In the runs, a call only notes whether its condition is true, and carries on.
 */
export async function judgeRandomCalls(options: Options): Promise<readonly JudgedCall[]> {
  const calls: Call[] = [];
  const { files, names, isAsync } = writePrograms(options, calls);
  const written = files["programs.ts"];
  const needs = Object.entries(NEEDS).map(
    ([says, name]) =>
      `function ${name}(p: number, q: number): number { requires: { ${inParameters(says)}; } return 1; }`
  );

  // To be judged: the calls as they are, and where each one starts.
  const starts = new Map<number, number>();
  let judged = "";
  let end = 0;
  for (const match of written.matchAll(/<<(\d+)>>/g)) {
    const { needs: says, given } = calls[Number(match[1])];
    judged += written.slice(end, match.index);
    starts.set(judged.length, Number(match[1]));
    judged += `${NEEDS[says]}(${given.join(", ")})`;
    end = match.index + match[0].length;
  }
  judged += `${written.slice(end)}\n${needs.join("\n")}\n`;
  const said = new Map<number, JudgedCall["said"]>();
  const toJudge = new ContractProject({ ...files, "programs.ts": judged }, LIB);
  const configure = (proveAtCompileTime: boolean): void =>
    contracts.setContractConfig({
      mode: "full",
      proveAtCompileTime,
      warnOnUnprovenCallSite: proveAtCompileTime ? "warn" : "off",
    });
  try {
    configure(true);
    for (const { code, start } of toJudge.transform("programs.ts").diagnostics) {
      const call = starts.get(start);
      // The functions with an `ensures:` that call each other have no `requires:`.
      expect([BROKEN, UNPROVEN]).toContain(code);
      if (call !== undefined) said.set(call, code === BROKEN ? "broken" : "unknown");
    }
  } finally {
    configure(false);
    toJudge.dispose();
  }

  // To be run.
  const results = calls.map(
    (call, i): JudgedCall => ({
      ...call,
      said: said.get(i) ?? "nothing",
      met: 0,
      broken: 0,
    })
  );
  const noted = written.replace(/<<(\d+)>>/g, (_, i: string) => {
    const { needs: says, given } = calls[Number(i)];
    return `note(${i}, (p, q) => ${inParameters(says)}, ${given.join(", ")})`;
  });
  const toRun = new ContractProject(
    {
      ...files,
      "programs.ts": `${noted}
export const notes: { add(call: number, isMet: boolean): void } = { add() {} };
function note(call: number, isMet: (p: number, q: number) => boolean, p: number, q: number): number {
  notes.add(call, isMet(p, q));
  return 1;
}
`,
    },
    LIB
  );
  try {
    const programs = toRun.load("programs.ts");
    programs.notes.add = (call: number, isMet: boolean) => {
      results[call][isMet ? "met" : "broken"]++;
    };
    for (const [i, name] of names.entries()) {
      for (const args of INPUTS[options.arrays ? "arrays" : "plain"]) {
        const outcome = outcomeOf(programs[name], args);
        if (isAsync(i)) await outcome;
      }
    }
  } finally {
    toRun.dispose();
  }
  return results;
}

const inParameters = (says: string): string => says.replace(/\bP\b/g, "p").replace(/\bQ\b/g, "q");
