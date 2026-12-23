// Directives below a labeled block in a template. As written, TypeScript reads
// the rest of this file as a part of the template, so it finds no comment there.
import "@typesugar/std/syntax/do";

/** Text with a directive in it: // @ts-expect-error */
export const text = "// @ts-expect-error";

export const label = `total ${let: { a << [1, 2] } yield: { a + 1 }} items`;

// @ts-expect-error
export const wrong: string = 1;

// @ts-ignore: accepted too
export const ignored: string = 2;

/* @ts-expect-error: in a block comment */
export const block: string = 3;

/*!TS2578*/// @ts-expect-error
export const right: string = "x";

export const /*!TS2322*/plain: string = 4;
