// Names a macro binds that another declaration in scope also has. The source's
// checker takes `user` in `Box(user)` for the parameter; the expanded code's is
// the one `let:` binds (PEP-060 item 3 W2).
import "typesugar";
import "@typesugar/std/syntax/do";
import "@typesugar/std/syntax/match";
import { match } from "@typesugar/std";
import { Box } from "./boxes";

interface User {
  id: number;
}
declare function getUser(id: number): Promise<User>;
type Line = { kind: "line"; price: { value: string } } | { kind: "none" };

export const load = (user: User | undefined): Promise<Box<User>> => {
  void user;
  return let: { user << getUser(1); } yield: Box(user);
};
export const ids = (title: User[]): Promise<Box<number[]>> => let: {
  q << getUser(1);
} yield: Box(title.map((title) => title.id + q.id));

export function rename(title: string) {
  const name = title;
  void title;
  return let: { title << getUser(1); } yield: Box({ name, title });
}
export const renamed: Promise<Box<{ name: string; title: User }>> = rename("x");
export const /*!TS2322@expanded*/renamedWrong: Promise<Box<{ name: string; title: string }>> = rename("x");

// The outer `price` is a `Box<number>`, so its accessor is erased; the pattern's
// `price` is a plain record, whose `value` is then lost (TS9228).
export const price = Box(1);
export const priceOf = (l: Line): number =>
  match(/*!TS2322@expanded*/l).case({ kind: "line", price }).then(price./*!TS9228@expanded*/value).case({ kind: "none" }).then(0);

// Declared by the user, and still so in the block the macro makes.
/** @tailrec */
export function sum(xs: readonly number[], i: number, acc: Box<number>): number {
  if (i >= xs.length) return acc.value;
  return sum(xs, i + 1, Box(acc.value + xs[i]));
}
/** @contract */
export function half(n: number): number {
  requires: { n > 0; }
  const b = Box({ n, next: n > 1 ? { half: n / 2 } : null });
  if (b.value.next) return b.value.next.half;
  return b.value.n;
}
/** @contract */
export function pair(n: number): Box<[number, "lo" | "hi"]> {
  requires: { n > 0; }
  const c = n * 2;
  return Box([c, "lo"]);
}
export function inArm(l: Line): number {
  match: switch (l) {
    case { kind: "line" }:
      const b = Box(l.kind.length);
      return b.value + 1;
    case { kind: "none" }:
      return 0;
  }
}
