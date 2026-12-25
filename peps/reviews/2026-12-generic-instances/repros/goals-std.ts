import { type Eq, type Hash, type Ord } from "@typesugar/std";
type Tags = Set<string>;
interface Set2<A> { has(a: A): boolean }
/** @derive(Eq) */ interface Money { cents: number }
type Stock = Record<string, number>;
interface Opt { a?: Set<string> }
interface Goals {
  a: Eq<Set<string>>; b: Eq<Tags>; c: Eq<Map<string, Set<number>>>; d: Eq<Record<string, Date>>; e: Eq<Stock>;
  f: Eq<{ [sku: string]: number }>; g: Eq<Record<"x" | "y", number>>; h: Eq<string[]>; i: Eq<Array<Set<string>>>;
  j: Eq<Set<Money>>; k: Eq<Set2<string>>; l: Hash<Map<string, number[]>>; m: Ord<string[]>; n: Eq<readonly string[]>;
  o: Eq<ReadonlySet<string>>; p: Eq<Map<string, Map<string, Set<Money>>>>; q: Eq<Set<"a" | "b">>; r: Eq<[string, number]>; s: Eq<Set<string> | null>;
  t: Eq<{ x: number }>; u: Eq<Partial<Record<"x", number>>>;
}
export {};
