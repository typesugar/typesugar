import "typesugar/required";
import { repeats, nodeList } from "./lib/gl.js";
import { Links, type Link } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
const links = new Links(
  new Map([
    [1, [2]],
    [2, []],
  ])
);
console.log(
  repeats<Links, number, Link>(links),
  nodeList<Links, number, Link>(links).map((n) => n + 1)
);
