/**
 * TS9232 for `match(value, { … })`: the fix writes the chain, which gives the
 * same results when run. Where it might not, the help line says why.
 */
import { describe, expect, it } from "vitest";
import type * as ts from "typescript";
import type { FixEdit } from "@typesugar/core";
import { transformAndRun } from "./match-exec-helpers.js";

const PRELUDE = `import { match } from "@typesugar/std";
type Shape = { kind: "circle"; r: number } | { kind: "square"; side: number };
declare const shape: Shape;
`;

function apply(code: string, edits: readonly FixEdit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  sorted.slice(1).forEach((e, i) => expect(e.start).toBeGreaterThanOrEqual(sorted[i].end));
  return sorted.reduceRight(
    (text, e) => text.slice(0, e.start) + e.newText + text.slice(e.end),
    code
  );
}

/** The retired calls in `code`, in order: the code with each one's fix, or its help. */
function retired(code: string, compilerOptions?: ts.CompilerOptions) {
  const result = transformAndRun(code, { compilerOptions });
  const calls = result.diagnostics
    .filter((d) => d.code === 9232)
    .map(({ data }) => {
      const [fix] = data!.fixes;
      // `typesugar fix` skips a fix whose own edits touch.
      fix?.edits.slice(1).forEach((e, i) => expect(e.start).toBeGreaterThan(fix.edits[i].end));
      return { help: data!.help!, isSafe: fix?.safe, edits: fix?.edits };
    });
  return { ...result, calls };
}

/** `body` after its one fix, a safe one. */
function fixed(body: string): string {
  const { calls } = retired(PRELUDE + body);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ isSafe: true });
  const text = apply(PRELUDE + body, calls[0].edits);
  const after = retired(text);
  expect([after.calls, after.errors, after.warnings]).toEqual([[], [], []]);
  return text.slice(PRELUDE.length);
}

/** Why there is no fix for the one call in `body`. */
function refused(body: string): string {
  const { calls } = retired(PRELUDE + body);
  expect(calls).toHaveLength(1);
  expect(calls[0].edits).toBeUndefined();
  return calls[0].help;
}

describe("the arm for each kind of handler", () => {
  it("fields, the value, neither, and a function's name", () => {
    expect(
      fixed(`const area = (c: { r: number }) => c.r;
export const n: number = match(shape, {
  circle: ({ r }) => Math.PI * r ** 2,
  square: ({ side: s }) => s * s,
});
`)
    ).toBe(`const area = (c: { r: number }) => c.r;
export const n: number = match(shape)
  .case({ kind: "circle", r }).then(Math.PI * r ** 2)
  .case({ kind: "square", side: s }).then(s * s);
`);
    expect(
      fixed(`const c = 1;
const area = (s: Shape) => s.kind.length + c;
export const n: number = match(shape, { circle: area, square: (s) => s.side });
export const m = (area: (s: Shape) => number): number => 0;
`)
    ).toBe(`const c = 1;
const area = (s: Shape) => s.kind.length + c;
export const n: number = match(shape)
  .case({ kind: "circle" }).as(c2).then(area(c2))
  .case({ kind: "square" }).as(s).then(s.side);
export const m = (area: (s: Shape) => number): number => 0;
`);
    expect(
      fixed(`const circle = (s: { r: number }) => s.r;
export const n: number = match(shape, { circle, square: () => 0 });`)
    ).toBe(`const circle = (s: { r: number }) => s.r;
export const n: number = match(shape)
  .case({ kind: "circle" }).as(c).then(circle(c))
  .case({ kind: "square" }).then(0);`);
  });

  it("several keys, numbers, booleans, and a property named in the call", () => {
    expect(
      fixed(
        `export const f = (x: "a" | "b" | "c"): string => match(x, { "a|b": (v) => v, c: () => "" });`
      )
    ).toBe(
      `export const f = (x: "a" | "b" | "c"): string => match(x)
  .case("a").or("b").as(v).then(v)
  .case("c").then("");`
    );
    expect(
      fixed(`export const f = (x: Shape): string => match(x, { "circle|square": (v) => v.kind });`)
    ).toBe(
      `export const f = (x: Shape): string => match(x)
  .case({ kind: "circle" }).or({ kind: "square" }).as(v).then(v.kind);`
    );
    expect(
      fixed(
        `export const f = (x: number): string => match(x, { 200: () => "ok", "-1": () => "no", _: () => "" });`
      )
    ).toBe(
      `export const f = (x: number): string => match(x)
  .case(200).then("ok")
  .case(-1).then("no")
  .else("");`
    );
    expect(
      fixed(
        `export const f = (x: boolean): string => match(x, { true: () => "y", false: () => "n" });`
      )
    ).toBe(
      `export const f = (x: boolean): string => match(x)
  .case(true).then("y")
  .case(false).then("n");`
    );
    expect(
      fixed(`type Op = { "the op": "add"; by: number } | { "the op": "é" };
export const f = (x: Op): number => match(x, { add: ({ by }) => by, é: () => 0 }, "the op");`)
    ).toBe(
      `type Op = { "the op": "add"; by: number } | { "the op": "é" };
export const f = (x: Op): number => match(x)
  .case({ "the op": "add", by }).then(by)
  .case({ "the op": "é" }).then(0);`
    );
  });

  it("the rest: without the value, with it, and by a function", () => {
    expect(
      fixed(`export const n: number = match(shape, { circle: () => 1, _: () => 0 });`)
    ).toContain(`.then(1)\n  .else(0);`);
    expect(
      fixed(`export const n: number = match(shape, { circle: () => 1, _: (_) => 0 });`)
    ).toContain(`.then(1)\n  .else(0);`);
    expect(
      fixed(`export const n: number = match(shape, { circle: () => 1, _: (v) => v.kind.length });`)
    ).toContain(`.then(1)\n  .case(v).then(v.kind.length);`);
    expect(
      fixed(`const g = (s: Shape) => s.kind.length;
export const n: number = match(shape, { circle: () => 1, _: g });`)
    ).toContain(`.then(1)\n  .case(v).then(g(v));`);
  });
});

describe("the text that stays", () => {
  it("comments, the layout of bodies, and what is around the call", () => {
    expect(
      fixed(
        `function f(): string {
    return match(shape, {
        // Round ones first.
        circle: ({ r }) => join(
            "a, b", // the sides
            r,
        ), // round

        /* Then the rest. */
        square: () =>
            // It has four.
            join(
                "4",
                4
            )  ,
    }).trim();
}
declare function join(a: string, n: number): string;
`
      )
    ).toBe(`function f(): string {
    return (match(shape)
        // Round ones first.
        .case({ kind: "circle", r }).then(join(
            "a, b", // the sides
            r,
        )) // round

        /* Then the rest. */
        .case({ kind: "square" }).then(
            // It has four.
            join(
                "4",
                4
            )
        )).trim();
}
declare function join(a: string, n: number): string;
`);
  });

  it("line endings, quotes, tabs, an object in parentheses, and a comment after the last handler", () => {
    const prelude = PRELUDE.replace(/"@typesugar\/std"/, "'@typesugar/std'").replace(/\n/g, "\r\n");
    const code = `${prelude}const o = match(\r\n\tshape,\r\n\t{\r\n\t\tcircle: ({ r }) => ({ r }),\r\n\t\tsquare: () => ({ r: 0 }), // flat\r\n\t}\r\n);\r\n`;
    const { calls } = retired(code);
    expect(apply(code, calls[0].edits!)).toBe(
      `${prelude}const o = match(shape)\r\n\t\t.case({ kind: 'circle', r }).then({ r })\r\n\t\t// flat\r\n\t\t.case({ kind: 'square' }).then({ r: 0 });\r\n`
    );
  });

  it("a match in a handler", () => {
    const body = `export const f = (a: Shape, b: 1 | 2): number =>
  match(a, {
    circle: ({ r }) => match(b, { 1: () => r, 2: () => -r }),
    square: () => 0,
  });
`;
    const { calls } = retired(PRELUDE + body);
    expect(calls).toHaveLength(2);
    // Both at once, as `typesugar fix` does.
    expect(
      apply(
        PRELUDE + body,
        calls.flatMap((c) => c.edits!)
      ).slice(PRELUDE.length)
    ).toBe(`export const f = (a: Shape, b: 1 | 2): number =>
  match(a)
    .case({ kind: "circle", r }).then(match(b)
      .case(1).then(r)
      .case(2).then(-r))
    .case({ kind: "square" }).then(0);
`);
  });

  it("a comment in the parentheses of a body, which stay", () => {
    expect(fixed(`match(shape, { circle: () => (/* any */ 1), square: () => (2) });`)).toBe(
      `match(shape)
  .case({ kind: "circle" }).then((/* any */ 1))
  .case({ kind: "square" }).then(2);`
    );
  });

  it("no fix where a comment has no place", () => {
    for (const body of [
      `match(shape /* it */, { circle: () => 1, square: () => 2 });`,
      `match(shape, { circle: /* round */ () => 1, square: () => 2 });`,
      `match(shape, { circle: (/* c */) => 1, square: () => 2 });`,
      `match(shape, {\n  circle: () => 1,\n  square: () => 2,\n  // No others.\n});`,
    ]) {
      expect(refused(body)).toMatch(
        /^A comment has no place in the chain\. By hand: `\.case\(\{ kind: "circle" \}\)\.then\(…\)`\.$/
      );
    }
  });
});

describe("no fix, and what to write", () => {
  const T = `type O = { kind: "a"; label?: string; items: number[]; v: { p?: number }; u: string | undefined } | { kind: "b" };\ndeclare const o: O;\ndeclare const g: (v: unknown) => number;\n`;
  const why = (call: string) => refused(`${T}${call};`);
  /** For the handler `a` alone. */
  const whyA = (handler: string) => why(`match(o, { a: ${handler}, b: () => 0 })`);

  it("1. the dispatch is left to run time", () => {
    const types =
      'Its types don\'t say for each value which handler it gets. By hand: `.case("a").then(…)` for a value that is the tag, `.case({ kind: "a" }).as(v).then(…)` for one with a property that is.';
    expect(why(`match(o as any, { a: () => 1 })`)).toBe(types);
    expect(why(`match(o as O | "a", { a: () => 1, b: () => 2 })`)).toBe(types);
    expect(
      why(`declare const make: () => (o: O) => number; match(o, { a: make(), b: () => 2 })`)
    ).toMatch(/^A handler is neither written in place nor/);
    expect(
      why(`declare const key: "kind" | "u"; match(o, { _: () => 2 }, key as "kind" | "u")`)
    ).toMatch(/^The property's name is only known at run time/);
  });

  it("2. the chain needs an else", () => {
    expect(why(`declare const s: string; match(s, { x: () => 1 })`)).toBe(
      'The chain can\'t tell that this is every case, and needs an `.else(…)`. By hand: `.case("x").then(…)`.'
    );
    // The handlers do cover these, and the chain doesn't see it.
    expect(
      why(`declare const s: { ok: boolean }; match(s, { true: () => 1, false: () => 2 })`)
    ).toMatch(/needs an/);
    expect(why(`declare const s: { kind: "a"; n: 1 }; match(s, { a: ({ n }) => n })`)).toMatch(
      /needs an/
    );
  });

  it("3. statements", () => {
    const text = "The handler `a` has statements, and `.then(…)` takes an expression. By hand: ";
    expect(whyA(`(c) => { return 1; }`)).toBe(text + '`.case({ kind: "a" }).as(c).then(…)`.');
    expect(whyA(`() => { return 1; }`)).toBe(text + '`.case({ kind: "a" }).then(…)`.');
    expect(whyA(`function (c) { return 1; }`)).toMatch(/has statements/);
    expect(why(`match(o, { a(c) { return 1; }, b: () => 0 })`)).toMatch(/has statements/);
  });

  it("4. a field that a pattern would test", () => {
    for (const p of [
      "{ label }",
      "{ items: [x] }",
      "{ v: { p } }",
      "{ kind }",
      "{ label: l, u }",
    ]) {
      expect(whyA(`(${p}) => 1`)).toMatch(
        /^A pattern can't take the parameter of `a` apart the same way\. By hand: `\.case\(\{ kind: "a" \}\)\.as\(v2?\)\.then\(…\)`\.$/
      );
    }
    expect(why(`match(o, { _: ({ kind }) => 1 })`)).toMatch(
      /apart the same way\. By hand: `\.case\(v\)\.then\(…\)`\.$/
    );
    expect(why(`match(shape, { "circle|square": ({ kind: k }) => 1 })`)).toMatch(/apart/);
    expect(
      why(
        `declare const e: { kind: "a" | "b"; n: 1 } | { kind: "c" }; match(e, { "a|b": ({ n }) => n, c: () => 0 })`
      )
    ).toMatch(/apart/);
    expect(
      why(`declare const s: "a" | "b"; match(s, { a: ({ length }) => 1, b: () => 2 })`)
    ).toMatch(/apart/);
    // Here the type of `label` doesn't have `undefined`.
    const exact = `${PRELUDE}${T}match(o, { a: ({ label }) => 1, b: () => 0 });`;
    expect(retired(exact, { exactOptionalPropertyTypes: true }).calls[0].help).toMatch(/apart/);
    // A field that may be unset, with a tag that says nothing of it.
    expect(
      why(
        `declare const s: { kind: string; n: number | undefined }; match(s, { a: ({ n }) => 1, _: () => 2 })`
      )
    ).toMatch(/apart/);
    expect(fixed(`${T}match(o, { a: ({ u, items: xs }) => u, b: () => "" });`)).toContain(
      `.case({ kind: "a", u, items: xs }).then(u)`
    );
  });

  it("5. more than a parameter and an expression", () => {
    for (const h of [
      "(c: { kind: string }) => 1",
      "(c = o as any) => 1",
      "(...c) => 1",
      "(c, d?: number) => 1",
      "(c): number => 1",
      "async () => 1",
      "<T,>(c) => 1",
      "() => typeof this",
    ]) {
      expect(whyA(h), h).toMatch(/^The handler `a` is more than a parameter and an expression/);
    }
    expect(
      refused(
        `function f() { return match(shape, { circle: () => arguments.length, square: () => 0 }); }`
      )
    ).toMatch(/is more than/);
    for (const p of ["{ u = '' }", "{ ...u }", "{ ['u']: u }", "[u]"])
      expect(whyA(`(${p}) => 1`), p).toMatch(/apart/);
    // A function inside has its own.
    expect(
      fixed(`match(shape, { circle: () => function () { return arguments; }, _: () => null });`)
    ).toContain("arguments");
  });

  it("6. a parameter that is assigned, or read as _", () => {
    const text = "The handler `a` assigns to `u`, and an arm's names are constants";
    for (const e of ["(u = '')", "u ? [u] = ['x'] : 0", "({ u } = { u: '' })", "(u += '')"]) {
      expect(whyA(`({ u }) => ${e}`), e).toContain(text);
    }
    expect(whyA(`(c) => (c = c, 1)`)).toContain("assigns to `c`");
    expect(refused(`match(shape, { circle: ({ r }) => r++, square: () => 0 });`)).toContain(
      "assigns to `r`"
    );
    expect(whyA(`(_) => _.items.length`)).toContain("`_` means something else in a pattern");
    expect(whyA(`({ u: _ }) => _`)).toContain("`_` means something else in a pattern");
    expect(
      fixed(`match(shape, { circle: ({ r: _ }) => 1, square: (s) => (s.side = 1) });`)
    ).toContain(`.case({ kind: "circle", r: _ }).then(1)`);
  });

  it("7. a name that a pattern would read as a constant or an extractor", () => {
    const text = "`MAX` means something else in a pattern";
    expect(
      refused(`const MAX = 1; match(shape, { circle: ({ r: MAX }) => MAX, square: () => 0 });`)
    ).toContain(text);
    expect(
      refused(`const MAX = 1; match(shape, { circle: ({ r: MAX }) => 1, square: () => 0 });`)
    ).toContain(text);
    expect(
      refused(`const MAX = 1; match(shape, { circle: () => 1, _: (MAX) => MAX.kind });`)
    ).toContain(text);
    expect(refused(`match(shape, { circle: ({ r: NaN }) => 1, square: () => 0 });`)).toContain(
      "`NaN` means"
    );
    expect(
      refused(`declare const None: Shape;
/** @impl import("@typesugar/std").Destructure<typeof None, Shape, []>
 * @destructure kind = "circle" */
const destructureNone = { extract: (s: Shape) => (s.kind === "circle" ? [] : undefined) };
match(shape, { square: () => 0, _: (None) => None.kind });`)
    ).toContain("`None` means");
    // Only a new name, as in the handler.
    expect(
      fixed(`const r = 1; match(shape, { circle: ({ r }) => r, square: () => 0 });`)
    ).toContain(`.case({ kind: "circle", r }).then(r)`);
    expect(fixed(`match(shape, { circle: (shape) => shape.r, _: (match) => 0 });`)).toContain(
      `.as(shape).then(shape.r)`
    );
  });

  it("and a few that the design doesn't list", () => {
    expect(why(`match(o, { _: () => 0, a: () => 1 })`)).toBe(
      "`_` isn't the last handler. By hand: `.else(…)`."
    );
    expect(why(`match(o, { a: () => 0, z: () => 1, _: () => 2 })`)).toBe(
      "No value gets the handler `z`. By hand: leave it out."
    );
    expect(why(`match<O, number, "kind", "a" | "b">(o, { a: () => 0, b: () => 1 })`)).toMatch(
      /takes no type arguments/
    );
    expect(refused(`match(shape, { circle: () => "a", square: () => "b" }).trim();`)).toMatch(
      /start with/
    );
    // The chain compares after `"kind" in value`.
    expect(
      why(`declare const u: { kind?: "a" }; match(u, { a: () => 1, undefined: () => 2 }, "kind")`)
    ).toMatch(/missing tag/);
    // The chain's function is async with an `await` in it, and waits for the arm too.
    expect(
      refused(
        `export const f = async (s: Promise<Shape>) => { const p = match(await s, { circle: () => Promise.resolve(1), _: () => null }); };`
      )
    ).toMatch(/also wait/);
    expect(
      fixed(
        `export const f = async (s: Promise<Shape>): Promise<number> => match(await s, { circle: () => 1, _: () => 0 });`
      )
    ).toContain("match(await s)");
  });

  it("8–9. only offered where it narrows an exported type", () => {
    const H = `{ circle: () => 1, square: () => 2 }`;
    const safety = (body: string) => {
      const { calls } = retired(PRELUDE + body);
      expect(calls).toHaveLength(1);
      if (calls[0].isSafe === false)
        expect(calls[0].help).toMatch(/^The fix is only offered: an exported type/);
      return calls[0].isSafe;
    };
    for (const body of [
      `export const n = match(shape, ${H});`,
      `export const f = (s: Shape) => match(s, ${H});`,
      `export function f(s: Shape) { if (s) { return [match(s, ${H})]; } return []; }`,
      `const n = match(shape, ${H}); export { n };`,
      `const n = match(shape, ${H}); const m = { n }; export default m;`,
      `const f = () => { const n = match(shape, ${H}); return n; }; export const m = f();`,
      `const n = match(shape, ${H}); export type N = typeof n;`,
      `export class C { n = match(shape, ${H}); }`,
      `export class C { n() { return match(shape, ${H}); } }`,
      `export function f(n = match(shape, ${H})): void {}`,
      `export function* f() { yield match(shape, ${H}); }`,
      `let n; n = match(shape, ${H}); export const m = n;`,
      `export const n = match(shape, { circle: () => ({ a: 1 }), square: () => ({ b: 1 }) });`,
      `export const n = match(shape, { circle: () => "a", square: (s) => s.kind });`,
      `block: { match(shape, ${H}); }`,
    ]) {
      expect(safety(body), body).toBe(false);
    }
    for (const body of [
      `const n = match(shape, ${H}); console.log(n); export {};`,
      `export const n: number = match(shape, ${H});`,
      `export const n = match(shape, ${H}) as number;`,
      `export const n = match(shape, { circle: ({ r }) => r, square: ({ side }) => side * 2 });`,
      `export const n = match(shape, { circle: ({ r }) => r, square: (s) => s.kind + "" });`,
      `export const n = match(shape, { circle: () => true, square: () => false });`,
      `export function f(s: Shape): number { const n = match(s, ${H}); return n; }`,
      `export function f(s: Shape) { match(s, ${H}); }`,
      `export class C { n: number = match(shape, ${H}); m(): number { return 1; } }`,
      `let n: number; n = match(shape, ${H}); export const m = n;`,
      `const f = (k: number) => k ? match(shape, ${H}) : 0; f(1); export {};`,
    ]) {
      expect(safety(`declare const console: { log(x: unknown): void };\n${body}`), body).toBe(true);
    }
  });
});

describe("the results are the same", () => {
  /** `calls`, by name: a function and the arguments to try. Each is rewritten. */
  function compare(prelude: string, calls: Record<string, [string, unknown[]]>, all = true) {
    const code =
      PRELUDE +
      prelude +
      Object.entries(calls)
        .map(([n, [text]]) => `export const ${n} = ${text};\n`)
        .join("");
    const before = retired(code);
    const fixes = before.calls.filter((c) => c.edits);
    if (all) expect(before.calls.filter((c) => !c.edits).map((c) => c.help)).toEqual([]);
    const text = apply(
      code,
      fixes.flatMap((c) => c.edits!)
    );
    const after = retired(text);
    expect([before.errors, after.errors, before.runError, after.runError]).toEqual([
      [],
      [],
      undefined,
      undefined,
    ]);
    for (const [name, [source, values]] of Object.entries(calls)) {
      for (const value of values) {
        const run = ({ exports }: typeof before) => {
          const log: unknown[] = [];
          try {
            return [(exports[name] as (v: unknown, log: unknown[]) => unknown)(value, log), log];
          } catch (e) {
            return [String(e), log];
          }
        };
        expect(run(after), `${source}\n${JSON.stringify(value)}`).toEqual(run(before));
      }
    }
    return { rewritten: fixes.length, total: before.calls.length };
  }

  it("where one key is part of another, and with an extractor's, a getter's or a hidden name", () => {
    const getter = {
      get kind() {
        return "circle";
      },
      r: 1,
    };
    compare(`enum E { A, B = 5 }\nenum S { A = "x", B = "y" }\n`, {
      a: [
        `(v: "x" | "y" | "z") => match(v, { "x|y": () => "or", x: () => "own", z: () => "z" })`,
        ["x", "y", "z"],
      ],
      b: [`(v: E) => match(v, { 0: () => "A", 5: () => "B" })`, [0, 5]],
      c: [`(v: S) => match(v, { x: () => "A", y: () => "B" })`, ["x", "y"]],
      d: [`(v: "1" | 1 | true) => match(v, { 1: (v) => v, true: () => 0 })`, ["1", 1, true]],
      e: [
        `(r: Shape) => match(r, { circle: ({ r }) => [r, (() => r)()], square: (r) => r.side })`,
        [
          { kind: "circle", r: 2 },
          { kind: "square", side: 3 },
        ],
      ],
      f: [
        `(v: Shape) => match(v, { circle: ({ r }) => r, _: (v) => v.kind })`,
        [getter, { kind: "square" }],
      ],
      g: [`(v: Shape) => match(v, { _: () => (1, 2) })`, [{ kind: "circle" }]],
      h: [
        `(v: Shape) => match(v, { circle: ({ r }) => ({ r }), square: () => ({ r: 0 }) })["r"]`,
        [{ kind: "circle", r: 2 }],
      ],
      i: [
        `(v: Shape) => match(v, { circle: () => (x: number) => x + 1, square: () => (x: number) => x })(1)`,
        [{ kind: "circle", r: 2 }],
      ],
      j: [`(v: null | "a") => v && match(v, { a: () => 1 })`, [null, "a"]],
      k: [
        `(v: { type: "p" | "q"; n: 1 } | { type: "r" }) => match(v, { p: ({ n }) => n, "q|r": (w) => w.type })`,
        [{ type: "p", n: 1 }, { type: "q" }, { type: "r" }],
      ],
    });
  });

  it("for generated types, handlers and values", () => {
    let seed = 20261224;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const pick = <T>(xs: readonly T[]): T => xs[random(xs.length)];
    const totals = { rewritten: 0, total: 0 };
    const FIELDS = {
      x: ["x: number", [0, 7]],
      y: ["y?: number", [undefined, 3]],
      u: ["u: number | undefined", [undefined, 5]],
      "z w": [`"z w": string`, ["", "s"]],
    } as const;
    type Field = keyof typeof FIELDS;

    /** One function, and values of its type. */
    const generate = (): [string, unknown[]] => {
      const tags = pick([
        ["a", "b", "c", "d|e"],
        [1, 2, -3, 40],
        [true, false],
        ["1", 1, "a", 0],
      ]);
      const union = (ts: readonly unknown[]) => ts.map((t) => JSON.stringify(t)).join(" | ");
      const isObject = random(4) > 0;
      const discriminant = pick(["kind", "type", "ok", "the tag"]);
      // Variants: each tag's fields, some tags in one variant.
      const variants: Array<{ tags: unknown[]; fields: Field[] }> = [];
      for (const tag of tags) {
        if (variants.length > 0 && random(5) === 0) variants.at(-1)!.tags.push(tag);
        else
          variants.push({
            tags: [tag],
            fields: (Object.keys(FIELDS) as Field[]).filter(() => random(2)),
          });
      }
      const isOpen = random(8) === 0;
      const tagType = (ts: readonly unknown[]) =>
        isOpen ? [...new Set(ts.map((t) => typeof t))].join(" | ") : union(ts);
      const type = isObject
        ? variants
            .map(
              (v) =>
                `{ ${JSON.stringify(discriminant)}: ${tagType(v.tags)}; ${v.fields.map((n) => FIELDS[n][0]).join("; ")} }`
            )
            .join(" | ")
        : tagType(tags);

      const NAMES = ["v", "w", "log", "r", "LIMIT", "_", "_v"];
      const handler = (fields: readonly Field[]): string => {
        const kind = random(6);
        if (kind === 0) return `() => (log.push("none"), ${pick(["0", "{}", '"s"', "null"])})`;
        if (kind === 1) return "show";
        if (kind < 4 || !isObject || fields.length === 0) {
          const name = pick(NAMES);
          return `(${name}) => [${name === "log" ? "" : 'log.push("one"), '}${name}]`;
        }
        const names = fields
          .filter(() => random(3) > 0)
          .map((n) => [n, n === "z w" || random(2) ? pick(NAMES.slice(3)) : n] as const);
        const own = names.filter(([, b], i) => names.findIndex((o) => o[1] === b) === i);
        const parts = own.map(([n, b]) => (n === b ? n : `${JSON.stringify(n)}: ${b}`));
        return `({ ${parts.join(", ")} }) => ({ got: [${own.map(([, b]) => b).join(", ")}] })`;
      };
      const entries: string[] = [];
      const hasRest = isOpen || random(3) === 0;
      const left = [...tags].sort(() => random(3) - 1) as unknown[];
      if (hasRest) left.splice(0, random(left.length + 1));
      const used = new Set<string>();
      while (left.length > 0) {
        const taken = left.splice(0, random(4) === 0 ? 2 : 1).map(String);
        // A tag with a `|` has only a key of its own.
        if (taken.length > 1 && taken.includes("d|e")) left.push(taken.pop());
        if (random(8) === 0 && taken[0] !== "d|e") taken.push(String(tags[0]));
        const key = [...new Set(taken)].join("|");
        if (used.has(key)) continue;
        used.add(key);
        const fields = variants
          .filter((v) => v.tags.some((t) => taken.includes(String(t))))
          .map((v) => v.fields)
          .reduce((a, b) => a.filter((n) => b.includes(n)));
        entries.push(`${JSON.stringify(key)}: ${handler(fields)}`);
      }
      if (hasRest || entries.length === 0) entries.push(`_: ${handler([])}`);
      const values = isObject
        ? variants.flatMap((v) =>
            v.tags.flatMap((tag) =>
              [0, 1].flatMap((i) => {
                const own = v.fields.map((n) => [n, FIELDS[n][1][i]] as const);
                const value = { [discriminant]: tag, ...Object.fromEntries(own) };
                // Also with what is undefined left out.
                return [value, JSON.parse(JSON.stringify(value)) as object];
              })
            )
          )
        : tags;
      const third =
        isObject && (discriminant === "the tag" || random(3) === 0)
          ? `, ${JSON.stringify(discriminant)}`
          : "";
      return [
        `(v: ${type}, log: unknown[]): unknown => match(v, { ${entries.join(", ")} }${third})`,
        values,
      ];
    };

    for (let program = 0; program < 6; program++) {
      const calls = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}`, generate()]));
      const { rewritten, total } = compare(
        `const LIMIT = 10;\nconst show = (value: unknown) => ({ value });\n`,
        calls,
        false
      );
      totals.rewritten += rewritten;
      totals.total += total;
    }
    expect(totals.total).toBe(360);
    expect(totals.rewritten).toBeGreaterThan(150);
  });
});
