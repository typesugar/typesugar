import "typesugar/required";
import * as macros from "@typesugar/macros";

type Macros = typeof macros;

// Each is a number when it is compiled: a module can be any value.
export const imported = import("@typesugar/macros").then((m) => m.comptime(() => 40 + 2));
export async function awaited() {
  const [m] = await Promise.all([import("@typesugar/macros")]);
  return m.comptime(() => 40 + 2);
}
export const given = (m: Macros) => m.comptime(() => 40 + 2);
const copy = { ...macros };
export const copied = copy.comptime(() => 40 + 2);
const held = { m: macros }.m;
export const inside = held.comptime(() => 40 + 2);
const load = () => import("@typesugar/macros");
export async function loaded() {
  const m = await load();
  return m.comptime(() => 40 + 2);
}
declare let later: Macros;
export const declared = () => later.comptime(() => 40 + 2);

/** Not the macro: a variable of this file. */
export function own(comptime: (f: () => number) => number) {
  return comptime(() => 40 + 2);
}
