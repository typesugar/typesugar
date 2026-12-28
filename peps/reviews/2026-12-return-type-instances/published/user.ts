// Uses the package's .d.ts, with plain tsc
import { half, inferred, inferredGeneric } from "lib";
import { optM, type Opt } from "../types.js";
export const a: Opt<number> = half(4, optM);
export const b: number = inferred.get();
export const c: Opt<string> = inferredGeneric(optM);
export const d: Opt<string> = half(4, optM); // want: error
