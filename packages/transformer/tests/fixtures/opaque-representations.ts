/**
 * `@opaque` types over representations of every shape, for
 * `opaque-representations.test.ts`: the declarations, an argument for the
 * constructor `W` (`_t` is their module), what is read of the result `v`,
 * and the value that gives.
 */
export type Representation = [name: string, declarations: string, argument: string, read: string, value: unknown];

/** The module `./shared.js` that some of them import. */
export const SHARED = `export interface Stats { s: number }
export namespace geo {
  export interface Pt { x: number }
  export enum Col { Red = 1, Blue }
}
`;

export const REPRESENTATIONS: Representation[] = [
  ["g_iface_obj", `export interface User { id: string; name: string }
export interface Env<P extends object> { payload: P }
/** @opaque Env<User> */
export interface W { readonly value: Env<User> }
export function W(a: Env<User>): W { return a as unknown as W; }`, `{ payload: { id: "1", name: "n" } }`, `v.value.payload.name`, "n"],
  ["g_iface_id", `export interface User { id: string; name: string }
export interface Env<P extends { id: string }> { payload: P; at: number }
/** @opaque Env<User> */
export interface W { readonly value: Env<User> }
export function W(a: Env<User>): W { return a as unknown as W; }`, `{ payload: { id: "1", name: "n" }, at: 1 }`, `v.value.payload.name`, "n"],
  ["g_iface_none", `export interface User { id: string; name: string }
export interface Env<P> { payload: P }
/** @opaque Env<User> */
export interface W { readonly value: Env<User> }
export function W(a: Env<User>): W { return a as unknown as W; }`, `{ payload: { id: "1", name: "n" } }`, `v.value.payload.name`, "n"],
  ["g_iface_ro", `export interface User { id: string; name: string }
export interface St<P> { state: Readonly<P> }
/** @opaque St<User> */
export interface W { readonly value: St<User> }
export function W(a: St<User>): W { return a as unknown as W; }`, `{ state: { id: "1", name: "n" } }`, `v.value.state.name`, "n"],
  ["g_iface_and", `export interface Row<T> { row: T & { id: string } }
/** @opaque Row<{ name: string }> */
export interface W { readonly value: Row<{ name: string }> }
export function W(a: Row<{ name: string }>): W { return a as unknown as W; }`, `{ row: { id: "1", name: "n" } }`, `v.value.row.name`, "n"],
  ["g_iface_part", `export interface User { id: string; name: string }
export interface St<P> { state: Partial<P> }
/** @opaque St<User> */
export interface W { readonly value: St<User> }
export function W(a: St<User>): W { return a as unknown as W; }`, `{ state: { id: "1", name: "n" } }`, `v.value.state.name`, "n"],
  ["g_iface_idx", `export interface Schema { data: object }
export interface St<P extends Schema> { s: P["data"] }
export interface US { data: { name: string } }
/** @opaque St<US> */
export interface W { readonly value: St<US> }
export function W(a: St<US>): W { return a as unknown as W; }`, `{ s: { name: "n" } }`, `v.value.s.name`, "n"],
  ["g_iface_alias", `export interface User { id: string; name: string }
export interface Env<P extends object> { payload: P }
export type UE = Env<User>
/** @opaque UE */
export interface W { readonly value: UE }
export function W(a: UE): W { return a as unknown as W; }`, `{ payload: { id: "1", name: "n" } }`, `v.value.payload.name`, "n"],
  ["g_iface_aliasv", `export interface User { id: string; name: string }
export interface Env<P extends object> { payload: P }
export type UE = Env<User>
/** @opaque Env<User> */
export interface W { readonly value: UE }
export function W(a: Env<User>): W { return a as unknown as W; }`, `{ payload: { id: "1", name: "n" } }`, `v.value.payload.name`, "n"],
  ["g_class", `export interface User { id: string; name: string }
export class Store<S extends object> { constructor(public state: S) {} get(): S { return this.state; } }
/** @opaque Store<User> */
export interface W { readonly value: Store<User> }
export function W(a: Store<User>): W { return a as unknown as W; }`, `new _t.Store({ id: "1", name: "n" })`, `v.value.state.name`, "n"],
  ["g_class_priv", `export interface User { id: string; name: string }
export class Store<S extends object> { constructor(private state: S) {} get(): S { return this.state; } }
/** @opaque Store<User> */
export interface W { readonly value: Store<User> }
export function W(a: Store<User>): W { return a as unknown as W; }`, `new _t.Store({ id: "1", name: "n" })`, `v.value.get().name`, "n"],
  ["g_talias", `export interface User { id: string; name: string }
export type Env<P extends object> = { payload: P }
/** @opaque Env<User> */
export interface W { readonly value: Env<User> }
export function W(a: Env<User>): W { return a as unknown as W; }`, `{ payload: { id: "1", name: "n" } }`, `v.value.payload.name`, "n"],
  ["g_own", `export interface Env<P extends object> { payload: P }
/** @opaque Env<A> */
export interface W<A extends object> { readonly value: Env<A> }
export function W<A extends object>(a: Env<A>): W<A> { return a as unknown as W<A>; }`, `{ payload: { id: "1", name: "n" } }`, `v.value.payload.name`, "n"],
  ["g_nested", `export interface User { id: string; name: string }
export interface Node<P extends object> { data: P; next: Node<P> | null }
/** @opaque Node<User> */
export interface W { readonly value: Node<User> }
export function W(a: Node<User>): W { return a as unknown as W; }`, `{ data: { id: "1", name: "n" }, next: null }`, `v.value.data.name`, "n"],
  ["g_arr", `export interface User { id: string; name: string }
export interface Page<P extends object> { items: P[]; first: P }
/** @opaque Page<User> */
export interface W { readonly value: Page<User> }
export function W(a: Page<User>): W { return a as unknown as W; }`, `{ items: [{ id: "1", name: "n" }], first: { id: "1", name: "n" } }`, `v.value.first.name`, "n"],
  ["g_union", `export interface User { id: string; name: string }
export interface Env<P extends object> { payload: P }
/** @opaque Env<User> | null */
export interface W { readonly value: Env<User> | null }
export function W(a: Env<User> | null): W { return a as unknown as W; }`, `{ payload: { id: "1", name: "n" } } as _t.Env<_t.User> | null`, `v.value!.payload.name`, "n"],
  ["g_in_arr", `export interface User { id: string; name: string }
export interface Env<P extends object> { payload: P }
/** @opaque Env<User>[] */
export interface W { readonly value: Env<User>[] }
export function W(a: Env<User>[]): W { return a as unknown as W; }`, `[{ payload: { id: "1", name: "n" } }]`, `v.value[0].payload.name`, "n"],
  ["g_in_lit", `export interface User { id: string; name: string }
export interface Env<P extends object> { payload: P }
/** @opaque { e: Env<User> } */
export interface W { readonly value: { e: Env<User> } }
export function W(a: { e: Env<User> }): W { return a as unknown as W; }`, `{ e: { payload: { id: "1", name: "n" } } }`, `v.value.e.payload.name`, "n"],
  ["g_ext", `export interface User { id: string; name: string }
export interface Base<P extends object> { payload: P }
export interface Env<Q extends object> extends Base<Q> { n: number }
/** @opaque Env<User> */
export interface W { readonly value: Env<User> }
export function W(a: Env<User>): W { return a as unknown as W; }`, `{ payload: { id: "1", name: "n" }, n: 1 }`, `v.value.payload.name`, "n"],
  ["g_default", `export interface User { id: string; name: string }
export interface Env<P extends object = User> { payload: P }
/** @opaque Env */
export interface W { readonly value: Env }
export function W(a: Env): W { return a as unknown as W; }`, `{ payload: { id: "1", name: "n" } }`, `v.value.payload.name`, "n"],
  ["g_fnprop", `export interface User { id: string; name: string }
export interface Env<P extends object> { get: () => P }
/** @opaque Env<User> */
export interface W { readonly value: Env<User> }
export function W(a: Env<User>): W { return a as unknown as W; }`, `{ get: () => ({ id: "1", name: "n" }) }`, `v.value.get().name`, "n"],
  ["g_weakmap", `/** @opaque WeakMap<Date, string> */
export interface W { readonly value: WeakMap<Date, string> }
export function W(a: WeakMap<Date, string>): W { return a as unknown as W; }`, `new WeakMap<Date, string>()`, `v.value.get(new Date())`, undefined],
  ["g_custev", `/** @opaque PromiseSettledResult<Date>[] */
export interface W { readonly value: PromiseSettledResult<Date>[] }
export function W(a: PromiseSettledResult<Date>[]): W { return a as unknown as W; }`, `[]`, `v.value.length`, 0],
  ["g_union_c", `export interface Ok<T extends object> { ok: true; data: T }
export interface Err { ok: false }
/** @opaque Ok<Date> | Err */
export interface W { readonly value: Ok<Date> | Err }
export function W(a: Ok<Date> | Err): W { return a as unknown as W; }`, `{ ok: true, data: new Date(5) } as _t.Ok<Date> | _t.Err`, `v.value.ok`, true],
  ["n_same", `/** @opaque number */
export interface Num { readonly value: number }
export function Num(n: number): Num { return n as unknown as Num; }
/** @opaque Num */
export interface W { readonly value: Num }
export function W(a: Num): W { return a as unknown as W; }`, `_t.Num(3)`, `v.value.value`, 3],
  ["n_deep", `/** @opaque number */
export interface Num { readonly value: number }
export function Num(n: number): Num { return n as unknown as Num; }
/** @opaque Num */
export interface W { readonly value: number }
export function W(a: Num): W { return a as unknown as W; }`, `_t.Num(3)`, `v.value`, 3],
  ["n_under", `/** @opaque number */
export interface Num { readonly value: number }
export function Num(n: number): Num { return n as unknown as Num; }
/** @opaque number */
export interface W { readonly value: Num }
export function W(a: Num): W { return a as unknown as W; }`, `_t.Num(3)`, `v.value.value`, 3],
  ["n_box", `/** @opaque A */
export interface Box<A> { readonly value: A }
export function Box<A>(n: A): Box<A> { return n as unknown as Box<A>; }
/** @opaque Box<string> */
export interface W { readonly value: Box<string> }
export function W(a: Box<string>): W { return a as unknown as W; }`, `_t.Box("s")`, `v.value.value`, "s"],
  ["n_box2", `/** @opaque A */
export interface Box<A> { readonly value: A }
export function Box<A>(n: A): Box<A> { return n as unknown as Box<A>; }
/** @opaque Box<string> */
export interface W { readonly value: string }
export function W(a: Box<string>): W { return a as unknown as W; }`, `_t.Box("s")`, `v.value`, "s"],
  ["n_null", `/** @opaque number */
export interface Num { readonly value: number }
export function Num(n: number): Num { return n as unknown as Num; }
/** @opaque Num | null */
export interface W { readonly value: Num | null }
export function W(a: Num | null): W { return a as unknown as W; }`, `_t.Num(3) as _t.Num | null`, `v.value!.value`, 3],
  ["n_optnum", `/** @opaque number */
export interface Num { readonly value: number }
export function Num(n: number): Num { return n as unknown as Num; }
/** @opaque Num | null */
export interface W { readonly value: number | null }
export function W(a: Num | null): W { return a as unknown as W; }`, `_t.Num(3) as _t.Num | null`, `v.value`, 3],
  ["n_ext", `/** @opaque number */
export interface Num { readonly value: number }
export function Num(n: number): Num { return n as unknown as Num; }
/** @opaque Num */
export interface W extends Num { readonly unit?: "m" }
export function W(a: Num): W { return a as unknown as W; }`, `_t.Num(3)`, `v.value`, 3],
  ["n_extnum", `/** @opaque number */
export interface Num { readonly value: number }
export function Num(n: number): Num { return n as unknown as Num; }
/** @opaque number */
export interface W extends Num { readonly unit?: "m" }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["o_sig", `export interface Sig<A> { value: A; sub(f: () => void): void }
/** @opaque Sig<A> */
export interface W<A> { readonly value: Sig<A> }
export function W<A>(a: Sig<A>): W<A> { return a as unknown as W<A>; }`, `{ value: 3, sub() {} } as _t.Sig<number>`, `v.value.value`, 3],
  ["o_sigro", `export interface Sig<A> { value: A; n: number }
/** @opaque Sig<A> */
export interface W<A> { readonly value: Readonly<Sig<A>> }
export function W<A>(a: Sig<A>): W<A> { return a as unknown as W<A>; }`, `{ value: 3, n: 1 } as _t.Sig<number>`, `v.value.n`, 1],
  ["o_sigc", `export interface Sig<A> { value: A; n: number }
/** @opaque Sig<number> */
export interface W { readonly value: { value: number; n: number } }
export function W(a: Sig<number>): W { return a as unknown as W; }`, `{ value: 3, n: 1 }`, `v.value.n`, 1],
  ["o_input", `/** @opaque HTMLInputElement */
export interface W { readonly value: HTMLInputElement }
export function W(a: HTMLInputElement): W { return a as unknown as W; }`, `{ value: "x", id: "i" } as HTMLInputElement`, `v.value.id`, "i"],
  ["o_node", `export interface Leaf { value: unknown; kids: Leaf[] }
/** @opaque Leaf */
export interface W { readonly value: Readonly<Leaf> }
export function W(a: Leaf): W { return a as unknown as W; }`, `{ value: 1, kids: [] }`, `v.value.kids.length`, 0],
  ["o_anyv", `export interface Leaf { value: any; kids: Leaf[] }
export type Leaf2 = Leaf
/** @opaque Leaf */
export interface W { readonly value: Leaf2 }
export function W(a: Leaf): W { return a as unknown as W; }`, `{ value: 1, kids: [] }`, `v.value.kids.length`, 0],
  ["o_iter", `/** @opaque IteratorResult<number> */
export interface W { readonly value: IteratorResult<number> }
export function W(a: IteratorResult<number>): W { return a as unknown as W; }`, `{ done: false, value: 3 } as IteratorResult<number>`, `v.value.done`, false],
  ["o_money", `export type Money = { value: number; cur: string }
/** @opaque Money */
export interface W { readonly value: Readonly<Money> }
export function W(a: Money): W { return a as unknown as W; }`, `{ value: 3, cur: "A" }`, `v.value.cur`, "A"],
  ["o_sigcls", `export class Sig<A> { constructor(public value: A) {} }
/** @opaque Sig<Date> */
export interface W { readonly value: Date }
export function W(a: Sig<Date>): W { return a as unknown as W; }`, `new _t.Sig(new Date(5))`, `v.value.getTime()`, 5],
  ["o_sigclsc", `export class Sig<A extends object> { constructor(public value: A) {} }
/** @opaque Sig<Date> */
export interface W { readonly value: Date }
export function W(a: Sig<Date>): W { return a as unknown as W; }`, `new _t.Sig(new Date(5))`, `v.value.getTime()`, 5],
  ["d_word", `/** @opaque number The distance in metres */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["d_word2", `/** @opaque string a user's id */
export interface W { readonly value: string }
export function W(a: string): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["d_comma", `/** @opaque number, in metres */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["d_dot", `/** @opaque number. */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["d_colon", `/** @opaque number: metres */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["d_dash", `/** @opaque number - in metres */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["d_paren", `/** @opaque string (ISO 8601) */
export interface W { readonly value: string }
export function W(a: string): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["d_line", `/**
 * @opaque number
 * A distance in metres.
 */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["d_before", `/**
 * A distance.
 *
 * @opaque number
 */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["d_brace", `/** @opaque {number} */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["d_tick", `/** @opaque \`number\` */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["d_multi", `/**
 * @opaque {
 *   x: number;
 *   y: number;
 * }
 */
export interface W { readonly value: { x: number; y: number } }
export function W(a: { x: number; y: number }): W { return a as unknown as W; }`, `{ x: 1, y: 2 }`, `v.value.x`, 1],
  ["d_multiu", `/**
 * @opaque
 *   | "a"
 *   | "b"
 */
export interface W { readonly value: "a" | "b" }
export function W(a: "a" | "b"): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["d_semi", `/** @opaque number; */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["u_omit", `export interface User { id: string; name: string; pw?: string }
/** @opaque Omit<User, "pw"> */
export interface W { readonly value: Omit<User, "pw"> }
export function W(a: Omit<User, "pw">): W { return a as unknown as W; }`, `{ id: "1", name: "n" }`, `v.value.name`, "n"],
  ["u_omitA", `export interface User { id: string; name: string; pw?: string }
export type Pub = Omit<User, "pw">;
/** @opaque Omit<User, "pw"> */
export interface W { readonly value: Pub }
export function W(a: Pub): W { return a as unknown as W; }`, `{ id: "1", name: "n" }`, `v.value.name`, "n"],
  ["u_omitB", `export interface User { id: string; name: string; pw?: string }
export type Pub = Omit<User, "pw">;
/** @opaque Pub */
export interface W { readonly value: Omit<User, "pw"> }
export function W(a: Omit<User, "pw">): W { return a as unknown as W; }`, `{ id: "1", name: "n" }`, `v.value.name`, "n"],
  ["u_omitC", `export interface User { id: string; name: string; pw?: string }
/** @opaque Omit<User, "pw"> */
export interface W { readonly value: { id: string; name: string } }
export function W(a: { id: string; name: string }): W { return a as unknown as W; }`, `{ id: "1", name: "n" }`, `v.value.name`, "n"],
  ["u_pick", `export interface User { id: string; name: string; pw?: string }
/** @opaque Pick<User, "id" | "name"> */
export interface W { readonly value: { id: string; name: string } }
export function W(a: { id: string; name: string }): W { return a as unknown as W; }`, `{ id: "1", name: "n" }`, `v.value.name`, "n"],
  ["u_req", `export interface User { id: string; name: string; pw?: string }
/** @opaque Required<User> */
export interface W { readonly value: Required<User> }
export function W(a: Required<User>): W { return a as unknown as W; }`, `{ id: "1", name: "n", pw: "" }`, `v.value.name`, "n"],
  ["u_ro", `export interface User { id: string; name: string; pw?: string }
/** @opaque User */
export interface W { readonly value: Readonly<User> }
export function W(a: Readonly<User>): W { return a as unknown as W; }`, `{ id: "1", name: "n" }`, `v.value.name`, "n"],
  ["u_excl", `export type S = "a" | "b" | "c"
/** @opaque Exclude<S, "c"> */
export interface W { readonly value: "a" | "b" }
export function W(a: "a" | "b"): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["u_exclS", `export type S = "a" | "b" | "c"
/** @opaque Exclude<S, "c"> */
export interface W { readonly value: Exclude<S, "c"> }
export function W(a: Exclude<S, "c">): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["u_nonnull", `export interface P { a?: { s: string } }
/** @opaque NonNullable<P["a"]> */
export interface W { readonly value: { s: string } }
export function W(a: { s: string }): W { return a as unknown as W; }`, `{ s: "q" }`, `v.value.s`, "q"],
  ["u_nonnullS", `export interface P { a?: { s: string } }
/** @opaque NonNullable<P["a"]> */
export interface W { readonly value: NonNullable<P["a"]> }
export function W(a: NonNullable<P["a"]>): W { return a as unknown as W; }`, `{ s: "q" }`, `v.value.s`, "q"],
  ["u_ret", `export const mkS = () => ({ n: 1 });
export interface St { n: number }
/** @opaque ReturnType<typeof mkS> */
export interface W { readonly value: St }
export function W(a: St): W { return a as unknown as W; }`, `{ n: 1 }`, `v.value.n`, 1],
  ["u_retS", `export const mkS = () => ({ n: 1 });
/** @opaque ReturnType<typeof mkS> */
export interface W { readonly value: ReturnType<typeof mkS> }
export function W(a: ReturnType<typeof mkS>): W { return a as unknown as W; }`, `{ n: 1 }`, `v.value.n`, 1],
  ["u_timer", `/** @opaque ReturnType<typeof setTimeout> */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `7`, `v.value`, 7],
  ["u_await", `/** @opaque Awaited<Promise<string>> */
export interface W { readonly value: string }
export function W(a: string): W { return a as unknown as W; }`, `"s"`, `v.value`, "s"],
  ["u_upper", `/** @opaque Uppercase<string> */
export interface W { readonly value: string }
export function W(a: string): W { return a as unknown as W; }`, `"S"`, `v.value`, "S"],
  ["u_param", `export function f(a: { n: number }) { return a; }
/** @opaque Parameters<typeof f>[0] */
export interface W { readonly value: { n: number } }
export function W(a: { n: number }): W { return a as unknown as W; }`, `{ n: 1 }`, `v.value.n`, 1],
  ["u_paramS", `export function f(a: { n: number }) { return a; }
/** @opaque Parameters<typeof f>[0] */
export interface W { readonly value: Parameters<typeof f>[0] }
export function W(a: Parameters<typeof f>[0]): W { return a as unknown as W; }`, `{ n: 1 }`, `v.value.n`, 1],
  ["i_num", `export const LV = ["a", "b"] as const;
export type Lv = (typeof LV)[number];
/** @opaque (typeof LV)[number] */
export interface W { readonly value: Lv }
export function W(a: Lv): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["i_numS", `export const LV = ["a", "b"] as const;
/** @opaque (typeof LV)[number] */
export interface W { readonly value: (typeof LV)[number] }
export function W(a: (typeof LV)[number]): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["i_numB", `export const LV = ["a", "b"] as const;
export type Lv = (typeof LV)[number];
/** @opaque Lv */
export interface W { readonly value: "a" | "b" }
export function W(a: "a" | "b"): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["i_keyof", `export const M = { a: 1, b: 2 };
/** @opaque keyof typeof M */
export interface W { readonly value: "a" | "b" }
export function W(a: "a" | "b"): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["i_vals", `export const M = { a: 1, b: 2 } as const;
/** @opaque (typeof M)[keyof typeof M] */
export interface W { readonly value: 1 | 2 }
export function W(a: 1 | 2): W { return a as unknown as W; }`, `1`, `v.value`, 1],
  ["i_import", `export type { Stats } from "./shared.js"; import type { Stats } from "./shared.js";
/** @opaque import("./shared.js").Stats */
export interface W { readonly value: Stats }
export function W(a: Stats): W { return a as unknown as W; }`, `{ s: 1 }`, `v.value.s`, 1],
  ["q_ns", `import { geo } from "./shared.js";
/** @opaque geo.Pt */
export interface W { readonly value: geo.Pt }
export function W(a: geo.Pt): W { return a as unknown as W; }`, `{ x: 1 }`, `v.value.x`, 1],
  ["q_enum", `import { geo } from "./shared.js";
/** @opaque geo.Col */
export interface W { readonly value: geo.Col }
export function W(a: number): W { return a as unknown as W; }`, `2`, `v.value`, 2],
  ["q_enumm", `import { geo } from "./shared.js";
/** @opaque geo.Col.Red */
export interface W { readonly value: geo.Col.Red }
export function W(a: number): W { return a as unknown as W; }`, `1`, `v.value`, 1],
  ["q_as", `import { geo as g, type Stats as S2 } from "./shared.js";
/** @opaque S2 & g.Pt */
export interface W { readonly value: S2 & g.Pt }
export function W(a: S2 & g.Pt): W { return a as unknown as W; }`, `{ x: 1, s: 2 }`, `v.value.s`, 2],
  ["q_star", `import * as h from "./shared.js";
/** @opaque h.geo.Pt */
export interface W { readonly value: h.geo.Pt | null }
export function W(a: h.geo.Pt | null): W { return a as unknown as W; }`, `{ x: 1 }`, `v.value!.x`, 1],
  ["q_defns", `import type { Stats as T } from "./shared.js";
/** @opaque Partial<T> */
export interface W { readonly value: { s?: number } }
export function W(a: { s?: number }): W { return a as unknown as W; }`, `{ s: 1 }`, `v.value.s`, 1],
  ["q_glob", `declare global { namespace AppX { interface Cfg { p: number } } }
/** @opaque AppX.Cfg */
export interface W { readonly value: AppX.Cfg }
export function W(a: AppX.Cfg): W { return a as unknown as W; }`, `{ p: 1 }`, `v.value.p`, 1],
  ["q_gthis", `/** @opaque globalThis.Date */
export interface W { readonly value: globalThis.Date }
export function W(a: globalThis.Date): W { return a as unknown as W; }`, `new Date(5)`, `v.value.getTime()`, 5],
  ["q_intl", `/** @opaque Intl.DateTimeFormat */
export interface W { readonly value: Pick<Intl.DateTimeFormat, 'format'> }
export function W(a: Pick<Intl.DateTimeFormat, 'format'>): W { return a as unknown as W; }`, `new Intl.DateTimeFormat("en")`, `typeof v.value.format`, "function"],
  ["q_unimp", `/** @opaque BigNum */
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["s_json", `export type Json = string | number | null | Json[] | { [k: string]: Json };
/** @opaque Json */
export interface W { readonly value: Json }
export function W(a: Json): W { return a as unknown as W; }`, `[1]`, `(v.value as number[])[0]`, 1],
  ["s_rec_any", `/** @opaque Record<string, any> */
export interface W { readonly value: object }
export function W(a: object): W { return a as unknown as W; }`, `{ a: 1 }`, `Object.keys(v.value).length`, 1],
  ["s_rec_same", `/** @opaque Record<string, unknown> */
export interface W { readonly value: Record<string, unknown> }
export function W(a: Record<string, unknown>): W { return a as unknown as W; }`, `{ a: 1 }`, `v.value.a`, 1],
  ["s_du", `export type Sh = { k: "c"; r: number } | { k: "s"; w: number };
/** @opaque Sh */
export interface W { readonly value: Sh }
export function W(a: Sh): W { return a as unknown as W; }`, `{ k: "s", w: 2 }`, `v.value.k`, "s"],
  ["s_du_val", `export type R = { ok: true; value: number } | { ok: false; err: string };
/** @opaque R */
export interface W { readonly value: R }
export function W(a: R): W { return a as unknown as W; }`, `{ ok: false, err: "x" } as _t.R`, `v.value.ok`, false],
  ["s_du_valA", `export type R<A> = { ok: true; value: A } | { ok: false; err: string };
/** @opaque R<A> */
export interface W<A> { readonly value: R<A> }
export function W<A>(a: R<A>): W<A> { return a as unknown as W<A>; }`, `{ ok: false, err: "x" } as _t.R<number>`, `v.value.ok`, false],
  ["s_du_valE", `export type R<A> = { ok: true; value: A } | { ok: false; err: string };
/** @opaque R<A> */
export interface W<A> { readonly value: { ok: true; value: A } | { ok: false; err: string } }
export function W<A>(a: { ok: true; value: A } | { ok: false; err: string }): W<A> { return a as unknown as W<A>; }`, `{ ok: false, err: "x" } as _t.R<number>`, `v.value.ok`, false],
  ["s_cb", `export interface Cb { (n: number): number; tag?: string }
/** @opaque (n: number) => number */
export interface W { readonly value: Cb }
export function W(a: Cb): W { return a as unknown as W; }`, `(n: number) => n + 1`, `v.value(1)`, 2],
  ["s_ctor", `/** @opaque new () => Date */
export interface W { readonly value: new () => Date }
export function W(a: new () => Date): W { return a as unknown as W; }`, `Date as unknown as new () => Date`, `typeof new v.value()`, "object"],
  ["s_abs", `/** @opaque abstract new () => Date */
export interface W { readonly value: abstract new () => object }
export function W(a: abstract new () => object): W { return a as unknown as W; }`, `Date as unknown as new () => Date`, `typeof v.value`, "function"],
  ["s_opt", `/** @opaque string */
export interface W { readonly value: string | undefined }
export function W(a: string | undefined): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["s_getter", `/** @opaque number */
export interface W { get value(): number }
export function W(a: number): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["s_tpl", `/** @opaque \`\${number}px\` */
export interface W { readonly value: string }
export function W(a: string): W { return a as unknown as W; }`, `"3px"`, `v.value`, "3px"],
  ["s_sym", `/** @opaque symbol */
export interface W { readonly value: symbol }
export function W(a: symbol): W { return a as unknown as W; }`, `Symbol.for("a")`, `typeof v.value`, "symbol"],
  ["s_big", `/** @opaque bigint */
export interface W { readonly value: bigint | number }
export function W(a: bigint | number): W { return a as unknown as W; }`, `5n`, `Number(v.value)`, 5],
  ["s_ext_arr", `/** @opaque readonly A[] */
export interface W<A> extends ReadonlyArray<A> { readonly value: readonly A[] }
export function W<A>(a: A[]): W<A> { return a as unknown as W<A>; }`, `[1, 2]`, `[v.length, v.map((x) => x + 1)[1], v.value.length]`, [2,3,2]],
  ["s_ext_str", `/** @opaque string */
export interface W extends String { readonly value: string }
export function W(a: string): W { return a as unknown as W; }`, `"ab"`, `[v.length, v.toUpperCase(), v.value]`, [2,"AB","ab"]],
  ["s_ext_obj", `export interface Pt { x: number; y: number }
/** @opaque Pt */
export interface W extends Pt { readonly value: Pt }
export function W(a: Pt): W { return a as unknown as W; }`, `{ x: 1, y: 2 }`, `[v.x, v.value.y]`, [1,2]],
  ["s_map2", `export type Flags<K extends string> = { [P in K]: boolean };
/** @opaque Flags<"a" | "b"> */
export interface W { readonly value: Flags<"a" | "b"> }
export function W(a: Flags<"a" | "b">): W { return a as unknown as W; }`, `{ a: true, b: false }`, `v.value.a`, true],
  ["s_mapv", `export type Flags<K extends string> = { [P in K]: boolean };
/** @opaque Flags<"a" | "value"> */
export interface W { readonly value: Flags<"a" | "value"> }
export function W(a: Flags<"a" | "value">): W { return a as unknown as W; }`, `{ a: true, value: false }`, `v.value.a`, true],
  ["s_gen_c", `export type L<T> = { h: T; t: L<T> } | null;
/** @opaque L<number> */
export interface W { readonly value: L<number> }
export function W(a: L<number>): W { return a as unknown as W; }`, `{ h: 1, t: null } as _t.L<number>`, `v.value!.h`, 1],
  ["s_gdef", `export type Pg<T, M = { n: number }> = { d: T; m: M };
/** @opaque Pg<string> */
export interface W { readonly value: { d: string; m: { n: number } } }
export function W(a: { d: string; m: { n: number } }): W { return a as unknown as W; }`, `{ d: "a", m: { n: 1 } }`, `v.value.d`, "a"],
  ["s_readonlyarr_c", `/** @opaque ReadonlyMap<string, Date> */
export interface W { readonly value: Map<string, Date> }
export function W(a: Map<string, Date>): W { return a as unknown as W; }`, `new Map([["a", new Date(5)]])`, `v.value.size`, 1],
  ["s_merge", `/** @opaque number */
export interface W { plus(o: W): W }
export interface W { readonly value: number }
export function W(a: number): W { return a as unknown as W; }
export function plus(a: W, b: W): W { return W((a as unknown as number) + (b as unknown as number)); }`, `3`, `v.plus(v).value`, 6],
  ["p_custev", `export interface User { id: string; name: string }
/** @opaque CustomEvent<User> */
export interface W { readonly value: CustomEvent<User> }
export function W(a: CustomEvent<User>): W { return a as unknown as W; }`, `{ detail: { id: "1", name: "n" }, type: "x" } as unknown as CustomEvent<_t.User>`, `v.value.detail.name`, "n"],
  ["p_msgev", `export interface User { id: string; name: string }
/** @opaque MessageEvent<User> */
export interface W { readonly value: MessageEvent<User> }
export function W(a: MessageEvent<User>): W { return a as unknown as W; }`, `{ data: { id: "1", name: "n" } } as unknown as MessageEvent<_t.User>`, `v.value.data.name`, "n"],
  ["p_ref_vue", `export interface User { id: string; name: string }
export interface Ref<T> { value: T }
/** @opaque Ref<User> */
export interface W { readonly value: Ref<User> }
export function W(a: Ref<User>): W { return a as unknown as W; }`, `{ value: { id: "1", name: "n" } }`, `v.value.value.name`, "n"],
  ["p_result", `export interface User { id: string; name: string }
export interface ApiResponse<T> { status: number; data: T }
/** @opaque ApiResponse<User> */
export interface W { readonly value: ApiResponse<User> }
export function W(a: ApiResponse<User>): W { return a as unknown as W; }`, `{ status: 200, data: { id: "1", name: "n" } }`, `v.value.data.name`, "n"],
  ["p_result_p", `export interface ApiResponse<T> { status: number; data: T }
/** @opaque ApiResponse<string> */
export interface W { readonly value: ApiResponse<string> }
export function W(a: ApiResponse<string>): W { return a as unknown as W; }`, `{ status: 200, data: "n" }`, `v.value.data`, "n"],
  ["p_result_a", `export interface ApiResponse<T> { status: number; data: T }
/** @opaque ApiResponse<A> */
export interface W<A> { readonly value: ApiResponse<A> }
export function W<A>(a: ApiResponse<A>): W<A> { return a as unknown as W<A>; }`, `{ status: 200, data: { id: "1", name: "n" } }`, `v.value.data.name`, "n"],
  ["p_result_arr", `export interface User { id: string; name: string }
export interface Page<T> { items: T[]; total: number }
/** @opaque Page<User> */
export interface W { readonly value: Page<User> }
export function W(a: Page<User>): W { return a as unknown as W; }`, `{ total: 1, items: [{ id: "1", name: "n" }] }`, `v.value.items[0].name`, "n"],
  ["p_tree", `export interface User { id: string; name: string }
export interface Tree<T> { node: T; kids: Tree<T>[] }
/** @opaque Tree<User> */
export interface W { readonly value: Tree<User> }
export function W(a: Tree<User>): W { return a as unknown as W; }`, `{ node: { id: "1", name: "n" }, kids: [] }`, `v.value.node.name`, "n"],
  ["p_cls_un", `export interface User { id: string; name: string }
export class Cache<T> { private m = new Map<string, T>(); last?: T; set(k: string, v: T) { this.m.set(k, v); this.last = v; return this; } get(k: string) { return this.m.get(k); } }
/** @opaque Cache<User> */
export interface W { readonly value: Cache<User> }
export function W(a: Cache<User>): W { return a as unknown as W; }`, `new _t.Cache<_t.User>().set("a", { id: "1", name: "n" })`, `v.value.get("a")!.name`, "n"],
  ["p_cls_req", `export interface User { id: string; name: string }
export class Holder<T> { constructor(readonly item: T) {} }
/** @opaque Holder<User> */
export interface W { readonly value: Holder<User> }
export function W(a: Holder<User>): W { return a as unknown as W; }`, `new _t.Holder({ id: "1", name: "n" })`, `v.value.item.name`, "n"],
  ["p_result_ta", `export interface User { id: string; name: string }
export type ApiResponse<T> = { status: number; data: T }
/** @opaque ApiResponse<User> */
export interface W { readonly value: ApiResponse<User> }
export function W(a: ApiResponse<User>): W { return a as unknown as W; }`, `{ status: 200, data: { id: "1", name: "n" } }`, `v.value.data.name`, "n"],
  ["q_alt", `/** @opaque number */
export interface Meters { readonly value: number; plus(o: Meters): Meters }
export function Meters(n: number): Meters { return n as unknown as Meters; }
export function plus(a: Meters, b: Meters): Meters { return Meters((a as unknown as number) + (b as unknown as number)); }
/** @opaque Meters */
export interface W { readonly value: number }
export function W(a: Meters): W { return a as unknown as W; }`, `_t.Meters(3)`, `v.value + 1`, 4],
  ["q_altm", `/** @opaque number */
export interface Meters { readonly value: number; plus(o: Meters): Meters }
export function Meters(n: number): Meters { return n as unknown as Meters; }
export function plus(a: Meters, b: Meters): Meters { return Meters((a as unknown as number) + (b as unknown as number)); }
/** @opaque Meters */
export interface W { readonly value: Meters }
export function W(a: Meters): W { return a as unknown as W; }`, `_t.Meters(3)`, `v.value.plus(v.value).value`, 6],
  ["q_gen", `/** @opaque number */
export interface Meters { readonly value: number; plus(o: Meters): Meters }
export function Meters(n: number): Meters { return n as unknown as Meters; }
export function plus(a: Meters, b: Meters): Meters { return Meters((a as unknown as number) + (b as unknown as number)); }
/** @opaque Meters | null */
export interface W { readonly value: number | null }
export function W(a: Meters | null): W { return a as unknown as W; }`, `_t.Meters(3)`, `v.value`, 3],
  ["q_wide", `/** @opaque number */
export interface Meters { readonly value: number; plus(o: Meters): Meters }
export function Meters(n: number): Meters { return n as unknown as Meters; }
export function plus(a: Meters, b: Meters): Meters { return Meters((a as unknown as number) + (b as unknown as number)); }
export interface Pt2 { a: Meters }
/** @opaque Pt2 */
export interface W { readonly value: { a: Meters } }
export function W(a: { a: Meters }): W { return a as unknown as W; }`, `{ a: _t.Meters(3) }`, `v.value.a.value`, 3],
  ["q_widen", `/** @opaque number */
export interface Meters { readonly value: number; plus(o: Meters): Meters }
export function Meters(n: number): Meters { return n as unknown as Meters; }
export function plus(a: Meters, b: Meters): Meters { return Meters((a as unknown as number) + (b as unknown as number)); }
export type Alt = Meters
/** @opaque Alt */
export interface W { readonly value: number }
export function W(a: Meters): W { return a as unknown as W; }`, `_t.Meters(3)`, `v.value`, 3],
  ["mm_lit", `/** @opaque { value: number; cur: string } */
export interface W { readonly value: number }
export function W(a: { value: number; cur: string }): W { return a as unknown as W; }`, `{ value: 3, cur: "A" }`, `v.value`, 3],
  ["mm_iface", `export interface Mo { value: number; cur: string }
/** @opaque Mo */
export interface W { readonly value: number }
export function W(a: Mo): W { return a as unknown as W; }`, `{ value: 3, cur: "A" }`, `v.value`, 3],
  ["mm_gen", `export interface Sg<T> { value: T; n: number }
/** @opaque Sg<A> */
export interface W<A> { readonly value: A }
export function W<A>(a: Sg<A>): W<A> { return a as unknown as W<A>; }`, `{ value: 3, n: 1 }`, `v.value`, 3],
  ["mm_genobj", `export interface Us { id: string }
export interface Sg<T> { value: T; n: number }
/** @opaque Sg<Us> */
export interface W { readonly value: Us }
export function W(a: Sg<Us>): W { return a as unknown as W; }`, `{ value: { id: "q" }, n: 1 }`, `v.value.id`, "q"],
  ["mm_gent", `export interface Us { id: string }
export type Sg<T> = { value: T; n: number }
/** @opaque Sg<Us> */
export interface W { readonly value: Us }
export function W(a: Sg<Us>): W { return a as unknown as W; }`, `{ value: { id: "q" }, n: 1 }`, `v.value.id`, "q"],
  ["mm_rec", `/** @opaque Record<string, number> */
export interface W { readonly value: number }
export function W(a: Record<string, number>): W { return a as unknown as W; }`, `{ value: 3 }`, `v.value`, 3],
  ["mm_recl", `/** @opaque Record<"value" | "b", number> */
export interface W { readonly value: number }
export function W(a: Record<"value" | "b", number>): W { return a as unknown as W; }`, `{ value: 3, b: 1 }`, `v.value`, 3],
  ["mm_input", `/** @opaque HTMLInputElement */
export interface W { readonly value: string }
export function W(a: HTMLInputElement): W { return a as unknown as W; }`, `{ value: "x" } as HTMLInputElement`, `v.value`, "x"],
  ["mm_and", `/** @opaque { value: string } & { n: number } */
export interface W { readonly value: string }
export function W(a: { value: string } & { n: number }): W { return a as unknown as W; }`, `{ value: "x", n: 1 }`, `v.value`, "x"],
  ["mm_cls", `export class K { #v = 4; get value() { return this.#v; } }
/** @opaque K */
export interface W { readonly value: number }
export function W(a: K): W { return a as unknown as W; }`, `new _t.K()`, `v.value`, 4],
  ["mm_ext", `export interface B { value: number }
export interface D extends B { n: number }
/** @opaque D */
export interface W { readonly value: number }
export function W(a: D): W { return a as unknown as W; }`, `{ value: 3, n: 1 }`, `v.value`, 3],
  ["mm_opt", `/** @opaque { value?: number } */
export interface W { readonly value: number | undefined }
export function W(a: { value?: number }): W { return a as unknown as W; }`, `{ value: 3 }`, `v.value`, 3],
  ["mm_union", `/** @opaque { value: number } | { value: string } */
export interface W { readonly value: number | string }
export function W(a: { value: number } | { value: string }): W { return a as unknown as W; }`, `{ value: 3 } as { value: number } | { value: string }`, `v.value`, 3],
  ["mm_part", `export interface Mo { value: number; cur: string }
/** @opaque Partial<Mo> */
export interface W { readonly value: number | undefined }
export function W(a: Partial<Mo>): W { return a as unknown as W; }`, `{ value: 3 }`, `v.value`, 3],
  ["mm_pick", `export interface Mo { value: number; cur: string }
/** @opaque Pick<Mo, "value"> */
export interface W { readonly value: number }
export function W(a: Pick<Mo, "value">): W { return a as unknown as W; }`, `{ value: 3 }`, `v.value`, 3],
  ["mm_omit", `export interface Mo { value: number; cur: string }
/** @opaque Omit<Mo, "cur"> */
export interface W { readonly value: number }
export function W(a: Omit<Mo, "cur">): W { return a as unknown as W; }`, `{ value: 3 }`, `v.value`, 3],
  ["mm_unk", `export interface Mo { value: unknown; cur: string }
/** @opaque Mo */
export interface W { readonly value: unknown }
export function W(a: Mo): W { return a as unknown as W; }`, `{ value: 3, cur: "A" }`, `v.value`, 3],
  ["mm_any", `export interface Mo { value: any; cur: string }
/** @opaque Mo */
export interface W { readonly value: any }
export function W(a: Mo): W { return a as unknown as W; }`, `{ value: 3, cur: "A" }`, `v.value`, 3],
  ["mm_tyof", `export const cfg = { value: 3, n: 1 };
/** @opaque typeof cfg */
export interface W { readonly value: number }
export function W(a: typeof cfg): W { return a as unknown as W; }`, `_t.cfg`, `v.value`, 3],
  ["mm_self", `export interface Tr { value: Tr | null; n: number }
/** @opaque Tr */
export interface W { readonly value: Tr | null }
export function W(a: Tr): W { return a as unknown as W; }`, `{ value: { value: null, n: 2 }, n: 1 }`, `v.value!.n`, 2],
  ["mm_fn", `/** @opaque (() => void) & { value: number } */
export interface W { readonly value: number }
export function W(a: (() => void) & { value: number }): W { return a as unknown as W; }`, `Object.assign(() => {}, { value: 3 })`, `v.value`, 3],
  ["x_never", `/** @opaque never */
export interface W { readonly value: never }
export function W(a: never): W { return a as unknown as W; }`, `3 as never`, `v.value`, 3],
  ["x_unknown", `/** @opaque unknown */
export interface W { readonly value: string }
export function W(a: unknown): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["x_anys", `/** @opaque any */
export interface W { readonly value: string }
export function W(a: any): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["x_void", `/** @opaque undefined */
export interface W { readonly value: undefined }
export function W(a: undefined): W { return a as unknown as W; }`, `undefined`, `v.value === undefined`, true],
  ["x_objs", `/** @opaque {} */
export interface W { readonly value: {} }
export function W(a: {}): W { return a as unknown as W; }`, `3`, `v.value`, 3],
  ["x_enumcls", `export enum Lv { A = 'a', B = 'b' }
/** @opaque Lv.A | null */
export interface W { readonly value: Lv | null }
export function W(a: Lv.A | null): W { return a as unknown as W; }`, `_t.Lv.A`, `v.value`, "a"],
  ["x_enumstr", `export enum Lv { A = 'a', B = 'b' }
/** @opaque Lv */
export interface W { readonly value: \`\${Lv}\` }
export function W(a: Lv): W { return a as unknown as W; }`, `_t.Lv.B`, `v.value`, "b"],
  ["x_cond", `export type El<T> = T extends readonly (infer E)[] ? E : never;
/** @opaque El<string[]> */
export interface W { readonly value: El<string[]> }
export function W(a: El<string[]>): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["x_condv", `export type El<T> = T extends readonly (infer E)[] ? E : T;
/** @opaque El<string[]> */
export interface W { readonly value: string }
export function W(a: El<string[]>): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["x_rec", `export type Deep<T> = T | Deep<T>[];
/** @opaque Deep<string> */
export interface W { readonly value: Deep<string> }
export function W(a: Deep<string>): W { return a as unknown as W; }`, `["a"]`, `(v.value as string[])[0]`, "a"],
  ["x_defp", `export interface Q<T = number> { q: T }
/** @opaque Q */
export interface W { readonly value: Q }
export function W(a: Q): W { return a as unknown as W; }`, `{ q: 1 }`, `v.value.q`, 1],
  ["x_str_lit", `/** @opaque "value" | "b" */
export interface W { readonly value: "value" | "b" }
export function W(a: "value" | "b"): W { return a as unknown as W; }`, `"b"`, `v.value`, "b"],
  ["x_dom", `/** @opaque File | Blob */
export interface W { readonly value: Blob }
export function W(a: File | Blob): W { return a as unknown as W; }`, `new Blob(["a"])`, `v.value.size`, 1],
  ["x_date", `/** @opaque Date | string */
export interface W { readonly value: Date | string }
export function W(a: Date | string): W { return a as unknown as W; }`, `"a"`, `v.value`, "a"],
  ["x_tuple_l", `/** @opaque [lat: number, lng: number] */
export interface W { readonly value: readonly [number, number] }
export function W(a: [lat: number, lng: number]): W { return a as unknown as W; }`, `[1, 2]`, `v.value[1]`, 2],
  ["x_buf", `/** @opaque ArrayBuffer | Uint8Array */
export interface W { readonly value: BufferSource }
export function W(a: ArrayBuffer | Uint8Array): W { return a as unknown as W; }`, `new ArrayBuffer(2)`, `v.value.byteLength`, 2],
  ["x_wide_i", `export interface Us { id: string; name: string }
/** @opaque Us */
export interface W { readonly value: { id: string } }
export function W(a: Us): W { return a as unknown as W; }`, `{ id: "a", name: "b" }`, `v.value.id`, "a"],
  ["x_narrow_i", `export interface Us { id: string; name?: string }
export interface Us2 { id: string; name: string }
/** @opaque Us */
export interface W { readonly value: Us2 }
export function W(a: Us): W { return a as unknown as W; }`, `{ id: "a", name: "b" }`, `v.value.name`, "b"],
  ["x_narrow_u", `export interface Us { id: string }
export interface Ad extends Us { role: string }
/** @opaque Us */
export interface W { readonly value: Ad }
export function W(a: Us): W { return a as unknown as W; }`, `{ id: "a", role: "b" } as _t.Us`, `v.value.role`, "b"],
];
