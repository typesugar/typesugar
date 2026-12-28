//! Types from an Instance
//! An instance says what a call gives, and TypeScript knows it

import "typesugar/required";
import { type Eq, implicit } from "typesugar";

// The typeclass has two types: a graph, and the type of its nodes.
/** @typeclass */
interface GraphLike<G, N> {
  nodes(graph: G): readonly N[];
}

// A class that knows nothing of graphs, as one from a library would:
class Roads {
  constructor(readonly from: Record<string, number>) {}
}

// Its instance is the only place that says a node is a string.
/** @impl */
const roadsGraph: GraphLike<Roads, string> = {
  nodes: (roads) => Object.keys(roads.from),
};

function nodeList<G, N>(graph: G, GL: GraphLike<G, N> = implicit()): readonly N[] {
  return GL.nodes(graph);
}

// `E` is for the type that `GL` brings.
function has<G, N>(
  graph: G,
  node: N,
  GL: GraphLike<G, N> = implicit(),
  E: Eq<N> = implicit()
): boolean {
  return GL.nodes(graph).some((n) => E.equals(n, node));
}

const roads = new Roads({ Brisbane: 910, Sydney: 880 });

// 👀 Check JS Output: the call is nodeList(roads, roadsGraph), and gives strings
console.log(nodeList(roads).map((city) => city.toUpperCase()));
console.log("has Sydney:", has(roads, "Sydney"));

// Try: has(roads, 5). The error says that roadsGraph has a string there.
