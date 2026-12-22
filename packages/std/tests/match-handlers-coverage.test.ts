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
    ]);
  });

  it("dispatches on the property the handlers name, as the runtime match does", () => {
    const r = transformAndRun(`${PRELUDE}
export const msg = (m: Msg) => match(m, { a: () => 1, b: () => 2 });
export const node = (n: Node) => match(n, { p: () => 1, q: () => 2 });
export const constant = (m: Msg) => match(m, { a: () => 1, b: () => 2 }, D);
export const branded = (b: Branded) => match(b, { a: () => 1, b: () => 2 });
export const piped = (s: "a|b" | "c") => match(s, { "a|b": () => 1, c: () => 2 });
export const optional = (o: { kind?: "a" | "b" }) =>
  match(o, { "a|b": () => 1, undefined: () => 0 });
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
});
