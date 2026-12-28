// Option A': the fact is merged into the foreign type itself.
declare const graphTypes: unique symbol;
class Links {
  constructor(readonly to: Map<number, number[]>) {}
}
interface Links {
  readonly [graphTypes]?: { node: number };
}
type NodeOf<G> = G extends { readonly [graphTypes]?: { node: infer N } } ? N : unknown;
declare function topo<G, N = NodeOf<G>>(g: G): N[];
export const a = topo(new Links(new Map()));
class Other {
  x = 1;
}
export const none = topo(new Other());
