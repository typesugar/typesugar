// Option B: the other types are members of the instance (Rust, Scala).
import { z } from "zod";
interface GraphLike<G> {
  readonly Node?: unknown;
  readonly Edge?: unknown;
  nodes(g: G): Iterable<NonNullable<this["Node"]>>;
}
type NodeIn<GL> = GL extends { readonly Node?: infer N } ? N : never;
class Links {
  constructor(readonly to: Map<number, number[]>) {}
}
declare const linksGraph: GraphLike<Links> & { readonly Node?: number };
declare function topo<G, GL extends GraphLike<G>>(g: G, GL?: GL): NodeIn<GL>[];
export const a0 = topo(new Links(new Map()));
export const a1 = topo(new Links(new Map()), linksGraph);
interface MapLike<M> {
  readonly Key?: unknown;
  readonly Val?: unknown;
}
declare function nativeMapLike<K, V>(): MapLike<Map<K, V>> & {
  readonly Key?: K;
  readonly Val?: V;
  get(m: Map<K, V>, k: K): V;
};
declare function keys<M, ML extends MapLike<M>>(
  m: M,
  ML?: ML
): ML extends { readonly Key?: infer K } ? K[] : never;
declare const m: Map<string, Date>;
export const b1 = keys(m, nativeMapLike());
export const b2 = keys(m, nativeMapLike<string, Date>());
