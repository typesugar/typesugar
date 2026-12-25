/**
 * A `requires:` or `ensures:` that reads a variable of the function. The check
 * of a `requires:` moved above the variable's declaration and threw a
 * ReferenceError at every call, and that of an `ensures:` ran outside the
 * variable's scope, where the same name could be another variable. `check`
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
  "through.ts": `${HEADER}
export function f(n: number): number {
  const least = 0;
  requires: isOk(n);
  /** @pure */
  function isOk(x: number): boolean { const own = x; return own > least && isOk2(x); }
  /** @pure */
  function isOk2(x: number): boolean { return x === 0 || isOk(x - 1); }
  return n;
}
`,
  "fine.ts": `${HEADER}
const limit = 10;
type Point = { x: number };
export function result(n: number): number { const result = n + 1; ensures: result > 1; return result; }
export function arrow(n: number): number { const r = 0; ensures: (r) => { r > 1; } return n + r; }
export function outer(n: number): number { const twice = n * 2; requires: n < limit; return twice; }
export function callback(xs: number[]): number { const x = 1; requires: xs.every((x) => { const y = x; return y > 0; }); return x; }
export function field(p: Point): number { const x = 1; requires: p.x > 0; return x; }
export function helper(n: number): number { const least = 1; requires: isOk(n); return n + least;
  /** @pure */
  function isOk(x: number): boolean { const least = 0; return x > least; }
}
export function typed(n: unknown): number { interface Own { n: number } requires: typeof (n as Own) === "number"; return 1; }
export function asserted(n: number): number { const twice = n * 2; assert: twice > 0; return n; }
export function param(n: number, result = 1): number { ensures: result > 0; return n; }
`,
};

let project: ContractProject;
beforeAll(() => {
  project = new ContractProject(FILES);
});
afterAll(() => project.dispose());

/** Each error as `label: name`, and the function it is read through. */
function reads(file: string): string[] {
  return project.transform(file).errors.map((message) => {
    const found =
      /`(requires|ensures):` is checked .* can't read `(\w+)`, which the function declares(?: \(`(\w+)` reads it\))?\./.exec(
        message
      );
    return found ? found.slice(1).filter(Boolean).join(" ") : message;
  });
}

describe("a contract that reads a variable of its function", () => {
  it("is an error in `requires:`, wherever the variable is declared", () => {
    expect(reads("requires.ts")).toEqual([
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
    expect(reads("ensures.ts")).toEqual(["ensures least", "ensures limit", "ensures size"]);
  });

  it("is an error through a function that the body declares", () => {
    expect(reads("through.ts")).toEqual(["requires least isOk"]);
  });

  it("says when the block is checked and what to write instead", () => {
    expect(project.transform("requires.ts").errors[0]).toBe(
      "[typesugar] `requires:` is checked when the function is called, before its own statements run, so it " +
        "can't read `twice`, which the function declares. Write the condition with the " +
        "parameters, or check it after `twice` is declared, with `assert:`."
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

describe("a contract that only shares a name with a variable of its function", () => {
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
    expect(() => fine.typed("")).toThrow(PreconditionError);
    expect(() => fine.asserted(0)).toThrow("Assertion failed: twice > 0");
    expect(() => fine.param(1, 0)).toThrow(PostconditionError);
  });
});
