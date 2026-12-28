import "typesugar/required";
import { nodeList } from "./lib/gl.js";
import { SubLinks } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
console.log(nodeList(new SubLinks(new Map([[1, [2]]]))).length);
