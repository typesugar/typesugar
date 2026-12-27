import type { Eq } from "@typesugar/std";
/** @derive(Eq) */ export interface Money { cents: number }
export enum Color { Red, Blue }
export enum Word { Yes = "yes" }
export interface Spot { x: number; y: number }
export interface Pin { x: number; y: number }
/** @impl */ export declare const eqPin: Eq<Pin>;
