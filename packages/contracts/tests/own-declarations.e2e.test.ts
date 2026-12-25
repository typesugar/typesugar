/**
 * A `requires:` or `ensures:` that uses what its function declares. The check
 * of a `requires:` moved above a variable's declaration and threw a
 * ReferenceError at every call, and that of an `ensures:` ran outside the
 * function's own scope, where the same name could be something else. `check`
 * reported neither.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { PreconditionError, PostconditionError } from "@typesugar/contracts";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { old } from "@typesugar/contracts";
`;

const FILES: Record<string, string> = {
  "requires.ts": `${HEADER}
export function above(n: number): number { const twice = n * 2; requires: twice > 0; return n / 2; }
export function below(n: number): number { requires: { n > 0; n < most; } const most = 5; return n; }
export function pattern(xs: number[]): number { const { length: size } = xs; requires: size > 0; return 1; }
export function hoisted(n: number): number { requires: n !== last; var last = n; return n; }
export function made(n: unknown): number { class Own {} requires: !(n instanceof Own); return 1; }
export function shorthand(n: number): number { const least = 0; requires: Object.values({ least, n }).every((x) => x >= 0); return n; }
const depth = Number("5");
export function shadowed(k: number): number { requires: depth > 0; ensures: result > 0; var depth = k; return depth; }
export class Account {
  balance = 5;
  /** @pure */ has(n: number): boolean { return this.balance >= n; }
  take(n: number): void { const least = 1; requires: { n >= least; this.has(n); } this.balance -= n; }
}
`,
  "ensures.ts": `${HEADER}
const limit = 10;
export function above(n: number): number { const least = n - 1; ensures: result > least; return n; }
export function shadowed(n: number): number { const limit = 1; ensures: result < limit; return n * limit; }
export function before(xs: number[]): number { const size = xs.length; ensures: (r) => { r > old(size); } return size + 1; }
export const outer = limit;
`,
  "functions.ts": `${HEADER}
/** @pure */ function isOk(x: number): boolean { return x > 0; }
export function hoisted(n: number): number { requires: isMine(n); return n;
  /** @pure */ function isMine(x: number): boolean { return x > 0; }
}
export function shadowed(n: number): number { ensures: isOk(result); return n;
  /** @pure */ function isOk(x: number): boolean { return x > 100; }
}
export function overloaded(n: number): number { const limit = 1; requires: isMine(n); return n;
  function isMine(x: string): boolean; function isMine(x: number): boolean;
  /** @pure */ function isMine(x: unknown): boolean { return Number(x) > limit; }
}
export function instantiated(n: number): number {
  /** @pure */ const isMine = <T,>(x: T): boolean => !!x;
  requires: (isMine<number>)(n);
  return n;
}
export const outer = isOk(1);
`,
  "invariant.ts": `${HEADER}import { invariant } from "@typesugar/contracts";
const cap: number = 100;
@invariant((self: { n: number }) => self.n >= 0)
export class A {
  n = 1;
  add(k: number): number { ensures: result < cap; var cap: any = 3; this.n += k; return this.n; }
  set(k: number): void { requires: isOk(k); const least = 3; this.n = k;
    /** @pure */ function isOk(x: number): boolean { return x > least; }
  }
  fine(k: number): number { const was = this.n; requires: k < cap; this.n = k; ensures: result >= 1; return k * was; }
}
`,
  "again.ts": `${HEADER}
export function fin(n: number): number { ensures: n > 0; var n = n - 10; return n; }
export function opt(n: number | undefined): number { ensures: result > 0; var n: number | undefined = n ?? 7; return n; }
export function nested({ xs: [n] }: { xs: number[] }): number { ensures: result > 0; for (var n = 1; n < 3; n++); return n; }
export function inDefault(g = () => { function inner(n: number): number { ensures: result > 0; var n = n * 2; return n; } return inner(5); }): number { return g(); }
`,
  "renamed.ts": `import { requires as pre, ensures as post } from "@typesugar/contracts/syntax";
export function variable(n: number): number { const own = 1; pre: n > own; return n; }
export function helper(n: number): number { post: isMine(result); return n;
  /** @pure */ function isMine(x: number): boolean { return x > 0; }
}
`,
  "leading.ts": `${HEADER}
export function own(n: number): number { const least = 1; ensures: (r) => function (x: number) { return x > least; }(r); return n; }
`,
  "fine.ts": `${HEADER}
const limit = 10;
type Point = { x: number };
export function result(n: number): number { const result = n + 1; ensures: result > 1; return result; }
export function arrow(n: number): number { const r = 0; ensures: (r) => { r > 1; } return n + r; }
export function outer(n: number): number { const twice = n * 2; requires: n < limit; return twice; }
export function callback(xs: number[]): number { const x = 1; requires: xs.every((x) => { const y = x; return y > 0; }); return x; }
export function field(p: Point): number { const x = 1; requires: p.x > 0; return x; }
/** @pure */ function isPositive(x: number): boolean { const least = 0; return x > least; }
export function helper(n: number): number { const least = 1; requires: isPositive(n); ensures: isPositive(result); return n + least; }
export function nested(limit: number): (n: number) => number {
  const most = limit - 1;
  return inner;
  function inner(n: number): number { requires: n < most; return n; }
}
export function typed(n: unknown): number { interface Own { n: number } requires: typeof (n as Own) === "number"; return 1; }
export function asserted(n: number): number { const twice = n * 2; assert: twice > 0; return n; }
export function param(n: number, result = 1): number { ensures: result > 0; return n; }
export function again(n: number): number { requires: n > 0; var n = n - 1; return n; }
export function alias(n: number): number { type n = 1 | 2; const k: n = 1; ensures: result > 0; return n + k; }
export function hidden(n: number): number { ensures: n > 0; { const n = 0; if (n) return n; } return [1].map((n) => { var n = n; return n; })[0]; }
`,
};

let project: ContractProject;
beforeAll(() => {
  project = new ContractProject(FILES);
});
afterAll(() => project.dispose());

/** Each error as the label and the name it uses. */
function uses(file: string): string[] {
  return project.transform(file).errors.map((message) => {
    const found =
      /`(requires|ensures):` is checked .* so it can't use `(\w+)`, which the function declares\./.exec(
        message
      );
    return found ? found.slice(1).join(" ") : message;
  });
}

describe("a contract that uses what its function declares", () => {
  it("is an error in `requires:`, wherever the variable is declared", () => {
    expect(uses("requires.ts")).toEqual([
      "requires twice",
      "requires most",
      "requires size",
      "requires last",
      "requires Own",
      "requires least",
      "requires depth",
      "requires least",
    ]);
  });

  it("is an error in `ensures:`, also where the name is another variable outside", () => {
    expect(uses("ensures.ts")).toEqual(["ensures least", "ensures limit", "ensures size"]);
  });

  it("is an error for a function of its own, overloaded ones too", () => {
    expect(uses("functions.ts")).toEqual([
      "requires isMine",
      "ensures isOk",
      "requires isMine",
      "requires isMine",
    ]);
  });

  it("is an error in a method of an `@invariant` class, whose body is made anew", () => {
    expect(uses("invariant.ts")).toEqual(["ensures cap", "requires isOk"]);
    const { A } = project.load("invariant.ts");
    expect(new A().fine(2)).toBe(2);
    expect(() => new A().fine(100)).toThrow(PreconditionError);
    expect(() => new A().fine(0)).toThrow(PostconditionError);
    expect(() => new A().fine(-1)).toThrow("Invariant failed");
  });

  it("is an error for a `var` that declares a parameter again, used in the condition or not", () => {
    const { errors } = project.transform("again.ts");
    expect(errors).toHaveLength(4);
    for (const message of errors) {
      expect(message).toContain("This `var` declares the parameter `n` again");
    }
  });

  it("is an error in an arrow whose expression starts with `function`", () => {
    // TypeScript adds parentheses there, which have no place in the file.
    expect(uses("leading.ts")).toEqual(["ensures least"]);
  });

  it("calls the block what the file calls it", () => {
    const { errors } = project.transform("renamed.ts");
    expect(errors.map((e) => e.split(" ")[1])).toEqual(["`pre:`", "`post:`"]);
  });

  it("says when the block is checked and what to write instead", () => {
    const [requires] = project.transform("requires.ts").errors;
    expect(requires).toBe(
      "[typesugar] `requires:` is checked when the function is called, before its own statements run, so it " +
        "can't use `twice`, which the function declares. Write the condition with the " +
        "parameters, or check it after `twice` is declared, with `assert:`."
    );
    const [ensures] = project.transform("ensures.ts").errors;
    expect(ensures).toBe(
      "[typesugar] `ensures:` is checked once the function has its result, outside its own statements, so it " +
        "can't use `least`, which the function declares. Write the condition with the parameters and " +
        "the result, or check the value with `assert:` before the function returns it."
    );
    const [own] = project.transform("functions.ts").errors;
    expect(own).toBe(
      "[typesugar] `requires:` is checked outside the function's own statements, so it can't use `isMine`, " +
        "which the function declares. Declare `isMine` outside the function."
    );
  });

  it("leaves that condition out and checks the others", () => {
    const { above, shadowed, Account } = project.load("requires.ts");
    expect(above(4)).toBe(2);
    // It isn't a fact about the body either: `depth` may be negative there.
    expect(() => shadowed(-1)).toThrow(PostconditionError);
    expect(() => new Account().take(9)).toThrow(PreconditionError);
  });
});

describe("a contract that only shares a name with something of its function", () => {
  it("is no error, and is checked", () => {
    expect(project.transform("fine.ts").errors).toEqual([]);
    const fine = project.load("fine.ts");
    expect(fine.result(1)).toBe(2);
    expect(() => fine.result(0)).toThrow(PostconditionError);
    expect(() => fine.arrow(1)).toThrow(PostconditionError);
    expect(() => fine.outer(10)).toThrow(PreconditionError);
    expect(() => fine.callback([0])).toThrow(PreconditionError);
    expect(() => fine.field({ x: 0 })).toThrow(PreconditionError);
    expect(fine.helper(1)).toBe(2);
    expect(() => fine.helper(0)).toThrow(PreconditionError);
    expect(() => fine.nested(5)(4)).toThrow(PreconditionError);
    expect(() => fine.typed("")).toThrow(PreconditionError);
    expect(() => fine.asserted(0)).toThrow("Assertion failed: twice > 0");
    expect(() => fine.param(1, 0)).toThrow(PostconditionError);
    expect(fine.again(5)).toBe(4);
    expect(() => fine.hidden(0)).toThrow(PostconditionError);
    expect(fine.alias(0)).toBe(1);
  });
});
