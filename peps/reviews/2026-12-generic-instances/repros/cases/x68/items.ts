import "typesugar/required";
import type { Eq } from "@typesugar/std";
export interface Item { name: string; price: number }
export const byName: Eq<Item> = { equals: (a, b) => a.name === b.name, notEquals: (a, b) => a.name !== b.name };
