// The condition of `assert` is checked as it is written: a part of it narrows the
// next, and a function in it gets the types of its parameters.
import "typesugar";
import { assert } from "@typesugar/testing";

type Result = { ok: true; value: string } | { ok: false };

export function narrows(r: Result, xs: number[], n?: string): void {
  assert(r.ok && r.value === "a");
  assert(!r.ok || r.value.length > 0, "a value");
  assert(typeof n === "string" ? n.length > 0 : n === undefined);
  assert(xs.some((x) => x === 2));
}

export async function awaits(r: Result, load: () => Promise<number>): Promise<void> {
  let limit: number | undefined;
  limit = 3;
  assert((await load()) < limit);
  assert(r.ok && r.value.length === (await load()));
}

export function wrong(r: Result): void {
  assert(r./*!TS2339*/value === "a");
}
