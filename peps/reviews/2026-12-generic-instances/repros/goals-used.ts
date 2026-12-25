// Which parameters of a generic type its fields use (D5), and so which instances its derived function takes.
import type { Clone, Eq } from "@typesugar/std";
import type { Cell, Open, Unit } from "./scope/phantom.js";
interface Goals {
  a: Eq<Tagged<"km", number>>; // => Tagged.Eq(eqNumber) | first use
  b: Clone<Tagged<"km", number>>; // => Tagged.Clone(cloneNumber) | first use
  c: Eq<Phantom<"km">>; // => Phantom.Eq() | first use
  d: Eq<Through<"km", Date>>; // => Through.Eq(eqDate) | first use
  e: Eq<Sub<string, Date>>; // => Sub.Eq(eqString, eqDate) | first use
  f: Eq<Tree<Set<string>>>; // => Tree.Eq(eqSet(eqString)) | first use
  g: Eq<Tagged<"km", Tagged<"m", number>>>; // => Tagged.Eq(Tagged.Eq(eqNumber)) | first use
}
/** @derive(Eq, Clone) */ interface Tagged<Unit, T> { value: T } // => Eq (eqT) => value: eqT; Clone (cloneT) => value: cloneT
/** @derive(Eq) */ interface Phantom<Tag> { value: number } // => () => value: in place
/** @derive(Eq) */ interface Through<U, T> { tagged: Tagged<U, T> } // => (eqT) => tagged: Tagged.Eq(eqT)
/** @derive(Eq) */ interface Sub<T, V> extends Tagged<"km", T> { extra: V } // => (eqT, eqV) => extra: eqV, value: eqT
/** @derive(Eq) */ interface Narrowed<T> extends Tagged<"km", T | string> { value: string } // => () => value: in place
/** @derive(Eq) */ interface Lists<T> { all: T[]; by: Map<string, Set<T>>; one?: T } // => (eqT) => all: eqArray(eqT), by: eqMap(eqString, eqSet(eqT)), one: eqT
/** @derive(Eq) */ interface Tree<T> { value: T; kids: Set<Tree<T>> } // => (eqT) => value: eqT, kids: eqSet(Tree.Eq(eqT))
/** @derive(Eq) */ interface Chain<T> { next?: Chain<T>; n: number } // => () => next: Chain.Eq(), n: in place
/** @derive(Eq) */ interface Ping<T> { pong?: Pong<T> } // => (eqT) => pong: Pong.Eq(eqT)
/** @derive(Eq) */ interface Pong<T> { ping?: Ping<T>; value: T } // => (eqT) => ping: Ping.Eq(eqT), value: eqT
/** @derive(Eq) */ interface Nest<T> { value: T; next?: Nest<Set<T>> } // => next needs another Nest.Eq at each level: Eq<Nest<Set<T>>>
/** @derive(Eq) */ interface Grown<T> { next?: Grown<Set<T>>; n: number } // => () => next: Grown.Eq(), n: in place
type Const<A> = string;
/** @derive(Eq) */ interface Alias<T> { value: Const<T> } // => () => value: in place
/** @derive(Eq) */ interface Partly<T extends { id: number }> { id: T["id"] } // => no instance: Eq<T["id"]>
/** @derive(Eq) */ interface Holder<T> { unit: Unit<T>; } // => no instance: Eq<Unit<T>>
/** @impl Eq<Cell<A>> */ declare function eqCell<A>(): Eq<Cell<A>>;
/** @impl Eq<Open<A>> */ declare function eqOpen<A>(E: Eq<A>): Eq<Open<A>>;
/** @derive(Eq) */ interface Cells<T, U> { cell: Cell<T>; open: Open<U> } // => (eqU) => cell: eqCell(), open: eqOpen(eqU)
/** @derive(Eq) */ interface NotNeeded<T> { unit: Named<T> } // => no instance: Eq<Named<T>> needs Eq<T>
interface Named<A> { label: string }
/** @impl Eq<Named<A>> */ declare function eqNamed<A>(E: Eq<A>): Eq<Named<A>>;
