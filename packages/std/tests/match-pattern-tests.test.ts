/**
 * The fluent `match()` tests every pattern it accepts, and a last arm that
 * needs no test keeps its names to itself. Each test compiles one program
 * and runs the generated code.
 */
import { describe, it, expect } from "vitest";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import "@typesugar/macros";
import "@typesugar/std/macros";
import { TransformationPipeline } from "@typesugar/transformer";
import { transformAndRun } from "./match-exec-helpers.js";

type Fn = (...args: unknown[]) => unknown;

/** Compile and run `code`, which must have no errors, and give its exported functions. */
function run(code: string): Record<string, Fn> {
  const r = transformAndRun(code);
  expect(r.errors).toEqual([]);
  expect(r.runError).toBeUndefined();
  return r.exports as Record<string, Fn>;
}

/** An `Option`, a tagged `Either` and a hand-written `Email` extractor. */
const FIXTURE = `import { match, type Destructure } from "@typesugar/std";
type Option<A> = A | null;
declare function Some<A>(value: A): Option<A>;
declare const None: Option<never>;
/**
 * @impl Destructure<typeof Some, Option<unknown>, unknown>
 * @destructure not-null -> self
 */
const destructureSome = { extract: (v: Option<unknown>): unknown => v };
/**
 * @impl Destructure<typeof None, Option<unknown>, unknown>
 * @destructure null
 */
const destructureNone = { extract: (v: Option<unknown>): unknown => v };

type Either<E, A> = { tag: "left"; left: E } | { tag: "right"; right: A };
declare function Left<E>(left: E): Either<E, never>;
declare function Right<A>(right: A): Either<never, A>;
/**
 * @impl Destructure<typeof Left, Either<unknown, unknown>, unknown>
 * @destructure tag = "left" -> left
 */
const destructureLeft = { extract: (v: Either<unknown, unknown>): unknown => v };
/**
 * @impl Destructure<typeof Right, Either<unknown, unknown>, unknown>
 * @destructure tag = "right" -> right
 */
const destructureRight = { extract: (v: Either<unknown, unknown>): unknown => v };

declare function Email(user: string, domain: string): string;
export const calls: string[] = [];
/** @impl Destructure<typeof Email, string, [string, string]> */
const destructureEmail = {
  extract: (s: string): [string, string] | undefined => {
    calls.push(s);
    const [user, domain] = s.split("@");
    return user && domain ? [user, domain] : undefined;
  },
};
declare function Box(v: unknown): { v: unknown };
/** @impl Destructure<typeof Box, { v: any }, any> */
const destructureBox = { extract: (b: { v: any }): any => b.v };
`;

describe("match(): the last, untested arm has its own scope", () => {
  it("may bind a name the scrutinee or an earlier arm uses", () => {
    const m = run(`${FIXTURE}
const find = (k: string): Option<string> => (k === "a" ? "b" : null);
export const inScrutinee = (x: string) =>
  match(find(x)).case(None).then("none").case(Some(x)).then(x);
export const inEarlierResult = (x: string) => {
  const o = find(x);
  return match(o).case(None).then("miss " + x).case(Some(x)).then(x);
};
export const inEarlierGuard = (x: string) => {
  const o = find(x);
  return match(o)
    .case(None).if(x === "z").then("z")
    .case(None).then("none")
    .case(Some(x)).then(x);
};
export const inAs = (x: string) =>
  match(find(x)).case(None).then("none").case(Some(_)).as(x).then(x);
`);
    expect([m.inScrutinee("a"), m.inScrutinee("q")]).toEqual(["b", "none"]);
    expect([m.inEarlierResult("a"), m.inEarlierResult("q")]).toEqual(["b", "miss q"]);
    expect([m.inEarlierGuard("a"), m.inEarlierGuard("z"), m.inEarlierGuard("q")]).toEqual([
      "b",
      "z",
      "none",
    ]);
    expect([m.inAs("a"), m.inAs("q")]).toEqual(["b", "none"]);
  });

  it("may bind a name the generated code would use", () => {
    const m = run(`${FIXTURE}
export const scrutinee = (o: Option<string>) => match(o).case(None).then("none").case(Some(_o)).then(_o);
export const extracted = (s: string) => match(s).case(Email(_ext, _)).then(_ext).else("none");
export const nested = (u: { email: string }) =>
  match(u).case({ email: Email(_ext, _) }).then(_ext).else("none");
export const groups = (s: string) => match(s).case(/^(.)b/).as([_, _r]).then(_r).else("none");
export const whole = (s: string) => match(s).case(Email(_, d)).as(_ext).then(d + _ext).else("none");
`);
    expect([m.scrutinee("v"), m.scrutinee(null)]).toEqual(["v", "none"]);
    expect([m.extracted("a@b"), m.extracted("q")]).toEqual(["a", "none"]);
    expect([m.nested({ email: "a@b" }), m.nested({ email: "q" })]).toEqual(["a", "none"]);
    expect([m.groups("ab"), m.groups("q")]).toEqual(["a", "none"]);
    expect([m.whole("a@b"), m.whole("q")]).toEqual(["ba@b", "none"]);
  });

  it("holds in a decision tree, at the top and inside a group", () => {
    const m = run(`${FIXTURE}
type Nested = Either<string, Either<string, number>>;
const e = "outer";
export const top = (r: Nested) =>
  match(r)
    .case(Right(Right(v))).then(String(v))
    .case(Right(Left(m))).then(m + e)
    .case(Left(e)).then(e);
export const group = (r: Nested) =>
  match(r)
    .case(Left(m)).then(m + e)
    .case(Right(Right(v))).then(v + e)
    .case(Right(Left(e))).then(e);
const next = (r: Nested): Nested => r;
export const scrutinee = (r: Nested) =>
  match(next(r))
    .case(Left(m)).then(m)
    .case(Right(Left(m))).then(m)
    .case(Right(Right(r))).then(r);
`);
    const left = (v: unknown) => ({ tag: "left", left: v });
    const right = (v: unknown) => ({ tag: "right", right: v });
    const values = [left("a"), right(left("b")), right(right(3))];
    expect(values.map((v) => m.top(v))).toEqual(["a", "bouter", "3"]);
    expect(values.map((v) => m.group(v))).toEqual(["aouter", "b", "3outer"]);
    expect(values.map((v) => m.scrutinee(v))).toEqual(["a", "b", 3]);
  });

  it("adds no block when no name collides", () => {
    const r = transformAndRun(`${FIXTURE}
export const f = (o: Option<string>) => match(o).case(None).then("none").case(Some(v)).then(v);
`);
    expect(r.code).toMatch(/return "none";\s*\}\s*const v = [^;]+;\s*return v;/);
  });
});

describe("match(): every accepted pattern is tested", () => {
  it("a regex below the top level, and in .or()", () => {
    const m = run(`${FIXTURE}
type User = { name: string };
export const inObject = (u: User) => match(u).case({ name: /^a/ }).then("a").else("no");
export const inArray = (u: string[]) => match(u).case([/^a/]).then("a").else("no");
export const inExtractor = (o: Option<string>) => match(o).case(Some(/^a/)).then("a").else("no");
export const inType = (u: string | number) => match(u).case(String(/^a/)).then("a").else("no");
export const alternatives = (u: string) => match(u).case(/^a/).or(/^b/).then("hit").else("no");
export const withLiteral = (u: string) => match(u).case(/^a/).or("zed").then("hit").else("no");
export const notAString = (u: { name: unknown }) => match(u).case({ name: /5/ }).then("5").else("no");
export const global = (u: User) => match(u).case({ name: /a/g }).then("a").else("no");
`);
    expect([m.inObject({ name: "zed" }), m.inObject({ name: "abe" })]).toEqual(["no", "a"]);
    expect([m.inArray(["zed"]), m.inArray(["abe"])]).toEqual(["no", "a"]);
    expect([m.inExtractor("zed"), m.inExtractor("abe"), m.inExtractor(null)]).toEqual([
      "no",
      "a",
      "no",
    ]);
    expect([m.inType("zed"), m.inType("abe"), m.inType(1)]).toEqual(["no", "a", "no"]);
    expect(["a", "b", "zed"].map((s) => m.alternatives(s))).toEqual(["hit", "hit", "no"]);
    expect(["abe", "zed", "q"].map((s) => m.withLiteral(s))).toEqual(["hit", "hit", "no"]);
    expect(m.notAString({ name: 5 })).toBe("no");
    expect([1, 2, 3].map(() => m.global({ name: "a" }))).toEqual(["a", "a", "a"]);
  });

  it("an array pattern reads the elements after a rest from the end", () => {
    const m = run(`${FIXTURE}
export const last = (xs: number[]) => match(xs).case([...init, z]).then([init, z]).else("none");
export const middle = (xs: number[]) =>
  match(xs).case([a, ...mid, y, z]).then([a, mid, y, z]).else("none");
export const literalLast = (xs: number[]) => match(xs).case([..._, 9]).then("nine").else("no");
export const tuple = (xs: [number, number, number]) => match(xs).case([...init, z]).then([init, z]);
export const typed = (xs: [number, boolean, string]) => {
  const s: string = match(xs).case([...init, z]).then(z);
  return s;
};
`);
    expect(m.typed([1, true, "z"])).toBe("z");
    // At its own index, z has the type string. At xs.length - 1 it would have a union.
    const { code } = transformAndRun(`${FIXTURE}
export const f = (xs: [number, boolean, string]): string => match(xs).case([...init, z]).then(z);
`);
    expect(code).toMatch(/const z = \w+\[2\];/);
    expect([m.last([1, 2, 3]), m.last([1]), m.last([])]).toEqual([[[1, 2], 3], [[], 1], "none"]);
    expect([m.middle([1, 2, 3, 4, 5]), m.middle([1, 2, 3]), m.middle([1, 2])]).toEqual([
      [1, [2, 3], 4, 5],
      [1, [], 2, 3],
      "none",
    ]);
    expect([m.literalLast([1, 9]), m.literalLast([9, 1])]).toEqual(["nine", "no"]);
    expect(m.tuple([1, 2, 3])).toEqual([[1, 2], 3]);
  });

  it("an array pattern as the rest continues the array", () => {
    const m = run(`${FIXTURE}
export const two = (xs: number[]) => match(xs).case([a, ...[b, c]]).then([a, b, c]).else("none");
export const more = (xs: number[]) =>
  match(xs).case([a, ...[b, ...rest]]).then([a, b, rest]).else("none");
export const exact = (xs: number[]) => match(xs).case([a, b, ...[]]).then([a, b]).else("none");
export const tuple = (xs: [number, number, number]) => match(xs).case([a, ...[b, c]]).then([a, b, c]);
export const all = (xs: number[]) => match(xs).case([...[...rest]]).then(rest);
`);
    expect(m.tuple([1, 2, 3])).toEqual([1, 2, 3]);
    expect(m.all([1, 2])).toEqual([1, 2]);
    expect([m.two([1, 2, 3]), m.two([1, 2]), m.two([1, 2, 3, 4])]).toEqual([
      [1, 2, 3],
      "none",
      "none",
    ]);
    expect([m.more([1, 2, 3, 4]), m.more([1])]).toEqual([[1, 2, [3, 4]], "none"]);
    expect([m.exact([1, 2]), m.exact([1, 2, 3])]).toEqual([[1, 2], "none"]);
  });

  it("every argument of a hand-written extractor, before anything is bound", () => {
    const m = run(`${FIXTURE}
export const literal = (s: string) =>
  match(s).case(Email("admin", d)).then("admin at " + d).else("other");
export const guarded = (s: string) =>
  match(s).case(Email(u, "x.com")).if(u !== "bob").then(u).else("other");
export const nested = (b: { v: any }) => match(b).case(Box({ a: { c } })).then(c).else("none");
`);
    expect(["admin@x.com", "bob@x.com", "nope"].map((s) => m.literal(s))).toEqual([
      "admin at x.com",
      "other",
      "other",
    ]);
    expect(["amy@x.com", "bob@x.com", "amy@y.com"].map((s) => m.guarded(s))).toEqual([
      "amy",
      "other",
      "other",
    ]);
    expect([{ a: { c: 1 } }, { a: null }, null].map((v) => m.nested({ v }))).toEqual([
      1,
      "none",
      "none",
    ]);
  });

  it("a hand-written extractor below the top level, and in .or()", () => {
    const r = transformAndRun(`${FIXTURE}
type User = { email: string; alt: string };
export const wild = (u: User) => match(u).case({ email: Email(_, _) }).then("email").else("other");
export const bound = (u: User) => match(u).case({ email: Email(_, d) }).then(d).else("other");
export const two = (u: User) =>
  match(u).case({ email: Email(a, "x.com"), alt: Email(b, _) }).then([a, b]).else("other");
export const inBox = (b: { v: any }) => match(b).case(Box(Email(u, _))).then(u).else("other");
export const alternatives = (s: string) =>
  match(s).case(Email(_, _)).or("root").or(Email("a", _)).then("hit").else("other");
`);
    expect(r.errors).toEqual([]);
    const m = r.exports as Record<string, Fn>;
    const u = (email: string, alt = "") => ({ email, alt });
    expect([m.wild(u("a@b")), m.wild(u("nope"))]).toEqual(["email", "other"]);
    expect([m.bound(u("a@b")), m.bound(u("nope"))]).toEqual(["b", "other"]);
    expect([
      m.two(u("a@x.com", "b@c")),
      m.two(u("a@y.com", "b@c")),
      m.two(u("a@x.com", "nope")),
    ]).toEqual([["a", "b"], "other", "other"]);
    expect([m.inBox({ v: "a@b" }), m.inBox({ v: "nope" })]).toEqual(["a", "other"]);
    expect(["a@b", "root", "nope"].map((s) => m.alternatives(s))).toEqual(["hit", "hit", "other"]);
    // `extract` runs once per test, whatever is bound from its result.
    const calls = r.exports.calls as string[];
    calls.length = 0;
    m.bound(u("a@b"));
    expect(calls).toEqual(["a@b"]);
  });

  it("a hand-written extractor that binds nothing, inside another extractor", () => {
    const m = run(`${FIXTURE}
export const wild = (o: Option<string>) => match(o).case(Some(Email(_, _))).then("hit").else("no");
export const literal = (o: Option<string>) => match(o).case(Some(Email("a", _))).then("hit").else("no");
export const last = (e: Either<number, string>) =>
  match(e).case(Right(Email(_, _))).then("email").case(Right(_)).then("text").case(Left(_)).then("n");
export const alternatives = (o: Option<string>) =>
  match(o).case(None).or(Some(Email(_, _))).then("hit").else("no");
`);
    expect(["a@b", "zz", null].map((v) => m.wild(v))).toEqual(["hit", "no", "no"]);
    expect(["a@b", "c@b", null].map((v) => m.literal(v))).toEqual(["hit", "no", "no"]);
    expect(["a@b", "zz", null].map((v) => m.alternatives(v))).toEqual(["hit", "no", "hit"]);
    const right = (right: string) => ({ tag: "right", right });
    expect([right("a@b"), right("q"), { tag: "left", left: 1 }].map((v) => m.last(v))).toEqual([
      "email",
      "text",
      "n",
    ]);
  });

  it("every kind of pattern in every position", () => {
    const right = (right: unknown) => ({ tag: "right", right });
    const kinds: Record<string, { pattern: string; hits: unknown[]; misses: unknown[] }> = {
      literal: { pattern: `"x"`, hits: ["x"], misses: ["y", 1] },
      nullish: { pattern: "null", hits: [null], misses: ["y", 0] },
      constant: { pattern: "K.X", hits: ["kx"], misses: ["ky", 1] },
      regex: { pattern: "/^x/", hits: ["x", "xy"], misses: ["yx", 1] },
      object: { pattern: `{ n: "x" }`, hits: [{ n: "x" }], misses: [{ n: "y" }, {}, "x"] },
      array: { pattern: `["x"]`, hits: [["x"]], misses: [["y"], [], ["x", "x"], "x"] },
      variant: { pattern: `Right("x")`, hits: [right("x")], misses: [right("y"), "x"] },
      custom: { pattern: `Pair("x", _)`, hits: ["x@b"], misses: ["y@b", "x", 1] },
      type: { pattern: "String(_)", hits: ["x"], misses: [1, null] },
    };
    // The value around the part under test, and the case that reads the part.
    const positions: Record<string, { of: (v: unknown) => unknown; case: (p: string) => string }> =
      {
        top: { of: (v) => v, case: (p) => `.case(${p})` },
        nestedObject: { of: (v) => ({ a: { b: v } }), case: (p) => `.case({ a: { b: ${p} } })` },
        arrayElement: { of: (v) => [0, v], case: (p) => `.case([_, ${p}])` },
        afterRest: { of: (v) => [0, 0, v], case: (p) => `.case([..._, ${p}])` },
        insideRest: { of: (v) => [0, v], case: (p) => `.case([_, ...[${p}]])` },
        firstAlternative: { of: (v) => v, case: (p) => `.case(${p}).or("never")` },
        laterAlternative: { of: (v) => v, case: (p) => `.case("never").or(${p})` },
        nestedAlternative: { of: (v) => ({ a: v }), case: (p) => `.case("never").or({ a: ${p} })` },
        withGuard: { of: (v) => v, case: (p) => `.case(${p}).if(on)` },
        withAs: { of: (v) => v, case: (p) => `.case(${p}).as(w)` },
        variantArgument: { of: right, case: (p) => `.case(Right(${p}))` },
        nestedVariant: { of: (v) => right(right(v)), case: (p) => `.case(Right(Right(${p})))` },
        customArgument: { of: (v) => ({ v }), case: (p) => `.case(Box(${p}))` },
        laterArgument: { of: (v) => ({ l: 1, r: v }), case: (p) => `.case(Both(_, ${p}))` },
      };
    const cells = Object.entries(positions).flatMap(([at, position]) =>
      Object.entries(kinds).map(([kind, k]) => ({ name: `${at}_${kind}`, position, k }))
    );
    const m = run(`${FIXTURE}
enum K { X = "kx", Y = "ky" }
declare function Pair(a: string, b: string): string;
/** @impl Destructure<typeof Pair, any, [string, string]> */
const destructurePair = {
  extract: (s: any): [string, string] | undefined => {
    const [a, b] = typeof s === "string" ? s.split("@") : [];
    return a && b ? [a, b] : undefined;
  },
};
declare function Both(l: any, r: any): { l: any; r: any };
/** @impl Destructure<typeof Both, any, [any, any]> */
const destructureBoth = {
  extract: (b: any): [any, any] | undefined => (b && "r" in b ? [b.l, b.r] : undefined),
};
${cells
  .map(
    (c) =>
      `export const ${c.name} = (v: any, on: boolean) => match(v)${c.position.case(c.k.pattern)}.then("yes").else("no");`
  )
  .join("\n")}
`);
    const wrong: string[] = [];
    for (const { name, position, k } of cells) {
      const answers = (vs: unknown[], on = true) => vs.map((v) => m[name](position.of(v), on));
      const check = (label: string, got: unknown[], want: string) => {
        if (got.some((g) => g !== want)) wrong.push(`${name} ${label}: ${got.join()}`);
      };
      check("hits", answers(k.hits), "yes");
      check("misses", answers(k.misses), "no");
      if (name.startsWith("withGuard")) check("guard is false", answers(k.hits, false), "no");
    }
    expect(wrong).toEqual([]);
  });

  it("an extractor that always matches makes the whole .or() match", () => {
    const m = run(`import { match, type Destructure } from "@typesugar/std";
interface P { x: number }
declare function P(x: number): P;
/**
 * @impl Destructure<typeof P, P, number>
 * @destructure always -> x
 */
const destructureP = { extract: (p: P) => p.x };
export const f = (p: P | null, g: boolean) =>
  match(p).case(null).or(P(_)).if(g).then("any").else("no");
`);
    expect([m.f({ x: 1 }, true), m.f(null, true), m.f({ x: 1 }, false)]).toEqual([
      "any",
      "any",
      "no",
    ]);
  });

  it.each([
    ["two rests", `match(xs).case([...a, ...b]).then(1).else(0)`, "one rest"],
    ["an array rest that is a call", `match(xs).case([a, ...Array(b)]).then(a).else(0)`, "rest"],
    ["an object rest that is a pattern", `match(o).case({ a, ...{ b } }).then(a).else(0)`, "rest"],
    ["a literal in .as()", `match(xs).case(_).as([a, 1]).then(a).else(0)`, ".as()"],
    ["an extractor in .as()", `match(xs).case(_).as(Array(a)).then(a).else(0)`, ".as()"],
    ["a regex in .as()", `match(o).case(_).as({ a: /1/ }).then(1).else(0)`, ".as()"],
    ["an unsupported alternative", `match(xs).case(1 + 2).or(null).then(1).else(0)`, "unsupported"],
  ])("reports %s", (_name, expr, message) => {
    const r = transformAndRun(`import { match } from "@typesugar/std";
declare const xs: number[]; declare const o: { a: number; b: number };
export const r = () => ${expr};
`);
    expect(r.errors.join("\n")).toContain(message);
  });
});

describe("match(): coverage of a union without one tag per variant", () => {
  const TYPES = `import { match } from "@typesugar/std";
type Input = { type: "down" | "up"; key: string } | { type: "click"; x: number };
type Shared = { type: "key"; dir: "up" } | { type: "key"; dir: "down" } | { type: "click"; x: number };
`;
  it("accepts arms that cover every member", () => {
    const m = run(`${TYPES}
export const unionTag = (e: Input) =>
  match(e)
    .case({ type: "down", key }).then("d" + key)
    .case({ type: "up", key }).then("u" + key)
    .case({ type: "click", x }).then("c" + x);
export const sharedTag = (e: Shared) =>
  match(e).case({ type: "key" }).then("key").case({ type: "click", x }).then("c" + x);
`);
    expect(m.unionTag({ type: "up", key: "k" })).toBe("uk");
    expect(m.unionTag({ type: "click", x: 1 })).toBe("c1");
    expect(m.sharedTag({ type: "key", dir: "down" })).toBe("key");
  });

  it("accepts them in a match: switch", () => {
    const m = run(`import "@typesugar/std/syntax/match";
type Input = { type: "down" | "up"; key: string } | { type: "click"; x: number };
export const f = (e: Input): string => {
  match: switch (e) {
    case { type: "down", key }: return "d" + key;
    case { type: "up", key }: return "u" + key;
    case { type: "click", x }: return "c" + x;
  }
};
`);
    expect(m.f({ type: "up", key: "k" })).toBe("uk");
  });

  it("still reports a value no arm covers, and a lone object type", () => {
    const missingTag = transformAndRun(`${TYPES}
export const f = (e: Input) =>
  match(e).case({ type: "down", key }).then(key).case({ type: "click", x }).then(x);
`);
    expect(missingTag.errors.join("\n")).toContain("TS9226");
    const lone = transformAndRun(`import { match } from "@typesugar/std";
interface Cfg { version: 1; name: string }
export const f = (c: Cfg | null) => match(c).case({ version: 1, name }).then(name).case(null).then("");
`);
    expect(lone.errors.join("\n")).toContain("TS9226");
  });

  const RULE = `import { match } from "@typesugar/std";
import "@typesugar/std/syntax/match";
type Rule = { kind: "above" | "below"; limit: number } | { kind: "rise" | "fall"; by: number };
`;
  const missingOf = (errors: string[]) =>
    errors.map((e) => /missing (?:variants|a fallback): ([^\n]*)/.exec(e)?.[1] ?? e);

  it("accepts one arm per tag when a variant has several, in all three forms", () => {
    const code = `${RULE}
export const fluent = (r: Rule) => match(r)
  .case({ kind: "above" }).then("a").case({ kind: "below", limit }).then("b" + limit)
  .case({ kind: "rise" }).then("r").case({ kind: "fall" }).then("f");
export const handlers = (r: Rule) => match(r, {
  above: () => "a", below: (x) => "b" + x.limit, rise: () => "r", fall: () => "f",
});
export const labelled = (r: Rule): string => {
  match: switch (r) {
    case { kind: "above" }: return "a";
    case { kind: "below", limit }: return "b" + limit;
    case { kind: "rise" }: return "r";
    case { kind: "fall" }: return "f";
  }
};
export const narrowed = (r: Rule) => "by" in r ? ""
  : match(r).case({ kind: "above" }).then("a").case({ kind: "below" }).then("b");
const assigned: Rule = { kind: "below", limit: 1 };
export const constant = () => match(assigned)
  .case({ kind: "above" }).then("a").case({ kind: "below" }).then("b")
  .case({ kind: "rise" }).then("r").case({ kind: "fall" }).then("f");
`;
    for (const strict of [true, false]) {
      const r = transformAndRun(code, { strict });
      expect(r.errors).toEqual([]);
      const m = r.exports as Record<string, Fn>;
      const rules = [
        { kind: "above", limit: 1 },
        { kind: "below", limit: 1 },
        { kind: "rise", by: 2 },
        { kind: "fall", by: 2 },
      ];
      for (const form of ["fluent", "handlers", "labelled"]) {
        expect(rules.map((rule) => m[form](rule))).toEqual(["a", "b1", "r", "f"]);
      }
      expect(rules.map((rule) => m.narrowed(rule))).toEqual(["a", "b", "", ""]);
      expect(m.constant()).toBe("b");
    }
  });

  it("names the tag with no arm, in all three forms", () => {
    const r = transformAndRun(`${RULE}
export const fluent = (r: Rule | null) => match(r)
  .case({ kind: "above" }).or({ kind: "below" }).then("a").case({ kind: "rise" }).then("r");
export const handlers = (r: Rule) => match(r, { above: () => "a", below: () => "b", rise: () => "r" });
export const guarded = (r: Rule) => match(r)
  .case({ kind: "above" }).then("a").case({ kind: "below", limit }).if(limit > 1).then("b")
  .case({ kind: "rise" }).then("r").case({ kind: "fall", by: 1 }).then("f");
type Opt = { kind: "a" | "b"; note?: string } | { kind: "c"; note: string };
export const optional = (o: Opt) => match(o)
  .case({ kind: "a" }).then("a").case({ kind: "b", note }).then(note).case({ kind: "c", note }).then(note);
type Same = { type: "key"; up: number } | { type: "key"; down: number } | { type: "click" };
export const sharedTag = (e: Same) =>
  match(e).case({ type: "key", up }).then(up).case({ type: "click" }).then(0);
`);
    expect(missingOf(r.errors)).toEqual([
      `"fall", null (discriminant: "kind")`,
      `"fall" (discriminant: "kind")`,
      `"below", "fall" (discriminant: "kind")`,
      `"b" (discriminant: "kind"); the "b" arm matches only when optional field "note" is present`,
      `"key" (discriminant: "type"); the "key" arm matches only when field "up" is present`,
    ]);
    const labelled = transformAndRun(`${RULE}
export const f = (r: Rule): string => {
  match: switch (r) {
    case { kind: "above" }: return "a";
    case { kind: "below" }: return "b";
    case { kind: "rise" }: return "r";
  }
};
`);
    expect(missingOf(labelled.errors)).toEqual([`"fall" (discriminant: "kind")`]);
  });

  it("names only the tags the arms leave out, when arms cover one together", () => {
    const r = transformAndRun(`${RULE}
type W = { k: "a" | "b"; on: boolean } | { k: "c" };
export const all = (w: W) => match(w)
  .case({ k: "a", on: true }).then(1).case({ k: "a", on: false }).then(2).case({ k: "b" }).then(3).case({ k: "c" }).then(4);
export const noC = (w: W) => match(w)
  .case({ k: "a", on: true }).then(1).case({ k: "a", on: false }).then(2).case({ k: "b" }).then(3);
type Same = { type: "key"; up: number } | { type: "key"; down: number } | { type: "click" };
export const noClick = (e: Same) =>
  match(e).case({ type: "key", up }).then(up).case({ type: "key", down }).then(down);
`);
    expect(missingOf(r.errors)).toEqual([
      `"c" (discriminant: "k")`,
      `"click" (discriminant: "type")`,
    ]);
    const all = r.exports.all as Fn;
    expect([true, false].map((on) => all({ k: "a", on }))).toEqual([1, 2]);
    expect([all({ k: "b", on: true }), all({ k: "c" })]).toEqual([3, 4]);
  });

  it("takes the arm of a value that is a function, or whose field was never set", () => {
    const m = run(`${RULE}
type F = ((() => void) & { kind: "a" | "b" }) | { kind: "c" };
export const fn = (v: F) => match(v).case({ kind: "a" }).then("a").case({ kind: "b" }).then("b").case({ kind: "c" }).then("c");
export const fnElse = (v: F | null) => match(v).case({ kind: "a" }).then("a").case({ kind: "b" }).then("b").else("else");
type U = { kind: "a" | "b"; note: string | undefined } | { kind: "c" } | null;
export const unset = (v: U) => match(v)
  .case({ note, kind: "a" }).then("a" + note).case({ kind: "b", note }).then("b" + note)
  .case({ kind: "c" }).then("c").case(null).then("n");
type P = { kind: "a"; note: string | undefined } | { kind: "b"; note: string } | { kind: "c" } | { kind: "d" };
export const last = (v: P) => match(v)
  .case({ kind: "a", note }).then("a" + note).case({ kind: "b", note }).then("b" + note)
  .case({ kind: "c" }).or({ kind: "d" }).then("cd");
type H = { "x-k": "a"; "v-1": number } | { "x-k": "b" };
export const quoted = (h: H) => match(h).case({ "x-k": "a", "v-1": v }).then(v).case({ "x-k": "b" }).then(0);
`);
    const fn = (kind: string) => Object.assign(() => {}, { kind });
    expect(["a", "b"].map((k) => m.fn(fn(k)))).toEqual(["a", "b"]);
    expect([m.fnElse(fn("a")), m.fnElse({ kind: "c" }), m.fnElse(null)]).toEqual([
      "a",
      "else",
      "else",
    ]);
    expect([m.unset({ kind: "a" }), m.unset({ kind: "b", note: "x" })]).toEqual([
      "aundefined",
      "bx",
    ]);
    expect([m.unset({ kind: "c" }), m.unset(null)]).toEqual(["c", "n"]);
    expect([m.last({ kind: "a" }), m.last({ kind: "d" })]).toEqual(["aundefined", "cd"]);
    expect([m.quoted({ "x-k": "a", "v-1": 7 }), m.quoted({ "x-k": "b" })]).toEqual([7, 0]);
  });

  it("takes that arm next to extractor arms, and when other variants are narrowed out", () => {
    const m = run(`${FIXTURE}
type W = { tag: "left"; left: Either<string, number> } | { tag: "right"; right: 1; note: string | undefined };
export const tree = (v: W) => match(v)
  .case({ tag: "right", note, right }).then("r" + right + note)
  .case(Left(Left(s))).then("ll" + s).case(Left(Right(n))).then("lr" + n);
type D = { k: "a" | "b"; note: string | undefined } | { k: "a" | "c"; other: 1 };
export const inSwitch = (v: D) => "other" in v ? "x"
  : match(v).case({ k: "a", note }).then("a" + note).case({ k: "b", note }).then("b" + note);
export const inChain = (v: D | null) => v && "other" in v ? "x"
  : match(v).case({ k: "a", note }).then("a" + note).case({ k: "b", note }).then("b" + note).case(null).then("n");
type L = { k: "a"; note: string | undefined } | { k: "b" } | { k: "c" } | { k: "a"; other: 1 };
export const lastArm = (v: L) => "other" in v ? "x"
  : match(v).case({ k: "a", note }).then("a" + note).case({ k: "b" }).or({ k: "c" }).then("bc");
`);
    expect(m.tree({ tag: "right", right: 1 })).toBe("r1undefined");
    expect(m.tree({ tag: "left", left: { tag: "right", right: 2 } })).toBe("lr2");
    for (const f of ["inSwitch", "inChain", "lastArm"]) {
      expect([m[f]({ k: "a" }), m[f]({ k: "a", other: 1 })]).toEqual(["aundefined", "x"]);
    }
    expect([m.inSwitch({ k: "b", note: "y" }), m.inChain(null), m.lastArm({ k: "c" })]).toEqual([
      "by",
      "n",
      "bc",
    ]);
  });

  it("keeps .else() and _ for a missing element, and binds the rest beside a quoted key", () => {
    const m = run(`import { match } from "@typesugar/std";
type L = { kind: "a" | "b" };
export const orElse = (xs: L[]) => match(xs[0]).case({ kind: "a" }).then("a").case({ kind: "b" }).then("b").else("e");
export const wildcard = (xs: L[]) => match(xs[0]).case({ kind: "a" }).then("a").case({ kind: "b" }).then("b").case(_).then("e");
export const rest = (o: { "x-k": "a"; y: 1 } | { "x-k": "b"; y: 1 }) =>
  match(o).case({ "x-k": "a", ...more }).then(more).case({ "x-k": "b" }).then(null);
`);
    expect([m.orElse([]), m.wildcard([]), m.orElse([{ kind: "b" }])]).toEqual(["e", "e", "b"]);
    expect([m.rest({ "x-k": "a", y: 1 }), m.rest({ "x-k": "b", y: 1 })]).toEqual([{ y: 1 }, null]);
  });

  it("reaches a null arm after extractor arms, and binds a rest at two levels", () => {
    const code = `${FIXTURE}
type E = Either<Either<string, number>, number>;
export const tree = (v: E) => match(v).case(Left(Left(s))).then("ll" + s).case(Left(Right(n))).then("lr" + n)
  .case(Right(n)).then("r" + n).case(null).then("z");
export const rests = (v: { k: "a"; n: { k: 1; x: 2 }; y: 3 } | { k: "b" }) =>
  match(v).case({ k: "a", n: { k: 1, ...inner }, ...outer }).then([inner, outer]).case({ k: "b" }).then("b").else("e");
`;
    for (const strict of [true, false]) {
      const m = transformAndRun(code, { strict }).exports as Record<string, Fn>;
      const left = (left: unknown) => ({ tag: "left", left });
      const right = (right: unknown) => ({ tag: "right", right });
      expect([left(left("s")), left(right(1)), right(2), null].map((v) => m.tree(v))).toEqual([
        "lls",
        "lr1",
        "r2",
        "z",
      ]);
      expect(m.rests({ k: "a", n: { k: 1, x: 2 }, y: 3 })).toEqual([{ x: 2 }, { y: 3 }]);
    }
  });

  it("reaches a null or undefined arm where the type doesn't show one", () => {
    const code = `import { match } from "@typesugar/std";
type P = { k: "a"; n: number } | { k: "b" };
type T = { k: "a" | "c"; n: number } | { k: "b" };
const f = (x: number) => x;
export const plain = (v: P | null) => match(v).case({ k: "a", n }).then(n).case({ k: "b" }).then("b").case(null).then("z");
export const chain = (v: T | null) => match(v).case({ k: "a", n }).if(n > 1).then("big").case({ k: "a" }).or({ k: "c" }).then("ac")
  .case({ k: "b" }).then("b").case(null).then("z");
export const tags = (v: T | null) => match(v).case({ k: "a", n }).then(n).case({ k: "c" }).then("c").case({ k: "b" }).then("b").case(null).then("z");
export const one = (v: { n: number } | null) => match(v).case({ n: 1 }).then("one").case(null).then("z").else("e");
export const elem = (vs: P[]) => match(vs[0]).case({ k: "a", n }).then(n).case({ k: "b" }).then("b").case(undefined).then("z");
export const elemTags = (vs: T[]) => match(vs[0]).case({ k: "a", n }).then(f(n)).case({ k: "c" }).then("c").case({ k: "b" }).then("b").case(undefined).then("z");
export const guardFirst = (vs: P[]) => match(vs[0]).case(undefined).if(vs.length > 0).then("no").case({ k: "a", n }).then(n)
  .case({ k: "b" }).then("b").else("e");
export const words = (vs: ("x" | "y")[]) => match(vs[0]).case("x").then(1).case(undefined).if(vs.length > 0).then("no")
  .case("y").then(2).else("e");
type R = { tag: "l"; left: { tag: "l"; left: 1 } | { tag: "r"; right: 2 } } | { tag: "r"; right: 3 };
export const nested = (v: R) => match(v).case({ tag: "l", left: { tag: "l", left } }).then(left)
  .case({ tag: "l", left: { tag: "r", right } }).then(right).case({ tag: "r", right }).then(right).case(null).then("z").else("e");
type Two = { ok: true; k: "a"; n: number } | { ok: false; k: "b"; m: number };
export const second = (v: Two) => match(v).case({ k: "a", n }).then(n).case({ k: "b", m }).then(m);
`;
    for (const strict of [true, false]) {
      const r = transformAndRun(code, { strict });
      expect(r.errors).toEqual([]);
      const m = r.exports as Record<string, Fn>;
      const [a, b, c] = [{ k: "a", n: 1 }, { k: "b" }, { k: "c", n: 1 }];
      expect([a, b, null].map((v) => m.plain(v))).toEqual([1, "b", "z"]);
      expect([a, b, c, null].map((v) => m.chain(v))).toEqual(["ac", "b", "ac", "z"]);
      expect([a, b, c, null].map((v) => m.tags(v))).toEqual([1, "b", "c", "z"]);
      expect([{ n: 1 }, { n: 2 }, null].map((v) => m.one(v))).toEqual(["one", "e", "z"]);
      expect([[a], [b], []].map((v) => m.elem(v))).toEqual([1, "b", "z"]);
      expect([[a], [b], []].map((v) => m.guardFirst(v))).toEqual([1, "b", "e"]);
      expect([["x"], ["y"], []].map((v) => m.words(v))).toEqual([1, 2, "e"]);
      const inner = { tag: "l", left: { tag: "r", right: 2 } };
      expect([inner, { tag: "r", right: 3 }, null].map((v) => m.nested(v))).toEqual([2, 3, "z"]);
      expect([m.second({ ok: true, k: "a", n: 1 }), m.second({ ok: false, k: "b", m: 2 })]).toEqual(
        [1, 2]
      );
      expect([[a], [b], [c], []].map((v) => m.elemTags(v))).toEqual([1, "b", "c", "z"]);
    }
  });

  it("asks for a fallback where a value may be anything", () => {
    const r = transformAndRun(`${RULE}
export const voidMember = (r: Rule | void) => match(r)
  .case({ kind: "above" }).or({ kind: "below" }).or({ kind: "rise" }).or({ kind: "fall" }).then(1)
  .case(undefined).then(0);
export const generic = <T extends object>(r: (T & { kind: "a" | "b" }) | { kind: "c" }) =>
  match(r).case({ kind: "a" }).then(1).case({ kind: "b" }).then(2).case({ kind: "c" }).then(3);
export const text = (r: (string & { length: 1 | 2 }) | { length: 3; z: 1 }) =>
  match(r).case({ length: 1 }).then(1).case({ length: 2 }).then(2).case({ length: 3 }).then(3);
export const nullTag = (r: Rule | null) => match(r)
  .case({ kind: "above" }).or({ kind: "below" }).or({ kind: "rise" }).or({ kind: "fall" }).then(1)
  .case({ kind: null }).then(0);
`);
    const notEnumerable = "the scrutinee type is not enumerable";
    expect(missingOf(r.errors)).toEqual([
      notEnumerable,
      notEnumerable,
      notEnumerable,
      `null (discriminant: "kind")`,
    ]);
  });
});

// `make(...)` handlers leave a `match(x, handlers)` call to the runtime, which
// evaluates all of them: `made` shows that it did.
describe("match(): patterns next to a call left to the runtime match", () => {
  const MADE = `${FIXTURE}
export const made: string[] = [];
const make = <A, R>(name: string, f: (a: A) => R) => (made.push(name), f);
type Msg = { kind: "user"; email: string; tags: string[] } | { kind: "none" };
`;

  it("tests every part of a pattern inside its handlers", () => {
    const m = run(`${MADE}
export const f = (msg: Msg) => match(msg, {
  user: make("user", (u: Extract<Msg, { kind: "user" }>) =>
    match(u)
      .case({ email: Email("admin", d) }).then("admin@" + d)
      .case({ email: /^x/ }).then("x")
      .case({ tags: [first, ...mid, last] }).then(first + mid.length + last)
      .else("other")),
  none: make("none", () => "none"),
});
`);
    const user = (email: string, ...tags: string[]) => m.f({ kind: "user", email, tags });
    expect(user("admin@b.c")).toBe("admin@b.c");
    expect(m.made).toEqual(["user", "none"]);
    expect(user("x@b.c", "p", "q")).toBe("x");
    expect(user("y@b.c", "p", "q", "r")).toBe("p1r");
    expect(user("y@b.c", "p")).toBe("other");
    expect(m.f({ kind: "none" })).toBe("none");
  });

  it("holds with the call as the scrutinee, a guard and a result", () => {
    const m = run(`${MADE}
type Tag = "a" | "b";
const text = (t: Tag) => match(t, { a: make("a", () => "xa"), b: make("b", () => "yb") });
export const scrutinee = (t: Tag) => match(match(t, { a: make("a", () => ["xa", "1"]), b: make("b", () => ["yb", "2"]) }))
  .case([/^x/, n]).then(n)
  .case(t).then(t.length);
export const inside = (o: { t: Tag; n: number }) => match(o)
  .case({ t: "a", n }).if(match(text("a"), { xa: make("xa", () => n > 1), _: make("_", () => false) }))
    .then(match(o.t, { a: make("a", () => "big" + n), b: make("b", () => "never") }))
  .case(o).then(match(o.t, { a: make("a", () => "a" + o.n), b: make("b", () => "b" + o.n) }));
`);
    expect([m.scrutinee("a"), m.scrutinee("b")]).toEqual(["1", 2]);
    expect(m.made).toEqual(["a", "b", "a", "b"]);
    expect(m.inside({ t: "a", n: 2 })).toBe("big2");
    expect(m.inside({ t: "a", n: 1 })).toBe("a1");
    expect(m.inside({ t: "b", n: 3 })).toBe("b3");
  });
});

describe("match(): a rebuild sees the types as they are now", () => {
  it("reports a variant added in another file, and accepts its removal", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const shape = path.join(here, "__match_rebuild_shape.ts");
    const use = path.join(here, "__match_rebuild_use.ts");
    const variants = (...kinds: string[]) =>
      `export type Shape = ${kinds.map((k) => `{ kind: "${k}" }`).join(" | ")};\n`;
    const files = new Map([
      [shape, variants("a", "b")],
      [
        use,
        `import { match } from "@typesugar/std";
import type { Shape } from "./__match_rebuild_shape.js";
const make = (n: number) => () => n;
export const f = (s: Shape) => match(s).case({ kind: "a" }).then(1).case({ kind: "b" }).then(2);
export const g = (s: Shape) => match(s, { a: () => 1, b: () => 2 });
export const h = (s: Shape) => match(s, { a: make(1), b: make(2) });
`,
      ],
    ]);
    const pipeline = new TransformationPipeline(
      {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        skipLibCheck: true,
        lib: ["lib.es2023.d.ts"],
      },
      [...files.keys()],
      {
        readFile: (f) => files.get(f) ?? ts.sys.readFile(f),
        fileExists: (f) => files.has(f) || ts.sys.fileExists(f),
      }
    );
    const errors = () =>
      pipeline
        .transform(use)
        .diagnostics.filter((d) => d.severity === "error")
        .map((d) => d.message);
    expect(errors()).toEqual([]);
    files.set(shape, variants("a", "b", "c"));
    pipeline.invalidate(shape);
    expect(errors().filter((e) => e.includes('"c"'))).toHaveLength(3);
    files.set(shape, variants("a", "b"));
    pipeline.invalidate(shape);
    expect(errors()).toEqual([]);
  });
});
