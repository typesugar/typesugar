// Members of an @opaque or @adt type the expansion leaves in the code. They
// don't exist at run time, and the declared types accept them, so the expanded
// check reports each itself (TS9227).
import "typesugar";
import { Box, Name } from "./boxes";

declare const b: Box<number>;
declare const either: Box<number> | { value: number };

export const { /*!TS9227@expanded*/value } = b;
export const bracket = b[/*!TS9227@expanded*/"value"];
export const unknownSide = either./*!TS9227@expanded*/value;
export const text = b./*!TS9227@expanded*/describe();
export function parameter({ /*!TS9227@expanded*/value: v }: Box<number>) {
  return v;
}
let target: number;
({ /*!TS9227@expanded*/value: target } = b);
export const read = () => target;

// TS9227 is an error like any other, so today's check finds nothing to expect.
/*!TS2578@source*/// @ts-expect-error
export const expected = b["value"];

// A mapped view of a Box accepts one.
export const view = (v: Readonly<Box<number>>) => v./*!TS9227@expanded*/value;

// Not a Box, or there at run time.
export class Own implements Pick<Box<number>, "value"> {
  value = 3;
}
export const ofClass = new Own().value;
export const length = Name("abc").length;
export function local() {
  interface Box {
    value: string;
  }
  const own: Box = { value: "a" };
  return own.value;
}
