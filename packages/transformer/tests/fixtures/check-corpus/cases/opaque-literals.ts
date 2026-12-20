// Literals in an @opaque type inside a macro's arguments: kept where the code
// around the macro wants them (`Box<State>`), widened where nothing does, as
// TypeScript does without the macro. Also a test that narrows a name a macro
// binds (PEP-060 item 3 W2).
import "typesugar";
import "@typesugar/std/syntax/do";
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

export const failed: Promise<Box<State>> = let: { u << getUser(1); } yield: Box({ type: "failed" });
export const loaded: Promise<Box<State>> = let: { u << getUser(1); } yield: Box({ type: "loaded", user: u });
export const inBody = (): Promise<Box<State>> => let: { u << getUser(1); } yield: { Box({ type: "loaded", user: u }) };
export function inReturn(): Promise<Box<"a" | "b">> {
  return let: { u << getUser(1); } yield: Box(u.id > 1 ? "a" : "b");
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
    return let: { u << getUser(id); } yield: Box({ type: "loaded", user: u });
  },
};
export const loadAll: (ids: number[]) => Promise<Box<State>[]> = (ids) => let: {
  u << getUser(1);
} yield: ids.map((id) => Box({ type: "loaded", user: { id: id + u.id } }));
const loadBy = (load: (id: number) => Promise<Box<State>>) => load(1);
export const loadedBy = loadBy((id) => let: { u << getUser(id); } yield: Box({ type: "loaded", user: u }));

// The other way round: nothing wants a literal, so a `let` can be given another.
export const counted = let: { u << getUser(1); } yield: Box({ count: 0, user: u });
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
