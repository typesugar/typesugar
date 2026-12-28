// Imports the instance's module, and doesn't export the instance.
import "./links-graph.js";
import { Links } from "./links.js";
export const make = () =>
  new Links(
    new Map([
      [1, [2]],
      [2, []],
    ])
  );
