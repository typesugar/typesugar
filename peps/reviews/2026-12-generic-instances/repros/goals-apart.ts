// A type inside a container that nothing fits is taken apart, as a field is. All of these but `None` compile on 0.5.0.
import type { Clone, Eq, Json } from "@typesugar/std";
enum Color { Red, Blue }
/** @derive(Eq) */ interface Cells { cells: (string | null)[] } // => cells: in place
/** @derive(Eq) */ interface Rows { rows: [string, number, boolean, string][] } // => rows: in place
/** @derive(Eq) */ interface Union { ids: (string | number)[] } // => ids: in place
/** @derive(Clone) */ interface Colors { colors: Color[] } // => colors: in place
/** @derive(Json) */ interface Sizes { sizes: ("s" | "m")[] } // => sizes: in place
/** @derive(Eq) */ interface None { sets: Set<string | null> } // => sets: eqSet(in place)
interface Money { amount: number }
/** @derive(Eq) */ interface Order { lines: Money[] } // => no instance: Eq<Money[]> needs Eq<Money>
/** @derive(Json) */ interface Lines { lines: Money[]; by: Map<string, Money> } // => lines: in place, by: jsonMap(jsonString, in place)
/** @impl Json<Map<K, V>> */ declare function jsonMap<K, V>(K: Json<K>, V: Json<V>): Json<Map<K, V>>;
