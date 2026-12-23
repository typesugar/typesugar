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
  const code = `import "typesugar/required";\nimport type { Eq, Ord, Clone, Hash, Json, Show, TypeGuard } from "typesugar";\n${source}\nconsole.log(JSON.stringify(result));\n`;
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
  const code = `import "typesugar/required";\nimport { derived } from "typesugar";\nimport type { Eq, Ord, Hash, Json, Clone, Debug } from "typesugar";\n${source}\n`;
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

  it("a derive that reads more than the tag refuses members that share one", () => {
    const good = `interface Good<T> { kind: "ok"; v: T }
type R = Good<number> | Good<string> | { kind: "err"; e: string };\n`;
    for (const tc of ["Eq", "Ord", "Hash", "Clone", "Debug"]) {
      const tag = `/** @derive(${tc}) */ `;
      expect(errorsOf(good.replace("type R", `${tag}type R`))[0], tc).toMatch(
        /^TS9103 [^]*`kind` is "ok" in both Good<number> and Good<string>/
      );
    }
    // Members with the same fields share a tag too, and so do those that another field tells apart.
    for (const other of ["n: number", `n: number; from: "b"`]) {
      expect(
        errorsOf(`interface A { kind: "held"; n: number }
interface B { kind: "held"; ${other} }
/** @derive(Eq) */ type U = A | B | { kind: "open" };`)[0]
      ).toContain('`kind` is "held" in both A and B');
    }
    expect(
      outcome(
        "reads-only-the-tag",
        `${good.replace("type R", "/** @derive(Json, TypeGuard, Show) */ type R")}
const ok: R = { kind: "ok", v: "a" };
const result = [R.Json.toJson(ok), R.TypeGuard.is(ok), R.TypeGuard.is({ kind: "none" }), R.Show.show(ok)];`
      )
    ).toEqual([{ kind: "ok", v: "a" }, true, false, `ok({"kind":"ok","v":"a"})`]);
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
    expect(
      outcome(
        "another-types-instance",
        `interface Draft { kind: "doc"; title: string }
interface Doc { kind: "doc"; title: string; tags?: string[] }
/** @impl Clone<Draft> */
export const cloneDraft: Clone<Draft> = { clone: (d) => ({ kind: "doc", title: d.title }) };
/** @impl Eq<Draft> */
export const eqDraft: Eq<Draft> = { equals: (a, b) => a.title === b.title, notEquals: (a, b) => a.title !== b.title };
/** @derive(Clone) */ interface Item { doc: Doc | { kind: "link" }; at: { n: number[] } }
interface Memo { kind: "note"; n: number; by?: string }
/** @derive(Eq) */ interface Plain { kind: "note"; n: number }
/** @derive(Eq) */ type Entry = Memo | { kind: "link" };
const memo = (by: string): Memo => ({ kind: "note", n: 1, by });
const result = [
  Item.Clone.clone({ doc: { kind: "doc", title: "t", tags: ["x"] }, at: { n: [1] } }),
  Entry.Eq.equals(memo("me"), memo("you")),
];`
      )
    ).toEqual([{ doc: { kind: "doc", title: "t", tags: ["x"] }, at: { n: [1] } }, false]);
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

  /** `Memo` has a field that `Note`, which has an instance, does not. */
  const noteAndMemo = `interface Memo { n: number; by?: string }
/** @derive(Eq) */ interface Note { n: number }\n`;
  const eq = (type: string, same: string, name = "eqIt") =>
    `/** @impl Eq<${type}> */
export const ${name}: Eq<${type}> = { equals: (a, b) => ${same}, notEquals: (a, b) => !(${same}) };\n`;

  it("a field doesn't go through the instance of a type that lacks one of its fields", () => {
    for (const field of ["Memo", "Memo | null", "Memo[]", "(Memo | null)[]", "readonly Memo[]"]) {
      const errors = errorsOf(`${noteAndMemo}/** @derive(Eq) */ interface Doc { f: ${field} }`);
      expect(errors, field).toHaveLength(1);
      expect(errors[0]).toMatch(/^TS9106 [^]*`Note\.Eq` is for Note, which has no `by`/);
    }
    expect(
      errorsOf(
        `${noteAndMemo}/** @derive(Eq) */ type U = { kind: "a"; f: Memo } | { kind: "b" };`
      )[0]
    ).toMatch(/^TS9106 [^]*`Note\.Eq` is for Note, which has no `by`/);
    for (const tc of ["Semigroup", "Monoid"]) {
      expect(
        errorsOf(`import type { ${tc} } from "typesugar";
${noteAndMemo}/** @impl ${tc}<Note> */
export declare const sum: ${tc}<Note>;
/** @derive(${tc}) */ interface Doc { f: Memo }`)[0],
        tc
      ).toMatch(/^TS9106 [^]*`sum` is for Note, which has no `by`/);
    }
  });

  /** The type an instance is for, a field's type, and why the one doesn't serve the other. */
  type Pair = [instance: string, field: string, why: string];
  /** One module: each pair has a derive, and so an error, of its own. */
  const expectPassedOver = (declarations: string, pairs: Pair[]) => {
    const errors = errorsOf(
      declarations +
        pairs
          .map(
            ([a, b], i) => `type A${i} = ${a};\ntype B${i} = ${b};
${eq(`A${i}`, "a === b", `eq${i}`)}/** @derive(Eq) */ interface Doc${i} { f: B${i} }\n`
          )
          .join("")
    );
    expect(errors).toEqual(
      pairs.map(([a, , why], i) =>
        expect.stringMatching(
          new RegExp(
            `'Doc${i}'[^]*\`eq${i}\` is for (A${i}|${escaped(a)}), ${escaped(why)}\\. Derive`
          )
        )
      )
    );
  };
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  it("an instance isn't used for a type that has another type for one of its fields", () => {
    const types: Array<[string, string]> = [
      ["Note", "Memo"],
      ["Note", "any"],
      ["Note[]", "Memo[]"],
      ["[Note]", "[Memo]"],
      ["Note | null", "Memo | null"],
      ["Map<string, Note>", "Map<string, Memo>"],
      ["Record<string, Note>", "Record<string, Memo>"],
      ["Box<Box<Note>>", "Box<Box<Memo>>"],
      ["{ at: { v: Note; }; }", "{ at: { v: Memo; }; }"],
    ];
    // Each field has a name of its own, so no instance is for two of the types.
    expectPassedOver(
      `${noteAndMemo}interface Box<T> { v: T }\n`,
      types.map(([mine, wanted], i) => [
        `{ v${i}: ${mine} }`,
        `{ v${i}: ${wanted} }`,
        `which declares \`v${i}\` as ${mine}, not ${wanted}`,
      ])
    );
  });

  it("an instance isn't used for a type that only looks like its own", () => {
    expectPassedOver(`${noteAndMemo}interface Sink<T> { put(v: T): void }\n`, [
      ["Map<string, Note>", "Map<string, Memo>", "which is another type"],
      ["Set<Note>", "Set<Memo>", "which is another type"],
      ["1 | Note | Memo", "1 | Note", "which has other members too"],
      ["{ a: 1; by?: string }", "{ a: 1 }", "which also has `by`"],
      [
        "{ [k: string]: Note }",
        "Record<string, Memo>",
        "which declares [key: string] as Note, not Memo",
      ],
      ["{ b: number }", "{ b: number; [k: string]: number }", "which has no [key: string]"],
      ["{ e: 1; [k: string]: 1 }", "{ e: 1 }", "which also has an index signature"],
      ["{ c: 1; m(): void }", "{ c: 1; m(): void }", "which declares `m` as another type"],
      [
        "{ d: Sink<{ x: string | undefined; }> }",
        "{ d: Sink<{ x?: string; }> }",
        "which declares `d` as Sink<{ x: string | undefined; }>, not Sink<{ x?: string | undefined; }>",
      ],
    ]);
    // Two types without a field: nothing says that an instance for one reads the other.
    expectPassedOver("interface Empty {}\n", [["Empty", "{}", "which is another type"]]);
    // A function's own fields don't say what it does.
    expect(
      errorsOf(`type Call = { (): void; n: number };
${eq("Call", "a.n === b.n", "eqCall")}/** @derive(Eq) */ interface Doc { f: { (): void; n: number } }`)[0]
    ).toMatch(/^TS9101 [^]*`eqCall` is for Call, which is another type/);
    // A type made inside a generic function is another one for each call.
    expect(
      errorsOf(`${noteAndMemo}function make<T>(v: T) { type Local = { v: T }; return null! as Local; }
const [note, memo] = [make<Note>(null!), make<Memo>(null!)];
type OfNote = typeof note;
${eq("OfNote", "a.v.n === b.v.n", "eqNote")}/** @derive(Eq) */ interface Doc { f: typeof memo }`)[0]
    ).toContain("which declares `v` as Note, not Memo");
  });

  it("Clone refuses a field when the only instance is for another type", () => {
    // Every field is in an interface, but the instance makes a class: a copy by field would lose it.
    expect(
      errorsOf(`class Circle { #r: number; constructor(r: number) { this.#r = r; } area() { return this.#r; } }
interface Shape { area(): number }
interface Labelled { area(): number; label?: string }
/** @impl Clone<Shape> */ export const cloneShape: Clone<Shape> = { clone: (s) => new Circle(s.area()) };
/** @derive(Clone) */ interface One { s: Labelled }
/** @derive(Clone) */ interface Two { s: Labelled | null }
class Base { constructor(public n: number) {} }
class Sub extends Base { by?: string }
class Same { constructor(public n: number) {} }
/** @impl Clone<Base> */ export const cloneBase: Clone<Base> = { clone: (b) => new Base(b.n) };
/** @derive(Clone) */ interface Three { s: Sub }
/** @derive(Clone) */ interface Four { s: Same }
/** @derive(Clone) */ interface Five { s: Readonly<Same> }`)
    ).toEqual([
      expect.stringContaining(
        "`cloneShape` is for Shape, which has no `label`. Derive Clone for Lab"
      ),
      expect.stringContaining(
        "`cloneShape` is for Shape, which has no `label`. Derive Clone for Lab"
      ),
      expect.stringContaining("`cloneBase` is for Base, which has no `by`. Derive Clone for Sub"),
      expect.stringContaining("which is another type, and a class needs an instance of its own. D"),
      expect.stringContaining(
        "which doesn't take `n` from the class that Readonly<Same> is made f"
      ),
    ]);
  });

  it("Clone copies field by field only what its fields make up", () => {
    const errors = errorsOf(`class Secret { #n = 1; label = "s"; get() { return this.#n; } }
class Cart { private list = ["pen"]; label = "c"; size() { return this.list.length; } }
class Slot { accessor n = 1; }
class Bag extends Map<string, number> { n = 1; }
/** @derive(Clone) */ interface D0 { f: Date & { zone?: string } }
interface Lookup extends Map<string, number> { note?: string }
/** @derive(Clone) */ interface D1 { f: Lookup }
/** @derive(Clone) */ interface D2 { f: Readonly<Bag> }
interface Rows extends Array<number> { note?: string }
/** @derive(Clone) */ interface D3 { f: Readonly<Rows> & { n?: 1 } }
/** @derive(Clone) */ interface D4 { f: Readonly<Secret> }
/** @derive(Clone) */ interface D5 { f: Readonly<Slot> }
interface Draft { kind: "d"; n: number }
/** @impl Clone<Draft> */ export const cloneDraft: Clone<Draft> = { clone: (d) => ({ kind: "d", n: d.n }) };
type Item = { kind: "d"; n: number; by?: string } | { kind: "e" };
/** @derive(Clone) */ interface D6 { item: Item; f: Pick<Cart, "size"> }`);
    expect(errors).toEqual(
      [
        "'Date'",
        "'Map'",
        "'Map'",
        "'Array'",
        "'#n' (in class Secret)",
        "'n' (in class Slot)",
        "'list'",
      ].map((what, i) =>
        expect.stringMatching(new RegExp(`'D${i}'[^]*can't be derived[^]*${escaped(what)}`))
      )
    );
    // A member is copied by its fields, and says nothing about the other field.
    expect(errors[6]).not.toContain("cloneDraft");
    expect(
      outcome(
        "clone-by-field",
        `class Point { constructor(public at: number[]) {} sum() { return this.at[0]; } }
class Cart {
  tags = ["t"];
  get items(): string[] { return ["new"]; }
  set items(v: string[]) { throw new Error("set"); }
}
interface Options extends PropertyDescriptor { tags: string[] }
/** @derive(Clone) */ interface Doc {
  p: Readonly<Point>; both: Point & { t?: string }; cart: Readonly<Cart>; own: Readonly<Cart>; o: Options; none: Readonly<Point> | null;
}
const own: Cart = Object.create(Cart.prototype, { tags: { value: [], enumerable: true }, items: { value: ["pen"], enumerable: true, writable: true } });
const doc: Doc = {
  p: new Point([1]), both: Object.assign(new Point([2]), { t: "t" }), cart: new Cart(), own, o: { value: 1, tags: ["x"] }, none: null,
};
const copy = Doc.Clone.clone(doc);
doc.p.at.push(9); doc.both.at.push(9); own.items.push("ink"); doc.o.tags.push("y");
const result = [copy.p.sum(), copy.p, copy.both.sum(), copy.both, Object.keys(copy.cart), copy.own.items, copy.o, copy.none];`
      )
    ).toEqual([
      1,
      { at: [1] },
      2,
      { at: [2], t: "t" },
      ["tags"],
      ["pen"],
      { value: 1, tags: ["x"] },
      null,
    ]);
    // A null that the project doesn't check for stays null.
    expect(
      outcome(
        "clone-hidden-null",
        `class Point { constructor(public n: number) {} double() { return this.n * 2; } }
/** @derive(Clone) */ interface Doc { p: Readonly<Point>; s: { a: number[] } }
const result = Doc.Clone.clone({ p: null, s: null });`,
        { strictNullChecks: false }
      )
    ).toEqual({ p: null, s: null });
  });

  it("an instance serves its own type, and one with exactly the same fields", () => {
    const sameAsP = ["Q", "{ s: string }", "Same", "Extended", "Readonly<P>", `Pick<Wider, "s">`];
    for (const [i, [own, fields]] of [
      ["P", ["P", "P | null", ...sameAsP]] as const,
      ["Box<{ n: 1 }>", ["Box<{ n: 1 }>"]] as const,
      ["Box", ["Box"]] as const,
      ["K", ["Readonly<K>", "L"]] as const,
      ["Either", ["Readonly<Either>", "Extended | Readonly<Wider>"]] as const,
      ["{ [k: string]: string }", ["Record<string, string>"]] as const,
    ].entries()) {
      // The instance compares the first letter only, so the results show that it is used.
      expect(
        outcome(
          `same-fields-${i}`,
          `interface P { s: string }
type Q = P;
interface Same { s: string }
interface Extended extends P {}
interface Wider { s: string; n: number }
interface Box<T = P> { s: string; of?: T }
class K { constructor(public s: string) {} size?(): number }
interface L extends K {}
type Either = Extended | Wider;
${eq(own, "a.s[0] === b.s[0]")}
${fields.map((f, n) => `/** @derive(Eq) */ interface D${n} { f: ${f} }`).join("\n")}
const [ab, ac, b] = ["ab", "ac", "b"].map((s) => ({ f: { s } }));
const result = [${fields.map((_, n) => `[D${n}.Eq.equals(ab, ac), D${n}.Eq.equals(ab, b)]`).join(", ")}];`
        ),
        own
      ).toEqual(fields.map(() => [true, false]));
    }
  });

  it("an instance for a generic type without its arguments is for the default ones", () => {
    const box = `${noteAndMemo}interface Box<T = Note> { v: T }\n${eq("Box", "a.v.n === b.v.n", "eqBox")}`;
    expect(errorsOf(`${box}/** @derive(Eq) */ interface Doc { f: Box }`)).toEqual([]);
    expect(errorsOf(`${box}/** @derive(Eq) */ interface Doc { f: Box<Memo> }`)[0]).toMatch(
      /^TS9106 [^]*`eqBox` is for Box<T>, which declares `v` as T, not Memo/
    );
  });

  it("comparing a type with the one an instance is for ends, whatever the types", () => {
    const isRefused = (type: string) => {
      const errors = errorsOf(`${type}
interface A { t: T }
${eq("A", "JSON.stringify(a) === JSON.stringify(b)", "eqA")}${type.replace(/\bMore\b/g, "Other").replace(/\bT\b/g, "U")}
interface B { t: U }
/** @derive(Eq) */ interface Doc { b: B }`);
      const reason = "`eqA` is for A, which declares `t` as ";
      expect(errors, type).toEqual(errors.map(() => expect.stringContaining(reason)));
      return errors.length > 0;
    };
    // Two literals with the same parts are one type, however deep; two interfaces aren't.
    expect(isRefused("type T = [number, T?];")).toBe(false);
    expect(isRefused("type T = { v: number; next?: T } | T[];")).toBe(false);
    expect(isRefused("interface T { v: number; next?: T }")).toBe(true);
    // Ever larger, and what it comes to has no name.
    const more = "type More<X> = X extends string ? 0 : { v?: More<X[]>; w?: More<[X]> };";
    expect(isRefused(`${more}\ntype T = More<1>;`)).toBe(true);
  });

  it("each error names the instance that was passed over", () => {
    const why = "`Note.Eq` is for Note, which has no `by`. Derive Eq for Memo";
    const doc = `${noteAndMemo}interface Doc { f: Memo }\n`;
    for (const [code, use] of [
      [9107, "export const eqDoc = derived<Eq<Doc>>();"],
      [9001, `import { summon } from "typesugar";\nexport const eqDoc = summon<Eq<Doc>>();`],
      [
        9001,
        `import { implicit } from "typesugar";
function same(a: Doc, E: Eq<Doc> = implicit()) { return E.equals(a, a); }
export const yes = same({ f: { n: 1 } });`,
      ],
    ] as const) {
      const error = errorsOf(doc + use).find((e) => e.startsWith(`TS${code}`));
      expect(error, use).toContain(why);
    }
    expect(
      errorsOf(`type Callback = () => void;
${eq("Callback", "a === b", "eqCallback")}/** @derive(Eq) */ interface F { done: () => void }`)[0]
    ).toMatch(/^TS9101 [^]*`eqCallback` is for Callback, which is another type/);
    // An instance that the error isn't about isn't in it.
    expect(
      errorsOf(`${noteAndMemo}${eq("Memo | null", "a === b", "eqNone")}/** @derive(Eq) */ interface Memo2 { n: number; by?: string; no?: 1 }
/** @derive(Eq) */ interface Doc { ok: Memo2 | null; m: Map<string, Memo> }`)[0]
    ).not.toContain("eqNone");
  });

  /** The derive errors of `files`, written to a directory of their own and expanded in order. */
  const errorsIn = (name: string, files: Record<string, string>) => {
    const at = (f: string) => path.join(dir, name, f);
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    for (const [f, text] of Object.entries(files)) {
      fs.writeFileSync(at(f), `import type { Clone, Eq } from "typesugar";\n${text}\n`);
    }
    const names = Object.keys(files).map(at);
    const pipeline = new TransformationPipeline(compilerOptions, names, { cacheDir: false });
    return Object.keys(files).flatMap((f) =>
      pipeline
        .transform(at(f))
        .diagnostics.filter((d) => d.code !== undefined && d.code >= 9100 && d.code <= 9199)
        .map((d) => `${f} ${d.message}`)
    );
  };

  it("a type's own derive wins over that of a type with fewer fields", () => {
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
      expect(errorsOf(acc + source)[0]).toContain("'#n' (in class Acc) is #private");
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

  it("Clone refuses a nested union whose members share a tag", () => {
    const [error, ...more] = errorsOf(`
interface Paid { kind: "held"; from: "paid"; items: number[] }
interface Packed { kind: "held"; from: "packed"; items: number[] }
/** @derive(Clone) */ interface Doc { orders: (Paid | Packed | { kind: "open" })[] }`);
    expect(error).toMatch(/^TS9106 [^]*`kind` is "held" in both Paid and Packed/);
    expect(more).toEqual([]);
  });

  it("Clone refuses a nested union whose tag may be missing", () => {
    const doc = `
/** @derive(Clone) */
interface Doc { order: { kind?: "a"; items: number[] } | { kind: "b"; items: number[] } }
const doc: Doc = { order: { items: [1] } };
const copy = Doc.Clone.clone(doc);
const result = [copy, (copy.order as any).items === (doc.order as any).items];`;
    const loose = { strict: false, strictNullChecks: false };
    expect(outcome("nested-optional-tag", doc, loose)).toBe("refused");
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
