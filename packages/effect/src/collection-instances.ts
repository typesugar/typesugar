/**
 * `@typesugar/collections`' typeclasses for Effect's `HashSet`, `HashMap` and `Chunk`.
 *
 * Elements and keys are compared by Effect's `Equal`, as in Effect's own functions.
 *
 * A type has two, such as `effectSetLike` and `effectPersistentSetLike`, because an
 * instance isn't found for the typeclass that its own one extends (PEP-073's Wave 5
 * changes that).
 *
 * @module
 */

import type {
  MapLike,
  PersistentMapLike,
  PersistentSetLike,
  Seq,
  SetLike,
} from "@typesugar/collections";
import { Chunk, HashMap, HashSet, Option } from "effect";

// `satisfies`, not an annotation: an annotated constant counts as an instance that lacks its `@impl` tag.
const set = {
  has: HashSet.has,
  size: HashSet.size,
  withItems: (_s, items) => HashSet.fromIterable(items),
  add: HashSet.add,
  remove: HashSet.remove,
} satisfies PersistentSetLike<HashSet.HashSet<any>, any>;

/** @impl */
export function effectSetLike<K>(): SetLike<HashSet.HashSet<K>, K> {
  return set;
}

/** @impl */
export function effectPersistentSetLike<K>(): PersistentSetLike<HashSet.HashSet<K>, K> {
  return set;
}

const map = {
  get: (m, k) => Option.getOrUndefined(HashMap.get(m, k)),
  has: HashMap.has,
  size: HashMap.size,
  withEntries: (_m, entries) => HashMap.fromIterable(entries),
  set: HashMap.set,
  remove: HashMap.remove,
} satisfies PersistentMapLike<HashMap.HashMap<any, any>, any, any>;

/** @impl */
export function effectMapLike<K, V>(): MapLike<HashMap.HashMap<K, V>, K, V> {
  return map;
}

/** @impl */
export function effectPersistentMapLike<K, V>(): PersistentMapLike<HashMap.HashMap<K, V>, K, V> {
  return map;
}

const chunk = {
  length: Chunk.size,
  // `Chunk.get` can throw for a fraction.
  nth: (s, index) =>
    Number.isInteger(index) ? Option.getOrUndefined(Chunk.get(s, index)) : undefined,
} satisfies Seq<Chunk.Chunk<any>, any>;

/**
 * For `Chunk<A>`, and for `NonEmptyChunk<A>`, which `Chunk.make` returns.
 * @impl
 */
export function chunkSeqOf<S extends Chunk.Chunk<any>>(): Seq<S, Chunk.Chunk.Infer<S>> {
  return chunk;
}
