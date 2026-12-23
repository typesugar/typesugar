//! Build Order
//! Order a monorepo's packages, and name the loop when there is one

import "typesugar/required";
import { createDigraph, detectCycles, reverseGraph, topoSort } from "@typesugar/graph";

// The "dependencies" of each package.json
const packages: Record<string, string[]> = {
  app: ["ui", "api"],
  ui: ["core"],
  api: ["core", "db"],
  db: ["core"],
  core: [],
};

const deps = createDigraph(
  Object.keys(packages),
  Object.entries(packages).flatMap(([pkg, needs]) =>
    needs.map((dep): [string, string] => [pkg, dep])
  )
);

// 👀 Check JS Output: method calls on the graph become plain function calls
const cycles = deps.detectCycles();
if (cycles.length > 0) {
  const loops = cycles.map((c) => [...c, c[0]].join(" -> "));
  throw new Error("Circular dependency: " + loops.join("; "));
}

// Edges point from a package to what it needs, so sort the reversed graph
const build = deps.reverseGraph().topoSort();
if (build.ok) console.log("Build order:", build.order.join(", "));
// Build order: core, ui, db, api, app

// Try: make core depend on "app"
