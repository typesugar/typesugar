// Which instances for string may serve a union of string literals: those that only take a value.
import type { Eq, Hash, Ord, Show, Debug, Clone, Json } from "@typesugar/std";
type Size = "s" | "m";
type Serves<TC, Goal> = TC extends Goal ? true : false;
export const eq: Serves<Eq<string>, Eq<Size>> = true;
export const hash: Serves<Hash<string>, Hash<Size>> = true;
export const ord: Serves<Ord<string>, Ord<Size>> = true;
export const show: Serves<Show<string>, Show<Size>> = true;
export const debug: Serves<Debug<string>, Debug<Size>> = true;
export const clone: Serves<Clone<string>, Clone<Size>> = false;
export const json: Serves<Json<string>, Json<Size>> = false;
