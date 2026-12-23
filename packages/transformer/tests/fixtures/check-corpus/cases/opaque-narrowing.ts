// What the source narrows through an erased accessor stays narrowed in the
// expanded code, and what it doesn't stays an error (PEP-060 item 3 W2).
import "typesugar";
import { Box } from "./boxes";

type Variant = { t: 1; a: number } | { t: 2; c: string };
interface Value {
  x?: { y: number };
  k: string | number;
  u: Variant;
  v?: { w: string | null };
}
interface Holder {
  b: Box<Value>;
  next?: Holder;
}

export const property = (b: Box<Value>) => (b.value.x ? b.value.x.y : 0);
export const primitive = (b: Box<Value>) =>
  typeof b.value.k === "string" ? b.value.k.length : b.value.k + 1;
export const union = (b: Box<Value>) => (b.value.u.t === 1 ? b.value.u.a : b.value.u.c);
export const chained = (b: Box<Value>) => (b.value.v?.w ? b.value.v.w.length : 0);
export function exhaustive(b: Box<Variant>): string | number {
  switch (b.value.t) {
    case 1:
      return b.value.a;
    case 2:
      return b.value.c;
    default: {
      const none: never = b.value;
      return none;
    }
  }
}

// An optional chain that goes on past the accessor, and what it narrows.
export const chain = (o?: Holder): string | number | undefined => o?.b.value.k;
export const deep = (o?: Holder) => o?.next?.b.value.v?.w;
export const base = (o?: Holder) => (o?.b.value.x ? o.b.value.x.y + (o.next ? 1 : 0) : 0);
export const optionalBox = (b?: Box<Value>) => b?.value.k;

// The source's own mistakes.
export const wrongArm = (b: Box<Value>) =>
  b.value.u.t === 1 ? b.value.u./*!TS2339*/c : b.value.u.c;
export const missing = (o?: Holder) => o?.b.value./*!TS2339*/nope;
export const unguarded = (o?: Holder) => /*!TS18048*/o.b.value.k;
