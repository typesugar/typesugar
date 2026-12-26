/**
 * The code that `cfg()` leaves out is expanded, for the type check only (`checkAsWritten`). The
 * JavaScript of the rest of the file is the same as with nothing in its place.
 */
import { describe, it, expect } from "vitest";
import "@typesugar/std/macros";
import { transformAll, transformErrors } from "./external-types-harness.js";

const HEAD = `import { cfg, comptime, implicit, match, summon } from "typesugar";
import type { Eq, Ord, Show } from "@typesugar/std";
import { Some } from "@typesugar/fp";
import "@typesugar/std/syntax/eq/ops";
interface User { id: number }
const admin: User = { id: 1 };
const compare = <A,>(a: A, b: A, ord: Ord<A> = implicit()) => ord.compare(a, b);
`;

/** Each is a value for `cfg` to leave out. */
const LEFT_OUT: Record<string, string> = {
  "an instance derived for a type like one of the file": `() => {
  /** @derive(Eq, Ord) */ interface Row { id: number }
  const a: Row = { id: 1 }, b: Row = { id: 1 };
  return a === b && compare(a, b);
}`,
  "an instance for a type of the file": `() => {
  /** @impl Eq<User> */ const never: Eq<User> = { equals: () => false, notEquals: () => true };
  return never.equals(admin, admin);
}`,
  "an instance that the file would share": `() => {
  /** @derive(Eq) */ interface Row { ids: Set<User>; at: Map<string, User | null> }
  return summon<Eq<Set<User>>>().equals(new Set([admin]), new Set()) && summon<Eq<Row[]>>().equals([], []);
}`,
  "a type with a constructor and an extractor": `() => {
  /** @derive(Destructure) */ class Point { constructor(public id: number) {} }
  return match(new Point(1) as Point).case({ id }).then(id).else(0);
}`,
  "names and imports that a macro makes": `() => {
  const compare = Some(1).map((n) => n + 1).getOrElse(() => 0);
  return summon<Show<number>>().show(compare) + comptime(() => 1) + summon<Ord<string>>().compare("a", "b");
}`,
};

const REST = `export const isAdmin = (u: User) => u === admin;
export const order = compare(admin, admin);
export const named = match(admin).case({ id }).then(id).else(0);
export const text = summon<Show<number>>().show(Some(2).map((n) => n * 2).getOrElse(() => 0));
export const two = comptime(() => 2);
export const sets = summon<Eq<Set<string>>>().equals(new Set(["a"]), new Set());
export const strings = summon<Ord<string>>().compare("a", "b");
`;

describe("the code that cfg leaves out", () => {
  const codeWith = (leftOut: string): string => {
    const t = transformAll({
      "main.ts": `${HEAD}export const first = cfg("nope", ${leftOut}, null);\n${REST}`,
    });
    expect(transformErrors(t)).toEqual({});
    return t.code["main.ts"];
  };
  it.each(Object.entries(LEFT_OUT))("changes nothing in the JavaScript: %s", (_, leftOut) => {
    expect(codeWith(leftOut)).toBe(codeWith("0"));
  });
});
