import type { Eq } from "@typesugar/std";
export interface Point { x: number; y: number }
/** @impl Eq<Point> */ export const eqPoint: Eq<Point> = { equals: () => true, notEquals: () => false };
export enum Color { Red, Blue }
/** @impl Eq<Color> */ export const eqColor: Eq<Color> = { equals: () => true, notEquals: () => false };
export interface Alone { x: number; y: number }
export type Sku = string & { readonly __sku: true };
/** @impl Eq<Sku> */ export const eqSku: Eq<Sku> = { equals: () => true, notEquals: () => false };
