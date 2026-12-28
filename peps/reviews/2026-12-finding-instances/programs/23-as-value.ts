import "typesugar/required";
import { nodeList } from "./lib/gl.js";
import { Links } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
console.log(
  [new Links(new Map([[1, []]]))].map((g) => nodeList(g).length),
  [new Links(new Map())].map(nodeList)
);
