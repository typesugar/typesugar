/** Which errors of TypeScript `typesugar check` leaves on a method call that an instance gives. */
import { describe, expect, it } from "vitest";
import { CLI_TIMEOUT, cliProjects, found, hasBuild } from "./cli-project.js";

describe.skipIf(!hasBuild)("typesugar check, on a method that an instance gives", () => {
  const project = cliProjects();

  it(
    "gives no error where the value is narrowed to an array, and the instance is for its declared type",
    { timeout: CLI_TIMEOUT },
    async () => {
      const main = `import "typesugar/required";
import type { Eq } from "typesugar";
import "@typesugar/std/syntax/eq";
interface Bag { items: number[] }
/** @impl */ const eqBag: Eq<Bag | number[]> = { equals: () => true, notEquals: () => false };
export function same(x: Bag | number[], y: Bag | number[]): boolean {
  return Array.isArray(x) ? x.equals(y) : x.equals(y);
}
export const other = (x: number[]): boolean => x.equals(x);
void eqBag;`;
      const { output } = await project("narrowed", { "main.ts": main }).cli("check");
      expect(found(output).map((e) => e.replace(/,\d+\)/, ")"))).toEqual(["main.ts(9) TS2339"]);
    }
  );

  const errorsIn = async (name: string, files: Record<string, string>): Promise<string[]> => {
    const { output } = await project(name, files).cli("check");
    return found(output).map((e) => e.replace(/,\d+\)/, ")"));
  };

  it(
    "gives TypeScript's for a method that the value may lack",
    { timeout: CLI_TIMEOUT },
    async () => {
      const main = `import "typesugar/required";
import { extend } from "typesugar";
/** @typeclass */ interface Label<A> { label(a: A): string }
interface Note { text: string }
interface Memo extends Note { by?: string; label?(): string }
interface Entry extends Note { by?: string; label(): string }
/** @impl */ const labelNote: Label<Note> = { label: (n) => n.text };
export const is = (memo: Memo, entry: Entry) => [
  extend(memo).label(),
  extend(memo).label?.(),
  extend(entry).label(),
];
void labelNote;`;
      expect(await errorsIn("optional", { "main.ts": main })).toEqual(["main.ts(9) TS2722"]);
    }
  );

  it(
    "gives TypeScript's for a callback of the value's own method, where an instance is for a union",
    { timeout: CLI_TIMEOUT },
    async () => {
      const lib = `import "typesugar/required";
/** @typeclass */ export interface Each<A> { each(a: A, f: (n: number) => number): string }
export interface Row { [k: string]: any; name: string }
export interface Other { other: number }
/** @impl */ export const eachEither: Each<Row | Other> = { each: () => "either" };`;
      const main = `import "typesugar/required";
import { eachEither, type Other, type Row } from "./lib.js";
void eachEither;
export const own = (x: Row) => x.each((n) => n);
export const either = (x: Row | Other) => x.each((n) => n);`;
      expect(await errorsIn("callback", { "lib.ts": lib, "main.ts": main })).toEqual([
        "main.ts(4) TS7006",
      ]);
    }
  );

  it(
    "gives none for `super`, but where only a function has the method",
    { timeout: CLI_TIMEOUT },
    async () => {
      const lib = `import "typesugar/required";
export class Base { constructor(readonly n: number) {} }
/** @derive(Eq) */ export class Derived { constructor(readonly n: number) {} }
export class Own { equals(o: Own): boolean { return o === this; } }
export function twice(b: Base): number { return b.n * 2; }
import type { Eq } from "typesugar";
export type _ = Eq<string>;`;
      const main = `import "typesugar/required";
import "@typesugar/std/syntax/eq";
import type { Eq } from "typesugar";
import { Base, Derived, Own, twice } from "./lib.js";
/** @impl */ const eqBase: Eq<Base> = { equals: () => true, notEquals: () => false };
/** @extension */ function thrice(b: Base): number { return b.n * 3; }
void [eqBase, twice, thrice];
export class A extends Base { same(o: Base): boolean { return super.equals(o); } }
export class B extends Derived { same(o: Derived): boolean { return super.equals(o); } }
export class C extends Own { same(o: Own): boolean { return super.equals(o); } }
export class D extends Own { same(): boolean { return super.equals(1); } }
export class E extends Base { more(): number { return super.twice(); } }
export class F extends Base { more(): number { return super.thrice(); } }`;
      expect(await errorsIn("super", { "lib.ts": lib, "main.ts": main })).toEqual([
        "main.ts(11) TS2345",
        "main.ts(12) TS2339",
        "main.ts(13) TS2339",
      ]);
    }
  );
});
