import "typesugar/required";
import { nodeList, type GraphLike } from "./lib/gl.js";
type Adjacency = Map<string, string[]>;
/** @impl */
export const adjacencyGraph: GraphLike<Adjacency, string, [string, string]> = {
  nodes: (g) => g.keys(),
  *edges(g) {
    for (const [a, bs] of g) for (const b of bs) yield [a, b];
  },
  edgeSource: (e) => e[0],
};
const viaAlias: Adjacency = new Map([["a", ["b"]]]);
const plain = new Map([["a", ["b"]]]);
console.log(nodeList(viaAlias).length, nodeList(plain).length);
