// Directives apply to the lines they are written above, in a file a macro
// expanded: a used `@ts-expect-error` hides its error, an unused one is
// reported even when nothing else in the file is.
/** @extension */
import { log } from "./logger.js";

const account = { id: 3 };
export const logged = account.info();

// @ts-expect-error: a real error, expected
export const wrong: string = 1;

/*!TS2578*/// @ts-expect-error: nothing to expect
export const right: string = "x";
