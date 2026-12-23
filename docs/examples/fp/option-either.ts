//! Option — Zero-Cost
//! Read a port from the environment. At runtime an Option is the value or null.

import "typesugar/required";
import { Option, Some, None } from "@typesugar/fp";
import { match } from "@typesugar/std";

const parsePort = (s: string): Option<number> => {
  const n = Number(s);
  return Number.isInteger(n) && n > 0 && n < 65536 ? Some(n) : None;
};

// Unset, empty and invalid all end as None; none of them needs its own if.
// 👀 Check JS Output: .map() and .flatMap() are plain function calls, with no wrapper object.
const port = (env: Record<string, string | undefined>): Option<number> =>
  Option.fromNullable(env.PORT)
    .map((s) => s.trim())
    .flatMap(parsePort);

// match() on an Option compiles to a null check.
const describe = (p: Option<number>): string =>
  match(p).case(Some(n)).then(`listening on ${n}`).case(None).then("no valid PORT, using 8080");

console.log(describe(port({ PORT: " 3000 " }))); // listening on 3000
console.log(describe(port({ PORT: "http" }))); // no valid PORT, using 8080
console.log(describe(port({}))); // no valid PORT, using 8080

// Outside match(), getOrElse gives the value or a default.
console.log(port({}).getOrElse(() => 8080)); // 8080

// Try: accept "http" as 80 in parsePort and watch the second line change
