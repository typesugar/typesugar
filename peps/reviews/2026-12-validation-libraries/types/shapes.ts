// Which shape of Schema gives the caller the right type, with plain TypeScript? Each `Is` is a compile-time check.
import type { StandardSchemaV1 as Std } from "@standard-schema/spec";
import type { Kind as TsKind } from "@typesugar/type-system";
import type { NativeSchema } from "./native.js";
import * as z from "zod";
import * as z3 from "zod3";
import * as v from "valibot";
import { type } from "arktype";
import * as y from "yup";
import Joi from "joi";
import * as ss from "superstruct";
import * as tb from "@sinclair/typebox";
import * as t from "io-ts";
import * as d from "decoders";
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
declare function show<Name extends string>(): <T>(x: T) => { [K in Name]: T };
interface User {
  name: string;
  age: number;
}
type Guard<A> = (x: unknown) => x is A;
const zs = z.object({ name: z.string(), age: z.number() });
const z3s = z3.object({ name: z3.string(), age: z3.number() });
const vs = v.object({ name: v.string(), age: v.number() });
const as = type({ name: "string", age: "number" });
const ys = y.object({ name: y.string().required(), age: y.number().required() });
const js = Joi.object<User>({ name: Joi.string(), age: Joi.number() });
const sss = ss.object({ name: ss.string(), age: ss.number() });
const tbs = tb.Type.Object({ name: tb.Type.String(), age: tb.Type.Number() });
const ios = t.type({ name: t.string, age: t.number });
const ds = d.object({ name: d.string, age: d.number });
declare const guard: Guard<User>;
// A: a type function
interface Fn {
  readonly __kind__: unknown;
}
type Kind<F, A> = F extends { _: unknown } ? (F & { readonly __kind__: A })["_"] : never;
interface ZodF extends Fn {
  _: z.ZodType<this["__kind__"]>;
}
declare function parseF<F, A>(S: { f: F }, schema: Kind<F, A>, data: unknown): A;
declare const SF: { f: ZodF };
interface ValidatorF {
  readonly _brand: "ValidatorF";
}
interface SchemaA<F> {
  readonly parse: <A>(schema: TsKind<F, A>, data: unknown) => A;
}
declare function processBody<F, A>(S: SchemaA<F>, schema: TsKind<F, A>, data: unknown): A;
declare const nativeSchema: NativeSchema;
export const A_native = processBody(nativeSchema, guard, 0);
export const A_zod = parseF(SF, zs, 0);
// B: two parameters, no default
interface SchemaB<S, A> {
  run(s: S, d: unknown): A;
}
declare function parseB<S, A>(s: S, data: unknown, how?: SchemaB<S, A>): A;
export const B_zod = parseB(zs, 0),
  B_guard = parseB(guard, 0),
  B_val = parseB(vs, 0);
// C/G: two parameters, second has a default computed from S
type Settled<A> = [A][A extends unknown ? 0 : never];
type Output<S> = S extends {
  readonly "~standard": { readonly types?: { readonly output: infer A } | undefined };
}
  ? A
  : S extends (x: any, ...r: any[]) => x is infer A
    ? A
    : unknown;
declare function parse<S, A = Output<S>>(s: S, data: unknown, how?: SchemaB<S, A>): Settled<A>;
export const G_zod = parse(zs, 0),
  G_zod3 = parse(z3s, 0),
  G_val = parse(vs, 0),
  G_ark = parse(as, 0),
  G_yup = parse(ys, 0),
  G_joi = parse(js, 0),
  G_ss = parse(sss, 0),
  G_tb = parse(tbs, 0),
  G_io = parse(ios, 0),
  G_dec = parse(ds, 0),
  G_guard = parse(guard, 0);
declare const structSchema: <A, S>() => SchemaB<ss.Struct<A, S>, A>;
export const G_ss_passed = parse(sss, 0, structSchema());
declare const boxSchema: <T extends tb.TSchema>() => SchemaB<T, tb.Static<T>>;
declare const ioSchema: <A, O, I>() => SchemaB<t.Type<A, O, I>, A>;
export const G_tb_passed = parse(tbs, 0, boxSchema()),
  G_io_passed = parse(ios, 0, ioSchema());
export const G_written = parse<typeof sss, User>(sss, 0);
export const G_expect: User = parse(sss, 0);
export const G_expect_bad: { zzz: 1 } = parse(zs, 0);
// D: the parameter is the interface itself
declare function parseD<A>(s: Std<unknown, A>, data: unknown): A;
export const D_zod = parseD(zs, 0),
  D_val = parseD(vs, 0),
  D_ark = parseD(as, 0);
const zt = z.string().transform((s) => s.length);
export const D_transform = parseD(zt, 0),
  G_transform = parse(zt, 0);
// transforms, unions, generics
export const G_union = parse(z.union([zs, z.string()]), 0),
  G_vtransform = parse(
    v.pipe(
      v.string(),
      v.transform((s) => s.length)
    ),
    0
  ),
  G_ark_morph = parse(
    type("string").pipe((s) => s.length),
    0
  ),
  G_never = parse(z.never(), 0),
  G_any = parse(z.any(), 0);
export function generic<S extends Std>(s: S) {
  return parse(s, 0);
}
export const G_generic = generic(zs);
export function genericZ<T>(s: z.ZodType<T>): T {
  return parse(s, 0);
}
