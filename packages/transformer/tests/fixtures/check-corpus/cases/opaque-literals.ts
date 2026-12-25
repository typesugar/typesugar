// Literals in an @opaque type inside a macro's arguments: kept where the code
// around the macro wants them (`Box<State>`), widened where nothing does, as
// TypeScript does without the macro. Also a test that narrows a name a macro
// binds (PEP-060 item 3 W2).
import "typesugar";
import "@typesugar/std/syntax/do";
import "@typesugar/std/syntax/match";
import { match } from "@typesugar/std";
import { Box, Ref } from "./boxes";

interface User {
  id: number;
}
type State = { type: "loaded"; user: User } | { type: "failed" };
type Msg =
  | { t: "row"; n: number; row: { id: number; email?: string | null } }
  | { t: "none" };
declare function getUser(id: number): Promise<User>;

export const failed: Promise<Box<State>> = seq: { u << getUser(1); } yield: Box({ type: "failed" });
export const loaded: Promise<Box<State>> = seq: { u << getUser(1); } yield: Box({ type: "loaded", user: u });
export const inBody = (): Promise<Box<State>> => seq: { u << getUser(1); } yield: { Box({ type: "loaded", user: u }) };
export function inReturn(): Promise<Box<"a" | "b">> {
  return seq: { u << getUser(1); } yield: Box(u.id > 1 ? "a" : "b");
}
export const level = (m: Msg): Box<"high" | "low"> =>
  match(m).case({ t: "row", n }).then(Box(n > 3 ? "high" : "low")).case({ t: "none" }).then(Box("low"));
export const spread = (m: Msg, s: { n: number; tag?: string }): Box<{ kind: "k"; n: number; tag?: string; id: number }> =>
  match(m).case({ t: "row", row }).then(Box({ ...s, kind: "k", id: row.id })).case({ t: "none" }).then(Box({ ...s, kind: "k", id: 0 }));
export const email = (m: Msg): Box<string> =>
  match(m).case({ t: "row", row }).then(row.email ? Box(row.email) : Box("")).case({ t: "none" }).then(Box(""));

// The type is that of the function around the macro, which says nothing itself.
interface Api {
  load(id: number): Promise<Box<State>>;
}
export const api: Api = {
  load(id) {
    return seq: { u << getUser(id); } yield: Box({ type: "loaded", user: u });
  },
};
export const loadAll: (ids: number[]) => Promise<Box<State>[]> = (ids) => seq: {
  u << getUser(1);
} yield: ids.map((id) => Box({ type: "loaded", user: { id: id + u.id } }));
const loadBy = (load: (id: number) => Promise<Box<State>>) => load(1);
export const loadedBy = loadBy((id) => seq: { u << getUser(id); } yield: Box({ type: "loaded", user: u }));

// The other way round: nothing wants a literal, so a `let` can be given another.
export const counted = seq: { u << getUser(1); } yield: Box({ count: 0, user: u });
export const recounted: Promise<Box<{ count: number; user: User }>> = counted;
export const /*!TS2322@expanded*/countedWrong: Promise<Box<{ count: 0; user: User }>> = counted;

class Cell<T> {
  constructor(public current: Box<T>) {}
  set(b: Box<T>): void {
    this.current = b;
  }
}
export const cell = new Cell(match({ t: "none" } as Msg).case({ t: "row" }).then(Box(0)).case({ t: "none" }).then(Box(0)));
cell.set(Box(7));
enum Color {
  Red = "r",
  Blue = "b",
}
export let colored = match({ t: "none" } as Msg).case({ t: "row", n }).then(Box({ c: Color.Red, n })).case({ t: "none" }).then(Box({ c: Color.Red, n: 0 }));
colored = Box({ c: Color.Blue, n: 1 });
// A `Ref<0>` isn't a `Ref<number>`.
export const ref = (m: Msg): Ref<number> =>
  match(m).case({ t: "row", n }).then(Ref(n)).case({ t: "none" }).then(Ref(0));

export const wrong = (m: Msg): Box<State> =>
  match(/*!TS2322@expanded*/m).case({ t: "row", n }).then(Box({ type: "nope", user: { id: n } })).case({ t: "none" }).then(Box({ type: "failed" }));

// Wanted by a type parameter's argument, an assignment or a default: the
// source's checker sees those, also inside a macro's block.
export function collect(m: Msg, into: { list: Box<State>[]; last?: Box<State> }) {
  match: switch (m) {
    case { t: "row", row }: {
      into.last ??= Box({ type: "loaded", user: { id: row.id } });
      into.list.push(Box({ type: "loaded", user: { id: row.id } }));
      const byId = new Map<number, Box<State>>();
      byId.set(row.id, Box({ type: "loaded", user: { id: row.id } }));
      into.last = byId.get(1) ?? Box({ type: "loaded", user: { id: row.id } });
      into.list.push(/*!TS2345@expanded*/Box({ type: "lost", user: { id: row.id } }));
      return new Promise<Box<State>>((resolve) => resolve(Box({ type: "loaded", user: { id: row.id } })));
    }
    case { t: "none" }: return undefined;
  }
}
// Only the part that wants a literal keeps one: the sum's `Box(0)` doesn't.
export const summed = (m: Msg, xs: number[]): Box<{ state: "ok" | "bad"; sum: Box<number> }> =>
  match(m)
    .case({ t: "row", n }).then(Box({ state: "ok", sum: xs.reduce((a, x) => Box(a.value + x + n), Box(0)) }))
    .case({ t: "none" }).then(Box({ state: "bad", sum: Box(0) }));
export const reset = (m: Msg): Box<{ state: "ok"; cell: Cell<number> }> =>
  match(m)
    .case({ t: "row", n }).then(Box({ state: "ok", cell: new Cell(Box(0 + n)) }))
    .case({ t: "none" }).then(Box({ state: "ok", cell: new Cell(Box(0)) }));
export const either = (m: Msg, low: boolean): Box<false | "lo"> =>
  match(m).case({ t: "row" }).then(Box(low && "lo")).case({ t: "none" }).then(Box(false));
export const point: Promise<Box<[number, "x" | "y"]>> = seq: { u << getUser(1); } yield: Box([u.id, "x"]);
export const pointWrong = (m: Msg): Box<[number, "x" | "y"]> =>
  match(/*!TS2322@expanded*/m).case({ t: "row", n }).then(Box([n, "z"])).case({ t: "none" }).then(Box([0, "x"]));

// A literal in a spread, under a computed key, in an async function or in a
// callback's result: nothing in the source's checker says it stays one.
type Item = { id: number; state: "new" | "old" };
export const added = (xs: Item[]): Promise<Box<Item[]>> => seq: { u << getUser(1); } yield: Box([...xs, { id: u.id, state: "new" }]);
export const aged = (xs: Item[]): Promise<Box<Item[]>> => seq: {
  u << getUser(1);
} yield: Box(xs.map((x) => (x.id === u.id ? { ...x, state: "old" } : x)));
export const keyed = (k: string): Promise<Box<Record<string, "new" | "old">>> => seq: { u << getUser(1); } yield: Box({ [k + u.id]: "new" });
export const later = (): Promise<{ load: () => Promise<Box<"new" | "old">> }> => seq: {
  u << getUser(1);
} yield: ({ load: async () => Box(u.id > 1 ? "new" : "old") });
export const methods = (): Promise<{ state(): Box<"new" | "old"> }> => seq: { u << getUser(1); } yield: ({ state() { return Box(u.id > 1 ? "new" : "old"); } });
export const states = (): Promise<Map<string, Box<"new" | "old">>> => seq: { u << getUser(1); } yield: new Map([["a" + u.id, Box("new")]]);

// And a literal that nothing wants: `size` takes a string, and gives one of two.
const size = (s: string): "long" | "short" => (s.length > 3 ? "long" : "short");
export const sized = (ys: string[]): Promise<"long" | "short"> => seq: {
  u << getUser(1);
} yield: size(ys.reduce((a, y) => Box(a.value + y), Box("")).value + u.id);

// The type a callback's parameter takes from its context.
export function handler(m: Msg): Box<{ id: number; on: (x: number) => "lo" | "hi" }> {
  match: switch (m) {
    case { t: "row", n }: return Box({ id: n, on: (x) => (x > n ? "hi" : "lo") });
    case { t: "none" }: return Box({ id: 0, on: (x) => (x.toFixed() ? "hi" : "lo") });
  }
}

// What a test around the constructor narrowed, read by index or past a `!`.
type Row = { id: number; email: string | null; tags?: string[] };
declare function rows(): Promise<Row[]>;
export const firstEmail = (): Promise<Box<string>> => seq: { rs << rows(); } yield: rs[0].email ? Box(rs[0].email) : Box("");
export function tagsOf(m: Msg, row: { email: string }): Box<string[] | string> {
  match: switch (m) {
    case { t: "row", row }: return row!.email ? Box(row!.email) : Box([row.id + ""]);
    case { t: "none" }: return Box(row.email);
  }
}

// A type argument that only the context gives, and the normalised union of two
// object literals.
export const seen = (): Promise<Box<{ id: number; seen: Set<string> }>> => seq: { u << getUser(1); } yield: Box({ id: u.id, seen: new Set() });
export const fresh = (): Promise<Box<() => Set<string>>> => seq: { u << getUser(1); } yield: Box(() => (u.id, new Set()));
export function noteOf(m: Msg): string {
  match: switch (m) {
    case { t: "row", n }:
      const b = Box(n > 1 ? { id: n } : { id: n, note: "x" });
      return b.value.note ?? "";
    case { t: "none" }: return "";
  }
}
export const named = <T extends { name: string }>(p: Partial<T>): Promise<Box<Partial<T> & { id: number }>> => seq: { u << getUser(1); } yield: Box({ ...p, id: u.id });

// An overloaded function chooses by a type the source's checker doesn't know,
// so its result isn't written; a literal beside a value a macro binds stays one
// where the code around the macro wants it; a tuple spread stays a tuple.
declare function pick(x: string): "s";
declare function pick(x: number): { n: number };
export const picked = (): Promise<{ n: number }> => seq: { u << getUser(1); } yield: Box(pick(u.id)).value;
type Pair = { t: "pair"; lv: "lo" | "hi"; tup: [number, "x" | "y"] } | { t: "none" };
export function levels(p: Pair): Box<("lo" | "hi")[]> {
  match: switch (p) {
    case { t: "pair", lv }: return Box([lv, "hi"]);
    case { t: "none" }: return Box([]);
  }
}
export function tupled(p: Pair): Box<[number, "x" | "y"]> {
  match: switch (p) {
    case { t: "pair", tup }: return Box([...tup]);
    case { t: "none" }: return Box([0, "x"]);
  }
}

// A test that narrows a property through a `?.`, or through a const that holds
// it, which a `typeof` query on the property doesn't show.
type Place = { id: number; readonly note?: string; address?: { kind: "home" | "work"; city: string } };
declare function place(): Promise<Place>;
export const city = (): Promise<Box<string>> => seq: { p << place(); } yield: p.address?.kind === "home" ? Box(p.address.city) : Box("");
export function addressOf(m: { t: "at"; p: Place } | { t: "none" }): Box<string | { city: string }> {
  match: switch (m) {
    case { t: "at", p }:
      const noted = p.note !== undefined;
      if (noted) return Box(p.note);
      if (p.address?.kind !== "work") return Box("");
      return Box(p.address);
    case { t: "none" }: return Box("");
  }
}

// One that compares a variable the source's checker knows with what it doesn't.
export const chosen = (cur: User | undefined): Promise<Box<User>> => seq: { u << getUser(1); } yield: Box(cur?.id === u.id ? cur : u);
export const chosenOutside = (sel: string | number): Promise<Box<number>> => seq: { u << getUser(1); } yield: sel === u.id ? Box(sel) : Box(0);
export function chosenWrong(m: Msg, sel: string | number): Box<string> {
  match: switch (m) {
    case { t: "row", n }: return sel === n ? /*!TS2322@expanded*/Box(sel) : Box("");
    case { t: "none" }: return Box("");
  }
}

// Arithmetic on a type parameter, and a `??` or `||` whose left side is always there.
export const tagged = <K extends string>(key: K): Promise<Box<string>> => seq: { u << getUser(1); } yield: Box(key + u.id);
export const scaled = <N extends number>(n: N): Promise<Box<number>> => seq: { u << getUser(1); } yield: Box(n * u.id - 1);
export const listed = (): Promise<Box<{ id: number; city: string }>> => seq: { p << place(); } yield: Box({ id: p.id ?? null, city: p.address?.city || "" });
export const always = (): Promise<Box<User>> => seq: { u << getUser(1); } yield: Box(u || null);
export const adders = (): Promise<Box<((x: number) => number)[]>> => seq: { u << getUser(1); } yield: Box([(x) => x + u.id]);

// Which a generic type guard does by its other argument, and a destructuring
// assignment by its source.
declare function includes<T>(xs: readonly T[], x: unknown): x is T;
declare function config(): Promise<{ roles: ("admin" | "user")[] }>;
export const roleOf = (s: string): Promise<Box<"admin" | "user"> | null> => seq: { c << config(); } yield: includes(c.roles, s) ? Box(s) : null;
export function lastOf(m: Msg, sel: string | number): Box<number> {
  match: switch (m) {
    case { t: "row", row }: ({ id: sel } = row); return Box(sel);
    case { t: "none" }: return Box(0);
  }
}

// Through `this`, and by a logical assignment.
export class Picker {
  cur: User | null = null;
  #last?: User;
  role: string | number = "";
  same = (): Promise<Box<User> | null> => seq: { u << getUser(1); } yield: this.cur?.id === u.id ? Box(this.cur) : null;
  held = (): Promise<Box<{ cur: User }> | null> => seq: { u << getUser(1); } yield: this.cur?.id === u.id ? Box({ cur: this.cur }) : null;
  last = (): Promise<Box<User> | null> => seq: { u << getUser(1); } yield: this.#last?.id === u.id ? Box(this.#last) : null;
  roles = (): Promise<Box<number> | null> => seq: { u << getUser(1); } yield: this.role === u.id ? Box(this.role) : null;
}
export function firstOf(m: Msg, cur: number | undefined): Box<number> {
  match: switch (m) {
    case { t: "row", n }: cur ??= n; return Box(cur);
    case { t: "none" }: return Box(0);
  }
}

// An assertion function's argument is a test.
declare function invariant(c: unknown): asserts c;
export function asserted(m: Msg, sel: string | number): Box<number> {
  match: switch (m) {
    case { t: "row", n }: invariant(sel === n); return Box(sel);
    case { t: "none" }: return Box(0);
  }
}

// A `const` of a property is no test of it: the property is still checked.
export function wrongNumber(m: Msg): Box<string> {
  match: switch (m) {
    case { t: "row", row }:
      const label = String(row.id), id = row.id;
      if (label) /*!TS2322@expanded*/return Box(row.id);
      return Box(label + id);
    case { t: "none" }: return Box("");
  }
}

// `!user` is `false` to the source's checker, which takes the parameter's type.
export const orphan = (user: User, n: number): Promise<Box<boolean>> => seq: { user << getUser(n).then((u) => (u.id ? u : null)); } yield: Box(n > 0 || !user);

// An error after a written type that has a property of the same name as the
// value returned is reported at its own `return`, not in the interface.
interface Chain { id: number; b?: Chain }
export function renamed(u: Chain): Chain { const b = Box({ ...u, id: "x" }); /*!TS2322*/return b.value; }
export function renamedToo(u: Chain): Chain {
  const b = Box({ ...u, id: "y" });
  /*!TS2322*/return b.value;
}
