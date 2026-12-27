import { implicit, type Eq, type Implicit } from "typesugar";

/** @typeclass */
export interface GraphLike<G, N, E> {
  nodes(graph: G): Iterable<N>;
  edges(graph: G): Iterable<E>;
}

export function nodeList<G, N, E>(graph: G, GL: GraphLike<G, N, E> = implicit()): N[] {
  return [...GL.nodes(graph)];
}
export function has<G, N, E>(
  graph: G,
  node: N,
  GL: GraphLike<G, N, E> = implicit(),
  same: Eq<N> = implicit()
): boolean {
  return [...GL.nodes(graph)].some((n) => same.equals(n, node));
}
export function total<G, N, E>(
  graph: G,
  weigh: (edge: E) => number,
  GL: GraphLike<G, N, E> = implicit()
): number {
  return [...GL.edges(graph)].reduce((sum, edge) => sum + weigh(edge), 0);
}

/** An `Implicit` parameter after one that a call can't leave out. */
export declare function tag<G, N, E>(
  graph: G,
  label: unknown,
  GL?: Implicit<GraphLike<G, N, E>>
): N[];

interface Link {
  hours: number;
}
export class Links {
  constructor(readonly to: Map<number, Link>) {}
}
/** @impl */
export const linksGraph: GraphLike<Links, number, Link> = {
  nodes: (links) => links.to.keys(),
  edges: (links) => links.to.values(),
};

const links = new Links(new Map([[1, { hours: 2 }]]));

export const next: number[] = nodeList(links).map((n) => n + 1);
export const found: boolean = has(links, 1);
export const hours: number = total(links, (link) => link.hours);

export const /*!TS2322*/names: string[] = nodeList(links);
export const other: boolean = has(links, /*!TS9014*/"one");
export const missing: number = total(links, (link) => link./*!TS2339*/minutes);
export const late: number = total(links, /*!TS9014*/(date: Date) => date.getTime());
export const forgotten = () => /*!TS2554*/tag(links);
export const written = () => /*!TS9001*/nodeList<Links, string, Link>(links);
export const wider = () => nodeList<Links, number | string, Link>(links);
