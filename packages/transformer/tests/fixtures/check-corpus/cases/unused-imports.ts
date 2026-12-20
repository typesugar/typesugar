// ExtensionImport and JSDocDeriveImport, under the corpus's noUnusedLocals:
// an import used only through an extension call, or only by a JSDoc @derive
// tag, is used; an import nothing uses is still reported.
import { Eq } from "typesugar";
/** @extension */
import { log } from "./logger.js";
/*!TS6133*/import { util } from "./logger.js";

/** @derive(Eq) */
export interface Tagged {
  x: number;
}

export const shown = { id: 2 }.info();
