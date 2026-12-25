import "typesugar/required";
import type { Eq, Hash, Ord, Show, Debug, Json, Clone } from "@typesugar/std";
/** @impl Hash<string> */ export const hashCi: Hash<string> = { hash: () => 7 };
/** @impl Ord<string> */ export const ordCi: Ord<string> = { equals: () => true, notEquals: () => false, compare: () => 0 } as unknown as Ord<string>;
/** @impl Show<string> */ export const showCi: Show<string> = { show: () => "own" };
/** @impl Debug<string> */ export const debugCi: Debug<string> = { debug: () => "own" };
/** @impl Json<string> */ export const jsonCi: Json<string> = { toJson: () => "own", fromJson: () => "own" } as unknown as Json<string>;
/** @impl Clone<string> */ export const cloneCi: Clone<string> = { clone: () => "own" };
/** @derive(Eq, Hash, Ord, Show, Debug, Json, Clone) */
export interface P { name: string }
