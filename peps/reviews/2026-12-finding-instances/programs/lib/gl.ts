import type { Eq } from "@typesugar/std";
import { implicit } from "@typesugar/typeclass";
// A generic package's typeclass with the shape of graph's `GraphLike`, and one function on it.
export interface GraphLike<G, N, E> {
  nodes(g: G): Iterable<N>;
  edges(g: G): Iterable<E>;
  edgeSource(e: E): N;
}
export function nodeList<G, N, E>(g: G, GL: GraphLike<G, N, E> = implicit()): N[] {
  return [...GL.nodes(g)];
}
export function has<G, N, E>(
  g: G,
  n: N,
  GL: GraphLike<G, N, E> = implicit(),
  eq: Eq<N> = implicit()
): boolean {
  return [...GL.nodes(g)].some((m) => eq.equals(m, n));
}
/** Only the instance knows N, and nothing else in the call says it. */
export function repeats<G, N, E>(
  g: G,
  GL: GraphLike<G, N, E> = implicit(),
  eq: Eq<N> = implicit()
): number {
  const all = [...GL.nodes(g)];
  return all.filter((a, i) => all.findIndex((b) => eq.equals(a, b)) !== i).length;
}
