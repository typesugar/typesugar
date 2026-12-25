import type { Eq } from "@typesugar/std";
export interface Point { x: number; y: number }
/** @impl */ export declare const eqPoint: Eq<Point>;
export interface Alone { x: number; y: number }
export enum Color { Red, Blue }
/** @impl */ export declare const eqColor: Eq<Color>;
export type Sku = string & { readonly __sku: true };
/** @impl */ export declare const eqSku: Eq<Sku>;
