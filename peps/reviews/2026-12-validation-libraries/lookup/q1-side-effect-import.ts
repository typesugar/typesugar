import "typesugar/required";
import "./lib-i.js";
import { implicit } from "@typesugar/typeclass";
import * as z from "zod";
import type { Output, Schema1 } from "./common.js";
function parse1<S>(s: S, d: unknown, how: Schema1<S> = implicit()): Output<S> {
  return how.run(s, d);
}
console.log(parse1(z.string(), "a"));
