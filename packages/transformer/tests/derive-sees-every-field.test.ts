/**
 * A derived instance takes every field of its type into account, or the derive
 * is refused with an error. Each case transforms a module, and if the
 * transform reports no error, runs it: the derive passes by refusing or by
 * giving the right answer.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { TransformationPipeline, transformCode } from "../src/pipeline.js";

// Under the package, so the module's `typesugar` imports resolve.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".typesugar");
let dir: string;
beforeAll(() => {
  fs.mkdirSync(root, { recursive: true });
  dir = fs.mkdtempSync(path.join(root, "derive-fields-"));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const compilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
};

/** "refused" for a derive error, or what the module's `result` is. */
function outcome(name: string, source: string, options: ts.CompilerOptions = {}): unknown {
  const file = path.join(dir, `${name}.ts`);
  const code = `import "typesugar/required";\nimport type { Eq, Ord, Clone, Hash, Json, TypeGuard } from "typesugar";\n${source}\nconsole.log(JSON.stringify(result));\n`;
  fs.writeFileSync(file, code);
  const out = transformCode(code, {
    fileName: file,
    compilerOptions: { ...compilerOptions, ...options },
  });
  const errors = out.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    // Only a derive error is a refusal; a macro that crashed reports TS9999.
    const refused = errors.every((d) => d.code !== undefined && d.code >= 9101 && d.code <= 9199);
    return refused ? "refused" : `failed: ${errors[0].message.slice(0, 300)}`;
  }
  const js = file.replace(/\.ts$/, ".mjs");
  fs.writeFileSync(
    js,
    ts.transpileModule(out.code, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText
  );
  const run = spawnSync(process.execPath, [js], { encoding: "utf-8", timeout: 30_000 });
  return run.status === 0 ? JSON.parse(run.stdout) : `threw: ${run.stderr.slice(0, 300)}`;
}

/** Two of the three members have the same `kind`, and `from` is not in the third. */
const heldTwice = (derives: string) => `
/** @derive(${derives}) */ interface Weight { grams: number }
/** @derive(${derives}) */ interface HeldPaid { kind: "held"; from: "paid"; note: Weight }
/** @derive(${derives}) */ interface HeldPacked { kind: "held"; from: "packed"; parcels: Weight[] }
/** @derive(${derives}) */ interface Open { kind: "open"; id: string }
/** @derive(${derives}) */ type Order = HeldPaid | HeldPacked | Open;
const packed = (grams: number): Order => ({ kind: "held", from: "packed", parcels: [{ grams }] });`;

const cases: Array<[name: string, source: string, right: unknown]> = [
  [
    "eq-private",
    `/** @derive(Eq) */
class Secret { readonly id = 1; #x: number; constructor(x: number) { this.#x = x; } }
const result = Secret.Eq.equals(new Secret(1), new Secret(2));`,
    false,
  ],
  [
    "guard-private",
    `/** @derive(TypeGuard) */
class Secret { #x = 7; id = 1; }
const result = Secret.TypeGuard.is(new Secret());`,
    true,
  ],
  [
    "eq-symbol-key",
    `const tag: unique symbol = Symbol("tag");
/** @derive(Eq) */
interface Tagged { a: number; [tag]: number }
const result = Tagged.Eq.equals({ a: 1, [tag]: 1 }, { a: 1, [tag]: 2 });`,
    false,
  ],
  [
    "eq-index-signature",
    `/** @derive(Eq) */
interface Bag { id: string; [k: string]: string }
const result = Bag.Eq.equals({ id: "1", extra: "b" }, { id: "1", extra: "c" });`,
    false,
  ],
  [
    "json-index-signature",
    `/** @derive(Json) */
interface Bag { id: string; [k: string]: string }
const result = JSON.parse(JSON.stringify(Bag.Json.toJson({ id: "1", extra: "b" })));`,
    { id: "1", extra: "b" },
  ],
  [
    "eq-function-field",
    `import { derived } from "typesugar";
interface F { x: number; cb: () => number }
export const eqF = derived<Eq<F>>();
const result = eqF.equals({ x: 1, cb: () => 1 }, { x: 1, cb: () => 2 });`,
    false,
  ],
  [
    "eq-function-field-in-variant",
    `import { derived } from "typesugar";
type U = { kind: "a"; cb: () => number } | { kind: "b" };
export const eqU = derived<Eq<U>>();
const result = eqU.equals({ kind: "a", cb: () => 1 }, { kind: "a", cb: () => 2 });`,
    false,
  ],
  [
    "eq-shared-literal",
    `/** @derive(Eq) */
type U = { version: "v1"; kind: "a"; x: number } | { version: "v1"; kind: "b"; y: number };
const result = U.Eq.equals({ version: "v1", kind: "b", y: 1 }, { version: "v1", kind: "b", y: 2 });`,
    false,
  ],
  [
    "ord-shared-literal",
    `/** @derive(Eq, Ord) */
type U = { version: "v1"; kind: "a"; x: number } | { version: "v1"; kind: "b"; y: number };
const result = U.Ord.compare({ version: "v1", kind: "b", y: 1 }, { version: "v1", kind: "b", y: 2 }) < 0;`,
    true,
  ],
  [
    "clone-shared-literal",
    `/** @derive(Clone) */
type U = { version: "v1"; kind: "a"; x: number[] } | { version: "v1"; kind: "b"; y: number[] };
const result = U.Clone.clone({ version: "v1", kind: "b", y: [1] });`,
    { version: "v1", kind: "b", y: [1] },
  ],
  [
    "clone-getter",
    `/** @derive(Clone) */
class G { constructor(public n: number) {} get items() { return [this.n]; } }
const result = G.Clone.clone(new G(3)).items;`,
    [3],
  ],
  [
    "eq-tag-shared-by-two-members",
    `${heldTwice("Eq")}
const result = [Order.Eq.equals(packed(1), packed(1)), Order.Eq.equals(packed(1), packed(2))];`,
    [true, false],
  ],
  [
    "clone-tag-shared-by-two-members",
    `${heldTwice("Clone")}
const from = packed(1);
const to = Order.Clone.clone(from);
const result = [to, (to as HeldPacked).parcels[0] === (from as HeldPacked).parcels[0]];`,
    [{ kind: "held", from: "packed", parcels: [{ grams: 1 }] }, false],
  ],
  [
    "derived-eq-tag-shared-by-two-members",
    `import { derived } from "typesugar";
${heldTwice("Eq")}
type Either = HeldPaid | HeldPacked | Open;
export const eqEither = derived<Eq<Either>>();
const result = [eqEither.equals(packed(1), packed(1)), eqEither.equals(packed(1), packed(2))];`,
    [true, false],
  ],
];

/** The errors of a module that must not build. */
function errorsOf(source: string): string[] {
  const file = path.join(dir, "errors.ts");
  const code = `import "typesugar/required";\nimport { derived } from "typesugar";\nimport type { Eq, Ord, Hash, Json, Clone } from "typesugar";\n${source}\n`;
  const out = transformCode(code, { fileName: file, compilerOptions });
  return out.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `TS${d.code} ${d.message}`);
}

describe("a derive sees every field, or refuses", () => {
  for (const [name, source, right] of cases) {
    it(name, () => {
      expect(["refused", right]).toContainEqual(outcome(name, source));
    });
  }

  it("a union may name its discriminant anything", () => {
    expect(
      outcome(
        "status-discriminant",
        `/** @derive(Eq, Clone) */
type S = { status: "on"; at: number[] } | { status: "off" };
const on = (n: number): S => ({ status: "on", at: [n] });
const from = on(1);
const to = S.Clone.clone(from);
const result = [
  S.Eq.equals(on(1), on(1)),
  S.Eq.equals(on(1), on(2)),
  S.Eq.equals(on(1), { status: "off" }),
  S.Eq.equals(from, to),
  (to as { at: number[] }).at === (from as { at: number[] }).at,
];`
      )
    ).toEqual([true, false, false, true, false]);
  });

  it("members that share a tag may list their fields in another order, or derive on their own", () => {
    expect(
      outcome(
        "shared-order",
        `interface A { kind: "held"; a: number[]; b: string; by: "x" }
interface B { by: "y"; kind: "held"; b: string; a: number[] }
/** @derive(Eq) */ interface C { kind: "sent"; from: "x"; n: number }
/** @derive(Eq) */ interface D { kind: "sent"; from: "y"; n: number }
/** @derive(Eq, Clone) */ type U = A | B | C | D;
const b = (n: number): U => ({ by: "y", kind: "held", b: "", a: [n] });
const d = (n: number, from: "x" | "y" = "y"): U => ({ kind: "sent", from, n });
const from = b(1);
const copy = U.Clone.clone(from);
const result = [
  U.Eq.equals(b(1), b(1)), U.Eq.equals(b(1), b(2)), U.Eq.equals(d(1), d(1)), U.Eq.equals(d(1), d(2)),
  U.Eq.equals(d(1), d(1, "x")), copy, (copy as B).a === (from as B).a,
];`
      )
    ).toEqual([true, false, true, false, false, { by: "y", kind: "held", b: "", a: [1] }, false]);
  });

  it("members that share a tag are compared through one companion, and never past an instance", () => {
    fs.writeFileSync(
      path.join(dir, "held.ts"),
      `import type { Eq } from "typesugar";
const secret: unique symbol = Symbol("secret");
interface Money { amount: number; note: string }
/** @impl Eq<Money> */
export const eqMoney: Eq<Money> = { equals: (a, b) => a.amount === b.amount, notEquals: (a, b) => a.amount !== b.amount };
/** @derive(Eq) */ export interface Paid { kind: "held"; from: "paid"; m: Money; [secret]: number }
/** @derive(Eq) */ export interface Packed { [secret]: number; kind: "held"; from: "packed"; m: Money }
export const held = <F extends string>(from: F, amount: number, note: string, s: number) =>
  ({ kind: "held", from, m: { amount, note }, [secret]: s }) as const;
`
    );
    const built = transformCode(fs.readFileSync(path.join(dir, "held.ts"), "utf-8"), {
      fileName: path.join(dir, "held.ts"),
      compilerOptions,
    });
    fs.writeFileSync(
      path.join(dir, "held.js"),
      ts.transpileModule(built.code, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText
    );
    expect(
      outcome(
        "shared-companions",
        `import { Paid, Packed, held } from "./held.js";
/** @derive(Eq) */ type U = Paid | Packed | { kind: "open" };
/** @derive(Eq) */ interface One { kind: "a"; from: "x"; n: number }
interface Two { kind: "a"; from: "y"; n: number }
/** @derive(Eq) */ type V = Two | One | { kind: "open" };
const v = (from: "x" | "y", n: number): V => ({ kind: "a", from, n });
const result = [
  U.Eq.equals(held("packed", 1, "", 1), held("packed", 1, "other", 1)),
  U.Eq.equals(held("packed", 1, "", 1), held("packed", 1, "", 2)),
  U.Eq.equals(held("packed", 1, "", 1), held("paid", 1, "", 1)),
  V.Eq.equals(v("y", 1), v("y", 1)), V.Eq.equals(v("y", 1), v("y", 2)), V.Eq.equals(v("y", 1), v("x", 1)),
];`
      )
    ).toEqual([true, false, false, true, false, false]);
    expect(
      errorsOf(`interface One { kind: "a"; from: "x"; s: string }
/** @derive(Eq) */ interface Two { kind: "a"; from: "y"; s: string }
/** @impl Eq<One> */
export const eqOne: Eq<One> = { equals: () => true, notEquals: () => false };
/** @derive(Eq) */ type U = One | Two | { kind: "open" };`)[0]
    ).toContain('`kind` is "a" in both One and Two');
  });

  it("Clone copies a union's member through the instance written for it", () => {
    expect(
      outcome(
        "clone-member-instance",
        `class Box { readonly kind = "box"; #n: number; constructor(n: number) { this.#n = n; } get n() { return this.#n; } }
/** @impl Clone<Box> */
export const cloneBox: Clone<Box> = { clone: (b) => new Box(b.n) };
/** @derive(Clone) */ type U = Box | { kind: "list"; xs: number[] };
const box = new Box(3);
const copy = U.Clone.clone(box) as Box;
const result = [copy.n, copy === box];`
      )
    ).toEqual([3, false]);
  });

  it("an instance declared for another type never drops part of a union's member", () => {
    const [clone, , eq] = outcome(
      "another-types-instance",
      `import { derived } from "typesugar";
interface Draft { kind: "doc"; title: string }
interface Doc { kind: "doc"; title: string; tags?: string[] }
/** @impl Clone<Draft> */
export const cloneDraft: Clone<Draft> = { clone: (d) => ({ kind: "doc", title: d.title }) };
/** @impl Eq<Draft> */
export const eqDraft: Eq<Draft> = { equals: (a, b) => a.title === b.title, notEquals: (a, b) => a.title !== b.title };
/** @derive(Clone) */ type Item = Doc | { kind: "link" };
interface Note { kind: "note"; n: number }
interface Memo { kind: "note"; n: number; by?: string }
/** @derive(Eq) */ interface Plain { kind: "note"; n: number }
/** @derive(Eq) */ type Entry = Memo | { kind: "link" };
const memo = (by: string): Memo => ({ kind: "note", n: 1, by });
type Both = Note | Memo;
const cloneBoth = derived<Clone<Both>>();
const result = [
  Item.Clone.clone({ kind: "doc", title: "t", tags: ["x"] }),
  cloneBoth.clone(memo("me")),
  Entry.Eq.equals(memo("me"), memo("you")),
];`
    ) as unknown[];
    expect([clone, eq]).toEqual([{ kind: "doc", title: "t", tags: ["x"] }, false]);
    expect(
      outcome(
        "same-shaped-class",
        `class A { readonly kind = "a"; constructor(public n: number) {} }
class Other { readonly kind = "a"; constructor(public n: number) {} }
/** @impl Clone<Other> */
export const cloneOther: Clone<Other> = { clone: (o) => new Other(o.n) };
/** @derive(Clone) */ type U = A | { kind: "b" };
const result = U.Clone.clone(new A(1)) instanceof A;`
      )
    ).toBe(true);
    expect(
      outcome(
        "the-unions-own",
        `import { derived } from "typesugar";
interface A { kind: "a"; n: number }
interface B { kind: "a"; n: number }
type U = A | B;
const hashU = derived<Hash<U>>();
const cloneU: Clone<U> = derived();
const result = [hashU.hash({ kind: "a", n: 1 }) === hashU.hash({ kind: "a", n: 1 }), cloneU.clone({ kind: "a", n: 1 })];`
      )
    ).toEqual([true, { kind: "a", n: 1 }]);
    expect(
      errorsOf(`/** @derive(Eq) */ interface A { kind: "a"; n: number }
interface B { kind: "a"; n: number; note?: string }
/** @derive(Eq) */ type U = A | B | { kind: "b" };`)[0]
    ).toContain('`kind` is "a" in both A and B, and only B has `note`');
    expect(
      errorsOf(`/** @derive(Eq) */ type A = { kind: "a"; n: number };
type B = { kind: "a"; n: number; [k: string]: string | number };
/** @derive(Eq) */ type U = B | { kind: "b" };`)[0]
    ).toContain("index signature");
    // The same for a field inside a field.
    expect(
      errorsOf(`type A = { kind: "a"; at: { n: number }[] };
/** @impl Eq<A> */
export const eqA: Eq<A> = { equals: (a, b) => a.at[0].n === b.at[0].n, notEquals: (a, b) => a.at[0].n !== b.at[0].n };
type B = { kind: "a"; at: { n: number; note?: string }[] };
/** @derive(Eq) */ type U = B | { kind: "b" };`)
    ).not.toEqual([]);
    expect(
      outcome(
        "another-instantiations-instance",
        `interface Box<T> { kind: "box"; v: T }
/** @impl Clone<Box<{ n: number }>> */
export const cloneBox: Clone<Box<{ n: number }>> = { clone: (b) => ({ kind: "box", v: { n: b.v.n } }) };
/** @derive(Clone) */ type U = Box<{ n: number; note?: string }> | { kind: "b" };
interface Short { kind: "s"; n: number }
/** @impl Ord<Short> */
export const ordShort: Ord<Short> = {
  compare: (a, b) => (a.n < b.n ? -1 : a.n > b.n ? 1 : 0),
  equals: (a, b) => a.n === b.n, notEquals: (a, b) => a.n !== b.n,
  lessThan: (a, b) => a.n < b.n, lessThanOrEqual: (a, b) => a.n <= b.n,
  greaterThan: (a, b) => a.n > b.n, greaterThanOrEqual: (a, b) => a.n >= b.n,
};
interface Long { kind: "s"; n: number; note?: string }
/** @derive(Eq, Ord) */ type V = Long | { kind: "b" };
const result = [
  U.Clone.clone({ kind: "box", v: { n: 1, note: "x" } }),
  V.Ord.compare({ kind: "s", n: 1, note: "a" }, { kind: "s", n: 1, note: "b" }),
];`
      )
    ).toEqual([{ kind: "box", v: { n: 1, note: "x" } }, -1]);
  });

  it("an instance for another type must read what a member's collections hold", () => {
    const eq = (T: string, same: string) =>
      `Eq<${T}> = { equals: (a, b) => ${same}, notEquals: (a, b) => !(${same}) };`;
    const types = `interface Short { n: number }
interface Long { n: number; note?: string }
interface A { kind: "a"; v: V1 }
interface B { kind: "a"; v: V1; w?: number }
interface X { kind: "a"; v: V2 }\n`;
    const longs = (all: string) => `const v = (note: string): X => ({ kind: "a", v: ${all} });
/** @derive(Eq) */ type U = X | { kind: "b" };
const result = [U.Eq.equals(v("a"), v("a")), U.Eq.equals(v("a"), v("b"))];`;
    const notes = (all: string) => `${all}(a) === ${all}(b)`;
    for (const [name, short, long, value, list] of [
      [
        "Map",
        "Map<string, Short>",
        "Map<string, Long>",
        `new Map([["k", { n: 1, note }]])`,
        "[...m.values()]",
      ],
      ["Set", "Set<Short>", "Set<Long>", `new Set([{ n: 1, note }])`, "[...m]"],
    ]) {
      expect(
        outcome(
          `collection-${name}`,
          `${types.replaceAll("V1", short).replaceAll("V2", long)}
/** @impl Eq<A> */ export const eqA: ${eq("A", "a.v.size === b.v.size")}
const text = (m: ${long}) => JSON.stringify(${list});
/** @impl Eq<${long}> */ export const eqLongs: ${eq(long, notes("text"))}
${longs(value)}`
        )
      ).toEqual([true, false]);
    }
    // The code for one tag says nothing about the values with another.
    expect(
      outcome(
        "other-tag",
        `interface Short { n: number }
interface Long { n: number; note?: string }
interface A { kind: "h"; f: { kind: "a"; v: Short } | { kind: "b"; v: Long } }
interface X { kind: "h"; f: { kind: "a"; v: Long } | { kind: "b"; v: Long } }
/** @impl Eq<A> */ export const eqA: ${eq("A", "a.f.kind === b.f.kind && a.f.v.n === b.f.v.n")}
const x = (note: string): X => ({ kind: "h", f: { kind: "a", v: { n: 1, note } } });
/** @derive(Eq) */ type U = X | { kind: "o" };
const result = U.Eq.equals(x("a"), x("b"));`
      )
    ).not.toBe(true);
    // Of a union, some member must read it all, and a member that doesn't says nothing for the next.
    expect(
      outcome(
        "either-of-two",
        `${types.replaceAll("V1", "Short").replaceAll("V2", "Long")}type H = A | B;
/** @impl Eq<H> */ export const eqH: ${eq("H", "a.v.n === b.v.n")}
/** @impl Eq<Long> */ export const eqLong: ${eq("Long", "a.n === b.n && a.note === b.note")}
${longs("{ n: 1, note }")}`
      )
    ).toEqual([true, false]);
  });

  it("an instance for another type serves a member whose type contains ever larger ones", () => {
    const trees = [
      ...["Tree<T[]>", "Tree<Tree<T>>", "Tree<[T]>"].map(
        (t) => `interface Tree<T> { v: T; a?: ${t} }`
      ),
      `type Tree<T> = { v: T } & { a?: Tree<T[]> };`,
      `interface Tree<T> { v: T; a?: Tree<{ a: T }>; b?: Tree<{ b: T }>; c?: Tree<{ c: T }> }`,
    ];
    for (const [i, tree] of trees.entries()) {
      expect(
        outcome(
          `ever-larger-${i}`,
          `interface P { n: number }
interface Q { n: number }
${tree}
${tree.replaceAll("Tree", "Other")}
interface A { kind: "a"; t: Tree<P> }
/** @impl Eq<A> */
export const eqA: Eq<A> = { equals: (a, b) => a.t.v.n === b.t.v.n, notEquals: (a, b) => a.t.v.n !== b.t.v.n };
interface X { kind: "a"; t: Other<Q> }
/** @derive(Eq) */ type U = X | { kind: "b" };
const x = (n: number): U => ({ kind: "a", t: { v: { n } } });
const result = [U.Eq.equals(x(1), x(1)), U.Eq.equals(x(1), x(2))];`
        )
      ).toEqual([true, false]);
    }
    // Types that are only nested deep have an end, which counts.
    const names = Array.from({ length: 12 }, (_, i) => `T${i}`);
    const nested = [
      ...["Box<", "Readonly<{ v: ", "Box<{ v: ", "Box<[", "{ v: "].map((open) => {
        const close = [...open].reverse().map((c) => ({ "<": ">", "{": "}", "[": "]" })[c] ?? "");
        return (end: string) => [open.repeat(12) + end + close.join("").repeat(12), ""];
      }),
      (end: string, copy: string) => [
        `Box<${copy}0>`,
        names
          .map((_, i) => `interface ${copy}${i} { v: ${i < 11 ? `Box<${copy}${i + 1}>` : end} }`)
          .join("\n"),
      ],
    ];
    for (const type of nested) {
      const [short, shorts] = type("{ n: number }", "S");
      const [long, longs] = type("{ n: number; note?: string }", "L");
      expect(
        errorsOf(`interface Box<T> { v: T }
${shorts}
${longs}
interface A { kind: "a"; t: ${short} }
/** @impl Eq<A> */
export const eqA: Eq<A> = { equals: (a, b) => a === b, notEquals: (a, b) => a !== b };
interface X { kind: "a"; t: ${long} }
/** @derive(Eq) */ type U = X | { kind: "b" };`)[0],
        long
      ).toMatch(/^TS9106/);
    }
  });

  it("an instance for another type must read every field of a schema that refers to itself", () => {
    const cycle = (copy: string, declare: (name: string, fields: string) => string, last: string) =>
      Array.from({ length: 6 }, (_, i) =>
        declare(`${copy}${i}`, `{ id: number; n?: ${copy}${(i + 1) % 6}[]${i === 5 ? last : ""} }`)
      ).join("\n");
    for (const declare of [
      (name: string, fields: string) => `type ${name} = ${fields};`,
      (name: string, fields: string) => `type ${name} = ${fields} | null;`,
      (name: string, fields: string) => `interface ${name} ${fields}`,
    ]) {
      expect(
        errorsOf(`${cycle("S", declare, "")}
${cycle("L", declare, "; note?: string")}
interface A { kind: "a"; t: S0 }
/** @impl Eq<A> */
export const eqA: Eq<A> = { equals: (a, b) => a === b, notEquals: (a, b) => a !== b };
interface X { kind: "a"; t: L0 }
/** @derive(Eq) */ type U = X | { kind: "b" };`)[0],
        declare("L", "{}")
      ).toMatch(/^TS9106/);
    }
  });

  it("an instance for another type serves a member with a large schema", () => {
    const size = 60;
    const schema = (copy: string) =>
      Array.from(
        { length: size },
        (_, i) =>
          `interface ${copy}${i} { n: number; a?: ${copy}${(i + 1) % size}[]; b?: ${copy}${(i * 7 + 3) % size} }`
      ).join("\n");
    expect(
      outcome(
        "large-schema",
        `${schema("P")}
${schema("Q")}
interface A { kind: "a"; t: P0 }
/** @impl Eq<A> */
export const eqA: Eq<A> = { equals: (a, b) => a.t.n === b.t.n, notEquals: (a, b) => a.t.n !== b.t.n };
interface X { kind: "a"; t: Q0 }
/** @derive(Eq) */ type U = X | { kind: "b" };
const result = [U.Eq.equals({ kind: "a", t: { n: 1 } }, { kind: "a", t: { n: 1 } }), U.Eq.equals({ kind: "a", t: { n: 1 } }, { kind: "a", t: { n: 2 } })];`
      )
    ).toEqual([true, false]);
  });

  it("an instance for another type that reads all of a union's member still serves it", () => {
    expect(
      outcome(
        "covering-instances",
        `interface P { kind: "held"; s: string }
interface Q { kind: "held"; s: string; note?: string }
type Held = P | Q;
const same = (a: Held, b: Held) => a.s.toLowerCase() === b.s.toLowerCase();
/** @impl Eq<Held> */
export const eqHeld: Eq<Held> = { equals: same, notEquals: (a, b) => !same(a, b) };
/** @derive(Eq) */ type U = Held | { kind: "open" };
interface Plain { kind: "p"; s: string }
/** @impl Eq<Plain> */
export const eqPlain: Eq<Plain> = { equals: (a, b) => a.s[0] === b.s[0], notEquals: (a, b) => a.s[0] !== b.s[0] };
interface Rich { kind: "p"; s: string; toLabel?(): string }
/** @derive(Eq) */ type V = Rich | { kind: "open" };
const result = [
  U.Eq.equals({ kind: "held", s: "A" }, { kind: "held", s: "a" }),
  V.Eq.equals({ kind: "p", s: "ab" }, { kind: "p", s: "ac" }),
];`
      )
    ).toEqual([true, true]);
  });

  it("members that share a tag may have derived instances from any file", () => {
    const from = (tag: string, more = "") =>
      `import type { Eq } from "typesugar";
${more}/** @derive(Eq) */ export interface ${tag} { kind: "held"; from: "${tag}"; xs: number[] }`;
    const union = (b: string) => {
      fs.writeFileSync(path.join(dir, "paid.ts"), from("Paid"));
      fs.writeFileSync(path.join(dir, "packed.ts"), b);
      return errorsOf(`import { Paid } from "./paid.js";
import { Packed } from "./packed.js";
/** @derive(Eq) */ type U = Paid | Packed | { kind: "open" };`);
    };
    expect(union(from("Packed"))).toEqual([]);
    const own = `/** @impl Eq<number[]> */
export const byLength: Eq<number[]> = { equals: (a, b) => a.length === b.length, notEquals: (a, b) => a.length !== b.length };
`;
    expect(union(from("Packed", own))[0]).toContain('`kind` is "held" in both Paid and Packed');
    expect(
      outcome(
        "alike-fields",
        `interface Pt { x: number }
/** @impl Eq<Pt> */
export const eqPt: Eq<Pt> = { equals: (a, b) => a.x === b.x, notEquals: (a, b) => a.x !== b.x };
/** @derive(Eq) */ interface P { kind: "held"; from: "p"; at: { x: number }; t: ["a", number] }
/** @derive(Eq) */ interface Q { kind: "held"; from: "q"; at: { x: number }; t: ["b", number] }
/** @derive(Eq) */ type U = P | Q | { kind: "open" };
const q = (x: number, n: number): U => ({ kind: "held", from: "q", at: { x }, t: ["b", n] });
const result = [U.Eq.equals(q(1, 1), q(1, 1)), U.Eq.equals(q(1, 1), q(2, 1)), U.Eq.equals(q(1, 1), q(1, 2))];`
      )
    ).toEqual([true, false, false]);
    expect(
      outcome(
        "derived-consts",
        `import { derived } from "typesugar";
interface Paid { kind: "held"; from: "paid"; xs: "a"[] }
interface Packed { kind: "held"; from: "packed"; xs: "a"[] }
export const eqPaid = derived<Eq<Paid>>();
export const eqPacked: Eq<Packed> = derived();
/** @derive(Eq) */ type U = Paid | Packed | { kind: "open" };
const u = (from: "paid" | "packed", ...xs: "a"[]): U => ({ kind: "held", from, xs }) as U;
const result = [U.Eq.equals(u("packed", "a"), u("packed", "a")), U.Eq.equals(u("packed", "a"), u("packed"))];`
      )
    ).toEqual([true, false]);
  });

  /** The derive errors of `files`, written to a directory of their own and expanded in the order given. */
  const errorsIn = (name: string, files: Record<string, string>, order = Object.keys(files)) => {
    const at = (f: string) => path.join(dir, name, f);
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    for (const [f, text] of Object.entries(files)) {
      fs.writeFileSync(at(f), `import type { Clone, Eq } from "typesugar";\n${text}\n`);
    }
    const names = Object.keys(files).map(at);
    const pipeline = new TransformationPipeline(compilerOptions, names, { cacheDir: false });
    return order.flatMap((f) =>
      pipeline
        .transform(at(f))
        .diagnostics.filter((d) => d.code !== undefined && d.code >= 9100 && d.code <= 9199)
        .map((d) => `${f} ${d.message}`)
    );
  };

  it("members that share a tag are accepted in any order of the files", () => {
    const files = {
      "a.ts": `/** @derive(Eq) */ export interface M { n: number }
/** @derive(Eq) */ export interface P { kind: "held"; from: "p"; m: M; next: P[] }`,
      "main.ts": `import { M, P } from "./a.js";
/** @derive(Eq) */ interface Q { kind: "held"; from: "q"; m: M; next: Q[] }
/** @derive(Eq) */ export type U = P | Q | { kind: "open" };`,
    };
    expect(errorsIn("first", files, ["a.ts", "main.ts"])).toEqual([]);
    expect(errorsIn("second", files, ["main.ts", "a.ts"])).toEqual([]);
  });

  it("a type's own derive wins over the instance of a type of the same shape", () => {
    const files = {
      "team.ts": `/** @derive(Eq) */ export interface Team { id: number }`,
      "a.ts": `import { Team } from "./team.js";
/** @derive(Eq) */ export interface User { id: number }
/** @derive(Eq) */ export interface P { kind: "held"; from: "p"; by: User }
/** @derive(Eq) */ export interface Group { team: Team }`,
      "main.ts": `import { P, User } from "./a.js";
/** @derive(Eq) */ interface Q { kind: "held"; from: "q"; by: User }
/** @derive(Eq) */ export type U = P | Q | { kind: "open" };`,
    };
    expect(errorsIn("own-first", files, ["team.ts", "a.ts", "main.ts"])).toEqual([]);
    expect(errorsIn("own-later", files, ["main.ts", "a.ts", "team.ts"])).toEqual([]);
    expect(
      outcome(
        "own-below",
        `/** @derive(Eq) */ interface Team { id: number }
/** @derive(Eq) */ interface Group { by: User; team: Team }
/** @derive(Eq) */ interface User { id: number; name?: string }
const by = (name: string): Group => ({ by: { id: 1, name }, team: { id: 1 } });
const result = [Group.Eq.equals(by("a"), by("a")), Group.Eq.equals(by("a"), by("b"))];`
      )
    ).toEqual([true, false]);
    expect(
      outcome(
        "own-default-export",
        `/** @derive(Eq) */ interface Team { id: number }
/** @derive(Eq) */ interface Group { by: User }
/** @derive(Eq) */ export default interface User { id: number; name?: string }
const by = (name: string): Group => ({ by: { id: 1, name } });
const result = [Group.Eq.equals(by("a"), by("a")), Group.Eq.equals(by("a"), by("b"))];`
      )
    ).toEqual([true, false]);
  });

  it("a type's own derive isn't that of another type with the same name", () => {
    const files: Record<string, string> = {
      "id.ts": `/** @derive(Eq) */ export interface User { id: number }`,
      "base.ts": `import type { User } from "./id.js";
export interface Base { by: User }`,
      "zip.ts": `/** @derive(Eq) */ export interface User { zip: string }`,
      "main.ts": `import type { Base } from "./base.js";
import { User } from "./zip.js";
/** @derive(Eq) */ interface Team { id: number }
/** @derive(Eq) */ interface Group extends Base { t?: number }
const user = { zip: "1" };
console.log(User.Eq.equals(user, user), Group.Eq.equals({ by: { id: 1 } }, { by: { id: 2 } }));`,
    };
    expect(errorsIn("same-name", files)).toEqual([]);
    const at = (f: string) => path.join(dir, "same-name", f);
    const pipeline = new TransformationPipeline(compilerOptions, Object.keys(files).map(at), {
      cacheDir: false,
    });
    for (const f of Object.keys(files)) {
      const { outputText } = ts.transpileModule(pipeline.transform(at(f)).code, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      fs.writeFileSync(at(f).replace(/\.ts$/, ".js"), outputText);
    }
    const run = spawnSync(process.execPath, [at("main.js")], { encoding: "utf-8" });
    expect(run.stdout.trim() || run.stderr).toBe("true false");
  });

  it("a field type is compared again for other files, which have other instances", () => {
    const by = (part: string) =>
      `/** @impl Eq<Date> */
const eqDate: Eq<Date> = { equals: (a, b) => a.${part}() === b.${part}(), notEquals: (a, b) => a.${part}() !== b.${part}() };`;
    const member = (T: string) => `import { eqDate } from "./date.js";
import { ${T}M } from "./${T}m.js";
void eqDate;
/** @derive(Eq) */ export interface ${T} { kind: "held"; from: "${T}"; at: Date; m: ${T}M }`;
    const files = {
      "date.ts": by("getTime").replace("const", "export const"),
      "Pm.ts": `${by("getTime")}\n/** @derive(Eq) */ export interface PM { at: Date }`,
      "Qm.ts": `${by("getFullYear")}\n/** @derive(Eq) */ export interface QM { at: Date }`,
      "P.ts": member("P"),
      "Q.ts": member("Q"),
      "main.ts": `import { P } from "./P.js";
import { Q } from "./Q.js";
/** @derive(Eq) */ export type U = P | Q | { kind: "open" };`,
    };
    const errors = errorsIn("other-files", files);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("which differ in their fields or their instances");
  });

  it("a declaration file can't use an instance that is written by hand in the project", () => {
    const files = (instance: string) => ({
      "q.d.ts": `/** @derive(Eq) */ export interface Q { kind: "held"; from: "q"; at: Date }
export declare namespace Q { /** @impl Eq<Q> */ const Eq: import("typesugar").Eq<Q>; }`,
      "main.ts": `import { Q } from "./q.js";
${instance}
/** @derive(Eq) */ interface P { kind: "held"; from: "p"; at: Date }
/** @derive(Eq) */ export type U = P | Q | { kind: "open" };`,
    });
    const byYear = `/** @impl Eq<Date> */
const byYear: Eq<Date> = { equals: (a, b) => a.getFullYear() === b.getFullYear(), notEquals: (a, b) => a.getFullYear() !== b.getFullYear() };`;
    expect(errorsIn("hidden-by-hand", files(byYear), ["main.ts"])[0]).toContain(
      "which differ in their fields or their instances"
    );
    expect(errorsIn("hidden-std", files(`import "@typesugar/std";`), ["main.ts"])).toEqual([]);
  });

  it("members from declaration files, which hide the instances they use, are taken by their types", () => {
    const declared = (T: string, field: string) => `import type { Json } from "./json.js";
/** @derive(Eq) */ export interface ${T} { kind: "held"; from: "${T}"; v: ${field} }
export declare namespace ${T} { /** @impl Eq<${T}> */ const Eq: import("typesugar").Eq<${T}>; }`;
    const files = (p: string, q: string) => ({
      "json.d.ts": `export type Json = string | Json[];`,
      "p.d.ts": declared("P", p),
      "q.d.ts": declared("Q", q),
      "main.ts": `import { P } from "./p.js";
import { Q } from "./q.js";
/** @derive(Eq) */ export type U = P | Q | { kind: "open" };`,
    });
    expect(errorsIn("dts-date", files("Date", "Date"), ["main.ts"])).toEqual([]);
    expect(errorsIn("dts-json", files("Json", "Json"), ["main.ts"])).toEqual([]);
    expect(errorsIn("dts-differ", files("Date", "Json"), ["main.ts"])[0]).toContain(
      '`kind` is "held" in both P and Q, which differ in their fields or their instances'
    );
  });

  it("an instance derived for a union serves a larger one", () => {
    const files = {
      "held.ts": `export interface Money { n: number }
/** @impl Eq<Money> */
const eqMoney: Eq<Money> = { equals: (a, b) => a.n === b.n, notEquals: (a, b) => a.n !== b.n };
export interface P { kind: "held"; m: Money }
export interface Q { kind: "held"; m: Money }
/** @derive(Eq) */ export type Held = P | Q;`,
      "main.ts": `import { Held } from "./held.js";
/** @derive(Eq) */ export type U = Held | { kind: "open" };`,
    };
    expect(errorsIn("inner-union", files)).toEqual([]);
  });

  it("looking for a member's instances in its own file reports nothing there", () => {
    fs.writeFileSync(
      path.join(dir, "bad-tag.ts"),
      `import type { Eq } from "typesugar";
/** @impl Nope<{ z: number }> */ const nope = { q: 1 };
/** @derive(Eq) */ export interface Packed { kind: "held"; from: "packed"; xs: number[] }`
    );
    const code = `import type { Eq } from "typesugar";
import type { Packed } from "./bad-tag.js";
/** @derive(Eq) */ interface Paid { kind: "held"; from: "paid"; xs: number[] }
/** @derive(Eq) */ type U = Paid | Packed | { kind: "open" };`;
    const { diagnostics } = transformCode(code, {
      fileName: path.join(dir, "bad-tag-union.ts"),
      compilerOptions,
    });
    expect(diagnostics.map((d) => d.message).filter((m) => m.includes("nope"))).toEqual([]);
  });

  it("members that share a tag may be told apart by any field that does", () => {
    expect(
      outcome(
        "shared-other-field",
        `interface A1 { status: "x"; kind: "a"; ns: number[] }
interface A2 { status: "y"; kind: "a"; ns: number[] }
interface B1 { status: "x"; kind: "b"; s: string }
interface B2 { status: "z"; kind: "b"; s: string }
/** @derive(Eq, Clone) */ type U = A1 | A2 | B1 | B2;
/** @derive(Clone) */ interface Doc { u: U; all: U[] }
const a = (n: number): U => ({ status: "x", kind: "a", ns: [n] });
const b = (s: string): U => ({ status: "x", kind: "b", s });
const doc: Doc = { u: a(1), all: [a(2), b("s")] };
const copy = Doc.Clone.clone(doc);
const result = [
  U.Eq.equals(a(1), a(1)), U.Eq.equals(a(1), a(2)), U.Eq.equals(b("1"), b("2")),
  copy, (copy.all[0] as A1).ns === (doc.all[0] as A1).ns,
];`
      )
    ).toEqual([
      true,
      false,
      false,
      {
        u: { status: "x", kind: "a", ns: [1] },
        all: [
          { status: "x", kind: "a", ns: [2] },
          { status: "x", kind: "b", s: "s" },
        ],
      },
      false,
    ]);
  });

  it("a union may have a union as a member, and members in any form", () => {
    expect(
      outcome(
        "nested-union",
        `interface A { kind: "a"; x: number }
interface B { kind: "b"; y: number }
type Inner = A | B;
/** @derive(Eq, Clone, Hash) */
type All = (Inner) | { kind: "c"; z: number } | (B & { kind: "d" } extends never ? { kind: "d" } : never);
const b = (y: number): All => ({ kind: "b", y });
const result = [All.Eq.equals(b(1), b(1)), All.Eq.equals(b(1), b(2)), All.Clone.clone(b(3))];`
      )
    ).toEqual([true, false, { kind: "b", y: 3 }]);
  });

  it("Ord orders a union's members as they are written", () => {
    expect(
      outcome(
        "union-order",
        `interface High { level: "high"; n: number }
interface Low { level: "low"; n: number }
const first: High = { level: "high", n: 0 };
/** @derive(Eq, Ord) */
type Level = Low | High;
const low: Level = { level: "low", n: 9 };
const result = [Level.Ord.compare(low, first), Level.Ord.compare(first, low)];`
      )
    ).toEqual([-1, 1]);
  });

  it("a brand's symbol key holds nothing, so it doesn't stop a derive", () => {
    expect(
      outcome(
        "brand",
        `declare const brand: unique symbol;
/** @derive(Eq) */
interface User { id: string; readonly [brand]: "User" }
const user = (id: string) => ({ id }) as User;
const result = [User.Eq.equals(user("a"), user("a")), User.Eq.equals(user("a"), user("b"))];`
      )
    ).toEqual([true, false]);
  });

  it("an array of unions is not an array of functions", () => {
    expect(
      outcome(
        "union-array",
        `/** @derive(Eq) */
interface Row { cells: (string | number)[] }
const result = [Row.Eq.equals({ cells: [1, "a"] }, { cells: [1, "a"] }), Row.Eq.equals({ cells: [1] }, { cells: ["1"] })];`
      )
    ).toEqual([true, false]);
  });

  it("Clone keeps a function as it is", () => {
    expect(
      outcome(
        "clone-function",
        `/** @derive(Clone) */
interface Job { args: number[]; run: (n: number) => number }
const job: Job = { args: [1], run: (n) => n + 1 };
const copy = Job.Clone.clone(job);
const result = [copy.run === job.run, copy.args === job.args, copy.args];`
      )
    ).toEqual([true, false, [1]]);
  });

  it("Eq compares a function through its own instance, and refuses it without one", () => {
    const source = (instance: string) => `type Cb = () => number;
${instance}
/** @derive(Eq) */ interface F { x: number; cb: Cb; more?: Cb[] }
/** @derive(Eq) */ type U = { kind: "a"; cb: Cb } | { kind: "b" };
const one: Cb = () => 1;
const two: Cb = () => 2;
const result = [
  F.Eq.equals({ x: 1, cb: one }, { x: 1, cb: one }),
  F.Eq.equals({ x: 1, cb: one }, { x: 1, cb: two }),
  F.Eq.equals({ x: 1, cb: one, more: [one] }, { x: 1, cb: one, more: [two] }),
  U.Eq.equals({ kind: "a", cb: one }, { kind: "a", cb: two }),
];`;
    const instance = `/** @impl Eq<Cb> */
export const eqCb: Eq<Cb> = {
  equals: (a, b) => Object.is(a, b),
  notEquals: (a, b) => !Object.is(a, b),
};`;
    expect(outcome("function-instance", source(instance))).toEqual([true, false, false, false]);
    expect(outcome("function-no-instance", source(""))).toBe("refused");
    expect(errorsOf(`/** @derive(Eq) */ interface Only { run: () => void }`)[0]).toMatch(
      /^TS9101 /
    );
    expect(
      outcome(
        "only-functions",
        `type Cb = () => number;
${instance}
/** @derive(Eq) */ interface Only { cb: Cb }
const one: Cb = () => 1;
const result = [Only.Eq.equals({ cb: one }, { cb: one }), Only.Eq.equals({ cb: one }, { cb: () => 1 })];`
      )
    ).toEqual([true, false]);
  });

  it("Clone keeps a constructor as it is", () => {
    expect(
      outcome(
        "clone-constructor",
        `/** @derive(Clone) */
interface Kind { args: number[]; Ctor: new (n: number) => Date }
const copy = Kind.Clone.clone({ args: [1], Ctor: Date });
const result = [copy.Ctor === Date, new copy.Ctor(0).getTime()];`
      )
    ).toEqual([true, 0]);
  });

  it("an accessor field and an interface's getter hold state", () => {
    expect(errorsOf(`/** @derive(Eq) */ class S { id = 1; accessor #x = 2; }`)[0]).toContain(
      "'#x' is #private"
    );
    expect(
      errorsOf(
        `declare const t: unique symbol;\n/** @derive(Eq) */ interface S { id: number; get [t](): number }`
      )[0]
    ).toContain("unique symbol");
    expect(errorsOf(`/** @derive(Eq) */ class S { id = 1; get #x() { return this.id; } }`)).toEqual(
      []
    );
  });

  it("a key that only marks the type doesn't stop a derive", () => {
    const real = `const brand: unique symbol = Symbol();`;
    const phantom = `declare const brand: unique symbol;`;
    const user = (field: string) => `\n/** @derive(Eq) */ interface User { id: string; ${field} }`;
    for (const field of [`[brand]?: "U"`, `[brand]?: never`, `[brand]: void`]) {
      expect(errorsOf(phantom + user(field))).toEqual([]);
    }
    expect(errorsOf(real + user(`[brand]?: never`))).toEqual([]);
    // The symbol exists, so a value can have the field, and the code can read it.
    expect(errorsOf(real + user(`[brand]?: "U"`))).toEqual([]);
    expect(errorsOf(real + user(`[brand]?: "U"`).replace("Eq", "Json"))[0]).toContain(
      "unique symbol"
    );
    // `declare const` may name a symbol that a script defines, so a field that
    // can hold more than a mark counts.
    expect(errorsOf(phantom + user(`[brand]: number`))[0]).toContain("unique symbol");
  });

  it("TypeGuard has nothing to check in fields that can be anything", () => {
    expect(
      outcome(
        "guard-open",
        `/** @derive(TypeGuard) */ interface Bag { id: number; [k: string]: unknown }
const result = [Bag.TypeGuard.is({ id: 1, more: "x" }), Bag.TypeGuard.is({ id: "1" })];`
      )
    ).toEqual([true, false]);
  });

  it("a union's never member isn't one of its members", () => {
    expect(
      outcome(
        "never-member",
        `type No = never;
/** @derive(Eq) */ type U = { kind: "a"; n: number } | { kind: "b" } | No;
const result = U.Eq.equals({ kind: "a", n: 1 }, { kind: "a", n: 2 });`
      )
    ).toBe(false);
  });

  it("a recursive generic union", () => {
    expect(
      outcome(
        "generic-tree",
        `import { derived } from "typesugar";
interface Leaf<T> { k: "leaf"; v: T }
interface Branch<C> { k: "branch"; kids: C[] }
type Tree<T> = Leaf<T> | Branch<Tree<T>>;
export const cloneTree = derived<Clone<Tree<number>>>();
/** @derive(Clone) */ interface Doc { root: Tree<string> }
interface Box<K extends string, T> { kind: K; v: T }
type Rec<T> = Box<"a", Rec<T>[]> | Box<"b", T>;
export const cloneRec = derived<Clone<Rec<number>>>();
type Grow<T> = Box<"a", Grow<T[]>[]> | Box<"b", T>;
export const guardGrow = derived<TypeGuard<Grow<number>>>();
const tree: Tree<number> = { k: "branch", kids: [{ k: "leaf", v: 1 }] };
const copy = cloneTree.clone(tree);
const doc: Doc = { root: { k: "branch", kids: [{ k: "leaf", v: "x" }] } };
const result = [
  copy,
  (copy as { kids: unknown }).kids === tree.kids,
  Doc.Clone.clone(doc),
  cloneRec.clone({ kind: "a", v: [{ kind: "b", v: 1 }] }),
  guardGrow.is({ kind: "b" }),
];`
      )
    ).toEqual([
      { k: "branch", kids: [{ k: "leaf", v: 1 }] },
      false,
      { root: { k: "branch", kids: [{ k: "leaf", v: "x" }] } },
      { kind: "a", v: [{ kind: "b", v: 1 }] },
      true,
    ]);
  });

  it("Ord follows the written order of one generic type used twice", () => {
    expect(
      outcome(
        "generic-order",
        `import { derived } from "typesugar";
interface Box<K extends string, T> { kind: K; v: T }
type AB<T> = Box<"a", T> | Box<"b", T>;
type BA<T> = Box<"b", T> | Box<"a", T>;
export const ordAB = derived<Ord<AB<number>>>();
export const ordBA = derived<Ord<BA<number>>>();
const a = { kind: "a", v: 1 } as const;
const b = { kind: "b", v: 1 } as const;
type NullAB<T> = Box<"a", T | null> | Box<"b", T | null>;
type NullBA<T> = Box<"b", T | null> | Box<"a", T | null>;
export const ordNullAB = derived<Ord<NullAB<number>>>();
export const ordNullBA = derived<Ord<NullBA<number>>>();
type Two<K1 extends string, K2 extends string> = Box<K1, number> | Box<K2, number>;
export const ordTwoAB = derived<Ord<Two<"a", "b">>>();
export const ordTwoBA = derived<Ord<Two<"b", "a">>>();
/** @derive(Eq, Ord) */ type InAB = AB<number> | { kind: "c" };
/** @derive(Eq, Ord) */ type InBA = BA<number> | { kind: "c" };
type PassAB<X> = AB<X>;
type PassBA<X> = BA<X>;
export const ordPassAB = derived<Ord<PassAB<number>>>();
export const ordPassBA = derived<Ord<PassBA<number>>>();
const result = [
  [ordPassAB.compare(a, b), ordPassBA.compare(a, b)],
  [InAB.Ord.compare(a, b), InBA.Ord.compare(a, b)],
  [ordAB.compare(a, b), ordBA.compare(a, b)],
  [ordNullAB.compare(a, b), ordNullBA.compare(a, b)],
  [ordTwoAB.compare(a, b), ordTwoBA.compare(a, b)],
];`
      )
    ).toEqual([
      [-1, 1],
      [-1, 1],
      [-1, 1],
      [-1, 1],
      [-1, 1],
    ]);
  });

  it("Ord follows the order of a union that is named through `import(…)`", () => {
    fs.writeFileSync(
      path.join(dir, "levels.ts"),
      `export interface Low { level: "low" }
export interface High { level: "high" }
export type Level<T> = Low | High | { level: "top"; n: T };
export type Reversed<T> = { level: "top"; n: T } | High | Low;
`
    );
    expect(
      outcome(
        "import-type-order",
        `import { derived } from "typesugar";
type Up = import("./levels.js").Level<number>;
type Down = import("./levels.js").Reversed<number>;
export const up = derived<Ord<Up>>();
export const down = derived<Ord<Down>>();
const result = [up, down].map((o) => o.compare({ level: "low" }, { level: "high" }));`
      )
    ).toEqual([-1, 1]);
  });

  it("a type whose values are functions, and a copy without a #private member, are refused", () => {
    const callable = `interface H { (e: string): void; id: number }\n`;
    for (const tc of ["Eq", "Ord", "Hash", "Clone", "TypeGuard", "Default"]) {
      const imported = tc === "Eq" || tc === "Ord" || tc === "Hash" || tc === "Clone";
      const [error] = errorsOf(
        `${imported ? "" : `import type { ${tc} } from "typesugar";\n`}/** @derive(${tc}) */ ${callable}`
      );
      expect(error).toContain("its values are functions");
    }
    // They say what a function's fields are, or leave functions out.
    expect(errorsOf(`/** @derive(Json) */ ${callable}`)).toEqual([]);
    // A field that holds one is shared, as any function is.
    expect(errorsOf(`${callable}/** @derive(Clone) */ interface Doc { id: number; h: H }`)).toEqual(
      []
    );
    expect(
      errorsOf(
        `/** @derive(Clone) */ type U = { kind: "a"; (e: string): void } | { kind: "b"; n: number };`
      )[0]
    ).toContain("its values are functions");

    const acc = `class Acc { #n = 1; tags: string[] = []; n() { return this.#n; } }\n`;
    for (const source of [
      `/** @derive(Clone) */ interface Tagged extends Acc { extra: number[] }`,
      `type Tagged = Acc & { extra: number[] };\nexport const c = derived<Clone<Tagged>>();`,
      `interface Tagged extends Acc { extra: number[] }\n/** @derive(Clone) */ interface Doc { t: Tagged }`,
    ]) {
      expect(errorsOf(acc + source)[0]).toMatch(/'#n' is #private/);
    }
  });

  it("Hash takes an absent field with exactOptionalPropertyTypes", () => {
    expect(
      outcome(
        "hash-exact",
        `/** @derive(Hash) */ interface P { a?: string; b?: bigint; c?: number }
/** @derive(Hash) */ type U = { kind: "a"; s?: string } | { kind: "b" };
const result = [P.Hash.hash({}), U.Hash.hash({ kind: "a" }), P.Hash.hash({ a: "x" }) === P.Hash.hash({})];`,
        { exactOptionalPropertyTypes: true }
      )
    ).toEqual([0, 0, false]);
  });

  it("reads a field by its symbol key when the file has a name for the symbol", () => {
    expect(
      outcome(
        "symbol-fields",
        `import type { Show, Debug } from "typesugar";
import { derived } from "typesugar";
export const immerable: unique symbol = Symbol.for("immer-draftable");
const size: unique symbol = Symbol("size");
/** @derive(Eq, Ord, Hash, Clone, Show, Debug, TypeGuard) */
class Todo {
  [immerable] = true;
  readonly [Symbol.toStringTag]: string = "Todo";
  [size]?: number;
  constructor(public title: string, n?: number) { if (n !== undefined) this[size] = n; }
}
/** @derive(Eq, Ord, Hash) */ type V = { kind: "a"; [size]: number } | { kind: "b" };
/** @derive(Clone) */ interface Deep { id: string; [size]: { xs: number[] }; [k: string]: string }
const one = new Todo("a", 1), two = new Todo("a", 2), none = new Todo("a");
const v = (n: number): V => ({ kind: "a", [size]: n });
const deep = { id: "0", x: "1", [size]: { xs: [1] } } as unknown as Deep;
const copy = Deep.Clone.clone(deep);
const result = [
  [Todo.Eq.equals(one, new Todo("a", 1)), Todo.Eq.equals(one, two), Todo.Eq.equals(one, none)],
  [Todo.Ord.compare(one, two), Todo.Ord.compare(none, one), Todo.Hash.hash(one) === Todo.Hash.hash(two)],
  [Todo.Clone.clone(one)[size], Todo.Clone.clone(one)[immerable]],
  [Todo.Show.show(none), Todo.Debug.debug(one)],
  [Todo.TypeGuard.is(one), Todo.TypeGuard.is({ title: "a" })],
  [V.Eq.equals(v(1), v(2)), V.Ord.compare(v(1), v(2)), V.Hash.hash(v(1)) === V.Hash.hash(v(2))],
  [copy.x, copy[size], copy[size] === deep[size]],
];`
      )
    ).toEqual([
      [true, false, false],
      [-1, -1, false],
      [1, true],
      [
        'Todo(title = "a", [immerable] = true, [Symbol.toStringTag] = "Todo", [size] = undefined)',
        'Todo { title: "a", [immerable]: true, [Symbol.toStringTag]: "Todo", [size]: 1 }',
      ],
      [true, false],
      [false, -1, false],
      ["1", { xs: [1] }, false],
    ]);
  });

  it("refuses a symbol key that the file has no name for, or that a derive leaves out", () => {
    const module = `const own: unique symbol = Symbol();
namespace N { export const key: unique symbol = Symbol(); }\n`;
    const why = (tc: string, field: string) =>
      errorsOf(`${module}/** @derive(${tc}) */ interface S { id: number; ${field} }`)[0];
    expect(why("Eq", "[N.key]: number")).toContain("derived code can't name");
    expect(why("Eq", "[own]: number")).toBeUndefined();
    expect(why("Json", "[own]: number")).toContain("would leave it out");
    expect(why("Eq", "[own]: () => void")).toMatch(/^TS9101 .*`\[own\]`/);
  });

  it("refuses a symbol key with a name that the generated code uses itself", () => {
    const imports = `import type { Show, Debug, TypeGuard } from "typesugar";\n`;
    const why = (tc: string, key: string, type = "number") =>
      errorsOf(
        `${imports}const ${key}: unique symbol = Symbol();\n` +
          `/** @derive(${tc}) */ interface S { id: number; [${key}]: ${type} }`
      ).join();
    for (const [tc, key, type] of [
      ["Eq", "b"],
      ["Ord", "a"],
      ["Hash", "h"],
      ["Show", "a"],
      ["Debug", "a"],
      ["TypeGuard", "value"],
      ["Clone", "a", "number[]"],
    ]) {
      expect(why(tc, key, type), `${tc} [${key}]`).toContain(`uses the name '${key}' itself`);
    }
    expect(why("Eq", "h")).toBe("");
    expect(why("Clone", "a")).toBe("");
  });

  it("an object brand holds nothing, so it doesn't stop a derive", () => {
    const brand = `declare const BRAND: unique symbol;
type Brand<T extends string> = { readonly [BRAND]: { readonly [k in T]: true } };\n`;
    expect(
      outcome(
        "object-brand",
        `${brand}/** @derive(Eq, Json, TypeGuard, Clone) */
type Person = { name: string; tags: string[] } & Brand<"Person"> & Brand<"Adult">;
const p = (name: string) => ({ name, tags: ["x"] }) as unknown as Person;
const copy = Person.Clone.clone(p("a"));
const result = [Person.Eq.equals(p("a"), p("b")), Person.Json.toJson(p("a")), Person.TypeGuard.is(p("a")), copy];`
      )
    ).toEqual([false, { name: "a", tags: ["x"] }, true, { name: "a", tags: ["x"] }]);
    for (const value of [
      "{ n: number }",
      "{ n?: true }",
      "{}",
      "{ [k: string]: true }",
      "() => true",
    ]) {
      expect(
        errorsOf(`${brand}/** @derive(Eq) */ interface S { id: number; [BRAND]: ${value} }`)
      ).toHaveLength(1);
    }
  });

  it("TypeGuard checks that a function field holds a function", () => {
    expect(
      outcome(
        "guard-function",
        `/** @derive(TypeGuard) */
interface Job { id: number; run: () => void; done?: (() => void) | string; Ctor?: new () => Date; any?: Function }
const run = () => {};
const result = [
  { id: 1, run }, { id: 1, run, done: run, Ctor: Date }, { id: 1, run, done: "x" },
  { id: 1, run, any: run }, { id: 1 }, { id: 1, run: {} }, { id: 1, run, done: {} }, { id: 1, run, Ctor: {} },
  { id: 1, run, any: {} },
].map(Job.TypeGuard.is);`
      )
    ).toEqual([true, true, true, true, false, false, false, false, false]);
  });

  it("Default, Semigroup and Monoid refuse a function field that they would leave out", () => {
    const imports = `import type { Default, Semigroup, Monoid } from "typesugar";\n`;
    for (const tc of ["Default", "Semigroup", "Monoid"]) {
      const [error, ...more] = errorsOf(
        `${imports}/** @derive(${tc}) */ interface Job { n: number; run: () => void }`
      );
      expect(error).toMatch(/^TS9101 .*<Job>: field `run` has type/);
      expect(more).toEqual([]);
      expect(
        errorsOf(`${imports}/** @derive(${tc}) */ interface Job { n: number; run: Function }`)[0]
      ).toMatch(/^TS9101 .*<Job>: field `run` has type `Function`/);
    }
    expect(
      outcome(
        "function-monoid",
        `${imports}type F = (n: number) => number;
/** @impl Semigroup<F> */
export const semigroupF: Semigroup<F> = { combine: (f, g) => (n) => g(f(n)) };
/** @impl Monoid<F> */
export const monoidF: Monoid<F> = { empty: () => (n) => n, combine: (f, g) => (n) => g(f(n)) };
/** @derive(Semigroup, Monoid) */ interface Job { n: number; run: F }
type Many = F[];
type Maybe = F | null;
/** @derive(Default) */ interface Hooks { n: number; run?: F; all: F[]; many: Many; maybe: Maybe }
const job: Job = { n: 1, run: (n) => n + 1 };
const result = [
  Job.Semigroup.combine(job, job).run(0),
  Job.Monoid.combine(job, Job.Monoid.empty()).run(0),
  Hooks.Default.default(),
];`
      )
    ).toEqual([2, 1, { n: 0, all: [], many: [] }]);
  });

  it("Ord puts undefined first, then null, then the values", () => {
    expect(
      outcome(
        "ord-null",
        `/** @derive(Eq, Ord) */ interface P { s?: string | null }
/** @derive(Eq, Ord) */ type U = { kind: "a"; n: number | null } | { kind: "b"; n?: number };
const ps: P[] = [{ s: "b" }, { s: null }, { s: "" }, {}, { s: "a" }, { s: undefined }];
const us: U[] = [null, 0, -1].map((n): U => ({ kind: "a", n })).concat([{ kind: "b", n: 0 }, { kind: "b" }]);
const lawful = <T>(E: Eq<T>, O: Ord<T>, xs: T[]) => xs.every((x) => xs.every((y) =>
  (O.compare(x, y) === 0) === E.equals(x, y) && O.compare(x, y) + O.compare(y, x) === 0 &&
  xs.every((z) => !(O.compare(x, y) <= 0 && O.compare(y, z) <= 0) || O.compare(x, z) <= 0)));
const result = [
  [...ps].sort(P.Ord.compare).map((p) => p.s ?? String(p.s)),
  [...us].sort(U.Ord.compare).map((u) => u.kind + String(u.n)),
  lawful(P.Eq, P.Ord, ps),
  lawful(U.Eq, U.Ord, us),
];`
      )
    ).toEqual([
      ["undefined", "undefined", "null", "", "a", "b"],
      ["anull", "a-1", "a0", "bundefined", "b0"],
      true,
      true,
    ]);
  });

  it("Ord takes a member's field that is only ever null, undefined or absent", () => {
    expect(
      outcome(
        "ord-nothing",
        `/** @derive(Eq, Ord) */
type R = { kind: "ok"; value: number; error?: undefined } | { kind: "err"; error: string; value?: never } | { kind: "none"; value: null };
const rs: R[] = [{ kind: "none", value: null }, { kind: "err", error: "b" }, { kind: "ok", value: 2 }, { kind: "ok", value: 1 }];
const result = rs.sort(R.Ord.compare).map((r) => r.kind + String(r.value));`
      )
    ).toEqual(["ok1", "ok2", "errundefined", "nonenull"]);
  });

  it("Ord refuses a member's field that mixes kinds of primitive", () => {
    const member = (type: string) =>
      errorsOf(`/** @derive(Ord) */ type U = { kind: "a"; v: ${type} } | { kind: "b" };`);
    for (const type of ["string | number", "1 | 'a' | null", "symbol"]) {
      expect(member(type).join()).toContain("Cannot derive Ord");
      expect(member(type).join()).toContain("can't order the values of field 'v'");
    }
    for (const type of ["1 | 2", "'a' | 'b' | null", "boolean", "string & { __id: 1 }"]) {
      expect(member(type)).toEqual([]);
    }
  });

  it("Ord takes a null field when the project doesn't check for null, and an absent one", () => {
    const source = (more: string) => `/** @derive(Ord) */ interface P { s?: string; xs?: number[] }
const { compare } = P.Ord;
const result = [compare({}, { s: "" }), compare({ s: "" }, {}), compare({ xs: [] }, {}), ${more}];`;
    expect(outcome("ord-exact", source("0"), { exactOptionalPropertyTypes: true })).toEqual([
      -1, 1, 1, 0,
    ]);
    expect(
      outcome(
        "ord-loose",
        source("compare({ s: null }, { s: '' }), compare({ xs: [null] }, { xs: [0] })"),
        {
          strict: false,
          strictNullChecks: false,
        }
      )
    ).toEqual([-1, 1, 1, -1, -1]);
  });

  it("Ord compares arrays element by element", () => {
    expect(
      outcome(
        "ord-arrays",
        `/** @derive(Eq, Ord) */ interface N { xs: number[] }
/** @derive(Eq, Ord) */ interface S { xs: string[] }
/** @derive(Eq, Ord) */ interface Deep { xs: string[][] | null }
const n = (a: number[], b: number[]) => N.Ord.compare({ xs: a }, { xs: b });
const d = (a: Deep["xs"], b: Deep["xs"]) => Deep.Ord.compare({ xs: a }, { xs: b });
const result = [
  [n([10], [9]), n([1], [1, 0]), n([], [0]), n([1, 2], [1, 2]), n([2], [1, 5])],
  [S.Ord.compare({ xs: ["a,b"] }, { xs: ["a", "b"] }), S.Ord.compare({ xs: [""] }, { xs: [] })],
  [d(null, []), d([["a"], []], [["a"], ["a"]]), d([["a"]], [["a"]]), d([["b"]], [["a", "a"]])],
];`
      )
    ).toEqual([
      [1, -1, -1, 0, 1],
      [1, 1],
      [-1, -1, 0, 1],
    ]);
  });

  it("Clone copies the data of a nested union whose members share a tag, or is refused", () => {
    const doc = (packed: string, value: string) => `
interface Paid { kind: "held"; from: "paid"; items: number[] }
interface Packed { kind: "held"; from: "packed"; ${packed} }
interface Open { kind: "open"; items: number[] }
/** @derive(Clone) */ interface Doc { order: Paid | Packed | Open; more: (Paid | Packed | Open)[] }
const order: Doc["order"] = ${value};
const copy = Doc.Clone.clone({ order, more: [order] });`;
    expect(
      outcome(
        "nested-shared-tag",
        `${doc("items: number[]", `{ kind: "held", from: "packed", items: [1] }`)}
const result = [copy, copy.order.items === order.items, copy.more[0].items === order.items];`
      )
    ).toEqual([
      {
        order: { kind: "held", from: "packed", items: [1] },
        more: [{ kind: "held", from: "packed", items: [1] }],
      },
      false,
      false,
    ]);
    const [error, ...more] = errorsOf(
      doc("parcels: number[]", `{ kind: "held", from: "packed", parcels: [1] }`)
    );
    expect(error).toMatch(/^TS9106 [^]*`kind` is "held" in both Paid and Packed/);
    expect(more).toEqual([]);
  });

  it("Clone copies a nested union whose tag may be missing, or is refused", () => {
    const doc = (field: string) => `
/** @derive(Clone) */
interface Doc { order: { kind?: "a"; items: number[] } | { kind: "b"; ${field}: number[] } }
const doc: Doc = { order: { items: [1] } };
const copy = Doc.Clone.clone(doc);
const result = [copy, (copy.order as any).items === (doc.order as any).items];`;
    const loose = { strict: false, strictNullChecks: false };
    expect(outcome("nested-optional-tag", doc("items"), loose)).toEqual([
      { order: { items: [1] } },
      false,
    ]);
    expect(outcome("nested-optional-tag-2", doc("parcels"), loose)).toBe("refused");
  });

  it("members that share a tag are derived when they need the same code", () => {
    expect(
      outcome(
        "same-code",
        `interface Good<T> { kind: "ok"; v: T }
/** @derive(Eq, Clone, Json, TypeGuard) */
type R = Good<number> | Good<string> | { kind: "err"; e: string };
interface Paid { kind: "held"; n: number }
interface Packed { kind: "held"; n: number }
/** @derive(Hash) */ type Weight = Paid | Packed | { kind: "open"; n: number };
/** @derive(Eq, Clone) */
type Held = { kind: "held"; from: "paid"; n: number } | { kind: "held"; from: "packed"; n: number } | { kind: "open" };
const ok = (v: number | string) => ({ kind: "ok", v }) as R;
const held = (from: "paid" | "packed", n: number) => ({ kind: "held", from, n }) as Held;
const result = [
  [R.Eq.equals(ok(1), ok(1)), R.Eq.equals(ok(1), ok("1")), R.Eq.equals(ok("a"), ok("b"))],
  [R.Clone.clone(ok("a")), R.Json.toJson(ok(1)), R.TypeGuard.is(ok(1))],
  [Held.Eq.equals(held("paid", 1), held("paid", 1)), Held.Eq.equals(held("paid", 1), held("packed", 1))],
  new Set(([["held", 1], ["held", 2], ["open", 1], ["held", 1]] as const).map(([kind, n]) => Weight.Hash.hash({ kind, n }))).size,
];`
      )
    ).toEqual([
      [true, false, false],
      [{ kind: "ok", v: "a" }, { kind: "ok", v: 1 }, true],
      [true, false],
      3,
    ]);
    // Hash reads a number and a string differently, and Ord needs a place for each member.
    const good = `interface Good<T> { kind: "ok"; v: T }\n`;
    for (const tc of ["Hash", "Ord"]) {
      expect(
        errorsOf(`${good}/** @derive(${tc}) */ type R = Good<number> | Good<string>;`)[0]
      ).toMatch(/^TS9103 [^]*`kind` is "ok" in both Good<number> and Good<string>/);
    }
  });

  it("Ord follows the written order through parameters, defaults, mapped types and intersections", () => {
    // `box("b")` first, so that the checker meets the members in another order.
    expect(
      outcome(
        "written-order",
        `import { derived } from "typesugar";
interface Box<K extends string, T> { kind: K; v: T }
const box = <K extends string>(kind: K) => ({ kind, v: "1" }) as Box<K, string>;
const c = box("c"), b = box("b"), a = box("a");
type AB = Box<"a", string> | Box<"b", string>;
type Two<A, B = A> = Box<"a", A> | Box<"b", B>;
export const twoDefault = derived<Ord<Two<string>>>();
export const twoGiven = derived<Ord<Two<string, string>>>();
type With<T> = T | Box<"c", string>;
export const withC = derived<Ord<With<AB>>>();
/** @derive(Ord) */ type WithInline = With<Box<"b", string> | Box<"a", string>>;
/** @derive(Ord) */ type Both = { id?: number } & (Box<"a", string> | Box<"b", string>);
type Ev<T> = ({ id?: number } & { kind: "a"; v: T }) | { kind: "b"; v: string };
export const ev = derived<Ord<Ev<string>>>();
/** @derive(Ord) */ type Frozen = Readonly<AB>;
type Fixed<T> = { +readonly [P in keyof T]: T[P] };
export const fixed = derived<Ord<Fixed<With<AB>>>>();
const result = [
  twoDefault.compare(a, b),
  twoGiven.compare(a, b),
  [withC.compare(a, b), withC.compare(b, c), withC.compare(a, c)],
  [WithInline.Ord.compare(b, a), WithInline.Ord.compare(a, c)],
  Both.Ord.compare(a, b),
  ev.compare(a, b),
  Frozen.Ord.compare(a, b),
  [fixed.compare(a, b), fixed.compare(b, c)],
];`
      )
    ).toEqual([-1, -1, [-1, -1, -1], [-1, -1], -1, -1, -1, [-1, -1]]);
  });

  it("Ord refuses a union whose members no declaration puts in an order", () => {
    const members = `interface Low { level: "low"; n: number }
interface Mid { level: "mid"; n: number }
interface High { level: "high"; n: number }
type Level = Low | Mid | High;
interface All { low: Low; mid: Mid }
type With<T> = T | High;\n`;
    for (const union of [
      `/** @derive(Ord) */ type T = Exclude<Level, High>;`,
      `/** @derive(Ord) */ type T = All[keyof All];`,
      `/** @derive(Ord) */ type T = Readonly<All[keyof All]> | High;`,
      `export const o = derived<Ord<With<Low | Mid>>>();`,
    ]) {
      const [error, ...more] = errorsOf(members + union);
      expect(error).toMatch(/^TS9106 [^]*in the order they are written[^]*Low[^]*Mid/);
      expect(more).toEqual([]);
    }
    // The others need no order, and one member has only one place.
    expect(
      errorsOf(`${members}/** @derive(Eq, Hash, Clone) */ type T = Exclude<Level, High>;`)
    ).toEqual([]);
    expect(
      errorsOf(`${members}/** @derive(Ord) */ type T = High | Exclude<Level, High | Mid>;`)
    ).toEqual([]);
  });

  it("Hash tells fractions and large numbers apart, and keeps a 32-bit integer's hash", () => {
    expect(
      outcome(
        "hash-numbers",
        `/** @derive(Hash) */ interface P { n: number }
/** @derive(Hash) */ type U = { kind: "a"; n: number } | { kind: "b" };
const numbers = [1, 1.5, 1.25, 2 ** 32 + 1, 2 ** 33 + 1, NaN, Infinity, -Infinity];
const distinct = (hash: (n: number) => number) => new Set(numbers.map(hash)).size;
const result = [
  distinct((n) => P.Hash.hash({ n })),
  distinct((n) => U.Hash.hash({ kind: "a", n })),
  P.Hash.hash({ n: 0 }) === P.Hash.hash({ n: -0 }),
  [0, 7, -1, 2 ** 31 - 1, -(2 ** 31)].map((n) => P.Hash.hash({ n })),
];`
      )
    ).toEqual([8, 8, true, [0, 7, 4294967295, 2147483647, 2147483648]]);
  });

  it("Hash takes a null field when the project doesn't check for null", () => {
    const source = (nothing: string) => `
/** @derive(Hash) */ interface P { s: string; b: bigint; n: number; t: boolean }
/** @derive(Hash) */ type U = { kind: "a"; s: string } | { kind: "b" };
const result = [
  P.Hash.hash({ s: ${nothing}, b: ${nothing}, n: ${nothing}, t: ${nothing} }),
  U.Hash.hash({ kind: "a", s: ${nothing} }),
  P.Hash.hash({ s: "a", b: 2n, n: 3, t: true }),
];`;
    const strict = `/** @derive(Hash) */ interface P { s: string; b: bigint; n: number; t: boolean }
const result = P.Hash.hash({ s: "a", b: 2n, n: 3, t: true });`;
    const hash = outcome("hash-strict", strict);
    for (const nothing of ["null", "undefined"]) {
      expect(
        outcome(`hash-${nothing}`, source(nothing), { strict: false, strictNullChecks: false })
      ).toEqual([0, 0, hash]);
    }
  });

  it("names the field that holds a function (TS9101)", () => {
    const callback = "type Callback = () => void;\n";
    for (const source of [
      `/** @derive(Eq) */ interface F { x: number; done: Callback }`,
      `interface F { x: number; done?: Callback }\nexport const f = derived<Eq<F>>();`,
      `interface F { x: number; done: Callback[] }\nexport const f = derived<Hash<F>>();`,
    ]) {
      const [error, ...more] = errorsOf(callback + source);
      expect(error).toMatch(/^TS9101 .*<F>: field `done` has type/);
      expect(more).toEqual([]);
    }
    expect(
      errorsOf(
        `${callback}interface A { kind: "a"; done: Callback }\n/** @derive(Eq) */ type F = A | { kind: "b" };`
      )[0]
    ).toMatch(/^TS9101 .*field `A\.done` has type/);
  });

  it("says why nothing tells a union's members apart", () => {
    const union = heldTwice("Eq").split("\nconst packed")[0];
    const repeated = '`kind` is "held" in both HeldPaid and HeldPacked';
    expect(errorsOf(union)).toHaveLength(1);
    expect(errorsOf(union)[0]).toMatch(/^TS9103 /);
    expect(errorsOf(union)[0]).toContain(repeated);
    const byCall = union.replace("/** @derive(Eq) */ type Order", "type Order");
    const [error] = errorsOf(`${byCall}\nexport const eqOrder = derived<Eq<Order>>();`);
    expect(error).toMatch(/^TS9106 /);
    expect(error).toContain(repeated);
  });

  it("says which part of a value the derived code can't read", () => {
    const why = (source: string) => errorsOf(source)[0];
    expect(why(`/** @derive(Eq) */ class S { id = 1; #x = 2; }`)).toContain("'#x' is #private");
    expect(why(`/** @derive(Eq) */ interface S { id: number; [k: string]: number }`)).toContain(
      "index signature"
    );
    expect(
      why(
        `declare const tag: unique symbol;\n/** @derive(Hash) */ interface S { id: number; [tag]: number }`
      )
    ).toContain("unique symbol");
  });
});
