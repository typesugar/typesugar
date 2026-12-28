import type { GraphLike } from "./gl.js";
import { Links, type Link } from "./links.js";
/** @impl */
export const linksGraph: GraphLike<Links, number, Link> = {
  nodes: (g) => g.to.keys(),
  *edges(g) {
    for (const [src, ds] of g.to) for (const dst of ds) yield { src, dst };
  },
  edgeSource: (e) => e.src,
};
