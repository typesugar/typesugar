import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import type { Kind, TypeFunction } from "@typesugar/type-system";
import { type Schema } from "@typesugar/validate";
import { z } from "zod";
interface ZodF extends TypeFunction {
  _: z.ZodType<this["__kind__"]>;
}
/** @impl */
export const zodSchema: Schema<ZodF> = {
  parse: (s, d) => s.parse(d),
  safeParse: () => {
    throw new Error("not needed here");
  },
};
function parse<F, A>(schema: Kind<F, A>, data: unknown, S: Schema<F> = implicit()): A {
  return S.parse<A>(schema, data);
}
const User = z.object({ name: z.string() });
console.log(parse(User, { name: "Ada" }).name.toUpperCase());
