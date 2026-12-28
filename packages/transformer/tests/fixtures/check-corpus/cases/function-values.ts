import { implicit, type Implicit } from "typesugar";

/** @typeclass */
export interface Label<A> {
  label(a: A): string;
}
/** @impl */
export const labelNumber: Label<number> = { label: (n) => `#${n}` };

export function labelOf<A>(a: A, L: Label<A> = implicit()): string {
  return L.label(a);
}
export function isLabelled<A>(a: A, L: Label<A> = implicit()): boolean {
  return L.label(a) !== "";
}
export function fmtNum(a: number, L: Label<number> = implicit()): string {
  return L.label(a);
}
export function over(a: number, L?: Implicit<Label<number>>): string;
export function over(a: string, L?: Implicit<Label<string>>): string;
export function over(a: number | string): string {
  return String(a);
}
export function overWithout(a: number): string;
export function overWithout(a: string, L?: Implicit<Label<string>>): string;
export function overWithout(a: number | string): string {
  return String(a);
}
class Db {
  constructor(
    readonly n: number,
    readonly L: Label<number> = implicit()
  ) {}
  name(a: number, L: Label<number> = implicit()): string {
    return L.label(a + this.n);
  }
  shown(this: Db, a: number, L: Label<number> = implicit()): string {
    return L.label(a + this.n);
  }
}

type F = (a: number) => string;
declare function each(all: number[], f: F): void;
declare function pipe<A, B, C>(f: (a: A) => B, g: (b: B) => C): (a: A) => C;
interface Listener {
  (event: number): void;
}
interface Bus {
  addEventListener(name: string, listener: Listener | { handleEvent(event: number): void }): void;
}
declare const bus: Bus;
declare const algorithms: { label(a: number, L?: Implicit<Label<number>>): string };
declare let changing: typeof labelOf;
declare function wide(a: number, L?: Implicit<Label<number>>): string;
declare function wide(a: number, w: boolean, L?: Implicit<Label<number>>): string;
declare function each1(...all: F[]): void;
declare function callWith<A extends unknown[], R>(f: (...args: A) => R, ...args: A): R;
declare function debounce<A extends unknown[], R>(f: (...args: A) => R): (...args: A) => R;
declare const options: { f?: typeof fmtNum; all: Map<string, typeof fmtNum> };
declare const given: Set<F>;
declare const key: unique symbol;
declare function tag(texts: TemplateStringsArray, f: F): string;

// The function itself, in a place that says how it is called.
export const variable: F = /*!TS9018*/labelOf;
each([1], /*!TS9018*/labelOf);
export const result = (): F => /*!TS9018*/labelOf;
export const later = async (): Promise<F> => /*!TS9018*/labelOf;
export const byDefault = (f: F = /*!TS9018*/labelOf): string => f(1);
export const cast = /*!TS9018*/labelOf as F;
export const then = Promise.resolve(1).then(/*!TS9018*/labelOf);
export const member: { f: F } = { f: /*!TS9018*/labelOf };
export const shorthand: { labelOf: F } = { /*!TS9018*/labelOf };
export const element: F[] = [/*!TS9018*/labelOf];
export const patterned: Record<`on${string}`, F> = { onLabel: /*!TS9018*/labelOf };
let assigned: F | undefined;
assigned = /*!TS9018*/labelOf;
assigned ??= /*!TS9018*/labelOf;
export const last = assigned;
export const tagged = tag`${/*!TS9018*/labelOf}`;
export function* yielded(): Generator<F> {
  yield /*!TS9018*/labelOf;
  yield* [/*!TS9018*/labelOf];
}
export const generator: () => Generator<F> = function* () {
  yield /*!TS9018*/labelOf;
};
export const items: { all(): AsyncGenerator<F> } = {
  async *all() {
    yield /*!TS9018*/labelOf;
  },
};
export class Settable {
  #f: F = String;
  get f() {
    return /*!TS9018*/fmtNum;
  }
  set f(f: F) {
    this.#f = f;
  }
  g(): F {
    return this.#f;
  }
}
export const got: { f: F } = {
  get f() {
    return /*!TS9018*/fmtNum;
  },
};
export const sure: F = /*!TS9018*/options.all.get("a")!;
export const orOther: F = /*!TS9018*/options.f ?? String;
export const constrained = <T extends typeof fmtNum>(f: T): F => /*!TS9018*/f;
export const secondOverload: (a: number, w: boolean) => string = /*!TS9018*/wide;
bus.addEventListener("saved", /*!TS9018*/labelOf);
export const exported: F = /*!TS9018*/algorithms.label;
export const overloaded: F = /*!TS9018*/over;
export const typed = pipe(/*!TS9018*/labelOf<number>, (s) => s.length);
export const ownType = pipe(/*!TS9018*/fmtNum, (s) => s.length);
export const untyped = pipe(/*!TS9018*/labelOf, (s: string) => s.length);

// The place passes something else for the instance.
export const mapped = [1, 2].map(/*!TS9018*/labelOf);
export const filtered = [1, 2].filter(/*!TS9018*/isLabelled);

// A value that can change, one that needs its object, and a class.
export const changed: F = /*!TS9018*/changing;
export const parameter = (f: typeof labelOf): F => /*!TS9018*/f;
export const method: F = /*!TS9018*/new Db(1).name;
export const withThis: F = /*!TS9018*/new Db(1).shown;
export const classValue: new (n: number) => Db = /*!TS9018*/Db;

// The function is already in a value.
const table = { label: labelOf };
export const api: { label: F } = /*!TS9018*/table;
export const nested: { inner: { label: F } } = { inner: /*!TS9018*/table };
export const spread: { label: F } = { .../*!TS9018*/table };
export const cases: { label: F } = /*!TS9018*/table as { label: F };
const partial: Partial<typeof table> = table;
export const partly: Partial<{ label: F }> = /*!TS9018*/partial;
const promised = Promise.resolve(fmtNum);
export const awaited: Promise<F> = /*!TS9018*/promised;
const named = new Map([["a", fmtNum]]);
export const inMap: ReadonlyMap<string, F> = /*!TS9018*/named;
const listed = [fmtNum];
export const inArray: readonly F[] = /*!TS9018*/listed;
export const spreadArray: F[] = [.../*!TS9018*/listed];
export const spreadElement: F[] = [...[/*!TS9018*/labelOf]];
export class Box<A> {
  constructor(readonly value: A) {}
  map<B>(f: (a: A) => B): Box<B> {
    return new Box(f(this.value));
  }
}
const boxed = new Box(fmtNum);
export const unboxed: Box<F> = /*!TS9018*/boxed;
const make = () => fmtNum;
export const made: () => F = /*!TS9018*/make;
export const classes: { Db: new (n: number) => Db } = { ...{ /*!TS9018*/Db } };

export const iterated: Iterable<F> = /*!TS9018*/listed;
export const arrayLike: ArrayLike<F> = /*!TS9018*/listed;
const numbered = { 1: fmtNum, on1: fmtNum, [key]: fmtNum };
export const byNumber: Record<number, F> = /*!TS9018*/numbered;
export const byPattern: Record<`on${string}`, F> = /*!TS9018*/numbered;
export const bySymbol: { [key]: F } = /*!TS9018*/numbered;
each1(.../*!TS9018*/listed);
export class Itself {
  label = fmtNum;
  api(): { label: F } {
    return /*!TS9018*/this;
  }
}
declare const deepArray: (typeof fmtNum)[][][];
export const inArrays: F[][][] = /*!TS9018*/deepArray;
declare const deepTuple: [[[typeof fmtNum]]];
export const inTuples: [[[F]]] = /*!TS9018*/deepTuple;
declare const deepMap: Map<string, Map<string, Map<string, typeof fmtNum>>>;
export const inMaps: Map<string, Map<string, Map<string, F>>> = /*!TS9018*/deepMap;
declare const deepBox: Box<Box<Box<typeof fmtNum>>>;
export const inBoxes: Box<Box<Box<F>>> = /*!TS9018*/deepBox;
declare const rows: { on: (typeof fmtNum)[] }[][];
export const inRows: { on: F[] }[][] = /*!TS9018*/rows;

// A place that isn't one plain signature.
export const places: { (a: number): string; (a: number, b: number): string } = /*!TS9018*/fmtNum;
export const rest: (...args: [number]) => string = /*!TS9018*/fmtNum;
export const generic: <A>(a: A) => string = /*!TS9018*/labelOf;
// One that takes the function.
const use = (f: F): string => f(1);
export const taker: (f: typeof labelOf) => string = /*!TS9018*/use;

// Nothing is lost.
export const passesBoth: (a: number, w: boolean, L: Label<number>) => string = wide;
export const passesAll: (...args: [number, Label<number>]) => string = fmtNum;
export const passesAny: (...args: any[]) => unknown = fmtNum;
export const calledWith = callWith(fmtNum, 1, labelNumber) + debounce(fmtNum)(1, labelNumber);
export const looksFor: ReadonlySet<typeof fmtNum> = given;
export const condition: F = (make() ? (a: number) => String(a) : (a: number) => "" + a) satisfies F;
export const own = labelOf;
export const sameBox: Box<typeof fmtNum> = boxed;
export const checked = { f: labelOf } satisfies { f: F };
export const passes: (a: number, L: Label<number>) => string = labelOf;
export const fills: (a: number, L?: Implicit<Label<number>>) => string = labelOf;
export const without: F = overWithout;
export const replaced: { label: F } = { ...table, label: (a) => labelOf(a) };
export const written: F = (a) => labelOf(a);
export const extended = class extends Db {};
export const called: string = use((a) => labelOf(a)) + own(1) + checked.f(2);
export const unseen: unknown[] = [labelOf, table];
