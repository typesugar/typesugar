import "typesugar/required";
import { digraph, topoSortG } from "@typesugar/graph";
const g = digraph`a -> b
b -> c`;
console.log(topoSortG(g));
