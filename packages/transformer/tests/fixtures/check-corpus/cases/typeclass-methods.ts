// ExtensionMethodCall and ExtensionImport, for the calls that TypeScript can't
// be given as function calls (function-calls.ts): one of a typeclass's methods,
// and an extension on what that returns, whose type only typesugar knows.
import "@typesugar/std/syntax/clone";
import "@typesugar/std/syntax/show";
import type { Clone, Show } from "typesugar";
/** @extension */
import { log } from "./logger.js";

/** @derive(Clone, Show) */
export interface Named {
  name: string;
}

const named: Named = { name: "Ada" };
export const shown = named.show();
export const logged = named.clone().info();
// What `show` returns is only known once it is expanded, so not whether that has an `info` itself.
export const unknown = /*!TS9999*/named.show()./*!TS2339@expanded*/info();
export const wrong = named./*!TS2339*/equals(named);
