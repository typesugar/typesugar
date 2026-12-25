import "typesugar/required";
import type { Clone, Debug, Json } from "@typesugar/std";
interface Money { amount: number }
/** @derive(Json, Debug, Clone) */ export interface Order { total: Money; lines: Money[] }
