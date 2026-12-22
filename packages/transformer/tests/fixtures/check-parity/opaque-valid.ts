// Valid: an underlying value converts to its `@opaque` type. The default check
// reports the positions and value types its rule doesn't cover.
import { type Option } from "@typesugar/fp";

export const whole = (n: number | null): Option<number> => /*!TS2322@source*/n;
export const arrow = (): Option<number> => /*!TS2322@source*/5;
export const list: Option<number>[] = [/*!TS2322@source*/1, /*!TS2322@source*/null];
export const field: { a: Option<number> } = { /*!TS2322@source*/a: 5 };
export function conditional(b: boolean): Option<number> { return b ? 5 : null; }
export async function later(): Promise<Option<number>> { /*!TS2322@source*/return 5; }
export class Box { /*!TS2322@source*/value: Option<number> = 5; }
