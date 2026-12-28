/** The value a derived `Default` makes, and what a derived `Default` and `Json` give for a class. */
import { describe, it, expect } from "vitest";
import * as std from "@typesugar/std";
import {
  run,
  transformAll,
  transformErrors,
  typecheck,
  type Files,
} from "./external-types-harness.js";

const main = (code: string): Files => ({
  "main.ts": `import { derived, summon } from "typesugar";
import type { Default, Json } from "@typesugar/std";
${code}`,
});

function runs(code: string, more: Files = {}): Record<string, any> {
  const t = transformAll({ ...more, ...main(code) });
  expect(transformErrors(t)).toEqual({});
  expect(typecheck(t.code)).toEqual([]);
  return run(t.code, "main.ts", { "@typesugar/std": std });
}

const errorsOf = (code: string, more: Files = {}): string =>
  JSON.stringify(transformErrors(transformAll({ ...more, ...main(code) })));

/** What the derived `Default` for `T`, which `types` declare, makes. */
const made = (types: string): any =>
  runs(`${types}\nexport const value = summon<Default<T>>().default();`).value;

describe("a derived Default", () => {
  it("makes a value of each field's type", () => {
    expect(
      made(`enum Level { Low = "low", High = "high" }
type Sku = string & { readonly __brand: "Sku" };
interface Inner { n: number; deep: { on: boolean } }
/** @derive(Default) */ interface T {
  n: number; s: string; b: boolean; big: bigint; list: string[]; frozen: readonly number[];
  pair: [number, Inner, string?]; set: Set<string>; map: ReadonlyMap<string, number>; at: Date;
  kind: "b" | "a"; two: 2; no: false; minus: -1; level: Level; sku: Sku; id: string | number; in: Inner;
  more?: Inner; nothing: string | undefined; none: Inner | null; any: unknown;
}`)
    ).toEqual({
      n: 0,
      s: "",
      b: false,
      big: 0n,
      list: [],
      frozen: [],
      pair: [0, { n: 0, deep: { on: false } }],
      set: new Set(),
      map: new Map(),
      at: new Date(0),
      kind: "b",
      two: 2,
      no: false,
      minus: -1,
      level: "low",
      sku: "",
      id: "",
      in: { n: 0, deep: { on: false } },
      more: undefined,
      nothing: undefined,
      none: null,
      any: {},
    });
  });

  it("uses the Default of a field's type, at any depth", () => {
    expect(
      made(`interface Port { value: number }
/** @impl */ const port: Default<Port> = { default: () => ({ value: 80 }) };
/** @derive(Default) */ interface Host { name: string; port: Port }
/** @derive(Default) */ interface T { port: Port; host: Host; in: { port: Port }; both: [Port, Port] }`)
    ).toEqual({
      port: { value: 80 },
      host: { name: "", port: { value: 80 } },
      in: { port: { value: 80 } },
      both: [{ value: 80 }, { value: 80 }],
    });
  });

  it("refuses a field that it has no value for", () => {
    const refused = (field: string, more = "") =>
      errorsOf(`${more}
/** @derive(Default) */ interface T { field: ${field} }
export const value = summon<Default<T>>().default();`);
    for (const type of ["RegExp", "symbol", "never", "{ run(): void }", "{ run: () => void }"]) {
      expect(refused(type), type).toContain("TS9106");
    }
    expect(refused("{ a: 1 } | { b: 2 }")).toMatch(/TS9106.*Default for it/);
    expect(refused("Node", "interface Node { next: Node }")).toMatch(
      /TS9106.*another one of itself/
    );
  });
});

describe("a class", () => {
  const user = `class User {
  constructor(public id: number, public name: string, public born?: Date) {}
  get label() { return this.name + "#" + this.id; }
  hi(): string { return "hi " + this.label; }
}`;

  it("keeps its methods and getters in a derived Default and Json", () => {
    const { answers } = runs(`/** @derive(Default, Json) */ ${user}
const made = summon<Default<User>>().default();
const json = summon<Json<User>>();
const read = json.fromJson(JSON.parse(JSON.stringify(json.toJson(new User(1, "a", new Date(5))))));
const plain = json.fromJson({ id: 2, name: "b" });
export const answers = [
  made instanceof User, made.hi(), read instanceof User, read.hi(), read.born?.getTime(), plain.hi(), Object.keys(plain),
];`);
    expect(answers).toEqual([true, "hi #0", true, "hi a#1", 5, "hi b#2", ["id", "name"]]);
  });

  it("does so in the member of a union, and for a class of another file", () => {
    const { answers } = runs(
      `import { Circle } from "./shapes.js";
class Square { readonly kind = "square"; constructor(public side: number) {} area() { return this.side ** 2; } }
/** @derive(Json) */ type Shape = Circle | Square;
const json = summon<Json<Shape>>();
export const circle = derived<Default<Circle>>();
export const answers = [
  json.fromJson({ kind: "circle", radius: 2 }).area(), json.fromJson({ kind: "square", side: 3 }).area(),
  circle.default().area(),
];`,
      {
        "shapes.ts": `export class Circle { readonly kind = "circle"; constructor(public radius: number) {} area() { return this.radius * 3; } }`,
      }
    );
    expect(answers).toEqual([6, 9, 0]);
  });

  it("takes nothing from the JSON that isn't data", () => {
    const { answers } = runs(`/** @derive(Json) */ ${user}
const read = summon<Json<User>>().fromJson(
  JSON.parse('{ "id": 1, "name": "a", "label": "x", "__proto__": { "hi": 1 } }')
);
export const answers = [read.hi(), read.label];`);
    expect(answers).toEqual(["hi a#1", "a#1"]);
  });

  it("is an error where the file can't name the class", () => {
    const file = { "user.ts": `export ${user}` };
    const code = `import type { User } from "./user.js";
export const json = derived<Json<User>>();`;
    expect(errorsOf(code, file)).toMatch(/TS9106.*Import the class itself/);
  });
});
