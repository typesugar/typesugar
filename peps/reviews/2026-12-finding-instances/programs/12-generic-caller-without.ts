import "typesugar/required";
import { nodeList } from "./lib/gl.js";
import { Links } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
function size<G>(g: G): number {
  return nodeList(g).length;
}
console.log(size(new Links(new Map())));
