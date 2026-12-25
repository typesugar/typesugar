import "typesugar/required";
import { summon, implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
export function f(): boolean {
  /** @derive(Eq) */
  interface Local { a: string }
  const x: Local = { a: "" };
  return summon<Eq<Local>>().equals(x, x);
}
