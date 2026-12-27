// Re-export Eq and Hash so users don't need a separate @typesugar/std import
export type { Eq, Hash } from "@typesugar/std";

// Typeclasses
export type {
  SetLike,
  PersistentSetLike,
  MutableSetLike,
  MapLike,
  PersistentMapLike,
  MutableMapLike,
  Seq,
} from "./typeclasses.js";

// Data structures
export { HashSet } from "./hash-set.js";
export { HashMap } from "./hash-map.js";

// Instances
export {
  arraySeqOf,
  readonlyArraySeqOf,
  stringSeq,
  nativeSetLike,
  nativeMutableSetLike,
  readonlySetLike,
  nativeMapLike,
  nativeMutableMapLike,
  readonlyMapLike,
  hashSetLike,
  hashMutableSetLike,
  hashMapLike,
  hashMutableMapLike,
} from "./instances.js";

// Functions for any collection with the instance
export {
  sorted,
  contains,
  head,
  last,
  take,
  drop,
  union,
  intersection,
  difference,
  isSubsetOf,
  getOrElse,
  mapValues,
  filterEntries,
} from "./derived.js";

// Names from before PEP-079
export {
  arrayIterableOnce,
  arrayIterable,
  stringIterable,
  arraySeq,
  forEach,
  toArray,
  find,
  exists,
  forAll,
  count,
  sum,
  mapEntries,
  seqContains,
} from "./deprecated.js";
