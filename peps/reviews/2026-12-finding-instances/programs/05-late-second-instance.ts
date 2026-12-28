import "typesugar/required";
import { repeats } from "./lib/gl.js";
import { Links } from "./lib/links.js";
import { linksGraph } from "./lib/links-graph.js";
console.log(
  repeats(
    new Links(
      new Map([
        [1, [2]],
        [2, []],
      ])
    )
  )
);
