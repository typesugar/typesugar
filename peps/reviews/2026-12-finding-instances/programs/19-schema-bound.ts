import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import { z } from "zod";
interface Parses<S, A> {
  parse(s: S, data: unknown): A;
}
/** @impl */
export function zodParses<S extends z.ZodType>(): Parses<S, z.output<S>> {
  return { parse: (s, d) => s.parse(d) };
}
function parse<S, A>(schema: S, data: unknown, P: Parses<S, A> = implicit()): A {
  return P.parse(schema, data);
}
const User = z.object({ name: z.string() });
console.log(parse(User, { name: "Ada" }).name.toUpperCase());
