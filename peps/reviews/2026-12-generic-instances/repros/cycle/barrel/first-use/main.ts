import { P } from "./barrel.js";
const p = (...tags: string[]): P => ({ tags: new Set(tags) });
console.log(P.Eq.equals(p("a", "b"), p("b", "a")), P.Eq.equals(p("a"), p("b")));
