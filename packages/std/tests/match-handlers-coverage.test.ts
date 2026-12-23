/**
 * What `match(value, { variant: handler })` dispatches on, and which missing
 * handlers it reports (PEP-070 Wave 0). The macro took the first property
 * named like a discriminant, whatever its type: `{ kind: "msg"; type: "a" | "b" }`
 * with handlers `a` and `b` compared `kind` with "a", and threw. The runtime
 * `match` tries each property's value in turn, so the two disagreed.
 *
 * One program per test (each builds a TypeScript program), and every
 * behavioural assertion runs the emitted JavaScript.
 */
import { describe, it, expect } from "vitest";
import { match } from "@typesugar/std";
import { transformAndRun } from "./match-exec-helpers.js";

type Fn = (...args: unknown[]) => unknown;

const PRELUDE = `import { match } from "@typesugar/std";
type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number };
type Msg = { kind: "msg"; type: "a" } | { kind: "msg"; type: "b" };
type Node = { name: string; nodeType: "p" | "q" };
type Tag<K extends string> = K & { readonly __brand: "tag" };
type Branded = { kind: Tag<"a"> } | { kind: Tag<"b"> };
const D = "type";
`;

const missingOf = (errors: string[]) =>
  errors.map((m) => /missing ((?:variants|cases): [^\n]*)/.exec(m)?.[1] ?? m);

describe("match(value, handlers): missing handlers", () => {
  it("reports them for nullable values, optional and branded tags, and the tag the handlers name", () => {
    const r = transformAndRun(`${PRELUDE}
export const a = (s: Shape | null) => match(s, { circle: () => 1 });
export const b = (s: Shape | undefined) => match(s, { circle: () => 1, _: () => 0 });
export const c = (s: "a" | "b" | null) => match(s, { a: () => 1, null: () => 0 });
export const d = (o: { kind?: "a" | "b" }) => match(o, { a: () => 1 });
export const e = (b: Branded) => match(b, { a: () => 1 });
export const f = (m: Msg) => match(m, { a: () => 1 });
export const g = (n: Node) => match(n, { p: () => 1 });
export const h = (m: Msg) => match(m, { a: () => 1 }, D);
export const i = (s: "a|b" | "c") => match(s, { "a|b": () => 1 });
export const j = (s: Tag<"a"> | Tag<"b">) => match(s, { a: () => 1 });
export const k = (s: 1n | -2n) => match(s, { 1: () => 1 });
export const l = (o: { kind: "undefined" | undefined }) => match(o, { undefined: () => 1 });
export const m = (o: { kind: "a" } | { type: "b" }) => match(o, { a: () => 1 });
export const n = (o: { kind: "a" | "c"; type: "x" | "y" }) => match(o, { a: () => 1, x: () => 2 });
export const o = (o: { kind?: "a" } | { type: "x" }) => match(o, { a: () => 1, x: () => 2 });
export const p = (o: { kind: "a" } | { kind: { x: 1 } }) => match(o, { a: () => 1 });
export const q = (o: { done?: boolean }) => match(o, { true: () => 1, false: () => 2 });
export const s = (o: null | undefined) => match(o, { null: () => 1 });
export const t = <T>(o: Shape & T) => match(o, { circle: () => 1 });
export const u = (o: string[] & { kind: "a" | "b" }) => match(o, { a: () => 1 });
export const v = (o: { [k: symbol]: number; kind: "a" | "b" }) => match(o, { a: () => 1 });
export const w = (o: { kind: "a" } | { kind: "b" | string[] }) =>
  match(o, { a: () => 1, b: () => 2 });
`);
    expect(missingOf(r.errors)).toEqual([
      `variants: "rect", null (discriminant: "kind")`,
      `cases: "b"`,
      `variants: "b", undefined (discriminant: "kind")`,
      `variants: "b" (discriminant: "kind")`,
      `variants: "b" (discriminant: "type")`,
      `variants: "q" (discriminant: "nodeType")`,
      `variants: "b" (discriminant: "type")`,
      `cases: "c"`,
      `cases: "b"`,
      `cases: -2n`,
      `variants: undefined (discriminant: "kind")`,
      `variants: { type: "b" } (discriminant: "kind")`,
      `variants: "c" (discriminant: "kind")`,
      `variants: undefined (discriminant: "kind")`,
      `variants: { kind: { x: 1; }; } (discriminant: "kind")`,
      `variants: { done?: boolean | undefined; }`,
      `cases: undefined`,
      `variants: "rect" (discriminant: "kind")`,
      `variants: "b" (discriminant: "kind")`,
      `variants: "b" (discriminant: "kind")`,
      expect.stringMatching(/^variants: \{ kind: .*string\[\].*\} \(discriminant: "kind"\)$/),
    ]);
  });

  // The value's type doesn't list what can arrive, so nothing is reported. The
  // checker gives a narrowed type parameter its whole constraint (`f`).
  it("reports nothing for a string, a type parameter, a mixed union or an unknown discriminant", () => {
    const r = transformAndRun(`${PRELUDE}
export const a = (s: string) => match(s, { a: () => 1 });
export const b = <T>(s: T) => match(s as any, { a: () => 1 });
export const c = (s: "a" | { kind: "b" }) => match(s, { a: () => 1 });
export const d = (m: Msg, by: "kind" | "type") => match(m, { a: () => 1 }, by);
export const e = (n: { name: string; nodeType: string }) => match(n, { p: () => 1 });
export const f = <T extends "a" | "b">(s: T) => (s === "a" ? 1 : match(s, { b: () => 2 }));
export const g = <T extends "a" | "b" | undefined>(s: T) =>
  s == null ? 0 : match(s, { a: () => 1, b: () => 2 });
export const h = <T extends Shape | undefined>(s: T) =>
  s && s.kind === "rect" ? match(s, { rect: () => 2 }) : 0;
export const i = (o: Record<string, "a" | "b">) => match(o, { a: () => 1, b: () => 2 }, "op");
export const j = (o: { [k: \`is\${string}\`]: boolean }) => match(o, { true: () => 1, false: () => 2 });
export const k = (o: {}) => match(o, { a: () => 1, b: () => 2 });
export const l = <T extends Shape>(s: T & { id: 1 }) => match(s, { circle: () => 1 });
export const m = (o: { [i: number]: boolean }) => match(o, { true: () => 1, false: () => 2 });
`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const f = r.exports as Record<string, Fn>;
    expect([f.f("b"), f.g("b"), f.h({ kind: "rect" })]).toEqual([2, 2, 2]);
    expect([f.i({ op: "b" }), f.j({ isX: false }), f.k("b")]).toEqual([2, 2, 2]);
    expect(f.m([false])).toBe(2);
  });

  it("dispatches on the property the handlers name, as the runtime match does", () => {
    const r = transformAndRun(`${PRELUDE}
export const msg = (m: Msg) => match(m, { a: () => 1, b: () => 2 });
export const node = (n: Node) => match(n, { p: () => 1, q: () => 2 });
export const constant = (m: Msg) => match(m, { a: () => 1, b: () => 2 }, D);
export const branded = (b: Branded) => match(b, { a: () => 1, b: () => 2 });
export const piped = (s: "a|b" | "c") => match(s, { "a|b": () => 1, c: () => 2 });
export const optional = (o: { kind?: "a" | "b" }) =>
  match(o, { "a|b": () => 1, undefined: () => 0 }, "kind");
export const dashed = (o: { "data-kind": "a" | "b" }) =>
  match(o, { a: () => 1, b: () => 2 }, "data-kind");
export const nullable = (s: Shape | null) =>
  match(s, { circle: () => 1, rect: () => 2, null: () => 0 });
`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const f = r.exports as Record<string, Fn>;
    expect([f.msg({ kind: "msg", type: "a" }), f.msg({ kind: "msg", type: "b" })]).toEqual([1, 2]);
    expect(f.node({ name: "x", nodeType: "q" })).toBe(2);
    expect(f.constant({ kind: "msg", type: "b" })).toBe(2);
    expect(f.branded({ kind: "b" })).toBe(2);
    expect([f.piped("a|b"), f.piped("c")]).toEqual([1, 2]);
    expect([f.optional({ kind: "b" }), f.optional({})]).toEqual([1, 0]);
    expect([f.dashed({ "data-kind": "a" }), f.dashed({ "data-kind": "b" })]).toEqual([1, 2]);
    expect([f.nullable({ kind: "rect" }), f.nullable(null)]).toEqual([2, 0]);
  });

  // With a `_`, the runtime stops at the first property present, so the named
  // handlers never run. The macro keeps that behaviour and says so.
  it("warns when a _ handler hides the handlers of another property", () => {
    const r = transformAndRun(`${PRELUDE}
export const msg = (m: Msg) => match(m, { a: () => 1, _: () => 0 });
export const node = (n: Node) => match(n, { p: () => 1, _: () => 0 });
export const named = (m: Msg) => match(m, { a: () => 1, _: () => 0 }, "type");
`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/matches on 'kind'.*name values of 'type'.*handlers, "type"\)/s);
    expect(r.warnings[1]).toMatch(/matches on 'name'.*name values of 'nodeType'/s);
    const f = r.exports as Record<string, Fn>;
    expect(f.msg({ kind: "msg", type: "a" })).toBe(0);
    expect(f.named({ kind: "msg", type: "a" })).toBe(1);
  });

  // The runtime throws for every value here. The macro used to say nothing.
  it("asks for the property's name when it isn't one the runtime looks for", () => {
    const r = transformAndRun(`${PRELUDE}
type Op = { op: "add" } | { op: "sub" };
export const none = (o: Op) => match(o, { add: () => 1, sub: () => 2 });
export const rest = (o: Op) => match(o, { add: () => 1, _: () => 0 });
export const named = (o: Op) => match(o, { add: () => 1, sub: () => 2 }, "op");
type NamedOp = { op: "add"; name: string } | { op: "sub"; name: string };
export const other = (o: NamedOp) => match(o, { add: () => 1, sub: () => 2 });
type Button = { type: string; size: "small" | "default" };
export const wide = (b: Button) => match(b, { text: () => 1, image: () => 2, default: () => 3 });
`);
    expect(r.errors).toEqual([
      expect.stringMatching(/looks for one of kind, _tag, .*it would throw.*handlers, "op"\)/s),
    ]);
    // Warnings: a plain `string` can hold what the handlers name.
    expect(r.warnings).toEqual([
      expect.stringMatching(
        /finds no property to match on.*`_` takes every value.*handlers, "op"\)/s
      ),
      expect.stringMatching(/matches on 'name'.*name values of 'op'.*handlers, "op"\)/s),
      expect.stringMatching(/matches on 'type'.*name values of 'size'.*handlers, "size"\)/s),
    ]);
    expect((r.exports.named as Fn)({ op: "sub" })).toBe(2);
    expect((r.exports.wide as Fn)({ type: "image", size: "small" })).toBe(2);
  });

  // The runtime passes over a missing or null tag when it looks for the property.
  it("asks for the property's name when a handler is for a missing or null tag", () => {
    const r = transformAndRun(`${PRELUDE}
type Opt = { kind?: "a" };
export const none = (o: Opt) => match(o, { a: () => 1, undefined: () => 2 });
export const rest = (o: Opt) => match(o, { a: () => 1, undefined: () => 2, _: () => 0 });
export const named = (o: Opt) => match(o, { a: () => 1, undefined: () => 2 }, "kind");
export const nul = (o: { kind: "a" | null }) => match(o, { a: () => 1, null: () => 2 }, "kind");
`);
    expect(missingOf(r.errors)).toEqual([`variants: undefined (discriminant: "kind")`]);
    expect(r.warnings).toEqual([
      expect.stringMatching(
        /'undefined' can never match.*missing or null tag needs its name.*"kind"\)/s
      ),
    ]);
    const f = r.exports as Record<string, Fn>;
    expect([f.rest({}), f.named({}), f.nul({ kind: null })]).toEqual([0, 2, 2]);
  });
});

/**
 * Each value goes to the handler the runtime `match` picks, with no error or
 * warning: [value type, handlers, values, discriminant]. The runtime looks for
 * the discriminant per value, so the values of one type can be matched on
 * different properties.
 */
const SAME_AS_RUNTIME: Array<
  [type: string, handlers: string[], values: unknown[], by?: string | number]
> = [
  // A property whose type lists no values comes first: some values match on it, some go on.
  [
    `{ name: string; nodeType: "p" | "q" }`,
    ["p", "q"],
    [
      { name: "p", nodeType: "q" },
      { name: "z", nodeType: "q" },
    ],
  ],
  [`{ kind: string; type: string }`, ["a", "b"], [{ kind: "msg", type: "a" }]],
  [`{ kind?: string; type: "a" | "b" }`, ["a", "_"], [{ type: "a" }, { kind: "z", type: "a" }]],
  // Different variants match on different properties.
  [
    `{ kind: "a"; type: "x" } | { kind: "b"; type: "y" }`,
    ["a", "y"],
    [
      { kind: "a", type: "x" },
      { kind: "b", type: "y" },
    ],
  ],
  [
    `{ kind?: "a"; type: "b" | "c" }`,
    ["a", "b", "c"],
    [{ kind: "a", type: "b" }, { type: "b" }, { type: "c" }],
  ],
  [`{ kind: "a" } | { type: "b" }`, ["a", "_"], [{ kind: "a" }, { type: "b" }]],
  // No tag at all.
  [`{ kind?: "a" | "b" }`, ["a", "b", "undefined"], [{ kind: "b" }, {}], "kind"],
  [`{ kind?: "a" | "b" }`, ["a", "_"], [{ kind: "a" }, { kind: "b" }, {}]],
  [`{ kind: "a" | null }`, ["a", "null"], [{ kind: "a" }, { kind: null }], "kind"],
  // Nothing is known about the tag.
  [`{ kind: any }`, ["a", "_"], [{ kind: "a" }, { kind: null }, {}]],
  [
    `{ kind: unknown; type: "a" }`,
    ["a", "_"],
    [
      { kind: {}, type: "a" },
      { kind: "z", type: "a" },
    ],
  ],
  [`{ [name: string]: string }`, ["a", "_"], [{ kind: "z" }, { type: "a" }, {}]],
  [`{ kind: { z: 1 }; type: "a" | "b" }`, ["a", "_"], [{ kind: { z: 1 }, type: "a" }]],
  // Handlers `true` and `false` match the only boolean property, unless a tag comes first.
  [
    `{ name: string; done: boolean }`,
    ["true", "false"],
    [
      { name: "x", done: true },
      { name: "true", done: false },
    ],
  ],
  [`{ a: boolean } | { b: boolean }`, ["true", "false"], [{ a: true }, { b: false }]],
  [
    `{ type: "x"; done: boolean } | { type: "true"; done: boolean }`,
    ["true", "false"],
    [
      { type: "x", done: false },
      { type: "true", done: false },
    ],
  ],
  // "a|b" is a key of its own, and an OR of the parts no other handler names.
  [`"a" | "b"`, ["a|b", "a"], ["a", "b"]],
  [`string`, ["a|b", "_"], ["a|b", "a", "c"]],
  [`{ kind: string }`, ["a|b", "_"], [{ kind: "a|b" }, { kind: "b" }]],
  // A tag that isn't a plain string, and a string that has a tag.
  [`{ kind: 1n | 2n }`, ["1", "2"], [{ kind: 1n }, { kind: 2n }]],
  [`{ kind: 1n | 2n }`, ["1", "2"], [{ kind: 2n }], "kind"],
  [`1n | -2n`, ["1", "-2"], [1n, -2n]],
  [`("a" | "b") & { readonly _tag: "Id" }`, ["a", "_"], ["a", "b"]],
  [`number`, ["NaN", "0", "_"], [NaN, 0, -0, 1]],
  // A function or a class can carry a tag; its own `name` is not one.
  [`{ (): void; kind: "a" }`, ["a", "_"], [Object.assign(() => {}, { kind: "a" })]],
  [
    `{ new (): object; kind: "a" }`,
    ["a", "_"],
    [
      class {
        static kind = "a";
      },
    ],
  ],
  [`Function`, ["foo", "_"], [function foo() {}]],
  // Any property name.
  [`["a" | "b", number]`, ["a", "b"], [["b", 1]], 0],
  [`{ "": "a" | "b" }`, ["a", "b"], [{ "": "b" }], ""],
];

describe("match(value, handlers): the macro picks the runtime's handler", () => {
  it("for tags that are optional, wide, in different properties or no strings", () => {
    const calls = SAME_AS_RUNTIME.map(([type, handlers, , by], i) => {
      const object = handlers.map((h) => `${JSON.stringify(h)}: () => ${JSON.stringify(h)}`);
      const args = [
        "v",
        `{ ${object.join(", ")} }`,
        ...(by === undefined ? [] : [JSON.stringify(by)]),
      ];
      return `export const f${i} = (v: ${type}) => match(${args.join(", ")});`;
    });
    const r = transformAndRun(`import { match } from "@typesugar/std";\n${calls.join("\n")}`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const runtime = match as (value: unknown, handlers: object, by?: string | number) => unknown;
    SAME_AS_RUNTIME.forEach(([type, handlers, values, by], i) => {
      const table = Object.fromEntries(handlers.map((h) => [h, () => h]));
      const label = `${type} { ${handlers.join(", ")} }`;
      expect([label, values.map((v) => (r.exports[`f${i}`] as Fn)(v))]).toEqual([
        label,
        values.map((v) => runtime(v, table, by)),
      ]);
    });
  });

  // The runtime form evaluates every handler, whichever one runs, and calls it
  // without a `this`.
  it("keeps the evaluation of handlers that are not written inline", () => {
    const r = transformAndRun(`${PRELUDE}
export const made: string[] = [];
const make = (k: string) => { made.push(k); return () => k; };
export const f = (s: "a" | "b") => match(s, { a: make("a"), b: make("b") });
const table = { on(this: unknown) { return this === table; } };
export const g = (s: "a" | "b") => match(s, { a: table.on as () => boolean, b: () => null });
`);
    expect(r.errors).toEqual([]);
    expect([(r.exports.f as Fn)("b"), r.exports.made]).toEqual(["b", ["a", "b"]]);
    expect((r.exports.g as Fn)("a")).toBe(false);
  });

  // The runtime passes the value to every handler, whatever its type says.
  it("passes the value to a handler that reads it without declaring it", () => {
    const r = transformAndRun(`${PRELUDE}
const hidden: () => string = (s?: Shape) => String(s?.kind);
export const named = (s: Shape) => match(s, { circle: hidden, rect: hidden });
export const inline = (s: Shape) =>
  match(s, { circle: function () { return arguments.length; }, rect() { return arguments.length; } });
`);
    expect(r.errors).toEqual([]);
    const f = r.exports as Record<string, Fn>;
    expect([f.named({ kind: "rect" }), f.inline({ kind: "circle" })]).toEqual(["rect", 1]);
  });

  // Without strictNullChecks, `"a" | null` is `"a"` to the checker, and nothing
  // says that an optional tag can be missing.
  it("handles null, undefined and a missing tag without strictNullChecks", () => {
    const r = transformAndRun(
      `${PRELUDE}
export const value = (s: "a" | null) => match(s, { a: () => 1, null: () => 2 });
export const tag = (o: { kind: "a" | null }) => match(o, { a: () => 1, null: () => 2 }, "kind");
export const object = (s: Shape | undefined) =>
  match(s, { circle: () => 1, rect: () => 2, undefined: () => 3 });
export const rest = (s: Shape | null) => match(s, { circle: () => 1, _: () => 0 });
export const missing = (o: { kind?: "a" | "b" }) => match(o, { a: () => 1, b: () => 2 });
`,
      { compilerOptions: { strictNullChecks: false } }
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const f = r.exports as Record<string, Fn>;
    expect([f.value(null), f.tag({ kind: null }), f.object(undefined), f.rest(null)]).toEqual([
      2, 2, 3, 0,
    ]);
    expect(f.missing({ kind: "b" })).toBe(2);
    expect(() => f.missing({})).toThrow("Non-exhaustive match");
  });

  // The third argument is dropped from the output, so it has to be a plain value.
  it("keeps a third argument that is a call", () => {
    const r = transformAndRun(`${PRELUDE}
export let calls = 0;
const by = () => { calls++; return "type" as const; };
export const f = (m: Msg) => match(m, { a: () => 1, b: () => 2 }, by());
export const count = () => calls;
`);
    expect(r.errors).toEqual([]);
    expect([(r.exports.f as Fn)({ kind: "msg", type: "b" }), (r.exports.count as Fn)()]).toEqual([
      2, 1,
    ]);
  });
});
