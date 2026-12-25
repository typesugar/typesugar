import "typesugar/required";
import type { ParCombine } from "@typesugar/std";
import { par } from "@typesugar/std/syntax/do";
import { type TypeFunction } from "@typesugar/type-system";
// `par:` through a tag on a type constructor, written as `effect` writes it today and with a type function in both places.
class Old<T> {
  constructor(readonly value: T) {}
  static all = <A, B>(all: [Old<A>, Old<B>]): Old<[A, B]> => new Old([all[0].value, all[1].value]);
  static map = <A, B>(fa: Old<A>, f: (a: A) => B): Old<B> => new Old(f(fa.value));
}
class New<T> {
  constructor(readonly value: T) {}
  static all = <A, B>(all: [New<A>, New<B>]): New<[A, B]> => new New([all[0].value, all[1].value]);
  static map = <A, B>(fa: New<A>, f: (a: A) => B): New<B> => new New(f(fa.value));
}
interface _OldTag { readonly _tag: "Old" }
interface NewF extends TypeFunction { readonly __kind__: unknown; readonly _: New<this["__kind__"]> }
/**
 * @impl ParCombine<Old>
 * @do-methods map=map all=all style=static receiver=Old
 */
export const parOld: ParCombine<_OldTag> = { all: (xs: any) => Old.all(xs), map: (x: any, f: any) => Old.map(x, f) };
/**
 * @impl ParCombine<NewF>
 * @do-methods map=map all=all style=static receiver=New
 */
export const parNew: ParCombine<NewF> = { all: (xs: any) => New.all(xs), map: (x: any, f: any) => New.map(x, f) };
const o = par: { a << new Old(1); b << new Old(2); } yield: a + b;
const n = par: { a << new New(1); b << new New(2); } yield: a + b;
console.log("par:", o.value, n.value);
