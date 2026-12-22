// TypeRewriteAssignment: implicit conversions between an @opaque type and its
// underlying type (PEP-060 item 3 Q1 (b) ends them). From
// packages/transformer/tests/opaque-assignment-suppression.test.ts.
import "typesugar";
import { type Option } from "@typesugar/fp";

declare const numberOrNull: number | null;
export const o: Option<number> = numberOrNull;
function take(x: Option<number>): number {
  return x === null ? 0 : 1;
}
export const t = take(numberOrNull);
export const back: number | null = o;

/** @opaque A | undefined */
export interface Maybe<A> {
  get(): A;
}
declare const numberOrUndefined: number | undefined;
export const m: Maybe<number> = numberOrUndefined;

// A real mismatch is still reported.
export const /*!TS2322*/wrong: Option<number> = "text";
