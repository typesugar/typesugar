import "typesugar/required";
import type { Clone, Eq, Json } from "@typesugar/std";
enum Color { Red, Blue }
/** @derive(Eq) */ export interface Cells { cells: (string | null)[] }
/** @derive(Eq) */ export interface Rows { rows: [string, number, boolean, string][] }
/** @derive(Eq) */ export interface Union { ids: (string | number)[] }
/** @derive(Clone) */ export interface Colors { colors: Color[] }
/** @derive(Json) */ export interface Sizes { sizes: ("s" | "m")[] }
