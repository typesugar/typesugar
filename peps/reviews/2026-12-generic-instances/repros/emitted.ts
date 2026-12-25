// The code the PEP proposes to emit, written by hand to check that it type-checks under --strict and gives the
// right answers. Every instance is built on first use, in the innermost scope that declares something it uses.
import { eqArray, eqMap, eqNumber, eqSet, eqString, type Eq } from "@typesugar/std";
var eqSet_eqString: Eq<Set<string>> | undefined;
var eqMap_eqString_eqNumber: Eq<Map<string, number>> | undefined;
var eqSet_Tree: Eq<Set<Tree>> | undefined;
var eqMap_eqString_Node: Eq<Map<string, Node>> | undefined;
var eqSet_eq_string_or_null: Eq<Set<string | null>> | undefined;
export interface Product { name: string; tags: Set<string>; stock: Map<string, number>; sizes: Set<"s" | "m"> }
export namespace Product {
  export const Eq = {
    equals: (a: Product, b: Product): boolean =>
      a.name === b.name && (eqSet_eqString ??= eqSet(eqString)).equals(a.tags, b.tags) &&
      (eqMap_eqString_eqNumber ??= eqMap(eqString, eqNumber)).equals(a.stock, b.stock) && (eqSet_eqString ??= eqSet(eqString)).equals(a.sizes, b.sizes),
  };
}
export interface Tree { label: string; children: Set<Tree> }
export namespace Tree {
  export const Eq = {
    equals: (a: Tree, b: Tree): boolean =>
      a.label === b.label && (eqSet_Tree ??= eqSet(Tree.Eq)).equals(a.children, b.children),
    notEquals: (a: Tree, b: Tree): boolean => !Tree.Eq.equals(a, b),
  };
}
// The advice for `type Loop = Map<string, Loop>`: a field, not `extends Map`.
export interface Node { kids: Map<string, Node> }
export namespace Node {
  export const Eq = {
    equals: (a: Node, b: Node): boolean => (eqMap_eqString_Node ??= eqMap(eqString, Node.Eq)).equals(a.kids, b.kids),
    notEquals: (a: Node, b: Node): boolean => !Node.Eq.equals(a, b),
  };
}
// A derive on a generic interface (Wave 4): the companion is a function, with one requirement for each type parameter its fields use.
type EqOf<A> = Eq<A>;
export interface Twig<A> { value: A; next: Set<Twig<A>> }
export namespace Twig {
  /** @impl Eq<Twig<A>> */
  export function Eq<A>(EA: EqOf<A>): EqOf<Twig<A>> {
    let eqSet_self: EqOf<Set<Twig<A>>> | undefined;
    const self: EqOf<Twig<A>> = {
      equals: (a, b) => EA.equals(a.value, b.value) && (eqSet_self ??= eqSet(self)).equals(a.next, b.next),
      notEquals: (a, b) => !self.equals(a, b),
    };
    return self;
  }
}
// Array fields, holes included: `every` skips them, `findIndex` doesn't.
export interface Row { cells: number[]; names: (string | null)[] }
export namespace Row {
  export const Eq = {
    equals: (a: Row, b: Row): boolean =>
      a.cells.length === b.cells.length && a.cells.findIndex((x, i) => !(x === b.cells[i])) === -1 &&
      a.names.length === b.names.length && a.names.findIndex((x, i) => !(x === b.names[i])) === -1,
  };
}
// A type inside a container that nothing fits: a function that builds the instance, called once for each container.
function eq_string_or_null(): Eq<string | null> {
  return { equals: (a, b) => a === b, notEquals: (a, b) => a !== b };
}
export interface Notes { notes: Set<string | null> }
export namespace Notes {
  export const Eq = {
    equals: (a: Notes, b: Notes): boolean => (eqSet_eq_string_or_null ??= eqSet(eq_string_or_null())).equals(a.notes, b.notes),
  };
}
// Types declared in a function: what uses them is declared there too. An interface or an alias gets a constant, a class a
// static member.
export function local(a: string, b: string): [boolean, boolean] {
  let eqSet_Local: Eq<Set<Local>> | undefined;
  interface Local { a: string }
  const Local = {
    Eq: {
      equals: (x: Local, y: Local): boolean => x.a === y.a,
      notEquals: (x: Local, y: Local): boolean => x.a !== y.a,
    },
  };
  class Point {
    constructor(public x: string) {}
    static readonly Eq = {
      equals: (p: Point, q: Point): boolean => p.x === q.x,
      notEquals: (p: Point, q: Point): boolean => p.x !== q.x,
    };
  }
  return [(eqSet_Local ??= eqSet(Local.Eq)).equals(new Set([{ a }]), new Set([{ a: b }])), Point.Eq.equals(new Point(a), new Point(b))];
}
// Eq<Set<A>> in a generic function (Wave 4).
export function same<A>(xs: Set<A>, ys: Set<A>, E: Eq<A>): boolean {
  let eqSet_E: Eq<Set<A>> | undefined;
  return (eqSet_E ??= eqSet(E)).equals(xs, ys);
}
const p = (tags: string[]): Product => ({ name: "tea", tags: new Set(tags), stock: new Map([["bne", 3]]), sizes: new Set(["s"]) });
const t = (...c: Tree[]): Tree => ({ label: "x", children: new Set(c) });
const k = (...keys: string[]): Node => ({ kids: new Map(keys.map((key) => [key, { kids: new Map() }])) });
const n = (value: number, ...next: Twig<number>[]): Twig<number> => ({ value, next: new Set(next) });
console.log("Product", Product.Eq.equals(p(["hot", "black"]), p(["black", "hot"])), Product.Eq.equals(p(["hot"]), p(["cold"])));
console.log("Tree   ", Tree.Eq.equals(t(t(), t(t())), t(t(t()), t())), Tree.Eq.equals(t(t()), t(t(t()))));
console.log("Node   ", Node.Eq.equals(k("a", "b"), k("b", "a")), Node.Eq.equals(k("a"), k("b")));
console.log("Twig   ", Twig.Eq(eqNumber).equals(n(1, n(2), n(3)), n(1, n(3), n(2))), Twig.Eq(eqNumber).equals(n(1, n(2)), n(1, n(4))));
const [zero, hole, blank]: number[][] = [[0, 1], [, 1] as number[], [undefined, 1] as unknown as number[]];
const row = (cells: number[]): Row => ({ cells, names: ["a", null] });
console.log("holes  ", Row.Eq.equals(row(hole), row(blank)), Row.Eq.equals(row(hole), row(zero)), "eqArray:", eqArray(eqNumber).equals(hole, blank), eqArray(eqNumber).equals(hole, zero), "every:", hole.every((x, i) => x === zero[i]));
console.log("Notes  ", Notes.Eq.equals({ notes: new Set(["a", null]) }, { notes: new Set([null, "a"]) }), Notes.Eq.equals({ notes: new Set(["a"]) }, { notes: new Set([null]) }));
console.log("local  ", local("a", "a"), local("a", "b"));
console.log("same   ", same(new Set([1]), new Set([1]), eqNumber), same(new Set([1]), new Set([2]), eqNumber));
