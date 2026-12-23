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
      return { help: data!.help ?? "", isSafe: fix?.safe, edits: fix?.edits };
    });
  return { ...result, calls };
}

/** `body` after its one fix, a safe one if not told otherwise. */
function fixed(body: string, isSafe = true): string {
  const { calls } = retired(PRELUDE + body);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ isSafe });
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

  it("a tag that an earlier handler takes is left out, and a handler with no other", () => {
    const f = (handlers: string) =>
      `export const f = (x: "a" | "b" | "c"): number => match(x, {${handlers}});`;
    const chain = (...arms: string[]) =>
      `export const f = (x: "a" | "b" | "c"): number => match(x)${arms.map((a) => `\n  ${a}`).join("")};`;
    expect(fixed(f(` "a|b": () => 1, "b|c": () => 2 `))).toBe(
      chain(`.case("a").or("b").then(1)`, `.case("c").then(2)`)
    );
    expect(fixed(f(`\n  "a|b": () => 1, // one\n  "b|a": () => 2,\n  c: () => 3,\n`))).toBe(
      chain(`.case("a").or("b").then(1) // one`, `.case("c").then(3)`)
    );
    expect(fixed(f(` "a|b": () => 1, c: () => 3, "b|a": () => 2 `))).toBe(
      chain(`.case("a").or("b").then(1)`, `.case("c").then(3)`)
    );
    for (const handlers of [
      `\n  "a|b": () => 1,\n  "b|a": () => 2, // two\n  c: () => 3,\n`,
      `\n  "a|b": () => 1,\n  c: () => 3,\n  "b|a": () => 2, // two\n`,
    ]) {
      expect(refused(f(handlers))).toMatch(/^A comment has no place/);
    }
  });

  it("a number and a name as they are written", () => {
    expect(
      fixed(
        `export const f = (x: 255 | 1000): string => match(x, { 0xff: () => "ff", 1_000: () => "k" });`
      )
    ).toContain(`\n  .case(0xff).then("ff")\n  .case(1_000).then("k");`);
    const code = (tag: string) =>
      `export const f = (x: { ${tag}: "a"; n: number } | { ${tag}: "b" }): number => match(x, { a: ({ n }) => n, b: () => 0 }, 'é${tag === "é" ? "" : " è"}');`;
    expect(fixed(code("é"))).toContain(`.case({ é: "a", n })`);
    expect(fixed(code("'é è'"))).toContain(`.case({ "é è": "a", n })`);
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
`,
        false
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
      `${prelude}const o = match(shape)\r\n\t.case({ kind: 'circle', r }).then({ r })\r\n\t.case({ kind: 'square' }).then({ r: 0 }); // flat\r\n`
    );
  });

  it("the comment on the last handler's line stays on its line", () => {
    const call = `match(shape, {\n  circle: () => 1, // one\n  square: () => eval("2"), // eslint-disable-line no-eval\n})`;
    const chain = `match(shape)\n  .case({ kind: "circle" }).then(1) // one\n  .case({ kind: "square" }).then(eval("2"))`;
    const comment = " // eslint-disable-line no-eval";
    expect(fixed(`export const n: number = ${call};\n`)).toBe(
      `export const n: number = ${chain};${comment}\n`
    );
    expect(fixed(`export const n: number = ${call}`)).toBe(
      `export const n: number = ${chain}${comment}`
    );
    for (const after of [" + 1;", "; // two", "; const m = 0;"]) {
      expect(refused(`export const n: number = ${call}${after}`)).toMatch(
        /^A comment has no place/
      );
    }
  });

  it("the lines move left with the arms when the braces are on lines of their own", () => {
    expect(
      fixed(`export const n: number =
  match(
    shape,
    {
      circle: ({ r }) =>
        // Up.
        Math.max(
          r,
          \`
      x\`.length
        ),
      // Flat.
      square: () => 0,
    }
  );
`)
    ).toBe(`export const n: number =
  match(shape)
    .case({ kind: "circle", r }).then(
      // Up.
      Math.max(
        r,
        \`
      x\`.length
      )
    )
    // Flat.
    .case({ kind: "square" }).then(0);
`);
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
    // A chain can't yield.
    expect(
      refused(
        `export function* f(): Generator<number, number, Shape> { return match(yield 1, { circle: () => 1, square: () => 0 }); }`
      )
    ).toMatch(/^A chain can't have a `yield`/);
    expect(
      fixed(
        `export const f = async (s: Promise<Shape>): Promise<number> => match(await s, { circle: () => 1, _: () => 0 });`
      )
    ).toContain("match(await s)");
  });

  /** Is the fix for the one call in `body` a safe one? And if not, why? */
  const doubt = (body: string): string => {
    const { calls } = retired(PRELUDE + body);
    expect(calls, body).toHaveLength(1);
    expect(calls[0].edits, body).toBeDefined();
    return calls[0].isSafe ? "safe" : calls[0].help;
  };
  const H = `{ circle: () => 1, square: () => 2 }`;
  const L = `{ circle: () => "x", square: () => "y" }`;
  const M = `match(shape, ${H})`;

  it("8–9. safe where a written type, or a place that takes none, gets the result", () => {
    const DECLARED = `declare const log: (x: unknown) => void;\ndeclare let sum: number;\n`;
    for (const body of [
      `${M};`,
      `void ${M};`,
      `export const n: number = ${M};`,
      `export const b: boolean = match(shape, { circle: () => true, square: () => false });`,
      `export const n = ${M} as number;`,
      `export const n: number = shape ? (${M}) : 0;`,
      `export const f = (s: Shape): number => match(s, ${H});`,
      `export function f(s: Shape): number { return match(s, ${H}); }`,
      `export const f: (s: Shape) => number = (s) => match(s, ${H});`,
      `export const f: (s: Shape) => number = (s) => { return match(s, ${H}); };`,
      `export class C { n: number = ${M}; }`,
      `let n: number; n = ${M}; export const m = n;`,
      `export const f = (a: Shape): Shape => match(shape, { circle: () => a, square: () => a });`,
      `if (${M}) log(0);`,
      `while (${M}) log(0);`,
      `for (; ${M}; ) log(0);`,
      `export const n = ${M} ? 1 : 2;`,
      `if (!${M}) log(0);`,
      `export const n = !${M} ? 1 : 2;`,
      `export const n: number = -${M};`,
      `export const n = \`\${${M}}\`;`,
      `declare function put(x: string): void; declare function put(x: number): void; put(\`\${${M}}\`);`,
      `export const n = [shape].map((s) => \`\${${M}}\`);`,
      `declare const once: <F extends (...a: any[]) => any>(f: F) => F; once(() => { log(\`\${${M}}\`); });`,
      `log(${M});`,
      `class K { constructor(x: number) {} } new K(${M});`,
      // A new variable that only goes to such places.
      `const n = ${M}; log(n); if (n) log(0);`,
      `const n: string | number = ${M}; log(n);`,
      `outer: for (;;) { log(${M}); break outer; }`,
    ]) {
      expect(doubt(DECLARED + body), body).toBe("safe");
    }
    for (const body of [
      `export const n = ${M};`,
      `const n = ${M}; export { n };`,
      `const n = ${M}; const m = n; log(m);`,
      `const n = ${M}; export type N = typeof n;`,
      `const area = (s: Shape) => match(s, ${H}); log(area(shape));`,
      `export const n = ${M} satisfies number;`,
      `export const n = [${M}];`,
      `export const n = shape ? ${M} : 0;`,
      `export const n = match(shape, { circle: () => log, square: () => log })(1);`,
      `export const n = match(shape, { circle: () => "x", square: () => 1 }) + "a";`,
      `export const n = match(shape, { circle: () => (x) => x, square: () => (x) => 1 }) as (x: number) => number;`,
      `var n = ${M}; var n: number;`,
      `export class C { n = ${M}; }`,
      `export const n = match(shape, { circle: () => "x" as string, square: () => "y" }) as "x";`,
      `let n; n = ${M}; log(n);`,
      `sum = 1 + (sum = ${M});`,
      // The type of the variable is then what was assigned.
      `const n: string | number = ${M}; export const m = n;`,
      `let n: string | number; n = ${M}; log(n);`,
      `let n = ${M}; n = 5; log(n);`,
      `let n = ${M}; n += 5; log(n);`,
      // Another check fails, or another overload is picked.
      `export const n = 3 === ${M};`,
      `switch (${M}) { case 3: log(0); }`,
      `declare const d: "x" | "y" | "z"; const l = match(shape, ${L}); if (d === l) log(d);`,
      `declare function ov(x: "x" | "y"): 1; declare function ov(x: string): 2; ov(match(shape, ${L}));`,
      `declare const id: <T>(x: T) => T; id(${M});`,
      `const xs = []; xs.push(${M});`,
      `log\`\${${M}}\`;`,
      `export const n = \`\${match(shape, ${L})}\` as const;`,
      `declare const id: <T extends string>(x: T) => T; id(\`\${match(shape, ${L})}\`);`,
      ...[
        `<const>{ a: LABEL }`,
        `keep({ a: LABEL })`,
        `keep({ a: [shape].map(() => LABEL)[0] })`,
        `exact([LABEL])`,
        `made({ a() { return LABEL; } })`,
        `made({ a: () => { return LABEL; } })`,
      ].map(
        (place) =>
          `declare const keep: <T extends string>(o: { a: T }) => T; declare const made: <T extends string>(o: { a: () => T }) => T; declare const exact: <const T>(x: T) => T; export const n = ${place.replace("LABEL", `\`\${match(shape, ${L})}\``)};`
      ),
      `export const n: "x" | "y" = \`\${match(shape, { circle: () => "x" as const, square: () => "y" as const })}\`;`,
      `declare const many: (...xs: unknown[]) => void; many(...${M});`,
      `log(match(shape, { circle: () => 1n, square: () => 2n }) * 2n);`,
      // `!1` is `false`.
      `export const n = !${M};`,
      `const n = ${M}; export const m = !n;`,
      // Only the common places are known.
      `export const n = ${M} + 1;`,
      `sum += ${M};`,
      // An arm of a chain isn't checked against the type that the match goes to.
      `export const n: [number, string] = match(shape, { circle: () => [1, "a"], square: () => [2, "b"] });`,
      `export const n: (x: number) => number = match(shape, { circle: () => (x) => x, square: () => (x) => 1 });`,
      `export const n: Record<string, number> = match(shape, { circle: () => ({ a: 1 }), square: () => ({ b: 1 }) });`,
      `export const f = <T,>(x: T): T => match(shape, { circle: () => x, square: () => x });`,
    ]) {
      expect(doubt(DECLARED + body), body).toMatch(
        /^The fix is only offered: the chain can have an/
      );
    }
    // The macro of the label says what its block gives.
    for (const body of [`block: { ${M}; }`, `block: ${M};`]) {
      expect(doubt(body)).toBe(
        "The fix is only offered: the block `block:` decides what this result is used for."
      );
    }
    expect(doubt(`block: { const f = () => { ${M}; }; }`)).toBe("safe");
  });

  it("only offered where an arm leaves the line of a directive", () => {
    const [circle, square] = [`circle: () => eval("1")`, `square: () => eval("2")`];
    const start = "export const n: number =";
    for (const body of [
      `// eslint-disable-next-line no-eval\n${start} match(shape, { ${circle}, ${square} });`,
      `${start} match(shape, { ${circle}, ${square} }); // eslint-disable-line no-eval`,
      `${start} match(shape, {\n  // @ts-expect-error\n  ${circle}, ${square},\n});`,
      `${start} match(shape, {\n  ${circle}, ${square}, /* prettier-ignore */\n});`,
    ]) {
      expect(doubt(body), body).toMatch(/^The fix is only offered: a comment such as/);
    }
    for (const body of [
      `${start} match(shape, {\n  // eslint-disable-next-line no-eval\n  ${circle},\n  ${square}, // eslint-disable-line no-eval\n});`,
      `// Both are computed.\n${start} match(shape, { ${circle}, ${square} }); // see above`,
      `// eslint-disable-next-line\nexport const m = 1;\n${start} match(shape, { ${circle}, ${square} });`,
      `export const m = expect; ${start} match(shape, { ${circle}, ${square} });\ndeclare const expect: 1;`,
    ]) {
      expect(doubt(body), body).toBe("safe");
    }
  });

  it("only offered where the value can be one that the type here leaves out", () => {
    const start = `let s: "a" | "b" | "c" = "a"; const go = () => { s = "b"; };`;
    for (const body of [
      `${start} go(); const n: number = match(s, { a: () => 1, _: () => 2 });`,
      // Without `_`, the last handler takes it.
      `${start} go(); const n: number = match(s, { "a|b": () => 1, "a|c": () => 2 });`,
      `${start} const t = s; const n: number = match(t, { "a|b": () => 1, "a|c": () => 2 });`,
      `declare let s: "a" | "b" | "c"; if (s !== "b") { const n: number = match(s, { a: () => 1, c: () => 2 }); }`,
      // The type here is `"a" | "c"`.
      `declare let s: "a" | "b" | "c"; if (s !== "b") { const n: number = match(s, { a: () => 1, _: () => 2 }); }`,
      `class C { state: "a" | "b" = "a"; go() { this.state = "b"; } f(): number { this.state = "a"; this.go(); return match(this.state, { a: () => 1, _: () => 2 }); } }`,
      `let s: Shape = { kind: "circle", r: 1 }; const go = () => { s = shape; }; go(); const n: number = match(s, { circle: () => 1, _: () => 2 });`,
      // The same without a declaration to compare with.
      `${start} const t = s; const n: number = match(t, { a: () => 1, _: () => 2 });`,
      `const xs: ("a" | "b")[] = ["b"]; xs[0] = "a"; const n: number = match(xs[0], { a: () => 1, _: () => 2 });`,
      `let s: "a" | null = "a"; const n: number = match(s, { a: () => 1, _: () => 2 });`,
      `const n: number = match(shape, { circle: () => 1, square: () => 2, _: () => 3 });`,
    ]) {
      expect(doubt(body), body).toMatch(
        /^The fix is only offered: the value's type here leaves out/
      );
    }
    for (const body of [
      `${start} go(); s = "b"; const n: number = match(shape, { circle: () => 1, _: () => 2 });`,
      `${start} go(); const n: number = match(s as "a" | "b" | "c", { a: () => 1, _: () => 2 });`,
      `export const f = (s?: "a" | "b"): number => (s ? match(s, { a: () => 1, _: () => 2 }) : 0);`,
    ]) {
      expect(doubt(body), body).toBe("safe");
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
    // Where the type leaves out a case, the results do differ.
    const fixes = before.calls.filter((c) => c.edits && !c.help.includes("leaves out some cases"));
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
    const isSafe = fixes.filter((c) => c.isSafe).length;
    return { rewritten: fixes.length, isSafe, total: before.calls.length };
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

  it("for a body that starts with a comment", () => {
    const calls = {
      a: [
        `(v: Shape) => match(v, { circle: ({ r }) =>\n // Up.\n r + 1, square: (c) => /* all\n of it */ c })`,
        [{ kind: "circle", r: 2 }, { kind: "square" }],
      ],
      b: [
        `(v: Shape) => match(v, { circle: () => 1, _: () =>\n // Flat.\n 2 })`,
        [{ kind: "square" }],
      ],
    } satisfies Record<string, [string, unknown[]]>;
    expect(compare("", calls)).toEqual({ rewritten: 2, isSafe: 0, total: 2 });
  });

  it("for generated types, handlers and values", () => {
    let seed = 20261224;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const pick = <T>(xs: readonly T[]): T => xs[random(xs.length)];
    const totals = { rewritten: 0, isSafe: 0, total: 0 };
    /** Where the match goes: the type of the function, and its body. */
    const PLACES: Array<[string, (match: string) => string]> = [
      [": unknown", (m) => `return ${m};`],
      [": unknown", (m) => `${m}; return 0;`],
      [": unknown", (m) => `const n: unknown = ${m}; return n;`],
      ["", (m) => `const n = ${m}; return [\`\${n}\`, n ? 1 : 2];`],
      ["", (m) => `const n = ${m}; return n;`],
      ["", (m) => `return \`\${${m}}\`;`],
      ["", (m) => `return ${m} ? 1 : 2;`],
      ["", (m) => `return show(${m});`],
    ];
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
      const text = (value: string) => `match(${value}, { ${entries.join(", ")} }${third})`;
      const [returns, body] = pick(PLACES);
      const head = `(v: ${type}, log: unknown[])${returns} =>`;
      if (random(4) > 0) return [`${head} { ${body(text("v"))} }`, values];
      // The type of `w` is that of its first value, until the match.
      const first = JSON.stringify(values.at(isObject ? 2 : 0));
      const change = `let w: ${type} = ${first}; const go = () => { w = v; }; go();`;
      return [`${head} { ${change} ${body(text("w"))} }`, values];
    };

    for (let program = 0; program < 6; program++) {
      const calls = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}`, generate()]));
      const { rewritten, isSafe, total } = compare(
        `const LIMIT = 10;\nconst show = (value: unknown) => ({ value });\n`,
        calls,
        false
      );
      totals.rewritten += rewritten;
      totals.isSafe += isSafe;
      totals.total += total;
    }
    expect(totals.total).toBe(360);
    if (process.env.RV_COUNT) console.log(totals);
    expect(totals.rewritten).toBeGreaterThan(100);
    expect(totals.isSafe).toBeGreaterThan(50);
  });
});
