// @ts-nocheck
// Not checked as written, so not checked for missed erasures (TS9228) either.
import "typesugar";
import { Box } from "./boxes";

declare const b: Box<number>;
export const bracket = b["value"];
export const wrong: string = 1;
