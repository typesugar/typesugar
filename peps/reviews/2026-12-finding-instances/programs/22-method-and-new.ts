import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import { nodeList, type GraphLike } from "./lib/gl.js";
import { Links } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
class Walker<G, N, E> {
  constructor(
    readonly g: G,
    readonly GL: GraphLike<G, N, E> = implicit()
  ) {}
}
const w = new Walker(new Links(new Map([[1, []]])));
console.log([...w.GL.nodes(w.g)].length);
