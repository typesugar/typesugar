/**
 * The order of a type's fields is the one its declarations write, whatever else is in the
 * program and in whatever order its files are.
 */

import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { fieldsAsWritten } from "./field-order.js";

const FILES: Record<string, string> = {
  "name.ts": `export interface HasName { surname: string; given: string }`,
  "age.ts": `export interface HasAge { years: number; id: number; months: number }`,
  // Names the checker would otherwise meet in another order first.
  "seen.ts": `export type Seen = "months" | "given" | "x" | "y" | "q" | "b" | "g" | "mid" | "high" | "low" | "age" | "surname" | "x_px";`,
  "types.ts": `import type { HasName } from "./name";
import type { HasAge } from "./age";
interface Person { id: number; surname: string; given: string; age: number }
interface NameAge extends HasName, HasAge {}
interface OwnToo extends HasName, HasAge { own: number; id: number }
interface Generic<T> { v: T; id: number; b: T; a: T }
interface Sub<T> extends Omit<Generic<T>, "id"> { own: T }
class Point { z = 1; hidden = 2; constructor(public y: number, public x: number) {} w = 3 }
type Prettify<T> = { [K in keyof T]: T[K] } & {};
type Rename<T, F, N extends string> = { [K in keyof T as K extends F ? N : K]: T[K] };
type Flags<T> = { [K in keyof T]?: boolean };
type Axis = "y" | "x";
type Key = keyof Person;
type Px = \`\${Axis}_px\`;
enum Color { Red = "r", Green = "g", Blue = "b" }
enum Size { Three = 3, One = 1, Two = 2 }
const LEVELS = ["low", "mid", "high"] as const;
type Level = (typeof LEVELS)[number];
interface Totals extends Record<Color, number> { label: string }
interface Tree { value: number; kids: Partial<Tree>; name: string }
const defaults = { retries: 1, label: "a" };
const config = { ...defaults, priority: 1, ...{ late: 1, label: "b" }, last: 1 };
const { priority, ...others } = config;
const optional = (c: boolean) => ({ id: 1, ...(c ? { score: 1, extra: 1 } : {}), rank: 1 });
const nullable = (c: boolean) => ({ id: 1, ...(c && { score: 1, extra: 1 }), rank: 1 });
type Zeroed<T, K extends keyof T> = { [P in K]: number };
type Both<A, B> = { [K in keyof (A & B)]: number };
type Keys<T> = keyof T;
type Via<T> = { [K in Keys<T>]: number };
type ByAge = Pick<Person, "age"> & Person;
type And<T, K extends keyof T> = { [P in K]: number } & {};
type AndOf<T extends Person, K extends keyof T> = { [P in K]: number } & {};
export interface Types {
  [\`retries label priority late last\`]: [typeof config, Readonly<typeof config>];
  [\`retries label late last\`]: [typeof others];
  [\`id score extra rank\`]: [
    Required<ReturnType<typeof optional>>, Required<ReturnType<typeof nullable>>,
  ];
  [\`age id surname given\`]: [ByAge, Zeroed<ByAge, keyof Person>, Via<ByAge>];
  [\`more id surname given age\`]: [Both<{ more: 1 }, Person>];
  [\`surname given years id months\`]: [
    NameAge, Partial<HasName & HasAge>, Readonly<NameAge>, Prettify<HasName & HasAge>, Flags<NameAge>,
  ];
  [\`years id months surname given\`]: [Prettify<HasAge & HasName>];
  [\`surname given years months\`]: [Omit<NameAge, "id">, Omit<HasName & HasAge, "id">];
  [\`own id surname given years months\`]: [OwnToo, Readonly<OwnToo>];
  [\`top id surname given age\`]: [Prettify<{ top: string } & Person>, { top: 1 } & Readonly<Person>];
  [\`surname given age\`]: [
    Omit<Person, "id">, Pick<Person, "age" | "given" | "surname">,
    Omit<Person, "id"> & Pick<Person, "age" | "given">, Partial<Omit<Person, "id">>,
  ];
  [\`surname given age more\`]: [Prettify<Omit<Person, "id"> & { more: 1 }>];
  [\`id surname given age\`]: [{ [K in keyof Person]: K }, { -readonly [K in keyof Person]-?: 1 }];
  [\`key surname given age\`]: [Rename<Person, "id", "key">];
  [\`get_id get_surname get_given get_age\`]: [{ [K in keyof Person as \`get_\${K}\`]: Person[K] }];
  [\`y_px x_px\`]: [{ [K in keyof Record<Axis, 1> as \`\${K}_px\`]: 1 }];
  [\`own v b a\`]: [Sub<string>, Readonly<Sub<string>>];
  [\`v b a\`]: [Omit<Sub<string>, "own">];
  [\`z y x w\`]: [Omit<Point, "hidden">];
  [\`y x\`]: [Record<Axis, 1>, Partial<Record<Axis, 1>>, { [K in Axis]: 1 }, Pick<Record<Axis, 1>, "x" | "y">];
  [\`r g b\`]: [Record<Color, 1>, Readonly<Record<Color, 1>>];
  [\`label r g b\`]: [Totals];
  [\`3 1 2\`]: [Record<Size, 1>];
  [\`p q\`]: [Omit<{ kind: 1; p: 1; q: 1 } | { kind: 2; p: 2; q: 2 }, "kind">];
  [\`value kids name\`]: [Readonly<Tree>];
}
export type Unwritten = [
  Record<"y" | "x", 1>,
  Partial<Record<"y" | "x", 1>>,
  Record<Key, 1>,
  Record<Px, 1>,
  Record<Level, 1>,
  Omit<{ kind: 1; p: 1; q: 1 } | { kind: 2; q: 2; p: 2 }, "kind">,
  And<Person, "id" | "age">,
  AndOf<ByAge, "id" | "age">,
  { [K in keyof HasName as \`get_\${K}\` | \`set_\${K}\`]: 1 },
];
export type OneLeft = Omit<Record<"y" | "x", 1>, "y">;
export type OneKnown = { x: 1 } & Record<"y" | "x", 1>;
`,
};

function read(files: Record<string, string>, order = Object.keys(files)) {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    strict: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.getSourceFile = (name, version) => {
    const text = files[name.replace(/^\/src\//, "")];
    return text ? ts.createSourceFile(name, text, version, true) : getSourceFile(name, version);
  };
  host.fileExists = (name) => name.replace(/^\/src\//, "") in files || fileExists(name);
  host.directoryExists = undefined; // `/src` is only here.
  const program = ts.createProgram(
    order.map((f) => `/src/${f}`),
    options,
    host
  );
  expect(ts.getPreEmitDiagnostics(program).map((d) => d.messageText)).toEqual([]);
  const checker = program.getTypeChecker();
  const exported = new Map(
    checker
      .getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile("/src/types.ts")!)!)
      .map((s) => [s.name, checker.getDeclaredTypeOfSymbol(s)])
  );
  return { checker, exported };
}

describe("the order fields are written in", () => {
  it.each([
    ["as they are", Object.keys(FILES)],
    ["the other way round", Object.keys(FILES).reverse()],
    ["with other names seen first", ["seen.ts", "age.ts", "types.ts", "name.ts"]],
  ])("is that of the declarations, with the files %s", (_name, order) => {
    const { checker, exported } = read(FILES, order);
    const elements = (type: ts.Type) => checker.getTypeArguments(type as ts.TypeReference);
    for (const row of exported.get("Types")!.getProperties()) {
      for (const type of elements(checker.getTypeOfSymbol(row))) {
        const { fields, unwritten } = fieldsAsWritten(checker, type);
        const text = checker.typeToString(type);
        expect([text, fields.map((f) => f.name).join(" ")]).toEqual([text, row.name]);
        expect([text, unwritten.length]).toEqual([text, 0]);
        expect(new Set(fields)).toEqual(new Set(type.getProperties()));
      }
    }
    for (const type of elements(exported.get("Unwritten")!)) {
      const { unwritten } = fieldsAsWritten(checker, type);
      expect([checker.typeToString(type), unwritten.length]).not.toContain(0);
    }
    for (const name of ["OneLeft", "OneKnown"]) {
      const { fields, unwritten } = fieldsAsWritten(checker, exported.get(name)!);
      expect([name, fields[0].name, unwritten.length]).toEqual([name, "x", 0]);
    }
  });

  it("is found once for each type, however many it is made of", () => {
    // Without that, each level would take twice as long as the one before.
    const levels = Array.from({ length: 40 }, (_, i) =>
      i === 0
        ? "interface L0 { b: 1; a: 1; gone: 1 }"
        : `interface L${i} extends Omit<L${i - 1}, "gone"> { f${i}: 1; gone: 1 }`
    );
    const last = "export type Last = Omit<L39, 'gone'> & Pick<L38, 'a' | 'b'>;";
    const { checker, exported } = read({ "types.ts": [...levels, last].join("\n") });
    const { fields, unwritten } = fieldsAsWritten(checker, exported.get("Last")!);
    const own = Array.from({ length: 39 }, (_, i) => `f${39 - i}`);
    expect(fields.map((f) => f.name)).toEqual([...own, "b", "a"]);
    expect(unwritten).toEqual([]);
  });
});
