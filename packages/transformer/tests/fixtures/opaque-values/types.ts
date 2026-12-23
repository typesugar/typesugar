/** An `@opaque` type for each way of writing a representation, and each way `value` can be declared for it. */
import "typesugar";
import * as geo from "./geo2.js";
import { Acc, Col, type Pt } from "./geo.js";
export { Acc, Col };
export const Origin0 = { x: 0, y: 0 };
export interface TreeN { value: number; kids: TreeN[] }
export type List<A> = readonly A[];
/** @opaque Intl.NumberFormat */
export interface QIntl { readonly value: Intl.NumberFormat }
export function QIntl(a: Intl.NumberFormat): QIntl { return a as unknown as QIntl; }
/** @opaque geo.Pt */
export interface QNs { readonly value: geo.Pt }
export function QNs(a: geo.Pt): QNs { return a as unknown as QNs; }
/** @opaque import("./geo.js").Pt */
export interface ImpT { readonly value: import("./geo.js").Pt }
export function ImpT(a: import("./geo.js").Pt): ImpT { return a as unknown as ImpT; }
/** @opaque readonly string[] */
export interface RoArr { readonly value: string[] }
export function RoArr(a: readonly string[]): RoArr { return a as unknown as RoArr; }
/** @opaque string[] */
export interface ArrRo { readonly value: readonly string[] }
export function ArrRo(a: string[]): ArrRo { return a as unknown as ArrRo; }
/** @opaque Array<string> */
export interface ArrGen { readonly value: string[] }
export function ArrGen(a: Array<string>): ArrGen { return a as unknown as ArrGen; }
/** @opaque string[] */
export interface GenArr { readonly value: Array<string> }
export function GenArr(a: string[]): GenArr { return a as unknown as GenArr; }
/** @opaque string[] */
export interface RoArrG { readonly value: ReadonlyArray<string> }
export function RoArrG(a: string[]): RoArrG { return a as unknown as RoArrG; }
/** @opaque Map<string, number> */
export interface MapRo { readonly value: ReadonlyMap<string, number> }
export function MapRo(a: Map<string, number>): MapRo { return a as unknown as MapRo; }
/** @opaque Set<string> */
export interface SetRo { readonly value: ReadonlySet<string> }
export function SetRo(a: Set<string>): SetRo { return a as unknown as SetRo; }
/** @opaque string[] */
export interface Iter { readonly value: Iterable<string> }
export function Iter(a: string[]): Iter { return a as unknown as Iter; }
/** @opaque { x: number; y: number } */
export interface Alias { readonly value: Pt }
export function Alias(a: { x: number; y: number }): Alias { return a as unknown as Alias; }
/** @opaque Pt */
export interface AliasRo { readonly value: Readonly<Pt> }
export function AliasRo(a: Pt): AliasRo { return a as unknown as AliasRo; }
/** @opaque { x: number } */
export interface RoProps { readonly value: { readonly x: number } }
export function RoProps(a: { x: number }): RoProps { return a as unknown as RoProps; }
/** @opaque -1 | 0 | 1 */
export interface Neg { readonly value: 0 | 1 | -1 }
export function Neg(a: -1 | 0 | 1): Neg { return a as unknown as Neg; }
/** @opaque -1 | 0 | 1 */
export interface NegS { readonly value: -1 | 0 | 1 }
export function NegS(a: -1 | 0 | 1): NegS { return a as unknown as NegS; }
/** @opaque string | null */
export interface Order { readonly value: null | string }
export function Order(a: string | null): Order { return a as unknown as Order; }
/** @opaque `#${string}` */
export interface TplS { readonly value: `#${string}` }
export function TplS(a: `#${string}`): TplS { return a as unknown as TplS; }
/** @opaque Record<string, number> */
export interface Rec { readonly value: { [k: string]: number } }
export function Rec(a: Record<string, number>): Rec { return a as unknown as Rec; }
/** @opaque Record<string, number> */
export interface RecS { readonly value: Record<string, number> }
export function RecS(a: Record<string, number>): RecS { return a as unknown as RecS; }
/** @opaque Record<"a" | "b", number> */
export interface RecLit { readonly value: { a: number; b: number } }
export function RecLit(a: Record<"a" | "b", number>): RecLit { return a as unknown as RecLit; }
/** @opaque Acc */
export interface Cls { readonly value: Acc }
export function Cls(a: Acc): Cls { return a as unknown as Cls; }
/** @opaque Col */
export interface Enm { readonly value: Col }
export function Enm(a: Col): Enm { return a as unknown as Enm; }
/** @opaque Date */
export interface Dt { readonly value: Date }
export function Dt(a: Date): Dt { return a as unknown as Dt; }
/** @opaque (n: number) => number */
export interface Fn { readonly value: (k: number) => number }
export function Fn(a: (n: number) => number): Fn { return a as unknown as Fn; }
/** @opaque (n?: number) => number */
export interface FnOpt { readonly value: (n?: number) => number }
export function FnOpt(a: (n?: number) => number): FnOpt { return a as unknown as FnOpt; }
/** @opaque { get(): number } */
export interface FnMeth { readonly value: { get(): number } }
export function FnMeth(a: { get(): number }): FnMeth { return a as unknown as FnMeth; }
/** @opaque { get(): number } */
export interface FnMeth2 { readonly value: { get: () => number } }
export function FnMeth2(a: { get(): number }): FnMeth2 { return a as unknown as FnMeth2; }
/** @opaque [number, string] */
export interface Tup { readonly value: [number, string] }
export function Tup(a: [number, string]): Tup { return a as unknown as Tup; }
/** @opaque [number, string] */
export interface TupRo { readonly value: readonly [number, string] }
export function TupRo(a: [number, string]): TupRo { return a as unknown as TupRo; }
/** @opaque [number, string] */
export interface TupN { readonly value: [n: number, s: string] }
export function TupN(a: [number, string]): TupN { return a as unknown as TupN; }
/** @opaque { x: number; y: number } */
export interface Wide { readonly value: { x: number } }
export function Wide(a: { x: number; y: number }): Wide { return a as unknown as Wide; }
/** @opaque string */
export interface Unk { readonly value: unknown }
export function Unk(a: string): Unk { return a as unknown as Unk; }
/** @opaque "a" | "b" */
export interface LitWide { readonly value: string }
export function LitWide(a: "a" | "b"): LitWide { return a as unknown as LitWide; }
/** @opaque keyof Pt */
export interface Keyof { readonly value: "x" | "y" }
export function Keyof(a: keyof Pt): Keyof { return a as unknown as Keyof; }
/** @opaque keyof Pt */
export interface KeyofS { readonly value: keyof Pt }
export function KeyofS(a: keyof Pt): KeyofS { return a as unknown as KeyofS; }
/** @opaque Pt["x"] */
export interface Idx { readonly value: number }
export function Idx(a: Pt["x"]): Idx { return a as unknown as Idx; }
/** @opaque Partial<Pt> */
export interface Part { readonly value: Partial<Pt> }
export function Part(a: Partial<Pt>): Part { return a as unknown as Part; }
/** @opaque { x?: number } */
export interface OptP { readonly value: { x?: number | undefined } }
export function OptP(a: { x?: number }): OptP { return a as unknown as OptP; }
/** @opaque number | undefined */
export interface Und { readonly value: number | undefined }
export function Und(a: number | undefined): Und { return a as unknown as Und; }
/** @opaque Uint8Array */
export interface Buf { readonly value: Uint8Array }
export function Buf(a: Uint8Array): Buf { return a as unknown as Buf; }
/** @opaque Promise<number> */
export interface Prom { readonly value: PromiseLike<number> }
export function Prom(a: Promise<number>): Prom { return a as unknown as Prom; }
/** @opaque typeof Origin0 */
export interface TyOf { readonly value: typeof Origin0 }
export function TyOf(a: typeof Origin0): TyOf { return a as unknown as TyOf; }
/** @opaque number - metres */
export interface Desc { readonly value: number }
export function Desc(a: number): Desc { return a as unknown as Desc; }
/** @opaque { x: number; } // point */
export interface Vd { readonly value: { x: number } }
export function Vd(a: { x: number }): Vd { return a as unknown as Vd; }
/** @opaque string & { readonly __b: "E" } */
export interface Brand { readonly value: string & { readonly __b: "E" } }
export function Brand(a: string & { readonly __b: "E" }): Brand { return a as unknown as Brand; }
/** @opaque string & { readonly __b: "E" } */
export interface Brand2 { readonly value: string }
export function Brand2(a: string & { readonly __b: "E" }): Brand2 { return a as unknown as Brand2; }
/** @opaque TreeN */
export interface Tree { readonly value: TreeN }
export function Tree(a: TreeN): Tree { return a as unknown as Tree; }
/** @opaque any */
export interface TyAny { readonly value: any }
export function TyAny(a: any): TyAny { return a as unknown as TyAny; }
/** @opaque object */
export interface Obj { readonly value: object }
export function Obj(a: object): Obj { return a as unknown as Obj; }
/** @opaque A[] */
export interface GA<A> { readonly value: readonly A[] }
export function GA<A>(a: A[]): GA<A> { return a as unknown as GA<A>; }
/** @opaque Map<K, V> */
export interface GM<K, V> { readonly value: Map<K, V> }
export function GM<K, V>(a: Map<K, V>): GM<K, V> { return a as unknown as GM<K, V>; }
/** @opaque { a: A } */
export interface GO<A> { readonly value: { readonly a: A } }
export function GO<A>(a: { a: A }): GO<A> { return a as unknown as GO<A>; }
/** @opaque A | null */
export interface GN<A> { readonly value: null | A }
export function GN<A>(a: A | null): GN<A> { return a as unknown as GN<A>; }
/** @opaque A */
export interface GC<A extends object> { readonly value: A }
export function GC<A extends object>(a: A): GC<A> { return a as unknown as GC<A>; }
/** @opaque Promise<A> */
export interface GP<A> { readonly value: Promise<Awaited<A>> }
export function GP<A>(a: Promise<A>): GP<A> { return a as unknown as GP<A>; }
/** @opaque List<A> */
export interface GAl<A> { readonly value: readonly A[] }
export function GAl<A>(a: List<A>): GAl<A> { return a as unknown as GAl<A>; }
/** @opaque List<A> */
export interface GAl2<A> { readonly value: List<A> }
export function GAl2<A>(a: List<A>): GAl2<A> { return a as unknown as GAl2<A>; }
/** @opaque geo.Box2<A> */
export interface GQ<A> { readonly value: geo.Box2<A> }
export function GQ<A>(a: geo.Box2<A>): GQ<A> { return a as unknown as GQ<A>; }
