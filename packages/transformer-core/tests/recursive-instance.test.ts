/**
 * An instance method that calls itself (a list's `Show`, a tree's `Eq`) is
 * inlined once at each call; the self-call left in the inlined body stays a
 * call. Every case is one file of a shared on-disk program; the outputs are
 * transpiled and executed.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";

import { transformCode } from "../src/transform.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const TYPES = `import type { Eq, Show } from "@typesugar/std";
interface List { v: number; next: List | null }
interface Tree { v: number; l: Tree | null; r: Tree | null }
const list = (...vs: number[]): List | null =>
  vs.length === 0 ? null : { v: vs[0], next: list(...vs.slice(1)) };
`;
const SHOW_LIST = `/** @impl Show<List> */
export const showList: Show<List> = {
  show: (l) => (l.next ? l.v + "," + showList.show(l.next) : String(l.v)),
};
`;

const NAMES = ["A", "B", "C", "D", "E", "F"];

interface Case {
  source: string;
  /** Other modules it imports, by file name; transformed first, in this order. */
  files?: Record<string, string>;
  /** What a module with only a `.d.ts` exports. */
  declared?: Record<string, unknown>;
  result: unknown;
  /** How often each text occurs in the output from `result` on. */
  uses?: Record<string, number>;
  /** The most the output may be longer than the source, as a factor. */
  growth?: number;
}

/** A tree whose four children are shown by a method that takes `viaQuad` in some form. */
const showThrough = (type: string, walk: string, argument: string): Case => ({
  source: `interface Quad { v: number; a?: Quad; b?: Quad; c?: Quad; d?: Quad }
    interface Via<A> { via(o: A | undefined, S: Show<A>): string }
    interface Walk<V, A> { walk(V: V, o: A | undefined, end?: string): string }
    /** @impl Via<Quad> */
    const viaQuad: Via<Quad> = { via: (o, S) => (o === undefined ? "." : S.show(o)) };
    /** @impl Via<Quad> */
    const passQuad: Via<Quad> = { via: (o, S) => viaQuad.via(o, S) };
    /** @impl Walk<Via<Quad>, Quad> */
    const nextQuad: Walk<Via<Quad>, Quad> = { walk: (W, o) => W.via(o, showQuad) };
    /** @impl Walk<${type}, Quad> */
    const walkQuad: Walk<${type}, Quad> = { walk: ${walk} };
    /** @impl Show<Quad> */
    const showQuad: Show<Quad> = {
      show: (t) => t.v + ${["a", "b", "c", "d"]
        .map((child) => `walkQuad.walk(${argument}, t.${child})`)
        .join(" + ")},
    };
    export const result = showQuad.show({ v: 1, a: { v: 2 }, d: { v: 3, b: { v: 4 } } });`,
  result: "12......3.4......",
  growth: 2,
});

/** `showN0.show` calls `showN1.show`, and so on to the last: `length` of them. */
const showChain = (length: number): string =>
  Array.from({ length }, (_, i) => {
    const next = i + 1 < length;
    return `interface N${i} { v: number${next ? `; n: N${i + 1}` : ""} }
      /** @impl Show<N${i}> */
      const showN${i}: Show<N${i}> = { show: (x) => x.v + ${next ? `showN${i + 1}.show(x.n)` : '""'} };`;
  }).join("\n");

/** An unrelated instance named like a parameter or local of another's method. */
const OTHER_S = `interface Use<A> { use(a: A, S?: Show<A>): string }
  /** @impl Show<number> */
  const showNumber: Show<number> = { show: (n) => "n" + n };
  /** @impl Show<string> */
  const S: Show<string> = { show: (n) => "other" + n };
`;

const cases: Record<string, Case> = {
  "a call": {
    source: `${SHOW_LIST}export const result = showList.show(list(1, 2, 3, 4)!);`,
    result: "1,2,3,4",
    // The body once, and the self-call in it.
    uses: { ".next ?": 1, "showList.show(": 1 },
  },
  "a call through a function that takes the instance": {
    source: `${SHOW_LIST}const f = <A>(a: A, S: Show<A>): string => S.show(a);
      export const result = f(list(1, 2, 3)!, showList);`,
    result: "1,2,3",
  },
  "two self-calls, with a block body": {
    source: `/** @impl Eq<Tree | null> */
      const eqTree: Eq<Tree | null> = {
        equals: (a, b) => {
          if (a === null || b === null) return a === b;
          return a.v === b.v && eqTree.equals(a.l, b.l) && eqTree.equals(a.r, b.r);
        },
        notEquals: (a, b) => !eqTree.equals(a, b),
      };
      const t = (r: number): Tree => ({ v: 1, l: { v: 2, l: null, r: null }, r: { v: r, l: null, r: null } });
      export const result = [eqTree.equals(t(3), t(3)), eqTree.equals(t(3), t(4)), eqTree.notEquals(t(3), t(4))];`,
    result: [true, false, true],
  },
  "an operator": {
    source: `import "@typesugar/std/syntax/eq/ops";
      /** @impl Eq<List> */
      const eqList: Eq<List> = {
        equals: (a, b) =>
          a.v === b.v &&
          (a.next !== null && b.next !== null ? eqList.equals(a.next, b.next) : a.next == null && b.next == null),
        notEquals: (a, b) => !eqList.equals(a, b),
      };
      const x = list(1, 2, 3)!, same = list(1, 2, 3)!, other = list(1, 2, 4)!;
      export const result = [x === same, x === other, x !== other];`,
    result: [true, false, true],
  },
  "a self-call in a callback": {
    source: `interface Rose { v: number; kids: Rose[] }
      /** @impl Show<Rose> */
      const showRose: Show<Rose> = {
        show: (t) => t.v + "[" + t.kids.map((k) => showRose.show(k)).join() + "]",
      };
      export const result = showRose.show({ v: 1, kids: [{ v: 2, kids: [{ v: 3, kids: [] }] }] });`,
    result: "1[2[3[]]]",
  },
  "two instances that call each other": {
    source: `interface Even { e: Odd | null }
      interface Odd { o: Even | null }
      /** @impl Show<Even> */
      const showEven: Show<Even> = { show: (x) => "e" + (x.e ? showOdd.show(x.e) : "") };
      /** @impl Show<Odd> */
      const showOdd: Show<Odd> = { show: (x) => "o" + (x.o ? showEven.show(x.o) : "") };
      export const result = showEven.show({ e: { o: { e: { o: null } } } });`,
    result: "eoeo",
  },
  // Not recursion: the inner call is an argument, evaluated before the outer one.
  "nested calls of one method in another's body": {
    source: `interface Add<A> { add(a: A, b: A): A }
      interface Sum3<A> { sum(a: A, b: A, c: A): A }
      /** @impl Add<number> */
      const addNumber: Add<number> = { add: (a, b) => a + b };
      /** @impl Sum3<number> */
      const sumNumber: Sum3<number> = { sum: (a, b, c) => addNumber.add(addNumber.add(a, b), c) };
      export const result = sumNumber.sum(1, 2, 3);`,
    result: 6,
    uses: { "addNumber.add(": 0, "sumNumber.sum(": 0 },
  },
  "six instances that all call each other": {
    source: `${NAMES.map(
      (a) =>
        `interface ${a} { ${NAMES.filter((b) => b !== a)
          .map((b) => `${b}?: ${b}`)
          .join("; ")} }`
    ).join("\n")}
      ${NAMES.map(
        (a) => `/** @impl Show<${a}> */
      const show${a}: Show<${a}> = {
        show: (x) => "${a}" + ${NAMES.filter((b) => b !== a)
          .map((b) => `(x.${b} ? show${b}.show(x.${b}) : "")`)
          .join(" + ")},
      };`
      ).join("\n")}
      export const result = showA.show({ B: { C: { A: {} } }, F: {} });`,
    result: "ABCAF",
    growth: 10,
  },
  "itself passed to another instance's method": {
    source: `interface Fold<A> { fold(o: A | null, f: (t: A) => string): string }
      interface Via<A> { via(o: A | null, S: Show<A>): string }
      /** @impl Fold<Tree> */
      const foldTree: Fold<Tree> = { fold: (o, f) => (o === null ? "." : f(o)) };
      /** @impl Via<Tree> */
      const viaTree: Via<Tree> = { via: (o, S) => (o === null ? "." : S.show(o)) };
      /** @impl Show<Tree> */
      const showMethod: Show<Tree> = {
        show: (t) => t.v + foldTree.fold(t.l, showMethod.show) + foldTree.fold(t.r, showMethod.show),
      };
      /** @impl Show<Tree> */
      const showWhole: Show<Tree> = {
        show: (t) => t.v + viaTree.via(t.l, showWhole) + viaTree.via(t.r, showWhole),
      };
      const t: Tree = { v: 1, l: { v: 2, l: null, r: null }, r: { v: 3, l: { v: 4, l: null, r: null }, r: null } };
      export const result = [showMethod.show(t), showWhole.show(t)];`,
    result: ["12..34...", "12..34..."],
    growth: 5,
  },
  "itself in an object passed to another instance's method": {
    source: `interface Via<A> { via(o: A | null, p: { S: Show<A> }): string }
      interface Short<A> { short(o: A | null, p: { showTree: Show<A> }): string }
      /** @impl Via<Tree> */
      const viaTree: Via<Tree> = { via: (o, p) => (o === null ? "." : p.S.show(o)) };
      /** @impl Short<Tree> */
      const shortTree: Short<Tree> = { short: (o, p) => (o === null ? "." : p.showTree.show(o)) };
      /** @impl Show<Tree> */
      const showTree: Show<Tree> = {
        show: (t) => t.v + viaTree.via(t.l, { S: showTree }) + shortTree.short(t.r, { showTree }),
      };
      export const result = showTree.show({ v: 1, l: { v: 2, l: null, r: null }, r: null });`,
    result: "12...",
    growth: 5,
  },
  "itself passed to a method of a parameter": showThrough(
    "Via<Quad>",
    "(V, o) => V.via(o, showQuad)",
    "viaQuad"
  ),
  "itself passed to a parameter that is a method": showThrough(
    'Via<Quad>["via"]',
    "(V, o) => V(o, showQuad)",
    "viaQuad.via"
  ),
  "itself passed to a method read from a destructured parameter": showThrough(
    "Via<Quad>",
    "({ via }, o) => via(o, showQuad)",
    "viaQuad"
  ),
  "itself passed to a method of what a parameter returns": showThrough(
    "() => Via<Quad>",
    "(V, o) => V().via(o, showQuad)",
    "() => viaQuad"
  ),
  "itself passed to a method of a parameter passed on to a third method": showThrough(
    "Via<Quad>",
    "(V, o) => nextQuad.walk(V, o)",
    "viaQuad"
  ),
  "itself passed to a method of a parameter, beside a default parameter": showThrough(
    "Via<Quad>",
    '(V, o, end = "") => V.via(o, showQuad) + end',
    "viaQuad"
  ),
  "itself passed to a method kept in a const": showThrough(
    "Via<Quad>",
    "(V, o) => { const m = V.via; return m(o, showQuad); }",
    "viaQuad"
  ),
  "itself passed to a method that passes it on": showThrough(
    "Via<Quad>",
    "(V, o) => passQuad.via(o, showQuad)",
    "viaQuad"
  ),
  // `two` calls only `combine` and `empty`, neither of which leads to `pair`.
  "its instance passed to a method that calls others of its methods": {
    source: `interface Monoid<A> { empty(): A; combine(a: A, b: A): A; pair(a: A, b: A): A }
      interface Fold<A> { two(M: Monoid<A>, a: A, b: A): A }
      interface Use<A> { use(a: A): A }
      /** @impl Fold<number> */
      const foldNumber: Fold<number> = { two: (M, a, b) => M.combine(M.combine(M.empty(), a), b) };
      /** @impl Monoid<number> */
      const sum: Monoid<number> = {
        empty: () => 0,
        combine: (a, b) => a + b,
        pair: (a, b) => foldNumber.two(sum, a, b),
      };
      /** @impl Use<number> */
      const useNumber: Use<number> = { use: (a) => sum.pair(a, 5) };
      export const result = useNumber.use(3);`,
    result: 8,
    uses: { "sum.": 0, "foldNumber.": 0, "useNumber.": 0 },
  },
  // `S` in `viaNumber` is its parameter, not the instance that calls it back.
  "a parameter named like an instance that leads back to the method": {
    source: `interface Via<A> { via(o: A, S: Show<A>): string }
      interface Use<A> { use(a: A): string }
      /** @impl Show<number> */
      const showNumber: Show<number> = { show: (n) => "n" + n };
      /** @impl Via<number> */
      const viaNumber: Via<number> = { via: (o, S) => "v" + S.show(o) };
      /** @impl Show<string> */
      const S: Show<string> = { show: (s) => viaNumber.via(s.length, showNumber) };
      /** @impl Use<number> */
      const useNumber: Use<number> = { use: (a) => viaNumber.via(a, showNumber) };
      export const result = useNumber.use(3);`,
    result: "vn3",
    uses: { ".via(": 0 },
  },
  // `@impl` makes a `let` instance's methods known only when it is reached.
  "a method known only after the ones that call it were inlined": {
    source: `interface A { l?: B; r?: B }
      interface B { l?: A; r?: A }
      /** @impl Show<A> */
      const showA: Show<A> = {
        show: (x) => "a" + (x.l ? showB.show(x.l) : ".") + (x.r ? showB.show(x.r) : "."),
      };
      interface C { a: A }
      /** @impl Show<C> */
      const showC: Show<C> = { show: (x) => showA.show(x.a) };
      const early = (c: C) => showC.show(c);
      /** @impl Show<B> */
      let showB: Show<B> = {
        show: (x) => "b" + (x.l ? showA.show(x.l) : ".") + (x.r ? showA.show(x.r) : "."),
      };
      export const result = [early({ a: { l: {} } }), showB.show({ r: { l: {} } })];`,
    result: ["ab...", "b.ab..."],
    growth: 2,
  },
  "calls nested thirteen deep": {
    source: `${showChain(14)}
      const n = (i: number): N0 => ({ v: i, n: i < 13 ? n(i + 1) : undefined }) as unknown as N0;
      export const result = showN0.show(n(0));`,
    result: "012345678910111213",
    uses: { ".show(": 0 },
  },
  "calls that take each other's results": {
    source: `interface Cat<A> { cat(a: A, b: A): A }
      /** @impl Cat<string> */
      const C: Cat<string> = { cat: (a, b) => a + b };
      /** @impl Show<number> */
      const showNumber: Show<number> = { show: (n) => "n" + n };
      interface Row { ${NAMES.concat(NAMES.map((n) => n + n))
        .map((n) => `${n}: number`)
        .join("; ")} }
      /** @impl Show<Row> */
      const showRow: Show<Row> = {
        show: (r) => ${NAMES.concat(NAMES.map((n) => n + n)).reduceRight(
          (rest, n) => `C.cat(showNumber.show(r.${n}), ${rest})`,
          '"."'
        )},
      };
      const row = { ${NAMES.concat(NAMES.map((n) => n + n))
        .map((n, i) => `${n}: ${i}`)
        .join(", ")} };
      export const result = showRow.show(row);`,
    result: "n0n1n2n3n4n5n6n7n8n9n10n11.",
    uses: { ".show(": 0, "C.cat(": 0 },
  },
  // 2 ** 16 of the last one, if every call were inlined.
  "methods that each call the next one twice": {
    source: `interface Sum<A> { sum(a: A): number }
      /** @impl Sum<number> */
      const sum16: Sum<number> = { sum: (n) => n };
      ${Array.from(
        { length: 16 },
        (_, i) => `/** @impl Sum<number> */
      const sum${15 - i}: Sum<number> = { sum: (n) => sum${16 - i}.sum(n) + sum${16 - i}.sum(n) };`
      ).join("\n")}
      export const result = sum0.sum(1);`,
    result: 2 ** 16,
    growth: 12,
  },
  // No body names the instance: the call's argument does.
  "an instance passed to itself": {
    source: `interface Self<A> { run(self: Self<A>, a: A): string }
      interface Quad { v: number; a?: Quad; b?: Quad; c?: Quad }
      /** @impl Self<List | null> */
      const selfList: Self<List | null> = {
        run: (self, l) => (l === null ? "." : l.v + self.run(self, l.next)),
      };
      /** @impl Self<Quad | undefined> */
      const selfQuad: Self<Quad | undefined> = {
        run: (self, q) =>
          q === undefined ? "." : q.v + self.run(self, q.a) + self.run(self, q.b) + self.run(self, q.c),
      };
      /** @impl Self<Quad | undefined> */
      const throughQuad: Self<Quad | undefined> = {
        run: (self, q) => (q === undefined ? "-" : selfQuad.run(self, q.a) + selfQuad.run(self, q.b)),
      };
      export const result = [
        selfList.run(selfList, list(1, 2, 3)),
        selfQuad.run(selfQuad, { v: 1, a: { v: 2 }, c: { v: 3, b: { v: 4 } } }),
        throughQuad.run(throughQuad, { v: 1, a: { v: 2, a: { v: 3, a: { v: 4 } } } }),
      ];`,
    result: ["123.", "12....3.4....", "24---.--."],
    uses: { "=== null": 1, "self.run(": 10 },
    growth: 2,
  },
  "a function expression that calls itself by its own name": {
    source: `/** @impl Show<List> */
      const showList: Show<List> = {
        show: function self(l) { return l.v + (l.next ? self(l.next) : ""); },
      };
      export const result = showList.show(list(1, 2, 3)!);`,
    result: "123",
    uses: { "showList.show(": 1 },
  },
  "a function of another file that calls itself, where its name is another's": {
    source: `import { showList } from "./list.js";
      const go = () => "wrong";
      export const other = go;
      export const result = showList.show(list(1, 2, 3)!);`,
    files: {
      "list.ts": `${TYPES}
        function go(l: List): string { return l.v + (l.next ? go(l.next) : ""); }
        /** @impl Show<List> */
        export const showList: Show<List> = { show: go };`,
    },
    result: "123",
  },
  "a parameter, local or callback parameter named like another instance": {
    source: `${OTHER_S}
      /** @impl Use<number> */
      const byDefault: Use<number> = { use: (a, S = showNumber) => S.show(a) };
      /** @impl Use<number> */
      const byLocal: Use<number> = { use: (a) => { const S = showNumber; return S.show(a) + a; } };
      /** @impl Use<number> */
      const byCallback: Use<number> = { use: (a) => [showNumber].map((S) => S.show(a)).join() };
      export const result = [byDefault.use(1), byLocal.use(2), byCallback.use(3)];`,
    result: ["n1", "n22", "n3"],
  },
  "a local named like something a called method reads": {
    source: `interface Use<A> { use(a: A): string }
      const tag = "right";
      /** @impl Show<number> */
      const showNumber: Show<number> = { show: (n) => tag + n };
      /** @impl Use<number> */
      const useNumber: Use<number> = {
        use: (a) => { const tag = "wrong"; return showNumber.show(a) + tag.length; },
      };
      export const result = useNumber.use(3);`,
    result: "right35",
  },
  "a local named like something a method two calls down reads": {
    source: `interface Use<A> { use(a: A): string }
      const tag = "right";
      /** @impl Show<number> */
      const showNumber: Show<number> = { show: (n) => tag + n };
      /** @impl Show<string> */
      const showLength: Show<string> = { show: (s) => showNumber.show(s.length) };
      /** @impl Use<string> */
      const useString: Use<string> = {
        use: (s) => { const tag = "wrong"; return showLength.show(s) + tag.length; },
      };
      export const result = useString.use("abc");`,
    result: "right35",
  },
  "a local enum named like something a called method reads": {
    source: `interface Use<A> { use(a: A): string }
      const tag = "right";
      /** @impl Show<number> */
      const showNumber: Show<number> = { show: (n) => tag + n };
      /** @impl Use<number> */
      const useNumber: Use<number> = {
        use: (a) => { enum tag { x = 7 } return showNumber.show(a) + tag.x; },
      };
      export const result = useNumber.use(3);`,
    result: "right37",
  },
  "a parameter named like the function that a called method is": {
    source: `interface Use<A> { use(a: A, render?: (s: string) => string): string }
      function render(l: List): string { return l.v + (l.next ? render(l.next) : ""); }
      /** @impl Show<List> */
      const showList: Show<List> = { show: render };
      /** @impl Use<List> */
      const useList: Use<List> = { use: (l, render = (s) => "[" + s + "]") => render(showList.show(l)) };
      export const result = useList.use(list(1, 2, 3)!);`,
    result: "[123]",
  },
  // Its name means nothing to a body that never reads it.
  "a local named like a called method's function that doesn't call itself": {
    source: `interface Use<A> { use(a: A): string }
      /** @impl Show<number> */
      const showNumber: Show<number> = { show: function show(n) { return "n" + n; } };
      /** @impl Use<number> */
      const useNumber: Use<number> = {
        use: (a) => { const show = a > 1; return showNumber.show(a) + show; },
      };
      export const result = useNumber.use(3);`,
    result: "n3true",
    uses: { "showNumber.show(": 0 },
  },
  "an instance of another file": {
    source: `import { showList } from "./list.js";
      interface Box { l: List }
      /** @impl Show<Box> */
      const showBox: Show<Box> = { show: (b) => "<" + showList.show(b.l) + ">" };
      export const result = [showList.show(list(1, 2, 3)!), showBox.show({ l: list(4, 5)! })];`,
    files: { "list.ts": TYPES + SHOW_LIST },
    result: ["1,2,3", "<4,5>"],
    // Inlined once in the first; the call in `showBox` and the one it leaves stay.
    uses: { ".next ?": 1, "showList.show(": 2 },
  },
  "two instances of two files that call each other": {
    source: `import { showEven } from "./even.js";
      import { showOdd } from "./odd.js";
      export const result = [showEven.show({ o: { e: { o: null } } }), showOdd.show({ e: null })];`,
    files: {
      "even.ts": `import type { Show } from "@typesugar/std";
        import { showOdd, type Odd } from "./odd.js";
        export interface Even { o: Odd | null }
        /** @impl Show<Even> */
        export const showEven: Show<Even> = { show: (x) => "e" + (x.o ? showOdd.show(x.o) : "") };`,
      "odd.ts": `import type { Show } from "@typesugar/std";
        import { showEven, type Even } from "./even.js";
        export interface Odd { e: Even | null }
        /** @impl Show<Odd> */
        export const showOdd: Show<Odd> = { show: (x) => "o" + (x.e ? showEven.show(x.e) : "") };`,
    },
    result: ["eoe", "o"],
    growth: 2,
  },
  "an instance with only a declaration file": {
    source: `import { showList } from "./list.js";
      interface Box { l: List }
      /** @impl Show<Box> */
      const showBox: Show<Box> = { show: (b) => "<" + showList.show(b.l) + ">" };
      export const result = showBox.show({ l: list(1, 2)! });`,
    files: {
      "list.d.ts": `import type { Show } from "@typesugar/std";
        interface List { v: number; next: List | null }
        /** @impl Show<List> */
        export declare const showList: Show<List>;`,
    },
    declared: { showList: { show: (l: { v: number }) => `list ${l.v}` } },
    result: "<list 1>",
    uses: { "showList.show(": 1, "showBox.show(": 0 },
  },
  // A plain function's parameters are never replaced, so this is no self-call.
  "itself passed to a plain function": {
    source: `interface Cmp<A> { cmp(a: A, b: A): number; max(a: A, b: A): A }
      interface Clamp<A> { atLeast(a: A): A }
      const maxOf = (C: Cmp<number>, a: number, b: number) => (C.cmp(a, b) > 0 ? a : b);
      /** @impl Cmp<number> */
      const cmpNumber: Cmp<number> = { cmp: (a, b) => a - b, max: (a, b) => maxOf(cmpNumber, a, b) };
      /** @impl Clamp<number> */
      const clampNumber: Clamp<number> = { atLeast: (a) => cmpNumber.max(a, 5) };
      export const result = [clampNumber.atLeast(3), clampNumber.atLeast(7)];`,
    result: [5, 7],
    uses: { "cmpNumber.max(": 0, "clampNumber.atLeast(": 0 },
  },
  "itself passed to a method that passes it on and calls another of its methods": {
    source: `interface Monoid<A> { empty(): A; combine(a: A, b: A): A; all(xs: A[]): A }
      interface Fold<A> { fold(M: Monoid<A>, xs: A[]): A; via(M: Monoid<A>, xs: A[]): A }
      interface Use<A> { use(xs: A[]): A }
      /** @impl Fold<number> */
      const foldNumber: Fold<number> = {
        fold: (M, xs) => xs.reduce((a, b) => M.combine(a, b), M.empty()),
        via: (M, xs) => foldNumber.fold(M, xs),
      };
      /** @impl Monoid<number> */
      const sumNumber: Monoid<number> = {
        empty: () => 0,
        combine: (a, b) => a + b,
        all: (xs) => foldNumber.via(sumNumber, xs),
      };
      /** @impl Use<number> */
      const useNumber: Use<number> = { use: (xs) => sumNumber.all(xs) };
      export const result = useNumber.use([1, 2, 3]);`,
    result: 6,
    uses: { "sumNumber.all(": 0, "foldNumber.via(": 0, "foldNumber.fold(": 0 },
  },
  "an argument read before an effect in the method it is passed to": {
    source: `interface Get<A> { get(a: A): number }
      interface Pair<A> { pair(a: A): number[] }
      interface Run<A> { run(a: A): number[] }
      interface Box { v: number }
      const box: Box = { v: 1 };
      const bump = () => ((box.v = 2), 0);
      /** @impl Get<Box> */
      const getBox: Get<Box> = { get: (b) => b.v };
      /** @impl Pair<number> */
      const pairNumber: Pair<number> = { pair: (n) => [bump(), n] };
      /** @impl Run<Box> */
      const runBox: Run<Box> = { run: (b) => pairNumber.pair(getBox.get(b)) };
      export const result = runBox.run(box);`,
    result: [0, 1],
  },
};

let dir: string;
let program: ts.Program;
const dirOf = (name: string): string => path.join(dir, `c${Object.keys(cases).indexOf(name)}`);

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "recursive-instance-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  for (const [name, { source, files }] of Object.entries(cases)) {
    fs.mkdirSync(dirOf(name));
    for (const [file, text] of Object.entries({ ...files, "main.ts": TYPES + source })) {
      fs.writeFileSync(path.join(dirOf(name), file), text);
    }
  }
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  program = ts.createProgram(
    Object.keys(cases).map((name) => path.join(dirOf(name), "main.ts")),
    options,
    ts.createCompilerHost(options, true)
  );
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("an instance method that calls itself", () => {
  it.each(Object.keys(cases))("%s", (name) => {
    const { source, files, declared, result, uses, growth } = cases[name];
    const js = new Map<string, string>();
    let code = "";
    for (const file of [...Object.keys(files ?? {}), "main.ts"]) {
      if (file.endsWith(".d.ts")) continue;
      const fileName = path.join(dirOf(name), file);
      const output = transformCode(program.getSourceFile(fileName)!.text, { program, fileName });
      const errors = output.diagnostics.filter((d) => d.severity === "error");
      expect(errors.map((d) => d.message)).toEqual([]);
      code = output.code;
      const { outputText } = ts.transpileModule(code, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      });
      js.set(`./${path.basename(file, ".ts")}.js`, outputText);
    }

    const loaded = new Map<string, Record<string, unknown>>();
    const load = (id: string): Record<string, unknown> => {
      const text = js.get(id);
      if (text === undefined) return declared ?? {};
      let exports = loaded.get(id);
      if (!exports) {
        loaded.set(id, (exports = {}));
        new Function("exports", "require", text)(exports, load);
      }
      return exports;
    };
    expect(load("./main.js").result, code).toEqual(result);
    const use = code.slice(code.indexOf("const result"));
    for (const [text, times] of Object.entries(uses ?? {})) {
      expect(use.split(text).length - 1, `${text} in ${use}`).toBe(times);
    }
    if (growth) expect(code.length / (TYPES + source).length).toBeLessThan(growth);
  });
});
