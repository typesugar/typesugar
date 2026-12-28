import { implicit, type Implicit as I } from "./sugar";
export interface Show<A> {
  show(a: A): string;
}
export interface Foldable<G, N, E> {
  fold(g: G): [N, E];
}
export const numShow: Show<number> = { show: String };
export function f<A>(a: A, S: I<Show<A>> = implicit()) {
  return S.show(a);
}
export const obj = {
  m<A>(a: A, S: I<Show<A>> = implicit()) {
    return S.show(a);
  },
  C: class {
    x = 1;
  },
};
export const K = class {
  m<A>(a: A, S: I<Show<A>> = implicit()) {
    return S.show(a);
  }
};
export class Q {
  o = {
    m<A>(a: A, S: I<Show<A>> = implicit()) {
      return S.show(a);
    },
  };
  mk() {
    return {
      m<A>(a: A, S: I<Show<A>> = implicit()) {
        return S.show(a);
      },
    };
  }
}
export namespace N {
  export const o = {
    m<A>(a: A, S: I<Show<A>> = implicit()) {
      return S.show(a);
    },
  };
}
const key = "kk" as const;
export const comp = { [key]: <A>(a: A, S: I<Show<A>> = implicit()) => S.show(a) };
export const sat = (<A>(a: A, S: I<Show<A>> = implicit()) => S.show(a)) satisfies Function;
export const cond =
  Math.random() > 1
    ? {
        m<A>(a: A, S: I<Show<A>> = implicit()) {
          return S.show(a);
        },
      }
    : { z: 1 };
export const arr = [<A>(a: A, S: I<Show<A>> = implicit()) => S.show(a)];
function inner<A>(a: A) {
  return (S: I<Show<A>> = implicit()) => S.show(a);
}
export const inst = inner(1);
export const instU = inner(1 as number | string);
export function pre<A>(S: I<Show<A>> = implicit(), a: A) {
  return S.show(a);
}
export function topo<G, N, E>(g: G, F: I<Foldable<G, N, E>> = implicit()): [N, E] {
  return F.fold(g);
}
declare const FF: Foldable<string, number, boolean>;
export const t: [number, boolean] = topo("x", FF);
export const fx: string = f(1, numShow);
export function inner2<A>(a: A, S: I<Show<A>>) {
  const back: Show<A> = S;
  const fwd: I<Show<A>> = back;
  return [back, fwd];
}
f(1, { show: (n) => n.toFixed() });
