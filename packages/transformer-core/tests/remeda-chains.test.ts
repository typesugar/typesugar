/**
 * Chains of remeda's functions as methods: the lines that a user writes first, each run. A line works, or its
 * last call is left as written with a warning, because remeda's declaration doesn't say in a form that
 * typesugar reads what the value is (docs/guides/extension-methods.md).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as ts from "typescript";

import "@typesugar/macros";

import { transformCode } from "../src/transform.js";

/**
 * The functions as remeda 2.60 declares them, in its order. The types that they name are shorter here,
 * and of the same form: a conditional type is one here too.
 */
const REMEDA = `
type IterableContainer<T = unknown> = readonly T[] | readonly [];
type ReorderedArray<T extends IterableContainer> = { -readonly [P in keyof T]: T[number] };
type NonEmptyArray<T> = [T, ...T[]];
type ArrayCallback<T extends IterableContainer = IterableContainer, R = unknown> = (value: T[number], index: number, data: T) => R;
type ArrayTypePredicate<T extends IterableContainer, S> = (value: T[number], index: number, data: T) => value is S;
type CompareFunction<T = unknown> = (a: T, b: T) => number;
type Comparable = string | number | bigint | boolean | null | undefined | { [Symbol.toPrimitive]: (hint: string) => string | number | bigint | boolean | null | undefined };
type Projection<T> = (x: T) => Comparable;
type OrderRule<T = unknown> = Projection<T> | readonly [projection: Projection<T>, direction: "asc" | "desc"];
type OrderRules<T = unknown> = Readonly<NonEmptyArray<OrderRule<T>>>;
type NTuple<T, N extends number, Result extends unknown[] = []> = Result["length"] extends N ? Result : NTuple<T, N, [...Result, T]>;
type Chunk<T extends IterableContainer, N extends number> = T extends readonly [] ? [] : number extends N ? NonEmptyArray<T[number]>[] : [...NTuple<T[number], N>[], NTuple<T[number], N> | NonEmptyArray<T[number]>];
type First<T extends IterableContainer> = T extends unknown ? T extends readonly [infer Head, ...unknown[]] ? Head : T[number] | undefined : never;
type Drop<T extends IterableContainer, N extends number> = N extends 0 ? [...T] : T extends readonly [unknown, ...infer Rest] ? Rest : T[number][];
type Deduped<T extends IterableContainer> = T extends readonly [] ? [] : T extends readonly [infer Head, ...infer Rest] ? [Head, ...Rest[number][]] : T[number][];
type Not<T extends boolean> = T extends true ? false : true;
type FilteredArray<T extends IterableContainer, Condition, IsNegated extends boolean = false> = T extends unknown ? (IsNegated extends true ? Exclude<T[number], Condition> : Extract<T[number], Condition>)[] : never;
type NonRefinedFilteredArray<T extends IterableContainer, IsItemIncluded extends boolean> = boolean extends IsItemIncluded ? T[number][] : IsItemIncluded extends true ? [...T] : [];
type BoundedPartial<T> = string extends keyof T ? T : Partial<T>;
type KeysOfUnion<T> = T extends unknown ? keyof T : never;
type OmitFromArray<T, Keys extends readonly PropertyKey[]> = T extends unknown ? { [P in Exclude<keyof T, Keys[number]>]: T[P] } : never;
type PickFromArray<T, Keys extends readonly PropertyKey[]> = T extends unknown ? { [P in Extract<keyof T, Keys[number]>]: T[P] } : never;

export declare function sortBy<T extends IterableContainer>(...sortRules: OrderRules<T[number]>): (data: T) => ReorderedArray<T>;
export declare function sortBy<T extends IterableContainer>(data: T, ...sortRules: OrderRules<T[number]>): ReorderedArray<T>;
export declare function sort<T extends IterableContainer>(data: T, comparator: CompareFunction<T[number]>): ReorderedArray<T>;
export declare function sort<T extends IterableContainer>(comparator: CompareFunction<T[number]>): (data: T) => ReorderedArray<T>;
export declare function chunk<T extends IterableContainer, N extends number>(data: T, size: N): Chunk<T, N>;
export declare function chunk<N extends number>(size: N): <T extends IterableContainer>(data: T) => Chunk<T, N>;
export declare function first<T extends IterableContainer>(data: T): First<T>;
export declare function first(): <T extends IterableContainer>(data: T) => First<T>;
export declare function take<T extends IterableContainer>(data: T, n: number): T[number][];
export declare function take(n: number): <T extends IterableContainer>(data: T) => T[number][];
export declare function drop<T extends IterableContainer, N extends number>(data: T, n: N): Drop<T, N>;
export declare function drop<N extends number>(n: N): <T extends IterableContainer>(data: T) => Drop<T, N>;
export declare function uniqueBy<T extends IterableContainer>(data: T, keyFunction: ArrayCallback<T>): Deduped<T>;
export declare function uniqueBy<T extends IterableContainer>(keyFunction: ArrayCallback<T>): (data: T) => Deduped<T>;
export declare function groupBy<T, Key extends PropertyKey = PropertyKey>(data: readonly T[], callbackfn: ArrayCallback<readonly T[], Key | undefined>): BoundedPartial<Record<Key, NonEmptyArray<T>>>;
export declare function groupBy<T, Key extends PropertyKey = PropertyKey>(callbackfn: ArrayCallback<readonly T[], Key | undefined>): (data: readonly T[]) => BoundedPartial<Record<Key, NonEmptyArray<T>>>;
export declare function partition<T extends IterableContainer, Condition>(data: T, predicate: ArrayTypePredicate<T, Condition>): [FilteredArray<T, Condition>, FilteredArray<T, Condition, true>];
export declare function partition<T extends IterableContainer, IsItemIncluded extends boolean>(data: T, predicate: ArrayCallback<T, IsItemIncluded>): [NonRefinedFilteredArray<T, IsItemIncluded>, NonRefinedFilteredArray<T, Not<IsItemIncluded>>];
export declare function partition<T extends IterableContainer, Condition>(predicate: ArrayTypePredicate<T, Condition>): (data: T) => [FilteredArray<T, Condition>, FilteredArray<T, Condition, true>];
export declare function partition<T extends IterableContainer, IsItemIncluded extends boolean>(predicate: ArrayCallback<T, IsItemIncluded>): (data: T) => [NonRefinedFilteredArray<T, IsItemIncluded>, NonRefinedFilteredArray<T, Not<IsItemIncluded>>];
export declare function omit<T, const Keys extends readonly KeysOfUnion<T>[]>(keys: Keys): (data: T) => OmitFromArray<T, Keys>;
export declare function omit<T, const Keys extends readonly KeysOfUnion<T>[]>(data: T, keys: Keys): OmitFromArray<T, Keys>;
export declare function pick<T extends object, const Keys extends readonly KeysOfUnion<T>[]>(keys: Keys): (data: T) => PickFromArray<T, Keys>;
export declare function pick<T extends object, const Keys extends readonly KeysOfUnion<T>[]>(data: T, keys: Keys): PickFromArray<T, Keys>;
`;

type Row = Record<string, unknown>;
const RUNTIME = {
  sortBy: (data: Row[], by: (x: Row) => number) => [...data].sort((a, b) => by(a) - by(b)),
  sort: (data: Row[], compare: (a: Row, b: Row) => number) => [...data].sort(compare),
  chunk: (data: Row[], size: number) =>
    data.flatMap((_, i) => (i % size === 0 ? [data.slice(i, i + size)] : [])),
  first: (data: Row[]) => data[0],
  take: (data: Row[], n: number) => data.slice(0, n),
  drop: (data: Row[], n: number) => data.slice(n),
  uniqueBy: (data: Row[], by: (x: Row) => unknown) =>
    data.filter((x, i) => data.findIndex((other) => by(other) === by(x)) === i),
  groupBy: (data: Row[], by: (x: Row) => string) => Object.groupBy(data, by),
  partition: (data: Row[], is: (x: Row) => boolean) => [
    data.filter(is),
    data.filter((x) => !is(x)),
  ],
  omit: (data: Row, keys: string[]) =>
    Object.fromEntries(Object.entries(data).filter(([key]) => !keys.includes(key))),
  pick: (data: Row, keys: string[]) => Object.fromEntries(keys.map((key) => [key, data[key]])),
};

const HEAD = `import { ${Object.keys(RUNTIME).join(", ")} } from "remeda";
interface User { id: number; name: string; age: number; tags: string[] }
const users: User[] = [
  { id: 1, name: "ann", age: 3, tags: ["x"] },
  { id: 2, name: "bob", age: 1, tags: ["y", "z"] },
  { id: 3, name: "cy", age: 2, tags: [] },
];
const sorted = users.sortBy((u) => u.age);
const later = users.sortBy((u) => u.age).slice(1);
`;

const ann = { id: 1, name: "ann", age: 3, tags: ["x"] };
const bob = { id: 2, name: "bob", age: 1, tags: ["y", "z"] };
const cy = { id: 3, name: "cy", age: 2, tags: [] };

/** A line, and what it is; or, for one with a warning, the call that is left as written. */
const LINES: readonly (readonly [line: string, value: { is: unknown } | { warns: string }])[] = [
  ["users.sortBy((u) => u.age).slice(1).chunk(2)", { is: [[cy, ann]] }],
  ["[3, 1, 2].sortBy((n) => n).slice(1).chunk(2)", { is: [[2, 3]] }],
  ["users.sortBy((u) => u.age).filter((u) => u.age > 1).uniqueBy((u) => u.age)", { is: [cy, ann] }],
  ["users.sortBy((u) => u.age).map((u) => u.name).take(2)", { is: ["bob", "cy"] }],
  ["users.sortBy((u) => u.age).slice().reverse().take(1)[0].name", { is: "ann" }],
  [
    "users.uniqueBy((u) => u.age).filter((u) => u.id > 1).sortBy((u) => u.age).map((u) => u.name)",
    { is: ["bob", "cy"] },
  ],
  ["users.take(2).slice(1).chunk(1)", { is: [[bob]] }],
  ["users.drop(1).slice(0).take(1)", { is: [bob] }],
  ["users.partition((u) => u.age > 1)[0].take(1)", { warns: "take" }],
  ["users.partition((u) => u.age > 1)[1].sortBy((u) => u.id)", { warns: "sortBy" }],
  ["sorted.slice(1).chunk(2)", { is: [[cy, ann]] }],
  ["later.uniqueBy((u: User) => u.id)", { is: [cy, ann] }],
  ["Object.keys(users.groupBy((u) => u.name)).take(1)", { is: ["ann"] }],
  [`users.groupBy((u) => u.name)["ann"]!.take(1)`, { warns: "take" }],
  ["users.sortBy((u) => u.age).concat(users).uniqueBy((u) => u.id)", { is: [bob, cy, ann] }],
  ["users.sortBy((u) => u.age).flatMap((u) => u.tags).take(2)", { is: ["y", "z"] }],
  ["users.chunk(2)[0].take(1)", { warns: "take" }],
  ["users.chunk(2).map((c) => c.length).take(1)", { warns: "take" }],
  ["users.chunk(2)[0]!.sortBy((u) => u.age)[0].name", { warns: "sortBy" }],
  [`users.first()!.pick(["id"])`, { warns: "pick" }],
  ["users.first()!.tags.take(1)", { warns: "take" }],
  ["users.sortBy((u) => u.age).first()!.tags.take(1)", { warns: "take" }],
  [`users[0].omit(["id"]).tags.take(1)`, { warns: "take" }],
  ["users.sortBy((u) => u.age)[0].tags.take(1)", { warns: "take" }],
  [`users.sortBy((u) => u.age)[0].pick(["name"])`, { warns: "pick" }],
  [`users.drop(1)[0]!.pick(["name"])`, { warns: "pick" }],
  [`users.take(1)[0].pick(["name"])`, { warns: "pick" }],
  // It is the array's own `sort`, which sorts `users` for the lines after it.
  ["users.sort((a, b) => a.age - b.age).take(1)[0].name", { is: "bob" }],
  // With what the guide says to write.
  [`(users.first() as User).pick(["id"])`, { is: { id: 2 } }],
  ["(users.chunk(2)[0] as User[]).take(1)", { is: [bob] }],
];

describe.each([
  ["imported by name", ""],
  // The same functions, found a second time.
  ["and as a namespace", `import * as R from "remeda";\n`],
])("chains of remeda's functions, %s", (_, imports) => {
  /** What became of each line: its value, or the messages of it. */
  let found: { value?: unknown; error?: unknown; messages: string[] }[];

  beforeAll(() => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "remeda-chains-")));
    try {
      const lib = path.join(dir, "node_modules/remeda");
      fs.mkdirSync(lib, { recursive: true });
      fs.writeFileSync(
        path.join(lib, "package.json"),
        `{ "name": "remeda", "types": "index.d.ts" }`
      );
      fs.writeFileSync(path.join(lib, "index.d.ts"), REMEDA);
      const fileName = path.join(dir, "main.ts");
      const text = `${imports}${HEAD}${LINES.map(([line], i) => `export const line${i} = () => ${line};`).join("\n")}\n`;
      fs.writeFileSync(fileName, text);
      const program = ts.createProgram([fileName], {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        noEmit: true,
        types: [],
      });
      expect(
        program.getSemanticDiagnostics(program.getSourceFile(path.join(lib, "index.d.ts")))
      ).toEqual([]);
      const { code, diagnostics } = transformCode(text, { program, fileName });
      const { outputText } = ts.transpileModule(code, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      });
      const lines: Record<string, () => unknown> = {};
      new Function("exports", "require", outputText)(lines, () => RUNTIME);
      const first = `${imports}${HEAD}`.split("\n").length - 1;
      const source = program.getSourceFile(fileName)!;
      found = LINES.map((_, i) => {
        const messages = diagnostics
          .filter(({ start }) => source.getLineAndCharacterOfPosition(start).line === first + i)
          .map(({ message }) => message);
        try {
          return { value: lines[`line${i}`](), messages };
        } catch (error) {
          return { error, messages };
        }
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(LINES.map(([line, expected], i) => ({ line, expected, i })))(
    "$line",
    ({ expected, i }) => {
      const { value, error, messages } = found[i];
      if ("is" in expected) {
        expect({ value, error, messages }).toEqual({ value: expected.is, messages: [] });
      } else {
        expect(messages).toEqual([expect.stringContaining(`'${expected.warns}'`)]);
        expect(String(error)).toContain(`${expected.warns} is not a function`);
      }
    }
  );
});
