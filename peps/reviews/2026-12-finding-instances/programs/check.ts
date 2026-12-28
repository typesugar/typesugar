import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import { z } from "zod";
import { nodeList, has, repeats } from "./lib/gl.js";
import { Links } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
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
const User = z.object({ name: z.string(), age: z.number().optional() });
const links = new Links(
  new Map([
    [1, [2]],
    [2, []],
  ])
);
export const ok1: number[] = nodeList(links);
export const ok2: { name: string; age?: number } = parse(User, {});
export const ok3: number = repeats(links);
// Wrong, from here.
export const bad1: string[] = nodeList(links);
export const bad2: { nope: number } = parse(User, {});
export const bad3 = has(links, "one");
export const bad4 = nodeList(links).map((n) => n.nope);
