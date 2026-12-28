import "typesugar/required";
import { reversed, to, toArray } from "@typesugar/std";
import type { Rng } from "./type-import-lib.js";

const Rng = (0).to(5).reversed();
export const list = Rng.toArray();
export const wrong = Rng.nosuch();
