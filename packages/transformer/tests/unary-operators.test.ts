/**
 * A unary operator beside other operators: `-(a + b)` was `-(sum.add(a, b))`, which is `NaN`, and
 * nothing said so. Its value has the type that the instance's method returns, as a binary one's has.
 * And an import that only an operator needs isn't unused.
 */
import { describe, expect, it } from "vitest";
import {
  CLI_TIMEOUT,
  cliProjects,
  hasBuild,
  linkPackagesWith7,
  tempFolder,
  UNGUARDED,
} from "./cli-project.js";
import { mainOf } from "./external-types-harness.js";

const NUM = `/** @typeclass */
interface Num<A> {
  /** @op + */
  add(a: A, b: A): A;
  /** @op - */
  sub(a: A, b: A): A;
  /** @op - */
  neg(a: A): A;
  /** @op ~ */
  size(a: A): number;
}
interface Sum { n: number }
/** @impl */ const num: Num<Sum> = {
  add: (a, b) => ({ n: a.n + b.n }),
  sub: (a, b) => ({ n: a.n - b.n }),
  neg: (a) => ({ n: -a.n }),
  size: (a) => a.n,
};
const a: Sum = { n: 1 };
const b: Sum = { n: 2 };
`;

/** The right programs, and the `n` of each. */
const RIGHT: readonly [string, number][] = [
  ["-a", -1],
  ["-(-a)", 1],
  ["-(a + b)", -3],
  ["-(a - -b)", -3],
  ["-a + b", 1],
  ["a - -b", 3],
  ["-(-(-a) + -(b))", 1],
  ["-ab", -3],
];
const PROGRAM = `${NUM}const ab = a + b;
const values: Sum[] = [];
${RIGHT.map(([e], i) => `const r${i}: Sum = ${e};\nvalues.push(r${i});`).join("\n")}
const take = (x: Sum, y: Sum): Sum => x + y;
values.push(take(-a, -b));
const put = (x: Sum, r: { amount: Sum }): Sum => x + r.amount;
values.push(put(-a, { amount: -b }));
const pick = (yes: boolean): Sum => (yes ? -a : b);
values.push(pick(true));
console.log(JSON.stringify([...values.map((v) => v.n), ~a + 1, -(1 + 2)]));
`;

describe("with an instance, in the transform", () => {
  it.each([
    ["-(-a)", /num\.neg\(num\.neg\(a\)\)|n: -\(?/],
    ["-(a + b)", /num\.neg\(num\.add\(a, b\)\)|n: -\(?/],
  ])("%s isn't left to JavaScript", (use, expected) => {
    const { code, said } = mainOf({ "main.ts": `${NUM}export const is = ${use};` });
    expect(said).toBe("");
    const [, is] = code.split("export const is");
    expect(is).toMatch(expected);
    expect(is).not.toMatch(/-\((num|\{)/);
  });

  it("one whose method returns something else has no instance's type", () => {
    const { said } = mainOf({ "main.ts": `${NUM}export const is = ~a + 1;` });
    expect(said).toBe("");
  });

  it("two that don't fit are reported by their types", () => {
    const { said } = mainOf({ "main.ts": `${NUM}export const is = -a + 5;` });
    expect(said).toContain("whose right operand must also be 'Sum', but it is 'number'");
  });
});

describe.skipIf(!hasBuild).concurrent("the built CLI", () => {
  const project = cliProjects();
  const with7 = tempFolder("unary-7");
  linkPackagesWith7(with7);
  const GUARD = 'import "typesugar/required";\n';
  const checkers = [
    { name: "TypeScript 6", make: project, checker: "built-in" },
    { name: "the project's 7.1", make: cliProjects(with7), checker: "project" },
  ];

  it.each(checkers)(
    "right programs with $name",
    async ({ make, checker }) => {
      const files = { "main.ts": GUARD + PROGRAM };
      const dir = make(`right-${checker}`, files, { pkg: { typesugar: { checker } } });
      for (const args of [["check"], ["check", "--strict"], ["build"]]) {
        const { output, failed } = await dir.cli(...args);
        expect(output).not.toMatch(/error|TS9706/);
        expect(failed).toBe(false);
      }
      expect(dir.run("main.js")).toEqual([...RIGHT.map(([, n]) => n), -3, -3, -1, 2, -3]);
    },
    CLI_TIMEOUT
  );

  it(
    "wrong ones still have their errors",
    async () => {
      const files = {
        "main.ts": `${GUARD}${NUM}interface Named { name: string }
export const wrong: Named = -a;
const both = (x: Sum, n: { length: string }): void => void [x, n];
both(-a, -b);
export const size: Sum = ~a;
export const native: Sum = -a; // @ts-no-typesugar operators
`,
      };
      const { output, failed } = await project("wrong", files).cli("check");
      expect(failed).toBe(true);
      expect(output).toMatch(/TS2322.*'Named'/);
      expect(output).toMatch(/TS2345.*'Sum'.*'\{ length: string; \}'/);
      expect(output.match(/TS2322: Type 'number' is not assignable to type 'Sum'/g)).toHaveLength(
        2
      );
    },
    CLI_TIMEOUT
  );

  it(
    "one that two typeclasses have is JavaScript's, with TypeScript's error too",
    async () => {
      const files = {
        "main.ts": `${GUARD}${NUM}/** @typeclass */
interface Flip<A> {
  /** @op - */
  flip(a: A): A;
}
/** @impl */ const flip: Flip<Sum> = { flip: (x) => x };
export const both: Sum = -a;
`,
      };
      const { output } = await project("ambiguous", files).cli("check");
      expect(output).toContain("Ambiguous unary operator '-'");
      expect(output).toMatch(/TS2322: Type 'number' is not assignable to type 'Sum'/);
    },
    CLI_TIMEOUT
  );

  const POINT = `import type { Eq } from "typesugar";
export class Point { constructor(readonly x: number) {} }
/** @impl */ export const eqPoint: Eq<Point> = {
  equals: (a, b) => a.x === b.x,
  notEquals: (a, b) => a.x !== b.x,
};
export const unread = 1;
`;
  const USES = `${GUARD}import "@typesugar/std/syntax/eq/ops";
import { eqPoint, Point } from "./point.js";
import { unread } from "./point.js";
const [p, q] = [new Point(1), new Point(1)];
console.log(JSON.stringify(p === q));
`;

  it.each(checkers)(
    "an instance's import that only an operator needs isn't unused, with $name",
    async ({ make, checker }) => {
      const files = { "main.ts": USES, "point.ts": POINT };
      const settings = {
        options: { noUnusedLocals: true },
        pkg: { typesugar: { checker } },
      };
      const { output } = await make(`import-${checker}`, files, settings).cli("check");
      expect(output).not.toContain("eqPoint");
      expect(output).toMatch(/TS6133: 'unread'/);
    },
    CLI_TIMEOUT
  );

  it.each(checkers)(
    "nor one that only `= implicit()` needs, with $name",
    async ({ make, checker }) => {
      const files = {
        "main.ts": `${GUARD}import { implicit, type Eq } from "typesugar";
import { eqPoint, Point } from "./point.js";
import { unread } from "./point.js";
const same = (p: Point, E: Eq<Point> = implicit()): boolean => E.equals(p, p);
console.log(same(new Point(1)));
`,
        "point.ts": POINT,
      };
      const settings = {
        options: { noUnusedLocals: true },
        pkg: { typesugar: { checker } },
      };
      const { output } = await make(`implicit-${checker}`, files, settings).cli("check");
      expect(output).not.toContain("eqPoint");
      expect(output).toMatch(/TS6133: 'unread'/);
    },
    CLI_TIMEOUT
  );

  it.each(checkers)(
    "nor are instances that the file declares, but one that nothing uses is, with $name",
    async ({ make, checker }) => {
      const files = {
        "main.ts": `${GUARD}${NUM}import { summon, type Eq } from "typesugar";
/** @impl */ const spare: Num<Date> = {} as Num<Date>;
const plain = 1;
console.log(-a, -b);
class C { #n = 1; get n() { return this.#n; } }
/** @impl */ const eqC: Eq<C> = { equals: (x, y) => x.n === y.n, notEquals: (x, y) => x.n !== y.n },
  beside = 2;
/** @derive(Eq) */ export interface Hold { c: C }
class Box<A> { #n = 1; constructor(readonly of: A) {} get n() { return this.#n; } }
/** @impl */ function eqBox<A>(E: Eq<A>): Eq<Box<A>> {
  return { equals: (x, y) => E.equals(x.of, y.of), notEquals: (x, y) => E.notEquals(x.of, y.of) };
}
console.log(summon<Eq<Box<number>>>().equals(new Box(1), new Box(1)));
{
  const num = 1;
}
`,
      };
      const settings = {
        options: { noUnusedLocals: true },
        pkg: { typesugar: { checker } },
      };
      const { output } = await make(`declared-${checker}`, files, settings).cli("check");
      const unused = [...output.matchAll(/\((\d+),\d+\): error TS6\d+: '?(\w+)/g)];
      const lines = files["main.ts"].split("\n");
      expect(unused.map(([, line, name]) => `${name}: ${lines[Number(line) - 1].trim()}`)).toEqual([
        "spare: /** @impl */ const spare: Num<Date> = {} as Num<Date>;",
        "plain: const plain = 1;",
        "beside: beside = 2;",
        "num: const num = 1;",
      ]);
    },
    CLI_TIMEOUT
  );

  it(
    "in watch, one that stops being used by an edit of another file is",
    async () => {
      const files = { "main.ts": USES, "point.ts": POINT };
      const settings = { options: { noUnusedLocals: true }, pkg: UNGUARDED };
      const dir = project("watched", files, settings);
      const watch = dir.watch();
      try {
        await watch.finds(["main.ts(4,1) TS6133"]);
        // `main.ts` stays as it is, and is expanded again.
        const other = "export class Other { readonly x = 1 }\n";
        dir.write("point.ts", other + POINT.replace("Eq<Point>", "Eq<Other>"));
        await watch.finds(["main.ts(3,10) TS6133", "main.ts(4,1) TS6133"]);
      } finally {
        watch.stop();
      }
    },
    CLI_TIMEOUT
  );

  it(
    "without a use, it is",
    async () => {
      const files = { "main.ts": USES.replace("p === q", "p.x === q.x"), "point.ts": POINT };
      const { output } = await project("unused", files, {
        options: { noUnusedLocals: true },
      }).cli("check");
      expect(output).toMatch(/TS6133: 'eqPoint'/);
    },
    CLI_TIMEOUT
  );
});
