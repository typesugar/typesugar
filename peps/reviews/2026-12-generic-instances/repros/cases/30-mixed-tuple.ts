import "typesugar/required";
import { summon } from "typesugar";
import { eqSet, eqString, type Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Money { cents: number }
/** @derive(Eq) */
export interface Cart { prices: Money[]; first: Money | null; tup: [Money, number]; same: Money[] | undefined }
