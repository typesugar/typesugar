// An underlying value isn't its `@opaque` type: converting one is explicit
// (`fromNullable`). The default check hides the error where its rule covers
// the position and the value's type.
import { type Option } from "@typesugar/fp";
import { fromNullable } from "@typesugar/fp/data/option";

export const whole = (n: number | null): Option<number> => /*!TS2322*/n;
export const arrow = (): Option<number> => /*!TS2322*/5;
export const list: Option<number>[] = [/*!TS2322*/1, /*!TS2322*/null];
export const field: { a: Option<number> } = { /*!TS2322*/a: 5 };
export function conditional(b: boolean): Option<number> { return b ? /*!TS2322@expanded*/5 : /*!TS2322@expanded*/null; }
export async function later(): Promise<Option<number>> { /*!TS2322*/return 5; }
export class Box { /*!TS2322*/value: Option<number> = 5; }
export const explicit = (n: number | null): Option<number> => fromNullable(n);
