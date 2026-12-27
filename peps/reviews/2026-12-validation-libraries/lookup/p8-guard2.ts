import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import * as z from "zod";
import * as ss from "superstruct";
import { type Output, type Settled, type Schema, type Schema1, type Std } from "./common.js";
const user = z.object({ name: z.string() });
function parse<S, A = Output<S>>(s: S, d: unknown, how: Schema<S, A> = implicit()): Settled<A> {
  return how.run(s, d) as Settled<A>;
}
function parse1<S>(s: S, d: unknown, how: Schema1<S> = implicit()): Output<S> {
  return how.run(s, d);
}
const go = (s: Std, d: unknown): any => {
  const r = s["~standard"].validate(d);
  if (r instanceof Promise || r.issues) throw new Error("bad");
  return r.value;
};
const g = (x: unknown): x is string => typeof x === "string";
/** @impl */ export function i<A>(): Schema<(x: unknown) => x is A, A> {
  return {
    run: (s, d) => {
      if (s(d)) return d;
      throw new Error("no");
    },
  };
}
console.log(parse(g, "a"));
