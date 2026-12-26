import "typesugar/required";
import type { Eq } from "@typesugar/std";
export enum Word { Yes = "yes" }
export interface Spot { x: number; y: number }
export interface Pin { x: number; y: number }
/** @impl */ export const eqPin: Eq<Pin> = { equals: () => false, notEquals: () => true };
/** @derive(Eq) */ export interface Money { cents: number }
