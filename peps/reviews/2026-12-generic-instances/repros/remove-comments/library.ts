import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { derived } from "typesugar";
// Built with "removeComments": which declarations still say that they are instances?
export interface Item { name: string }
export interface Lot { id: number }
/** @derive(Eq) */ export interface Money { cents: number }
/** @impl */ export const eqItem: Eq<Item> = { equals: (a, b) => a.name === b.name, notEquals: (a, b) => a.name !== b.name };
export const eqLot = derived<Eq<Lot>>();
