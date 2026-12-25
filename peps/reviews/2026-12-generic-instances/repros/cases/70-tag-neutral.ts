import "typesugar/required";
import type { Eq, FlatMap } from "@typesugar/std";
import { seq } from "@typesugar/std/syntax/do";
import { Box, type _BoxTag } from "./x70/tags.js";
interface _HereTag { readonly _tag: "Here" }
// What a tag adds to an instance: a companion for a type of this file only, and a warning for `string[]`.
/** @impl */ export const eqDay: Eq<Date> = { equals: (a, b) => +a === +b, notEquals: (a, b) => +a !== +b };
/** @impl */ export const eqNum: Eq<number> = { equals: (a, b) => a === b, notEquals: (a, b) => a !== b };
/** @impl */ export const eqWords: Eq<string[]> = { equals: () => true, notEquals: () => false };
/** @impl */ export const flatBox: FlatMap<_BoxTag> = { map: (fa, f) => (fa as Box<never>).map(f), flatMap: (fa, f) => (fa as Box<never>).flatMap(f as never) };
/** @impl */ export const flatHere: FlatMap<_HereTag> = { map: (fa) => fa, flatMap: (fa) => fa };
const sum = seq: { a << new Box(1); b << new Box(2); } yield: a + b;
console.log("a tagged FlatMap:", sum.value);
