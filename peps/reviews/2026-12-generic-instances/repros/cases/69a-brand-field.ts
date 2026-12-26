import "typesugar/required";
import type { Eq } from "@typesugar/std";
type Sku = string & { readonly __sku: true };
/** @impl */ export const caseless: Eq<string> = { equals: (a, b) => a.toLowerCase() === b.toLowerCase(), notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase() };
/** @derive(Eq) */ export interface Part { sku: Sku; size: "s" | "S" }
console.log("brand and literal fields, ignoring case:", Part.Eq.equals({ sku: "a" as Sku, size: "s" }, { sku: "A" as Sku, size: "S" }));
