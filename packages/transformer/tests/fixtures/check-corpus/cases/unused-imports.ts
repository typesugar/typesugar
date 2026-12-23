// ExtensionImport and JSDocDeriveImport, under the corpus's noUnusedLocals:
// an import used only through an extension call, or only by a JSDoc macro tag
// (what it lists, or the macro itself), is used; an import nothing uses is
// still reported, one that only shares a tag's name included.
import { Eq, tailrec, type Show } from "typesugar";
/** @extension */
import { log } from "./logger.js";
/*!TS6133*/import { util } from "./logger.js";
/*!TS6133*/import { deprecated } from "./logger.js";

/** @derive(Eq) */
export interface Tagged {
  x: number;
}

/** @impl Show<Tagged> */
export const showTagged = { show: (t: Tagged) => String(t.x) };

/** @tailrec */
export function sum(n: number, acc: number): number {
  return n === 0 ? acc : sum(n - 1, acc + n);
}

/** @deprecated */
export const old = 1;

export const shown = { id: 2 }.info();
