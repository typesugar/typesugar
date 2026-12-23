// @ts-nocheck
// Nothing is reported here, an unused directive neither.
import "@typesugar/std/syntax/do";

export const label = `total ${let: { a << [1, 2] } yield: { a + 1 }} items`;

// @ts-expect-error
export const right: string = "x";

export const wrong: string = 1;
