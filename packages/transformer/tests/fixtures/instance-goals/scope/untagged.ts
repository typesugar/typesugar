// Values without a tag, which nothing uses by itself.
import type { Eq } from "@typesugar/std";
export const helper = 1;
export interface Item { name: string; price: number }
export declare const byName: Eq<Item>;
export interface Lot { id: number }
export declare const byLot: Eq<Lot>;
/** @impl */ export declare const byId: Eq<Lot>;
