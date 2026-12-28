import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import { nodeList, type GraphLike } from "./lib/gl.js";
import { Links, type Link } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
function first<G, N, E>(g: G, GL: GraphLike<G, N, E> = implicit()): N | undefined {
  return nodeList(g)[0];
}
console.log(
  first<Links, number, Link>(
    new Links(
      new Map([
        [1, [2]],
        [2, []],
      ])
    )
  )
);
