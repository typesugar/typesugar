import "typesugar/required";
import { nodeList } from "./lib/gl.js";
import { Links } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
const links = new Links(
  new Map([
    [1, [2]],
    [2, []],
  ])
);
const nodes = nodeList(links);
console.log(nodes.map((n) => n + 1));
