// The code Wave 1 would emit for a type with a Set, a Map and a recursive Set, written by hand to check that it
// type-checks under --strict and gives the right answers.
import { eqMap, eqNumber, eqSet, eqString, type Eq } from "@typesugar/std";
export interface Product { name: string; tags: Set<string>; stock: Map<string, number>; sizes: Set<"s" | "m"> }
const eqSet_eqString = /*#__PURE__*/ eqSet(eqString);
const eqMap_eqString_eqNumber = /*#__PURE__*/ eqMap(eqString, eqNumber);
export namespace Product {
  export const Eq = {
    equals: (a: Product, b: Product): boolean =>
      a.name === b.name && eqSet_eqString.equals(a.tags, b.tags) &&
      eqMap_eqString_eqNumber.equals(a.stock, b.stock) && eqSet_eqString.equals(a.sizes, b.sizes),
  };
}
export interface Tree { label: string; children: Set<Tree> }
export namespace Tree {
  export const Eq = {
    equals: (a: Tree, b: Tree): boolean => a.label === b.label && eqSet_Tree.equals(a.children, b.children),
    notEquals: (a: Tree, b: Tree): boolean => !Tree.Eq.equals(a, b),
  };
}
const eqSet_Tree = /*#__PURE__*/ eqSet(Tree.Eq);
// A derive on a generic interface (Wave 3): the companion is a function.
export interface Node2<A> { value: A; next: Set<Node2<A>> }
export namespace Node2 {
  /** @impl Eq<Node2<A>> */
  export function Eq<A>(EA: Eq2<A>): Eq2<Node2<A>> {
    const self: Eq2<Node2<A>> = {
      equals: (a, b) => EA.equals(a.value, b.value) && next.equals(a.next, b.next),
      notEquals: (a, b) => !self.equals(a, b),
    };
    const next = eqSet(self);
    return self;
  }
}
type Eq2<A> = Eq<A>;
const p = (tags: string[]): Product => ({ name: "tea", tags: new Set(tags), stock: new Map([["bne", 3]]), sizes: new Set(["s"]) });
const t = (...c: Tree[]): Tree => ({ label: "x", children: new Set(c) });
const n = (value: number, ...next: Node2<number>[]): Node2<number> => ({ value, next: new Set(next) });
console.log(Product.Eq.equals(p(["hot", "black"]), p(["black", "hot"])), Product.Eq.equals(p(["hot"]), p(["cold"])));
console.log(Tree.Eq.equals(t(t(), t(t())), t(t(t()), t())), Tree.Eq.equals(t(t()), t(t(t()))));
console.log(Node2.Eq(eqNumber).equals(n(1, n(2), n(3)), n(1, n(3), n(2))), Node2.Eq(eqNumber).equals(n(1, n(2)), n(1, n(4))));
