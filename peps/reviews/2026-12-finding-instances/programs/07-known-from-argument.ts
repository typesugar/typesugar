import "typesugar/required";
import { has } from "./lib/gl.js";
import { Links } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
console.log(
  has(
    new Links(
      new Map([
        [1, [2]],
        [2, []],
      ])
    ),
    1
  )
);
