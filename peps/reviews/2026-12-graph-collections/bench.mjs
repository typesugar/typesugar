// Usage: node bench.mjs   CPU time per call (not wall time: the machine is shared), arms interleaved, median of rounds.
import * as O from "./out/old.mjs";
import * as N from "./out/new.mjs";
const n = 1000;
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const nodes = Array.from({ length: n }, (_, i) => ({ id: "n" + i }));
const edges = [];
for (let i = 0; i < 5000; i++) {
  const a = Math.floor(rnd() * (n - 1)),
    b = a + 1 + Math.floor(rnd() * (n - a - 1));
  edges.push({ from: "n" + a, to: "n" + b, weight: 1 + Math.floor(rnd() * 9) });
}
const g = { nodes, edges, directed: true };
const adj = {
  adj: new Map(
    Array.from({ length: n }, (_, i) => [
      i,
      edges.filter((e) => e.from === "n" + i).map((e) => +e.to.slice(1)),
    ])
  ),
};
const adjEdges = [];
for (const [src, ds] of adj.adj) for (const dst of ds) adjEdges.push({ src, dst });
const base = { nodes: (g) => g.adj.keys(), edges: () => adjEdges, isDirected: () => true };
const oldAdj = {
  ...base,
  successors: (g, x) => g.adj.get(x) ?? [],
  edgeSource: (e) => e.src,
  edgeTarget: (e) => e.dst,
};
const newAdj = {
  ...base,
  successors: (g) => (x) => g.adj.get(x) ?? [],
  edgeSource: (_, e) => e.src,
  edgeTarget: (_, e) => e.dst,
};
const { eqString: es, hashString: hs, eqNumber: en, hashNumber: hn, ordNumber: on } = N.std;
const mon = { empty: () => 0, combine: (a, b) => a + b };
const oS = [O.std.eqString, O.std.hashString],
  nS = [N.graph.graphLike, es, hs],
  nW = [N.graph.weightedGraphLike, es, hs, mon, on];
const A = new Set(Array.from({ length: 2000 }, (_, i) => i)),
  B = new Set(Array.from({ length: 2000 }, (_, i) => i + 1000));
const M = new Map([...A].map((i) => [i, i]));
const xs = [...A].map((i) => (i * 7919) % 2000);
const oc = O.coll,
  nc = N.coll;
const oHS = () => {
    const s = new oc.HashSet(en, hn);
    for (const i of A) s.add(i);
    return s;
  },
  nHS = () => {
    const s = new nc.HashSet(en, hn);
    for (const i of A) s.add(i);
    return s;
  };
const oh = oHS(),
  nh = nHS();
const oSL = oc.nativeSetLike(),
  oMSL = oc.nativeMutableSetLike(),
  nSL = nc.nativeSetLike();
const cases = {
  "Graph: topoSort": [() => O.graph.topoSort(g), () => N.graph.topoSort(g, ...nS)],
  "Graph: bfs": [() => O.graph.bfs(g, "n0"), () => N.graph.bfs(g, "n0", ...nS)],
  "Graph: shortestPath": [
    () => O.graph.shortestPath(g, "n0", "n999"),
    () => N.graph.shortestPath(g, "n0", "n999", ...nS),
  ],
  "Graph: dijkstra": [
    () => O.graph.dijkstra(g, "n0", "n999"),
    () => N.graph.dijkstra(g, "n0", "n999", ...nW),
  ],
  "Graph: stronglyConnectedComponents": [
    () => O.graph.stronglyConnectedComponents(g),
    () => N.graph.stronglyConnectedComponents(g, ...nS),
  ],
  "own type: topoSort": [
    () => O.graph.topoSortG(adj, oldAdj, en, hn),
    () => N.graph.topoSort(adj, newAdj, en, hn),
  ],
  "own type: shortestPath": [
    () => O.graph.shortestPathG(adj, 0, 999, oldAdj, en, hn),
    () => N.graph.shortestPath(adj, 0, 999, newAdj, en, hn),
  ],
  "Set: union": [
    () => oc.union(A, B, oSL, oMSL),
    () => nc.union(A, B, nSL),
    () => new Set([...A, ...B]),
  ],
  "Set: intersection": [
    () => oc.intersection(A, B, oSL, oMSL),
    () => nc.intersection(A, B, nSL),
    () => {
      const r = new Set();
      for (const k of A) if (B.has(k)) r.add(k);
      return r;
    },
  ],
  "HashSet: union with itself": [
    () => oc.union(oh, oh, oc.hashSetLike(en, hn), oc.hashMutableSetLike(en, hn)),
    () => nc.union(nh, nh, nc.hashSetLike()),
  ],
  "Map: filterEntries": [
    () => oc.filterEntries(M, (k) => k % 2 === 0, oc.nativeMapLike(), oc.nativeMutableMapLike()),
    () => nc.filterEntries(M, (k) => k % 2 === 0, nc.nativeMapLike()),
    () => {
      const r = new Map();
      for (const [k, v] of M) if (k % 2 === 0) r.set(k, v);
      return r;
    },
  ],
  "Map: mapValues": [
    () => oc.mapValues(M, (v) => v + 1, oc.nativeMapLike(), oc.nativeMutableMapLike()),
    () => nc.mapValues(M, (v) => v + 1, nc.nativeMapLike()),
    () => {
      const r = new Map();
      for (const [k, v] of M) r.set(k, v + 1);
      return r;
    },
  ],
  "Array: sorted": [
    () => oc.sorted(xs, oc.arraySeqOf(), on),
    () => nc.sorted(xs, on),
    () => [...xs].sort(on.compare),
  ],
};
const time = (f, k) => {
  const t = process.cpuUsage();
  for (let i = 0; i < k; i++) f();
  const u = process.cpuUsage(t);
  return (u.user + u.system) / k;
};
const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
// BENCH=graph|own|coll runs one group; each fits the quick lane.
const ROUNDS = 11,
  SLICE = 15000;
const only =
  { graph: /^Graph/, own: /^own/, coll: /^(Set|HashSet|Map|Array)/ }[process.env.BENCH] ?? /./;
console.log(
  "µs of CPU per call, median of " + ROUNDS + " rounds\ncase | HEAD | PEP-079 | new/old | by hand"
);
for (const [name, fs] of Object.entries(cases)) {
  if (!only.test(name)) continue;
  const k = fs.map((f) => {
    time(f, 20);
    return Math.max(1, Math.round(SLICE / time(f, 20)));
  });
  const r = fs.map(() => []);
  for (let i = 0; i < ROUNDS; i++)
    for (let j = 0; j < fs.length; j++) {
      const a = (i + j) % fs.length;
      r[a].push(time(fs[a], k[a]));
    }
  const m = r.map(med);
  console.log(
    [name, m[0].toFixed(1), m[1].toFixed(1), (m[1] / m[0]).toFixed(2), m[2]?.toFixed(1) ?? ""].join(
      " | "
    )
  );
}
