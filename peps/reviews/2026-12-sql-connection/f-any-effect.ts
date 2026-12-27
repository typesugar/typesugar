// The general form: the effect F is known only to the instance.
import pg from "pg";
import { implicit } from "@typesugar/typeclass";
interface PromiseF {
  readonly __kind__: unknown;
  readonly _: Promise<this["__kind__"]>;
}
type Kind<F, A> = F extends { readonly _: unknown } ? (F & { readonly __kind__: A })["_"] : never;
interface Monad<F> {
  pure<A>(a: A): Kind<F, A>;
  flatMap<A, B>(fa: Kind<F, A>, f: (a: A) => Kind<F, B>): Kind<F, B>;
}
interface Connection<F, C> {
  monad: Monad<F>;
  run(c: C, sql: string): Kind<F, { rows: unknown[] }>;
}
class Transactor<F> {
  constructor(readonly f: () => unknown) {}
  run<A>(a: A): Kind<F, A> {
    return this.f() as never;
  }
  static from<F, C>(c: C, on: Connection<F, C> = implicit()): Transactor<F> {
    return new Transactor(() => on.monad.pure("rows"));
  }
}
/** @impl Connection<PromiseF, pg.Client> */
export const pgClient: Connection<PromiseF, pg.Client> = {
  monad: { pure: async (a) => a, flatMap: (fa, f) => fa.then(f) } as Monad<PromiseF>,
  run: (c, sql) => c.query(sql),
};
const xa = Transactor.from(new pg.Client());
const rows: Promise<string> = xa.run("x");
console.log(await rows);
