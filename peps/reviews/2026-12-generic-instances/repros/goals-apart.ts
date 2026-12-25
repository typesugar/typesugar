// The second open question. A type below a field that nothing fits: all of these but `None` compile on 0.5.0.
import type { Clone, Eq, Json } from "@typesugar/std";
enum Color { Red, Blue }
/** @derive(Eq) */ interface Cells { cells: (string | null)[] } // => no instance: Eq<(string | null)[]> needs Eq<string | null> // taken apart => cells: in place
/** @derive(Eq) */ interface Rows { rows: [string, number, boolean, string][] } // => no instance: Eq<[string, number, boolean, string][]> needs Eq<[string, number, boolean, string]> // taken apart => rows: in place
/** @derive(Eq) */ interface Union { ids: (string | number)[] } // => no instance: Eq<(string | number)[]> needs Eq<string | number> // taken apart => ids: in place
/** @derive(Clone) */ interface Colors { colors: Color[] } // => no instance: Clone<Color[]> needs Clone<Color> // taken apart => colors: in place
/** @derive(Json) */ interface Sizes { sizes: ("s" | "m")[] } // => no instance: Json<("s" | "m")[]> needs Json<"s" | "m"> // taken apart => sizes: in place
/** @derive(Eq) */ interface None { sets: Set<string | null> } // => no instance: Eq<Set<string | null>> needs Eq<string | null> // taken apart => sets: eqSet(in place)
interface Money { amount: number }
/** @derive(Eq) */ interface Order { lines: Money[] } // => no instance: Eq<Money[]> needs Eq<Money>
